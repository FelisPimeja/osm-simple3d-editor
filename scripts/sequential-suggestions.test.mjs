import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer, transformWithOxc } from 'vite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
let vite, SequentialSuggestions, integerConflicts, EditSession, setIndoorTagsCode;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({SequentialSuggestions,integerConflicts}=await vite.ssrLoadModule('/src/edit/sequential-suggestions.ts'));
 ({EditSession}=await vite.ssrLoadModule('/src/edit/session.ts'));
 const source=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
 const start=source.indexOf('function setIndoorTags('),end=source.indexOf('/** Мост, тоннель',start);
 assert.ok(start>=0&&end>start);
 setIndoorTagsCode=(await transformWithOxc(source.slice(start,end),'set-indoor-tags.ts')).code;
});
after(async()=>await vite.close());
function context(){ const predictor=new SequentialSuggestions(), current=new Map(); return {predictor,current,
 set(key,value,scope='floor1'){current.set(key,value);predictor.confirm(scope,key,value);},
 next(key='next',scope='floor1'){return predictor.suggest(scope,key,k=>current.get(k));} }; }
test('one confirmed room starts an ascending sequence; selection alone cannot advance it',()=>{
 const c=context();assert.equal(c.next(),undefined);c.set('a','101');
 assert.deepEqual(c.next(),{value:'102',step:'1'});assert.deepEqual(c.next(),c.next());
 c.set('b','102');assert.equal(c.next().value,'103');
});
test('descending and arbitrary positive/negative steps use the last two distinct objects',()=>{
 for(const [a,b,next] of [['110','109','108'],['101','103','105'],['110','107','104'],['0','-2','-4']]){
  const c=context();c.set('a',a);c.set('b',b);assert.equal(c.next().value,next);
 }
});
test('zero padding and integers beyond Number.MAX_SAFE_INTEGER stay exact',()=>{
 for(const [a,b,next] of [['001','003','005'],['009','010','011'],['002','001','000'],['001','000','-001'],['9007199254740993','9007199254740995','9007199254740997'],['101','100','99']]){
  const c=context();c.set('a',a);c.set('b',b);assert.equal(c.next().value,next);
 }
});
test('correcting/reconfirming the same room does not move it to the end of the sequence',()=>{
 const c=context();c.set('a','101');c.set('b','102');c.set('a','101');assert.equal(c.next().value,'103');
 c.set('a','100');assert.deepEqual(c.next(),{value:'104',step:'2'});
 assert.equal(c.next('b').value,'101');
});
test('floors, buildings, servers and fields keep separate sequences',()=>{
 const c=context();c.set('a','101','serverA/buildingA/floor1/ref');c.set('b','201','serverA/buildingA/floor2/ref');
 assert.equal(c.next('x','serverA/buildingA/floor1/ref').value,'102');
 assert.equal(c.next('x','serverA/buildingA/floor2/ref').value,'202');
 assert.equal(c.next('x','serverB/buildingA/floor1/ref'),undefined);
 assert.equal(c.next('x','serverA/buildingB/floor1/ref'),undefined);
 assert.equal(c.next('x','serverA/buildingA/floor1/other'),undefined);
});
test('undo, deleted rooms and changed values cannot leave stale number suggestions',()=>{
 const c=context();c.set('a','110');c.set('b','109');c.current.delete('b');
 assert.equal(c.next().value,'111');c.current.set('b','109');assert.equal(c.next().value,'108');
 c.current.set('b','200');assert.equal(c.next().value,'111');c.current.delete('a');assert.equal(c.next(),undefined);
});
test('noninteger refs do not seed a sequence; duplicate refs default to step +1',()=>{
 const c=context();for(const v of ['101A','1.5','1e2',''])c.set('a',v);
 assert.equal(c.next(),undefined);c.set('a','101');c.set('b','101');assert.equal(c.next().value,'102');
});
test('occupied numbers are reported, including padded variants, without changing the predicted number',()=>{
 const c=context();c.set('a','101');const suggestion=c.next('b');
 assert.deepEqual(integerConflicts(suggestion.value,'b',[{key:'other',value:'0102'},{key:'b',value:'102'},{key:'letters',value:'102A'}]),['other']);
 assert.equal(c.next('b').value,'102');
});

function roomEditContext(){
 const roomNumbers=new SequentialSuggestions();
 const rooms=['way/1','way/2','way/3'].map(key=>({key,kind:'room',tags:{indoor:'room',level:'1'},levels:[1],polygons:[]}));
 const session=new EditSession(rooms.map(f=>({...f,version:1})),()=>{});
 const ctx={session,roomNumbers,focus:{key:'relation/1'},shownLevel:{n:1},indoorSelection:[],shownIndoor:[],
  buildingIndoor:()=>rooms.map(f=>({...f,tags:session.get(f.key).tags})),
  syncEscalatorLevels:edits=>edits,indoorKey:k=>k,trackIndoor(){},isDeletableSpace:()=>true,
  roomNumberScope:()=> 'building1/floor1/ref',setStatus(message){throw Error(message);}};
 vm.runInNewContext(setIndoorTagsCode,ctx);
 const set=(key,ref)=>ctx.setIndoorTags([{key,tags:{...session.get(key).tags,ref}}],'ref');
 const next=()=>roomNumbers.suggest(ctx.roomNumberScope(),'way/3',key=>session.get(key)?.tags.ref);
 return {ctx,set,next,session};
}
test('actual indoor tag commit seeds the predictor only when a single ref changes; undo/redo uses current tags',()=>{
 const {ctx,set,next,session}=roomEditContext();
 set('way/1','110');set('way/2','109');assert.equal(next().value,'108');
 ctx.setIndoorTags([{key:'way/2',tags:{...session.get('way/2').tags,name:'Office'}}],'name');
 assert.equal(next().value,'108');
 session.undo();session.undo();assert.equal(next().value,'111');
 session.redo();assert.equal(next().value,'108');
 set('way/2','109');assert.equal(next().value,'108');
});
test('batch ref edits do not manufacture a sequence from selection order',()=>{
 const {ctx,next,session}=roomEditContext();
 ctx.setIndoorTags(['way/1','way/2'].map(key=>({key,tags:{...session.get(key).tags,ref:'101'}})),'ref');
 assert.equal(next(),undefined);
});
