import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, dropPartSeams, computeHeights, roofOnlyPart, buildTriangles;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ dropPartSeams } = await vite.ssrLoadModule('/src/render/part-seams.ts'));
  ({ computeHeights } = await vite.ssrLoadModule('/src/osm/heights.ts'));
  ({ roofOnlyPart } = await vite.ssrLoadModule('/src/osm/inherit.ts'));
  ({ buildTriangles } = await vite.ssrLoadModule('/src/render/building-geometry.ts'));
});
after(async () => { await vite?.close(); });
function rect(x0,y0,x1,y1,z=6) {
  const positions=new Float32Array([x0,y0,z,x1,y0,z,x1,y1,z,x0,y0,z,x1,y1,z,x0,y1,z]);
  const ring=[[x0,y0,z],[x1,y0,z],[x1,y1,z],[x0,y1,z]];
  return {positions, edges:new Float32Array(ring.flatMap((p,i)=>[...p,...ring[(i+1)%4]])),floorVertices:0,
    box:{min:{x:x0,y:y0,z},max:{x:x1,y:y1,z},isEmpty:()=>false}};
}
const length = edges => {let n=0;for(let i=0;i<edges.length;i+=6)n+=Math.hypot(edges[i+3]-edges[i],edges[i+4]-edges[i+1],edges[i+5]-edges[i+2]);return n;};
test('column top inside a coplanar roof disappears, exterior roof boundary stays',()=>{
  const result=dropPartSeams([rect(2,2,3,3),rect(0,0,10,10)],5,6);
  assert.ok(length(result[0])<.01);assert.ok(Math.abs(length(result[1])-40)<.01);
});
test('T junction removes only the covered part of an edge',()=>{
  const result=dropPartSeams([rect(0,0,4,4),rect(4,1,6,3)],5,6);
  assert.ok(Math.abs(length(result[0])-14)<.01);
  assert.ok(Math.abs(length(result[1])-6)<.01);
});
test('hole boundary remains when no surface fills its other side',()=>{
  const items=[rect(0,0,4,1),rect(0,3,4,4),rect(0,1,1,3),rect(3,1,4,3)];
  const result=dropPartSeams(items,5,6);
  assert.ok(Math.abs(result.reduce((n,e)=>n+length(e),0)-24)<.02);
});
test('height steps remain visible',()=>{
  const items=[rect(0,0,4,4),rect(4,1,6,3,7)];
  const result=dropPartSeams(items,5,6);
  assert.equal(length(result[0]),16);assert.equal(length(result[1]),8);
});
test('roof height from storeys produces no vertical base walls',()=>{
  for(const key of ['building:part','building']) {
    const tags={[key]:'roof','building:levels':'2','roof:shape':'flat'};
    const h=computeHeights(tags);
    assert.equal(h.top,6);assert.equal(h.min,6);assert.equal(h.wallTop,6);assert.equal(roofOnlyPart(tags),true);
    const mesh=buildTriangles([{outer:[[0,0],[10,0],[10,10],[0,10]],inners:[]}],h,tags);
    assert.equal(mesh.walls.length,0);assert.ok(mesh.roof.length>0);
  }
});
test('pitched roof keeps its slope and explicit wall=yes keeps base walls',()=>{
  const tags={'building:part':'roof','building:levels':'2','roof:shape':'gabled','roof:height':'2'};
  const h=computeHeights(tags);assert.equal(h.top,8);assert.equal(h.min,6);assert.equal(h.roofHeight,2);
  const explicit=computeHeights({...tags,wall:'yes'});assert.equal(explicit.min,0);assert.equal(explicit.wallTop,6);
  assert.equal(roofOnlyPart({...tags,wall:'yes'}),false);
});
test('flat roof slab extends 10 cm upwards and keeps its inner ring open', async () => {
  globalThis.window = {};
  const { BuildingsLayer } = await vite.ssrLoadModule('/src/render/buildings-layer.ts');
  const { Ray, Vector3 } = await import('three');
  const ll = ([x, y]) => [37 + x / 100000, 55 + y / 100000];
  const outer = [[0, 0], [20, 0], [20, 20], [0, 20]].map(ll);
  const inner = [[5, 5], [15, 5], [15, 15], [5, 15]].map(ll);
  for (const [key, kind] of [['building', 'building'], ['building:part', 'part']]) {
    const layer = new BuildingsLayer('test');
    const tags = { [key]: 'roof', 'building:levels': '2', 'roof:shape': 'flat', wall: 'no' };
    layer.setFocus([{ key: 'way/1', type: 'way', id: 1, version: 1, kind, hasParts: false,
      tags, polygons: [{ outer, inners: [inner] }] }]);
    const g = layer.groups.get('@focus');
    const item = g.items[0];
    assert.ok(Math.abs(item.box.min.z - 6) < .001);
    assert.ok(Math.abs(item.box.max.z - 6.1) < .001);
    assert.ok(item.wallVertices > 0);
    const hits = (point, z, direction) => {
      const [x, y] = g.toLocal(ll(point));
      const ray = new Ray(new Vector3(x, y, z), new Vector3(0, 0, direction));
      const vertices = [new Vector3(), new Vector3(), new Vector3()];
      for (let i = 0; i < item.positions.length; i += 9) {
        vertices.forEach((v, k) => v.fromArray(item.positions, i + 3 * k));
        if (ray.intersectTriangle(...vertices, false, new Vector3())) return true;
      }
      return false;
    };
    assert.equal(hits([10, 10], 10, -1), false);
    assert.equal(hits([10, 10], 0, 1), false);
    assert.equal(hits([2, 3], 10, -1), true);
    assert.equal(hits([2, 3], 6.05, -1), true);
    assert.deepEqual(item.feature.tags, tags);
    layer.clear();
  }
  delete globalThis.window;
});
