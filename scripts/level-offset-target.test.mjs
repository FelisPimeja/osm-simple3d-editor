import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {transformWithOxc} from 'vite';
import * as THREE from 'three';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const code=(await transformWithOxc(main.slice(main.indexOf('function levelOffsetTarget('),main.indexOf('/** Буфер стен: полоса')),'main.ts')).code;
const rect=(a,b,c,d)=>({outer:[[a,b],[c,b],[c,d],[a,d]],inners:[]});
const floor=rect(0,0,20,20),area={key:'relation/-317',polygons:[rect(2,2,8,8),rect(12,12,16,16)]};
function target(selection,at,back=false){
 const ctx={THREE,focus:{key:'building'},shownLevel:{floor:3.5},indoorSelection:selection,
 overpassLayer:{focusRay:()=>new THREE.Ray(new THREE.Vector3(...at,10),new THREE.Vector3(0,0,-1)),focusToLocal:p=>p,
 focusItemBox:()=>({min:{z:0},max:{z:10}}),focusPolygons:()=>[rect(1,1,19,19)]},
 levelSection:()=>[[floor.outer]],pointInRing:(p,r)=>p[0]>=r[0][0]&&p[0]<=r[2][0]&&p[1]>=r[0][1]&&p[1]<=r[2][1],
 ringArea:r=>(r[2][0]-r[0][0])*(r[2][1]-r[0][1]),groupFeatures:()=>[{key:'part',kind:'part'}],hiddenInFocus:()=>false,tr:s=>s};
 runInNewContext(code+`\nresult=levelOffsetTarget([0,0],${back});`,ctx);return ctx.result;
}
test('selected multipart area supplies the wall band perimeter',()=>{
 for(const at of [[4,4],[14,14]]){const t=target([area],at);assert.equal(t.key,area.key);assert.equal(t.inward,true);assert.ok(t.ring[0][0]>0);}
});
test('click outside selected area does not silently target the floor',()=>assert.equal(typeof target([area],[10,10]),'string'));
test('no selected polygon keeps the floor outline fallback',()=>assert.equal(target([],[10,10]).key,'building'));
test('Shift retains building part targeting despite indoor selection',()=>assert.equal(target([area],[10,10],true).key,'part'));
