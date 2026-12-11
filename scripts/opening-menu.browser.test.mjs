import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,transformWithOxc} from 'vite';
const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
const menuSource=(await transformWithOxc(main.slice(main.indexOf('let openingPreset:'),main.indexOf('/** Точка ближе стольких px')),'main.ts')).code;
const run=async()=>{
 const check=(v,m)=>{if(!v)throw Error(m)};
 document.body.innerHTML='<button data-tool="point"><svg></svg></button>';
 const pointBtn=document.querySelector('button');
 let shownLevel={},rectFlyout,pointPick=false,calls=[];
 const tr=s=>s,placeFlyout=()=>{};
 const closeRectFlyout=()=>{rectFlyout?.remove();rectFlyout=undefined};
 const stopPoint=()=>{pointPick=false};
 const startPoint=()=>{pointPick=true;calls.push('point')};
 const startAddOpening=kind=>{pointPick=true;calls.push(kind)};
 eval(window.menuSource);
 const arrow=pointBtn.querySelector('[data-opening-menu]');
 arrow.click();check(rectFlyout,'Menu opens');
 rectFlyout.querySelector('[data-opening="window"]').click();
 check(calls.join(',')==='window'&&pointPick&&!rectFlyout,'Window menu item starts placement exactly once');
 pointBtn.click();check(!pointPick,'Click stops current tool');
 pointBtn.click();check(calls.at(-1)==='window'&&pointPick,'Main button remembers window');
 arrow.click();rectFlyout.querySelector('[data-opening="door"]').click();check(calls.at(-1)==='door','Door uses same menu');
 arrow.click();rectFlyout.querySelector('[data-opening="point"]').click();check(calls.at(-1)==='point','Generic point remains available');
 return 'PASS: opening menu, window/door/point switching, main-button memory and tool toggling';
};
const profile=await mkdtemp(join(tmpdir(),'opening-menu-'));
const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:0,ws:false},appType:'custom'});
let resolveResult,chrome,timer;
const result=new Promise(resolve=>{resolveResult=resolve});
vite.middlewares.use('/__result',(req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{resolveResult(body);res.end('ok')})});
vite.middlewares.use('/__test',(_req,res)=>{
 res.setHeader('Content-Type','text/html; charset=utf-8');
 res.end(`<body><script>window.menuSource=${JSON.stringify(menuSource)};</script><script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script><script type="module">(${run.toString()})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}));</script>`);
});
try{
 await vite.listen();const port=vite.httpServer.address().port;
 chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
 ['--headless','--no-sandbox','--disable-gpu','--no-first-run','--disable-extensions','--user-data-dir='+profile,'--remote-debugging-port=0',`http://127.0.0.1:${port}/__test`],{stdio:'ignore'});
 const output=await Promise.race([result,new Promise(resolve=>{timer=setTimeout(()=>resolve('FAIL: browser test timeout'),30000)})]);
 assert.match(output,/^PASS:/,output);console.log(output);
}finally{
 clearTimeout(timer);if(chrome){chrome.kill();await new Promise(resolve=>chrome.once('exit',resolve))}
 await vite.close();await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
