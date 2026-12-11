import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, createIndoorArea, sameIndoorShape, EditSession, parseBuildings;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ createIndoorArea, sameIndoorShape } = await vite.ssrLoadModule('/src/edit/indoor-copy.ts'));
  ({ EditSession } = await vite.ssrLoadModule('/src/edit/session.ts'));
  ({ parseBuildings } = await vite.ssrLoadModule('/src/osm/model.ts'));
});
after(async () => await vite.close());
const square = (x, y, size = 1) => [[x,y],[x+size,y],[x+size,y+size],[x,y+size]];
const polygon = (x = 0) => ({ outer: square(x,0,4), inners: [square(x+1,1)] });
function context() {
  let id = -1;
  const known = new Map();
  return { next: () => id--, nodeFor: p => {
    const k = p.join(',');
    if (!known.has(k)) known.set(k, { p, id: id-- });
    return known.get(k);
  } };
}
const tags = { indoor: 'wall', type: 'multipolygon', level: '1', height: '3' };
function make(polygons, t = tags, force = false) {
  const c = context(); return createIndoorArea(polygons, t, c.nodeFor, c.next, undefined, force);
}
test('all islands and holes form one relation, with closed untagged member ways', () => {
  const { feature, edits } = make([polygon(), polygon(10)]);
  assert.equal(feature.polygons.length, 2);
  const relation = edits.at(-1).create;
  assert.equal(relation.tags.type, 'multipolygon');
  assert.equal(relation.tags.level, '1');
  assert.equal(relation.tags.height, '3');
  assert.deepEqual(relation.relMembers.map(m => m.role), ['outer','inner','outer','inner']);
  for (const m of relation.relMembers) {
    const way = edits.find(e => e.key === `way/${m.ref}`).create;
    assert.deepEqual(way.tags, {});
    assert.equal(way.line.ids[0], way.line.ids.at(-1));
    assert.deepEqual(way.line.coords[0], way.line.coords.at(-1));
  }
  const session = new EditSession([], () => {});
  session.editMany(edits);
  assert.equal(session.changes().length, edits.length);
  assert.deepEqual(session.get(feature.key).polygons, feature.polygons);
  session.undo(); assert.equal(session.changes().length, 0);
  session.redo(); assert.equal(session.changes().length, edits.length);
});
test('a single outer can preserve relation identity; simple areas still become ways', () => {
  const polys = [{ outer: square(0,0), inners: [] }];
  assert.ok(make(polys, tags, true).feature.key.startsWith('relation/'));
  const area = make(polys, { indoor: 'wall', level: '1' });
  assert.ok(area.feature.key.startsWith('way/'));
  assert.equal(area.feature.tags.area, 'yes');
});
test('collapsed holes and islands reject the entire copy instead of losing geometry', () => {
  const bad = { outer: [[0,0],[0,0],[0,0]], inners: [] };
  assert.equal(make([polygon(), bad]), undefined);
  assert.equal(make([{ outer: square(0,0,4), inners: [bad.outer] }]), undefined);
  assert.equal(make([]), undefined);
});
test('copy detection compares every island and hole, accepting reordered/reversed rings', () => {
  const a = make([polygon(), polygon(10)]).feature;
  const b = structuredClone(a);
  b.polygons.reverse();
  for (const p of b.polygons) { p.outer.reverse(); p.inners[0].push(p.inners[0].shift()); }
  assert.equal(sameIndoorShape(a, b), true);
  b.polygons[0].inners[0][0][0] += 0.1;
  assert.equal(sameIndoorShape(a, b), false);
  const c = structuredClone(a); c.polygons[1].outer[0][0] += 0.1;
  assert.equal(sameIndoorShape(a, c), false);
});
test('relation/21971936 copies all seven wall islands to level 1 without source edits', () => {
  const elements = JSON.parse(readFileSync(new URL('./fixtures/indoor-wall-21971936.json', import.meta.url))).elements;
  const f = parseBuildings(elements).indoor.find(f => f.key === 'relation/21971936');
  assert.ok(f); assert.equal(f.polygons.length, 7);
  const original = JSON.stringify(f);
  const { feature, edits } = make(f.polygons, { ...f.tags, level: '1' }, true);
  assert.equal(feature.polygons.length, 7);
  assert.equal(edits.at(-1).create.relMembers.length, 7);
  assert.equal(sameIndoorShape(f, feature), true);
  assert.equal(feature.tags.level, '1');
  assert.equal(JSON.stringify(f), original);
  assert.ok(edits.every(e => Number(e.key.split('/')[1]) < 0));
});
