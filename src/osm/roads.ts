import type { OsmElement, OsmNode, OsmWay } from './api';
import { isIndoorPath, joinRings, parseLevels, pointInRing, type LonLat } from './model';
import { LEVEL_HEIGHT, parseLength } from './heights';

/**
 * Дороги и железные дороги: объёмные мосты, тоннели и развязки, а со слоем дорог — и все дороги на земле (эксперимент).
 * Без слоя дорог рисуем только «неплоские»: мосты, тоннели, пути с layer ≠ 0 — и их подходы (пандусы), по которым
 * высота спускается к земле (nearElevated).
 */
export interface RoadWay {
  id: number;
  tags: Record<string, string>;
  /** id узлов (параллельно coords): по ним пути связываются в сеть. */
  nodes: number[];
  coords: LonLat[];
  /** Узлы-лифты (highway=elevator) на пути: в них уровни не сливаются — лифт соединяет их вертикально. */
  elevators?: number[];
  /** Узлы-въезды (entrance=*, amenity=parking_entrance) на концах пути: въезд в паркинг/тоннель — на уровне земли. */
  entrances?: number[];
  /** Путь правлен в сессии: номер правки (для подписи сборки — узлы сменились при том же id). */
  rev?: number;
}

/** Как далеко по сети от моста или тоннеля брать подходы, м: на этом расстоянии пандус точно сходит к земле. */
export const ROAD_REACH_M = 500;

/** Пути highway, которые не рисуем: площади, проекты, разобранные. */
const SKIP_HIGHWAY = new Set(['proposed', 'construction', 'abandoned', 'razed', 'disused', 'platform', 'bus_stop', 'elevator', 'corridor']);
/** Тоннели «на уровне земли»: проезд под зданием, крытая улица — для высоты это обычная дорога. */
const GROUND_TUNNELS = new Set(['no', 'building_passage', 'covered']);

/** Действующие рельсовые пути (заброшенные, разобранные, проекты и платформы не рисуем). */
export const RAILWAYS = new Set(['rail', 'light_rail', 'subway', 'tram', 'narrow_gauge', 'monorail', 'funicular', 'preserved', 'miniature']);

export function isRailTags(tags?: Record<string, string>): boolean {
  return !!tags?.railway && RAILWAYS.has(tags.railway);
}

export function isRoadTags(tags?: Record<string, string>): boolean {
  if (isRailTags(tags)) return true;
  const h = tags?.highway;
  return !!h && !SKIP_HIGHWAY.has(h) && tags.area !== 'yes';
}

export function isBridge(tags: Record<string, string>): boolean {
  return !!tags.bridge && tags.bridge !== 'no';
}

export function isTunnel(tags: Record<string, string>): boolean {
  return !!tags.tunnel && !GROUND_TUNNELS.has(tags.tunnel);
}

/** Уровень пути: layer, а без него мост — 1, тоннель — -1, остальное — 0. */
export const isIndoorRoad = (tags: Record<string, string>): boolean =>
  tags.indoor !== 'no' && (!!tags.indoor || isIndoorPath(tags)
    || (tags.highway === 'service' && parseLevels(tags.level).length > 0));

export function roadLevel(tags: Record<string, string>): number {
  let l = Number.parseFloat(tags.layer ?? '');
  // Indoor-путь без layer: уровень — из level (нижний из перечисленных), как его кладёт план этажа
  if (!Number.isFinite(l) && isIndoorRoad(tags) && tags.level) l = Math.min(...tags.level.split(';').map(Number.parseFloat).filter(Number.isFinite));
  // Отрицательный layer без тоннеля и навеса — путь на земле (layer лишь порядок отрисовки, а не глубина). Под землёй
  // (location=underground, indoor: вестибюль метро) — это уровень, даже без tunnel
  const below = isTunnel(tags) || (tags.covered && tags.covered !== 'no') || tags.location === 'underground' || isIndoorRoad(tags);
  if (Number.isFinite(l) && l < 0 && !below) return 0;
  if (Number.isFinite(l)) return Math.max(-5, Math.min(5, Math.round(l)));
  if (isBridge(tags)) return 1;
  if (isTunnel(tags)) return -1;
  return 0;
}

/** Путь сам по себе не на земле: его высота задана тегами, а не подходами. */
export function roadFloor(tags: Record<string, string>): number | undefined {
  if (!/^-?\d+(?:\.\d+)?$/.test(tags.level?.trim() ?? '')) return;
  const floor = Number(tags.level) * LEVEL_HEIGHT;
  return floor > 0 ? floor : undefined;
}

export function isElevated(tags: Record<string, string>): boolean {
  return roadFloor(tags) !== undefined || roadLevel(tags) !== 0 || isBridge(tags) || isTunnel(tags);
}

/** Из ответа /map — все дороги и рельсовые пути (какие из них рисовать, решает слой: см. nearElevated). */
export function parseRoads(elements: OsmElement[]): RoadWay[] {
  const nodes = new Map<number, OsmNode>();
  const out: RoadWay[] = [];
  for (const e of elements) if (e.type === 'node') nodes.set(e.id, e);
  for (const e of elements) {
    if (e.type !== 'way' || !isRoadTags(e.tags)) continue;
    const coords: LonLat[] = [], ids: number[] = [];
    for (const n of e.nodes) { const p = nodes.get(n); if (p) { coords.push([p.lon, p.lat]); ids.push(n); } }
    const elevators = ids.filter((n) => nodes.get(n)!.tags?.highway === 'elevator');
    const entrances = [ids[0], ids[ids.length - 1]].filter((n, i, a) => a.indexOf(n) === i && isEntranceNode(nodes.get(n)!.tags));
    if (coords.length >= 2) out.push({ id: e.id, tags: e.tags!, nodes: ids, coords, ...(elevators.length ? { elevators } : {}), ...(entrances.length ? { entrances } : {}) });
  }
  return out;
}

/**
 * Только неплоские пути и всё, что связано с ними по сети не дальше ROAD_REACH_M, и пути под мостами
 * (остальные дороги лежат на земле — без слоя дорог их не рисуем).
 */
export function nearElevated(ways: RoadWay[]): RoadWay[] {
  const pos = new Map<number, LonLat>();
  for (const w of ways) w.nodes.forEach((n, k) => pos.set(n, w.coords[k]));
  // Сеть: узел → пути через него
  const byNode = new Map<number, number[]>();
  ways.forEach((w, i) => { for (const n of w.nodes) { const l = byNode.get(n); if (l) l.push(i); else byNode.set(n, [i]); } });

  // Дейкстра от узлов неплоских путей по всей сети дорог, с отсечкой по расстоянию
  const dist = new Map<number, number>();
  const heap = new MinHeap();
  for (const w of ways) {
    if (!isElevated(w.tags)) continue;
    for (const n of w.nodes) if (!dist.has(n)) { dist.set(n, 0); heap.push(n, 0); }
  }
  if (!dist.size) return [];
  while (heap.size) {
    const [n, d] = heap.pop();
    if (d > (dist.get(n) ?? Infinity)) continue;
    const p = pos.get(n)!;
    for (const wi of byNode.get(n) ?? []) {
      const ns = ways[wi].nodes;
      for (let k = 0; k < ns.length; k++) {
        if (ns[k] !== n) continue;
        for (const j of [k - 1, k + 1]) {
          const m = ns[j];
          const q = m === undefined ? undefined : pos.get(m);
          if (!q) continue;
          const nd = d + metres(p, q);
          if (nd > ROAD_REACH_M || nd >= (dist.get(m) ?? Infinity)) continue;
          dist.set(m, nd);
          heap.push(m, nd);
        }
      }
    }
  }

  // Пути под мостами (не связанные с ними по сети, например рельсы под путепроводом) — по пересечению габаритов
  const bbox = (w: RoadWay) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of w.coords) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return [x0, y0, x1, y1];
  };
  const raised = ways.filter((w) => isElevated(w.tags) && roadLevel(w.tags) >= 0).map(bbox);
  const under = (w: RoadWay) => {
    const [a0, b0, a1, b1] = bbox(w);
    return raised.some(([c0, d0, c1, d1]) => a0 <= c1 && c0 <= a1 && b0 <= d1 && d0 <= b1);
  };
  return ways.filter((w) => w.nodes.some((n) => dist.has(n)) || under(w));
}

/** Расстояние между точками, м (локально плоское приближение). */
export function metres([x1, y1]: LonLat, [x2, y2]: LonLat): number {
  const k = Math.cos(((y1 + y2) / 2) * Math.PI / 180);
  return Math.hypot((x2 - x1) * k, y2 - y1) * 111_320;
}

/** Двоичная куча (id, приоритет) для Дейкстры. */
export class MinHeap {
  private ids: number[] = [];
  private keys: number[] = [];
  get size() { return this.ids.length; }
  push(id: number, key: number) {
    let i = this.ids.length;
    this.ids.push(id); this.keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.ids[i] = this.ids[p]; this.keys[i] = this.keys[p];
      i = p;
    }
    this.ids[i] = id; this.keys[i] = key;
  }
  pop(): [number, number] {
    const top: [number, number] = [this.ids[0], this.keys[0]];
    const id = this.ids.pop()!, key = this.keys.pop()!;
    const n = this.ids.length;
    if (n) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mk = key;
        if (l < n && this.keys[l] < mk) { m = l; mk = this.keys[l]; }
        if (r < n && this.keys[r] < mk) { m = r; mk = this.keys[r]; }
        if (m === i) break;
        this.ids[i] = this.ids[m]; this.keys[i] = this.keys[m];
        i = m;
      }
      this.ids[i] = id; this.keys[i] = key;
    }
    return top;
  }
}

/** Путь через арку в здании (tunnel=building_passage): только он сам, без подходов. */
export interface PassageWay { id: number; tags: Record<string, string>; nodes: number[]; coords: LonLat[] }

/** Не путь проезда: у линии свой смысл (вода, ограда, здание…) — tunnel=building_passage её аркой не делает. */
const NOT_PASSAGE_KEYS = ['waterway', 'barrier', 'building', 'building:part', 'natural', 'landuse', 'power', 'man_made', 'indoor'];

/**
 * Арка: tunnel=building_passage у дороги или рельсов — или у пути без другого назначения (так её создаёт редактор,
 * тип пути — за маппером; без этого после сохранения и перезагрузки арка пропадала из модели дома).
 */
export function isPassageTags(tags?: Record<string, string>): boolean {
  if (tags?.tunnel !== 'building_passage' || tags.area === 'yes') return false;
  return !!tags.highway || isRailTags(tags) || !NOT_PASSAGE_KEYS.some((k) => tags[k] !== undefined);
}

/** Арки из ответа API или Overpass. */
export function parsePassages(elements: OsmElement[]): PassageWay[] {
  const nodes = new Map<number, LonLat>();
  for (const e of elements) if (e.type === 'node') nodes.set(e.id, [e.lon, e.lat]);
  const out: PassageWay[] = [];
  for (const e of elements) {
    if (e.type !== 'way' || !isPassageTags(e.tags)) continue;
    const coords = e.nodes.map((n) => nodes.get(n));
    if (coords.length >= 2 && coords.every(Boolean)) out.push({ id: e.id, tags: e.tags!, nodes: e.nodes.slice(), coords: coords as LonLat[] });
  }
  return out;
}

/**
 * Ширина проезда без width/est_width: по числу полос (lanes × 3 м), иначе по виду пути. Рельсы — габарит
 * приближения строений на один путь (железная дорога ~5 м, трамвай и метро ~4 м).
 */
const PASSAGE_NARROW = new Set(['footway', 'path', 'pedestrian', 'cycleway', 'steps', 'bridleway', 'corridor']);
const RAIL_PASSAGE: Record<string, { width: number; height: number }> = {
  rail: { width: 5, height: 6.5 }, narrow_gauge: { width: 4, height: 5 }, preserved: { width: 5, height: 5.5 },
  light_rail: { width: 4, height: 5 }, subway: { width: 4, height: 4.5 }, tram: { width: 4, height: 5 },
  monorail: { width: 4, height: 5 }, funicular: { width: 4, height: 4.5 }, miniature: { width: 2, height: 2.5 },
};

/** Без highway — как service (дефолт карточки арки). */
export function passageWidth(tags: Record<string, string>): number {
  const w = parseLength(tags.width) ?? parseLength(tags.est_width) ?? parseLength(tags['maxwidth:physical']) ?? parseLength(tags.maxwidth);
  if (w && w > 0.5 && w < 30) return w;
  const rail = tags.railway && RAIL_PASSAGE[tags.railway];
  if (rail) return rail.width;
  const lanes = Number.parseInt(tags.lanes ?? '', 10);
  if (lanes >= 1 && lanes <= 8 && !PASSAGE_NARROW.has(tags.highway)) return lanes * 3;
  return PASSAGE_NARROW.has(tags.highway) ? 2.5 : tags.highway === 'service' || !tags.highway ? 3.5 : 5;
}

/** Высота арки без maxheight, м: не выше первого этажа здания. */
export const PASSAGE_HEIGHT = 3.5;

/**
 * Высота арки по тегам пути; undefined — не задана (берётся по первому этажу здания). Рельсы без maxheight —
 * по габариту (контактная сеть железной дороги выше этажа: electrified=no — ниже).
 */
export function passageHeight(tags: Record<string, string>): number | undefined {
  const h = parseLength(tags['maxheight:physical']) ?? parseLength(tags.maxheight);
  if (h && h > 1 && h < 20) return h;
  const rail = tags.railway && RAIL_PASSAGE[tags.railway];
  if (!rail) return;
  return tags.railway === 'rail' && tags.electrified === 'no' ? 5.5 : rail.height;
}

/**
 * Площадь дорожного покрытия (слой дорог): контуры проезжей части (area:highway), пешеходные площади и площадки,
 * платформы, наземные парковки, аэродромные покрытия. island — островок безопасности: вырез в покрытии.
 */
export interface RoadArea {
  id: number;
  type: 'node' | 'way' | 'relation';
  tags: Record<string, string>;
  kind: RoadAreaKind;
  /** Для линий (бордюр, ограждение) и точек (узел с kerb=*) — одно «кольцо» с их координатами, без замыкания. */
  polygons: { outer: LonLat[]; inners: LonLat[][] }[];
}
/**
 * Покрытия рисуются; остальное — разделители для заполнения щелей между лентами: verge — газон (не заполнять), kerb —
 * линия бордюра, divider — ограждение (не заполнять), kerb_point — узел с kerb=* (высота бордюра на переходе).
 */
export type RoadAreaKind = 'carriageway' | 'pedestrian' | 'parking' | 'platform' | 'aeroway' | 'island' | 'verge' | 'kerb' | 'divider' | 'kerb_point';
/** Виды, которые рисуются как покрытие. */
export const SURFACE_KINDS = new Set<RoadAreaKind>(['carriageway', 'pedestrian', 'parking', 'platform', 'aeroway']);

/** Высота бордюра, м: kerb:height, иначе по kerb=* (raised — у остановок, regular, rolled, lowered, flush). */
export function kerbHeight(tags: Record<string, string>): number {
  const h = parseLength(tags['kerb:height']);
  if (h !== undefined && h >= 0 && h < 1) return h;
  switch (tags.kerb) {
    case 'raised': return 0.2;
    case 'rolled': return 0.1;
    case 'lowered': return 0.03;
    case 'flush': case 'no': return 0;
    default: return 0.15;
  }
}

const AREA_HIGHWAY_PATHS = new Set(['footway', 'pedestrian', 'cycleway', 'path', 'steps', 'bridleway', 'footway;cycleway']);
const PARKING_SMALL = new Set(['parking_space', 'bicycle_parking', 'motorcycle_parking']);

/**
 * Вид площади покрытия по тегам; undefined — не площадь покрытия. closed — путь замкнут (у отношений — всегда):
 * платформы и аэродромные полосы бывают и линиями. Не на земле (мост, тоннель, layer ≠ 0, под землёй, в здании) —
 * пока не рисуем.
 */
export function roadAreaKind(tags: Record<string, string> | undefined, closed = true): RoadAreaKind | undefined {
  if (!tags || !closed) return;
  if (tags.building || isIndoorRoad(tags) || tags.location === 'underground' || tags.location === 'rooftop') return;
  if (isBridge(tags) || isTunnel(tags) || (Number.parseFloat(tags.layer ?? '0') || 0) !== 0) return;
  const ah = tags['area:highway'];
  if (ah === 'verge' || tags.landuse === 'grass') return 'verge';
  if (ah) return ah === 'traffic_island' ? 'island' : AREA_HIGHWAY_PATHS.has(ah) ? 'pedestrian' : 'carriageway';
  const h = tags.highway;
  if (h === 'platform') return 'platform';
  if (tags.area === 'yes' && (h === 'pedestrian' || h === 'footway' || h === 'track' || h === 'service')) return h === 'pedestrian' || h === 'footway' ? 'pedestrian' : 'carriageway';
  if (tags.place === 'square') return 'pedestrian';
  if (tags.public_transport === 'platform' || tags.railway === 'platform') return 'platform';
  if (tags.amenity === 'parking') return !tags.parking || tags.parking === 'surface' || tags.parking === 'lane' || tags.parking === 'street_side' ? 'parking' : undefined;
  if (PARKING_SMALL.has(tags.amenity)) return 'parking';
  if (tags.aeroway === 'apron' || ((tags.aeroway === 'runway' || tags.aeroway === 'taxiway') && tags.area === 'yes')) return 'aeroway';
}

/** Площади покрытия из ответа /map: замкнутые пути и мультиполигоны (неполные — пропускаем). */
export function parseRoadAreas(elements: OsmElement[]): RoadArea[] {
  const nodes = new Map<number, OsmNode>();
  const ways = new Map<number, OsmWay>();
  for (const e of elements) { if (e.type === 'node') nodes.set(e.id, e); else if (e.type === 'way') ways.set(e.id, e); }
  const ring = (ids: number[]): LonLat[] | undefined => {
    const out: LonLat[] = [];
    for (const id of ids) { const n = nodes.get(id); if (!n) return; out.push([n.lon, n.lat]); }
    return out.length >= 4 ? out : undefined;
  };
  const out: RoadArea[] = [];
  for (const w of ways.values()) {
    const closed = w.nodes.length >= 4 && w.nodes[0] === w.nodes[w.nodes.length - 1];
    const kind = roadAreaKind(w.tags, closed);
    if (!kind) continue;
    const outer = ring(w.nodes);
    if (outer) out.push({ id: w.id, type: 'way', tags: w.tags!, kind, polygons: [{ outer, inners: [] }] });
  }
  // Разделители: бордюры и ограждения (линии), узлы с kerb=* (переходы)
  for (const w of ways.values()) {
    const b = w.tags?.barrier;
    const kind = b === 'kerb' ? 'kerb' : b === 'guard_rail' || b === 'jersey_barrier' ? 'divider' : undefined;
    if (!kind) continue;
    const pts: LonLat[] = [];
    for (const id of w.nodes) { const n = nodes.get(id); if (n) pts.push([n.lon, n.lat]); }
    if (pts.length >= 2) out.push({ id: w.id, type: 'way', tags: w.tags!, kind, polygons: [{ outer: pts, inners: [] }] });
  }
  for (const n of nodes.values()) if (n.tags?.kerb) out.push({ id: n.id, type: 'node', tags: n.tags, kind: 'kerb_point', polygons: [{ outer: [[n.lon, n.lat]], inners: [] }] });
  for (const r of elements) {
    if (r.type !== 'relation' || r.tags?.type !== 'multipolygon') continue;
    const kind = roadAreaKind(r.tags);
    if (!kind) continue;
    const segs = { outer: [] as number[][], inner: [] as number[][] };
    let incomplete = false;
    for (const m of r.members) {
      if (m.type !== 'way') continue;
      const w = ways.get(m.ref);
      if (!w) { incomplete = true; break; }
      (m.role === 'inner' ? segs.inner : segs.outer).push(w.nodes);
    }
    const outers = incomplete ? null : joinRings(segs.outer), inners = incomplete ? null : joinRings(segs.inner);
    if (!outers || !inners) continue;
    const polygons: RoadArea['polygons'] = [];
    for (const ids of outers) { const o = ring(ids); if (o) polygons.push({ outer: o, inners: [] }); }
    for (const ids of inners) {
      const inner = ring(ids);
      const p = inner && polygons.find((q) => pointInRing(inner[0], q.outer));
      if (p) p.inners.push(inner!);
    }
    if (polygons.length) out.push({ id: r.id, type: 'relation', tags: r.tags, kind, polygons });
  }
  return out;
}

/** Въезд/вход на уровне земли: entrance=* (кроме no) или amenity=parking_entrance. */
function isEntranceNode(tags: Record<string, string> | undefined): boolean {
  return !!tags && ((!!tags.entrance && tags.entrance !== 'no') || tags.amenity === 'parking_entrance');
}

const FOOT_LINE = new Set(['footway', 'path', 'steps', 'cycleway', 'bridleway', 'corridor']);
/** Виды линий для раздельного показа (отладка дорог): автодороги, пешеходные (и вело) дорожки, ж/д, трамвай, метро, indoor. */
export type RoadLineKind = 'road' | 'foot' | 'rail' | 'tram' | 'subway' | 'indoor';
export const ROAD_LINE_KINDS: RoadLineKind[] = ['road', 'foot', 'rail', 'tram', 'subway', 'indoor'];
export function roadLineKind(tags: Record<string, string>): RoadLineKind {
  if (isIndoorRoad(tags) && !isRailTags(tags)) return 'indoor';
  if (tags.railway === 'tram') return 'tram';
  if (tags.railway === 'subway') return 'subway';
  if (isRailTags(tags)) return 'rail';
  return FOOT_LINE.has(tags.highway) ? 'foot' : 'road';
}
