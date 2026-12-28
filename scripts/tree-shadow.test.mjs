import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
import * as THREE from 'three';
import clipping from 'polygon-clipping';
let vite,TreeGroup,SUN;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({TreeGroup}=await vite.ssrLoadModule('/src/render/trees.ts'));
 ({SUN}=await vite.ssrLoadModule('/src/render/ground-shade.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});
const area=polys=>polys.reduce((sum,p)=>sum+p.reduce((s,r,i)=>s+(i?-1:1)*Math.abs(r.reduce((a,v,j)=>{const n=r[(j+1)%r.length];return a+v[0]*n[1]-n[0]*v[1];},0))/2,0),0);
for(const seed of [0,.17,.5,.81])test(`conifer sun-facing triangles cover the full shadow without overlapping gradients (rotation=${seed})`,()=>{
 const group=new TreeGroup([0,0,.001,.001],new Float64Array([.5,.5,12,5,.3,seed,1,0,0]),'test');
 group.shown=true;
 const casters=group.shadowCasters(),cone=casters.find(c=>c.sunFacingOnly);
 assert.ok(cone);
 assert.ok(casters.filter(c=>c!==cone).every(c=>!c.sunFacingOnly));
 const mesh=cone.objects[0],pos=mesh.geometry.attributes.position,norm=mesh.geometry.attributes.normal;
 const matrix=new THREE.Matrix4();mesh.getMatrixAt(0,matrix);
 const nm=new THREE.Matrix3().getNormalMatrix(matrix);
 const all=[],front=[];
 for(let i=0;i<pos.count;i+=3){
  const ring=[];
  for(let j=0;j<3;j++){
   const v=new THREE.Vector3().fromBufferAttribute(pos,i+j).applyMatrix4(matrix);
   ring.push([v.x-SUN.x/SUN.z*v.z,v.y-SUN.y/SUN.z*v.z]);
  }
  ring.push(ring[0]);
  const tri=[[ring]];
  if(area(tri)<1e-8)continue;
  all.push(tri);
  const n=new THREE.Vector3().fromBufferAttribute(norm,i).applyMatrix3(nm);
  if(n.dot(SUN)>0)front.push(tri);
 }
 assert.ok(front.length>0&&front.length<all.length);
 const full=area(clipping.union(...all)),selected=area(clipping.union(...front));
 assert.ok(Math.abs(full-selected)<1e-5,`silhouette area: ${full} vs ${selected}`);
 assert.ok(Math.abs(front.reduce((s,p)=>s+area(p),0)-selected)<1e-5,'retained faces must not overlap');
});
