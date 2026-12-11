import assert from 'node:assert/strict';
import {test} from 'node:test';
import {wallHighlightOffsets} from '../src/render/wall-highlight.ts';
test('adjacent selection faces meet at the same raised corner on both sides',()=>{
 const points=[[0,0],[4,0],[4,3],[0,3]],lift=.01,offsets=wallHighlightOffsets(points,true,lift);
 assert.deepEqual(offsets,[[lift,lift],[-lift,lift],[-lift,-lift],[lift,-lift]]);
 for(const sign of [-1,1])for(let i=0;i<points.length;i++){
  const j=(i+1)%points.length,end=points[j].map((x,k)=>x+sign*offsets[j][k]),start=points[j].map((x,k)=>x+sign*offsets[j][k]);assert.deepEqual(end,start);
 }
});
test('small steps in a wall keep finite continuous selection offsets',()=>{
 const points=[[0,0],[2,0],[2,.011],[4,.011],[4,1],[0,1]];
 const offsets=wallHighlightOffsets(points,true,.01);assert.ok(offsets.every(p=>p.every(Number.isFinite)));
 assert.ok(offsets.every(p=>Math.hypot(...p)<.02));
});
