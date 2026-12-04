import { Clipper, Clipper64, ClipType, FillRule, Path64, Paths64, PathType, type IPoint64 } from 'clipper2-js';

/**
 * Разбивка поверхности дорог на куски встык: каждый кусок принадлежит ровно одному объекту, перекрытий нет —
 * без z-fighting, и клик выбирает то, что видно.
 *
 * Объект задаёт контур (footprint) и приоритет; меньший prio — важнее. Кусок объекта = его контур минус всё, что уже
 * забрали объекты важнее. Считается по ячейкам сетки (в ячейке — только задевающие её контуры) на Clipper2 в целых
 * миллиметрах: polygon-clipping на городе считал секундами.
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

/** Сторона ячейки, м, и масштаб целых координат (мм). */
const CELL_M = 64;
const SCALE = 1000;
/** Привязка координат: шагов на метр (1 см). */
const SNAP = 100;

const toPath = (ring: [number, number][], positive: boolean): Path64 => {
  // Сетка 1 см: почти совпадающие края (лента и перекрёсток, расходятся на доли мм) совпадают точно — иначе Clipper2
  // на таких щелях зацикливался
  const p = ring.map(([x, y]) => ({ x: Math.round(x * SNAP) * (SCALE / SNAP), y: Math.round(y * SNAP) * (SCALE / SNAP) })) as Path64;
  if (Clipper.isPositive(p) !== positive) p.reverse();
  return p;
};
/** Без повторов подряд идущих точек (Clipper их оставляет). */
const dedupe = (p: Path64): Path64 => p.filter((q, i) => { const r = p[(i + p.length - 1) % p.length]; return i === 0 ? !(q.x === p[p.length - 1].x && q.y === p[p.length - 1].y) || p.length === 1 : !(q.x === r.x && q.y === r.y); }) as Path64;
/** Точка внутри кольца (чёт-нечет). */
function inRing(pt: IPoint64, ring: Path64): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
const fromPath = (p: Path64): [number, number][] => p.map((q) => [q.x / SCALE, q.y / SCALE] as [number, number]);

export function partition(fps: Footprint[]): OwnedPiece[] {
  const cells = new Map<number, number[]>();
  const key = (gx: number, gy: number) => gx * 1_000_003 + gy;
  // Контур в целых координатах: внешнее кольцо положительное, дыры — отрицательные (заливка NonZero)
  // Вырожденные кольца (повторы точек, нулевая площадь — у кусков перекрёстков бывают) Clipper2 зацикливают: в мм
  // без повторов подряд, без площади — долой; внешнее кольцо выродилось — у объекта нет контура
  const paths: Paths64[] = fps.map((fp) => {
    const rings = fp.shape.map((ring, i) => ({ p: dedupe(toPath(ring, i === 0)), outer: i === 0 }))
      .filter((r) => r.p.length >= 3 && Clipper.area(r.p) !== 0);
    if (!rings[0]?.outer) return new Paths64();
    // Зубцы мельче 1 см (углы перекрёстков у почти совпадающих краёв) и самопересечения — тоже петля Clipper2:
    // упростить и нормализовать объединением (внешние кольца положительные, дыры — отрицательные)
    const simple = Clipper.simplifyPaths(rings.map((r) => r.p) as Paths64, 10, true);
    return Clipper.Union(simple, undefined, FillRule.NonZero);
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
  for (const [k, list] of cells) {
    const gx = Math.round(k / 1_000_003), gy = k - gx * 1_000_003;
    // Ячейка — обычным контуром: RectClip64 в clipper2-js 1.2.4 падает на некоторых путях (getIntersection)
    const a0 = gx * CELL_M * SCALE, b0 = gy * CELL_M * SCALE, a1 = a0 + CELL_M * SCALE, b1 = b0 + CELL_M * SCALE;
    const cellPaths = new Paths64();
    cellPaths.push([{ x: a0, y: b0 }, { x: a1, y: b0 }, { x: a1, y: b1 }, { x: a0, y: b1 }] as Path64);
    // Контуры одного владельца с одним приоритетом (ленты из многих участков) — вместе: заливка NonZero их объединит
    const groups = new Map<string, { owner: number; prio: number; idx: number[] }>();
    for (const i of list) {
      const g = `${fps[i].prio}|${fps[i].owner}`;
      const e = groups.get(g);
      if (e) e.idx.push(i); else groups.set(g, { owner: fps[i].owner, prio: fps[i].prio, idx: [i] });
    }
    const ordered = [...groups.values()].sort((a, b) => a.prio - b.prio || a.owner - b.owner);
    /** Уже занятое в ячейке (пересечения не важны: заливка NonZero). */
    /** Занятое: многоугольник (внешнее кольцо и его дыры — вместе, иначе одинокая дыра считалась бы занятой). */
    const taken: { ps: Path64[]; box: number[] }[] = [];
    const boxOf = (ps: Path64[]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ps) for (const q of p) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
      return [x0, y0, x1, y1];
    };
    for (const g of ordered) {
      const subject = new Paths64();
      for (const i of g.idx) for (const p of paths[i]) subject.push(p);
      if (!subject.length) continue;
      // Группа целиком в ячейке — без отсечения (заливка NonZero объединит её контуры при вычитании)
      const sb = boxOf(subject);
      const inside = sb[0] >= a0 && sb[2] <= a1 && sb[1] >= b0 && sb[3] <= b1;
      const clipped = inside ? subject : Clipper.Intersect(subject, cellPaths, FillRule.NonZero);
      if (!clipped.length) continue;
      const c = new Clipper64();
      for (const p of clipped) c.addPath(p, PathType.Subject);
      // Вычитаем только занятое, что задевает группу по габаритам
      const [gx0, gy0, gx1, gy1] = boxOf(clipped);
      let clips = 0;
      const clipSet = new Paths64();
      for (const t of taken) if (t.box[0] <= gx1 && t.box[2] >= gx0 && t.box[1] <= gy1 && t.box[3] >= gy0) { for (const p of t.ps) clipSet.push(p); clips++; }
      // Занятое — сначала одним контуром (объединение, без зубцов мельче 1 см): вычитание многих кусков с почти
      // совпадающими краями зацикливало Clipper2
      if (clips) for (const p of Clipper.simplifyPaths(Clipper.Union(clipSet, undefined, FillRule.NonZero), 10, true)) c.addPath(p, PathType.Clip);
      // executePolyTree в clipper2-js 1.2.4 не работает (false на любом входе) — плоский результат и иерархия сами:
      // у Clipper2 внешние кольца положительные, дыры — отрицательные
      const flat = new Paths64();
      if (!c.execute(clips ? ClipType.Difference : ClipType.Union, FillRule.NonZero, flat)) continue;
      const rings = flat.map(dedupe).filter((p) => p.length >= 3);
      const outers = rings.filter((p) => Clipper.area(p) > 0), holes = rings.filter((p) => Clipper.area(p) < 0);
      const polygons: OwnedPiece['polygons'] = outers.map((o) => ({ outer: fromPath(o), holes: [] }));
      const groupsOut: Path64[][] = outers.map((o) => [o]);
      for (const h of holes) {
        // Дыра — в наименьшем внешнем кольце, которое содержит её точку
        let best = -1, bestArea = Infinity;
        outers.forEach((o, i) => { const a = Clipper.area(o); if (a < bestArea && inRing(h[0], o)) { best = i; bestArea = a; } });
        if (best >= 0) { polygons[best].holes.push(fromPath(h)); groupsOut[best].push(h); }
      }
      if (!polygons.length) continue;
      out.push({ owner: g.owner, polygons });
      for (const ps of groupsOut) taken.push({ ps, box: boxOf([ps[0]]) });
    }
  }
  return out;
}
