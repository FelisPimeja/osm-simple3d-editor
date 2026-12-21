import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite, arc;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  arc = await vite.ssrLoadModule('/src/edit/shape-arc.ts');
});
after(async () => { await vite.close(); });

test('approximation retains the endpoints and stays on the circular arc on both sides', () => {
  const a = [30, 40], b = [36, 48];
  for (const height of [0.09, 2, 5, 10, -0.09, -2, -5, -10]) {
    const points = arc.arcPolyline(a, b, height, 9);
    assert.deepEqual(points[0], a);
    assert.deepEqual(points.at(-1), b);
    assert.equal(points.length, 11);
    assert.ok(Math.hypot(points[5][0] - (33 - height * 0.8), points[5][1] - (44 + height * 0.6)) < 1e-10);
    assert.ok(Math.abs(arc.detectArc(points) - height) < 1e-10);
    assert.ok(Math.abs(arc.detectArc(points.toReversed()) + height) < 1e-10);
  }
  assert.deepEqual(arc.arcPolyline([0, 0], [10, 0], 0, 1), [[0, 0], [5, 0], [10, 0]]);
});

test('recognition tolerates centimetre rounding and rejects corners, zigzags and reversals', () => {
  const points = arc.arcPolyline([1.234, 2.678], [10.456, 8.123], 1.8, 6);
  const rounded = points.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
  assert.ok(Math.abs(arc.detectArc(rounded) - 1.8) < 0.01);
  const noisy = points.map(([x, y], i) => [x, y + [0, 0.025, -0.018, 0.012, 0.020, -0.024, 0.008, 0][i]]);
  assert.ok(Math.abs(arc.detectArc(noisy) - 1.8) < 0.025);
  assert.equal(arc.detectArc([[0, 0], [0, 5], [5, 5]]), undefined);
  assert.equal(arc.detectArc([[0, 0], [3, 0.002], [6, 0.001], [9, 0]]), undefined);
  assert.equal(arc.detectArc([[0, 0], [3, 2], [6, 0.1], [9, 0]]), undefined);
  assert.equal(arc.detectArc([[0, 0], [3, 2], [6, -2], [9, 0]]), undefined);
  [points[2], points[3]] = [points[3], points[2]];
  assert.equal(arc.detectArc(points), undefined);
});

test('automatic count bounds sagitta error to two centimetres', () => {
  for (const h of [0.02, 0.5, 2, 9]) {
    const count = arc.arcVertexCount(10, h);
    const angle = 2 * Math.atan2(h, 5);
    const radius = 5 / Math.sin(angle);
    const deviation = 2 * radius * Math.sin(angle / (2 * (count + 1))) ** 2;
    assert.ok(deviation <= 0.02);
  }
});

test('central angle and sagitta convert both ways and keep the side', () => {
  const chord = 10;
  for (const deg of [0, 15, 90, 180, 270, 350]) {
    for (const sign of [1, -1]) {
      const sagitta = arc.arcSagittaFromAngle(deg * Math.PI / 180, chord, sign);
      assert.notEqual(sagitta, undefined);
      if (deg === 0) assert.equal(sagitta, 0);
      else assert.equal(Math.sign(sagitta), sign);
      assert.ok(Math.abs(arc.arcAngle(sagitta, chord) * 180 / Math.PI - deg) < 1e-9);
    }
  }
  // 90° on a 10 m chord is h·tan(22.5°).
  assert.ok(Math.abs(arc.arcSagittaFromAngle(Math.PI / 2, chord, 1) - 5 * Math.tan(Math.PI / 8)) < 1e-12);
  assert.equal(arc.arcSagittaFromAngle(Math.PI * 2, chord, 1), undefined);
  assert.equal(arc.arcSagittaFromAngle(-Math.PI / 2, chord, 1), undefined);
  assert.equal(arc.arcSagittaFromAngle(Math.PI / 2, 0, 1), undefined);
});

test('a shared chain can be replaced in either direction and across a ring seam', () => {
  assert.equal(arc.arcChainStart(new Set([4, 0, 1]), 5), 4);
  assert.equal(arc.arcChainStart(new Set([0, 1, 3]), 5), undefined);
  assert.deepEqual(arc.replaceArcChain([1, 2, 3, 4, 5], [5, 1, 2], [6, 7]), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(arc.replaceArcChain([2, 1, 5, 8, 9], [2, 1, 5], [7, 6]), [2, 7, 6, 5, 8, 9]);
  assert.equal(arc.replaceArcChain([1, 2, 3, 4, 5], [5, 1, 3], [6]), undefined);
});

test('finds an arc in an unselected outline, including across the stored seam', () => {
  const chain = arc.arcPolyline([0, 0], [10, 0], -4, 15);
  const ring = [...chain, [10, 10], [0, 10]];
  for (const offset of [0, 5, 16, 17]) {
    const rotated = [...ring.slice(offset), ...ring.slice(0, offset)];
    const found = arc.detectRingArcs(rotated);
    assert.deepEqual(found.map(({ chain }) => chain), [chain]);
  }
  assert.deepEqual(arc.detectRingArcs([[0, 0], [10, 0], [10, 10], [0, 10]]), []);
});
