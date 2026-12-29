import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { MercatorCoordinate } from 'maplibre-gl';
const vite = await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {cloudClipIndex} = await vite.ssrLoadModule('/src/render/cloud-clip.ts');
 const origin=[14.5,46,300], c=MercatorCoordinate.fromLngLat(origin), s=c.meterInMercatorCoordinateUnits();
 const ll=([x,y])=>{const p=new MercatorCoordinate(c.x+x*s,c.y-y*s).toLngLat();return [p.lng,p.lat];};
 const ring=ps=>ps.map(ll), rect=(a,b,c,d)=>ring([[a,b],[c,b],[c,d],[a,d]]);
 const points=ps=>new Float32Array(ps.flatMap(([x,y,z=0])=>[x,y,z]));
 test('metre buffer preserves footprint and points near edges, with rounded corners',()=>{
  const clip={polygons:[{outer:rect(0,0,10,10),inners:[]}],buffer:2};
  const p=points([[5,5],[11.9,5],[12.1,5],[11,11],[11.8,11.8],[-1,0],[5,5,1000]]);
  assert.deepEqual([...cloudClipIndex(p,origin,[0,0,0],clip)],[0,1,3,5,6]);
 });
 test('concave footprint and courtyard are respected; hole edges also get buffered',()=>{
  const clip={polygons:[{outer:ring([[0,0],[20,0],[20,20],[10,20],[10,10],[0,10]]),inners:[rect(12,2,18,8)]}],buffer:2};
  const p=points([[4,4],[4,16],[15,5],[12.5,5],[9,16],[10,21.5]]);
  assert.deepEqual([...cloudClipIndex(p,origin,[0,0,0],clip)],[0,3,4,5]);
 });
 test('polygon union, translated point blocks and XY offsets use displayed coordinates',()=>{
  const clip={polygons:[{outer:rect(0,0,10,10),inners:[]},{outer:rect(30,0,40,10),inners:[]}],buffer:2};
  const p=points([[5,5],[35,5],[20,5]]);
  assert.deepEqual([...cloudClipIndex(p,origin,[0,0,999],clip)],[0,1]);
  assert.deepEqual([...cloudClipIndex(p,origin,[15,0,0],clip)],[2]);
  const shifted=ll([100,0]);
  assert.deepEqual([...cloudClipIndex(points([[-95,5],[-65,5]]),[...shifted,300],[0,0,0],clip)],[0,1]);
 });
} finally { await vite.close(); }
