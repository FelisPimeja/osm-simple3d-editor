type Point = [number, number];

export const MIN_CIRCLE_VERTICES = 8;
export const MAX_CIRCLE_VERTICES = 200;

export interface CircleProfile {
  center: Point;
  radius: number;
  phase: number;
  direction: number;
}

export function circleRing(center: Point, radius: number, count: number, phase = 0, direction = 1): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = phase + direction * 2 * Math.PI * i / count;
    return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
  });
}

/** Fit all vertices in a local frame and check that they cover one complete revolution. */
export function detectCircle(ring: Point[]): CircleProfile | undefined {
  const count = ring.length;
  if (count < MIN_CIRCLE_VERTICES || count > MAX_CIRCLE_VERTICES) return;
  const mean = ring.reduce(([x, y], p): Point => [x + p[0] / count, y + p[1] / count], [0, 0]);
  let xx = 0, yy = 0, xy = 0, xq = 0, yq = 0;
  for (const [px, py] of ring) {
    const x = px - mean[0], y = py - mean[1];
    const q = x * x + y * y;
    xx += x * x; yy += y * y; xy += x * y; xq += x * q; yq += y * q;
  }
  const det = xx * yy - xy * xy;
  if (det <= 1e-8 * (xx + yy) ** 2) return;
  const center: Point = [mean[0] + (yy * xq - xy * yq) / (2 * det), mean[1] + (xx * yq - xy * xq) / (2 * det)];
  const radii = ring.map(([x, y]) => Math.hypot(x - center[0], y - center[1]));
  const radius = radii.reduce((sum, r) => sum + r / count, 0);
  const tolerance = Math.max(0.008, Math.min(0.05, radius * 0.02));
  if (radius < 0.05 || radii.some(r => Math.abs(r - radius) > tolerance)) return;
  const angles = ring.map(([x, y]) => Math.atan2(y - center[1], x - center[0]));
  const full = 2 * Math.PI;
  const steps = angles.map((angle, i) => (angles[(i + 1) % count] - angle + 3 * Math.PI) % full - Math.PI);
  const sweep = steps.reduce((sum, step) => sum + step, 0);
  const direction = Math.sign(sweep);
  if (Math.abs(Math.abs(sweep) - full) > 1e-6 ||
    steps.some(step => step * direction < full / count / 5 || step * direction > full / count * 2.5)) return;
  return { center, radius, phase: angles[0], direction };
}

export function sameCyclicRing<T>(ring: T[], target: T[]): boolean {
  if (ring.length !== target.length) return false;
  const start = ring.indexOf(target[0]);
  return start >= 0 && target.every((value, i) => ring[(start + i) % ring.length] === value);
}
