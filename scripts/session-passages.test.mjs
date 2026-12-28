import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,EditSession,SessionPassages,passageEditBounds,BuildingsLayer,setPassages,passageWidth,passageHeight;
before(async()=>{
 globalThis.window={};globalThis.requestAnimationFrame=f=>setTimeout(()=>f(performance.now()),0);
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({EditSession}=await vite.ssrLoadModule('/src/edit/session.ts'));
 ({SessionPassages,passageEditBounds}=await vite.ssrLoadModule('/src/edit/session-passages.ts'));
 ({BuildingsLayer,setPassages}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
 ({passageWidth,passageHeight}=await vite.ssrLoadModule('/src/osm/roads.ts'));
});
after(async()=>{setPassages(()=>[]);await vite.close();delete globalThis.window;delete globalThis.requestAnimationFrame;});
const fixture=JSON.parse(readFileSync(new URL('./fixtures/passage-tunnel-edit.json',import.meta.url)));
const road=()=>structuredClone(fixture.road);
const overlaps=(feature,box)=>feature.polygons.some(p=>{
 const xs=p.outer.map(c=>c[0]),ys=p.outer.map(c=>c[1]);
 return Math.max(...xs)>=box[0]&&Math.min(...xs)<=box[2]&&Math.max(...ys)>=box[1]&&Math.min(...ys)<=box[3];
});

test('changing way/849897791 from tunnel=yes cuts way/697923508 immediately, with undo and redo',async()=>{
 const index=new SessionPassages(),layer=new BuildingsLayer('test');
 let pending=Promise.resolve(),affected=[];
 const session=new EditSession([road()],keys=>{
  affected=index.update(keys,key=>session.get(key),[]);
  const box=passageEditBounds(affected);
  if(box)pending=layer.rebuildWhere(f=>overlaps(f,box));
 });
 setPassages(()=>index.values().map(p=>({id:p.id,line:p.coords,width:passageWidth(p.tags),height:passageHeight(p.tags),rail:'rail'})));
 const building=structuredClone(fixture.building),far={...structuredClone(building),key:'way/1',id:1,
  polygons:building.polygons.map(p=>({...p,outer:p.outer.map(([x,y])=>[x+.01,y])}))};
 try {
  layer.setGroup('tile',[building,far],building.polygons[0].outer[0]);
  const group=layer.groups.get('tile'),item=()=>group.byKey.get(building.key);
  const unrelated=group.byKey.get(far.key);
  assert.ok(!item().passage);
  session.editMany([{key:fixture.road.key,tags:{...fixture.road.tags,tunnel:'building_passage'}}]);await pending;
  assert.ok(affected.some(p=>p.id===849897791));
  assert.ok(item().passage?.ways.some(p=>p.id===849897791),'the actual building gets a rail passage');
  assert.equal(group.byKey.get(far.key),unrelated,'unrelated buildings are not rebuilt');
  session.undo();await pending;
  assert.ok(!item().passage,'undo removes the cut even though the API never listed this road as a passage');
  session.redo();await pending;
  assert.ok(item().passage?.ways.some(p=>p.id===849897791));
  session.editMany([{key:fixture.road.key,tags:{...fixture.road.tags}}]);await pending;
  assert.ok(!item().passage,'switching back to a normal tunnel restores the building');
 } finally {setPassages(()=>[]);layer.clear();}
});

test('moving and resizing a newly converted passage keeps both old and new building bounds',()=>{
 const index=new SessionPassages(),session=new EditSession([road()],()=>{}),key=fixture.road.key;
 session.editMany([{key,tags:{...fixture.road.tags,tunnel:'building_passage'}}]);
 index.update([key],k=>session.get(k),[]);
 const old=index.values()[0];
 session.editMany([{key,line:{ids:old.nodes,coords:old.coords.map(([x,y])=>[x+.01,y])},tags:{...old.tags,width:'29'}}]);
 const affected=index.update([key],k=>session.get(k),[]),box=passageEditBounds(affected);
 assert.equal(affected.length,2);
 assert.ok(overlaps(fixture.building,box),'the previous opening is included for removal');
 assert.ok(box[2]>Math.max(...old.coords.map(c=>c[0]))+.01+.0002,'wide passages include their full half width');
 assert.deepEqual(old.coords,fixture.road.line.coords,'old geometry is a stable snapshot');
});

test('deletion, session replacement and unrelated tunnel edits leave no passage candidates',()=>{
 const index=new SessionPassages(),session=new EditSession([road()],()=>{}),key=fixture.road.key;
 session.editMany([{key,tags:{...fixture.road.tags,tunnel:'no'}}]);
 assert.deepEqual(index.update([key],k=>session.get(k),[]),[]);
 session.editMany([{key,tags:{...fixture.road.tags,tunnel:'building_passage'}}]);index.update([key],k=>session.get(k),[]);
 session.editMany([{key,delete:true}]);
 assert.ok(index.update([key],k=>session.get(k),[]).length);
 assert.deepEqual(index.values(),[]);
 session.undo();index.update([key],k=>session.get(k),[]);assert.equal(index.values().length,1);
 index.update([key],()=>undefined,[]);assert.deepEqual(index.values(),[]);
});
