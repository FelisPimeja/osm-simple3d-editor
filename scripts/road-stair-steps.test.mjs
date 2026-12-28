import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
let vite,buildRoadMesh,isDeckSurfaceFace;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,isDeckSurfaceFace}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite.close();});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/leeds-m621-approaches.json',import.meta.url)));
const local=([x,y])=>[(x+1.569)*111320*Math.cos(53.78*Math.PI/180),(y-53.78)*111320];
for(const reverse of [false,true])for(const count of [undefined,12])test(`outdoor stair treads stay horizontal across bends and landings (reverse=${reverse}, count=${count})`,()=>{
 const ways=fixture.map(w=>w.id===1313113740?{...w,
  nodes:reverse?[...w.nodes].reverse():w.nodes,coords:reverse?[...w.coords].reverse():w.coords,
  tags:{...w.tags,...(count?{step_count:String(count)}:{})}}:w);
 const wi=ways.findIndex(w=>w.id===1313113740),mesh=buildRoadMesh(ways,local,[],false);
 const levels=new Set();let risers=0,treads=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(mesh.solid.ways[t]!==wi||!isDeckSurfaceFace(mesh.solid.colors,t))continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const nx=(p[4]-p[1])*(p[8]-p[2])-(p[5]-p[2])*(p[7]-p[1]);
  const ny=(p[5]-p[2])*(p[6]-p[0])-(p[3]-p[0])*(p[8]-p[2]);
  const nz=(p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]);
  if(Math.hypot(nx,ny,nz)<1e-7)continue;
  if(nz>1e-7){
   assert.ok(Math.max(p[2],p[5],p[8])-Math.min(p[2],p[5],p[8])<1e-5,'tread must be horizontal');
   levels.add(p[2].toFixed(4));treads++;
  }else if(Math.abs(nz)<1e-7)risers++;
 }
 assert.ok(treads>20);assert.ok(risers>10);
 const zs=[...levels].map(Number).sort((a,b)=>a-b);
 assert.ok(zs[0]>0,'first tread is above the ground-level landing');
 if(count)assert.equal(zs.length,count,'one global step grid, not a new count per mesh segment');
 else for(let i=1;i<zs.length;i++)assert.ok(zs[i]-zs[i-1]>.15&&zs[i]-zs[i-1]<.19);
});

test('terrain-following outdoor stairs use opaque horizontal treads rather than a tilted surface',()=>{
 const terrain={x0:-10,y0:-10,step:10,nx:6,ny:3,h:Float32Array.from(Array.from({length:18},(_,i)=>i%6-1))};
 const mesh=buildRoadMesh([{id:1,nodes:[1,2],coords:[[0,0],[30,0]],tags:{highway:'steps'}}],p=>p,[],false,terrain);
 assert.equal(mesh.glass.positions.length,0);
 const zs=new Set();let topCount=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(!isDeckSurfaceFace(mesh.solid.colors,t))continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const nz=(p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]);
  if(nz<=1e-7)continue;
  assert.ok(Math.max(p[2],p[5],p[8])-Math.min(p[2],p[5],p[8])<1e-5);
  zs.add(p[2].toFixed(4));topCount++;
 }
 assert.ok(topCount>20);assert.ok(zs.size>=16&&zs.size<=19);
 const levels=[...zs].map(Number).sort((a,b)=>a-b);
 for(let i=1;i<levels.length;i++)assert.ok(levels[i]-levels[i-1]>.15&&levels[i]-levels[i-1]<.19);
});
