import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
let vite, suggestComment, isIndoorChange, commentBuildingName, EditSession;
const ctx={groupOf:()=>undefined,isGroup:()=>false,buildingName:()=>undefined,language:'en',floorNumbering:'ground'};
const change=(key,before,after,extra={})=>({key,feature:{key,version:1,tags:after},before,after,created:false,diff:[...new Set([...Object.keys(before),...Object.keys(after)])].filter(k=>before[k]!==after[k]).map(tag=>({tag,from:before[tag],to:after[tag]})),...extra});
before(async()=>{
 globalThis.localStorage={getItem:()=> 'en'};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({suggestComment,isIndoorChange,commentBuildingName}=await vite.ssrLoadModule('/src/edit/changeset-comment.ts'));
 ({EditSession}=await vite.ssrLoadModule('/src/edit/session.ts'));
});
after(async()=>{await vite.close();delete globalThis.localStorage;});
const text=(changes,extra={})=>suggestComment(changes,{...ctx,...extra});
test('specific building attributes and geometry replace generic properties and movement',()=>{
 const s=text([change('way/1',{building:'yes',height:'3','roof:shape':'flat'},{building:'yes',height:'4','roof:shape':'gabled'},{nodeMoves:[{}]})]);
 assert.match(s,/height/);assert.match(s,/roof shapes/);assert.match(s,/geometry/);assert.doesNotMatch(s,/moved|properties/);
});
test('windows and entrances are distinct from indoor doors, including deletion',()=>{
 const s=text([change('node/1',{entrance:'yes',level:'0'},{entrance:'main',level:'0'}),change('node/2',{}, {window:'yes',level:'1'},{created:true}),change('node/3',{door:'yes'}, {},{deleted:true})]);
 assert.match(s,/entrances/);assert.match(s,/added: windows/);assert.match(s,/deleted: doors/);
 assert.equal(isIndoorChange(change('node/1',{}, {entrance:'yes',level:'0'})),false);
});
test('negative window/building part tags do not create components',()=>{
 const s=text([change('way/1',{building:'yes'}, {building:'yes',window:'no','building:part':'no'})]);
 assert.doesNotMatch(s,/added: windows|updated: windows|building parts/);
});
test('unchanged semantic kind survives deletion and removal of identifying tags',()=>{
 const c=change('way/1',{indoor:'wall',level:'0'}, {},{deleted:true});
 assert.ok(isIndoorChange(c));assert.match(text([c]),/deleted: walls/);
});
test('floor numbering and locale are independent; basement numbering is preserved',()=>{
 const c=change('node/-1',{}, {window:'yes',level:'-1;0;1'},{created:true});
 assert.match(text([c],{floorNumbering:'first'}),/floors: -1, 1, 2/);
 assert.match(text([c]),/floors: -1, ground, 1/);
 const ru=text([c],{language:'ru',floorNumbering:'first'});
 assert.match(ru,/добавлены: окна.*этажи: -1, 1, 2/);assert.doesNotMatch(ru,/floors|levels|уров/);
});
test('repeat_on and ranges use the same numbering and no duplicate floors',()=>{
 const c=change('node/1',{window:'yes',level:'0'}, {window:'yes',level:'0',repeat_on:'1-3;2'});
 assert.match(text([c],{floorNumbering:'first'}),/repetition on floors.*floors: 1–4/);
});
test('malformed floor values are not guessed',()=>{
 assert.doesNotMatch(text([change('node/-1',{}, {door:'yes',level:'mezzanine'},{created:true})]),/on floors/);
});
test('building grouping includes unchanged buildings and multiple component types',()=>{
 const changes=[change('node/-1',{}, {window:'yes',level:'0'},{created:true}),change('node/-2',{}, {entrance:'yes'},{created:true}),change('way/1',{building:'yes',height:'2'}, {building:'yes',height:'4'})];
 const s=text(changes,{groupOf:()=> 'relation/10',buildingName:()=> 'Town Hall'});
 assert.equal((s.match(/Town Hall/g)||[]).length,1);assert.match(s,/windows/);assert.match(s,/entrances/);assert.match(s,/height/);
});
test('new relation assembly differs from a newly created building',()=>{
 const relation=change('relation/-1',{}, {type:'building'},{created:true,members:[{type:'way',ref:1,role:'outline'},{type:'way',ref:2,role:'part'}]});
 assert.match(text([relation]),/parts assembled into a type=building relation/);
 assert.doesNotMatch(text([relation]),/added: buildings/);
 assert.match(text([change('way/-2',{}, {building:'yes'},{created:true})]),/added: buildings/);
});
test('relation tags are described as well as member changes; role changes count',()=>{
 const c=change('relation/1',{type:'building',height:'3'}, {type:'building',height:'4'},{membersBefore:[{type:'way',ref:1,role:'outline'}],members:[{type:'way',ref:1,role:'part'}]});
 const s=text([c]);assert.match(s,/membership changed/);assert.match(s,/height/);
});
test('roads and vegetation are not buildings; supporting nodes are ignored',()=>{
 const s=text([change('way/1',{railway:'rail',tunnel:'yes'}, {railway:'rail',tunnel:'building_passage'}),change('node/-1',{}, {natural:'tree'},{created:true}),change('node/2',{}, {},{nodeMoves:[{}]})]);
 assert.match(s,/railways/);assert.match(s,/trees/);assert.doesNotMatch(s,/Building edits|buildings|features/);
});
test('shop data does not disappear into building properties',()=>{
 const s=text([change('node/1',{shop:'outpost',name:'A'}, {shop:'outpost',name:'B'})]);assert.match(s,/business details/);
});
test('large mixed edits retain component names, respect 250 characters and drop long names first',()=>{
 const changes=Array.from({length:50},(_,i)=>change(`way/${i}`,{building:'yes',height:'3'}, {building:'yes',height:'4'}));
 changes.push(change('way/-1',{}, {indoor:'room',level:'0'},{created:true}),change('node/-1',{}, {window:'yes',level:'1'},{created:true}));
 const s=text(changes,{groupOf:()=> 'relation/1',buildingName:()=> 'A'.repeat(300)});
 assert.ok(s.length<=250);assert.match(s,/height/);assert.match(s,/rooms/);assert.match(s,/windows/);
});
test('many separate buildings collapse into a semantic summary',()=>{
 const changes=Array.from({length:100},(_,i)=>change(`way/${i}`,{building:'yes',height:'3'}, {building:'yes',height:'4'}));
 assert.match(text(changes),/height/);assert.ok(text(changes).length<=250);
});
test('empty session has no suggestion',()=>assert.equal(text([]),''));
test('building names prefer interface language, then outline name and default name',()=>{
 const tags={name:'Default','name:ru':'Русское','name:en':'English'};
 assert.equal(commentBuildingName(tags,undefined,'ru'),'Русское');
 assert.equal(commentBuildingName(tags,undefined,'en'),'English');
 assert.equal(commentBuildingName({name:'Default'},{'name:ru':'Контур'},'ru'),'Контур');
 assert.equal(commentBuildingName({'name:ru':'  '},{name:'Outline'},'ru'),'Outline');
});
test('only explicit effective validator tag fixes produce a fix statement',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{building:'yes',height:'4m'}}],()=>{});
 const suggestion=()=>text(session.changes(),{fixedTags:k=>session.fixedTags(k)});
 session.editMany([{key:'way/1',tags:{building:'yes',height:'4'}}]);
 assert.doesNotMatch(suggestion(),/(?:errors|units) fixed/);
 session.undo();
 session.withAutoFix(()=>session.editMany([{key:'way/1',tags:{building:'yes',height:'4'}}]));
 assert.match(suggestion(),/height units fixed/);
 session.undo();assert.equal(suggestion(),'');session.redo();assert.match(suggestion(),/height units fixed/);
 session.editMany([{key:'way/1',tags:{building:'yes',height:'5'}}]);assert.doesNotMatch(suggestion(),/(?:errors|units) fixed/);
 session.undo();assert.match(suggestion(),/height units fixed/);
 const restored=new EditSession([],()=>{});restored.restore(JSON.parse(JSON.stringify(session.snapshot())));
 assert.deepEqual(restored.fixedTags('way/1'),['height']);
 restored.markSaved(new Map([['way/1',{version:2,tags:{building:'yes',height:'4'}}]]));assert.deepEqual(restored.fixedTags('way/1'),[]);
});
test('reverting only the fixed tag removes the fix claim while other edits remain',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{building:'yes',height:'4m'}}],()=>{});
 session.withAutoFix(()=>session.editMany([{key:'way/1',tags:{building:'yes',height:'4'}}]));
 session.editMany([{key:'way/1',tags:{building:'yes',height:'4m','roof:shape':'flat'}}]);
 assert.deepEqual(session.fixedTags('way/1'),[]);
 assert.doesNotMatch(text(session.changes(),{fixedTags:k=>session.fixedTags(k)}),/(?:errors|units) fixed/);
});
test('failed fix scopes and geometry-only fixes never label unrelated manual edits as tag fixes',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{building:'yes',height:'4'}}],()=>{});
 assert.throws(()=>session.withAutoFix(()=>{throw Error('failed');}));
 session.editMany([{key:'way/1',tags:{building:'yes',height:'5'}}]);assert.deepEqual(session.fixedTags('way/1'),[]);
});
test('removing window tags removes the opening while retaining its supporting node',()=>{
 assert.match(text([change('node/1',{window:'yes',level:'1'},{level:'1'})]),/deleted: windows/);
 assert.match(text([change('node/1',{}, {window:'yes',level:'1'})]),/added: windows/);
});
test('only the changed finish attribute is mentioned',()=>{
 const s=text([change('way/1',{building:'yes'},{building:'yes','roof:colour':'red'})]);
 assert.match(s,/roof colour/);assert.doesNotMatch(s,/material/);
});
test('a facade opening remains grouped after deletion and draft restoration',()=>{
 const session=new EditSession([{key:'node/1',version:1,tags:{window:'yes',level:'1'},commentBuildingKey:'way/10'}],()=>{});
 session.editMany([{key:'node/1',delete:true}]);
 const restored=new EditSession([],()=>{});restored.restore(JSON.parse(JSON.stringify(session.snapshot())));
 const s=text(restored.changes(),{buildingName:k=>k==='way/10'?'Library':undefined});
 assert.match(s,/Library/);assert.match(s,/deleted: windows/);
});
test('comment parent follows server IDs after upload',()=>{
 const session=new EditSession([{key:'node/1',version:1,tags:{window:'yes'},commentBuildingKey:'relation/-1'}],()=>{});
 session.editMany([{key:'relation/-1',create:{key:'relation/-1',version:0,tags:{type:'building'}}}]);
 session.markSaved(new Map([['relation/-1',{version:1,newKey:'relation/100',tags:{type:'building'}}]]));
 assert.equal(session.get('node/1').commentBuildingKey,'relation/100');
});
test('auto-fix through setTags and merged edits has the same undo-aware provenance',()=>{
 const session=new EditSession([{key:'way/1',version:1,tags:{building:'yes',height:'4m','roof:height':'2m'}}],()=>{});
 session.withAutoFix(()=>{
  session.setTags('way/1',{height:'4'});
  session.editMany([{key:'way/1',tags:{...session.get('way/1').tags,'roof:height':'2'}}],true);
 });
 assert.deepEqual(new Set(session.fixedTags('way/1')),new Set(['height','roof:height']));
 session.undo();assert.deepEqual(session.fixedTags('way/1'),[]);
 session.redo();assert.equal(session.fixedTags('way/1').length,2);
});
test('indoor door fixes require explicit validator provenance and are described specifically',()=>{
 const c=change('node/1',{entrance:'yes',indoor:'door'},{indoor:'door',door:'yes'});
 assert.doesNotMatch(text([c]),/fixed/);
 assert.match(text([c],{fixedTags:()=>['entrance','door']}),/indoor door tags fixed/);
});
test('multiple assembled buildings use plural relations in a collapsed summary',()=>{
 const cs=Array.from({length:15},(_,i)=>change(`relation/${i}`,{}, {type:'building'},{created:true,members:[{type:'way',ref:i,role:'part'}]}));
 const s=text(cs);assert.match(s,/type=building relations/);assert.ok(s.length<=250);
});
test('large 3D edits retain parameters before falling back to component-only wording',()=>{
 const cs=Array.from({length:10},(_,i)=>change(`way/${i}`,{building:'yes'}, {building:'yes',height:'5','building:levels':'2','roof:shape':'gabled','roof:colour':'red','building:colour':'white'}));
 const s=text(cs);assert.match(s,/height/);assert.match(s,/floor counts/);assert.match(s,/roof shapes/);assert.match(s,/roof colour/);assert.ok(s.length<=250);
});
test('removing a building relation is not described as demolishing a building',()=>{
 const s=text([change('relation/1',{type:'building'}, {},{deleted:true})]);
 assert.match(s,/type=building relation deleted/);assert.doesNotMatch(s,/deleted: buildings/);
});
test('a relation without parts does not claim that parts were assembled',()=>{
 const s=text([change('relation/-1',{}, {type:'building'},{created:true,members:[{type:'way',ref:1,role:'outline'}]})]);
 assert.match(s,/type=building relation created/);assert.doesNotMatch(s,/assembled|added: buildings/);
});
test('single floors use natural floor labels in both numbering systems',()=>{
 const c=change('node/-1',{}, {window:'yes',level:'0'},{created:true});
 assert.match(text([c]),/on the ground floor/);
 assert.match(text([c],{floorNumbering:'first'}),/on floor 1/);
 assert.match(text([c],{language:'ru',floorNumbering:'first'}),/на этаже 1/);
 assert.match(text([c],{language:'ru'}),/на наземном этаже/);
});
test('roof angle, orientation and building name are not confused with height or business details',()=>{
 const s=text([change('way/1',{building:'yes'},{building:'yes','roof:angle':'30','roof:orientation':'across',name:'Church'})]);
 assert.match(s,/roof pitch/);assert.match(s,/roof orientation/);assert.match(s,/names/);
 assert.doesNotMatch(s,/roof height|business details/);
});
test('Russian mixed summaries are fully translated and retain key work types',()=>{
 const s=text([change('way/1',{'building:part':'yes',height:'4'},{'building:part':'yes',height:'5','roof:shape':'gabled'}),change('node/-1',{}, {window:'yes',level:'0'},{created:true})],{language:'ru',floorNumbering:'first',groupOf:()=> 'relation/1',buildingName:()=> 'Корпус'});
 assert.match(s,/Правки здания «Корпус»/);assert.match(s,/окна/);assert.match(s,/высота/);assert.match(s,/форма крыш/);assert.match(s,/на этаже 1/);assert.doesNotMatch(s,/[a-z]/i);
});
test('unit normalization does not claim a physical height change or hide another building height edit',()=>{
 const fix=change('way/1',{building:'yes',height:'4m'},{building:'yes',height:'4'});
 const s=text([fix],{fixedTags:()=>['height']});
 assert.match(s,/height units fixed/);assert.doesNotMatch(s,/updated: height/);
 const mixed=text([change('way/2',{building:'yes',height:'3'},{building:'yes',height:'6'}),fix],{groupOf:()=> 'relation/1',fixedTags:key=>key==='way/1'?['height']:[]});
 assert.match(mixed,/updated: height/);assert.match(mixed,/height units fixed/);
});

const realCases=JSON.parse(gunzipSync(readFileSync(new URL('../docs/research/changeset-comment-replay.inputs.json.gz',import.meta.url)))).cases;
function realComment(number,language='en',floorNumbering='first') {
 const c=realCases.find(c=>c.number===number);
 return text(c.changes,{language,floorNumbering,groupOf:key=>c.parents[key],isGroup:key=>c.groups.includes(key),buildingName:key=>commentBuildingName(c.names[key]??{},undefined,language),fixedTags:()=>[]});
}
for(const language of ['ru','en'])for(const numbering of ['first','ground']) {
 test(`all 19 real changesets: ${language}/${numbering} respect length, formatting and semantic regressions`,()=>{
  for(const c of realCases){
   const s=realComment(c.number,language,numbering);
   assert.ok(s.trim());assert.ok(s.length<=250,`${c.id}: ${s.length}`);
   assert.equal(s,s.trim(),`${c.id}: whitespace`);
   assert.doesNotMatch(s,/^\s*1\./,`${c.id}: list without heading`);
  }
  const orientation=realComment(3,language,numbering);
  assert.equal(orientation.split('\n\n').length,1);
  assert.equal((orientation.match(language==='ru'?/ориентация крыш/g:/roof orientation/g)??[]).length,1);
  const churches=realComment(7,language,numbering);
  assert.match(churches,/St\. Georg und Katharina/);assert.match(churches,/Denken-Kapelle/);
  assert.match(realComment(13,language,numbering),/Iglesia de San Juan Bautista/);
  const palace=realComment(17,language,numbering);
  assert.match(palace,language==='ru'?/Патриаршие палаты/:/Patriarch's Palace/);
  for(const pattern of language==='ru'?[/высота/,/крыш/,/этажность/,/стены/]:[/height/,/roof/,/floor counts/,/walls/])assert.match(palace,pattern);
  assert.match(realComment(11,language,numbering),language==='ru'?/защищённость от осадков/:/weather protection/);
  assert.match(realComment(5,language,numbering),language==='ru'?/тип тоннелей.*проезд через здание/:/tunnel type.*building passage/);
  assert.doesNotMatch(realComment(8,language,numbering),language==='ru'?/добавлены: окна/:/added: windows/);
  assert.doesNotMatch(realComment(4,language,numbering),language==='ru'?/исправлены/:/fixed/);
 });
}
test('covered changes are described without guessing a canopy or the direction of protection',()=>{
 for(const [from,to] of [['yes','no'],['no','yes']]) {
  const c=change('node/1',{entrance:'yes',covered:from},{entrance:'yes',covered:to});
  const s=text([c]);assert.match(s,/entrances.*weather protection/);assert.doesNotMatch(s,/canopy|added:|deleted:/);
 }
});
test('tunnel conversion is directional and independent of the transport classification',()=>{
 const passage=change('way/1',{railway:'rail',tunnel:'yes'},{railway:'rail',tunnel:'building_passage'});
 assert.match(text([passage]),/railways.*tunnel type.*building passage/);
 const reversed=change('way/1',passage.after,passage.before);
 assert.match(text([reversed]),/railways.*tunnel type/);assert.doesNotMatch(text([reversed]),/building passage/);
});
test('identical named buildings share a header, while distinct edits retain their attribution when they fit',()=>{
 const a=change('way/1',{building:'yes',height:'3'},{building:'yes',height:'4'});
 const b=change('way/2',{building:'yes',height:'3'},{building:'yes',height:'5'});
 const c=change('way/3',{building:'yes','roof:shape':'flat'},{building:'yes','roof:shape':'gabled'});
 const s=text([a,b,c],{buildingName:key=>({'way/1':'Hall','way/2':'Library','way/3':'Church'})[key]});
 assert.match(s,/Hall.*Library.*updated: height/);
 assert.match(s,/Church.*updated: roof shapes/);
 assert.equal((s.match(/updated: height/g)??[]).length,1);
});
