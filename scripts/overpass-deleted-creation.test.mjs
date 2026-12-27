import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite, OverpassTiles, zoom;
before(async () => {
  globalThis.location = new URL('http://localhost/?server=osm');
  globalThis.history = { replaceState() {} };
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ OverpassTiles, OVERPASS_TILE_ZOOM: zoom } = await vite.ssrLoadModule('/src/view/overpass-tiles.ts'));
});
after(async () => { await vite.close(); delete globalThis.location; delete globalThis.history; });

const feature = (lng) => ({ key: 'way/-1', polygons: [{ outer: [[lng, 1], [lng + 0.001, 1], [lng + 0.001, 1.001], [lng, 1.001]], inners: [] }] });
const tileOf = (f) => {
  const lng = f.polygons[0].outer.reduce((s, p) => s + p[0], 0) / 4;
  const lat = 1.0005 * Math.PI / 180;
  return `${zoom}/${Math.floor((lng + 180) / 360 * 2 ** zoom)}/${Math.floor((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * 2 ** zoom)}`;
};
function setup(previous, current) {
  const tiles = [...new Set([tileOf(previous), ...current.map(tileOf)])];
  const meshes = new Map(tiles.map((t) => [t, new Map()]));
  meshes.get(tileOf(previous)).set(previous.key, previous);
  const manager = Object.create(OverpassTiles.prototype);
  manager.cache = new Map(tiles.map((t) => [t, { state: 'ready', features: [] }]));
  manager.rendered = new Map([[previous.key, { feature: previous }]]);
  manager.hiddenOutlines = new Map();
  manager.layer = {
    groupKeys: () => tiles,
    hasFeature: (key) => [...meshes.values()].some((items) => items.has(key)),
    setViewHidden: () => {},
    patchGroup: (t, upsert, remove) => {
      for (const key of remove) meshes.get(t).delete(key);
      for (const f of upsert) meshes.get(t).set(f.key, f);
      return upsert.map((f) => ({ feature: f }));
    },
  };
  manager.allFeatures = () => [];
  manager.extras = () => current;
  manager.ownedFeatures = (t) => ({ features: current.filter((f) => tileOf(f) === t), hidden: [] });
  manager.bareOutline = () => false;
  manager.onChange = () => {};
  return { manager, meshes };
}

test('deleting or undoing an edited new building removes its rendered mesh without source data', () => {
  const old = feature(10);
  const { manager, meshes } = setup(old, []);
  manager.rerenderFeatures([old.key]);
  assert.equal(meshes.get(tileOf(old)).size, 0);
  assert.equal(manager.rendered.has(old.key), false);
});

test('moving a created building refreshes both its previous and current tiles', () => {
  const old = feature(10), moved = feature(20);
  const { manager, meshes } = setup(old, [moved]);
  manager.rerenderFeatures([old.key]);
  assert.equal(meshes.get(tileOf(old)).size, 0);
  assert.equal(meshes.get(tileOf(moved)).get(old.key), moved);
});
