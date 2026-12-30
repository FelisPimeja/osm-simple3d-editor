import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {createServer} from 'vite';
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {pickCloudPoint,LIDAR_SNAP_RADIUS_PX}=await vite.ssrLoadModule('/src/render/cloud-point-pick.ts');
 const geometry=values=>new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(values,3));
 const identity=new THREE.Matrix4(),viewport=[1000,1000];
 test('LiDAR uses a three CSS pixel radius and the exact nearest source point',()=>{
  const g=geometry([0,0,0,.02,0,0]);
  assert.equal(LIDAR_SNAP_RADIUS_PX,3);
  assert.equal(pickCloudPoint(g,identity,viewport,[502,500],3).index,0);
  assert.equal(pickCloudPoint(g,identity,viewport,[504,500],3),undefined);
  assert.equal(pickCloudPoint(g,identity,viewport,[510,500],3).index,1);
  assert.equal(pickCloudPoint(g,identity,[0,1000],[500,500],3),undefined);
 });
 test('overlapping points prefer the front return; behind-camera and clipped points are excluded',()=>{
  const g=geometry([0,0,.5,0,0,-.5,0,0,2]);
  assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3).index,1);
  assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3,index=>index===0).index,0);
  assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3,()=>false),undefined);
  const camera=new THREE.PerspectiveCamera(60,1,.1,100);
  assert.equal(pickCloudPoint(geometry([0,0,1]),camera.projectionMatrix,viewport,[500,500],3),undefined);
 });
 test('changed displayed indices invalidate the tree, including an empty category filter',()=>{
  const g=geometry([0,0,0,.02,0,0]);
  assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3).index,0);
  g.setIndex([1]);assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3),undefined);
  assert.equal(pickCloudPoint(g,identity,viewport,[510,500],3).index,1);
  g.setIndex([]);assert.equal(pickCloudPoint(g,identity,viewport,[510,500],3),undefined);
  g.setIndex(null);assert.equal(pickCloudPoint(g,identity,viewport,[500,500],3).index,0);
 });
 test('spatial lookup matches brute force through pitched perspective and camera changes',()=>{
  let seed=123;const rand=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/2**32};
  const values=Array.from({length:30000},()=>rand()*20-10),g=geometry(values),attribute=g.getAttribute('position');
  for(const eye of [[0,0,30],[25,-15,15]]){
   const camera=new THREE.PerspectiveCamera(50,1,.1,100);camera.position.set(...eye);camera.lookAt(0,0,0);camera.updateMatrixWorld();
   const matrix=camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
   for(let query=0;query<12;query++){
    const cursor=[rand()*1000,rand()*1000],radius=10;let best;
    for(let i=0;i<attribute.count;i++){
     const p=new THREE.Vector4(attribute.getX(i),attribute.getY(i),attribute.getZ(i),1).applyMatrix4(matrix);
     if(p.w<=0||Math.abs(p.z)>p.w||Math.abs(p.x)>p.w||Math.abs(p.y)>p.w)continue;
     const distance=Math.hypot((p.x/p.w+1)*500-cursor[0],(1-p.y/p.w)*500-cursor[1]),depth=p.z/p.w;
     if(distance<=radius&&(!best||distance<best.distance-1e-6||Math.abs(distance-best.distance)<=1e-6&&depth<best.depth))best={index:i,distance,depth};
    }
    assert.equal(pickCloudPoint(g,matrix,viewport,cursor,radius)?.index,best?.index);
   }
  }
 });
 test('repeated queries prune a million-point cloud instead of scanning it again',()=>{
  const values=new Float32Array(3_000_000);
  for(let i=0;i<1_000_000;i++){values[3*i]=(i%100-50)/50;values[3*i+1]=(Math.floor(i/100)%100-50)/50;values[3*i+2]=(Math.floor(i/10000)-50)/50}
  const g=geometry(values),attribute=g.getAttribute('position');
  pickCloudPoint(g,identity,viewport,[500,500],3);
  let reads=0;const getX=attribute.getX.bind(attribute);attribute.getX=i=>{reads++;return getX(i)};
  assert.ok(pickCloudPoint(g,identity,viewport,[500,500],3));
  assert.ok(reads<20_000,`visited ${reads} of 1,000,000 points`);
 });

} finally {await vite.close()}
