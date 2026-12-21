import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite, circle;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  circle = await vite.ssrLoadModule('/src/edit/shape-circle.ts');
});
after(async () => { await vite.close(); });

test('fits a complete rounded circle with either winding and keeps its orientation', () => {
  const phase = 0.6;
  for (const direction of [1, -1]) {
    const ring = circle.circleRing([50, -20], 4, 17, phase, direction)
      .map((point) => point.map((value) => Math.round(value * 100) / 100));
    const fit = circle.detectCircle(ring);
    assert.ok(fit);
    assert.ok(Math.hypot(fit.center[0] - 50, fit.center[1] + 20) < 0.01);
    assert.ok(Math.abs(fit.radius - 4) < 0.01);
    assert.ok(Math.abs(fit.phase - phase) < 0.01);
    assert.equal(fit.direction, direction);
    assert.equal(circle.circleRing(fit.center, 6, 32, fit.phase, fit.direction).length, 32);
  }
});

test('rejects partly circular outlines, ellipses and rectangles', () => {
  const ring = circle.circleRing([0, 0], 5, 16);
  assert.equal(circle.detectCircle(ring.slice(0, 11)), undefined);
  assert.equal(circle.detectCircle(ring.map(([x, y]) => [x * 1.15, y])), undefined);
  assert.equal(circle.detectCircle([[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]]), undefined);
});

test('whole-ring matching preserves winding and accepts a shifted starting node', () => {
  assert.ok(circle.sameCyclicRing([3, 4, 1, 2], [1, 2, 3, 4]));
  assert.ok(!circle.sameCyclicRing([3, 2, 1, 4], [1, 2, 3, 4]));
  assert.ok(!circle.sameCyclicRing([1, 2, 3], [1, 2, 3, 4]));
});
