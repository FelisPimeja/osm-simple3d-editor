import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import * as THREE from 'three';
import {createServer} from 'vite';
let vite,BuildingsLayer,ground;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
 ({ground}=await vite.ssrLoadModule('/src/render/ground.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});

// A road raised by 8 cm occludes the very foot of a facade. Both surfaces
// project to the same pixels beside a ground-level entrance.
const facade=new THREE.Mesh(new THREE.PlaneGeometry(20,10).rotateX(Math.PI/2).translate(0,0,5),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
const road=new THREE.Mesh(new THREE.PlaneGeometry(20,20).translate(0,-10,.08),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
const eye=new THREE.Vector3(0,-12,8);
function fragments(x,y,z){
 const ray=new THREE.Raycaster(eye,new THREE.Vector3(x,y,z).sub(eye).normalize());
 return {wall:ray.intersectObject(facade)[0],road:ray.intersectObject(road)[0]};
}
function maskPass(layer){
 let material;
 layer.renderer={render(scene){
  assert.equal(scene.children.length,1);
  assert.equal(scene.children[0].geometry,facade.geometry);
  material=scene.children[0].material;
 }};
 layer.drawShadeMask(facade.geometry);
 assert.equal(layer.shadeScene.children.length,0);
 return material;
}

test('raised pavement in front of a facade remains eligible for ground shadows on both sides of an entrance',()=>{
 const layer=new BuildingsLayer('test'),was=ground.on;
 try {
  ground.on=false;layer.opacity=1;
  const material=maskPass(layer);
  assert.equal(material.depthWrite,false,'the mask preserves the visible scene depth');
  for(const x of [-2,2]){
   const f=fragments(x,-.08,.08);
   assert.ok(f.wall&&f.road&&f.wall.distance>f.road.distance,'the road covers the projected wall foot');
   const masksRoad=!material.depthTest||f.wall.distance<=f.road.distance;
   assert.equal(masksRoad,false,'a hidden facade fragment must not cut a bright strip out of the road shadow');
  }
  const f=fragments(2,0,.3);
  assert.ok(f.wall&&!f.road,'the higher facade pixel is visible above the road');
  assert.ok(!material.depthTest||f.wall.distance<=(f.road?.distance??Infinity),'visible facade remains protected from the biased ground shadow');
 } finally {ground.on=was;}
});

test('terrain and translucent buildings retain the full silhouette mask',()=>{
 const layer=new BuildingsLayer('test'),was=ground.on;
 try {
  for(const [terrain,opacity] of [[true,1],[false,.5]]){
   ground.on=terrain;layer.opacity=opacity;
   assert.equal(maskPass(layer).depthTest,false);
  }
 } finally {ground.on=was;}
});

test('switching back from terrain restores depth-aware facade masking',()=>{
 const layer=new BuildingsLayer('test'),was=ground.on;
 try {
  ground.on=true;layer.opacity=1;assert.equal(maskPass(layer).depthTest,false);
  ground.on=false;assert.equal(maskPass(layer).depthTest,true);
 } finally {ground.on=was;}
});
