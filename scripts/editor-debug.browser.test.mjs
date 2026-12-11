import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, transformWithOxc } from 'vite';
const run = async () => {
  const check = (v, message) => { if (!v) throw Error(message); };
  const canvas = document.createElement('div'); canvas.style.cssText = 'width:800px;height:600px'; document.body.append(canvas);
  let geometry = [[0,0],[4,0],[4,4],[0,4]], revision = 0;
  const tool = { state: 'off', pts: [], snap: undefined,
    begin() { this.state = 'draw'; },
    pointAt(point) { this.snap = { key: 'way/42', kind: 'edge', local: {x:point[0],y:point[1],z:0} }; return point; },
    click(point) { this.pts.push(this.pointAt(point)); return this.commit(this.pts); },
    commit(points) { if (points.length < 2) return 'does not cross'; geometry = [...geometry, points[0]]; revision++; return undefined; },
    key(e) { if (e.key === 'Escape') this.state = 'off'; return true; } };
  installEditorDebug({ tools: { draw: tool }, canvas, section: el => document.body.append(el),
    state: () => ({ level: 1 }), revision: () => String(revision), snapshot: () => ({ geometry, revision }) });
  const toggle = document.querySelector('[data-debug-log] input');
  check(!toggle.checked, 'Recording is opt-in');
  toggle.click(); tool.begin();
  canvas.addEventListener('click', () => tool.click([10,20]));
  canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 20 }));
  await Promise.resolve();
  canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 30, clientY: 40 }));
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  await Promise.resolve();
  const field = document.createElement('input'); field.type = 'password'; document.body.append(field);
  field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'S' }));
  await Promise.resolve();
  const log = window.osmEditorDebug.get();
  check(log.events.some(e => e.type === 'input.click'), 'Mouse inputs captured');
  check(log.events.some(e => e.type === 'input.keydown' && e.data.input.key === 'Escape'), 'Shortcut captured');
  check(!log.events.some(e => e.type === 'input.keydown' && e.data.input.key === 'S'), 'Password typing excluded');
  check(log.events.some(e => e.type === 'tool.draw.commit.result' && e.data.result === 'does not cross'), 'Silent refusal captured');
  check(log.events.some(e => e.type === 'tool.draw.pointAt.result' && e.data.state.snap.key === 'way/42'), 'Exact snap captured');
  check(log.events.find(e => e.type === 'checkpoint').data.scene.geometry.length === 4, 'Pre-edit geometry frozen');
  window.osmEditorDebug.stop();
  const saved = new InteractionRecorder(sessionStorage);
  check(saved.snapshot().events.length > 10 && !saved.enabled, 'Storage round trip');
  document.querySelectorAll('[data-debug-log] button')[1].click();
  check(window.osmEditorDebug.get().events.length === 0, 'Clear log');
  return 'PASS: recording controls, pointer/key events, exact tool results/snaps, scene snapshots, session storage';
};
const profile = await mkdtemp(join(tmpdir(), 'editor-debug-'));
const vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, ws: false }, appType: 'custom' });
const code = [];
for (const file of ['interaction-log.ts', 'editor-debug.ts']) {
  const src = await readFile(new URL('../src/debug/' + file, import.meta.url), 'utf8');
  const compiled = (await transformWithOxc(src, file)).code.replace(/^import .*;\s*$/gm, '').replace(/export /g, '');
  code.push(compiled);
}
let resolveResult, chrome, timer;
const result = new Promise(resolve => { resolveResult = resolve; });
vite.middlewares.use('/__result', (req,res) => { let body=''; req.on('data', c => body += c); req.on('end', () => { resolveResult(body); res.end('ok'); }); });
vite.middlewares.use('/__test', (_req,res) => {
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<body><script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script><script type="module">const tr=(s,p={})=>s.replace(/\\{(\\w+)\\}/g,(_,k)=>String(p[k]));${code.join('\n')}\n(${run.toString()})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}));</script>`);
});
try {
  await vite.listen(); const port = vite.httpServer.address().port;
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless','--no-sandbox','--disable-gpu','--no-first-run','--disable-extensions','--user-data-dir='+profile,'--remote-debugging-port=0',`http://127.0.0.1:${port}/__test`], { stdio:'ignore' });
  const output = await Promise.race([result,new Promise(resolve => { timer = setTimeout(()=>resolve('FAIL: browser test timeout'),20000); })]);
  assert.match(output,/^PASS:/,output); console.log(output);
} finally {
  clearTimeout(timer);
  if (chrome) { chrome.kill(); await new Promise(resolve => chrome.once('exit',resolve)); }
  await vite.close(); await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
