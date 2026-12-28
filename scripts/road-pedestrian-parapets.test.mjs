import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,buildRoadMesh,isDeckSurfaceFace,isParapetFace;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,isDeckSurfaceFace,isParapetFace}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite.close();});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/pedestrian-ramp-junction.json',import.meta.url)));
const local=([x,y])=>[(x-9.7298853)*111320*Math.cos(49.1120326*Math.PI/180),(y-49.1120326)*111320];
function topFaces(mesh,kind){
 const result=[];
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(!kind(mesh.solid.colors,t))continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const area=(p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]);
  if(Math.abs(area)<1e-7)continue;
  result.push({wi:mesh.solid.ways[t],p,x:(p[0]+p[3]+p[6])/3,y:(p[1]+p[4]+p[7])/3,z:(p[2]+p[5]+p[8])/3});
 }
 return result;
}
function heightIn(p,x,y){
 const dx=x-p[0],dy=y-p[1],ax=p[3]-p[0],ay=p[4]-p[1],bx=p[6]-p[0],by=p[7]-p[1],d=ax*by-ay*bx;
 const u=(dx*by-dy*bx)/d,v=(ax*dy-ay*dx)/d;
 if(u<1e-4||v<1e-4||u+v>1-1e-4)return undefined;
 return p[2]+u*(p[5]-p[2])+v*(p[8]-p[2]);
}
function checkOpen(mesh,owners,node,radius){
 const decks=topFaces(mesh,isDeckSurfaceFace).filter(t=>owners.includes(t.wi));
 const rails=topFaces(mesh,isParapetFace).filter(t=>owners.includes(t.wi));
 let checked=0;
 // A long thin rail triangle can cross the entire junction while its
 // centroid lies outside the opening. Sample its full footprint.
 for(const r of rails)for(let a=1;a<20;a++)for(let b=1;a+b<20;b++){
  const u=a/20,v=b/20,p=r.p;
  const x=p[0]+u*(p[3]-p[0])+v*(p[6]-p[0]);
  const y=p[1]+u*(p[4]-p[1])+v*(p[7]-p[1]);
  const rz=p[2]+u*(p[5]-p[2])+v*(p[8]-p[2]);
  if(Math.hypot(x-node[0],y-node[1])>=radius)continue;
  checked++;
  for(const d of decks){
   if(r.wi===d.wi)continue;
   const z=heightIn(d.p,x,y);
   assert.ok(z===undefined||Math.abs(rz-1-z)>.14,`railing of ${r.wi} blocks ${d.wi} at ${x}, ${y}`);
  }
 }
 assert.ok(checked>40,'exterior railings remain near the junction');
}
for(const reverse of [false,true])test(`Pfarrer-Weißer-Weg ramp junction opens both paths (reverse=${reverse})`,()=>{
 const ways=fixture.map(w=>reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse()}:w);
 const a=ways.findIndex(w=>w.id===137331462),b=ways.findIndex(w=>w.id===150928630);
 const node=local(ways[a].coords[ways[a].nodes.indexOf(1506499303)]);
 const mesh=buildRoadMesh(ways,local,[],false,undefined,[],0,true);
 assert.ok(Array.from(mesh.debug.lines).some((z,i)=>i%10===2&&z>4),'fixture reproduces elevated ramps');
 checkOpen(mesh,[a,b],node,8);
});
for(const bridge of [false,true])for(const reverse of [false,true])test(`pedestrian T junction, bridge=${bridge}, reverse=${reverse}`,()=>{
 const tags={highway:'footway',width:'3'};
 const ways=[{id:1,nodes:[1,2,3],coords:[[-20,0],[0,0],[20,0]],tags:{...tags,...(bridge?{bridge:'yes',layer:'1',level:'1'}:{})}},
  {id:2,nodes:[4,2],coords:[[0,-20],[0,0]],tags},
  ...[[1,[-20,0],[-40,0]],[3,[20,0],[40,0]],[4,[0,-20],[0,-40]]].map(([n,a,b])=>({id:10+n,nodes:[n,n+10],coords:[a,b],tags:{...tags,bridge:'yes',layer:'1',level:'1'}}))].map(w=>reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse()}:w);
 checkOpen(buildRoadMesh(ways,p=>p),[0,1],[0,0],8);
});
for(const angle of [0,45,90])for(const reverse of [false,true])test(`bridge/ramp railing closes a ${angle} degree bend (reverse=${reverse})`,()=>{
 const rad=angle*Math.PI/180,tags={highway:'footway',width:'3'};
 const ways=[{id:1,nodes:[1,2],coords:[[-12,0],[0,0]],tags:{...tags,bridge:'yes',layer:'1',level:'1'}},
  {id:2,nodes:[2,3],coords:[[0,0],[12*Math.cos(rad),12*Math.sin(rad)]],tags},
  {id:3,nodes:[3,4],coords:[[12*Math.cos(rad),12*Math.sin(rad)],[24*Math.cos(rad),24*Math.sin(rad)]],tags:{...tags,bridge:'yes',layer:'1',level:'1'}}]
  .map(w=>reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse()}:w);
 const mesh=buildRoadMesh(ways,p=>p);
 const tops=topFaces(mesh,isParapetFace);
 const corners=wi=>tops.filter(t=>t.wi===wi).flatMap(t=>[0,3,6].map(i=>t.p.slice(i,i+3))).filter(p=>Math.hypot(p[0],p[1])<3);
 const a=corners(0),b=corners(1);
 assert.ok(a.length&&b.length);
 for(const p of a)assert.ok(b.some(q=>Math.hypot(...p.map((x,i)=>x-q[i]))<1e-4),'both faces of each railing share the bridge/ramp corner');
});
test('unconnected pedestrian bridge crossings retain their railings',()=>{
 const tags={highway:'footway',bridge:'yes',width:'3'};
 const ways=[{id:1,nodes:[1,2],coords:[[-12,0],[12,0]],tags:{...tags,layer:'1',level:'1'}},
  {id:2,nodes:[3,4],coords:[[0,-12],[0,12]],tags:{...tags,layer:'2',level:'2'}}];
 const mesh=buildRoadMesh(ways,p=>p);
 for(const wi of [0,1]){
  const rails=topFaces(mesh,isParapetFace).filter(t=>t.wi===wi);
  assert.ok(rails.length>4);
  for(const sign of [-1,1])assert.ok(rails.some(t=>{const along=[0,3,6].map(i=>t.p[i+(wi===0?0:1)]);return Math.min(...along)<=0&&Math.max(...along)>=0&&[0,3,6].every(i=>sign*t.p[i+(wi===0?1:0)]>1.3);}), 'rail continues through the crossing');
 }
});
