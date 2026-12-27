import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const { circleRing } = await import('/src/edit/shape-circle.ts');
  const check = (value, message) => { if (!value) throw Error(message); };
  const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (predicate, message) => {
    const until = performance.now() + 1500;
    while (performance.now() < until) {
      if (predicate()) return;
      await wait(10);
    }
    throw Error(message);
  };
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:800px;height:600px';
  document.body.append(container);

  const outer = [[-4, -4], [4, -4], [4, 4], [-4, 4]];
  const inner = circleRing([0, 0], 2, 8);
  const layer = {
    focusPolygons: (key) => key === 'w1' ? [{ outer, inners: [inner] }] : undefined,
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
  const moved = [];
  const shapeTool = new ShapeTool(layer, container, () => ['w1'], () => ({ min: 0, top: 0, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {},
    () => {});
  shapeTool.groundZ = () => 0;
  shapeTool.arcEnabled = () => true;
  shapeTool.isOpen = () => false;
  shapeTool.vertexTagged = () => false;
  shapeTool.multiObject = () => false;
  shapeTool.noInsert = () => false;
  shapeTool.moveInnerRing = (edge) => { moved.push(edge); };
  const labels = () => [...container.querySelectorAll('label.tool-field')];
  const visibleLabels = () => labels().filter((label) => !label.hidden);
  const countInput = () => labels()[0]?.querySelector('input');
  const radiusInput = () => labels()[2]?.querySelector('input');

  // Клик по окружности внутреннего кольца открывает редактор окружности (радиус + число вершин).
  shapeTool.startFillet();
  check(shapeTool.click([200, 200]), 'клик по окружности не открыл редактор');
  check(shapeTool.editingArc && !!shapeTool.arc.edge.circle, 'окружность не открылась как круг');
  check(Math.abs(shapeTool.arc.edge.circle.radius - 2) < 1e-9, 'не тот радиус окружности');
  check(labels().length === 3, 'поля окружности не созданы');
  check(visibleLabels().length === 2, 'у окружности должны быть видны число вершин и радиус');
  check(countInput().value === '8', 'число вершин окружности не 8');
  check(Math.abs(Number(radiusInput().value) - 2) < 1e-9, 'радиус окружности не 2');

  // У внутренней окружности есть ручка перемещения кольца; клик по ней двигает кольцо.
  const handle = container.querySelector('.shape-ring-handle');
  check(handle, 'нет ручки перемещения внутреннего кольца');
  handle.click();
  check(moved.length === 1 && !!moved[0].circle && moved[0].ring === 1, 'клик по ручке не позвал moveInnerRing');

  // Внешняя окружность: редактор радиуса есть, ручки перемещения нет.
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Escape' }));
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Escape' }));
  layer.focusPolygons = (key) => key === 'w1' ? [{ outer: circleRing([0, 0], 5, 8), inners: [] }] : undefined;
  shapeTool.startFillet();
  check(shapeTool.click([350, 200]), 'клик по внешней окружности не открыл редактор');
  check(shapeTool.editingArc && !!shapeTool.arc.edge.circle && shapeTool.arc.edge.ring === 0,
    'внешняя окружность не открылась как круг');
  check(!container.querySelector('.shape-ring-handle'), 'у внешней окружности не должно быть ручки перемещения');

  // Два клика: события над иконкой не доходят до карты, но радиус должен
  // обновляться на каждом маленьком движении, пока курсор ещё внутри ручки.
  const radiusHandle = container.querySelector('.shape-circle-radius-handle');
  const rect = container.getBoundingClientRect();
  radiusHandle.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rect.left + 350, clientY: rect.top + 200 }));
  for (let dx = 1; dx <= 5; dx++) {
    radiusHandle.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: rect.left + 350 + dx, clientY: rect.top + 200, buttons: 0,
    }));
    check(Math.abs(shapeTool.arc.sagitta - (5 + dx / 50)) < 1e-9,
      'радиус не обновился при движении над иконкой');
  }

  return 'PASS: окружности — в инструменте Arc/Fillet, редактор радиуса и ручка перемещения внутреннего кольца';
};

const profile = await mkdtemp(join(tmpdir(), 'fillet-circle-'));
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
