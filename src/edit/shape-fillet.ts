import { arcFrame, arcPolyline, arcVertexCount, MAX_ARC_VERTICES } from './shape-arc';

type Point = [number, number];

/** Угол, при котором вершина считается лежащей на прямой: скруглять нечего. */
export const FILLET_STRAIGHT_TOLERANCE = Math.PI / 180;
/** Сколько прямой стороны оставлять до соседней вершины, м (запас к минимальному шагу узлов дуги 0,02 м). */
export const FILLET_EDGE_GAP = 0.03;
/** Радиус по умолчанию после выбора угла, м. */
export const FILLET_DEFAULT_RADIUS = 1;

/** Что передаётся в план: tagIndex — индекс промежуточного узла дуги, занимающий узел угла с тегами. */
export interface FilletOptions { tagIndex?: number }

export interface FilletFrame {
  prev: Point;
  corner: Point;
  next: Point;
  /** Единичные направления из угла на соседние вершины. */
  u: Point;
  w: Point;
  /** Меньший угол между сторонами, 0…π. */
  alpha: number;
  /** Центральный угол дуги: π − alpha. */
  sweep: number;
  /** Знак u × w: сторона, в которую выгибается дуга относительно хорды. */
  cross: number;
  prevLength: number;
  nextLength: number;
}

export interface FilletArc {
  start: Point;
  end: Point;
  center: Point;
  chord: number;
  /** Стрелка хорды (положительная величина). */
  sagitta: number;
  /** Та же стрелка со знаком для arcPolyline (положительная — влево от start→end). */
  signedSagitta: number;
}

export interface FilletCorner {
  base: [Point, Point, Point];
  radius: number;
}

/** Стороны угла и его параметры; undefined — совпадающие вершины. */
export function filletFrame(prev: Point, corner: Point, next: Point): FilletFrame | undefined {
  const ax = prev[0] - corner[0], ay = prev[1] - corner[1];
  const bx = next[0] - corner[0], by = next[1] - corner[1];
  const prevLength = Math.hypot(ax, ay), nextLength = Math.hypot(bx, by);
  if (prevLength < 1e-9 || nextLength < 1e-9) return;
  const ux = ax / prevLength, uy = ay / prevLength;
  const wx = bx / nextLength, wy = by / nextLength;
  const alpha = Math.acos(Math.max(-1, Math.min(1, ux * wx + uy * wy)));
  return {
    prev, corner, next,
    u: [ux, uy], w: [wx, wy],
    alpha, sweep: Math.PI - alpha, cross: ux * wy - uy * wx,
    prevLength, nextLength,
  };
}

/**
 * Наибольший радиус, при котором точки касания ещё оставляют прямые участки сторон.
 * undefined — угол выпрямлен, «иголка» или стороны слишком короткие.
 */
export function filletMaxRadius(prev: Point, corner: Point, next: Point): number | undefined {
  const f = filletFrame(prev, corner, next);
  if (!f || f.sweep < FILLET_STRAIGHT_TOLERANCE || f.alpha <= 1e-6) return;
  const room = Math.min(f.prevLength, f.nextLength) - FILLET_EDGE_GAP;
  if (room <= 1e-6) return;
  const radius = room * Math.tan(f.alpha / 2);
  return radius > 1e-9 ? radius : undefined;
}

/** Стартовый (и минимальный) радиус: 1 м, но не больше половины меньшей стороны и максимума. */
export function filletDefaultRadius(prev: Point, corner: Point, next: Point): number | undefined {
  const f = filletFrame(prev, corner, next);
  const max = filletMaxRadius(prev, corner, next);
  if (!f || max === undefined) return;
  return Math.min(FILLET_DEFAULT_RADIUS, Math.min(f.prevLength, f.nextLength) / 2, max);
}

/** Дуга скругления: точки касания, центр, хорда и стрелка. */
export function filletArc(prev: Point, corner: Point, next: Point, radius: number): FilletArc | undefined {
  const f = filletFrame(prev, corner, next);
  if (!f || !(radius > 0)) return;
  const tangent = radius / Math.tan(f.alpha / 2);
  if (!Number.isFinite(tangent)) return;
  const start: Point = [corner[0] + f.u[0] * tangent, corner[1] + f.u[1] * tangent];
  const end: Point = [corner[0] + f.w[0] * tangent, corner[1] + f.w[1] * tangent];
  const bx = f.u[0] + f.w[0], by = f.u[1] + f.w[1];
  const bl = Math.hypot(bx, by);
  if (bl < 1e-9) return;
  const distance = radius / Math.sin(f.alpha / 2);
  const center: Point = [corner[0] + bx / bl * distance, corner[1] + by / bl * distance];
  const chord = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const sagitta = radius * (1 - Math.sin(f.alpha / 2));
  return {
    start, end, center, chord, sagitta,
    signedSagitta: Math.sign(f.cross) * sagitta,
  };
}

/**
 * Восстановить исходный угол по распознанной дуге с касательными соседними сторонами.
 * Стороны prev→start и next→end должны сходиться в исходной вершине; дуга должна быть именно
 * меньшей дугой филе, а не большей дугой той же окружности.
 */
export function filletCornerFromArc(prev: Point, chain: Point[], next: Point, sagitta: number): FilletCorner | undefined {
  if (chain.length < 3 || Math.abs(sagitta) < 1e-9) return;
  const start = chain[0], end = chain[chain.length - 1];
  const { length } = arcFrame(start, end);
  if (!(length > 0.1)) return;
  const ux = start[0] - prev[0], uy = start[1] - prev[1];
  const vx = end[0] - next[0], vy = end[1] - next[1];
  const cross = ux * vy - uy * vx;
  if (Math.abs(cross) < 1e-9 * Math.max(1, Math.hypot(ux, uy) * Math.hypot(vx, vy))) return;
  const s = ((next[0] - prev[0]) * vy - (next[1] - prev[1]) * vx) / cross;
  const corner: Point = [prev[0] + ux * s, prev[1] + uy * s];
  if (!Number.isFinite(corner[0]) || !Number.isFinite(corner[1])) return;
  const half = length / 2;
  const radius = (half * half + sagitta * sagitta) / (2 * Math.abs(sagitta));
  const fit = filletArc(prev, corner, next, radius);
  if (!fit) return;
  const tolerance = Math.max(0.02, Math.min(0.12, radius * 0.01));
  if (Math.hypot(fit.start[0] - start[0], fit.start[1] - start[1]) > tolerance
    || Math.hypot(fit.end[0] - end[0], fit.end[1] - end[1]) > tolerance) return;
  const sagittaTolerance = Math.max(0.02, Math.min(0.06, length * 0.01, Math.abs(sagitta) * 0.2));
  if (Math.sign(fit.signedSagitta) !== Math.sign(sagitta) || Math.abs(fit.signedSagitta - sagitta) > sagittaTolerance) return;
  return { base: [prev, corner, next], radius };
}

/**
 * Автоматическое число промежуточных вершин: по точности дуг (2 см) и не меньше того,
 * что нужно detectRingArcs/smoothTurn, чтобы дуга после филе распознавалась.
 */
export function filletAutoCount(prev: Point, corner: Point, next: Point, radius: number): number | undefined {
  const f = filletFrame(prev, corner, next);
  const arc = filletArc(prev, corner, next, radius);
  if (!f || !arc) return;
  const fit = arcVertexCount(arc.chord, arc.sagitta);
  const detected = Math.max(2, Math.ceil(4 * f.sweep / Math.PI + 1e-9) - 1);
  return Math.min(MAX_ARC_VERTICES, Math.max(fit, detected));
}

/** Вершина, ближайшая к середине дуги; при равенстве — первая по ходу от начала дуги. */
export function filletTagIndex(count: number): number {
  return Math.max(0, Math.floor((count - 1) / 2));
}

/** Для угла с тегами авто-число вершин делаем нечётным (середина дуги — узел). */
export function filletCountForTags(count: number): number {
  if (count % 2) return count;
  return count < MAX_ARC_VERTICES ? count + 1 : Math.max(1, count - 1);
}

/**
 * Новая цепочка вместо [prev, corner, next]: prev, точка касания, count промежуточных узлов дуги,
 * вторая точка касания, next.
 */
export function filletPolyline(prev: Point, corner: Point, next: Point, radius: number, count: number): Point[] | undefined {
  const arc = filletArc(prev, corner, next, radius);
  if (!arc || !Number.isInteger(count) || count < 1) return;
  return [prev, ...arcPolyline(arc.start, arc.end, arc.signedSagitta, count), next];
}

/**
 * Сторона угла, который скругляется: прямая или дуга (окружность). dir — единичный касательный
 * вектор в углу, направленный от угла внутрь стороны.
 */
export type FilletSide =
  | { kind: 'line'; corner: Point; dir: Point }
  | { kind: 'arc'; corner: Point; dir: Point; center: Point; radius: number };

/** Геометрия скругления: точки касания, центр и стрелка дуги скругления. */
export interface FilletCurve {
  start: Point;
  end: Point;
  center: Point;
  sagitta: number;
  signedSagitta: number;
}

const unitV = (p: Point): Point => { const l = Math.hypot(p[0], p[1]); return l < 1e-12 ? [0, 0] : [p[0] / l, p[1] / l]; };
const dotV = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const crossV = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const subV = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const addV = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const scaleV = (a: Point, s: number): Point => [a[0] * s, a[1] * s];

type OffsetCurve = { type: 'line'; origin: Point; dir: Point } | { type: 'circle'; center: Point; radius: number };

/**
 * Скругление угла радиусом radius между двумя сторонами (прямыми или дугами).
 * Точки касания лежат на самих сторонах (у дуг — на окружности), поэтому примыкающие
 * дуги не «ломаются» при скруглении их общего угла.
 */
export function filletBetween(prev: FilletSide, next: FilletSide, radius: number): FilletCurve | undefined {
  const corner = prev.corner;
  const d1 = prev.dir, d2 = next.dir;
  const b = unitV(addV(d1, d2));
  if (b[0] === 0 && b[1] === 0) return;
  const alpha = Math.acos(Math.max(-1, Math.min(1, dotV(d1, d2))));
  if (alpha <= 1e-6) return;
  // Внутренние нормали сторон: компоненты биссектрисы, перпендикулярные касательной.
  const n1 = unitV(subV(b, scaleV(d1, dotV(b, d1))));
  const n2 = unitV(subV(b, scaleV(d2, dotV(b, d2))));
  const off1 = offsetCurve(prev, n1, radius);
  const off2 = offsetCurve(next, n2, radius);
  if (!off1 || !off2) return;
  const centers = intersectOffsets(off1, off2);
  if (!centers.length) return;
  // Подсказка — центр скругления прямых сторон по касательным; по ней выбираем единственную дугу.
  const hint = addV(corner, scaleV(b, radius / Math.sin(alpha / 2)));
  let best: { center: Point; start: Point; end: Point; d: number } | undefined;
  for (const center of centers) {
    const start = tangentPoint(prev, center, radius);
    const end = tangentPoint(next, center, radius);
    if (!start || !end) continue;
    if (dotV(subV(start, corner), d1) <= 0 || dotV(subV(end, corner), d2) <= 0) continue;
    const d = Math.hypot(center[0] - hint[0], center[1] - hint[1]);
    if (!best || d < best.d) best = { center, start, end, d };
  }
  if (!best) return;
  const { center, start, end } = best;
  const chord = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const sagitta = radius - Math.sqrt(Math.max(0, radius * radius - (chord / 2) * (chord / 2)));
  return { start, end, center, sagitta, signedSagitta: (crossV(d1, d2) > 0 ? 1 : -1) * sagitta };
}

function offsetCurve(side: FilletSide, n: Point, radius: number): OffsetCurve | undefined {
  if (side.kind === 'line') return { type: 'line', origin: addV(side.corner, scaleV(n, radius)), dir: side.dir };
  const inward = dotV(subV(side.center, side.corner), n);
  const r = inward < 0 ? side.radius + radius : Math.abs(side.radius - radius);
  return r < 1e-9 ? undefined : { type: 'circle', center: side.center, radius: r };
}

function intersectOffsets(a: OffsetCurve, b: OffsetCurve): Point[] {
  if (a.type === 'line') {
    if (b.type === 'line') {
      const d = crossV(a.dir, b.dir);
      if (Math.abs(d) < 1e-12) return [];
      const t = crossV(subV(b.origin, a.origin), b.dir) / d;
      return [addV(a.origin, scaleV(a.dir, t))];
    }
    return lineCircleIntersect(a.origin, a.dir, b.center, b.radius);
  }
  if (b.type === 'line') return lineCircleIntersect(b.origin, b.dir, a.center, a.radius);
  return circleCircleIntersect(a.center, a.radius, b.center, b.radius);
}

function lineCircleIntersect(origin: Point, dir: Point, center: Point, radius: number): Point[] {
  const f = subV(origin, center);
  const a = dotV(dir, dir), bb = 2 * dotV(f, dir), c = dotV(f, f) - radius * radius;
  const disc = bb * bb - 4 * a * c;
  if (disc < 0) return [];
  const out: Point[] = [];
  for (const s of [(-bb - Math.sqrt(disc)) / (2 * a), (-bb + Math.sqrt(disc)) / (2 * a)]) out.push(addV(origin, scaleV(dir, s)));
  return out;
}

function circleCircleIntersect(a: Point, ra: number, b: Point, rb: number): Point[] {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-12 || d > ra + rb || d < Math.abs(ra - rb)) return [];
  const ap = (ra * ra - rb * rb + d * d) / (2 * d);
  const h2 = ra * ra - ap * ap;
  const h = Math.sqrt(Math.max(0, h2));
  const mx = a[0] + ap * (b[0] - a[0]) / d, my = a[1] + ap * (b[1] - a[1]) / d;
  return [[mx + h * (b[1] - a[1]) / d, my - h * (b[0] - a[0]) / d],
          [mx - h * (b[1] - a[1]) / d, my + h * (b[0] - a[0]) / d]];
}

function tangentPoint(side: FilletSide, center: Point, radius: number): Point | undefined {
  if (side.kind === 'line') {
    const s = dotV(subV(center, side.corner), side.dir);
    return addV(side.corner, scaleV(side.dir, s));
  }
  const u = unitV(subV(center, side.center));
  if (u[0] === 0 && u[1] === 0) return;
  const t = addV(side.center, scaleV(u, side.radius));
  return Math.abs(Math.hypot(t[0] - center[0], t[1] - center[1]) - radius) < 1e-6
    ? t : subV(side.center, scaleV(u, side.radius));
}

/** Наибольший радиус, при котором точки касания ещё остаются в пределах сторон (комнаты — длины хорд сторон). */
export function filletMaxRadiusFor(prev: FilletSide, next: FilletSide, prevRoom: number, nextRoom: number): number | undefined {
  const alpha = Math.acos(Math.max(-1, Math.min(1, dotV(prev.dir, next.dir))));
  if (alpha <= 1e-6) return;
  const room = Math.min(prevRoom, nextRoom) - FILLET_EDGE_GAP;
  if (room <= 1e-6) return;
  const radius = room * Math.tan(alpha / 2);
  return radius > 1e-9 ? radius : undefined;
}

/** Стартовый радиус скругления между сторонами (прямыми или дугами). */
export function filletDefaultRadiusFor(prev: FilletSide, next: FilletSide, prevRoom: number, nextRoom: number): number | undefined {
  const max = filletMaxRadiusFor(prev, next, prevRoom, nextRoom);
  if (max === undefined) return;
  return Math.min(FILLET_DEFAULT_RADIUS, Math.min(prevRoom, nextRoom) / 2, max);
}

/** Авто-число промежуточных вершин дуги скругления: по точности и чтобы дуга распознавалась. */
export function filletAutoCountFor(curve: FilletCurve, sweep: number): number {
  const chord = Math.hypot(curve.end[0] - curve.start[0], curve.end[1] - curve.start[1]);
  const fit = arcVertexCount(chord, curve.sagitta);
  const detected = Math.max(2, Math.ceil(4 * sweep / Math.PI + 1e-9) - 1);
  return Math.min(MAX_ARC_VERTICES, Math.max(fit, detected));
}
