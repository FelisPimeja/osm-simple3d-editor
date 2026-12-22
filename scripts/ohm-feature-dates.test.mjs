import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, OverpassTiles, existsIn, dateSpan, buildRoadMesh, tileBbox;
before(async () => {
  globalThis.location = { search: '?server=ohm', href: 'http://localhost/?server=ohm' };
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ OverpassTiles, tileBbox } = await vite.ssrLoadModule('/src/view/overpass-tiles.ts'));
  ({ existsIn, dateSpan } = await vite.ssrLoadModule('/src/osm/dates.ts'));
  ({ buildRoadMesh } = await vite.ssrLoadModule('/src/render/road-geometry.ts'));
  // No network or IndexedDB: supply the same cached features across date changes.
  OverpassTiles.prototype.loadStoredKeys = () => {};
});
after(async () => { await vite.close(); delete globalThis.location; });

function fixture() {
  const tiles = new OverpassTiles({}, { groupKeys: () => [], treeSignature: () => undefined, setTrees: () => {} }, () => {});
  const old = { start_date: '1938', end_date: '1970' };
  const current = { start_date: '1980' };
  const road = (id, tags) => ({ id, nodes: [1, 2], coords: [[0, 0], [0.001, 0]], tags });
  const roads = [road(1, { highway: 'primary', bridge: 'yes', ...old }),
    road(2, { highway: 'primary', tunnel: 'yes', ...current }),
    road(3, { highway: 'primary', ...old }), // obsolete approach must not influence the network
    road(4, { highway: 'primary' })];
  tiles.cache.set('tile', { state: 'ready', roads, features: [] });
  tiles.wanted = ['tile'];
  return { tiles, old, current };
}
function setDate(tiles, date) {
  tiles.setFeatureFilter(date ? (f) => existsIn(f.tags, dateSpan(date)) : () => true);
}

test('bridge, tunnel and approach network changes date without reloading cached data', () => {
  const { tiles } = fixture();
  setDate(tiles, '1962-05-25');
  assert.deepEqual(tiles.roads().map((r) => r.id), [1, 3, 4]);
  setDate(tiles, '1985-01-13');
  assert.deepEqual(tiles.roads().map((r) => r.id), [2, 4]);
  setDate(tiles, undefined); // ordinary OSM: no date filtering
  assert.deepEqual(tiles.roads().map((r) => r.id), [1, 2, 3, 4]);
});

test('indoor date visibility and cache revision change even when building parts stay unchanged', () => {
  const { tiles, old, current } = fixture();
  const rooms = [old, current, {}].map((tags) => ({ tags: { indoor: 'room', level: '5', ...tags } }));
  setDate(tiles, '1962-05-25');
  const revision = tiles.visibilityRevision;
  assert.deepEqual(rooms.filter((f) => tiles.isVisible(f)), [rooms[0], rooms[2]]);
  setDate(tiles, '1985-01-13');
  assert.notEqual(tiles.visibilityRevision, revision);
  assert.deepEqual(rooms.filter((f) => tiles.isVisible(f)), [rooms[1], rooms[2]]);
  // Unsaved tag edits use the effective tags, not a prefiltered cached copy.
  assert.equal(tiles.isVisible({ tags: { ...rooms[0].tags, end_date: '1990' } }), true);
  setDate(tiles, '1970-01-01');
  assert.equal(tiles.isVisible(rooms[0]), false); // end_date is exclusive
});

test('dated plazas change with the selected period and can render without road lines', () => {
  const { tiles, old, current } = fixture();
  const polygons = [{ outer: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]], inners: [] }];
  const areas = [
    { type: 'way', id: 1, kind: 'pedestrian', polygons, tags: { place: 'square', ...old } },
    { type: 'relation', id: 2, kind: 'pedestrian', polygons, tags: { place: 'square', ...current } },
  ];
  tiles.cache.get('tile').roadAreas = areas;
  setDate(tiles, '1962');
  assert.deepEqual(tiles.roadAreas(), [areas[0]]);
  setDate(tiles, '1970');
  assert.deepEqual(tiles.roadAreas(), []);
  setDate(tiles, '1980');
  assert.deepEqual(tiles.roadAreas(), [areas[1]]);
  assert.ok(buildRoadMesh([], (p) => p, [], true, undefined, tiles.roadAreas(), 1).ground.positions.length > 0);
  setDate(tiles, undefined);
  assert.deepEqual(tiles.roadAreas(), areas);
});

test('facade openings are rebuilt from the same raw feature when the date changes', () => {
  const key = '16/32768/32768';
  const ring = [[0, -0.003], [0.003, -0.003], [0.003, 0], [0, 0]];
  const entrances = [{ id: 1, tags: { entrance: 'yes', end_date: '1970' } }];
  const windows = [{ id: 2, tags: { window: 'yes', start_date: '1980' } }];
  const building = { key: 'way/1', kind: 'building', tags: { building: 'yes' },
    polygons: [{ outer: ring, inners: [] }], entrances, windows };
  let shown;
  const layer = { groupKeys: () => [], hideInView: () => {}, treeSignature: () => undefined, setTrees: () => {},
    setGroupAsync: async (_key, features) => { shown = features[0]; return []; } };
  const tiles = new OverpassTiles({}, layer, () => {});
  tiles.cache.set(key, { state: 'ready', features: [building] });
  tiles.wanted = [key];
  tiles.show(key); // In-flight tiles may not be in groupKeys() yet.
  setDate(tiles, '1962');
  assert.deepEqual(shown.entrances, entrances);
  assert.deepEqual(shown.windows, []);
  setDate(tiles, '1985');
  assert.deepEqual(shown.entrances, []);
  assert.deepEqual(shown.windows, windows);
  assert.deepEqual(tiles.facadeSource(shown).entrances, entrances);
  setDate(tiles, '1962');
  assert.deepEqual(shown.entrances, entrances);
  assert.deepEqual(shown.windows, []);
});

test('forest spacing changes when buildings and clearances enter and leave the selected period', async () => {
  const key = '16/32768/32768';
  const [w, s, e, n] = tileBbox(key);
  const ring = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n]];
  const woods = [{ key: 'way/1', polygons: [{ outer: ring(w, s, e, n), inners: [] }] }];
  const building = { tags: { building: 'yes', start_date: '1970' },
    polygons: [{ outer: ring(w, s, (w + e) / 2, n), inners: [] }] };
  const clear = [{ line: [[w, (s + n) / 2], [e, (s + n) / 2]], r: 80, dates: { start_date: '1980' } }];
  let drawn;
  const layer = { groupKeys: () => [], treeSignature: () => drawn?.signature, setTrees: (_key, trees) => { drawn = trees; } };
  const tiles = new OverpassTiles({}, layer, () => {});
  tiles.cache.set(key, { state: 'ready', fetchedAt: 1, features: [building], trees: { woods, clear, points: [], rows: [] } });
  tiles.wanted = [key];
  async function count(date) {
    setDate(tiles, date);
    await Promise.resolve();
    return drawn.count;
  }
  const before = await count('1960');
  const withBuilding = await count('1970');
  const withRoad = await count('1980');
  assert.ok(before > withBuilding && withBuilding > withRoad && withRoad > 0);
  assert.equal(await count('1960'), before);
  setDate(tiles, '1980');
  setDate(tiles, '1970');
  await Promise.resolve();
  assert.equal(drawn.count, withBuilding);
});
