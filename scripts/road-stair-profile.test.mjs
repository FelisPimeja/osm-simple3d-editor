import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
let vite,buildRoadMesh,isDeckSurfaceFace,isParapetFace;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({buildRoadMesh,isDeckSurfaceFace,isParapetFace}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite.close();});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/stair-1506656156.json',import.meta.url)));
const local=([x,y])=>[(x-6.8904)*111320*Math.cos(51.1021*Math.PI/180),(y-51.1021)*111320];
for(const reverse of [false,true])for(const bridgeLevel of [undefined,'2.4'])for(const onTerrain of [false,true])test(`way/1506656156 has horizontal end landings and one constant flight grade (reverse=${reverse}, bridgeLevel=${bridgeLevel}, terrain=${onTerrain})`,()=>{
 const ways=fixture.map(w=>w.id===1506656156&&reverse?{...w,nodes:[...w.nodes].reverse(),coords:[...w.coords].reverse(),tags:{...w.tags,incline:'up'}}:{...w,tags:{...w.tags}});
 if(bridgeLevel)for(const w of ways)if(w.tags.bridge==='yes')w.tags={...w.tags,level:bridgeLevel};
 const wi=ways.findIndex(w=>w.id===1506656156);
 const terrain=onTerrain?{x0:-100,y0:-100,step:10,nx:21,ny:21,
  h:Float32Array.from(Array.from({length:441},(_,i)=>.08*(-100+(i%21)*10)))}:undefined;
 const mesh=buildRoadMesh(ways,local,[],false,terrain,[],0,true);
 const lines=mesh.debug.lines;
 const segments=[];
 for(let i=0;i<lines.length;i+=10)if(lines[i+6]===wi){
  const length=Math.hypot(lines[i+3]-lines[i],lines[i+4]-lines[i+1]);
  segments.push({length,grade:(lines[i+5]-lines[i+2])/length});
 }
 assert.ok(segments.length>=4);
 assert.ok(Math.abs(segments[0].grade)<1e-6,'bottom/start landing is horizontal');
 assert.ok(Math.abs(segments.at(-1).grade)<1e-6,'top/end landing is horizontal');
 if(!bridgeLevel&&!onTerrain){assert.ok(Math.abs(segments[0].length-2)<1e-4);assert.ok(Math.abs(segments.at(-1).length-2)<1e-4);}
 // Verify rendered deck triangles as well as the centreline profile.
 const axis=ways[wi].coords.map(local),a=axis[0],b=axis.at(-1);
 const total=Math.hypot(b[0]-a[0],b[1]-a[1]);
 const endZ=[];
 for(let i=0;i<lines.length;i+=10)if(lines[i+6]===wi)endZ.push(lines[i+2],lines[i+5]);
 const z0=endZ[0],z1=endZ.at(-1),lo=Math.min(z0,z1),hi=Math.max(z0,z1);
 let landingTriangles=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(mesh.solid.ways[t]!==wi||!isDeckSurfaceFace(mesh.solid.colors,t))continue;
  const p=mesh.solid.positions.slice(t*9,t*9+9);
  const nz=(p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]);
  if(nz<=1e-7)continue;
  for(let j=0;j<9;j+=3){
   const d=((p[j]-a[0])*(b[0]-a[0])+(p[j+1]-a[1])*(b[1]-a[1]))/total;
   if(d<segments[0].length-1e-4)assert.ok(Math.abs(p[j+2]-z0)<1e-5,'rendered start landing is horizontal');
   if(d>total-segments.at(-1).length+1e-4)assert.ok(Math.abs(p[j+2]-z1)<1e-5,'rendered end landing is horizontal');
   assert.ok(p[j+2]>=lo-1e-5&&p[j+2]<=hi+1e-5);
  }
  if([p[2],p[5],p[8]].every(z=>Math.abs(z-hi)<1e-5))landingTriangles++;
 }
 assert.ok(landingTriangles>=2,'upper landing exists in the visible mesh');
 if(!onTerrain){
  let railingBottom=Infinity;
  for(let t=0;t<mesh.solid.ways.length;t++){
   if(mesh.solid.ways[t]!==wi||!isParapetFace(mesh.solid.colors,t))continue;
   for(let j=2;j<9;j+=3)railingBottom=Math.min(railingBottom,mesh.solid.positions[t*9+j]);
  }
  assert.ok(Math.abs(railingBottom-lo)<1e-5,'stair railings reach the lower landing without the ramp height cutoff');
 }
 const flight=segments.slice(1,-1);
 assert.ok(Math.abs(flight[0].grade)>.1,'fixture contains a raised stair flight');
 for(const segment of flight)assert.ok(Math.abs(segment.grade-flight[0].grade)<1e-5,'flight keeps the same grade');
});
