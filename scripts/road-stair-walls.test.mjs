import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
let vite,buildRoadMesh,finishRoadMesh,isDeckSurfaceFace,isParapetFace,RoadsLayer;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,finishRoadMesh,isDeckSurfaceFace,isParapetFace}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
 ({RoadsLayer}=await vite.ssrLoadModule('/src/render/roads-layer.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/stair-1506656156.json',import.meta.url)));
const local=([x,y])=>[(x-6.8904)*111320*Math.cos(51.1021*Math.PI/180),(y-51.1021)*111320];
for(const reverse of [false,true])test(`stair treads fit inside full-height parapet walls without exterior sawtooth edges (reverse=${reverse})`,()=>{
 const ways=fixture.map(w=>w.id===1506656156&&reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse(),tags:{...w.tags,incline:'up'}}:w);
 const wi=ways.findIndex(w=>w.id===1506656156);
 const mesh=finishRoadMesh(buildRoadMesh(ways,local,[],false,undefined,[],0,true));
 const [a,b]=ways[wi].coords.map(local),dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
 const cross=(x,y)=>Math.abs((x-a[0])*dy-(y-a[1])*dx)/length;
 const along=(x,y)=>((x-a[0])*dx+(y-a[1])*dy)/length;
 const profile=[];
 for(let i=0;i<mesh.debug.lines.length;i+=10){const p=mesh.debug.lines;if(p[i+6]===wi)profile.push([along(p[i],p[i+1]),p[i+2]],[along(p[i+3],p[i+4]),p[i+5]]);}
 const zAt=d=>{for(let i=1;i<profile.length;i++)if(profile[i][0]>=d&&profile[i][0]>profile[i-1][0]){const [x,z]=profile[i-1],[y,w]=profile[i];return z+(w-z)*(d-x)/(y-x);}return profile.at(-1)[1];};
 let outside=0,treads=0,maxWidth=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(mesh.solid.ways[t]!==wi)continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const offsets=[cross(p[0],p[1]),cross(p[3],p[4]),cross(p[6],p[7])];
  if(offsets.every(d=>Math.abs(d-1.25)<1e-4)){
   assert.ok(isParapetFace(mesh.solid.colors,t),'outside retaining wall uses the parapet material');outside++;
  }
  if(isDeckSurfaceFace(mesh.solid.colors,t)){
   assert.ok(offsets.every(d=>d<=1.1+1e-4),'steps exclude both 15 cm walls');
   maxWidth=Math.max(maxWidth,...offsets);treads++;
  }
 }
 assert.ok(outside>4);assert.ok(treads>20);assert.ok(Math.abs(maxWidth-1.1)<1e-4);
 for(let i=0;i<mesh.edges.length;i+=6){
  const p=mesh.edges.slice(i,i+6),da=along(p[0],p[1]),db=along(p[3],p[4]);
  if(Math.abs(cross(p[0],p[1])-1.25)>1e-4||Math.abs(cross(p[3],p[4])-1.25)>1e-4)continue;
  if(Math.min(da,db)<.01||Math.max(da,db)>length-.01)continue;
  if(Math.max(p[2],p[5])<1e-4||Math.abs(da-db)<1e-4)continue; // ground edge or vertical end cap
  assert.ok(p[2]>=zAt(da)+.99&&p[5]>=zAt(db)+.99,'no tread edges on the exterior wall');
 }
});

test('stair wall shadows reach the foot instead of being clipped one metre above ground',()=>{
 const mesh=buildRoadMesh(fixture,local,[],false);
 const layer=new RoadsLayer('stairs');
 layer.enabled=true;layer.ways=fixture;
 try {
  layer.buildDeckVolumes(mesh.solid);
  const cast=layer.shadowCasters().find(c=>c.lift===0);
  assert.ok(cast,'stair walls have a ground-level shadow caster');
  const p=cast.objects[0].geometry.getAttribute('position').array;
  let min=Infinity,lowFace=false;
  for(let i=0;i<p.length;i+=9){
   min=Math.min(min,p[i+2],p[i+5],p[i+8]);
   lowFace ||= Math.max(p[i+2],p[i+5],p[i+8])<=1+1e-5;
  }
  assert.ok(Math.abs(min)<1e-5);assert.ok(lowFace,'lower end faces are kept in the shadow geometry');
  const caps=layer.volumes.caps.geometry.getAttribute('position').array;
  let capMin=Infinity;for(let i=2;i<caps.length;i+=3)capMin=Math.min(capMin,caps[i]);
  assert.ok(Math.abs(capMin)<1e-5,'stencil volumes also include the wall foot');
  layer.applyFilter(()=>false);
  assert.equal(cast.objects[0].geometry.index.count,0,'hidden stairs do not leave their extra ground shadow');
  layer.applyFilter(undefined);
  assert.equal(cast.objects[0].geometry.index,null);
 } finally {layer.clearMeshes();}
 assert.equal(layer.shadowCasters().length,0,'clearing roads releases the extra caster');
});

test('ordinary ramp shadows keep their one metre ground cutoff',()=>{
 const ways=fixture.map(w=>w.tags.highway==='steps'?{...w,tags:{...w.tags,highway:'footway'}}:w);
 const mesh=buildRoadMesh(ways,local,[],false),layer=new RoadsLayer('ramps');
 layer.enabled=true;layer.ways=ways;
 try {
  layer.buildDeckVolumes(mesh.solid);
  assert.ok(!layer.shadowCasters().some(c=>c.lift===0));
  const caps=layer.volumes.caps.geometry.getAttribute('position').array;
  for(let i=2;i<caps.length;i+=3)assert.ok(caps[i]>=1-1e-5);
 } finally {layer.clearMeshes();}
});
