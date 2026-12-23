import { VectorTile } from '@mapbox/vector-tile';
import { fromVectorTileJs, type VectorTileFeatureLike, type VectorTileLayerLike } from '@maplibre/vt-pbf';
import { PbfReader } from 'pbf';
import { ROAD_SYMBOL_KEY, type RoadSymbol } from './road-label-visibility';

type Point = ReturnType<VectorTileFeatureLike['loadGeometry']>[number][number];
interface Segment { a: Point; b: Point; dx: number; dy: number; length2: number; brunnel: string }

/**
 * OpenFreeMap omits brunnel in transportation_name. Recover it from the
 * corresponding transportation centreline, splitting labels at bridge portals.
 */
export function roadTileLabels(data: ArrayBuffer): ArrayBuffer {
  const tile = new VectorTile(new PbfReader(data));
  const names = tile.layers.transportation_name, roads = tile.layers.transportation;
  if (!names || !roads) return data;
  const grid = new Map<string, Set<Segment>>();
  const cell = roads.extent / 32;
  const cells = (a: Point, b: Point, visit: (key: string) => void) => {
    for (let x = Math.floor((Math.min(a.x, b.x) - 1) / cell); x <= Math.floor((Math.max(a.x, b.x) + 1) / cell); x++) {
      for (let y = Math.floor((Math.min(a.y, b.y) - 1) / cell); y <= Math.floor((Math.max(a.y, b.y) + 1) / cell); y++) visit(`${x},${y}`);
    }
  };
  let elevated = false;
  for (let i = 0; i < roads.length; i++) {
    const feature = roads.feature(i);
    if (feature.type !== 2) continue;
    const brunnel = String(feature.properties.brunnel ?? '');
    elevated ||= brunnel === 'bridge' || brunnel === 'tunnel';
    for (const line of feature.loadGeometry()) for (let j = 1; j < line.length; j++) {
      const a = line[j - 1], b = line[j], dx = b.x - a.x, dy = b.y - a.y;
      const segment = { a, b, dx, dy, length2: dx * dx + dy * dy, brunnel };
      if (!segment.length2) continue;
      cells(a, b, key => {
        const bucket = grid.get(key) ?? new Set<Segment>();
        bucket.add(segment);
        grid.set(key, bucket);
      });
    }
  }
  if (!elevated || names.extent !== roads.extent) return data;
  const features: VectorTileFeatureLike[] = [];
  let changed = false;
  for (let i = 0; i < names.length; i++) {
    const feature = names.feature(i);
    if (feature.type !== 2 || feature.properties.brunnel) {
      features.push(feature);
      continue;
    }
    const parts: { brunnel: string; line: Point[] }[] = [];
    for (const line of feature.loadGeometry()) {
      let part: typeof parts[number] | undefined;
      for (let j = 1; j < line.length; j++) {
        const a = line[j - 1], b = line[j], dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
        if (!length2) continue;
        const candidates = new Set<Segment>();
        cells(a, b, key => { for (const segment of grid.get(key) ?? []) candidates.add(segment); });
        const aligned = [...candidates].filter(s => (dx * s.dx + dy * s.dy) ** 2 >= 0.99 * length2 * s.length2);
        const cuts = new Set([0, 1]);
        for (const s of aligned) for (const p of [s.a, s.b]) {
          const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2;
          if (t > 0 && t < 1 && Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= 1) cuts.add(t);
        }
        const at = (t: number) => t === 0 ? a : t === 1 ? b : a.add(b.sub(a).mult(t)).round();
        const sorted = [...cuts].sort((a, b) => a - b);
        for (let k = 1; k < sorted.length; k++) {
          const t = (sorted[k - 1] + sorted[k]) / 2, x = a.x + dx * t, y = a.y + dy * t;
          let distance = 1, brunnel = '';
          for (const s of aligned) {
            const u = Math.max(0, Math.min(1, ((x - s.a.x) * s.dx + (y - s.a.y) * s.dy) / s.length2));
            const d = Math.hypot(x - s.a.x - u * s.dx, y - s.a.y - u * s.dy);
            if (d < distance) { distance = d; brunnel = s.brunnel; }
          }
          const p = at(sorted[k - 1]), q = at(sorted[k]);
          if (p.x === q.x && p.y === q.y) continue;
          if (!part || part.brunnel !== brunnel) {
            part = { brunnel, line: [p] };
            parts.push(part);
          }
          part.line.push(q);
        }
      }
    }
    if (!parts.some(p => p.brunnel)) {
      features.push(feature);
      continue;
    }
    changed = true;
    for (const part of parts) features.push({
      type: feature.type, id: feature.id, extent: feature.extent,
      properties: { ...feature.properties, brunnel: part.brunnel },
      loadGeometry: () => [part.line],
    });
  }
  if (!changed) return data;
  const labels = { version: names.version, name: names.name, extent: names.extent, length: features.length, feature: (i: number) => features[i] };
  const bytes = fromVectorTileJs({ layers: { ...tile.layers, transportation_name: labels } });
  return bytes.slice().buffer as ArrayBuffer;
}

/** Stable symbol keys let the map withhold labels until the matching road cells have been built. */
export function prepareRoadTile(data: ArrayBuffer, key: string, z: number, x: number, y: number) {
  const tile = new VectorTile(new PbfReader(roadTileLabels(data)));
  const layers: Record<string, VectorTileLayerLike> = { ...tile.layers };
  const symbols: RoadSymbol[] = [];
  const scale = 2 ** z;
  for (const name of ['transportation', 'transportation_name']) {
    const layer = tile.layers[name];
    if (!layer) continue;
    const features: VectorTileFeatureLike[] = [];
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 2) { features.push(feature); continue; }
      const id = `${key}/${name}/${i}`;
      const geometry = feature.loadGeometry();
      symbols.push({
        key: id,
        lines: geometry.map(line => line.map(p => [(x + p.x / layer.extent) / scale, (y + p.y / layer.extent) / scale])),
      });
      features.push({
        type: feature.type, id: feature.id, extent: feature.extent,
        properties: { ...feature.properties, [ROAD_SYMBOL_KEY]: id },
        loadGeometry: () => geometry,
      });
    }
    layers[name] = { version: layer.version, name, extent: layer.extent, length: features.length, feature: i => features[i] };
  }
  return { data: fromVectorTileJs({ layers }).slice().buffer as ArrayBuffer, symbols };
}
