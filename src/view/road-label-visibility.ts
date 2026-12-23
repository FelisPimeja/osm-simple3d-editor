export const ROAD_SYMBOL_KEY = 'osm3d_road_symbol';
export interface RoadSymbol { key: string; lines: number[][][] }
export type RoadLabelBox = [number, number, number, number];

function segmentInterval(ax: number, ay: number, bx: number, by: number, box: RoadLabelBox): [number, number] | undefined {
  let lo = 0, hi = 1;
  for (const [a, d, min, max] of [[ax, bx - ax, box[0], box[2]], [ay, by - ay, box[1], box[3]]]) {
    if (Math.abs(d) < 1e-15) {
      if (a < min || a > max) return;
      continue;
    }
    const first = (min - a) / d, last = (max - a) / d;
    lo = Math.max(lo, Math.min(first, last));
    hi = Math.min(hi, Math.max(first, last));
  }
  if (hi > lo + 1e-10) return [lo, hi];
}

/** Only explicitly checked symbols may appear while the 3D road layer is active. */
export class RoadLabelVisibility {
  private tiles = new Map<string, RoadSymbol[]>();
  private grid = new Map<string, number[][]>();
  private boxes: RoadLabelBox[] = [];
  private pending: RoadLabelBox[] = [];
  private allowed = new Set<string>();
  private readonly cell = 0.000005; // About 200 m at the equator.

  get visible(): string[] { return [...this.allowed].sort(); }

  setTile(key: string, symbols: RoadSymbol[]) {
    for (const symbol of this.tiles.get(key) ?? []) this.allowed.delete(symbol.key);
    this.tiles.delete(key);
    this.tiles.set(key, symbols);
    while (this.tiles.size > 64) {
      const old = this.tiles.keys().next().value!;
      for (const symbol of this.tiles.get(old)!) this.allowed.delete(symbol.key);
      this.tiles.delete(old);
    }
    this.update(symbols);
  }

  setRoads(segments: Float64Array, boxes: RoadLabelBox[], pending: RoadLabelBox[] = []) {
    this.grid.clear();
    for (let i = 0; i < segments.length; i += 4) {
      const segment = Array.from(segments.slice(i, i + 4)), [ax, ay, bx, by] = segment;
      for (let x = Math.floor((Math.min(ax, bx) - 0.00000005) / this.cell); x <= Math.floor((Math.max(ax, bx) + 0.00000005) / this.cell); x++) {
        for (let y = Math.floor((Math.min(ay, by) - 0.00000005) / this.cell); y <= Math.floor((Math.max(ay, by) + 0.00000005) / this.cell); y++) {
          const key = `${x},${y}`, bucket = this.grid.get(key) ?? [];
          bucket.push(segment);
          this.grid.set(key, bucket);
        }
      }
    }
    this.boxes = boxes;
    this.pending = pending;
    this.allowed.clear();
    for (const symbols of this.tiles.values()) this.update(symbols);
  }

  private update(symbols: RoadSymbol[]) {
    for (const symbol of symbols) {
      this.allowed.delete(symbol.key);
      let checked = false, hidden = false;
      for (const line of symbol.lines) for (let i = 1; i < line.length; i++) {
        const [ax, ay] = line[i - 1], [bx, by] = line[i];
        const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
        if (!length2) continue;
        const intervals = this.boxes.flatMap(box => {
          const interval = segmentInterval(ax, ay, bx, by, box);
          return interval ? [interval] : [];
        }).sort((a, b) => a[0] - b[0]);
        let covered = 0;
        for (const [lo, hi] of intervals) {
          if (lo > covered + 1e-10) break;
          covered = Math.max(covered, hi);
        }
        if (covered < 1 - 1e-10 || this.pending.some(box => segmentInterval(ax, ay, bx, by, box))) {
          hidden = true;
          break;
        }
        checked = true;
        const candidates = new Set<number[]>();
        for (let x = Math.floor(Math.min(ax, bx) / this.cell); x <= Math.floor(Math.max(ax, bx) / this.cell); x++) {
          for (let y = Math.floor(Math.min(ay, by) / this.cell); y <= Math.floor(Math.max(ay, by) / this.cell); y++) {
            for (const segment of this.grid.get(`${x},${y}`) ?? []) candidates.add(segment);
          }
        }
        for (const [cx, cy, ex, ey] of candidates) {
          const ux = ex - cx, uy = ey - cy, span2 = ux * ux + uy * uy;
          if (!span2 || (dx * ux + dy * uy) ** 2 < 0.99 * length2 * span2) continue;
          const t = Math.max(0, Math.min(1, (((cx + ex) / 2 - ax) * dx + ((cy + ey) / 2 - ay) * dy) / length2));
          const x = ax + t * dx, y = ay + t * dy;
          const u = Math.max(0, Math.min(1, ((x - cx) * ux + (y - cy) * uy) / span2));
          if (Math.hypot(x - cx - u * ux, y - cy - u * uy) < 0.00000005) {
            hidden = true;
            break;
          }
        }
        if (hidden) break;
      }
      if (checked && !hidden) this.allowed.add(symbol.key);
    }
  }
}
