import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {transformWithOxc} from 'vite';
import * as THREE from 'three';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const source=(await transformWithOxc(main.slice(main.indexOf('function openingPreview()'),main.indexOf('/** Keep jambs and the connector coherent')),'main.ts')).code;
function preview(tags,solid=false){
 let points,width;
 const ctx={THREE,doorPaste:[tags],addWindowOnly:false,windowGroup:undefined,entranceGroup:undefined,focus:{tags:{}},shownLevel:undefined,shiftHeld:false,pointLock:undefined,
  pointTarget:()=>({kind:'door',at:[5,0],local:[5,0],side:[[0,0],[10,0]],indoor:solid?[{f:{}}]:[],building:[]}),pointLevel:()=>({floor:3}),
  isWallWindow:t=>!!t.window,windowSize:t=>({width:Number(t['window:width']??1),height:Number(t['window:height']??1.5),breast:Number(t['window:breast']??.9)}),windowOutline:()=>undefined,
  openingDoorWidth:t=>Number(t.width??1),parseLength:v=>v===undefined?undefined:Number(v),ENTRANCE_HEIGHT:2.2,
  solidWall:()=>solid,wallLocalPolygons:()=>[],nearestSolidFace:()=>({at:[5,0],face:[[0,0],[10,0]]}),cutSolidWall:(_p,_a,_f,w)=>{width=w;return {gap:[[5-w/2,0],[5+w/2,0]]}},
  overpassLayer:{focusToLocal:p=>p,setDrawPreview:p=>{points=p}},previewEntranceAt:()=>{},toolHint:()=>{},tr:s=>s};
 runInNewContext(source+'\nhoverPoint([0,0]);',ctx);
 return {points,width};
}
test('pasted door preview uses copied width and height',()=>{
 const {points}=preview({door:'yes',width:'1.8',height:'2.6'});
 assert.ok(Math.abs(Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))-1.8)<1e-8);
 assert.equal(Math.min(...points.map(p=>p.z)),3);assert.equal(Math.max(...points.map(p=>p.z)),5.6);
});
test('solid wall paste footprint uses copied door width',()=>assert.equal(preview({door:'yes',width:'1.8'},true).width,1.8));
test('pasted window is detected from clipboard, including size and sill',()=>{
 const {points}=preview({window:'yes','window:width':'2.4','window:height':'1.2','window:breast':'1.1'});
 assert.ok(Math.abs(Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x))-2.4)<1e-8);
 assert.ok(Math.abs(Math.min(...points.map(p=>p.z))-4.1)<1e-8);assert.ok(Math.abs(Math.max(...points.map(p=>p.z))-5.3)<1e-8);
});
