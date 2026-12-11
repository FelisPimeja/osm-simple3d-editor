import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import pc from 'polygon-clipping';
import {transformWithOxc} from 'vite';
import * as unionHelpers from '../src/edit/indoor-union.ts';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const code=(await transformWithOxc(main.slice(main.indexOf('async function mergeIndoor()'),main.indexOf('/** Wall union keeps the first way'))+'\nresult=mergeIndoor();','main.ts')).code;
const ringArea=r=>Math.abs(r.reduce((a,p,i)=>{const q=r[(i+1)%r.length];return a+p[0]*q[1]-q[0]*p[1]},0)/2);
for(const kind of ['wall','room','corridor','area'])test(`${kind}: actual merge retains untouched multipolygon components and bridges the chosen pair`,async()=>{
 let node=0;const objects=new Map();
 const rect=x=>{const outer=[[x,0],[x+1,0],[x+1,1],[x,1]],outerIds=outer.map(()=>++node);return {outer,outerIds,inners:[],innerIds:[]}};
 const tags={indoor:kind,level:'1',...(kind==='wall'?{area:'yes'}:kind==='room'?{room:'office'}:{})};
 const keep={key:'way/-1',kind,tags,levels:[1],polygons:[rect(0)]};
 const multi={key:'relation/-2',kind,tags:{...tags,type:'multipolygon'},levels:[1],polygons:[rect(2),rect(10),rect(20),rect(30)]};
 const members=multi.polygons.map((p,i)=>{const ref=-10-i;objects.set(`way/${ref}`,{key:`way/${ref}`,tags:{},line:{ids:[...p.outerIds,p.outerIds[0]],coords:[...p.outer,p.outer[0]]}});return {type:'way',ref,role:'outer'}});
 objects.set(keep.key,keep);objects.set(multi.key,{...multi,relMembers:members});
 let edits,status;
 const created=new Map([[keep.key,keep],[multi.key,multi]]);
 const ctx={...unionHelpers,editorDebug:{record:()=>{}},polygonClipping:pc,focus:{key:'building'},shownLevel:{n:1},indoorSelection:[keep,multi],freeExtra:[{n:1,polygon:rect(1)}],shownIndoor:[keep,multi],
  indoorKey:k=>k,indoorRelationSources:new Map(),CUT_MIN_AREA:.0001,ringArea,polyArea:p=>ringArea(p.outer)-p.inners.reduce((a,r)=>a+ringArea(r),0),
  overpassLayer:{focusToLocal:p=>p,focusToLngLat:(x,y)=>[x,y]},server:()=>({api:'test'}),fetchWayRelations:()=>{throw Error('New objects need no remote lookup')},
  session:{get:k=>objects.get(k),has:k=>objects.has(k),changes:()=>[],track:o=>objects.set(o.key,o),isDeleted:()=>false,editMany:e=>{edits=e}},
  groupFeatures:()=>[],sharedNodes:()=>({nodeFor:p=>({p,id:++node})}),nodeRing:(r,nodeFor)=>r.map(nodeFor),trackIndoor:()=>{},
  nextNewId:-100,indoorCreated:created,indoorEdited:new Set(),indoorEditRev:0,selectIndoor:()=>{},renderLevels:()=>{},buildingIndoorFor:k=>created.get(k),
  setStatus:s=>{status=s},tr:(s,vars)=>s,console};
 runInNewContext(code,ctx);assert.equal(await ctx.result,undefined);
 const relation=edits.find(e=>e.create?.tags.type==='multipolygon').create;
 assert.equal(relation.polygons.length,4);assert.equal(relation.relMembers.filter(m=>m.role==='outer').length,4);
 assert.equal(relation.tags.indoor,kind);assert.equal(relation.tags.level,'1');
 for(const x of [10,20,30])assert.ok(relation.polygons.some(p=>JSON.stringify(p.outer)===JSON.stringify([[x,0],[x+1,0],[x+1,1],[x,1]])),'preserves detached component '+x);
 assert.ok(edits.some(e=>e.key===multi.key&&e.delete));assert.ok(!edits.some(e=>e.key===keep.key&&e.delete));assert.ok(status);
});
