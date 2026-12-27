import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer,transformWithOxc} from 'vite';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
let vite,polygonCutPaths,EditSession,SplitTool,splitCode;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({polygonCutPaths}=await vite.ssrLoadModule('/src/edit/multi-cut.ts'));
 ({EditSession}=await vite.ssrLoadModule('/src/edit/session.ts'));
 ({SplitTool}=await vite.ssrLoadModule('/src/edit/split-tool.ts'));
 const main=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
 splitCode=(await transformWithOxc(main.slice(main.indexOf('function splitSelectedFeatures('),main.indexOf('/** Горизонтальный разрез с бокового ребра:')),'multi.ts')).code;
});
after(async()=>vite.close());
const rectangle=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const top=rectangle(0,0,10,3), bottom=rectangle(0,7,10,3);
test('finite cut crosses two selected parts across an empty courtyard',()=>{
 for(const path of [[[5,0],[5,10]],[[5,10],[5,0]]]){
  const jobs=[top,bottom].flatMap(p=>polygonCutPaths(p,path));
  assert.equal(jobs.length,2);
  assert.equal(jobs.reduce((sum,j)=>sum+Math.hypot(j.a.p[0]-j.b.p[0],j.a.p[1]-j.b.p[1]),0),6);
 }
 assert.equal(polygonCutPaths(bottom,[[5,0],[5,3]]).length,0,'finite line does not reach distant part');
});
test('bends are retained and tangential contact does not split a part',()=>{
 const jobs=polygonCutPaths(top,[[-1,1],[5,2],[11,1]]);
 assert.equal(jobs.length,1);assert.deepEqual(jobs[0].bends,[[5,2]]);
 assert.equal(polygonCutPaths(top,[[-1,-1],[0,0],[-1,1]]).length,0);
 const u=[[0,0],[10,0],[10,10],[7,10],[7,3],[3,3],[3,10],[0,10]];
 assert.equal(polygonCutPaths(u,[[-1,5],[11,5]]).length,2,'disjoint arms generate separate cuts');
});
test('multi-selection cursor reaches the far part rather than stopping at the first exit',()=>{
 const tool=Object.assign(Object.create(SplitTool.prototype),{
  cutKeys:['top','bottom'],start:{p:[5,0]},bends:[],
  layer:{focusPolygons:key=>[{outer:key==='top'?top:bottom,inners:[]}]},pointAt:p=>p,
 });
 assert.deepEqual(tool.cutEnd([5,10]).end.p,[5,10]);
 assert.deepEqual(tool.cutEnd([5,11]).end.p,[5,10]);
 assert.deepEqual(tool.cutEnd([5,2]),{end:undefined,q:[5,2]});
});
test('combined edits undo and redo together, preserving repeated edits to a shared object',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{height:'1'}}],()=>{});
 assert.equal(session.combineEdits(()=>{
  session.editMany([{key:'way/1',tags:{height:'2'}}]);
  session.editMany([{key:'way/1',tags:{height:'3'}},{key:'way/-1',create:{key:'way/-1',version:0,tags:{height:'3'}}}]);
 }),undefined);
 assert.equal(session.editDepth(),1);assert.equal(session.get('way/1').tags.height,'3');
 session.undo();assert.equal(session.get('way/1').tags.height,'1');assert.equal(session.get('way/-1'),undefined);
 session.redo();assert.equal(session.get('way/1').tags.height,'3');assert.equal(session.get('way/-1').tags.height,'3');
});
test('failed combined cut restores earlier parts and the existing redo history',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{height:'1'}}],()=>{});
 session.editMany([{key:'way/1',tags:{height:'2'}}]);session.undo();
 assert.equal(session.combineEdits(()=>{session.editMany([{key:'way/1',tags:{height:'4'}}]);return 'invalid second part';}),'invalid second part');
 assert.equal(session.editDepth(),0);assert.equal(session.get('way/1').tags.height,'1');
 session.redo();assert.equal(session.get('way/1').tags.height,'2');
});
test('selection is frozen while commits change the selected part; untouched parts are skipped',()=>{
 const features=new Map([['a',{polygons:[{outer:top}]}],['b',{polygons:[{outer:bottom}]}],['c',{polygons:[{outer:rectangle(20,0,2,2)}]}]]);
 const calls=[];
 const ctx={selection:['a','b','c'],selectedKey:'b',polygonCutPaths,entity:key=>features.get(key),
  overpassLayer:{focusToLocal:p=>p},session:{combineEdits:fn=>fn()},tr:s=>s,paintSelection(){},renderSelected(){},
  splitFeature(key,a,b,bends){calls.push({key,a,b,bends});ctx.selectedKey=key+'-new';ctx.selection=[key+'-new'];},
 };
 vm.runInNewContext(splitCode,ctx);
 assert.equal(ctx.splitSelectedFeatures(['a','b','c'],[[5,0],[5,10]]),undefined);
 assert.deepEqual(calls.map(c=>c.key),['a','b']);
 assert.deepEqual([...ctx.selection],['a','b','c','a-new','b-new']);
});
