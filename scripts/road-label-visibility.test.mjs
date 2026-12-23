import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, RoadLabelVisibility, buildRoadMesh;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ RoadLabelVisibility } = await vite.ssrLoadModule('/src/view/road-label-visibility.ts'));
  ({ buildRoadMesh } = await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async () => { await vite?.close(); });

const symbol = (key, a, b) => ({ key, lines: [[a, b]] });
const region = [[0, 0, 1, 1]];
test('unknown symbols stay hidden until their road cells have been checked', () => {
  const visibility = new RoadLabelVisibility();
  visibility.setTile('tile', [symbol('ground', [0.5, 0.5], [0.50001, 0.5])]);
  assert.deepEqual(visibility.visible, []);
  visibility.setRoads(new Float64Array(), region, [[0.49, 0.49, 0.51, 0.51]]);
  assert.deepEqual(visibility.visible, []);
  visibility.setRoads(new Float64Array(), region);
  assert.deepEqual(visibility.visible, ['ground']);
  visibility.setRoads(new Float64Array(), []);
  assert.deepEqual(visibility.visible, []);
  visibility.setRoads(new Float64Array(), region, [[0.500004, 0.49, 0.50000401, 0.51]]);
  assert.deepEqual(visibility.visible, []);
});

test('computed ramps hide matching line symbols while crossing ground roads remain visible', () => {
  const visibility = new RoadLabelVisibility();
  visibility.setTile('tile', [
    symbol('ramp', [0.5, 0.5], [0.5001, 0.5]),
    symbol('crossing', [0.50005, 0.49995], [0.50005, 0.50005]),
    symbol('parallel', [0.5, 0.500001], [0.5001, 0.500001]),
  ]);
  visibility.setRoads(new Float64Array([0.50004, 0.5, 0.50006, 0.5]), region);
  assert.deepEqual(visibility.visible, ['crossing', 'parallel']);
  visibility.setTile('later', [symbol('new ramp', [0.50003, 0.5], [0.50007, 0.5])]);
  assert.deepEqual(visibility.visible, ['crossing', 'parallel']);
  visibility.setRoads(new Float64Array(), region);
  assert.deepEqual(visibility.visible, ['crossing', 'new ramp', 'parallel', 'ramp']);
});

test('road builder exports elevated and depressed approach segments without bridge or tunnel tags', () => {
  for (const [kind, layer] of [['bridge', '1'], ['tunnel', '-1']]) {
    const ways = [
      { id: 1, nodes: [1, 2], coords: [[-100, 0], [0, 0]], tags: { highway: 'residential', [kind]: 'yes', layer, level: layer } },
      { id: 2, nodes: [2, 3], coords: [[0, 0], [150, 0]], tags: { highway: 'residential' } },
    ];
    const mesh = buildRoadMesh(ways, p => p);
    assert.ok(mesh.labelSegments.length > 0);
    assert.ok(Array.from(mesh.labelSegments).some((value, i) => i % 2 === 0 && value > 0 && value < 150),
      `${kind} approach must be included`);
  }
});
