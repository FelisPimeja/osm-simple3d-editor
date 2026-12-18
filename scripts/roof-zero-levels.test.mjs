import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, computeHeights, buildTriangles;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ computeHeights } = await vite.ssrLoadModule('/src/osm/heights.ts'));
  ({ buildTriangles } = await vite.ssrLoadModule('/src/render/building-geometry.ts'));
});
after(async () => { await vite.close(); });

// Height-related tags shared by way/132433651 and way/132433670.
const tags = { building: 'apartments', 'building:levels': '2', 'roof:shape': 'gabled', 'roof:levels': '0', 'roof:orientation': 'along' };
test('zero roof levels preserve pitched geometry and two storeys below the roof', () => {
  const h = computeHeights(tags);
  assert.equal(h.wallTop, 6);
  assert.equal(h.roofHeight, 3);
  assert.equal(h.top, 9);
  const mesh = buildTriangles([{ outer: [[0,0],[20,0],[20,10],[0,10]], inners: [] }], h, tags);
  const zs = mesh.roof.filter((_, i) => i % 3 === 2);
  assert.equal(Math.min(...zs), 6);
  assert.equal(Math.max(...zs), 9);
});
test('explicit roof height takes priority, including zero', () => {
  for (const height of ['0', '1.5']) {
    assert.equal(computeHeights({ ...tags, 'roof:height': height }).roofHeight, Number(height));
  }
});
test('positive roof levels and flat roofs retain their height rules', () => {
  assert.equal(computeHeights({ ...tags, 'roof:levels': '2' }).roofHeight, 6);
  assert.equal(computeHeights({ ...tags, 'roof:shape': 'flat' }).roofHeight, 0);
  const h = computeHeights({ ...tags, height: '8' });
  assert.equal(h.top, 8);
  assert.equal(h.wallTop, 5);
});

test('flat roof slabs preserve explicit bounds and otherwise have one reference elevation', () => {
  for (const kind of ['building', 'building:part']) {
    const roof = { [kind]: 'roof', 'roof:shape': 'flat', height: '5' };
    const explicit = computeHeights({ ...roof, min_height: '2.5' });
    assert.equal(explicit.min, 2.5);
    assert.equal(explicit.wallTop, 5);
    assert.equal(explicit.top, 5);
    const implicit = computeHeights(roof);
    assert.equal(implicit.min, implicit.top);
    assert.equal(implicit.top, 5);
  }
});
