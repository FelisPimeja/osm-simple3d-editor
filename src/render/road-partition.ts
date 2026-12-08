import { Clipper, FillRule, Paths64, type Path64 as JsPath64 } from 'clipper2-js';

/**
 * Разбивка поверхности дорог на куски встык: каждый кусок принадлежит ровно одному объекту, перекрытий нет —
 * без z-fighting, и клик выбирает то, что видно.
 *
 * Объект задаёт контур (footprint) и приоритет; меньший prio — важнее. Кусок объекта = его контур минус всё, что уже
 * забрали объекты важнее. Считается по ячейкам сетки (в ячейке — только задевающие её контуры) в целых миллиметрах
 * операциями Clipper2 (PolyOps): wasm-сборкой оригинального Clipper2, если она загружена (setPolyOps), иначе
 * JS-портом clipper2-js.
 */
export interface Footprint {
  /** Владелец: номер пути (≥ 0) или метка площади −(i + 1) — как в RoadPart.ways. */
  owner: number;
  prio: number;
  /** Контур в метрах сцены: внешнее кольцо и дыры. */
  shape: [number, number][][];
}

/** Кусок владельца: многоугольники с дырами (кольца — в метрах, без повтора первой точки). */
export interface OwnedPiece { owner: number; polygons: { outer: [number, number][]; holes: [number, number][][] }[] }

/** Точка и контур в целых мм. */
export interface IPt { x: number; y: number }
export type IPath = IPt[];

/**
 * Операции над многоугольниками (заливка NonZero; внешние кольца результата положительные, дыры — отрицательные).
 * Входы не меняются и не запоминаются: результат — новые массивы.
 */
export interface PolyOps {
  union(subject: IPath[]): IPath[];
  intersect(subject: IPath[], clip: IPath[]): IPath[];
  difference(subject: IPath[], clip: IPath[]): IPath[];
  /** Упрощение: убрать вершины ближе epsilon (мм) к прямой соседей. */
  simplify(paths: IPath[], epsilon: number): IPath[];
}

/**
 * JS-порт (clipper2-js 1.2.4). Он держит ссылки на точки входа и портит их — поэтому на вход всегда копии (один контур
 * у нас идёт в несколько вызовов; испорченные точки зацикливали следующий). Но и на чистых данных он изредка
 * зацикливается в объединении (почти совпадающие вершины) — wasm-сборка оригинала на тех же данных считает.
 */
const jsPaths = (ps: IPath[]): Paths64 => { const out = new Paths64(); for (const p of ps) out.push(p.map((q) => ({ x: q.x, y: q.y })) as JsPath64); return out; };
const jsOut = (ps: Paths64): IPath[] => ps.map((p) => p.map((q) => ({ x: q.x, y: q.y })));
export const jsPolyOps: PolyOps = {
  union: (s) => jsOut(Clipper.Union(jsPaths(s), undefined, FillRule.NonZero)),
  intersect: (s, c) => jsOut(Clipper.Intersect(jsPaths(s), jsPaths(c), FillRule.NonZero)),
  difference: (s, c) => jsOut(Clipper.Difference(jsPaths(s), jsPaths(c), FillRule.NonZero)),
  simplify: (ps, eps) => jsOut(Clipper.simplifyPaths(jsPaths(ps), eps, true)),
};

let ops: PolyOps = jsPolyOps;
/** Чем считать разбивку (воркер дорог ставит wasm, когда он загрузился). */
export function setPolyOps(o: PolyOps) { ops = o; }
export const polyOpsName = () => (ops === jsPolyOps ? 'clipper2-js' : 'clipper2-wasm');

/** Сторона ячейки, м, и масштаб целых координат (мм). */
const CELL_M = 64;
const SCALE = 1000;
/** Привязка координат: шагов на метр (1 см). */
const SNAP = 100;

/** Удвоенная площадь со знаком (положительная — против часовой при y вверх). */
const area = (p: IPath) => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y); return -a / 2; };
const toPath = (ring: [number, number][], positive: boolean): IPath => {
  // Сетка 1 см: почти совпадающие края (лента и перекрёсток, расходятся на доли мм) совпадают точно
  const p = ring.map(([x, y]) => ({ x: Math.round(x * SNAP) * (SCALE / SNAP), y: Math.round(y * SNAP) * (SCALE / SNAP) }));
  if (area(p) > 0 !== positive) p.reverse();
  return p;
};
/** Без повторов подряд идущих точек. */
const dedupe = (p: IPath): IPath => p.filter((q, i) => { const r = p[(i + p.length - 1) % p.length]; return i === 0 ? !(q.x === p[p.length - 1].x && q.y === p[p.length - 1].y) || p.length === 1 : !(q.x === r.x && q.y === r.y); });
/** Точка внутри кольца (чёт-нечет). */
function inRing(pt: IPt, ring: IPath): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
/** Строго выпуклый треугольник или четырёхугольник (положительный), каждая вершина дальше eps от прямой через соседей. */
function cleanConvex(p: IPath, eps: number): boolean {
  const n = p.length;
  if (n < 3 || n > 4) return false; // у 5+ вершин «звезда» тоже поворачивает в одну сторону
  for (let i = 0; i < n; i++) {
    const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const l = Math.hypot(c.x - a.x, c.y - a.y);
    if (!(cross > 0) || cross / l <= eps) return false;
  }
  return true;
}
const fromPath = (p: IPath): [number, number][] => p.map((q) => [q.x / SCALE, q.y / SCALE] as [number, number]);

/**
 * Разность многоугольников (кольца в метрах: внешнее и дыры) — на Clipper2, как разбивка. polygon-clipping на
 * некоторых площадях area:highway с десятком вырезов зацикливался, и сборка дорог висла (relation 3006503).
 * Результат — многоугольники с замкнутыми кольцами (как у polygon-clipping).
 */
export function polygonDifference(subject: [number, number][][][], clip: [number, number][][][]): [number, number][][][] {
  const paths = (pols: [number, number][][][]) => pols.flatMap((pol) => pol.map((ring, i) => dedupe(toPath(ring, i === 0))).filter((p) => p.length >= 3));
  const out = ops.difference(paths(subject), paths(clip));
  const outers = out.filter((p) => area(p) > 0), holes = out.filter((p) => area(p) <= 0);
  const pols: IPath[][] = outers.map((o) => [o]);
  // Дыра — тому внешнему кольцу, внутри которого её точка (из нескольких — меньшему)
  for (const h of holes) {
    let best = -1, bestA = Infinity;
    outers.forEach((o, i) => { const a = area(o); if (a < bestA && inRing(h[0], o)) { best = i; bestA = a; } });
    if (best >= 0) pols[best].push(h);
  }
  const close = (r: [number, number][]) => [...r, r[0]];
  return pols.map((pol) => pol.map((r) => close(fromPath(r))));
}

/**
 * Без шипов: вершина, где контур разворачивается назад по той же прямой (ленты касаются по ребру, но их углы не
 * совпали — объединение оставляет нулевой ширины «туда и обратно» вдоль шва).
 */
function despike(p: IPath): IPath {
  const q = p.slice();
  for (let changed = true; changed && q.length >= 3;) {
    changed = false;
    for (let i = 0; i < q.length && q.length >= 3; i++) {
      const a = q[(i + q.length - 1) % q.length], b = q[i], c = q[(i + 1) % q.length];
      const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
      const cross = ux * vy - uy * vx, l = Math.hypot(ux, uy) * Math.hypot(vx, vy);
      // Почти совпавшие точки (до 5 мм) — одна: у шипа вершина бывает из двух таких
      const same = Math.hypot(c.x - b.x, c.y - b.y) <= 5;
      // Разворот: почти коллинеарно (до 1 мм отклонения на мм длины) и назад
      if (same || (Math.abs(cross) <= l * 1e-3 && ux * vx + uy * vy < 0)) { q.splice(i, 1); changed = true; i--; }
    }
  }
  return q;
}

/** Объединение колец (отладка: слитые ленты): многоугольники — внешнее кольцо и дыры, кольца не замкнуты. */
export function unionRings(rings: [number, number][][]): { outer: [number, number][]; holes: [number, number][][] }[] {
  const paths = rings.map((r) => dedupe(toPath(r, true))).filter((p) => p.length >= 3 && area(p) !== 0);
  const out = ops.union(paths).map((p) => despike(dedupe(p))).filter((p) => p.length >= 3);
  const outers = out.filter((p) => area(p) > 0), holes = out.filter((p) => area(p) < 0);
  const pols = outers.map((o) => ({ o, outer: fromPath(o), holes: [] as [number, number][][] }));
  for (const h of holes) {
    let best = -1, bestA = Infinity;
    pols.forEach((pl, i) => { const a = area(pl.o); if (a < bestA && inRing(h[0], pl.o)) { best = i; bestA = a; } });
    if (best >= 0) pols[best].holes.push(fromPath(h));
  }
  return pols.map(({ outer, holes: hs }) => ({ outer, holes: hs }));
}

/** Многоугольники (внешнее кольцо и дыры) — в порядок: самопересечения после правки контура снимаются объединением. */
export function cleanPolygons(pols: { outer: [number, number][]; holes: [number, number][][] }[]): { outer: [number, number][]; holes: [number, number][][] }[] {
  const paths = pols.flatMap((pl) => [dedupe(toPath(pl.outer, true)), ...pl.holes.map((h) => dedupe(toPath(h, false)))]).filter((p) => p.length >= 3);
  const out = ops.union(paths).map((p) => despike(dedupe(p))).filter((p) => p.length >= 3);
  const outers = out.filter((p) => area(p) > 0), holes = out.filter((p) => area(p) < 0);
  const res = outers.map((o) => ({ o, outer: fromPath(o), holes: [] as [number, number][][] }));
  for (const h of holes) {
    let best = -1, bestA = Infinity;
    res.forEach((pl, i) => { const a = area(pl.o); if (a < bestA && inRing(h[0], pl.o)) { best = i; bestA = a; } });
    if (best >= 0) res[best].holes.push(fromPath(h));
  }
  return res.map(({ outer, holes: hs }) => ({ outer, holes: hs }));
}

/** Замер последней разбивки (мс): подготовка контуров и ячейки. */
export const partitionStats = { prep: 0, cells: 0, fps: 0, quads: 0 };
export function partition(fps: Footprint[]): OwnedPiece[] {
  const t0 = performance.now();
  partitionStats.fps = fps.length; partitionStats.quads = fps.filter((f) => f.shape.length === 1 && f.shape[0].length === 4).length;
  const cells = new Map<number, number[]>();
  const key = (gx: number, gy: number) => gx * 1_000_003 + gy;
  // Контур в целых координатах: внешнее кольцо положительное, дыры — отрицательные (заливка NonZero). Вырожденные
  // кольца (повторы точек, нулевая площадь — у кусков перекрёстков бывают) — долой; внешнее выродилось — контура нет.
  // Зубцы мельче 1 см и самопересечения — упростить и нормализовать объединением
  const paths: IPath[][] = fps.map((fp) => {
    const rings = fp.shape.map((ring, i) => ({ p: dedupe(toPath(ring, i === 0)), outer: i === 0 }))
      .filter((r) => r.p.length >= 3 && area(r.p) !== 0);
    if (!rings[0]?.outer) return [];
    // Большинство контуров — четырёхугольники лент: выпуклый без вершин ближе 1 см к прямой соседей упрощение и
    // объединение не меняют — без двух вызовов Clipper на каждый (десятки тысяч на сеть)
    if (rings.length === 1 && cleanConvex(rings[0].p, 10)) return [rings[0].p];
    return ops.union(ops.simplify(rings.map((r) => r.p), 10));
  });
  fps.forEach((fp, i) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of fp.shape[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (!Number.isFinite(x0)) return;
    for (let gx = Math.floor(x0 / CELL_M); gx <= Math.floor(x1 / CELL_M); gx++) for (let gy = Math.floor(y0 / CELL_M); gy <= Math.floor(y1 / CELL_M); gy++) {
      const k = key(gx, gy), l = cells.get(k);
      if (l) l.push(i); else cells.set(k, [i]);
    }
  });
  const out: OwnedPiece[] = [];
  const t1 = performance.now();
  partitionStats.prep = Math.round(t1 - t0);
  for (const [k, list] of cells) {
    const gx = Math.round(k / 1_000_003), gy = k - gx * 1_000_003;
    const a0 = gx * CELL_M * SCALE, b0 = gy * CELL_M * SCALE, a1 = a0 + CELL_M * SCALE, b1 = b0 + CELL_M * SCALE;
    const cellPath: IPath[] = [[{ x: a0, y: b0 }, { x: a1, y: b0 }, { x: a1, y: b1 }, { x: a0, y: b1 }]];
    // Контуры одного владельца с одним приоритетом (ленты из многих участков) — вместе: заливка NonZero их объединит
    const groups = new Map<string, { owner: number; prio: number; idx: number[] }>();
    for (const i of list) {
      const g = `${fps[i].prio}|${fps[i].owner}`;
      const e = groups.get(g);
      if (e) e.idx.push(i); else groups.set(g, { owner: fps[i].owner, prio: fps[i].prio, idx: [i] });
    }
    const ordered = [...groups.values()].sort((a, b) => a.prio - b.prio || a.owner - b.owner);
    /** Занятое: многоугольник (внешнее кольцо и его дыры — вместе, иначе одинокая дыра считалась бы занятой). */
    const taken: { ps: IPath[]; box: number[] }[] = [];
    const boxOf = (ps: IPath[]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ps) for (const q of p) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
      return [x0, y0, x1, y1];
    };
    for (const g of ordered) {
      const subject: IPath[] = [];
      for (const i of g.idx) for (const p of paths[i]) subject.push(p);
      if (!subject.length) continue;
      // Группа целиком в ячейке — без отсечения (заливка NonZero объединит её контуры при вычитании)
      const sb = boxOf(subject);
      const inside = sb[0] >= a0 && sb[2] <= a1 && sb[1] >= b0 && sb[3] <= b1;
      const clipped = inside ? subject : ops.intersect(subject, cellPath);
      if (!clipped.length) continue;
      // Вычитаем только занятое, что задевает группу по габаритам
      const [gx0, gy0, gx1, gy1] = boxOf(clipped);
      const clipSet: IPath[] = [];
      for (const t of taken) if (t.box[0] <= gx1 && t.box[2] >= gx0 && t.box[1] <= gy1 && t.box[3] >= gy0) clipSet.push(...t.ps);
      // Плоский результат и иерархия сами: внешние кольца положительные, дыры — отрицательные
      const flat = clipSet.length ? ops.difference(clipped, clipSet) : ops.union(clipped);
      const rings = flat.map(dedupe).filter((p) => p.length >= 3);
      const outers = rings.filter((p) => area(p) > 0), holes = rings.filter((p) => area(p) < 0);
      const polygons: OwnedPiece['polygons'] = outers.map((o) => ({ outer: fromPath(o), holes: [] }));
      const groupsOut: IPath[][] = outers.map((o) => [o]);
      for (const h of holes) {
        // Дыра — в наименьшем внешнем кольце, которое содержит её точку
        let best = -1, bestArea = Infinity;
        outers.forEach((o, i) => { const a = area(o); if (a < bestArea && inRing(h[0], o)) { best = i; bestArea = a; } });
        if (best >= 0) { polygons[best].holes.push(fromPath(h)); groupsOut[best].push(h); }
      }
      if (!polygons.length) continue;
      out.push({ owner: g.owner, polygons });
      for (const ps of groupsOut) taken.push({ ps, box: boxOf([ps[0]]) });
    }
  }
  partitionStats.cells = Math.round(performance.now() - t1);
  return out;
}
