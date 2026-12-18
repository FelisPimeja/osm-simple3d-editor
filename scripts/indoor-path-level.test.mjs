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

test('rooftop parking aisle takes its elevation from level and stays horizontal', () => {
 const tags = { highway: 'service', service: 'parking_aisle', location: 'roof', layer: '1', level: '1' };
 assert.equal(roads.roadLineKind(tags), 'indoor');
 assert.equal(roads.isIndoorRoad({ ...tags, indoor: 'no' }), false);
 const aisle = { id: 1, nodes: [1, 2, 3], coords: [[0, 0], [20, 0], [20, 20]], tags };
 const ramp = { id: 2, nodes: [4, 1], coords: [[-25, 0], [0, 0]], tags: { highway: 'service', incline: 'up' } };
 const { debug: { lines } } = buildRoadMesh([aisle, ramp], p => p, [], false, undefined, [], 0, true);
 const heights = [];
 for (let i = 0; i < lines.length; i += 10) if (lines[i + 6] === 0) heights.push(lines[i + 2], lines[i + 5]);
 assert.ok(heights.length);
 assert.ok(heights.every(z => z === 3));
});

test('parking aisle uses the building floor and draws only the surface on its roof', () => {
 const tags = { highway: 'service', service: 'parking_aisle', location: 'roof', layer: '1', level: '1' };
 const aisle = { id: 1, nodes: [1, 2], coords: [[0, 0], [20, 0]], tags };
 const building = { rings: [[[-5, -5], [25, -5], [25, 5], [-5, 5]]], min: 0, top: 5, surface: 5, floors: { 1: 5 } };
 const mesh = buildRoadMesh([aisle], p => p, [building], false, undefined, [], 0, true);
 const zs = Array.from(mesh.solid.positions).filter((_, i) => i % 3 === 2);
 assert.ok(zs.length);
 assert.ok(zs.every(z => Math.abs(z - 5.012) < 1e-5));
 assert.equal(mesh.debug.piers.length, 0);
});
test('indoor footway keeps its width at a wider service road junction', () => {
 const foot = { id: 1, nodes: [1, 2], coords: [[0, 0], [20, 0]], tags: { highway: 'footway', level: '1' } };
 const car = { id: 2, nodes: [2, 3], coords: [[20, 0], [40, 0]], tags: { highway: 'service', lanes: '2', level: '1' } };
 const { debug: { lines, ribbons } } = buildRoadMesh([foot, car], p => p, [], false, undefined, [], 0, true);
 let checked = 0;
 for (let i = 0; i < lines.length / 10; i++) {
  if (lines[i * 10 + 6] !== 0) continue;
  const r = i * 12;
  assert.equal(Math.abs(ribbons[r + 1] - ribbons[r + 10]), 2.5);
  assert.equal(Math.abs(ribbons[r + 4] - ribbons[r + 7]), 2.5);
  checked++;
 }
 assert.ok(checked);
});
