import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, buildVolumes, awayFromSun;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ buildVolumes, awayFromSun } = await vite.ssrLoadModule('/src/render/shadow-volumes.ts'));
});
after(() => vite.close());

// Стенсильный счёт сходится, только если все грани призмы смотрят наружу
const outward = (v) => {
  let cx = 0, cy = 0, cz = 0;
  const n = v.length / 3;
  for (let i = 0; i < v.length; i += 3) { cx += v[i]; cy += v[i + 1]; cz += v[i + 2]; }
  cx /= n; cy /= n; cz /= n;
  const signs = [];
  for (let f = 0; f < v.length; f += 9) {
    const [ax, ay, az, bx, by, bz, qx, qy, qz] = v.slice(f, f + 9);
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = qx - ax, wy = qy - ay, wz = qz - az;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    signs.push(Math.sign((ax + bx + qx) / 3 - cx) * 0 + Math.sign(((ax + bx + qx) / 3 - cx) * nx + ((ay + by + qy) / 3 - cy) * ny + ((az + bz + qz) / 3 - cz) * nz));
  }
  return signs;
};

for (const [name, tri] of [
  ['roof', [0, 0, 10, 5, 0, 10, 0, 5, 10]],
  ['roof, other winding', [0, 0, 10, 0, 5, 10, 5, 0, 10]],
  ['wall', [0, 0, 0, 5, 0, 0, 5, 0, 10]],
  ['wall, other winding', [0, 0, 0, 5, 0, 10, 5, 0, 0]],
]) {
  test(`every prism face points outward: ${name}`, () => {
    const { caps, sides } = buildVolumes(tri, [[0, 3]]);
    assert.equal(caps.length, 9);
    // The volume starts at the caster, including the edge shared with an adjacent wall.
    const vertices = (p) => [0, 3, 6].map((i) => p.slice(i, i + 3).join(',')).sort();
    assert.deepEqual(vertices(caps), vertices(tri));
    assert.equal(sides.length, 7 * 9);
    const v = new Float32Array([...caps, ...sides]);
    assert.deepEqual(outward(v), Array(8).fill(1));
  });
}

// Сколько раз точка внутри объёмов: обобщённое число обхода (сумма телесных углов граней / 4π)
const winding = (v, [px, py, pz]) => {
  let sum = 0;
  for (let f = 0; f < v.length; f += 9) {
    const a = [v[f] - px, v[f + 1] - py, v[f + 2] - pz], b = [v[f + 3] - px, v[f + 4] - py, v[f + 5] - pz], c = [v[f + 6] - px, v[f + 7] - py, v[f + 8] - pz];
    const la = Math.hypot(...a), lb = Math.hypot(...b), lc = Math.hypot(...c);
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    sum += 2 * Math.atan2(det, la * lb * lc + dot(a, b) * lc + dot(a, c) * lb + dot(b, c) * la);
  }
  return Math.round(sum / (4 * Math.PI)) + 0;
};
// Башня 10×10×100: стены и крыша треугольниками
const box = () => {
  const q = (p, r, s, t) => [...p, ...r, ...s, ...p, ...s, ...t];
  const c = (x, y, z) => [x, y, z];
  const [x0, y0, x1, y1, h] = [0, 0, 10, 10, 100];
  return [
    ...q(c(x0, y0, 0), c(x1, y0, 0), c(x1, y0, h), c(x0, y0, h)), ...q(c(x1, y0, 0), c(x1, y1, 0), c(x1, y1, h), c(x1, y0, h)),
    ...q(c(x1, y1, 0), c(x0, y1, 0), c(x0, y1, h), c(x1, y1, h)), ...q(c(x0, y1, 0), c(x0, y0, 0), c(x0, y0, h), c(x0, y1, h)),
    ...q(c(x0, y0, h), c(x1, y0, h), c(x1, y1, h), c(x0, y1, h)),
  ];
};

test('a point on a low roof in the band behind a tower is inside its volumes, a sunlit one is not', async () => {
  const { SUN } = await vite.ssrLoadModule('/src/render/ground-shade.ts');
  const tri = box(), { caps, sides } = buildVolumes(tri, [[0, tri.length / 3]]), v = new Float32Array([...caps, ...sides]);
  // 20 м над землёй, вдоль луча от середины башни на высоте 60 м — тень стены, не крыши
  const k = (60 - 20) / SUN.z, p = [5 - SUN.x * k, 5 - SUN.y * k, 20];
  assert.notEqual(winding(v, p), 0);
  assert.equal(winding(v, [5 + SUN.x * 30, 5 + SUN.y * 30, 20]), 0);
});

test('the sun map keeps the shadow side of a part, whichever way it is wound', async () => {
  const { SUN } = await vite.ssrLoadModule('/src/render/ground-shade.ts');
  const tri = box();
  const flipped = [];
  for (let i = 0; i < tri.length; i += 9) flipped.push(...tri.slice(i, i + 3), ...tri.slice(i + 6, i + 9), ...tri.slice(i + 3, i + 6));
  for (const p of [tri, flipped]) {
    const kept = awayFromSun(p);
    // Солнце с юго-запада и сверху: от него смотрят северная (y = 10) и восточная (x = 10) стены, не крыша
    assert.equal(kept.length, 4);
    for (const t of kept) {
      const xs = [p[t * 9], p[t * 9 + 3], p[t * 9 + 6]], ys = [p[t * 9 + 1], p[t * 9 + 4], p[t * 9 + 7]];
      assert.ok(xs.every((x) => x === 10) || ys.every((y) => y === 10));
    }
  }
  assert.ok(SUN.x < 0 && SUN.y < 0);
});

test('an open-bottomed part far from the origin is oriented by its own volume', () => {
  // Без пола, как оболочки частей; сдвинута на километр
  const tri = box().slice(0);
  for (let i = 0; i < tri.length; i += 3) { tri[i] += 1000; tri[i + 1] += 1000; }
  const kept = awayFromSun(tri);
  assert.equal(kept.length, 4);
  for (const t of kept) assert.ok([0, 3, 6].every((k) => tri[t * 9 + k] === 1010) || [1, 4, 7].every((k) => tri[t * 9 + k] === 1010));
});

test('walls and roof wound differently, bottom facing up: still sorted by the shape', () => {
  const tri = box();
  // Стены — обратным обходом, крыша как есть; низ (в 50 м — часть с min_height) нормалью вверх
  const mixed = [];
  for (let i = 0; i < 4 * 18; i += 9) mixed.push(...tri.slice(i, i + 3), ...tri.slice(i + 6, i + 9), ...tri.slice(i + 3, i + 6));
  mixed.push(...tri.slice(4 * 18));
  mixed.push(0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0);
  const kept = awayFromSun(mixed);
  // Северная и восточная стены (4 треугольника) и низ (2)
  assert.equal(kept.length, 6);
  assert.ok(!kept.some((t) => t >= 8 && t < 10), 'roof faces the sun');
});

test('walls are sorted by the footprint when the roof is trimmed under a neighbour', () => {
  // Торец башни x = 0 (смотрит на запад, к солнцу) — крыша обрезана у торца: соседняя часть стоит сверху
  const tri = box().slice(0, 4 * 18);
  tri.push(5, 0, 100, 10, 0, 100, 10, 10, 100, 5, 0, 100, 10, 10, 100, 5, 10, 100);
  // Западный торец — обратным обходом
  for (let i = 3 * 18; i < 4 * 18; i += 9) for (let k = 0; k < 3; k++) [tri[i + 3 + k], tri[i + 6 + k]] = [tri[i + 6 + k], tri[i + 3 + k]];
  const west = (t) => [0, 3, 6].every((k) => tri[t * 9 + k] === 0);
  assert.ok(awayFromSun(tri).some(west), 'without the footprint the trimmed roof misleads');
  assert.ok(!awayFromSun(tri, [[[0, 0], [10, 0], [10, 10], [0, 10]]]).some(west));
});
