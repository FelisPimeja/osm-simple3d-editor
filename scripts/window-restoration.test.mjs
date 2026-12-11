import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';
import pc from 'polygon-clipping';

test('batch restoration joins shared wall groups while leaving door gaps open',async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null}});
 try{
  const {restoreWindowWalls,wallLocalPolygons}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
  const box=(x0,x1)=>[[x0,0],[x1,0],[x1,1],[x0,1],[x0,0]];
  const wall=(key,x0,x1)=>({key,kind:'wall',tags:{indoor:'wall'},levels:[1],polygons:[{outer:box(x0,x1),inners:[]}]});
  const walls=[wall('a',0,1),wall('b',2,3),wall('c',4,5),wall('d',6,7),wall('e',9,10)];
  const connector=key=>({key,kind:'wall',line:true,tags:{indoor:'wall'},levels:[1],polygons:[]});
  const connectors=['ab','cd','bc'].map(connector),jamb=connector('jamb');
  // Last window connects two groups that were restored independently before it.
  const bindings=[[0,1,1,2],[2,3,5,6],[1,2,3,4]].map(([a,b,x0,x1],i)=>({walls:[walls[a],walls[b]],gap:box(x0,x1),connector:connectors[i],jambLines:i===0?[jamb]:[]}));
  const all=[...walls,...connectors,jamb];
  const restored=restoreWindowWalls(all,bindings,p=>p,p=>p);
  assert.deepEqual(restored.map(f=>f.key),['a','e']);
  assert.deepEqual(pc.xor(wallLocalPolygons(restored[0],p=>p),[[box(0,7)]]),[]);
  assert.equal(restored[1],walls[4]); // Unfilled 7–9 gap is a door, not a window.
  assert.deepEqual(restoreWindowWalls(all,[],p=>p,p=>p),all);
  assert.equal(all.length,9);assert.equal(walls[0].polygons[0].outer[1][0],1);
 }finally{await vite.close();}
});

test('window placement commits wall changes without rebuilding doorway rooms; doors still do',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {runInNewContext}=await import('node:vm');
 const {transformWithOxc}=await import('vite');
 const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
 const commit=main.slice(main.indexOf('function commitSolidDoorEdits('),main.indexOf('function batchSolidDoorEdits('));
 const place=main.slice(main.indexOf('function placeSolidWallDoorImpl('),main.indexOf('/** Persist doorway recesses'));
 const source=(await transformWithOxc(commit+place,'main.ts')).code;
 for(const window of [true,false]){
  let synced=0,committed=0,renders=0;
  const ctx={timed:(_n,fn)=>fn(),shownIndoor:[],shownLevel:{n:1},nextNewId:-1,indoorCreated:new Map(),indoorEdited:new Set(),
   overpassLayer:{focusToLocal:p=>p,focusToLngLat:(...p)=>p},wallLocalPolygons:()=>[],nearestSolidFace:()=>({at:[1,0],face:[]}),
   editorDebug:{record:()=>{}},openingDoorWidth:()=>1,cutSolidWall:()=>({front:[[0,0],[1,0],[2,0]],pieces:[]}),
   rewriteSolidWalls:()=>({polygons:[]}),sharedNodes:()=>({nodeFor:()=>({id:42})}),
   isWindow:()=>window,syncDoorwayRooms:edits=>{synced++;return edits},normalizeSolidDoorEdits:e=>e,
   session:{editMany:()=>committed++},renderLevels:()=>renders++,selectIndoor:()=>{},buildingIndoorFor:()=>{},wall:{},tags:{level:'1'}};
  runInNewContext(source+'\nplaceSolidWallDoorImpl(wall,[1,0],tags);',ctx);
  assert.equal(synced,window?0:1);assert.equal(committed,1);assert.equal(renders,1);
 }
});
