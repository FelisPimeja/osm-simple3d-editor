import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {transformWithOxc} from 'vite';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const source=(await transformWithOxc(main.slice(main.indexOf('function levelSection('),main.indexOf('/**\n * Узлы объектов')),'main.ts')).code;
const square=n=>[[0,0],[n,0],[n,n],[0,n]];
function section(outlines,cut,src){
 let calls=0;
 const ctx={levelFeatures:()=>outlines,overpassLayer:{focusSection:()=>{calls++;return cut}},entity:()=>src,focus:undefined};
 runInNewContext(source+'\nresult=levelSection({floor:3.5,ceil:6.5,src:"way/1"});',ctx);
 return {result:JSON.parse(JSON.stringify(ctx.result)),calls};
}
test('expanded explicit floor outline takes priority over a smaller building shell',()=>{
 const p={outer:square(20),inners:[square(2)]};
 const {result,calls}=section([{kind:'level',polygons:[p]}],[[square(10)]]);
 assert.deepEqual(result,[[p.outer,...p.inners]]);assert.equal(calls,0);
});
test('all components of explicit floor outlines remain available',()=>{
 const ps=[{outer:square(20),inners:[]},{outer:[[30,0],[31,0],[31,1]],inners:[]}];
 assert.deepEqual(section([{kind:'level',polygons:ps}],[[square(10)]]).result,ps.map(p=>[p.outer]));
});
test('without a usable explicit outline the building shell is still used',()=>{
 const shell=[[square(10)]];
 for(const outlines of [[],[{kind:'level',polygons:[]}],[{kind:'level',line:true,polygons:[{outer:square(20),inners:[]}]}]])
  assert.deepEqual(section(outlines,shell).result,shell);
});
test('without outline or shell the source footprint remains the fallback',()=>{
 const p={outer:square(10),inners:[]};assert.deepEqual(section([],[],{polygons:[p]}).result,[[p.outer]]);
});
