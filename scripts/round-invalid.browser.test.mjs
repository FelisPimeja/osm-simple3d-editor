import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const { circleRing } = await import('/src/edit/shape-circle.ts');
  const { filletPolyline } = await import('/src/edit/shape-fillet.ts');
  const check = (v, message) => { if (!v) throw Error(message); };
  const wait = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:800px;height:800px';
  document.body.append(container);
  let ring = [[0, 0], [8, 0], [8, 8], [0, 8]];
  let highlight, preview, handles, highlightInvalid, handlesInvalid, previewInvalid;
  let invalid = false;
  const project = (x, y, z) => [100 + x * 40, 650 - y * 40 - z * 20];
  const layer = {
    focusPolygons: () => [{ outer: ring, inners: [] }],
    focusProject: p => project(p.x, p.y, p.z),
    focusRay: point => ({ intersectPlane: (plane, out) => {
      const z = -plane.constant;
      return out.set((point[0] - 100) / 40, (650 - point[1] - z * 20) / 40, z);
    } }),
    focusRoofTop: () => [], snapAt: () => undefined,
    setHandles: (...args) => { handles = args[0]; handlesInvalid = args[6]; },
    setDrawPreview: (...args) => { preview = args[0]; previewInvalid = args[6]; },
    setShapeHighlight: (points, _closed, bad) => { highlight = points; highlightInvalid = bad; }, setMoveGuide: () => {},
  };
  const tool = new ShapeTool(layer, container, () => ['w1'], () => ({ min: 2, top: 12, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {}, () => {});
  tool.arcEnabled = () => true;
  tool.isOpen = () => false;
  tool.vertexTagged = () => false;
  tool.previewArc = () => invalid ? 'invalid geometry' : undefined;
  tool.previewFillet = () => invalid ? 'invalid geometry' : undefined;
  // Deliberately omit the display surface in callbacks: editing must retain it.
  tool.commitArc = (edge, points) => ({ key: edge.key, poly: edge.poly, ring: edge.ring, i: edge.i, chain: points, circle: edge.circle });
  tool.commitFillet = tool.commitArc;
  for (const top of [true, false]) {
    const z = top ? 12 : 2;
    tool.startFillet();
    check(handles.length === 8, 'missing upper/lower vertex handles');
    tool.move(project(4, 0, z));
    check(highlight?.every(p => p.z === z), 'edge hover is on wrong cap');
    tool.click(project(4, 0, z));
    check(tool.arc?.edge.arcTop === top, 'straight edge selected wrong cap');
    tool.move(project(4, -1, z));
    await wait();
    check(preview?.every(p => p.z === z), 'arc preview is on wrong cap');
    invalid = true;
    tool.queueArcPreview();
    await wait();
    check(highlightInvalid && handlesInvalid, 'invalid arc highlight/vertices did not turn red');
    check(container.querySelector('.shape-arc-handle.is-invalid'), 'invalid arc handle did not turn red');
    invalid = false;
    tool.queueArcPreview();
    await wait();
    check(!highlightInvalid && !handlesInvalid && !container.querySelector('.is-invalid'), 'valid arc did not restore violet');
    tool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
    check(tool.arc.edge.arcTop === top, 'arc commit lost cap');
    tool.stop();
    tool.startFillet();
    tool.click(project(0, 0, z));
    await wait();
    check(tool.fillet?.edge.arcTop === top, 'corner selected wrong cap');
    tool.move(project(0.5, 0.5, z));
    await wait();
    check(Math.abs(tool.fillet.radius - 0.5) < 1e-8, 'fillet cursor projected onto wrong plane');
    check(preview?.every(p => p.z === z), 'fillet preview is on wrong cap');
    invalid = true;
    tool.queueFilletPreview();
    await wait();
    check(highlightInvalid && handlesInvalid, 'invalid fillet highlight/vertices did not turn red');
    check(container.querySelector('.shape-fillet-center-handle.is-invalid'), 'invalid fillet handle did not turn red');
    invalid = false;
    tool.queueFilletPreview();
    await wait();
    check(!highlightInvalid && !handlesInvalid && !container.querySelector('.is-invalid'), 'valid fillet did not restore violet');
    tool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
    check(tool.fillet.edge.arcTop === top, 'fillet commit lost cap');
    tool.stop();
  }
  ring = circleRing([0, 0], 3, 12);
  tool.startFillet();
  tool.click(project(3, 0, 12));
  check(tool.arc?.edge.circle && tool.arc.edge.arcTop, 'upper circle not selected');
  tool.arc.locked = false;
  tool.arc.grab = 0;
  tool.move(project(3.5, 0, 12));
  await wait();
  check(Math.abs(tool.arc.sagitta - 3.5) < 1e-8, 'circle radius projected onto wrong plane');
  check(preview?.every(p => p.z === 12), 'circle preview is on wrong cap');
  invalid = true;
  tool.queueArcPreview();
  await wait();
  check(highlightInvalid && previewInvalid, 'invalid circle highlight/vertices did not turn red');
  check(container.querySelector('.shape-circle-radius-handle.is-invalid'), 'invalid circle handle did not turn red');
  invalid = false;
  tool.queueArcPreview();
  await wait();
  check(!highlightInvalid && !previewInvalid && !container.querySelector('.is-invalid'), 'valid circle did not restore violet');
  tool.stop();
  ring = [[0, 8], ...filletPolyline([0, 8], [0, 0], [8, 0], 2, 3).slice(1, -1), [8, 0]];
  tool.startFillet();
  const a = ring[2], b = ring[3];
  tool.click(project((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 12));
  check(tool.fillet?.edge.arcTop, 'existing upper fillet not selected');
  check(highlight?.every(p => p.z === 12), 'existing fillet highlighted on wrong cap');
  tool.stop();
  return 'PASS: invalid arc, fillet and circle turn red and restore violet, on both caps';
};

const profile = await mkdtemp(join(tmpdir(), 'round-invalid-'));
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
