import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite, fillet, arc;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  fillet = await vite.ssrLoadModule('/src/edit/shape-fillet.ts');
  arc = await vite.ssrLoadModule('/src/edit/shape-arc.ts');
});
after(async () => { await vite.close(); });
const near = (a, b, eps = 1e-10) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < eps, `${a} != ${b}`);

test('right-angle fillet is tangent to both sides and keeps the outline direction', () => {
  const prev = [0, 3], corner = [0, 0], next = [4, 0];
  const max = fillet.filletMaxRadius(prev, corner, next);
  assert.ok(Math.abs(max - (3 - fillet.FILLET_EDGE_GAP)) < 1e-12);
  assert.equal(fillet.filletDefaultRadius(prev, corner, next), 1);
  const shape = fillet.filletArc(prev, corner, next, 1);
  near(shape.start, [0, 1]);
  near(shape.end, [1, 0]);
  near(shape.center, [1, 1]);
  assert.ok(Math.abs(shape.chord - Math.SQRT2) < 1e-12);
  assert.ok(Math.abs(shape.sagitta - (1 - Math.sin(Math.PI / 4))) < 1e-12);
  assert.ok(shape.signedSagitta < 0);

  const points = fillet.filletPolyline(prev, corner, next, 1, 3);
  assert.deepEqual(points[0], prev);
  assert.deepEqual(points.at(-1), next);
  assert.deepEqual(points[1], shape.start);
  assert.deepEqual(points.at(-2), shape.end);
  assert.equal(points.length, 7);
  for (const point of points.slice(1, -1)) {
    assert.ok(Math.abs(Math.hypot(point[0] - 1, point[1] - 1) - 1) < 1e-10);
  }
  const detected = arc.detectArc(points.slice(1, -1));
  assert.ok(Math.abs(detected - shape.signedSagitta) < 1e-10);
});

test('reflex orientation keeps the same circular arc but flips the signed sagitta', () => {
  const prev = [1, 0], corner = [0, 0], next = [0, 1];
  const shape = fillet.filletArc(prev, corner, next, 1);
  near(shape.start, [1, 0]);
  near(shape.end, [0, 1]);
  near(shape.center, [1, 1]);
  assert.ok(shape.signedSagitta > 0);
  const points = fillet.filletPolyline(prev, corner, next, 1, 3);
  const detected = arc.detectArc(points.slice(1, -1));
  assert.ok(Math.abs(detected - shape.signedSagitta) < 1e-10);
});

test('default radius falls back to half of the shorter side and never exceeds the maximum', () => {
  assert.equal(fillet.filletDefaultRadius([0, 1.5], [0, 0], [2, 0]), 0.75);
  const prev = [0, 1.1], corner = [0, 0], next = [1.1, 0];
  const max = fillet.filletMaxRadius(prev, corner, next);
  assert.ok(fillet.filletDefaultRadius(prev, corner, next) <= max);
  assert.equal(fillet.filletDefaultRadius([0, 0.01], [0, 0], [1, 0]), undefined);
});

test('straight lines, hairpins and coincident vertices cannot be filleted', () => {
  assert.equal(fillet.filletMaxRadius([0, 0], [1, 0], [2, 0]), undefined);
  assert.equal(fillet.filletDefaultRadius([0, 0], [1, 0], [2, 0]), undefined);
  assert.equal(fillet.filletMaxRadius([1, 0], [0, 0], [1, 0]), undefined);
  assert.equal(fillet.filletMaxRadius([0, 0], [0, 0], [1, 0]), undefined);
});

test('automatic count makes the arc detectable, while manual count is left to the user', () => {
  const count = fillet.filletTagIndex(3);
  assert.equal(count, 1);
  assert.equal(fillet.filletTagIndex(2), 0);
  assert.equal(fillet.filletTagIndex(4), 1);
  assert.equal(fillet.filletTagIndex(5), 2);
  assert.equal(fillet.filletCountForTags(4), 5);
  assert.equal(fillet.filletCountForTags(5), 5);
  assert.equal(fillet.filletCountForTags(200), 199);

  for (const degrees of [30, 60, 90, 120, 150]) {
    const angle = degrees * Math.PI / 180;
    const prev = [0, 10], corner = [0, 0], next = [Math.sin(angle) * 10, Math.cos(angle) * 10];
    const radius = 2;
    const n = fillet.filletAutoCount(prev, corner, next, radius);
    assert.ok(n >= 2);
    const points = fillet.filletPolyline(prev, corner, next, radius, n);
    assert.ok(arc.detectArc(points.slice(1, -1)) !== undefined, `detectArc failed at ${degrees}°`);
  }
  assert.equal(fillet.filletAutoCount([0, 10], [0, 0], [10, 0], 1), 3);
});

test('manual vertex count is accepted as long as there is at least one interior point', () => {
  assert.equal(fillet.filletPolyline([0, 1], [0, 0], [1, 0], 0.2, 0), undefined);
  assert.ok(fillet.filletPolyline([0, 1], [0, 0], [1, 0], 0.2, 1).length === 5);
});

test('automatic count leaves the fillet recognizable as an arc of a closed outline', () => {
  for (const degrees of [30, 60, 90, 120, 150]) {
    const angle = degrees * Math.PI / 180;
    const prev = [0, 10], corner = [0, 0], next = [Math.sin(angle) * 10, Math.cos(angle) * 10];
    const radius = 2;
    const count = fillet.filletAutoCount(prev, corner, next, radius);
    const points = fillet.filletPolyline(prev, corner, next, radius, count);
    const chain = points.slice(1, -1);
    const ring = [prev, ...chain, next];
    const arcs = arc.detectRingArcs(ring);
    assert.ok(arcs.some(({ chain: found }) => found.length === chain.length
      && found.every((point, i) => point[0] === chain[i][0] && point[1] === chain[i][1])),
    `arc not found at ${degrees}°`);
  }
});

test('detected fillets are distinguished from arcs without tangent sides', () => {
  for (const degrees of [60, 90, 150]) {
    const angle = degrees * Math.PI / 180;
    const prev = [0, 10], corner = [0, 0], next = [Math.sin(angle) * 10, Math.cos(angle) * 10];
    const count = fillet.filletAutoCount(prev, corner, next, 2);
    const chain = fillet.filletPolyline(prev, corner, next, 2, count).slice(1, -1);
    const arcs = arc.detectRingArcs([prev, ...chain, next]);
    const found = arcs.find(({ chain: c }) => c.length === chain.length);
    assert.equal(found?.fillet, true, `fillet not flagged at ${degrees}°`);
  }

  const chain = arc.arcPolyline([0, 0], [4, 0], 1, 6);
  const arcs = arc.detectRingArcs([[-1, -2], ...chain, [5, -2]]);
  assert.ok(arcs.length > 0);
  assert.ok(arcs.every(({ fillet }) => fillet === false));
});

test('reconstructs the original corner from a detected fillet arc', () => {
  for (const degrees of [30, 60, 90, 120, 150]) {
    const angle = degrees * Math.PI / 180;
    const prev = [0, 10], corner = [0, 0], next = [Math.sin(angle) * 10, Math.cos(angle) * 10];
    const radius = 2;
    const count = fillet.filletAutoCount(prev, corner, next, radius);
    const chain = fillet.filletPolyline(prev, corner, next, radius, count).slice(1, -1);
    const ring = [prev, ...chain, next];
    const found = arc.detectRingArcs(ring).find(({ chain: c }) => c.length === chain.length);
    assert.equal(found?.fillet, true, `fillet not flagged at ${degrees}°`);
    const fit = fillet.filletCornerFromArc(prev, found.chain, next, found.sagitta);
    assert.ok(fit, `corner not reconstructed at ${degrees}°`);
    near(fit.base[1], corner, 1e-8);
    assert.ok(Math.abs(fit.radius - radius) < 1e-8);
  }

  {
    const prev = [2, 0], corner = [0, 0], next = [0, 2];
    const chain = fillet.filletPolyline(prev, corner, next, 1, 3).slice(1, -1);
    const ring = [prev, ...chain, next];
    const found = arc.detectRingArcs(ring).find(({ chain: c }) => c.length === chain.length);
    assert.equal(found?.fillet, true);
    const fit = fillet.filletCornerFromArc(prev, found.chain, next, found.sagitta);
    assert.ok(fit);
    near(fit.base[1], corner, 1e-8);
    assert.ok(Math.abs(fit.radius - 1) < 1e-8);
  }

  const generic = arc.arcPolyline([0, 0], [4, 0], 1, 6);
  const genericRing = [[-1, -2], ...generic, [5, -2]];
  const [detected] = arc.detectRingArcs(genericRing);
  assert.ok(detected);
  assert.equal(fillet.filletCornerFromArc([-1, -2], detected.chain, [5, -2], detected.sagitta), undefined);
});

test('fillet between two arcs is tangent to the arcs, not to their chords', () => {
  const V = [4, 0];
  const arc1 = arc.arcPolyline([0, 4], V, 1, 6);
  const arc2 = arc.arcPolyline(V, [8, 4], 1, 6);
  const c1 = arc.fitArcCircle(arc1), c2 = arc.fitArcCircle(arc2);
  const tangentDir = (circle, toward) => {
    const r = [V[0] - circle.center[0], V[1] - circle.center[1]];
    const d = [toward[0] - V[0], toward[1] - V[1]];
    const norm = (p) => { const l = Math.hypot(p[0], p[1]); return [p[0] / l, p[1] / l]; };
    const a = norm([-r[1], r[0]]), b = norm([r[1], -r[0]]);
    return (a[0] * d[0] + a[1] * d[1]) >= (b[0] * d[0] + b[1] * d[1]) ? a : b;
  };
  const prev = { kind: 'arc', corner: V, dir: tangentDir(c1, arc1[arc1.length - 2]), center: c1.center, radius: c1.radius };
  const next = { kind: 'arc', corner: V, dir: tangentDir(c2, arc2[1]), center: c2.center, radius: c2.radius };
  const curve = fillet.filletBetween(prev, next, 0.3);
  assert.ok(curve, 'филе между дугами не построено');
  assert.ok(Math.abs(Math.hypot(curve.start[0] - c1.center[0], curve.start[1] - c1.center[1]) - c1.radius) < 1e-6,
    'точка касания не на первой дуге');
  assert.ok(Math.abs(Math.hypot(curve.end[0] - c2.center[0], curve.end[1] - c2.center[1]) - c2.radius) < 1e-6,
    'точка касания не на второй дуге');
});
