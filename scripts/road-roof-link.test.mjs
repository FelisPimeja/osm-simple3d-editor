import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,buildRoadMesh,isDeckSurfaceFace;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,isDeckSurfaceFace}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite.close();});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/miami-parking-roof-link.json',import.meta.url)));
const local=([x,y])=>[(x+80.3203)*111320*Math.cos(25.687*Math.PI/180),(y-25.687)*111320];
function profile(mesh,wi){
 const out=[];for(let i=0;i<mesh.debug.lines.length;i+=10)if(mesh.debug.lines[i+6]===wi)out.push(mesh.debug.lines[i+2],mesh.debug.lines[i+5]);
 return out;
}
for(const reverse of [false,true])test(`way/1347738895 stays on the 5 m roof plane between levelled roads (reverse=${reverse})`,()=>{
 const ways=fixture.ways.map(w=>reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse()}:w);
 const wi=ways.findIndex(w=>w.id===1347738895),mesh=buildRoadMesh(ways,local,fixture.obstacles,false,undefined,[],0,true);
 const zs=profile(mesh,wi);assert.ok(zs.length>=6);
 for(const z of zs)assert.ok(Math.abs(z-5)<1e-5,`connector sample ${z} must stay at the roof elevation`);
 let top=0;
 for(let t=0;t<mesh.solid.ways.length;t++)if(mesh.solid.ways[t]===wi){
  assert.ok(isDeckSurfaceFace(mesh.solid.colors,t),'supported link has no retaining wall through the building');
  const p=mesh.solid.positions.slice(t*9,t*9+9);
  assert.ok(Math.max(p[2],p[5],p[8])-Math.min(p[2],p[5],p[8])<1e-5);
  assert.ok(p[2]>5&&p[2]<5.04,'pavement clears the actual roof surface');top++;
 }
 assert.ok(top>0);
 assert.equal(fixture.ways[wi].tags.level,undefined,'no OSM tag is invented or mutated');
});

test('same endpoint elevations alone do not flatten an unsupported road',()=>{
 const wi=fixture.ways.findIndex(w=>w.id===1347738895);
 const mesh=buildRoadMesh(fixture.ways,local,[],false,undefined,[],0,true),zs=profile(mesh,wi);
 assert.ok(Math.max(...zs)-Math.min(...zs)>.1,'a connector without a supporting floor keeps its general road profile');
});
