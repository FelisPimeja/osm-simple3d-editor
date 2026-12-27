import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, BuildingsLayer, fillet;
before(async () => {
  globalThis.window = {};
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ BuildingsLayer } = await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
  fillet = await vite.ssrLoadModule('/src/edit/shape-fillet.ts');
});
after(async () => { await vite.close(); delete globalThis.window; });
const ll = ([x, y]) => [37 + x / (111320 * Math.cos(55 * Math.PI / 180)), 55 + y / 111320];
test('detached fillet deletion does not leave the original courtyard outline on the ground', () => {
  const outer = [[-5,-5],[15,-5],[15,15],[-5,15]].map(ll);
  const rounded = [[0,10], ...fillet.filletPolyline([0,10],[0,0],[10,0],3,5).slice(1,-1), [10,0],[10,10]].map(ll);
  const square = [[0,10],[0,0],[10,0],[10,10]].map(ll);
  const outline = { key:'relation/1',type:'relation',id:1,version:1,kind:'building',hasParts:true,
    tags:{building:'yes',height:'4.5'},polygons:[{outer,inners:[rounded]}] };
  const part = {...outline,key:'relation/2',id:2,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'4.5'}};
  const layer = new BuildingsLayer('test');
  layer.setFocus([outline,part]);
  layer.map = {getCanvas:()=>({width:800,height:600,clientWidth:800,clientHeight:600}),triggerRepaint(){}};
  const g = layer.groups.get('@focus');
  layer.previewFocusFeatures([{...part,polygons:[{outer,inners:[square]}]}]);
  layer.applyStrokes(g);
  assert.equal(g.strokes.geometry.getAttribute('position').count, 8, 'only outer outline edges should remain');
  assert.deepEqual(g.byKey.get(outline.key).feature.polygons[0].inners[0],rounded,'source outline must stay unchanged');
  layer.selected = new Set([outline.key]);
  layer.applyStrokes(g);
  assert.ok(g.strokeSelected.some(o=>o.geometry?.getAttribute('position')?.count === 2*(outer.length+rounded.length)),
    'selecting the original outline must expose its full courtyard for editing');
});
