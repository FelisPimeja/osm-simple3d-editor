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
// OSM road network around the M621 / Elland Road crossing. Keep the lower roads:
// they determine the bridge height and the profiles on its approaches.
const fixture=JSON.parse(readFileSync(new URL('./fixtures/leeds-m621-approaches.json',import.meta.url)));
const local=([x,y])=>[(x+1.569)*111320*Math.cos(53.78*Math.PI/180),(y-53.78)*111320];
const segments=ids=>fixture.filter(w=>ids.includes(w.id)).flatMap(w=>w.coords.slice(1).map((b,i)=>({a:local(w.coords[i]),b:local(b),id:w.id})));
const forward=segments([146708177,146707285,146707287]);
const opposite=segments([146708169,146708175,146708166]);
function contains(p,x,y){
 const cross=[0,3,6].map((i,j)=>{const k=((j+1)%3)*3;return (p[k]-p[i])*(y-p[i+1])-(p[k+1]-p[i+1])*(x-p[i]);});
 return cross.every(v=>v>=-1e-5)||cross.every(v=>v<=1e-5);
}
for(const reverse of [false,true])test(`M621 median stays covered across bridge and approach way boundaries (reverse=${reverse})`,()=>{
 const ways=fixture.map(w=>({...w,nodes:reverse?[...w.nodes].reverse():w.nodes,coords:reverse?[...w.coords].reverse():w.coords}));
 const mesh=buildRoadMesh(ways,local,[],false),triangles=[];
 for(let t=0;t<mesh.solid.ways.length;t++)if(isDeckSurfaceFace(mesh.solid.colors,t)){
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  // Projected vertical or degenerate triangles must not mask a hole in the pavement.
  if(Math.abs((p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]))>1e-7)triangles.push(p);
 }
 let samples=0;const coveredWays=new Set();
 for(const a of forward){
  const length=Math.hypot(a.b[0]-a.a[0],a.b[1]-a.a[1]);
  for(let d=0;d<=length;d+=1){
   const p=a.a.map((v,i)=>v+(a.b[i]-v)*d/length);let best;
   for(const b of opposite){
    const dx=b.b[0]-b.a[0],dy=b.b[1]-b.a[1];
    const t=Math.max(0,Math.min(1,((p[0]-b.a[0])*dx+(p[1]-b.a[1])*dy)/(dx*dx+dy*dy)));
    const q=[b.a[0]+dx*t,b.a[1]+dy*t],distance=Math.hypot(p[0]-q[0],p[1]-q[1]);
    if(!best||distance<best.distance)best={q,distance,id:b.id};
   }
   const x=(p[0]+best.q[0])/2,y=(p[1]+best.q[1])/2;
   // Elevated shared stretch; farther west the road returns to the basemap.
   if(x< -140||x>80)continue;
   for(const offset of [-.1,0,.1])assert.ok(triangles.some(t=>contains(t,x,y+offset)),
    `median hole at ${x.toFixed(2)}, ${y.toFixed(2)} between ${a.id} and ${best.id}`);
   coveredWays.add(a.id);coveredWays.add(best.id);samples++;
  }
 }
 assert.equal(coveredWays.size,6);assert.ok(samples>200);
});
