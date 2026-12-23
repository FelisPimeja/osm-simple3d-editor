import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, buildRoadMesh, roadElevationContext, roadCellInputs;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ buildRoadMesh } = await vite.ssrLoadModule('/src/render/road-geometry.ts'));
  ({ roadElevationContext, roadCellInputs } = await vite.ssrLoadModule('/src/render/road-cell-context.ts'));
});
after(async () => { await vite?.close(); });

test('adjacent cells use the same bridge profile despite different local crossings and buildings', () => {
  const bridge = { id: 1, nodes: [1, 2], coords: [[-800, 0], [800, 0]], tags: { highway: 'motorway', bridge: 'yes', layer: '1' } };
  const crossing = (id, x) => ({ id, nodes: [id * 2, id * 2 + 1], coords: [[x, -100], [x, 100]], tags: { highway: 'residential' } });
  const left = crossing(2, -300), right = crossing(3, 250);
  const building = { rings: [[[230, -20], [270, -20], [270, 20], [230, 20]]], min: 0, top: 8, layer: 0 };
  const profile = inputs => {
    const mesh = buildRoadMesh(inputs.ways, p => p, inputs.obstacles, false, undefined, [], 0, true);
    const lines = mesh.debug.lines, result = [];
    for (let i = 0; i < lines.length; i += 10) {
      if (inputs.ways[lines[i + 6]].id !== bridge.id) continue;
      if (Math.abs((lines[i] + lines[i + 3]) / 2) < 30) result.push(...lines.slice(i, i + 6));
    }
    assert.ok(result.length > 0);
    return result;
  };
  const a = { ways: [bridge, left], obstacles: [] };
  const b = { ways: [bridge, right], obstacles: [building] };
  assert.notDeepEqual(profile(a), profile(b), 'local inputs alone reproduce the height discontinuity');
  const context = roadElevationContext([bridge, left, right], [building], p => p);
  assert.deepEqual(profile(roadCellInputs(a.ways, a.obstacles, context)), profile(roadCellInputs(b.ways, b.obstacles, context)));
});
