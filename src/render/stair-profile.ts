/** Move only subdivision samples; OSM vertices and the centreline stay fixed. */
export function placeStairLandings(points: { x: number; y: number; base: number; original: boolean }[], landA: number, landB: number) {
  const ds = [0];
  for (let i = 1; i < points.length; i++) ds.push(ds[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const total = ds.at(-1)!;
  const anchors = new Map<number, number>();
  points.forEach((p, i) => { if (p.original || i === 0 || i === points.length - 1) anchors.set(i, ds[i]); });
  const originals = [...anchors.keys()];
  for (const [d, start] of [[landA, true], [total - landB, false]] as const) {
    if (d <= 1e-6 || d >= total - 1e-6 || originals.some(i => Math.abs(ds[i] - d) < 1e-6)) continue;
    const end = originals.findIndex(i => ds[i] > d);
    if (end < 1) continue;
    const a = originals[end - 1], b = originals[end];
    // Each original segment reserves at least two subdivision vertices, so
    // two landing boundaries can also occupy the same original segment.
    const index = start ? a + 1 : b - 1;
    if (index > a && index < b) anchors.set(index, d);
  }
  const knots = [...anchors].sort((a, b) => a[0] - b[0]);
  let knot = 1, source = 1;
  return points.map((p, i) => {
    while (knot < knots.length - 1 && i > knots[knot][0]) knot++;
    const [a, da] = knots[knot - 1], [b, db] = knots[knot];
    const t = (ds[i] - ds[a]) / (ds[b] - ds[a] || 1);
    const d = da + (db - da) * t;
    while (source < ds.length - 1 && ds[source] < d) source++;
    const left = points[source - 1], right = points[source];
    const u = (d - ds[source - 1]) / (ds[source] - ds[source - 1] || 1);
    return { x: left.x + (right.x - left.x) * u, y: left.y + (right.y - left.y) * u,
      base: left.base + (right.base - left.base) * u, d };
  });
}
