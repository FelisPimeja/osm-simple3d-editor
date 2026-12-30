import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {createServer} from 'vite';
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {createPointCloud}=await vite.ssrLoadModule('/src/render/plugin-clouds.ts');
 const {checkedAppearance,cloudHeightRange,VIRIDIS}=await vite.ssrLoadModule('/src/render/cloud-appearance.ts');
 test('height range is shared across visible blocks, includes source Z and offsets, and excludes filtered geometry',()=>{
  const cloud=createPointCloud(()=>{},()=>{});
  try {
   assert.equal(cloud.getHeightRange(),undefined);
   cloud.setChunk('a',{origin:[0,0,100],positions:new Float32Array([0,0,0,1,1,10]),classifications:new Uint8Array([2,6])});
   cloud.setChunk('b',{origin:[0,0,200],positions:new Float32Array([0,0,0,1,1,20]),classifications:new Uint8Array([2,6])});
   assert.deepEqual(cloud.getHeightRange(),[100,220]);
   cloud.setOffset([0,0,5]);assert.deepEqual(cloud.getHeightRange(),[105,225]);
   cloud.setChunkVisible('b',false);assert.deepEqual(cloud.getHeightRange(),[105,115]);
   cloud.setHiddenClasses([2]);assert.deepEqual(cloud.getHeightRange(),[114.5,115.5]);
   cloud.setAppearance({colorMode:'height',heightRange:[0,30],edl:true});
   cloud.setChunk('c',{origin:[0,0,1000],positions:new Float32Array([0,0,20])});assert.deepEqual(cloud.getHeightRange(),[0,30]);
   cloud.setAppearance({colorMode:'classification',edl:false});assert.ok(cloud.getHeightRange()[1]>1000);
   cloud.clear();assert.equal(cloud.getHeightRange(),undefined);
  }finally{cloud.dispose()}
 });
 test('appearance and automatic ranges are independent between layer owners',()=>{
  const a=createPointCloud(()=>{},()=>{}),b=createPointCloud(()=>{},()=>{});
  try{
   a.setData({origin:[0,0,0],positions:new Float32Array([0,0,0,0,0,10])});
   b.setData({origin:[0,0,100],positions:new Float32Array([0,0,0,0,0,20])});
   a.setAppearance({colorMode:'height',heightRange:[-5,15],edl:true});
   assert.deepEqual(a.getHeightRange(),[-5,15]);assert.deepEqual(b.getHeightRange(),[100,120]);
   b.setOffset([0,0,50]);assert.deepEqual(a.getHeightRange(),[-5,15]);assert.deepEqual(b.getHeightRange(),[150,170]);
   assert.throws(()=>a.setAppearance({colorMode:'height',heightRange:[2,1]}));assert.deepEqual(a.getHeightRange(),[-5,15]);
  }finally{a.dispose();b.dispose()}
 });
 test('automatic range resists isolated extreme returns and validates finite, increasing fixed limits',()=>{
  const geometry=new THREE.BufferGeometry(),positions=new Float32Array(3000);
  for(let i=0;i<1000;i++)positions[3*i+2]=i===0?-1e6:i===999?1e6:i/100;
  geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
  const range=cloudHeightRange([{geometry,originZ:0,offsetZ:0}]);assert.ok(range[0]>0&&range[1]<10);
  for(const heightRange of [[1,1],[2,1],[NaN,10],[0,Infinity]])assert.throws(()=>checkedAppearance({colorMode:'height',heightRange}));
  assert.throws(()=>checkedAppearance({colorMode:'rgb'}));assert.throws(()=>checkedAppearance({colorMode:'height',edl:'yes'}));
  const source={colorMode:'height',heightRange:[-5,20],edl:true},copy=checkedAppearance(source);source.heightRange[0]=10;assert.deepEqual(copy.heightRange,[-5,20]);
  assert.deepEqual(VIRIDIS[0],[68,1,84]);assert.deepEqual(VIRIDIS.at(-1),[253,231,37]);
 });
}finally{await vite.close()}
