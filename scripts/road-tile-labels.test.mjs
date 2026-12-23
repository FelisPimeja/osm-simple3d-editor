import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
import { VectorTile } from '@mapbox/vector-tile';
import { fromVectorTileJs } from '@maplibre/vt-pbf';
import { PbfReader } from 'pbf';

let vite, roadTileLabels, prepareRoadTile;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ roadTileLabels, prepareRoadTile } = await vite.ssrLoadModule('/src/view/road-tile-labels.ts'));
});
after(async () => { await vite?.close(); });

const line = (points, properties = {}, id = 1) => ({
  type: 2, extent: 4096, id, properties,
  loadGeometry: () => [points.map(([x, y]) => ({ x, y }))],
});
const encode = (features) => fromVectorTileJs({
  layers: Object.fromEntries(Object.entries(features).map(([name, list]) => [name, {
    name, version: 2, extent: 4096, length: list.length, feature: i => list[i],
  }])),
}).slice().buffer;
const labels = data => {
  const layer = new VectorTile(new PbfReader(data)).layers.transportation_name;
  return Array.from({ length: layer.length }, (_, i) => layer.feature(i));
};

test('recovers missing bridge and tunnel attributes and splits merged names at portals', () => {
  for (const brunnel of ['bridge', 'tunnel']) {
    const data = encode({
      transportation: [
        line([[0, 0], [10, 0]]),
        line([[10, 0], [20, 0]], { brunnel }),
        line([[20, 0], [30, 0]]),
      ],
      transportation_name: [line([[0, 0], [30, 0]], { name: 'Road', ref: 'A8' }, 42)],
      building: [line([[90, 90], [99, 99]], { colour: 'red' }, 71)],
    });
    const result = roadTileLabels(data), parts = labels(result);
    assert.deepEqual(parts.map(f => f.properties.brunnel), ['', brunnel, '']);
    assert.deepEqual(parts.map(f => f.loadGeometry()[0].map(p => [p.x, p.y])), [
      [[0, 0], [10, 0]], [[10, 0], [20, 0]], [[20, 0], [30, 0]],
    ]);
    assert.ok(parts.every(f => f.id === 42 && f.properties.name === 'Road' && f.properties.ref === 'A8'));
    const building = new VectorTile(new PbfReader(result)).layers.building.feature(0);
    assert.equal(building.id, 71);
    assert.equal(building.properties.colour, 'red');
  }
});

test('crossing ground roads and nearby parallel roads retain their labels', () => {
  const data = encode({
    transportation: [line([[0, 0], [30, 0]], { brunnel: 'bridge' })],
    transportation_name: [
      line([[15, -20], [15, 20]], { name: 'Below' }),
      line([[0, 5], [30, 5]], { name: 'Beside' }),
      line([[0, 0], [30, 0]], { name: 'Above' }),
      line([[0, 0], [30, 0]], { name: 'Mapped tunnel', brunnel: 'tunnel' }),
    ],
  });
  const parts = labels(roadTileLabels(data));
  assert.deepEqual(parts.map(f => f.properties.brunnel), [undefined, undefined, 'bridge', 'tunnel']);
});

test('tiles without elevated road segments are returned unchanged', () => {
  const data = encode({
    transportation: [line([[0, 0], [30, 0]])],
    transportation_name: [line([[0, 0], [30, 0]], { name: 'Road' })],
  });
  assert.equal(roadTileLabels(data), data);
});

test('ordinary road arrows and names receive stable keys before they reach the map', () => {
  const data = encode({
    transportation: [line([[0, 0], [30, 0]], { oneway: 1 })],
    transportation_name: [line([[0, 0], [30, 0]], { name: 'Approach' })],
  });
  const prepared = prepareRoadTile(data, '14/9867/8250', 14, 9867, 8250);
  const tile = new VectorTile(new PbfReader(prepared.data));
  assert.equal(prepared.symbols.length, 2);
  for (const name of ['transportation', 'transportation_name']) {
    const feature = tile.layers[name].feature(0);
    const key = feature.properties.osm3d_road_symbol;
    assert.ok(key);
    assert.ok(prepared.symbols.some(symbol => symbol.key === key && symbol.lines.length === 1));
  }
  assert.deepEqual(prepareRoadTile(data, '14/9867/8250', 14, 9867, 8250).symbols, prepared.symbols);
});
