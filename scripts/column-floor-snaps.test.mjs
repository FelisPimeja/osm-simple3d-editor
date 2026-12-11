import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, BuildingsLayer, indoorFloorSnapItems;
before(async () => {
  globalThis.window = {};
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ BuildingsLayer, indoorFloorSnapItems } = await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
});
after(async () => { await vite.close(); delete globalThis.window; });
const ll = (x,y) => [37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
const poly = { outer: [[0,0],[1,0],[1,1],[0,1]].map(p=>ll(...p)), inners: [] };
const column = { key: 'way/1577814667', type: 'way', id: 1577814667, version: 1, kind: 'part', hasParts: false,
  tags: { 'building:part': 'column', min_height: '0.5', height: '12.5' }, polygons: [poly] };
test('a tall column exposes floor-plane vertices, midpoints and edges on every occupied storey', () => {
  const layer = new BuildingsLayer('test'); layer.setFocus([column]);
  layer.setFloorMarks([.5,3.5,6.5,9.5,12.5]);
  for (const floor of [.5,3.5,6.5,9.5]) {
    layer.setLevel({ floor, cut: floor+3, items: [], doors: [] });
    const points = layer.focusSnapPoints(column.key);
    assert.equal(points.filter(p=>p.kind==='vertex' && Math.abs(p.p.z-floor)<1e-6).length,4);
    const edges = layer.traceEdges().flat().filter(e=>e.key===column.key && Math.abs(e.a.z-floor)<1e-6 && Math.abs(e.b.z-floor)<1e-6);
    assert.equal(edges.length,4);
    for (const e of edges) {
      const midpoint=e.a.clone().add(e.b).multiplyScalar(.5);
      assert.ok(points.some(p=>p.kind==='midpoint' && p.p.distanceTo(midpoint)<1e-6));
    }
  }
  layer.setLevel({ floor: 15.5, cut: 18.5, items: [], doors: [] });
  assert.ok(layer.focusSnapPoints(column.key).every(p=>Math.abs(p.p.z-15.5)>1e-6));
  layer.setLevel(undefined);
  assert.ok(layer.focusSnapPoints(column.key).filter(p=>p.kind==='vertex').every(p=>p.p.z===.5 || p.p.z===12.5));
});
test('continuing indoor columns get floor-plane boundaries without duplicating an on-level column', () => {
  const it = { key:column.key, kind:'column', polygons:[poly], z:.5 };
  const level = { floor:3.5, cut:6.5, items:[], doors:[], below:[{cut:9.5,items:[it],doors:[]}] };
  const result = indoorFloorSnapItems(level);
  assert.equal(result.length,1); assert.equal(result[0].z,3.5); assert.equal(result[0].key,it.key);
  assert.equal(it.z,.5);
  level.items=[{...it,z:3.5}];
  assert.equal(indoorFloorSnapItems(level).length,1);
  level.items=[]; level.below[0].cut=3.5;
  assert.equal(indoorFloorSnapItems(level).length,0);
  level.below[0].cut=9.5; level.below[0].items=[{...it,cutOnly:true}];
  assert.equal(indoorFloorSnapItems(level).length,0);
});

for (const wire of [false,true]) test(`an upper-floor indoor column draws its contact contour, wireframe=${wire}`, () => {
  const layer=new BuildingsLayer('test'); layer.setGraphics({edges:true});
  const building={...column,key:'way/1',id:1,tags:{building:'yes',height:'12.5'},kind:'building',
    polygons:[{outer:[[0,0],[10,0],[10,10],[0,10]].map(p=>ll(...p)),inners:[]}]};
  layer.setFocus([building]);
  layer.map={getCanvas:()=>({width:1600,height:1200,clientWidth:800,clientHeight:600}),triggerRepaint(){}};
  layer.setWireframe(wire);
  const footprint={outer:[[3,3],[4,3],[4,4],[3,4]].map(p=>ll(...p)),inners:[]};
  layer.setLevel({floor:3.5,cut:6.5,items:[{key:column.key,kind:'column',polygons:[footprint],z:3.5,noFloor:true}],doors:[]});
  const contact=layer.indoorObj.getObjectByName('indoor-floor-contact');
  assert.ok(contact,'column floor boundary must be rendered even without its own slab');
  assert.equal(contact.material.depthTest,true);
  const a=contact.geometry.getAttribute('instanceStart'),b=contact.geometry.getAttribute('instanceEnd');
  assert.equal(a.count,4);
  for(let i=0;i<a.count;i++){ assert.ok(Math.abs(a.getZ(i)-3.5)<1e-6); assert.ok(Math.abs(b.getZ(i)-3.5)<1e-6); }
});
