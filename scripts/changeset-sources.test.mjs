import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {ChangesetSources}=await vite.ssrLoadModule('/src/edit/changeset-sources.ts');
 const {EditSession}=await vite.ssrLoadModule('/src/edit/session.ts');
 test('registered sources are sampled at edit time and remain attributed after hiding or unregistering',()=>{
  const sources=new ChangesetSources();let active=false;
  const stop=sources.register({kind:'lidar',name:'Environment Agency 2022',isActive:()=>active});
  assert.deepEqual(sources.tags(),{});sources.capture();assert.deepEqual(sources.tags(),{});
  active=true;assert.deepEqual(sources.tags(),{});sources.capture();sources.capture();
  active=false;stop();stop();sources.capture();
  assert.deepEqual(sources.tags(),{source:'lidar','source:lidar':'Environment Agency 2022'});
  sources.clear();sources.capture();assert.deepEqual(sources.tags(),{});
 });
 test('imagery, street photos, custom and arbitrary plugin sources share deduplication and tag assembly',()=>{
  const sources=new ChangesetSources();let name='First imagery';
  sources.registerProvider(()=>({kind:'imagery',name}));sources.capture();name='Second imagery';sources.capture();
  sources.markUsed('street','Panoramax');sources.markUsed('imagery','First imagery');sources.markUsed('custom','Custom');
  sources.markUsed('lidar','EA');sources.markUsed('lidar','ARSO');sources.markUsed('survey','Public survey');
  assert.deepEqual(sources.tags(),{source:'aerial imagery;streetlevel imagery;custom imagery;lidar;survey',imagery_used:'First imagery;Second imagery;Panoramax;Custom','source:lidar':'EA;ARSO','source:survey':'Public survey'});
  sources.clear();sources.capture();assert.equal(sources.tags().imagery_used,'Second imagery');
 });
 test('provenance survives autosave restore, sanitizes names, bounds values and isolates failed providers',()=>{
  const sources=new ChangesetSources();sources.markUsed('lidar','  Dataset;\n2022  ');
  const restored=new ChangesetSources();restored.restore(JSON.parse(JSON.stringify(sources.snapshot())));
  assert.deepEqual(restored.tags(),{source:'lidar','source:lidar':'Dataset, 2022'});
  sources.markUsed('bad:tag','Ignored');sources.markUsed('lidar','');
  sources.markUsed('imagery','A'.repeat(250));sources.markUsed('imagery','Another full provider name');
  assert.equal(sources.tags().imagery_used,'A'.repeat(250));assert.ok(Object.values(sources.tags()).every(value=>value.length<=255));
  const original=console.warn;console.warn=()=>{};
  try {sources.register({kind:'lidar',name:'Broken',isActive(){throw Error('offline')}});sources.register({kind:'lidar',name:'Working',isActive:()=>true});assert.doesNotThrow(()=>sources.capture())}finally{console.warn=original}
  assert.match(sources.tags()['source:lidar'],/Working/);assert.doesNotMatch(sources.tags()['source:lidar'],/Broken/);
  restored.restore(undefined);assert.deepEqual(restored.tags(),{});
 });
 test('session observes committed edits and merges, not navigation, no-ops, undo/redo, save or restoration',()=>{
  const sources=new ChangesetSources(),session=new EditSession([{key:'way/1',type:'way',id:1,version:1,tags:{building:'yes'}}],()=>{});
  let captures=0,active=false;
  sources.register({kind:'lidar',name:'EA',isActive:()=>active});
  session.onEdit=()=>{captures++;sources.capture()};
  active=true;session.setTags('way/1',{height:'4'});assert.equal(captures,1);assert.equal(sources.tags().source,'lidar');
  sources.clear();session.setTags('way/1',{height:'4'});assert.equal(captures,1);
  session.pushView({undo(){},redo(){}});session.undo();session.redo();session.undo();session.undo();session.redo();
  assert.equal(captures,1);assert.deepEqual(sources.tags(),{});
  session.restore(session.snapshot());session.markSaved(new Map([['way/1',{version:2,tags:{building:'yes',height:'4'}}]]));
  assert.equal(captures,1);session.setTags('way/1',{height:'5'});assert.equal(captures,2);
  session.editMany([{key:'way/1',tags:{building:'yes',height:'6'}}],true);assert.equal(captures,3);
  session.guard=()=> 'blocked';assert.throws(()=>session.editMany([{key:'way/1',tags:{height:'9'}}]));assert.equal(captures,3);
 });
} finally {await vite.close()}
