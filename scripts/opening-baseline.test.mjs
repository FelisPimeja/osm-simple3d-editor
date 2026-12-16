import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {before,after,test} from 'node:test';
import {createServer,transformWithOxc} from 'vite';
let vite,EditSession;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({EditSession}=await vite.ssrLoadModule('/src/edit/session.ts'));});
after(async()=>await vite.close());
const main=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
for(const kind of ['window','door'])test(`inserting a ${kind} on an existing vertex keeps server tags and coordinates as baseline`,async()=>{
 const start=main.indexOf('  if(Number(key.split(\'/\')[1])>0){',main.indexOf('function placeSolidWallDoorImpl'));
 const end=main.indexOf('  if(target?.building.length)',start);
 const code=(await transformWithOxc(main.slice(start,end),'main.ts')).code;
 const tags=kind==='window'?{window:'yes','window:width':'0.8',level:'4'}:{door:'yes',width:'0.8',level:'4'};
 const key='node/20',at=[37,55],point=[37.00001,55.00001];
 const session=new EditSession([],()=>{}),edits=[];
 runInNewContext(code,{key,door:{key,tags,point},tags,target:{at},session,edits,sessionNodeTags:new Map(),dataEntrances:new Map(),
  trackIndoor:(key,f)=>session.track({key,version:0,tags:f.tags,polygons:[{outer:[f.point],outerIds:[20],inners:[]}]})});
 session.editMany(edits);
 assert.deepEqual(session.originalTags(key),{});
 assert.deepEqual({...session.get(key).tags},tags);
 assert.equal(session.changes()[0].diff.some(d=>d.tag===kind&&d.to==='yes'),true);
 assert.deepEqual(session.snapshot().originalGeometry[0][1][0].outer,[at]);
 session.undo();assert.deepEqual({...session.get(key).tags},{});
});
test('repair restores the missing tag addition without changing geometry; persists and remains undoable',()=>{
 const key='node/14367287203',old={window:'yes','window:width':'0.8',level:'4'};
 const poly=p=>[{outer:[p],outerIds:[14367287203],inners:[]}];
 const session=new EditSession([{key,version:0,tags:{...old},polygons:poly([37,55])}],()=>{});
 session.editMany([{key,tags:{...old,'window:width':'0.6'},polygons:poly([37.01,55.01])}]);
 const moves=session.changes()[0].nodeMoves;
 assert.equal(session.correctTagBaseline(key,{},2),true);
 const c=session.changes()[0];assert.deepEqual(c.before,{});assert.deepEqual(c.after,{...old,'window:width':'0.6'});assert.deepEqual(c.nodeMoves,moves);
 const restored=new EditSession([],()=>{});restored.restore(JSON.parse(JSON.stringify(session.snapshot())));
 assert.equal(restored.get(key).version,2);assert.deepEqual(restored.changes()[0].before,{});
 restored.undo();assert.deepEqual(restored.get(key).tags,old);
 restored.undo();assert.deepEqual(restored.get(key).tags,{});assert.deepEqual(restored.changes(),[]);
 restored.redo();restored.redo();assert.deepEqual(restored.changes()[0].after,c.after);
});
test('conflict recovery refuses a server update or tag changes while reviewing',async()=>{
 const code=(await transformWithOxc(main.match(/async function repairOpeningBaseline\(key: string\) \{[\s\S]*?\n\}/)[0],'main.ts')).code;
 for(const fresh of [{type:'node',version:3,tags:{}},{type:'node',version:2,tags:{window:'yes'}}]){
  let repairs=0;
  const ctx={sessionRevision:1,uploading:false,openingBaselineRepairs:new Map([['node/20',2]]),fetchElements:async()=>new Map([['node/20',fresh]]),server:()=>({api:'mock'}),
   session:{changes:()=>[{key:'node/20'}],correctTagBaseline:()=>repairs++},lostOpeningAddition:()=>true,renderChanges(){},setStatus(){},tr:s=>s};
  await runInNewContext(code+'\nrepairOpeningBaseline("node/20")',ctx);
  assert.equal(repairs,0);assert.equal(ctx.openingBaselineRepairs.size,0);
 }
});

test('repaired real-world baseline uploads all opening tags and still rejects real conflicts',async()=>{
 const upload=readFileSync(new URL('../src/osm/upload.ts',import.meta.url),'utf8');
 const code=(await transformWithOxc(upload.match(/function rebase\(edit: TagEdit,[\s\S]*?\n\}/)[0],'upload.ts')).code;
 const rebase=runInNewContext(code+'\nrebase');
 const after={window:'yes',level:'4','window:width':'0.6'};
 assert.deepEqual(JSON.parse(JSON.stringify(rebase({before:{},after},{tags:{}}))),{tags:after});
 assert.deepEqual([...rebase({before:{'window:width':'0.8'},after},{tags:{'window:width':'1.2'}}).conflict],['window:width']);
});
