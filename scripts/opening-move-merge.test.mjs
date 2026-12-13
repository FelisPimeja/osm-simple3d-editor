import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {createServer,transformWithOxc} from 'vite';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const start=main.indexOf('  const moved = normalizeSolidDoorEdits([...edits, ...doorEdits]);');
const code=(await transformWithOxc(main.slice(start,main.indexOf('  setStatus(',start)),'main.ts')).code;
for(const window of [true,false])test(`${window?'window':'door'} move retains recut connector and current dimensions`,async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null}});
 try{
  const {normalizeSolidDoorEdits}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
  for(const width of ['0.6','1.2']){
   const tags=window?{window:'yes','window:width':width,level:'4'}:{door:'yes',width,level:'4'};
   const facade={ids:[1,3],coords:[[0,0],[2,0]]};
   const recut={ids:[1,20,3],coords:[[0,0],[1,0],[2,0]]};
   let result;
   const ctx={normalizeSolidDoorEdits,edits:[{key:'way/-10',line:facade},{key:'node/20',tags}],
    doorEdits:[{key:'way/-10',line:recut,polygons:[{outer:recut.coords,outerIds:recut.ids,inners:[]}]},{key:'node/20',polygons:[{outer:[[1,0]],outerIds:[20],inners:[]}],tags}],
    d:{id:20,windowTags:window?{...tags,'window:breast':'1.1'}:undefined},session:{editMany:edits=>{result=edits}}};
   runInNewContext(code,ctx);
   assert.deepEqual(result.find(e=>e.key==='way/-10').line.ids,[1,20,3]);
   assert.equal(result.find(e=>e.key==='node/20').tags[window?'window:width':'width'],width);
   if(window)assert.equal(result.find(e=>e.key==='node/20').tags['window:breast'],'1.1');
  }
 }finally{await vite.close();}
});

for(const kind of ['window','door'])test(`Move tool: ${kind} recut overrides facade connector removal`,async()=>{
 const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null}});
 try{
  const {normalizeSolidDoorEdits}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
  const source=main.match(/session\.editMany\(normalizeSolidDoorEdits\(\[\.\.\.outline, \.\.\.indoorPart\]\)\);/)[0];
  let result;
  const ctx={normalizeSolidDoorEdits,outline:[{key:'way/-2668',line:{ids:[1,3],coords:[[0,0],[2,0]]}}],
   indoorPart:[{key:'way/-2668',line:{ids:[1,20,3],coords:[[0,0],[1,0],[2,0]]}},{key:'node/20',tags:{[kind]:'yes'},polygons:[{outer:[[1,0]],outerIds:[20],inners:[]}]}],
   session:{editMany:edits=>{result=edits}}};
  runInNewContext(source,ctx);
  assert.deepEqual(result.find(e=>e.key==='way/-2668').line.ids,[1,20,3]);
 }finally{await vite.close();}
});
