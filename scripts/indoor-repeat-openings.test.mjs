import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {createServer,transformWithOxc} from 'vite';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const code=(await transformWithOxc(main.slice(main.indexOf('function applyRepeat('),main.indexOf('/**\n * R / L / C / N на плане')),'main.ts')).code;
const selectionCode=(await transformWithOxc(main.slice(main.indexOf('function repeatSelection('),main.indexOf('/** «Повторять на этажах…»')),'main.ts')).code;
test('facade repeat selection resolves outline windows and entrances without a floor plan',()=>{
 const window={id:1,tags:{window:'yes',level:'2'}};
 const entrance={id:2,tags:{entrance:'yes'}};
 const ctx={focus:{},shownLevel:undefined,indoorSelection:[],buildingIndoor:()=>[],selectedEntrances:()=>[1,2],
  groupFeatures:()=>[{windows:[window],entrances:[entrance],polygons:[{outer:[[37,55],[38,55]],outerIds:[1,2],inners:[]}]}],
  withEntranceEdits:f=>f,session:{get:()=>undefined},parseLevels:s=>s===undefined?[]:[Number(s)]};
 const result=runInNewContext(selectionCode+'\nrepeatSelection();',ctx);
 assert.deepEqual(Array.from(result,f=>[f.key,Array.from(f.levels),Array.from(f.point)]),[['node/1',[2],[37,55]],['node/2',[0],[38,55]]]);
});
for(const mode of ['copies','repeat_on','level'])for(const kind of ['window','entrance'])test(`facade ${kind}: ${mode} works without shownLevel and retains selection`,()=>{
 const tags=kind==='window'?{window:'yes',level:'2'}:{entrance:'yes'};
 const base=kind==='window'?2:0;
 const f={key:'node/1',kind:'poi',point:[37,55],polygons:[],levels:[base],tags};
 let edits;const selected=[];
 const ctx={focus:{},shownLevel:undefined,selectedEntrances:()=>[1],selectEntrance:id=>selected.push(id),buildingIndoor:()=>[f],
  indoorKey:k=>k,parseLevels:s=>(s??'').split(';').filter(Boolean).map(Number),isWindow:()=>kind==='window',isOpening:()=>true,
  findSolidDoorBinding:()=>undefined,restoreWindowWalls:fs=>fs,normalizeSolidDoorEdits:e=>e,projectedOpeningIndoor:()=>[],solidDoorEdits:()=>undefined,
  overpassLayer:{focusToLocal:p=>p,focusToLngLat:(x,y)=>[x,y]},nextNewId:-100,session:{get:()=>undefined,editMany:e=>{edits=e}},
  indoorCreated:new Map(),indoorEdited:new Set(),indoorEditRev:0,trackIndoor:()=>{},renderLevels:()=>{},setStatus:()=>{},tr:s=>s,
  fs:[f],copies:[new Map()],checked:new Map([[base,true],[3,true],[4,true]]),mode};
 runInNewContext(code+'\napplyRepeat(fs,copies,checked,mode);',ctx);
 assert.deepEqual(selected,[1]);
 if(mode==='copies'){
  assert.deepEqual(Array.from(edits,e=>e.create.tags.level),['3','4']);
  assert.ok(edits.every(e=>e.create.tags[kind]==='yes'));
 }else if(mode==='repeat_on'){
  assert.equal(edits[0].tags.repeat_on,'3;4');
  assert.equal(edits[0].tags.level,tags.level);
 }else assert.equal(edits[0].tags.level,`${base};3;4`);
});
for(const withWindows of [true,false,'partial'])test(`Separate copies: wall with windows=${withWindows}`,async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null}});
 try{
  const {createIndoorArea}=await vite.ssrLoadModule('/src/edit/indoor-copy.ts');
  const {findSolidDoorBinding,restoreWindowWalls,wallLocalPolygons,normalizeSolidDoorEdits,projectedOpeningIndoor}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
  const {parseLevels}=await vite.ssrLoadModule('/src/osm/model.ts');
  const {indoor:all,basis:[o,x,y]}=JSON.parse(await readFile(new URL('./fixtures/repeat-wall-windows.json',import.meta.url),'utf8'));
  const local=p=>[(p[0]-o[0])/(x[0]-o[0]),(p[1]-o[1])/(y[1]-o[1])];
  const wall=all.find(f=>f.key==='relation/-867');const windows=all.filter(f=>f.tags.window&&f.point);
  assert.equal(windows.length,32);
  const selectedWindows=withWindows===true?windows:withWindows==='partial'?windows.slice(0,5):[];
  const fs=[wall,...selectedWindows],made=new Map();let edits;
  const ctx={focus:{},shownLevel:{n:1},buildingIndoor:()=>all,indoorKey:k=>k,parseLevels,
   createIndoorArea,findSolidDoorBinding,restoreWindowWalls,normalizeSolidDoorEdits,projectedOpeningIndoor,solidDoorEdits:()=>undefined,isWindow:f=>!!f.point&&!!f.tags.window,isOpening:f=>!!f.point&&!!(f.tags.window||f.tags.door),
   overpassLayer:{focusToLocal:local,focusToLngLat:(a,b)=>[o[0]+a*(x[0]-o[0]),o[1]+b*(y[1]-o[1])]},levelCopies:()=>new Map(),nextNewId:-10000,
   session:{get:k=>all.find(f=>f.key===k),editMany:e=>{edits=e}},
   indoorCreated:made,indoorEdited:new Set(),indoorEditRev:0,trackIndoor:()=>{},renderLevels:()=>{},selectIndoorMany:()=>{},
   buildingIndoorFor:k=>all.find(f=>f.key===k),setStatus:()=>{},tr:s=>s,fs,copies:fs.map(()=>new Map()),checked:new Map([[2,true],[3,true]])};
  runInNewContext(code+'\napplyRepeat(fs,copies,checked,"copies");',ctx);
  const result=[...made.values()];
  for(const n of [2,3]){
   const floor=result.filter(f=>f.levels.includes(n));const copiedWall=floor.find(f=>f.key.startsWith('relation/'));
   if(withWindows===true){
    assert.deepEqual(copiedWall.polygons.map(p=>p.outer),wall.polygons.map(p=>p.outer));
    assert.deepEqual(copiedWall.polygons.map(p=>p.inners),wall.polygons.map(p=>p.inners));
   }else{
    const pc=(await import('polygon-clipping')).default;
    const gaps=windows.filter(w=>!selectedWindows.includes(w)).flatMap(w=>{const b=findSolidDoorBinding(all,w,local);return b?[b.gap]:[]});
    const expected=pc.union(wallLocalPolygons(wall,local),...gaps.map(gap=>[[gap]]));
    const actual=wallLocalPolygons(copiedWall,local);
    const area=polys=>polys.reduce((sum,p)=>sum+p.reduce((a,r,i)=>a+(i?-1:1)*Math.abs(r.reduce((s,q,j)=>{const b=r[(j+1)%r.length];return s+q[0]*b[1]-b[0]*q[1]},0)/2),0),0);
    assert.ok(area(pc.xor(actual,expected))<1e-5,'fills omitted windows and leaves other gaps intact');
   }
   const copiedWindows=floor.filter(f=>f.tags.window);assert.equal(copiedWindows.length,selectedWindows.length);
   for(const w of copiedWindows){const source=windows.find(s=>JSON.stringify(s.point)===JSON.stringify(w.point));
    if(findSolidDoorBinding(all,source,local))assert.ok(findSolidDoorBinding(floor,w,local),`window ${w.key} has a connector and jambs`);assert.ok(!all.some(f=>f.key===w.key));}
   for(const p of copiedWall.polygons)for(const id of p.outerIds)assert.ok(id<=-10000);
  }
  assert.ok(edits.length>0);
 }finally{await vite.close();}
});

test('copying windows after a solid wall cuts each opening into the queued target geometry',async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null}});
 try{
  const helpers=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
  const {parseLevels}=await vite.ssrLoadModule('/src/osm/model.ts');
  const windows=[2,6].map((x,i)=>({key:`node/${10+i}`,kind:'poi',point:[x,0],polygons:[],levels:[1],tags:{window:'yes',level:'1','window:width':String(i?1.2:.8)}}));
  const wall={key:'relation/-200',kind:'wall',levels:[2],tags:{indoor:'wall',level:'2',type:'multipolygon'},polygons:[{outer:[[0,0],[10,0],[10,2],[0,2]],outerIds:[1,2,3,4],inners:[]}]};
  const all=[...windows,wall],created=new Map();let edits,cuts=0;
  const ctx={...helpers,parseLevels,focus:{},shownLevel:{n:1},buildingIndoor:()=>all,indoorKey:k=>k,
   isWindow:f=>!!f.point&&!!f.tags.window,isOpening:f=>!!f.point&&!!f.tags.window,
   overpassLayer:{focusToLocal:p=>p,focusToLngLat:(...p)=>p},levelCopies:()=>new Map(),nextNewId:-1000,
   indoorCreated:created,indoorEdited:new Set(),indoorEditRev:0,trackIndoor:()=>{},renderLevels:()=>{},selectIndoorMany:()=>{},
   session:{get:k=>all.find(f=>f.key===k),editMany:e=>{edits=e}},buildingIndoorFor:k=>all.find(f=>f.key===k),setStatus:()=>{},tr:s=>s,
   timed:(_name,fn)=>fn(),openingDoorWidth:t=>Number(t['window:width']),fs:windows,copies:windows.map(()=>new Map()),checked:new Map([[2,true]])};
  ctx.sharedNodes=features=>{
   const nodes=new Map();for(const f of features)for(const p of f.polygons)for(const [i,at]of p.outer.entries())if(p.outerIds?.[i]!==undefined)nodes.set(at.join(','),{p:at,id:p.outerIds[i]});
   return {nodeFor:p=>{let q=nodes.get(p.join(','));if(!q){q={p,id:ctx.nextNewId--};nodes.set(p.join(','),q);}return q;}};
  };
  // Keep the topology writer small; use the production cut, binding recovery,
  // queued projection, and normalization from the actual Repeat command.
  ctx.rewriteSolidWalls=(walls,pieces,out,_levels,queued)=>{
   cuts++;
   const projected=helpers.projectedOpeningIndoor(all,queued).filter(f=>f.levels.includes(2));
   const {nodeFor}=ctx.sharedNodes([...projected,...walls]);
   const polygons=pieces.map(poly=>{const rings=poly.map(r=>r.slice(0,-1).map(nodeFor));return {outer:rings[0].map(q=>q.p),outerIds:rings[0].map(q=>q.id),inners:rings.slice(1).map(r=>r.map(q=>q.p)),innerIds:rings.slice(1).map(r=>r.map(q=>q.id))};});
   const result={...walls[0],polygons};out.push({key:result.key,polygons});return result;
  };
  const solid=(await transformWithOxc(main.slice(main.indexOf('function solidDoorEdits('),main.indexOf('/** Поставить точку: новый узел')),'main.ts')).code;
  runInNewContext(solid+code+'\napplyRepeat(fs,copies,checked,"copies");',ctx);
  assert.equal(cuts,2);
  const projected=helpers.projectedOpeningIndoor(all,edits),targetWindows=projected.filter(f=>f.tags.window&&f.levels.includes(2));
  assert.equal(targetWindows.length,2);
  for(const w of targetWindows){const b=helpers.findSolidDoorBinding(projected,w,p=>p);assert.ok(b);assert.ok(b.walls.every(w=>w.levels.includes(2)));}
  assert.equal(edits.filter(e=>e.create?.tags.window).length,2,'node geometry updates fold into creation');
  assert.ok(!edits.some(e=>windows.some(w=>w.key===e.key)),'source windows remain untouched');
 }finally{await vite.close();}
});

test('Separate copies materializes repeat_on doors before clearing the source tag',()=>{
 const door={key:'node/14367496780',kind:'poi',point:[37,55],polygons:[],levels:[0,1,2,3,4],tags:{indoor:'door',door:'yes',level:'0',repeat_on:'1;2;3;4'}};
 let edits;
 const ctx={focus:{},shownLevel:{n:4},buildingIndoor:()=>[door],indoorKey:k=>k,parseLevels:s=>(s??'').split(';').filter(Boolean).map(Number),
  isWindow:()=>false,isOpening:f=>!!f.tags.door,findSolidDoorBinding:()=>undefined,restoreWindowWalls:fs=>fs,
  normalizeSolidDoorEdits:e=>e,projectedOpeningIndoor:()=>[],solidDoorEdits:()=>undefined,
  overpassLayer:{focusToLocal:p=>p,focusToLngLat:(x,y)=>[x,y]},nextNewId:-100,
  session:{get:()=>undefined,editMany:e=>{edits=e}},indoorCreated:new Map(),indoorEdited:new Set(),indoorEditRev:0,
  trackIndoor:()=>{},renderLevels:()=>{},selectIndoorMany:()=>{},buildingIndoorFor:()=>door,setStatus:()=>{},tr:s=>s,
  fs:[door],copies:[new Map()],checked:new Map([[0,true],[1,true],[2,true],[3,true],[4,true]])};
 runInNewContext(code+"\napplyRepeat(fs,copies,checked,'copies');",ctx);
 const created=edits.filter(e=>e.create);
 assert.deepEqual(Array.from(created,e=>e.create.tags.level),['1','2','3','4']);
 assert.equal(new Set(created.map(e=>e.key)).size,4);
 assert.ok(created.every(e=>!('repeat_on' in e.create.tags)&&e.create.tags.door==='yes'));
 assert.equal(edits.find(e=>e.key===door.key).tags.level,'0');
 assert.equal(edits.find(e=>e.key===door.key).tags.repeat_on,undefined);
});
