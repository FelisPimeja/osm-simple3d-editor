/**
 * Расчёты indoor без здания — чистые, без состояния редактора: отнесение indoor к зданиям (detached) и связные
 * комплексы. Считаются в воркере (indoor-worker.ts) для карты — сотни мс на тайловой догрузке; режим здания зовёт их
 * синхронно (main.ts).
 */
import { isBareTransit, pointInRingFast, type Feature3D, type IndoorFeature, type LonLat, type Polygon } from '../osm/model';
import { indoorAnchor } from '../edit/indoor-anchor';

type Bbox = [number, number, number, number];
export const COMPLEX_PREFIX = 'indoor-complex:';

/** Площадь кольца lon/lat, м² (локально плоская проекция). */
export function geoRingArea(ring: LonLat[]): number {
  if (ring.length < 3) return 0;
  const k = Math.cos((ring[0][1] * Math.PI) / 180) * 111320, m = 110540;
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] * k) * (ring[i][1] * m) - (ring[i][0] * k) * (ring[j][1] * m);
  return Math.abs(a) / 2;
}
export const polyArea = (p: Polygon) => geoRingArea(p.outer) - p.inners.reduce((s, r) => s + geoRingArea(r), 0);

export function nearRing([x, y]: LonLat, ring: LonLat[], tol: number): boolean {
  const metresPerLon = 111_320 * Math.cos(y * Math.PI / 180);
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const dx = (b[0] - a[0]) * metresPerLon, dy = (b[1] - a[1]) * 111_320;
    const px = (x - a[0]) * metresPerLon, py = (y - a[1]) * 111_320;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - t * dx, py - t * dy) <= tol;
  });
}

function featureBox(f: Feature3D): Bbox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of f.polygons[0].outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}

/**
 * Связные компоненты indoor-объектов: общие узлы (кроме skip — узлов контуров зданий: граница здания разрывает
 * связность) и вложение в помещение, площадку, коридор или этаж на общем уровне. Возвращает find(i) → корень.
 */
export function indoorComponents(fs: IndoorFeature[], skip?: Set<number>, apart?: (a: number, b: number) => boolean): (i: number) => number {
  const parent = fs.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  // apart — связь через границу здания: не склеивает (её видит вызывающий)
  const join = (a: number, b: number) => { if (apart?.(a, b)) return; const x = find(a), y = find(b); if (x !== y) parent[x] = y; };
  const byNode = new Map<number, number>();
  // Точки (двери, кассы, магазины) не связывают: дверь — общий узел стен по обе стороны, через неё склеились бы
  // соседние здания и метро; точка лишь присоединяется к тому, в чём лежит (ниже)
  fs.forEach((f, i) => {
    if (f.point) return;
    for (const p of f.polygons) for (const id of [...(p.outerIds ?? []), ...(p.innerIds ?? []).flat()]) {
      if (skip?.has(id)) continue;
      const j = byNode.get(id);
      if (j === undefined) byNode.set(id, i); else join(i, j);
    }
  });
  const CELL = 0.0005, grid = new Map<string, number[]>(), boxes: Bbox[] = [];
  fs.forEach((f, i) => {
    if (f.line || f.point || !f.polygons.length || !(f.kind === 'level' || f.kind === 'room' || f.kind === 'area' || f.kind === 'corridor')) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of f.polygons) for (const [x, y] of p.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    boxes[i] = [x0, y0, x1, y1];
    for (let a = Math.floor(x0 / CELL); a <= Math.floor(x1 / CELL); a++) for (let b = Math.floor(y0 / CELL); b <= Math.floor(y1 / CELL); b++) {
      const k = `${a},${b}`; const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]);
    }
  });
  fs.forEach((f, i) => {
    const p = indoorAnchor(f);
    if (!p) return;
    // Рамка — до точной проверки: в ячейке десятки помещений, а pointInRing по этажу в сотни вершин дорог
    const j = (grid.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? []).find((j) => {
      if (j === i) return false;
      const b = boxes[j];
      return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]
        && fs[j].levels.some((n) => f.levels.includes(n)) && fs[j].polygons.some((q) => pointInRingFast(p, q.outer));
    });
    if (j !== undefined) join(i, j);
  });
  // Стены-линии вокруг неразмеченного помещения: замкнуты сами на себя, без общих узлов с соседями, а первая
  // точка — в щели толщины стены, ни в чьём полигоне. Их место — по любой вершине внутри полигона или у его
  // края (до толщины стены); иначе они уходят в отдельный «комплекс» и пропадают с плана
  const WALL_REACH = 1.5;
  fs.forEach((f, i) => {
    if (!f.line || f.kind !== 'wall') return;
    for (const p of f.polygons[0]?.outer ?? []) {
      const j = (grid.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? []).find((j) => j !== i
        && fs[j].levels.some((n) => f.levels.includes(n))
        && fs[j].polygons.some((q) => pointInRingFast(p, q.outer) || nearRing(p, q.outer, WALL_REACH)));
      if (j !== undefined) { join(i, j); return; }
    }
  });
  return find;
}

/**
 * Постоянный ключ комплекса без здания — его самый старый объект OSM: отношение с наименьшим id, иначе путь, иначе
 * точка. Новые объекты получают бóльшие id, так что ключ не меняется, пока комплекс дополняют или делят;
 * меняется, только если удалят сам якорь. Правленные в сессии (отрицательные id) якорем не бывают, пока есть другие.
 */
export function complexAnchor(features: IndoorFeature[]): string {
  const rank = { relation: 0, way: 1, node: 2 } as Record<string, number>;
  const parse = (k: string) => { const [type, id] = k.replace('#poi', '').split('/'); return { k: `${type}/${id}`, type, id: Number(id) }; };
  const all = features.map((f) => parse(f.key)).filter((x) => Number.isFinite(x.id));
  const pool = all.some((x) => x.id > 0) ? all.filter((x) => x.id > 0) : all;
  pool.sort((a, b) => (rank[a.type] ?? 3) - (rank[b.type] ?? 3) || Math.abs(a.id) - Math.abs(b.id));
  return pool[0]?.k ?? features.map((f) => f.key).sort()[0];
}

export function orphanComplexesOf(fs: IndoorFeature[]): { key: string; features: IndoorFeature[]; box: Bbox }[] {
  const find = indoorComponents(fs);
  const groups = new Map<number, IndoorFeature[]>();
  fs.forEach((f, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(f); });
  return [...groups.values()].map((features) => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const f of features) for (const p of f.polygons) for (const [x, y] of p.outer) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    return { key: COMPLEX_PREFIX + complexAnchor(features), features, box: [w, s, e, n] as Bbox };
  }).filter((c) => Number.isFinite(c.box[0]));
}


/**
 * Indoor под зданием, но не его (см. detachedIndoor в main.ts): fsAll — indoor области, buildingsAll — объёмы с
 * контурами в ней, groupKeys — ключ отношения здания по ключу объёма (у кого оно есть).
 */
export function computeDetached(fsAll: IndoorFeature[], buildingsAll: Feature3D[], groupKeys: Map<string, string>): Set<string> {
  // Все загруженные объёмы с контурами: голый контур отношения (вокзал) не рисуется, но indoor в нём — его
  const buildings = buildingsAll;
  const CELL = 0.0005, grid = new Map<string, Feature3D[]>(), wall = new Set<number>();
  for (const f of buildings) {
    for (const p of f.polygons) for (const id of [...(p.outerIds ?? []), ...(p.innerIds ?? []).flat()]) wall.add(id);
    const [x0, y0, x1, y1] = featureBox(f);
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) {
      const k = `${i},${j}`; const a = grid.get(k); if (a) a.push(f); else grid.set(k, [f]);
    }
  }
  const fs = fsAll.filter((f) => !isBareTransit(f));
  // Рамки колец зданий — точка проверяется только кольцами, в рамку которых попала; ключ здания — один раз на объект
  const ringBoxes = new Map<Feature3D, { r: LonLat[]; b: Bbox }[]>();
  const ringsOf = (x: Feature3D) => {
    let v = ringBoxes.get(x);
    if (!v) ringBoxes.set(x, v = x.polygons.map((q) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [a, c] of q.outer) { x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, c); y1 = Math.max(y1, c); }
      return { r: q.outer, b: [x0, y0, x1, y1] as Bbox };
    }));
    return v;
  };
  const inside = (x: Feature3D, p: LonLat) => ringsOf(x).some(({ r, b: bb }) => p[0] >= bb[0] && p[0] <= bb[2] && p[1] >= bb[1] && p[1] <= bb[3] && pointInRingFast(p, r));
  // Дом — группа (отношение), иначе контур здания, иначе сама часть: часть без отношения лежит в своём контуре,
  // так что точка в ней попадёт и в него. implicitBuilding (поиск частей вокруг контура) на тысячи зданий — секунды
  const rank = (x: Feature3D) => groupKeys.has(x.key) ? 0 : x.tags.building && x.tags.building !== 'no' && !x.tags['building:part'] ? 1 : 2;
  const buildingAt = (p: LonLat) => {
    let best: Feature3D | undefined, br = 3;
    for (const x of grid.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? []) {
      const rx = rank(x);
      if (rx < br && inside(x, p)) { best = x; br = rx; if (!rx) break; }
    }
    return best;
  };
  const keys = new Map<string, string>();
  const keyOf = (x: Feature3D) => {
    let k = keys.get(x.key);
    if (k === undefined) keys.set(x.key, k = groupKeys.get(x.key) ?? x.key);
    return k;
  };
  const keyAt = (p: LonLat) => { const x = buildingAt(p); return x && keyOf(x); };
  // Дом объекта — здание, где хотя бы половина его вершин (и якорь); платформа под вокзалом краем — не его
  const anchorAt = fs.map((f) => { const p = indoorAnchor(f); return p ? buildingAt(p) : undefined; });
  const anchorIn = anchorAt.map((x) => x && keyOf(x));
  const home = fs.map((f, i) => {
    const own = anchorIn[i], first = anchorAt[i];
    if (!own || !first || f.line || f.point || !f.polygons.length) return own;
    // Сначала — кольца того же объёма, что и у якоря (почти всегда он); счёт обрывается, как только исход ясен
    const pts = [...f.polygons.flatMap((p) => p.outer), indoorAnchor(f)!], need = pts.length / 2;
    let yes = 0, no = 0;
    for (const q of pts) {
      // Вершина на стене (контур этажа по контуру здания) — внутри: точка ровно на границе даёт случайный ответ
      if (inside(first, q) || keyAt(q) === own || ringsOf(first).some(({ r }) => nearRing(q, r, 0.3))) yes++; else no++;
      if (yes >= need) return own;
      if (no > pts.length - need) return undefined;
    }
    return yes >= need ? own : undefined;
  });
  const area = fs.map((f) => f.line || f.point ? 0 : f.polygons.reduce((a, p) => a + polyArea(p), 0));
  const cut: [number, number][] = [];
  const find = indoorComponents(fs, wall, (a, c) => { if (home[a] === home[c]) return false; cut.push([a, c]); return true; });
  const compArea = new Map<number, number>();
  fs.forEach((_, i) => compArea.set(find(i), (compArea.get(find(i)) ?? 0) + area[i]));
  // Кусок в здании, связанный через его границу с внешним комплексом втрое больше себя (колонны станции под
  // вокзалом), — часть того комплекса
  const outsideLinked = new Map<number, Set<number>>();
  for (const [a, c] of cut) {
    const [inn, out] = home[a] && !home[c] ? [a, c] : home[c] && !home[a] ? [c, a] : [-1, -1];
    if (inn < 0) continue;
    const r = find(inn);
    (outsideLinked.get(r) ?? outsideLinked.set(r, new Set()).get(r)!).add(find(out));
  }
  const candidates = new Set<number>();
  for (const [r, outs] of outsideLinked) {
    const outArea = [...outs].reduce((a, o) => a + (compArea.get(o) ?? 0), 0);
    if (outArea > 3 * (compArea.get(r) ?? 0)) candidates.add(r);
  }
  // …и только если на всех его уровнях у здания больше ничего нет: двери и стены вокзала на 0 связаны с площадью
  // снаружи, но этаж 0 — его; колонны станции на -4 — нет
  const levelsOf = new Map<string, Set<number>>();
  fs.forEach((f, i) => { const h = home[i]; if (h && !candidates.has(find(i))) for (const n of f.levels) (levelsOf.get(h) ?? levelsOf.set(h, new Set()).get(h)!).add(n); });
  const members = new Map<number, number[]>();
  fs.forEach((_, i) => { const r = find(i); if (candidates.has(r)) (members.get(r) ?? members.set(r, []).get(r)!).push(i); });
  const moved = new Set<number>();
  for (const [r, idx] of members) {
    const kept = levelsOf.get(home[idx[0]]!);
    if (!kept || idx.every((i) => fs[i].levels.every((n) => !kept.has(n)))) moved.add(r);
  }
  const detached = new Set<string>();
  // Не принадлежит ни одному зданию — тоже: выгрузка здания (его собственный запрос) даёт ту же платформу
  // с другой геометрией мультиполигона, и по ней она «в здании»
  // Точки и линии (двери и стены по контуру) лежат на самой границе — по ним дом не определить, их не трогаем
  // Контур этажа (indoor=level) в здании — этаж этого здания, внешнему комплексу его не отдаём; вместе с ним —
  // объекты того же этажа, целиком лежащие в нём
  const outlines = fs.map((f, i) => i).filter((i) => fs[i].kind === 'level' && home[i] && !fs[i].line && fs[i].polygons.length);
  const within = (f: IndoorFeature, o: IndoorFeature) => {
    const pts = f.point ? [f.point] : f.polygons.flatMap((p) => p.outer);
    return pts.length > 0 && pts.every((q) => o.polygons.some((p) => pointInRingFast(q, p.outer) || nearRing(q, p.outer, 0.05)));
  };
  const kept = new Set(outlines);
  if (outlines.length) fs.forEach((f, i) => {
    if (kept.has(i) || !moved.has(find(i))) return;
    if (outlines.some((o) => (home[o] === home[i] || f.point || f.line) && fs[o].levels.some((n) => f.levels.includes(n)) && within(f, fs[o]))) kept.add(i);
  });
  fs.forEach((f, i) => { if ((!home[i] && !f.point && !f.line) || (moved.has(find(i)) && !kept.has(i))) detached.add(f.key); });
  return detached;
}
