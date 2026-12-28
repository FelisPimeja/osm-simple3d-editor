import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
let vite,BarriersLayer,parseBarriers;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({BarriersLayer}=await vite.ssrLoadModule('/src/render/barriers-layer.ts'));
 ({parseBarriers}=await vite.ssrLoadModule('/src/osm/barriers.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});
const elements=JSON.parse(readFileSync(new URL('./fixtures/wall-1596757438.json',import.meta.url)));
test('way/1596757438 masks ground shadows with its actual opaque wall silhouette',()=>{
 const layer=new BarriersLayer();layer.setBarriers(parseBarriers(elements));
 const masks=layer.shadeOccluders();
 assert.equal(masks.length,1);assert.equal(masks[0].silhouette,true);
 assert.equal(masks[0].model,layer.shadowCasters().model);
 assert.ok(masks[0].meshes.length>0);
 for(const mesh of masks[0].meshes){
  assert.ok(layer.shadowCasters().objects.includes(mesh),'mask follows the rendered geometry');
  assert.equal(mesh.material.transparent,false);
  const pos=mesh.geometry.attributes.position;
  const z=Array.from({length:pos.count},(_,i)=>pos.getZ(i));
  assert.equal(Math.min(...z),0,'mask reaches the wall base');
  assert.ok(Math.max(...z)>1);
 }
 layer.select([1596757438]);
 assert.equal(layer.shadeOccluders()[0].meshes[0],masks[0].meshes[0]);
 layer.clear();assert.deepEqual(layer.shadeOccluders(),[]);
});
test('transparent fences do not block ground shadows behind them',()=>{
 const layer=new BarriersLayer();
 const wall=parseBarriers(elements)[0];
 layer.setBarriers([{...wall,tags:{barrier:'fence',fence_type:'chain_link'}}]);
 assert.ok(layer.shadowCasters().objects.length>0);
 assert.deepEqual(layer.shadeOccluders(),[]);
});
test('hidden and disabled barriers leave no shadow mask',()=>{
 const layer=new BarriersLayer();layer.setBarriers(parseBarriers(elements));
 layer.hidden=()=>true;assert.deepEqual(layer.shadeOccluders(),[]);
 layer.hidden=()=>false;assert.ok(layer.shadeOccluders().length);
 layer.setEnabled(false);assert.deepEqual(layer.shadeOccluders(),[]);
});
