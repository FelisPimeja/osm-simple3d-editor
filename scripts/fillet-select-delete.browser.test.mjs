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
  const check = (value, message) => { if (!value) throw Error(message); };
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:800px;height:600px';
  document.body.append(container);

  const project = (p) => [100 + p[0] * 50, 200 - p[1] * 50];
  const midScreen = (a, b) => project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);

  const arcChain = arc.arcPolyline([0, 0], [8, 0], 1.5, 3);
  let ring = [[0, -2], ...arcChain, [8, -2]];
  const layer = {
    focusPolygons: (key) => key === 'w1' ? [{ outer: ring, inners: [] }] : undefined,
    focusProject: (p) => [100 + p.x * 50, 200 - p.y * 50],
    focusRay: (point) => {
      const x = (point[0] - 100) / 50, y = (200 - point[1]) / 50;
      return { intersectPlane: (_plane, out) => { out.set(x, y, 0); return out; } };
    },
    focusRoofTop: () => [],
    focusAxes: undefined,
    snapAt: () => undefined,
    setHandles: () => {},
    setDrawPreview: () => {},
    setShapeHighlight: () => {},
    setMoveGuide: () => {},
  };
  const commits = [];
  const shapeTool = new ShapeTool(layer, container, () => ['w1'], () => ({ min: 0, top: 0, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {}, () => {});
  shapeTool.groundZ = () => 0;
  shapeTool.arcEnabled = () => true;
  shapeTool.isOpen = () => false;
  shapeTool.vertexTagged = () => false;
  shapeTool.multiObject = () => false;
  shapeTool.noInsert = () => false;
  shapeTool.commitArc = (edge, points) => {
    commits.push({ kind: 'arc', edge, points });
    const next = arc.replaceArcChain(ring, edge.chain, points.slice(1, -1));
    if (next) ring = next;
    return { ...edge, chain: points };
  };
  shapeTool.commitFillet = (edge, points) => {
    commits.push({ kind: 'fillet', edge, points });
    const next = arc.replaceArcChain(ring, edge.chain, points.slice(1, -1));
    if (next) ring = next;
    return { ...edge, chain: points };
  };

  // Дуга: клик — выделение (без правки), Del — спрямление до отрезка между крайними точками.
  shapeTool.startFillet();
  const arcPoint = midScreen(arcChain[1], arcChain[2]);
  shapeTool.click(arcPoint);
  check(shapeTool.editingArc && shapeTool.arc?.locked === true, 'клик по дуге не выделил её (зафиксированную)');
  check(container.querySelector('.shape-arc-handle'), 'у выделенной дуги нет ручки угла');
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Delete' }));
  check(commits.length === 1 && commits[0].kind === 'arc', 'Del не спрямил дугу');
  check(commits[0].edge.chain.length === arcChain.length && commits[0].points.length === 2
    && commits[0].points[0][0] === arcChain[0][0] && commits[0].points[1][0] === arcChain[arcChain.length - 1][0],
    'спрямление не оставило прямой отрезок между крайними точками');

  // Филе: клик — выделение, Del — восстановление исходного угла.
  const filletChain = fillet.filletPolyline([0, 10], [0, 0], [12, 0], 3, 3).slice(1, -1);
  ring = [[0, 10], ...filletChain, [12, 0]];
  shapeTool.startFillet();
  const filletPoint = midScreen(filletChain[1], filletChain[2]);
  shapeTool.click(filletPoint);
  check(shapeTool.editingFillet && shapeTool.fillet?.adjusting === false, 'клик по филе не выделил его');
  check(container.querySelector('.shape-fillet-center-handle'), 'у выделенного филе нет ручки радиуса');
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Delete' }));
  check(commits.length === 2 && commits[1].kind === 'fillet', 'Del не восстановил угол филе');
  check(commits[1].points.length === 3
    && commits[1].points[1][0] === 0 && commits[1].points[1][1] === 0,
    'восстановление угла не вернуло исходную вершину (0,0)');

  ring = [[0, 10], ...filletChain, [12, 0]];
  shapeTool.startFillet();
  shapeTool.click(filletPoint);
  const radiusHandle = container.querySelector('.shape-fillet-center-handle');
  const rect = container.getBoundingClientRect();
  const center = project([3, 3]);
  radiusHandle.dispatchEvent(new MouseEvent('click', {
    bubbles: true, clientX: rect.left + center[0], clientY: rect.top + center[1],
  }));
  const initialRadius = shapeTool.fillet.radius;
  for (let dx = 1; dx <= 5; dx++) {
    radiusHandle.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: rect.left + center[0] + dx, clientY: rect.top + center[1], buttons: 0,
    }));
    check(Math.abs(shapeTool.fillet.radius - (initialRadius + dx / 100)) < 1e-9,
      'радиус филе не обновился при движении над иконкой');
  }
  radiusHandle.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, clientX: rect.left + center[0] - 250, clientY: rect.top + center[1], buttons: 0,
  }));
  check(Math.abs(shapeTool.fillet.radius - 0.5) < 1e-9, 'ручка не уменьшила радиус филе до 0,5 м');
  check(shapeTool.updateFilletPoints(shapeTool.fillet), 'филе радиусом 0,5 м не построилось');

  return 'PASS: выделение не включает правку; Del спрямляет дугу и восстанавливает угол филе';
};

const profile = await mkdtemp(join(tmpdir(), 'fillet-select-delete-'));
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
