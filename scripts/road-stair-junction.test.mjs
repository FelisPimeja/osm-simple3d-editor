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
const fixture=JSON.parse(readFileSync(new URL('./fixtures/leeds-m621-approaches.json',import.meta.url)));
const local=([x,y])=>[(x+1.569)*111320*Math.cos(53.78*Math.PI/180),(y-53.78)*111320];
const distance=(p,a,b)=>{
 const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy)));
 return Math.hypot(p[0]-a[0]-dx*t,p[1]-a[1]-dy*t);
};
for(const width of [undefined,'4.2'])test(`way/1313113740 keeps its own stair width (width=${width??'default'})`,()=>{
 const ways=fixture.map(w=>w.id===1313113740?{...w,tags:{...w.tags,...(width?{width}:{})}}:w);
 const wi=ways.findIndex(w=>w.id===1313113740),axis=ways[wi].coords.map(local),half=Number(width??2.5)/2-.15;
 const mesh=buildRoadMesh(ways,local,[],false);let count=0,max=0;
 for(let t=0;t<mesh.solid.ways.length;t++){
  if(mesh.solid.ways[t]!==wi||!isDeckSurfaceFace(mesh.solid.colors,t))continue;
  for(let j=0;j<9;j+=3){
   const p=[mesh.solid.positions[t*9+j],mesh.solid.positions[t*9+j+1]];
   // A miter extends past a segment endpoint while keeping the same
   // perpendicular width to its supporting line.
   const d=Math.min(...axis.slice(1).map((b,i)=>{
    const a=axis[i],dx=b[0]-a[0],dy=b[1]-a[1];
    return Math.abs((p[0]-a[0])*dy-(p[1]-a[1])*dx)/Math.hypot(dx,dy);
   }));
   assert.ok(d<=half+1e-4,`stair edge ${d} m from axis, half width ${half}`);max=Math.max(max,d);count++;
  }
 }
 assert.ok(count>30);assert.ok(Math.abs(max-half)<1e-4);
});
test('stair and motorway parapets leave an open junction instead of crossing inside the road',()=>{
 const wi=fixture.findIndex(w=>w.id===1313113740),ri=fixture.findIndex(w=>w.id===146707287);
 const stair=fixture[wi].coords.map(local),road=fixture[ri].coords.map(local);
 const node=stair.at(-1),near=stair.at(-2),dx=near[0]-node[0],dy=near[1]-node[1],l=Math.hypot(dx,dy);
 const mesh=buildRoadMesh(fixture,local,[],false);let checked=0,stairEnds=[];
 for(let t=0;t<mesh.solid.ways.length;t++){
  const owner=mesh.solid.ways[t];if((owner!==wi&&owner!==ri)||!isParapetFace(mesh.solid.colors,t))continue;
  const p=Array.from(mesh.solid.positions.slice(t*9,t*9+9));
  const area=Math.abs((p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]));
  if(area<1e-7)continue; // horizontal footprint of the railing top
  const x=(p[0]+p[3]+p[6])/3,y=(p[1]+p[4]+p[7])/3;
  const along=((x-node[0])*dx+(y-node[1])*dy)/l;
  if(along<0||along>8)continue;
  const cross=Math.abs((x-node[0])*dy-(y-node[1])*dx)/l;
  const roadDistance=Math.min(...road.slice(1).map((b,i)=>distance([x,y],road[i],b)));
  assert.ok(!(cross<1&&roadDistance<3.8),`railing blocks the stair entrance at ${x}, ${y}`);
  if(owner===wi)for(let j=0;j<9;j+=3)stairEnds.push(Math.min(...road.slice(1).map((b,i)=>distance([p[j],p[j+1]],road[i],b))));
  checked++;
 }
 assert.ok(checked>2);assert.ok(stairEnds.length>0);
 assert.ok(Math.abs(Math.min(...stairEnds)-4)<.02,'stair railings end at the motorway edge');
});
