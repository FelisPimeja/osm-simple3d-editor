import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
import * as THREE from 'three';
let vite,BuildingsLayer;
before(async()=>{globalThis.window={};globalThis.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),0);vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));});
after(async()=>{await vite.close();delete globalThis.window;delete globalThis.requestAnimationFrame;});
test('all sections of recorded merged wall retain their cap above a lower flat roof',async()=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/wall-cap-867.json',import.meta.url),'utf8'));
 const layer=new BuildingsLayer('test');layer.setFocus(fixture.features);
 layer.setLevel({floor:fixture.floor,cut:fixture.cut,doors:[],items:[{...fixture.wall,z:fixture.floor}]});
 const caps=[];layer.indoorObj.traverse(o=>{if(o.name==='indoor-cut-cap')caps.push(o.geometry.attributes.position)});
 assert.ok(caps.length);
 for(const p of fixture.wall.polygons){
  const outer=p.outer.map(p=>layer.focusToLocal(p)),holes=p.inners.map(r=>r.map(p=>layer.focusToLocal(p))),all=[...outer,...holes.flat()];
  const triangles=THREE.ShapeUtils.triangulateShape(outer.map(p=>new THREE.Vector2(...p)),holes.map(r=>r.map(p=>new THREE.Vector2(...p))));
  for(const tri of triangles){
   const at=tri.reduce((a,i)=>[a[0]+all[i][0]/3,a[1]+all[i][1]/3],[0,0]);
   const ray=new THREE.Ray(new THREE.Vector3(...at,20),new THREE.Vector3(0,0,-1));let z=-Infinity;
   for(const pos of caps)for(let i=0;i<pos.count;i+=3){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromBufferAttribute(pos,i),new THREE.Vector3().fromBufferAttribute(pos,i+1),new THREE.Vector3().fromBufferAttribute(pos,i+2),false,hit))z=Math.max(z,hit.z);}
   assert.ok(z>fixture.floor+1,'cap covers every section at the wall top, not down at floor level');
  }
 }
});
test('a sloping roof still clips the wall cap to varying roof heights',()=>{
 const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
 const polygon={outer:[[0,0],[10,0],[10,10],[0,10]].map(ll),inners:[]};
 const layer=new BuildingsLayer('test');layer.setFocus([{key:'way/1',type:'way',id:1,version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'7','roof:height':'4','roof:shape':'skillion','roof:direction':'90'},polygons:[polygon]}]);
 layer.setLevel({floor:0,cut:8,doors:[],items:[{key:'way/2',kind:'wall',z:0,polygons:[{outer:[[1,1],[9,1],[9,2],[1,2]].map(ll),inners:[]}]}]});
 const zs=[];layer.indoorObj.traverse(o=>{if(o.name==='indoor-cut-cap'){const p=o.geometry.attributes.position;for(let i=0;i<p.count;i++)zs.push(p.getZ(i));}});
 assert.ok(Math.max(...zs)-Math.min(...zs)>1,'roof slope is retained');
});

test('short solid-wall remainders at recorded junctions have a vertical face without selection',async()=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/wall-cap-867.json',import.meta.url),'utf8'));
 const {items,doors}=JSON.parse(await readFile(new URL('./fixtures/wall-gap-867.json',import.meta.url),'utf8'));
 const layer=new BuildingsLayer('test');layer.setFocus(fixture.features);
 layer.setDoors(doors.map(d=>({key:d.key,at:d.point,z:fixture.floor,tags:d.tags})));
 const {findSolidDoorBinding}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
 const doorCuts=doors.flatMap(d=>{const binding=findSolidDoorBinding([...items,...doors],d,p=>layer.focusToLocal(p));if(!binding)return[];const[a,b]=[binding.gap[2],binding.gap[3]];return[{at:layer.focusToLngLat((a[0]+b[0])/2,(a[1]+b[1])/2),width:Math.hypot(a[0]-b[0],a[1]-b[1]),polygon:binding.gap.slice(0,-1).map(p=>layer.focusToLngLat(...p))}]});
 layer.setLevel({floor:fixture.floor,cut:fixture.cut,doors:doors.map(d=>d.point),doorCuts,items:items.map(f=>({...f,z:fixture.floor,linearWall:f.line&&f.tags.area!=='yes'}))});
 await new Promise(r=>setTimeout(r,30));
 const wall=items.find(f=>f.key==='relation/-867'),ring=wall.polygons[7].outer,raw=[...layer.indoorWallPositions,...[...layer.groups.values()].filter(g=>g.focusScene).flatMap(g=>g.items.flatMap(it=>Array.from(it.positions)))];
 for(const i of [18,22]){
  const a=layer.focusToLocal(ring[i]),b=layer.focusToLocal(ring[(i+1)%ring.length]),dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy);
  for(const height of [.2,1.8,2.8]){
   const t=.005/l,mid=new THREE.Vector3(a[0]+t*dx,a[1]+t*dy,fixture.floor+height),n=new THREE.Vector3(-dy/l,dx/l,0),ray=new THREE.Ray(mid.clone().add(n),n.clone().negate());let found=false,nearest=Infinity;
   for(let k=0;k<raw.length;k+=9){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromArray(raw,k),new THREE.Vector3().fromArray(raw,k+3),new THREE.Vector3().fromArray(raw,k+6),false,hit)){nearest=Math.min(nearest,hit.distanceTo(mid));if(hit.distanceTo(mid)<.003)found=true;}}
   assert.ok(found,`wall junction ${i} is filled at height ${height}`);
  }
 }
});
