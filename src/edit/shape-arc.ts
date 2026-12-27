type Point = [number, number];

export const MAX_ARC_VERTICES = 200;

export function arcFrame(a: Point, b: Point) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const x = (b[0] - a[0]) / length, y = (b[1] - a[1]) / length;
  return { length, x, y, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point };
}

/** Signed sagitta is measured from the chord midpoint, positive to the left of the chord. */
export function arcPolyline(a: Point, b: Point, sagitta: number, count: number): Point[] {
  const { length, x, y, mid } = arcFrame(a, b);
  const half = length / 2;
  const angle = 2 * Math.atan2(sagitta, half);
  const radius = angle ? half / Math.sin(angle) : 0;
  const middle = Array.from({ length: count }, (_, i): Point => {
    const fraction = (i + 1) / (count + 1);
    const t = (2 * fraction - 1) * angle;
    const u = angle ? radius * Math.sin(t) : (2 * fraction - 1) * half;
    const v = 2 * radius * Math.sin((angle + t) / 2) * Math.sin((angle - t) / 2);
    return [mid[0] + x * u - y * v, mid[1] + y * u + x * v];
  });
  return [a, ...middle, b];
}

export function arcVertexCount(length: number, sagitta: number): number {
  if (Math.abs(sagitta) <= 0.02) return 1;
  const halfAngle = 2 * Math.atan2(Math.abs(sagitta), length / 2);
  const radius = length / (2 * Math.sin(halfAngle));
  // Limit the deviation of each segment from the circle to 2 cm.
  const step = 4 * Math.asin(Math.sqrt(Math.min(1, 0.02 / (2 * radius))));
  return Math.min(MAX_ARC_VERTICES, Math.max(1, Math.ceil(2 * halfAngle / step) - 1));
}

/** Central angle of an arc in radians (0…2π) from its sagitta and chord length. */
export function arcAngle(sagitta: number, length: number): number {
  return length > 0 ? 4 * Math.atan2(Math.abs(sagitta), length / 2) : 0;
}

/** Fit a circle through the points (same centre as detectArc, returned in world coordinates). */
export function fitArcCircle(points: Point[]): { center: Point; radius: number } | undefined {
  if (points.length < 3) return;
  const { length, x, y, mid } = arcFrame(points[0], points[points.length - 1]);
  if (length < 1e-9) return;
  const half = length / 2;
  const local = points.slice(1, -1).map(([px, py]) => {
    const dx = (px - mid[0]) / half, dy = (py - mid[1]) / half;
    return [x * dx + y * dy, -y * dx + x * dy] as Point;
  });
  const sumV2 = local.reduce((sum, [, v]) => sum + v * v, 0);
  if (sumV2 < 1e-12) return;
  const v = local.reduce((sum, [u, w]) => sum + w * (u * u + w * w - 1), 0) / (2 * sumV2);
  return { center: [mid[0] - y * v * half, mid[1] + x * v * half], radius: Math.hypot(v, 1) * half };
}

/** Signed sagitta for a central angle magnitude; sign chooses the side of the chord. */
export function arcSagittaFromAngle(angle: number, length: number, sign = 1): number | undefined {
  if (!(length > 0) || !Number.isFinite(angle) || angle < 0 || angle >= 2 * Math.PI) return undefined;
  const sagitta = (sign < 0 ? -1 : 1) * (length / 2) * Math.tan(angle / 4);
  return Number.isFinite(sagitta) ? sagitta || 0 : undefined;
}

/** Fit a circle through both endpoints, with its centre constrained to the perpendicular bisector. */
export function detectArc(points: Point[]): number | undefined {
  if (points.length < 3 || points.length > MAX_ARC_VERTICES + 2) return;
  const { length, x, y, mid } = arcFrame(points[0], points[points.length - 1]);
  if (length < 0.1) return;
  const half = length / 2;
  const local = points.slice(1, -1).map(([px, py]) => {
    const dx = (px - mid[0]) / half, dy = (py - mid[1]) / half;
    return [x * dx + y * dy, -y * dx + x * dy];
  });
  const sign = Math.sign(local.reduce((sum, p) => sum + p[1], 0));
  if (!sign || local.some((p) => p[1] * sign <= 0)) return;
  const sumV2 = local.reduce((sum, [, v]) => sum + v * v, 0);
  const center = local.reduce((sum, [u, v]) => sum + v * (u * u + v * v - 1), 0) / (2 * sumV2);
  const radius = Math.hypot(center, 1);
  const sagitta = half * (center * sign < 0 ? sign / (radius + Math.abs(center)) : center + sign * radius);
  if (Math.abs(sagitta) < Math.max(0.03, length * 0.005)) return;
  const limit = Math.max(0.008, Math.min(0.05, length * 0.004, Math.abs(sagitta) * 0.08));
  const sweep = 4 * Math.atan2(Math.abs(sagitta), half);
  // Three points always fit a circle. Only offer the tool for a shallow, centred
  // three-point chain, where a midpoint from a previous approximation is plausible.
  if (local.length === 1 && (sweep > Math.PI / 2 || Math.abs(local[0][0]) > 0.2)) return;
  let previous = 0;
  for (const [u, v] of local) {
    if (Math.abs(Math.hypot(u, v - center) - radius) * half > limit) return;
    const theta = -sign * Math.atan2(-v + center * (1 + u), -u - center * (v - center));
    const angle = (theta + 2 * Math.PI) % (2 * Math.PI);
    if (angle <= previous + 1e-6 || angle >= sweep - 1e-6) return;
    previous = angle;
  }
  return sagitta;
}

/** Start of a contiguous selection on a closed ring, including selections across its stored seam. */
export function arcChainStart(indices: ReadonlySet<number>, size: number): number | undefined {
  if (indices.size < 3 || indices.size >= size) return;
  const starts = [...indices].filter((i) => !indices.has((i - 1 + size) % size));
  return starts.length === 1 ? starts[0] : undefined;
}

/** Replace the interior of a matching chain, including at the seam of a closed ring. */
export function replaceArcChain<T>(ring: T[], chain: T[], replacement: T[], open = false): T[] | undefined {
  for (let start = 0; start < (open ? ring.length - chain.length + 1 : ring.length); start++) {
    if (ring[start] !== chain[0] || !chain.every((value, i) => value === ring[(start + i) % ring.length])) continue;
    if (start + chain.length <= ring.length) {
      return [...ring.slice(0, start + 1), ...replacement, ...ring.slice(start + chain.length - 1)];
    }
    const end = (start + chain.length - 1) % ring.length;
    return [...ring.slice(end, start + 1), ...replacement];
  }
}

/** Ring boundaries intersect, including a point or edge touching the other boundary. */
export function arcRingsTouch(a: Point[], b: Point[]): boolean {
  const orient = (p: Point, q: Point, r: Point) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length];
    return b.some((r, j) => {
      const s = b[(j + 1) % b.length];
      if ([0, 1].some((axis) => Math.max(p[axis], q[axis]) < Math.min(r[axis], s[axis])
        || Math.max(r[axis], s[axis]) < Math.min(p[axis], q[axis]))) return false;
      return orient(p, q, r) * orient(p, q, s) <= 0 && orient(r, s, p) * orient(r, s, q) <= 0;
    });
  });
}

/** Find contiguous circular runs in a closed outline without requiring a vertex selection. */
export function detectRingArcs(ring: Point[]): { start: number; chain: Point[]; sagitta: number; fillet: boolean }[] {
  const size = ring.length;
  const max = Math.min(size - 1, MAX_ARC_VERTICES + 2);
  const candidates: { start: number; chain: Point[]; sagitta: number; tangent: boolean }[] = [];
  /** Дуга касательна к соседним сторонам с обоих концов — так выглядит скруглённый угол. */
  const tangentEnds = (start: number, chain: Point[], sagitta: number): boolean => {
    if (Math.abs(sagitta) < 1e-9) return false;
    const { length, x, y, mid } = arcFrame(chain[0], chain[chain.length - 1]);
    const half = length / 2;
    const radius = (half * half + sagitta * sagitta) / (2 * Math.abs(sagitta));
    if (Math.abs(sagitta) > radius + 1e-9) return false;
    const sign = sagitta > 0 ? -1 : 1;
    const d = (radius - Math.abs(sagitta)) * sign;
    const cx = mid[0] - y * d, cy = mid[1] + x * d;
    const tolerance = Math.max(0.03, Math.min(0.12, radius * 0.005));
    const fitLimit = Math.max(0.008, Math.min(0.05, length * 0.004, Math.abs(sagitta) * 0.08));
    const tangent = (neighbor: Point, endpoint: Point) => {
      const dx = endpoint[0] - neighbor[0], dy = endpoint[1] - neighbor[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) return false;
      const distance = Math.abs((cx - neighbor[0]) * dy - (cy - neighbor[1]) * dx) / len;
      // Сосед по стороне не лежит на окружности: иначе это продолжение той же дуги, а не прямой участок.
      const offCircle = Math.abs(Math.hypot(neighbor[0] - cx, neighbor[1] - cy) - radius);
      return Math.abs(distance - radius) <= tolerance && offCircle > fitLimit;
    };
    return tangent(ring[(start - 1 + size) % size], chain[0])
      && tangent(ring[(start + chain.length) % size], chain[chain.length - 1]);
  };
  const sampledArc = (chain: Point[]): number | undefined => {
    // Points on a circle are not enough: a long chord to another corner can
    // have its endpoint on that circle too. Automatic recognition must stop
    // when an edge is much coarser than the sampling of the circular run.
    // Short end segments remain valid after trimming an arc with a fillet.
    const lengths = chain.slice(1).map((p, i) => Math.hypot(p[0] - chain[i][0], p[1] - chain[i][1])).sort((a, b) => a - b);
    const typical = lengths[Math.floor(lengths.length / 2)];
    if (lengths[lengths.length - 1] > 3 * typical) return;
    return detectArc(chain);
  };
  const smoothTurn = ([ax, ay]: Point, [bx, by]: Point, [cx, cy]: Point) => {
    const ux = bx - ax, uy = by - ay, vx = cx - bx, vy = cy - by;
    return ux * vx + uy * vy >= Math.SQRT1_2 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  };
  for (let start = 0; start < size && max >= 4; start++) {
    const chain = Array.from({ length: 4 }, (_, i) => ring[(start + i) % size]);
    if (!smoothTurn(chain[0], chain[1], chain[2]) || !smoothTurn(chain[1], chain[2], chain[3])) continue;
    let sagitta = sampledArc(chain);
    if (sagitta === undefined) continue;
    if (tangentEnds(start, chain, sagitta)) candidates.push({ start, chain: [...chain], sagitta, tangent: true });
    while (chain.length < max) {
      const nextPoint = ring[(start + chain.length) % size];
      if (!smoothTurn(chain[chain.length - 2], chain[chain.length - 1], nextPoint)) break;
      chain.push(nextPoint);
      const next = sampledArc(chain);
      if (next === undefined) { chain.pop(); break; }
      sagitta = next;
      if (tangentEnds(start, chain, sagitta)) candidates.push({ start, chain: [...chain], sagitta, tangent: true });
    }
    candidates.push({ start, chain, sagitta, tangent: false });
  }
  const occupied = new Set<number>();
  const found: ReturnType<typeof detectRingArcs> = [];
  for (const candidate of candidates.sort((a, b) => a.tangent !== b.tangent ? (a.tangent ? -1 : 1) : b.chain.length - a.chain.length)) {
    // A fitted run can extend a little past a tangent junction within the fit
    // tolerance. Keep the unoccupied circular remainder instead of discarding
    // the whole neighbouring arc because just one of its edges overlaps.
    let first = 0;
    for (let edge = 0; edge < candidate.chain.length; edge++) {
      if (edge < candidate.chain.length - 1 && !occupied.has((candidate.start + edge) % size)) continue;
      const chain = candidate.chain.slice(first, edge + 1);
      if (chain.length >= 4) {
        const sagitta = sampledArc(chain);
        if (sagitta !== undefined) {
          const start = (candidate.start + first) % size;
          found.push({ start, chain, sagitta, fillet: candidate.tangent && tangentEnds(start, chain, sagitta) });
          for (let i = first; i < edge; i++) occupied.add((candidate.start + i) % size);
        }
      }
      first = edge + 1;
    }
  }
  return found;
}
