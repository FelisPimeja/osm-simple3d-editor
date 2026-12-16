import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,exposedParapet,buildRoadMesh;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({exposedParapet}=await vite.ssrLoadModule('/src/render/bridge-parapets.ts'));({buildRoadMesh}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));});
after(async()=>{await vite?.close();});
const cover=(z=3)=>({ring:[[-2,-2],[2,-2],[2,2],[-2,2]],heightAt:()=>z});
test('cuts only the crossing width out of a parapet',()=>{
 const parts=exposedParapet([-10,1,3],[10,1,3],[cover()]);
 assert.equal(parts.length,2);assert.ok(Math.abs(parts[0][1][0]+2)<.001);assert.ok(Math.abs(parts[1][0][0]-2)<.001);
});
test('grade-separated crossing and coincident exterior boundary retain parapets',()=>{
 assert.equal(exposedParapet([-10,1,3],[10,1,3],[cover(6)])[0][1][0],10);
 assert.equal(exposedParapet([-10,2,3],[10,2,3],[cover()])[0][1][0],10);
});
test('cross intersection retains outer parapets but opens all four approaches',()=>{
 const a={id:1,nodes:[1,5,2],coords:[[-10,0],[0,0],[10,0]],tags:{highway:'footway',bridge:'yes',layer:'1',level:'1',width:'4'}};
 const b={id:2,nodes:[3,5,4],coords:[[0,-10],[0,0],[0,10]],tags:{...a.tags}};
 const mesh=buildRoadMesh([a,b],p=>p,[],false);
 let outer=0;
 for(let t=0;t<mesh.solid.positions.length;t+=9){
  const p=Array.from(mesh.solid.positions.slice(t,t+9));
  if(Math.max(p[2],p[5],p[8])<3.99)continue;
  const x=(p[0]+p[3]+p[6])/3,y=(p[1]+p[4]+p[7])/3;
  assert.ok(!(Math.abs(x)<1.99&&Math.abs(y)<2.01)&&!(Math.abs(y)<1.99&&Math.abs(x)<2.01),`internal parapet ${x}, ${y}`);
  outer++;
 }
 assert.ok(outer>0);
});
