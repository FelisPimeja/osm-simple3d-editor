import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, BuildingsLayer, arc, fillet, circle;
before(async () => {
  globalThis.window = {};
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ BuildingsLayer } = await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
  arc = await vite.ssrLoadModule('/src/edit/shape-arc.ts');
  fillet = await vite.ssrLoadModule('/src/edit/shape-fillet.ts');
  circle = await vite.ssrLoadModule('/src/edit/shape-circle.ts');
});
after(async () => { await vite.close(); delete globalThis.window; });
const ll = ([x, y]) => [37 + x / (111320 * Math.cos(55 * Math.PI / 180)), 55 + y / 111320];
const feature = (outer, inners = []) => ({
  key: 'way/1', type: 'way', id: 1, version: 1, kind: 'part', hasParts: false,
  tags: { 'building:part': 'yes', min_height: '2', height: '12' },
  polygons: [{ outer: outer.map(ll), inners: inners.map(r => r.map(ll)) }],
});
function expectCenter(layer, center) {
  const expected = layer.focusToLocal(ll(center));
  for (const z of [2, 12]) {
    assert.ok(layer.focusSnapPoints('way/1').some(s => s.kind === 'center'
      && Math.hypot(s.p.x - expected[0], s.p.y - expected[1]) < 0.02 && s.p.z === z),
    `missing arc/circle centre at ${center}, z=${z}`);
  }
}

test('recognized side arcs expose their circle centre on both caps', () => {
  const chain = arc.arcPolyline([0, 0], [8, 0], 2, 7);
  const center = arc.fitArcCircle(chain).center;
  const layer = new BuildingsLayer('test');
  layer.setFocus([feature([...chain, [8, 8], [0, 8]])]);
  expectCenter(layer, center);
  assert.ok(layer.focusSnapPoints('way/1').every(s => s.filletRadius === undefined), 'ordinary arc advertised a fillet radius');
});

test('fillets expose circle centres, including inner rings and reversed winding', () => {
  const rounded = [[0, 8], ...fillet.filletPolyline([0, 8], [0, 0], [8, 0], 2, 5).slice(1, -1), [8, 0], [8, 8]];
  for (const ring of [rounded, rounded.toReversed()]) {
    const layer = new BuildingsLayer('test');
    layer.setFocus([feature([[-5, -5], [15, -5], [15, 15], [-5, 15]], [ring])]);
    expectCenter(layer, [2, 2]);
    for (const z of [2, 12]) {
      assert.ok(layer.focusSnapPoints('way/1').some(s => s.kind === 'center' && s.p.z === z
        && Math.abs(s.filletRadius - 2) < 0.02), 'recognized fillet centre lost radius metadata');
    }
  }
});

test('complete circles produce one centre per cap and changes invalidate the snap cache', () => {
  const layer = new BuildingsLayer('test');
  layer.setFocus([feature(circle.circleRing([3, 4], 2, 16))]);
  expectCenter(layer, [3, 4]);
  const centers = layer.focusSnapPoints('way/1').filter(s => s.kind === 'center' && [2, 12].includes(s.p.z));
  assert.equal(centers.length, 2);
  assert.ok(centers.every(s => s.filletRadius === undefined), 'complete circle advertised a fillet radius');
  layer.setFocus([feature(circle.circleRing([7, 9], 2, 16))]);
  expectCenter(layer, [7, 9]);
});

test('straight polygons do not acquire spurious circle centres', () => {
  const layer = new BuildingsLayer('test');
  layer.setFocus([feature([[0, 0], [8, 0], [8, 8], [0, 8]])]);
  assert.equal(layer.focusSnapPoints('way/1').filter(s => s.kind === 'center' && [2, 12].includes(s.p.z)).length, 0);
});
