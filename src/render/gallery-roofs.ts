import { computeHeights } from '../osm/heights';
import { pointInRing, type Feature3D, type LonLat, type Polygon } from '../osm/model';
import { isBridge, isRailTags, roadFloor, roadLevel, type RoadWay } from '../osm/roads';
import { bridgeHeights } from './road-geometry';

const HEIGHT_TAGS = ['height', 'min_height', 'building:levels', 'building:min_level', 'roof:height', 'roof:levels'];
/** Любой явно заданный размер/уровень кровли сохраняем без эвристического подъёма. */
export function unknownRoof(f: Feature3D): boolean {
  return (f.tags.building === 'roof' || f.tags['building:part'] === 'roof') && f.tags.wall !== 'yes'
    && !HEIGHT_TAGS.some(k => f.tags[k] !== undefined);
}
function covered(p: LonLat, poly: Polygon): boolean {
  return pointInRing(p, poly.outer) && !poly.inners.some(r => pointInRing(p, r));
}
/** Отрезок действительно проходит под кровлей, а не только касается края или лежит в отверстии. */
function crosses(a: LonLat, b: LonLat, poly: Polygon): boolean {
  const ts = [0, 1], dx = b[0] - a[0], dy = b[1] - a[1];
  for (const ring of [poly.outer, ...poly.inners]) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length], ex = q[0] - p[0], ey = q[1] - p[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-20) continue;
    const px = p[0] - a[0], py = p[1] - a[1], t = (px * ey - py * ex) / den, u = (px * dy - py * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
  }
  ts.sort((x, y) => x - y);
  return ts.slice(1).some((t, i) => t - ts[i] > 1e-9 && covered([a[0] + dx * (t + ts[i]) / 2, a[1] + dy * (t + ts[i]) / 2], poly));
}

/** Отметки верха только для рисования. Данные и теги объектов остаются исходными. */
export function galleryRoofHeights(features: Feature3D[], roads: RoadWay[]): Map<string, number> {
  const result = new Map<string, number>();
  const roofs = features.filter(unknownRoof);
  if (!roofs.length || !roads.some(w => isBridge(w.tags))) return result;
  const origin = roads[0].coords[0], scale = Math.cos(origin[1] * Math.PI / 180) * 111320;
  const { heights, group } = bridgeHeights(roads, p => [(p[0] - origin[0]) * scale, (p[1] - origin[1]) * 111320]);
  const floors = new Map<number, number>();
  roads.forEach((w, i) => {
    const floor = roadFloor(w.tags);
    if (floor !== undefined) floors.set(group[i], Math.max(floors.get(group[i]) ?? 0, floor));
  });
  const paths = new Set(['footway', 'path', 'pedestrian', 'cycleway', 'steps']);
  for (const f of roofs) {
    const layer = Number.parseFloat(f.tags.layer ?? '0');
    const h = computeHeights(f.tags);
    let top = h.top;
    for (let wi = 0; wi < roads.length; wi++) {
      const w = roads[wi], deck = heights[wi];
      if (!isBridge(w.tags) || deck === undefined || deck < 0 || !Number.isFinite(layer) || roadLevel(w.tags) > layer) continue;
      if (!w.coords.slice(1).some((b, i) => f.polygons.some(poly => crosses(w.coords[i], b, poly)))) continue;
      const clearance = isRailTags(w.tags) ? 6.5 : paths.has(w.tags.highway) ? 2.5 : 5;
      // При большем layer поднимаем условную кровлю только там, где
      // ограничение по её высоте конфликтует с явным этажом полотна.
      if (roadLevel(w.tags) < layer && h.min - clearance >= (floors.get(group[wi]) ?? 0)) continue;
      if (roadLevel(w.tags) < layer && !floors.has(group[wi])) continue;
      // 10 см сверх габарита: кровля не совпадает с верхом прохода.
      top = Math.max(top, deck + clearance + .1 + h.roofHeight);
    }
    if (top > h.top + 1e-6) result.set(f.key, top);
  }
  return result;
}
