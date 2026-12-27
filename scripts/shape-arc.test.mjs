import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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


test('a tangent fillet overlapping a neighbouring fit does not hide the rest of that arc', () => {
  // Local coordinates from the failing outline, translated to remove its map location.
  const ring = JSON.parse(readFileSync(new URL('./fixtures/contour-tangent-overlap.json', import.meta.url), 'utf8'));
  for (const direction of [ring, ring.toReversed()]) {
    for (const offset of [0, 53, 77, 100]) {
      const rotated = [...direction.slice(offset), ...direction.slice(0, offset)];
      const found = arc.detectRingArcs(rotated);
      const neighbour = found.find(({ chain }) => chain.includes(ring[60]));
      assert.ok(neighbour, 'the long arc next to the fillet must remain selectable');
      assert.ok(neighbour.chain.length >= 24, 'retain the circular run, not just a few vertices');
      assert.ok(Math.abs(arc.fitArcCircle(neighbour.chain).radius - 44.3794) < 0.001);
      assert.ok(found.some(({ fillet }) => fillet), 'keep the fillet selectable too');
      const occupied = new Set();
      for (const { start, chain } of found) {
        for (let i = 0; i < chain.length - 1; i++) {
          const edge = (start + i) % ring.length;
          assert.ok(!occupied.has(edge), 'recognized arcs must not share edges');
          occupied.add(edge);
        }
      }
    }
  }
});


test('automatic recognition stops before a long adjacent chord even if its endpoint is on the circle', () => {
  const point = (angle) => [30 * Math.cos(angle), 30 * Math.sin(angle)];
  const curve = Array.from({ length: 21 }, (_, i) => point(-0.4 + i * 0.04));
  const before = point(-1), after = point(1);
  for (const ring of [
    [...curve, after, [0, 50], [-50, 0], [0, -50]],
    [before, ...curve, [0, 50], [-50, 0], [0, -50]],
    [before, ...curve, after, [0, 50], [-50, 0], [0, -50]],
  ]) {
    for (const direction of [ring, ring.toReversed()]) {
      for (const offset of [0, 5, 20]) {
        const rotated = [...direction.slice(offset), ...direction.slice(0, offset)];
        const found = arc.detectRingArcs(rotated);
        const detected = found.find(({ chain }) => chain.includes(curve[10]));
        assert.ok(detected, 'keep the densely sampled circular run');
        assert.deepEqual(detected.chain, direction === ring ? curve : curve.toReversed());
        assert.ok(!found.some(({ chain }) => chain.includes(before) || chain.includes(after)),
          'neighbouring straight chords must not become part of an arc');
      }
    }
  }
});

test('automatic recognition keeps short terminal edges after trimming a circular run', () => {
  const point = (angle) => [30 * Math.cos(angle), 30 * Math.sin(angle)];
  const curve = [point(-0.8005), ...Array.from({ length: 21 }, (_, i) => point(-0.8 + i * 0.08)), point(0.8005)];
  const ring = [...curve, [0, 50], [-50, 0], [0, -50]];
  assert.deepEqual(arc.detectRingArcs(ring).map(({ chain }) => chain), [curve]);
});
