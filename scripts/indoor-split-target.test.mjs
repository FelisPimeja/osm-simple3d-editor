import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { before, after, test } from 'node:test';
import { createServer, transformWithOxc } from 'vite';
let vite, DrawTool, startSplitCode, continueSplitCode;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ DrawTool } = await vite.ssrLoadModule('/src/edit/draw-tool.ts'));
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const start = main.indexOf('function startSplit()');
  const end = main.indexOf('/** «Рассечь» на плане этажа:', start);
  assert.ok(start >= 0 && end > start);
  startSplitCode = (await transformWithOxc(main.slice(start, end), 'start-split.ts')).code;
  const finalStart = main.indexOf('  // Continue cutting the resulting pieces');
  const finalEnd = main.indexOf('  selectIndoorMany(sel);', finalStart) + '  selectIndoorMany(sel);'.length;
  assert.ok(finalStart >= 0 && finalEnd > finalStart);
  continueSplitCode = (await transformWithOxc(main.slice(finalStart, finalEnd), 'continue-split.ts')).code;

});
after(async () => await vite.close());

for (const selectedKey of ['way/-517', 'way/-523']) test(`first shared-edge snap on the neighbour does not replace selected ${selectedKey}`, () => {
  const neighbour = selectedKey === 'way/-517' ? 'way/-523' : 'way/-517';
  let snapKey = neighbour;
  const commits = [];
  const tool = Object.assign(Object.create(DrawTool.prototype), {
    state: 'off', pts: [], steps: [], z: 0, tracing: false,
    layer: {
      snapAt: point => ({ key: snapKey, kind: 'edge', local: { x: point[0], y: point[1], z: 3.5 }, point }),
      belowOnlySnap: () => false, focusProject: () => undefined,
    },
    plane: () => 3.5,
    // Rendering and startup widgets are irrelevant to hit/target routing.
    begin(shape) { this.shape = shape; this.state = 'draw'; },
    hint() {}, preview() {}, traceTo() { return []; },
  });
  const idle = { stop() {} };
  const context = {
    editorDebug: { record() {} }, focus: { key: 'relation/21968458' }, shownLevel: { n: 1, floor: 3.5 },
    indoorSelection: [{ key: selectedKey, kind: 'area', tags: { indoor: 'area', level: '1' }, polygons: [{ outer: [[0,0],[4,0],[4,4],[0,4]], inners: [] }] }],
    selectedRoomWalls: [], cutOnly: undefined,
    moveTool: idle, shapeTool: idle, pushTool: idle, splitTool: idle, measureTool: idle,
    rotateTool: idle, scaleTool: idle, paintTool: idle, offsetTool: idle, drawTool: tool,
    splittableWall: () => false, isIndoorCutPolygon: f => f.kind === 'area', select() {},
  };
  tool.commit = (points, z) => { commits.push({ keys: [...context.cutOnly], points: structuredClone(points), z }); return 'diagnostic refusal'; };
  vm.runInNewContext(startSplitCode + '\nstartSplit();', context);
  assert.deepEqual([...context.cutOnly], [selectedKey]);
  tool.click([1,0]);
  assert.equal(tool.snap.key, neighbour);
  assert.deepEqual([...context.cutOnly], [selectedKey]);
  assert.deepEqual(context.indoorSelection.map(f => f.key), [selectedKey]);
  snapKey = 'way/-84'; tool.click([1,4]);
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0], { keys: [selectedKey], points: [[1,0],[1,4]], z: 3.5 });
});

function continuationContext(keys, live) {
  const ctx = { cutOnly: keys && new Set(keys), rebuilt: new Map(), replaced: [], created: [],
    indoorKey: key => key, buildingIndoorFor: key => live.get(key), editorDebug: { record() {} },
    selectIndoorMany(features) { ctx.selection = features.map(f => f.key); } };
  return ctx;
}
const feature = key => ({ key });
test('successive cuts of one selected multipolygon retain its new pieces and the untouched second target', () => {
  const live = new Map(['way/-599', 'way/-606', 'relation/-607'].map(k => [k, feature(k)]));
  const ctx = continuationContext(['way/-599', 'relation/-600'], live);
  ctx.replaced = [{ f: feature('relation/-600') }];
  ctx.created = ['way/-606', 'relation/-607'].map(feature);
  vm.runInNewContext(continueSplitCode, ctx);
  assert.deepEqual([...ctx.cutOnly], ['way/-599', 'way/-606', 'relation/-607']);
  assert.deepEqual([...ctx.selection], [...ctx.cutOnly]);
  assert.ok([...ctx.cutOnly].every(k => live.has(k)));
  // Another cell is cut out of the remaining multipolygon without restarting Split.
  live.delete('relation/-607');
  for (const k of ['way/-610', 'relation/-611']) live.set(k, feature(k));
  ctx.replaced = [{ f: feature('relation/-607') }];
  ctx.created = ['way/-610', 'relation/-611'].map(feature);
  vm.runInNewContext(`{${continueSplitCode}}`, ctx);
  assert.deepEqual([...ctx.cutOnly], ['way/-599', 'way/-606', 'way/-610', 'relation/-611']);
  assert.ok([...ctx.cutOnly].every(k => live.has(k)));
});
test('unrestricted Split remains unrestricted after selecting its resulting pieces', () => {
  const live = new Map(['way/1','way/-2'].map(k => [k, feature(k)]));
  const ctx = continuationContext(undefined, live);
  ctx.rebuilt.set('way/1', {}); ctx.created = [feature('way/-2')];
  vm.runInNewContext(continueSplitCode, ctx);
  assert.equal(ctx.cutOnly, undefined);
  assert.deepEqual([...ctx.selection], ['way/1','way/-2']);
});
