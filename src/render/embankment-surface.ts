type Point = [number, number];
type Vertex = [number, number, number];
type Triangle = [Vertex, Vertex, Vertex];

const CELL = 1e-6;
const EPS = 1e-8;

function weights([a, b, c]: Triangle, [x, y]: Point): Vertex {
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
  const det = bx * cy - by * cx;
  const u = ((x - a[0]) * cy - (y - a[1]) * cx) / det;
  const v = (bx * (y - a[1]) - by * (x - a[0])) / det;
  return [1 - u - v, u, v];
}

/** Upward-facing road embankment triangles in Mercator XY, with elevations in metres. */
export class EmbankmentSurface {
  private readonly cells = new Map<string, Triangle[]>();

  add(triangle: Triangle) {
    const [a, b, c] = triangle;
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(det) < 1e-18) return; // A vertical retaining wall has no support surface.
    for (const key of this.keys(triangle)) {
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(triangle);
      else this.cells.set(key, [triangle]);
    }
  }

  private *keys(points: readonly Point[] | Triangle) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    for (let x = Math.floor(Math.min(...xs) / CELL); x <= Math.floor(Math.max(...xs) / CELL); x++) {
      for (let y = Math.floor(Math.min(...ys) / CELL); y <= Math.floor(Math.max(...ys) / CELL); y++) yield `${x},${y}`;
    }
  }

  heightAt(p: Point): number | undefined {
    let height: number | undefined;
    const key = `${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`;
    for (const triangle of this.cells.get(key) ?? []) {
      const w = weights(triangle, p);
      if (w.some(value => value < -EPS)) continue;
      const z = w.reduce((sum, value, i) => sum + value * triangle[i][2], 0);
      height = Math.max(height ?? -Infinity, z);
    }
    return height;
  }

  /** Parameters where a barrier crosses the boundary of a rendered triangle. */
  breaks(a: Point, b: Point): number[] {
    if (!this.cells.size) return [];
    const candidates = new Set<Triangle>();
    for (const key of this.keys([a, b])) for (const triangle of this.cells.get(key) ?? []) candidates.add(triangle);
    const breaks: number[] = [];
    for (const triangle of candidates) {
      const start = weights(triangle, a), end = weights(triangle, b);
      let lo = 0, hi = 1;
      for (let i = 0; i < 3; i++) {
        const d = end[i] - start[i];
        if (d > EPS) lo = Math.max(lo, -start[i] / d);
        else if (d < -EPS) hi = Math.min(hi, -start[i] / d);
        else if (start[i] < -EPS) lo = Infinity;
      }
      if (hi - lo <= EPS) continue;
      if (lo > EPS) breaks.push(lo);
      if (hi < 1 - EPS) breaks.push(hi);
    }
    return breaks.sort((a, b) => a - b).filter((t, i, all) => i === 0 || t - all[i - 1] > EPS);
  }
}
