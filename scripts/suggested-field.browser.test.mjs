import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
const run=async()=>{
 const {suggestedField,bindTagForms}=await import('/src/edit/tag-form.ts');
 const check=(v,m)=>{if(!v)throw Error(m)};
 const container=document.createElement('div');document.body.append(container);
 const changes=[];
 container.addEventListener('change',e=>changes.push(e.target.value));
 bindTagForms(container,()=>undefined);
 const field=()=>{
  container.innerHTML=suggestedField('<input data-indoor-tag="ref" data-suggest="0102" class="suggested" value="" placeholder="0102">','Next room');
  const input=container.querySelector('input');input.focus();return input;
 };
 let input=field();check(!input.value&&input.placeholder==='0102'&&changes.length===0,'Ghost suggestion does not apply itself');
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
 await new Promise(resolve=>setTimeout(resolve,10));
 check(input.value==='0102'&&changes.at(-1)==='0102','Tab accepts and commits');
 input=field();const count=changes.length;
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 check(input.value==='0102'&&changes.length===count+1,'Enter accepts once');
 check(document.activeElement!==input,'Enter leaves the field');
 input=field();container.querySelector('[data-accept-suggest]').click();
 check(input.value==='0102'&&changes.at(-1)==='0102','Button accepts');
 input=field();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));
 check(!input.value,'Shift+Tab does not accept');
 input.value='999';const before=changes.length;
 container.querySelector('[data-accept-suggest]').click();
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 check(input.value==='999'&&changes.length===before,'Manual value is not replaced');
 return 'PASS: shared suggested field, Tab/Enter/button acceptance, zero-padding and manual-value preservation';
};
const profile=await mkdtemp(join(tmpdir(),'suggested-field-'));
const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:0,ws:false},appType:'custom'});
let resolveResult,chrome,timer;
const result=new Promise(resolve=>{resolveResult=resolve});
vite.middlewares.use('/__result',(req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{resolveResult(body);res.end('ok')})});
vite.middlewares.use('/__test',(_req,res)=>{
 res.setHeader('Content-Type','text/html; charset=utf-8');
 res.end(`<body><script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script><script type="module">(${run.toString()})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}));</script>`);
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
