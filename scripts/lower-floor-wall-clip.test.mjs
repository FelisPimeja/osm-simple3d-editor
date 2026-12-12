import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import {transformWithOxc} from 'vite';
import polygonClipping from 'polygon-clipping';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const code=(await transformWithOxc(main.slice(main.indexOf('function clipFloorToVoids'),main.indexOf('const coverBoxes =')),'main.ts')).code;
const rect=(x0,y0,x1,y1)=>({outer:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]],inners:[]});
for(const kind of ['wall','column','room','corridor','area'])test(`${kind}: solid lower-floor geometry stays under the atrium instead of showing through facade windows`,()=>{
 const it={kind,polygons:[rect(0,0,10,1),rect(0,8,10,9)]};
 const cover=[[rect(0,-1,2,2).outer]];
 const ctx={it,cover,polygonClipping};runInNewContext(code+'\nresult=clipFloorToVoids(it,cover);',ctx);
 const result=JSON.parse(JSON.stringify(ctx.result));assert.equal(result.polygons.length,1);
 assert.ok(result.polygons[0].outer.every(([x,y])=>x<=2&&y<=1));
 assert.equal(it.polygons.length,2,'source multipart geometry remains intact');
});
