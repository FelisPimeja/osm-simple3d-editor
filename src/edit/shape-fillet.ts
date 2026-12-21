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
