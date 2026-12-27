import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const THREE = await import('/node_modules/three/build/three.module.js');
  const check = (v, message) => { if (!v) throw Error(message); };
  const wait = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const container = document.createElement('div');
  document.body.append(container);
  const ring = [[0, 0], [8, 0], [8, 8], [0, 8]];
  let candidate, options;
  let enabled = true, suspended = false;
  const project = p => [100 + p.x * 40, 650 - p.y * 40 - p.z * 20];
  const makeSnap = (kind, x, y, z = 2, along) => {
    const local = new THREE.Vector3(x, y, z);
    return { kind, key: 'w1', local, point: project(local), along, dist: 6, lngLat: {}, altitude: z };
  };
  const layer = {
    focusPolygons: () => [{ outer: ring, inners: [] }], focusProject: project,
    focusRay: point => ({ intersectPlane: (plane, out) => {
      const z = -plane.constant;
      return out.set((point[0] - 100) / 40, (650 - point[1] - z * 20) / 40, z);
    } }),
    focusRoofTop: () => [],
    snapAt: (_point, _filter, _radius, opts) => {
      options = opts;
      return enabled && !suspended && candidate && !opts.skip(candidate.local, candidate.key, candidate.kind) ? candidate : undefined;
    },
    setHandles: () => {}, setDrawPreview: () => {}, setShapeHighlight: () => {}, setMoveGuide: () => {},
  };
  const tool = new ShapeTool(layer, container, () => ['w1'], () => ({ min: 2, top: 12, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {}, () => {});
  tool.arcEnabled = () => true;
  tool.isOpen = () => false;
  tool.vertexTagged = () => false;
  tool.previewFillet = () => undefined;
  tool.previewArc = () => undefined;
  tool.startFillet();
  tool.click(project(new THREE.Vector3(0, 0, 2)));
  for (const kind of ['vertex', 'midpoint', 'center', 'shape', 'grid', 'perpendicular', 'edge', 'extension', 'corner', 'tracked', 'intersection', 'level']) {
    candidate = makeSnap(kind, 1.25, 1.25);
    tool.move(project(new THREE.Vector3(1.3, 1.3, 2)));
    check(Math.abs(tool.fillet.radius - 1.25) < 1e-8 && tool.snap.kind === kind, 'fillet lost standard snap: ' + kind);
    check(!!options.from, 'missing perpendicular reference point');
  }
  candidate = { ...makeSnap('center', 1.25, 6.75), filletRadius: 1.25 };
  tool.move(candidate.point);
  check(Math.abs(tool.fillet.radius - 1.25) < 1e-8, 'new fillet projected the centre instead of borrowing its radius');
  check(Math.abs(tool.filletCenter(tool.fillet)[0] - 1.25) < 1e-8,
    'borrowed radius did not align the new fillet centre');
  candidate = { ...makeSnap('center', 1.25, 6.75), filletRadius: 100 };
  tool.move(project(new THREE.Vector3(1.5, 1.5, 2)));
  check(!tool.snap && Math.abs(tool.fillet.radius - 1.5) < 1e-8,
    'unavailable borrowed radius produced a false snap');
  // The neighbouring fillet endpoint is at (1.25, 8). Its vertical guide
  // must give exactly r=1.25 even when the pointer lies a little off the bisector.
  candidate = makeSnap('tracking', 1.25, 1.4, 2, new THREE.Vector3(1.25, 8, 2));
  tool.move(project(new THREE.Vector3(1.3, 1.4, 2)));
  check(Math.abs(tool.fillet.radius - 1.25) < 1e-8, 'tracking projection lost exact neighbouring fillet alignment');
  check(Math.abs(tool.snap.local.x - 1.25) < 1e-8 && Math.abs(tool.snap.local.y - 1.25) < 1e-8,
    'tracking marker is not at constrained centre');
  check(options.skip(new THREE.Vector3(0, 0, 12), 'w1', 'vertex'), 'own corner not excluded');
  check(!options.skip(new THREE.Vector3(1.25, 8, 2), 'w1', 'vertex'), 'neighbouring fillet endpoint excluded');
  candidate = makeSnap('vertex', 1, 1);
  suspended = true;
  tool.move(project(new THREE.Vector3(1.5, 1.5, 2)));
  check(!tool.snap && Math.abs(tool.fillet.radius - 1.5) < 1e-8, 'Alt did not suspend fillet snapping');
  suspended = false;
  enabled = false;
  tool.move(project(new THREE.Vector3(1.6, 1.6, 2)));
  check(!tool.snap && Math.abs(tool.fillet.radius - 1.6) < 1e-8, 'disabled snapping still changed fillet');
  enabled = true;
  tool.fillet.applied = true;
  tool.fillet.adjusting = true;
  tool.fillet.grab = 0.3;
  tool.move(project(new THREE.Vector3(1.1, 1.1, 2)));
  check(Math.abs(tool.fillet.radius - 1) < 1e-8, 'fillet drag grab offset corrupted exact snap');
  candidate = { ...makeSnap('center', 1.25, 6.75), filletRadius: 1.25 };
  tool.move(candidate.point);
  check(Math.abs(tool.fillet.radius - 1.25) < 1e-8, 'edited fillet failed to borrow radius with drag offset');
  tool.stop();
  candidate = undefined;
  tool.startFillet();
  tool.click(project(new THREE.Vector3(4, 0, 12)));
  for (const kind of ['vertex', 'midpoint', 'center', 'grid', 'perpendicular', 'edge', 'extension', 'corner', 'tracked', 'intersection']) {
    candidate = makeSnap(kind, 4, -1.25, 12);
    tool.move(project(new THREE.Vector3(4, -1.3, 12)));
    check(Math.abs(tool.arc.sagitta + 1.25) < 1e-8 && tool.snap.kind === kind, 'upper arc lost snap: ' + kind);
  }
  candidate = makeSnap('tracking', 4.1, -1.25, 12, new THREE.Vector3(8, -1.25, 12));
  tool.move(project(new THREE.Vector3(4.1, -1.3, 12)));
  check(Math.abs(tool.arc.sagitta + 1.25) < 1e-8, 'arc guide alignment is inexact');
  check(Math.abs(tool.snap.local.x - 4) < 1e-8 && tool.snap.local.z === 12, 'arc snap marker is on wrong trajectory');
  candidate = { ...makeSnap('center', 4, -1.25, 12), filletRadius: 3 };
  tool.move(candidate.point);
  check(Math.abs(tool.arc.sagitta + 1.25) < 1e-8, 'arc unexpectedly borrowed fillet radius');
  tool.lockArc();
  check(!tool.snap, 'locked arc kept stale snap');
  tool.stop();
  check(!tool.snap, 'tool kept stale snap after stop');
  await wait();
  return 'PASS: shared fillet/arc snaps, exact neighbour alignment, upper cap, Alt, toggle, self exclusion and drag offset';
};

const profile = await mkdtemp(join(tmpdir(), 'round-snaps-'));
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
