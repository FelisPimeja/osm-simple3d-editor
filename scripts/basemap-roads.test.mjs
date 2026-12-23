import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';

let vite, syncBasemapRoadLayers;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ syncBasemapRoadLayers } = await vite.ssrLoadModule('/src/view/basemap-roads.ts'));
});

test('road symbols are gated before cells are available and restored when 3D is disabled', () => {
  const layer = { id: 'arrow', type: 'symbol', 'source-layer': 'transportation' };
  const map = {
    getStyle: () => ({ layers: [layer] }),
    setFilter: (_, filter) => { layer.filter = filter; },
  };
  const matches = (key, type = 2) => featureFilter(layer.filter, 'filter')
    .filter({ zoom: 19 }, { type, properties: { osm3d_road_symbol: key } });
  syncBasemapRoadLayers(map, true, false, true, true, []);
  assert.equal(matches('unknown'), false);
  assert.equal(matches(undefined), false);
  assert.equal(matches(undefined, 1), true);
  syncBasemapRoadLayers(map, true, false, true, true, ['ground']);
  assert.equal(matches('ground'), true);
  assert.equal(matches('ramp'), false);
  syncBasemapRoadLayers(map, false, false, true, true, []);
  assert.equal(matches('ramp'), true);
});
after(async () => { await vite?.close(); });

test('bridge and tunnel symbols follow toggles and zoom while ground symbols keep their original filters', () => {
  const layers = [
    { id: 'road_one_way_arrow', type: 'symbol', 'source-layer': 'transportation', filter: ['==', ['get', 'oneway'], 1] },
    { id: 'road_one_way_arrow_opposite', type: 'symbol', 'source-layer': 'transportation', filter: ['==', 'oneway', -1] },
    { id: 'highway-name-major', type: 'symbol', 'source-layer': 'transportation_name' },
    { id: 'highway-shield', type: 'symbol', 'source-layer': 'transportation_name', filter: ['has', 'ref'] },
    { id: 'poi', type: 'symbol', 'source-layer': 'poi' },
    ...['road', 'bridge', 'tunnel'].map(kind => ({ id: kind + '_motorway', type: 'line', 'source-layer': 'transportation' })),
  ];
  const originals = layers.map(layer => structuredClone(layer.filter));
  const visibility = new Map(), changed = [];
  const map = {
    getStyle: () => ({ layers }),
    getLayoutProperty: id => visibility.get(id),
    setLayoutProperty: (id, _, value) => visibility.set(id, value),
    setFilter: (id, filter) => { layers.find(layer => layer.id === id).filter = filter; changed.push(id); },
  };
  const matches = (id, properties) => featureFilter(layers.find(layer => layer.id === id).filter, 'filter')
    .filter({ zoom: 19 }, { type: 2, properties });
  for (const [active, bridges, tunnels] of [[true, true, true], [true, false, true], [true, true, false], [false, true, true], [true, false, false]]) {
    syncBasemapRoadLayers(map, active, true, bridges, tunnels);
    for (const brunnel of [undefined, 'ford', 'bridge', 'tunnel']) {
      const visible = !(active && ((bridges && brunnel === 'bridge') || (tunnels && brunnel === 'tunnel')));
      assert.equal(matches('highway-name-major', { brunnel }), visible);
      assert.equal(matches('highway-shield', { brunnel, ref: 'A8' }), visible);
      assert.equal(matches('road_one_way_arrow', { brunnel, oneway: 1 }), visible);
      assert.equal(matches('road_one_way_arrow_opposite', { brunnel, oneway: -1 }), visible);
      assert.equal(matches('road_one_way_arrow', { brunnel, oneway: -1 }), false);
      assert.equal(matches('highway-shield', { brunnel }), false);
    }
    assert.equal(visibility.get('bridge_motorway') ?? 'visible', active && bridges ? 'none' : 'visible');
    assert.equal(visibility.get('tunnel_motorway') ?? 'visible', active && tunnels ? 'none' : 'visible');
    const calls = changed.length;
    syncBasemapRoadLayers(map, active, true, bridges, tunnels);
    assert.equal(changed.length, calls);
  }
  assert.ok(!changed.includes('poi'));
  layers.forEach((layer, i) => assert.deepEqual(layer.filter ?? undefined, originals[i]));
});
