import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {MercatorCoordinate} from 'maplibre-gl';
import {createServer} from 'vite';
const savedWindow=globalThis.window;globalThis.window={};
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {createPointCloud,pickPointClouds}=await vite.ssrLoadModule('/src/render/plugin-clouds.ts');
 const {BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts');
 const {MeasureTool}=await vite.ssrLoadModule('/src/edit/measure-tool.ts');
 const {PushTool}=await vite.ssrLoadModule('/src/edit/push-tool.ts');
 const origin=[14.5,46,300],c=MercatorCoordinate.fromLngLat(origin,origin[2]),scale=c.meterInMercatorCoordinateUnits();
 const model=new THREE.Matrix4().makeTranslation(c.x,c.y,c.z).scale(new THREE.Vector3(scale,-scale,scale));
 const camera=new THREE.OrthographicCamera(-10,10,10,-10,.1,100);camera.position.set(0,0,30);camera.lookAt(0,0,0);camera.updateMatrixWorld();
 const main=camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(model.clone().invert());
 const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
 const screen=(x,y)=>[500+x*50,500-y*50];
 const create=()=>{const cloud=createPointCloud(()=>{},()=>{});cloud.setData({origin,positions:new Float32Array([0,0,2,2,0,5]),classifications:new Uint8Array([2,6])});return cloud};
 const layerFor=()=>{
  const layer=new BuildingsLayer('test',15);layer.setSketch([origin[0],origin[1]]);
  const group=[...layer.groups.values()][0];group.model.copy(model);group.elevation=origin[2];
  layer.map={getZoom:()=>19,getCanvas:()=>({clientWidth:1000,clientHeight:1000}),triggerRepaint(){}};
  layer.lastMain=main;layer.findSnap=()=>undefined;layer.contextGroups=()=>[];layer.sketchSnap=()=>undefined;
  return layer;
 };
 test('cloud snaps respect visible blocks, class filters, offsets, clipping and disposal',()=>{
  const cloud=create(),pick=point=>pickPointClouds(main,[1000,1000],point,3);
  try {
   let hit=pick(screen(0,0));assert.ok(hit?.key.startsWith('lidar/'));near(new MercatorCoordinate(hit.world.x,hit.world.y,hit.world.z).toAltitude(),302);
   cloud.setOffset([1,1,3]);assert.equal(pick(screen(0,0)),undefined);assert.ok(pick(screen(1,1)));
   cloud.setHiddenClasses([2]);assert.equal(pick(screen(1,1)),undefined);assert.ok(pick(screen(3,1)));
   cloud.setHiddenClasses([]);cloud.setOffset([0,0,0]);
   cloud.setClip({polygons:[{outer:[[14.499999,45.999999],[14.500001,45.999999],[14.500001,46.000001],[14.499999,46.000001]],inners:[]}],buffer:0});
   assert.ok(pick(screen(0,0)));assert.equal(pick(screen(2,0)),undefined);cloud.setClip(undefined);
   cloud.setVisible(false);assert.equal(pick(screen(0,0)),undefined);cloud.setVisible(true);
   cloud.setChunk('new',{origin,positions:new Float32Array([-2,0,1])});assert.ok(pick(screen(-2,0)));
   cloud.setChunkVisible('new',false);assert.equal(pick(screen(-2,0)),undefined);
   cloud.setChunkVisible('new',true);cloud.removeChunk('new');assert.equal(pick(screen(-2,0)),undefined);
   cloud.clear();assert.equal(pick(screen(0,0)),undefined);
  } finally {cloud.dispose()}
  assert.equal(pick(screen(0,0)),undefined);
 });
 test('source visibility reflects category filters, footprint clipping and block visibility',()=>{
  const cloud=create();
  try {
   assert.equal(cloud.hasVisibleData(),true);
   cloud.setHiddenClasses([2,6]);assert.equal(cloud.hasVisibleData(),false);
   cloud.setHiddenClasses([2]);assert.equal(cloud.hasVisibleData(),true);
   cloud.setVisible(false);assert.equal(cloud.hasVisibleData(),false);cloud.setVisible(true);
   cloud.clear();assert.equal(cloud.hasVisibleData(),false);
   cloud.setChunk('a',{origin,positions:new Float32Array([0,0,1])});assert.equal(cloud.hasVisibleData(),true);
   cloud.setChunkVisible('a',false);assert.equal(cloud.hasVisibleData(),false);
   cloud.setChunkVisible('a',true);cloud.setClip({polygons:[{outer:[[0,0],[.001,0],[.001,.001],[0,.001]],inners:[]}],buffer:0});
   assert.equal(cloud.hasVisibleData(),false);
  }finally{cloud.dispose()}
  assert.equal(cloud.hasVisibleData(),false);
 });
 test('shared snap type respects tiny radius, S/Alt switches, filters and focused scene elevation',()=>{
  const cloud=create(),layer=layerFor();
  try {
   let hit=layer.snapAt(screen(0,0));assert.equal(hit?.kind,'lidar');near(hit.local.z,2);near(hit.altitude,302);
   layer.lastDrawMain=new THREE.Matrix4().makeTranslation(.1,0,0).multiply(main);
   assert.equal(layer.snapAt(screen(0,0)),undefined);assert.equal(layer.snapAt(screen(1,0))?.kind,'lidar');
   layer.lastDrawMain=undefined;
   assert.equal(layer.snapAt([504,500]),undefined);
   assert.equal(layer.snapAt([502,500],undefined,1),undefined);
   assert.equal(layer.snapAt(screen(0,0),()=>false),undefined);
   assert.equal(layer.snapAt(screen(0,0),undefined,undefined,{skip:(_p,_k,kind)=>kind==='lidar'}),undefined);
   layer.snapKindsOff.add('lidar');assert.equal(layer.snapAt(screen(0,0)),undefined);layer.snapKindsOff.clear();
   layer.snapsSuspended=true;assert.equal(layer.snapAt(screen(0,0)),undefined);layer.snapsSuspended=false;
   layer.snapsEnabled=false;assert.equal(layer.snapAt(screen(0,0)),undefined);layer.snapsEnabled=true;
   layer.map.getZoom=()=>10;assert.equal(layer.snapAt(screen(0,0))?.kind,'lidar');layer.map.getZoom=()=>19;
   const frame=MercatorCoordinate.fromLngLat([origin[0],origin[1]],0);layer.mapGroupSnap=()=>undefined;
   hit=layer.mapModeSnap(screen(0,0),frame);assert.equal(hit?.kind,'lidar');near(hit.local.z,302);
  } finally {cloud.dispose()}
 });
 test('ruler measures exact LiDAR coordinates and push/pull projects the snap onto its movement axis',()=>{
  const cloud=create(),layer=layerFor(),guides=[];
  layer.setMoveGuide=guide=>guides.push(guide);layer.focusRay=()=>new THREE.Ray();
  try {
   const measure=Object.assign(Object.create(MeasureTool.prototype),{layer,state:'first',vcb:{hidden:true},onState(){}});
   measure.click(screen(0,0));measure.click(screen(2,0));
   assert.equal(measure.snap.kind,'lidar');near(guides.at(-1).from.distanceTo(guides.at(-1).to),Math.sqrt(13));
   const localRay=layer.focusRay;layer.focusRay=()=>undefined;layer.mapGroupSnap=()=>undefined;
   const frame=MercatorCoordinate.fromLngLat([origin[0],origin[1]],0);
   const onMap=Object.assign(Object.create(MeasureTool.prototype),{layer,state:'first',vcb:{hidden:true},onState(){},mapPoint:point=>{const snap=layer.mapModeSnap(point,frame);return snap&&{p:snap.local,snap}}});
   onMap.click(screen(0,0));onMap.click(screen(2,0));assert.equal(onMap.snap.kind,'lidar');near(guides.at(-1).from.distanceTo(guides.at(-1).to),Math.sqrt(13));layer.focusRay=localRay;
   let delta;
   const push=Object.assign(Object.create(PushTool.prototype),{layer,state:'push',units:'m',ownSnaps:[],target:{key:'way/1',face:'top',from:new THREE.Vector3(2,0,1)},clamp:(_t,d)=>d,preview:(_t,d)=>delta=d,guide(){},updateVcb(){}});
   push.move(screen(2,0));assert.equal(push.snap.kind,'lidar');near(delta,4);
  } finally {cloud.dispose()}
 });
} finally {await vite.close();if(savedWindow===undefined)delete globalThis.window;else globalThis.window=savedWindow}
