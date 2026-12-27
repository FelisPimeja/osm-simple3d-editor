import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const arc = await import('/src/edit/shape-arc.ts');
  const fillet = await import('/src/edit/shape-fillet.ts');
  const { mergeContourRewrites } = await import('/src/edit/contour-batch.ts');
  const check = (v,m) => { if (!v) throw Error(m); };
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:1200px;height:1100px';
  document.body.append(container);
  const project = p => [100+p[0]*30,800-p[1]*30];
  const mid = c => project([(c[1][0]+c[2][0])/2,(c[1][1]+c[2][1])/2]);
  const ll = fillet.filletPolyline([0,20],[0,0],[20,0],3,3).slice(1,-1);
  const lr = fillet.filletPolyline([0,0],[20,0],[20,20],4,4).slice(1,-1);
  const ur = fillet.filletPolyline([20,0],[20,20],[0,20],3,3).slice(1,-1);
  const ul = fillet.filletPolyline([20,20],[0,20],[0,0],3,3).slice(1,-1);
  let ring = [...ll,...lr,...ur,...ul], commits=0, previews=[], highlights=[];
  const layer = {
    focusPolygons: () => [{outer:ring,inners:[]}],focusProject:p=>project([p.x,p.y]),
    setHandles(){},setShapeHighlight(){},setDrawPreview(){},setMoveGuide(){},
    setContourHighlights:curves=>{highlights=curves;},
  };
  const tool = new ShapeTool(layer,container,()=>['w1'],()=>({min:0,top:0,roof:0}),()=>new Set(),()=>{},()=>true,()=>{},()=>{});
  tool.arcEnabled=()=>true;tool.focusMembers=()=>['w1'];tool.vertexTagged=()=>false;
  tool.previewContours = jobs => { previews=jobs??[]; if(jobs?.some(j=>j.points.some(p=>!Number.isFinite(p[0]))))return 'invalid'; };
  tool.commitContours = jobs => {
    commits++;
    const base=ring.map((_,i)=>i), changes=[];let next=-1;
    const coords=new Map(base.map((id,i)=>[id,ring[i]]));
    for(const job of jobs){
      const chain=job.edge.chain.map((_,i)=>(job.edge.i+i)%ring.length);
      const fresh=job.points.slice(1,-1).map(p=>{const id=next--;coords.set(id,p);return id;});
      changes.push({ids:arc.replaceArcChain(base,chain,fresh),fresh:new Set(fresh)});
    }
    const merged=mergeContourRewrites(base,changes);check(merged,'batch merge failed');
    ring=merged.map(id=>coords.get(id));tool.refresh();return true;
  };
  tool.startFillet();
  tool.click(mid(ll));check(tool.editingFillet,'single fillet did not open');
  tool.click(mid(lr),true);
  check(tool.contourSelection.length===2,'Shift did not include existing selection');
  check(highlights.length===2,'not all selected fillets highlighted');
  const panel=container.querySelector('.contour-fields');
  const [radius,angle,count]=panel.querySelectorAll('input');
  check(radius.value==='' && radius.placeholder,'mixed radii not indicated');
  check(angle.parentElement.hidden,'angle must be hidden for fillets');
  check(!radius.closest('[hidden]'),'shared panel is hidden');
  radius.value='2';radius.dispatchEvent(new Event('input',{bubbles:true}));
  count.value='5';count.dispatchEvent(new Event('input',{bubbles:true}));
  check(previews.length===2,'both fillets not previewed');
  check(commits===0,'input auto-committed prematurely');
  check(previews.every(j=>j.points.length===9),'shared intermediate vertex count wrong');
  panel.querySelector('button').click();
  check(commits===1,'shared Apply must be a single callback');
  check(tool.contourSelection.length===2,'selection lost after vertex count changed');
  check(Number(radius.value)===2 && count.value==='5','applied values not retained');
  const fitted=tool.contourSelection.map(t=>arc.fitArcCircle(t.edge.chain).radius);
  check(fitted.every(r=>Math.abs(r-2)<1e-6),'radii did not both become 2');
  radius.value='100';radius.dispatchEvent(new Event('input',{bubbles:true}));
  check(panel.querySelector('button').disabled,'impossible radius allowed');
  check(highlights.every(h=>h.invalid),'invalid batch not red');
  panel.querySelector('button').click();check(commits===1,'invalid selection committed');
  tool.key(new KeyboardEvent('keydown',{key:'Escape'}));
  check(!tool.contourSelection.length && !previews.length && !highlights.length,'Escape did not clear selection and preview');
  // Two ordinary arcs: common angle; mixed arc/fillet hides the angle.
  const a=arc.arcPolyline([0,0],[8,0],1.2,3), b=arc.arcPolyline([8,10],[0,10],1.8,4);
  ring=[...a,[10,0],[10,10],...b,[-2,10],[-2,0]];
  tool.startFillet();tool.click(mid(a),true);tool.click(mid(b),true);
  check(tool.contourSelection.length===2 && !angle.parentElement.hidden,'angle unavailable for ordinary arcs');
  angle.value='90';angle.dispatchEvent(new Event('input',{bubbles:true}));
  check(previews.length===2 && previews.every(j=>Math.abs(arc.arcAngle(arc.detectArc(j.points),8)-Math.PI/2)<1e-6),'common arc angle not applied');
  tool.key(new KeyboardEvent('keydown',{key:'Escape'}));
  tool.click(mid(a),true);tool.click(mid(a),true);
  check(!tool.contourSelection.length,'Shift click failed to toggle selection off');
  tool.stop();
  return 'PASS: shared curve selection, mixed values, radius/count/angle preview, atomic Apply, invalid state and Escape';
};

const profile = await mkdtemp(join(tmpdir(), 'contour-multi-'));
const vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, ws: false }, appType: 'custom' });
let resolveResult, chrome, timer;
const result = new Promise((resolve) => { resolveResult = resolve; });
vite.middlewares.use('/__result', (req, res) => {
  let body = '';
  req.on('data', (c) => body += c);
  req.on('end', () => { resolveResult(body); res.end('ok'); });
});
vite.middlewares.use('/__test', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<body><script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script>
    <script type="module">(${run.toString()})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}));</script>`);
});
try {
  await vite.listen();
  const port = vite.httpServer.address().port;
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
      '--user-data-dir=' + profile, '--remote-debugging-port=0', `http://127.0.0.1:${port}/__test`], { stdio: 'ignore' });
  const output = await Promise.race([result, new Promise((resolve) => {
    timer = setTimeout(() => resolve('FAIL: browser test timeout'), 30000);
  })]);
  assert.match(output, /^PASS:/, output);
  console.log(output);
} finally {
  clearTimeout(timer);
  if (chrome) {
    chrome.kill();
    await new Promise((resolve) => chrome.once('exit', resolve));
  }
  await vite.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
