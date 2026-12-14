import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {transformWithOxc} from 'vite';

const source=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
const raw=source.slice(source.indexOf("document.addEventListener('paste', (e) => {"),source.indexOf('/** Видимость слоёв стиля'));
const handler=(await transformWithOxc(raw,'paste.ts')).code;
function paste(state={}) {
 const calls=[];
 const e={target:{closest:()=>false},clipboardData:{},defaultPrevented:!!state.handled,preventDefault(){this.defaultPrevented=true;}};
 const ctx={pointPick:false,windowGroup:undefined,doorPaste:undefined,entranceGroup:undefined,
   underlayFiles:()=>['image.png'],addUnderlays:files=>calls.push(files),...state,
   document:{addEventListener:(_,fn)=>fn(e)}};
 runInNewContext(handler,ctx);
 return {calls,e};
}
test('native image paste does not add an underlay while copied openings are being placed',()=>{
 for(const name of ['windowGroup','doorPaste','entranceGroup']){
  const {calls,e}=paste({pointPick:true,[name]:[{}]});
  assert.equal(calls.length,0);assert.equal(e.defaultPrevented,true);
 }
});
test('ordinary image paste still imports an underlay',()=>{
 assert.deepEqual(paste().calls,[['image.png']]);
});
test('an already handled paste is not imported a second time',()=>{
 const result=paste({handled:true});
 assert.equal(result.calls.length,0);
});
