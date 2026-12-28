import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
let vite,buildRoadMesh,isDeckSurfaceFace,roadWidth;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,isDeckSurfaceFace,roadWidth}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite.close();});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/leeds-m621-forks.json',import.meta.url)));
const local=([x,y])=>[(x+1.572656)*111320*Math.cos(53.779576*Math.PI/180),(y-53.779576)*111320];
const distance=(p,a,b)=>{
 const dx=b[0]-a[0],dy=b[1]-a[1];
 const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy)));
 return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
};
for(const reverse of [false,true])test(`M621 raised fork decks stay near their own axes (reverse=${reverse})`,()=>{
 const ways=fixture.map(w=>({...w,nodes:reverse?[...w.nodes].reverse():w.nodes,coords:reverse?[...w.coords].reverse():w.coords}));
 const mesh=buildRoadMesh(ways,local,[],true);
 let checked=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  const w=ways[mesh.solid.ways[t]];
  if(!w?.tags.bridge||!isDeckSurfaceFace(mesh.solid.colors,t))continue;
  // Merged junction fills include the adjacent branch: allow one full motorway width,
  // but no long miter spikes beyond that envelope.
  const axis=w.coords.map(local),limit=Math.max(...ways.map(w=>roadWidth(w.tags)));
  for(let j=0;j<9;j+=3){
   const i=t*9+j,p=[mesh.solid.positions[i],mesh.solid.positions[i+1]];
   const d=Math.min(...axis.slice(1).map((b,k)=>distance(p,axis[k],b)));
   assert.ok(d<=limit,`${w.id}: deck vertex ${d.toFixed(2)} m from axis, limit ${limit}`);
   checked++;
  }
 }
 assert.ok(checked>20);
});

for(const reverse of [false,true])test(`M621 opposing decks have no transverse slab walls inside way/146708172 (reverse=${reverse})`,()=>{
 const ways=fixture.map(w=>({...w,nodes:reverse?[...w.nodes].reverse():w.nodes,coords:reverse?[...w.coords].reverse():w.coords}));
 const mesh=buildRoadMesh(ways,local,[],true);
 const wi=ways.findIndex(w=>w.id===146708172),[a,b]=ways[wi].coords.map(local);
 const dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy);
 let checked=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(mesh.solid.ways[t]!==wi)continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const along=(((p[0]+p[3]+p[6])/3-a[0])*dx+((p[1]+p[4]+p[7])/3-a[1])*dy)/l;
  if(along<5||along>l-5)continue;
  const u=[p[3]-p[0],p[4]-p[1],p[5]-p[2]],v=[p[6]-p[0],p[7]-p[1],p[8]-p[2]];
  const n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],nl=Math.hypot(...n);
  if(nl<1e-8)continue;
  const transverse=Math.abs((n[0]*dx+n[1]*dy)/l/nl)>.95;
  const tall=Math.max(p[2],p[5],p[8])-Math.min(p[2],p[5],p[8])>.7;
  assert.ok(!(transverse&&tall),`internal wall across deck at ${along.toFixed(2)} m`);
  checked++;
 }
 assert.ok(checked>20);
});
