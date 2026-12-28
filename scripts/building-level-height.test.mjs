import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,computeHeights,BuildingsLayer;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({computeHeights}=await vite.ssrLoadModule('/src/osm/heights.ts'));
 ({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
});
after(async()=>{delete globalThis.window;await vite.close();});
test('building levels use 3 metres and explicit height takes precedence',()=>{
 assert.equal(computeHeights({'building:levels':'5'}).top,15);
 assert.equal(computeHeights({'building:levels':'5',height:'19'}).top,19);
 assert.equal(computeHeights({'building:levels':'5','building:min_level':'2'}).min,6);
});
test('way/1514595625: underground station is below ground despite explicit levels',()=>{
 const h=computeHeights({building:'train_station','building:levels':'1',layer:'-1',location:'underground'});
 assert.equal(h.min,-3);assert.equal(h.wallTop,0);assert.equal(h.top,0);
});
test('underground placement preserves volume, roof shape and already negative elevations',()=>{
 for(const tags of [{}, {height:'8'}, {'building:levels':'2','roof:shape':'gabled','roof:height':'2'},
   {height:'-2',min_height:'-8'}, {height:'0',min_height:'-6'}]){
  const normal=computeHeights(tags),below=computeHeights({...tags,location:'underground'});
  const shift=Math.max(0,normal.top);
  assert.equal(below.min,normal.min-shift);
  assert.equal(below.wallTop,normal.wallTop-shift);
  assert.equal(below.top,normal.top-shift);
  assert.equal(below.roofHeight,normal.roofHeight);
 }
 assert.equal(computeHeights({layer:'-1','building:levels':'1'}).top,3);
});
for(const defaults of [false,true])test(`underground volume stays below ground on map and in focus (defaults=${defaults})`,()=>{
 const layer=new BuildingsLayer('test');
 layer.setGraphics({defaultHeight:defaults,edges:false});
 const f={key:'way/1514595625',id:1514595625,type:'way',version:2,kind:'building',hasParts:false,
  tags:{building:'train_station','building:levels':'1',layer:'-1',location:'underground'},
  polygons:[{outer:[[37,55],[37.0001,55],[37.0001,55.0001],[37,55.0001]],inners:[]}]};
 layer.setGroup('tile',[f],[37,55]);
 layer.setFocus([f]);
 for(const name of ['tile','@focus']){
  const item=layer.groups.get(name).byKey.get(f.key);
  const z=Array.from(item.positions).filter((_,i)=>i%3===2);
  assert.equal(Math.min(...z),-3);assert.equal(Math.max(...z),0);
 }
});
for(const defaults of [false,true])test(`simple building without height follows the default height setting (defaults=${defaults})`,()=>{
 const layer=new BuildingsLayer('test');
 layer.setGraphics({defaultHeight:defaults,edges:false});
 const make=(id,tags)=>({key:`way/${id}`,id,type:'way',version:1,kind:'building',hasParts:false,tags:{building:'yes',...tags},polygons:[{outer:[[37,55],[37.0001,55],[37.0001,55.0001],[37,55.0001]],inners:[]}]});
 layer.setFocus([make(1,{'building:levels':'5'}),make(2,{})]);
 const group=[...layer.groups.values()].find(g=>g.byKey.has('way/1'));
 const top=id=>Math.max(...Array.from(group.byKey.get(`way/${id}`).positions).filter((_,i)=>i%3===2));
 assert.equal(top(1),15);
 if(defaults)assert.equal(top(2),computeHeights({building:'yes'}).top);
 else assert.ok(top(2)<.2);
});

test('way/651766391: explicit levels place an open roof at the level height',()=>{
 const h=computeHeights({building:'roof','building:levels':'1','roof:shape':'flat'});
 assert.equal(h.min,3);assert.equal(h.wallTop,3);assert.equal(h.top,3);
});

for(const kind of [{building:'roof'},{'building:part':'roof'}]){
 test(`${Object.keys(kind)[0]}: levels keep the roof open unless walls or slab thickness are explicit`,()=>{
  const tags={...kind,'building:levels':'1','roof:shape':'flat'};
  for(const wall of [undefined,'no','yes']){
   const h=computeHeights({...tags,...(wall===undefined?{}:{wall})});
   assert.equal(h.min,wall==='yes'?0:3);assert.equal(h.wallTop,3);assert.equal(h.top,3);
  }
  const slab=computeHeights({...tags,min_height:'2.8',height:'3'});
  assert.equal(slab.min,2.8);assert.equal(slab.top,3);
  const pitched=computeHeights({...tags,'roof:shape':'gabled','roof:height':'2'});
  assert.equal(pitched.min,3);assert.equal(pitched.wallTop,3);assert.equal(pitched.top,5);
 });
 for(const defaults of [false,true])test(`${Object.keys(kind)[0]}: rendered roof has no ground-reaching walls (defaults=${defaults})`,()=>{
  const layer=new BuildingsLayer('test');
  layer.setGraphics({defaultHeight:defaults,edges:false});
  const f={key:'way/651766391',id:651766391,type:'way',version:1,
   kind:kind.building?'building':'part',hasParts:false,
   tags:{...kind,'building:levels':'1','roof:shape':'flat'},
   polygons:[{outer:[[37,55],[37.0001,55],[37.0001,55.0001],[37,55.0001]],inners:[]}]};
  layer.setGroup('tile',[f],[37,55]);
  layer.setFocus([f]);
  for(const name of ['tile','@focus']){
   const item=layer.groups.get(name).byKey.get(f.key);
   const z=Array.from(item.positions).filter((_,i)=>i%3===2);
   assert.ok(z.length>0);
   assert.equal(Math.min(...z),3);
   // The renderer gives a flat roof without explicit thickness a 10 cm slab.
   assert.ok(Math.abs(Math.max(...z)-3.1)<1e-5);
  }
 });
}

for(const defaults of [false,true])test(`parts use the same heights on the map and in focus (defaults=${defaults})`,()=>{
 const layer=new BuildingsLayer('test');
 layer.setGraphics({defaultHeight:defaults,edges:false});
 const features=[{}, {height:'9'}, {'building:levels':'2'}].map((tags,i)=>({
  key:`way/${i+1}`,id:i+1,type:'way',version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',...tags},
  polygons:[{outer:[[37,55],[37.0001,55],[37.0001,55.0001],[37,55.0001]],inners:[]}]
 }));
 layer.setGroup('tile',features,[37,55]);
 const top=(group,key)=>Math.max(...Array.from(layer.groups.get(group).byKey.get(key).positions).filter((_,i)=>i%3===2));
 layer.setFocus(features);
 for(const [i,f] of features.entries()){
  const expected=[0,9,6][i];
  // Плоский след на карте имеет небольшой сдвиг над землёй.
  assert.ok(Math.abs(top('tile',f.key)-expected)<.2);
  assert.equal(top('@focus',f.key),expected);
 }
 layer.setFocus(undefined);
 assert.ok(top('tile','way/1')<.2);
});
