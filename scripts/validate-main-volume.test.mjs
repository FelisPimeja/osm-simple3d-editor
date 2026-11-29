import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, validateBuilding;
before(async () => {
  globalThis.localStorage = { getItem: () => 'en' };
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ validateBuilding } = await vite.ssrLoadModule('/src/edit/validate.ts'));
});
after(async () => { await vite.close(); delete globalThis.localStorage; });

const fixOf = (issues) => issues.find((i) => i.fix?.addPart)?.fix.addPart;

// relation/17231932: the outline carries the main volume, the only part is a small storey on the roof
test('a roof storey without a main volume part offers the part, topped at the storey bottom', () => {
  const data = JSON.parse(readFileSync(new URL('./fixtures/relation-17231932.json', import.meta.url), 'utf8'));
  const features = Object.entries(data.ways).map(([id, w]) => ({ key: `way/${id}`, type: 'way', id: Number(id), version: 1,
    kind: w.tags.building ? 'building' : 'part', tags: w.tags, hasParts: !!w.tags.building,
    polygons: [{ outer: w.nodes.map((n) => data.nodes[n]), inners: [], outerIds: w.nodes, innerIds: [] }] }));
  const g = { key: 'relation/17231932', type: 'relation', id: 17231932, version: 1, tags: data.tags,
    members: features.map((f) => f.key), roles: features.map((f) => (f.tags.building ? 'outline' : 'part')) };
  const fix = fixOf(validateBuilding(g, features));
  assert.ok(fix);
  // Bottom of the roof storey is given in levels — the new part uses levels too, not a metre guess
  assert.deepEqual(fix.tags, { 'building:part': 'yes', 'building:levels': '11' });
  const outline = features.find((f) => f.tags.building);
  assert.deepEqual(fix.pieces[0].ids, outline.polygons[0].outerIds);
});

// Synthetic squares near the equator: 1e-4° ≈ 11 m
const sq = (x0, y0, x1, y1, id0) => ({ outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], inners: [], outerIds: [id0, id0 + 1, id0 + 2, id0 + 3], innerIds: [] });
const B = (parts, outlineTags = { building: 'yes', height: '30' }) => {
  const outline = { key: 'way/1', type: 'way', id: 1, version: 1, kind: 'building', tags: outlineTags, hasParts: true, polygons: [sq(0, 0, 4e-4, 4e-4, 10)] };
  const ps = parts.map((p, i) => ({ key: `way/${i + 2}`, type: 'way', id: i + 2, version: 1, kind: 'part', tags: { 'building:part': 'yes', ...p.tags }, hasParts: false, polygons: [p.poly] }));
  const features = [outline, ...ps];
  const g = { key: 'relation/9', type: 'relation', id: 9, version: 1, tags: { type: 'building' }, members: features.map((f) => f.key), roles: ['outline', ...ps.map(() => 'part')] };
  return validateBuilding(g, features);
};

test('ground parts are subtracted, the rest gets the outline height and shares its nodes', () => {
  const fix = fixOf(B([{ tags: { height: '10' }, poly: sq(0, 0, 2e-4, 4e-4, 100) }]));
  assert.ok(fix);
  assert.equal(fix.tags.height, '30');
  assert.equal(fix.pieces[0].outer.length, 4);
  // Corners on the outline reuse its nodes; corners on the ground part reuse the part's
  assert.ok(fix.pieces[0].ids.includes(11) && fix.pieces[0].ids.includes(12) && fix.pieces[0].ids.includes(101) && fix.pieces[0].ids.includes(102));
});

test('a raised part with min_height caps the new part at its bottom', () => {
  const fix = fixOf(B([{ tags: { min_height: '24', height: '30' }, poly: sq(1e-4, 1e-4, 3e-4, 3e-4, 100) }]));
  assert.deepEqual(fix?.tags, { 'building:part': 'yes', height: '24' });
});

test('a canopy sticking out of the outline does not set the height', () => {
  assert.equal(fixOf(B([{ tags: { min_height: '3', height: '3.5' }, poly: sq(-1e-4, 1e-4, 1e-4, 2e-4, 100) }])), undefined);
});

test('raised parts with different bottoms side by side are left to a human', () => {
  assert.equal(fixOf(B([
    { tags: { min_height: '24', height: '30' }, poly: sq(0, 0, 1e-4, 1e-4, 100) },
    { tags: { min_height: '12', height: '30' }, poly: sq(3e-4, 3e-4, 4e-4, 4e-4, 200) },
  ])), undefined);
});

test('a setback tier standing on a lower raised tier does not block the fix', () => {
  const fix = fixOf(B([
    { tags: { min_height: '20', height: '25' }, poly: sq(0, 0, 4e-4, 4e-4, 100) },
    { tags: { min_height: '25', height: '30' }, poly: sq(1e-4, 1e-4, 3e-4, 3e-4, 200) },
  ]));
  assert.equal(fix?.tags.height, '20');
});

test('a thin sliver left by ground parts is not a missing volume', () => {
  assert.equal(fixOf(B([{ tags: { height: '30' }, poly: sq(0, 0, 3.99e-4, 4e-4, 100) }])), undefined);
});

test('underground parts are not subtracted and canopy buildings get no fix', () => {
  const fix = fixOf(B([{ tags: { 'building:part': 'yes', layer: '-1', min_height: '-6', height: '0' }, poly: sq(0, 0, 2e-4, 2e-4, 100) },
    { tags: { min_height: '24', height: '30' }, poly: sq(1e-4, 1e-4, 3e-4, 3e-4, 200) }]));
  assert.equal(fix?.pieces[0].outer.length, 4);
  assert.equal(fixOf(B([{ tags: { 'building:part': 'roof', min_height: '4', height: '5' }, poly: sq(0, 0, 4e-4, 4e-4, 100) }], { building: 'roof' })), undefined);
});

test('ground parts splitting the outline get one main volume part per piece', () => {
  const fix = fixOf(B([{ tags: { height: '10' }, poly: sq(1.5e-4, 0, 2.5e-4, 4e-4, 100) }]));
  assert.equal(fix?.pieces.length, 2);
  assert.equal(fix.tags.height, '30');
});

test('parts far apart but inside the outline are not remote; one outside it is', () => {
  const remote = (issues) => issues.filter((i) => i.code === 'remote-part').map((i) => i.key);
  const parts = [{ tags: { height: '30' }, poly: sq(0, 0, 0.5e-4, 0.5e-4, 100) }, { tags: { height: '30' }, poly: sq(3.5e-4, 3.5e-4, 4e-4, 4e-4, 200) }];
  assert.deepEqual(remote(B(parts)), []);
  assert.deepEqual(remote(B([...parts.slice(0, 1), { tags: { height: '30' }, poly: sq(9e-4, 9e-4, 9.5e-4, 9.5e-4, 200) }])), ['way/3']);
});
