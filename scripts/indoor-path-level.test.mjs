import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,roads,model,buildRoadMesh;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});roads=await vite.ssrLoadModule('/src/osm/roads.ts');model=await vite.ssrLoadModule('/src/osm/model.ts');({buildRoadMesh}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));});
after(async()=>{await vite?.close();});
test('level-only paths follow indoor classification and level rules',()=>{
 for(const highway of ['footway','path','pedestrian','steps','cycleway','corridor'])for(const level of ['0','1','-1','1;2']){
  const t={highway,level},inside={...t,indoor:'yes'};
  assert.equal(roads.isIndoorRoad(t),true);
  assert.equal(roads.roadLevel(t),roads.roadLevel(inside));
  assert.equal(roads.roadLineKind(t),'indoor');
  assert.equal(roads.roadAreaKind({...t,area:'yes'}),undefined);
 }
 assert.equal(roads.roadLevel({highway:'footway',level:'-1'}),-1);
 assert.equal(roads.isIndoorRoad({highway:'footway'}),false);
 assert.equal(roads.isIndoorRoad({highway:'footway',level:'1',indoor:'no'}),false);
 assert.equal(roads.isIndoorRoad({highway:'footway',level:'garbage'}),false);
});
test('stairs with level and no indoor are parsed like indoor stairs',()=>{
 const nodes=[{type:'node',id:1,lon:37,lat:55},{type:'node',id:2,lon:37.0001,lat:55}];
 const way={type:'way',id:3,nodes:[1,2],tags:{highway:'steps',level:'0;1'}};
 const plain=model.parseBuildings([...nodes,way]).indoor;
 const inside=model.parseBuildings([...nodes,{...way,tags:{...way.tags,indoor:'yes'}}]).indoor;
 assert.equal(plain.length,1);assert.equal(plain[0].stairs,true);assert.deepEqual(plain[0].levels,inside[0].levels);
});
test('level-only elevated path has identical geometry to explicitly indoor path',()=>{
 const w={id:1,nodes:[1,2],coords:[[0,0],[100,0]],tags:{highway:'footway',level:'1'}};
 const a=buildRoadMesh([w],p=>p,[],false,undefined,[],0,true);
 const b=buildRoadMesh([{...w,tags:{...w.tags,indoor:'yes'}}],p=>p,[],false,undefined,[],0,true);
 assert.deepEqual(a.solid.positions,b.solid.positions);assert.deepEqual(a.debug.piers,b.debug.piers);
 assert.equal(a.debug.piers.length,0);
});
test('single-level indoor paths stay horizontal up to shared inclined approaches',()=>{
 const flat={id:1,nodes:[1,2,3],coords:[[0,0],[20,0],[40,0]],tags:{highway:'footway',level:'1'}};
 const ramp={id:2,nodes:[3,4],coords:[[40,0],[60,0]],tags:{highway:'footway',incline:'down',level:'1;0'}};
 const mesh=buildRoadMesh([flat,ramp],p=>p,[],false,undefined,[],0,true),lines=mesh.debug.lines;
 let count=0;
 for(let i=0;i<lines.length;i+=10)if(lines[i+6]===0){assert.equal(lines[i+2],3);assert.equal(lines[i+5],3);count++;}
 assert.ok(count);
 for(let i=0;i<lines.length;i+=10)if(lines[i+6]===1&&lines[i]===40)assert.equal(lines[i+2],3);
});
