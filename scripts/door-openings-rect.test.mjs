import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let cutDoorOpenings,trimCoplanarWalls,vite;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({cutDoorOpenings}=await vite.ssrLoadModule('/src/render/door-openings.ts'));({trimCoplanarWalls}=await vite.ssrLoadModule('/src/render/shell-trim.ts'));});
after(async()=>await vite.close());

// Площадь и нормаль (сумма векторных площадей) треугольников
function stats(p){let area=0;const n=[0,0,0];for(let i=0;i+8<p.length;i+=9){const u=[p[i+3]-p[i],p[i+4]-p[i+1],p[i+5]-p[i+2]],v=[p[i+6]-p[i],p[i+7]-p[i+1],p[i+8]-p[i+2]];const c=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];area+=Math.hypot(...c)/2;for(let k=0;k<3;k++)n[k]+=c[k]/2;}return{area,n};}
// Стена: две плоскости (вдоль x и наклонная), разбитые на треугольники так, что проём задевает диагональ
const wall=new Float32Array([
 0,0,0, 10,0,0, 10,0,6,  0,0,0, 10,0,6, 0,0,6,
 10,0,0, 14,3,0, 14,3,6, 10,0,0, 14,3,6, 10,0,6,
 0,0,0, 4,0,0, 2,5,3, // наклонная грань (не стена) — без изменений
]);
// Старый путь — те же прямоугольники через trimCoplanarWalls
function legacy(pos,doors,width,height){
 const holes=[];
 for(let i=0;i+8<pos.length;i+=9){
  const a=[pos[i],pos[i+1],pos[i+2]],b=[pos[i+3],pos[i+4],pos[i+5]],c=[pos[i+6],pos[i+7],pos[i+8]];
  const u=[b[0]-a[0],b[1]-a[1],b[2]-a[2]],v=[c[0]-a[0],c[1]-a[1],c[2]-a[2]];
  const nx=u[1]*v[2]-u[2]*v[1],ny=u[2]*v[0]-u[0]*v[2],nz=u[0]*v[1]-u[1]*v[0],n=Math.hypot(nx,ny);
  if(n<1e-8||Math.abs(nz)>n*1e-6)continue;
  const dx=-ny/n,dy=nx/n,ts=[a,b,c].map(p=>(p[0]-a[0])*dx+(p[1]-a[1])*dy);
  for(const d of doors){
   const dist=((d.x-a[0])*nx+(d.y-a[1])*ny)/n;if(Math.abs(dist)>0.15)continue;
   const hw=(d.width??width)/2,h=d.height??height;
   if(d.z>=Math.max(a[2],b[2],c[2])||d.z+h<=Math.min(a[2],b[2],c[2]))continue;
   const t=(d.x-a[0])*dx+(d.y-a[1])*dy;if(t+hw<=Math.min(...ts)||t-hw>=Math.max(...ts))continue;
   const x=a[0]+dx*(t-hw),y=a[1]+dy*(t-hw),X=x+dx*hw*2,Y=y+dy*hw*2,z=d.z,Z=z+h;
   holes.push(x,y,z,X,Y,z,X,Y,Z,x,y,z,X,Y,Z,x,y,Z);
  }
 }
 return trimCoplanarWalls(pos,holes);
}

test('rectangular openings: same area and facing as the polygon-clipping path',()=>{
 const doors=[{x:5,y:0,z:0},{x:9.8,y:0,z:1,width:1.6},{x:12,y:1.5,z:0.5,height:3},{x:5.2,y:0,z:2,width:0.8}];
 const fast=stats(cutDoorOpenings(wall,doors,1,2.2)),slow=stats(legacy(wall,doors,1,2.2));
 assert.ok(Math.abs(fast.area-slow.area)<1e-3,`${fast.area} vs ${slow.area}`);
 for(let k=0;k<3;k++)assert.ok(Math.abs(fast.n[k]-slow.n[k])<1e-3,`normal ${k}: ${fast.n[k]} vs ${slow.n[k]}`);
 assert.ok(fast.area<stats(wall).area-1);
});

test('no door on the wall: geometry untouched',()=>{
 assert.equal(cutDoorOpenings(wall,[{x:50,y:50,z:0}],1,2.2),wall);
});
