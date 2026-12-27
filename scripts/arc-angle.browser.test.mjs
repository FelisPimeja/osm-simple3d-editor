import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const { arcPolyline } = await import('/src/edit/shape-arc.ts');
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

  const chain = arcPolyline([0, 0], [4, 0], 1, 3);
  const ring = [...chain, [4, 4], [0, 4]];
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
  const hints = [];
  const previews = [];
  const commits = [];
  const shapeTool = new ShapeTool(layer, container, () => ['w1'], () => ({ min: 0, top: 0, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {},
    (hint, error) => hints.push({ hint, error }));
  shapeTool.groundZ = () => 0;
  shapeTool.arcEnabled = () => true;
  shapeTool.isOpen = () => false;
  shapeTool.vertexTagged = () => false;
  shapeTool.multiObject = () => false;
  shapeTool.noInsert = () => false;
  shapeTool.previewArc = (edge, points) => { if (points) previews.push({ edge, points }); };
  shapeTool.commitArc = (edge, points) => {
    commits.push({ edge, points });
    return { ...edge, chain: points };
  };
  const labels = () => [...container.querySelectorAll('label.tool-field')];
  const visibleLabels = () => labels().filter((label) => !label.hidden);
  const countInput = () => labels()[0]?.querySelector('input');
  const angleInput = () => labels()[1]?.querySelector('input');
  const radiusInput = () => labels()[2]?.querySelector('input');
  const input = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  shapeTool.start();
  const edge = { key: 'w1', poly: 0, ring: 0, i: 0, chain };
  shapeTool.beginArc(edge, 1);
  check(labels().length === 3, 'поля дуги не созданы');
  check(visibleLabels().length === 2, 'для дуги должны быть видны число вершин и угол');
  check(countInput().value === '3', 'число вершин дуги не 3');
  check(angleInput().value === '106.26', 'угол дуги не 106.26°');
  check(angleInput().parentElement.hidden === false, 'поле угла скрыто у дуги');

  const before = previews.length;
  input(angleInput(), '60');
  await waitFor(() => previews.length > before, 'угол не пересчитал превью дуги');
  check(Math.abs(shapeTool.arc.sagitta - 2 * Math.tan(Math.PI / 12)) < 1e-9, 'угол 60° дал не ту стрелку');

  angleInput().blur();
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(commits.length === 1, 'Enter не применил дугу');
  check(commits[0].points.length === 5, 'применена не та дуга');
  check(angleInput().value === '60.00', 'после применения поле угла не обновилось');

  check(!shapeTool.key(new KeyboardEvent('keydown', { key: 'Shift' })), 'Shift без ручки перехвачен дугой');
  await wait();
  check(angleInput().value === '60.00', 'Shift при выборе изменил угол дуги');
  container.querySelector('.shape-arc-handle').click();
  check(shapeTool.key(new KeyboardEvent('keydown', { key: 'Shift' })), 'Shift при работе ручкой не обработан');
  await waitFor(() => angleInput().value === '180.00', 'полукруг не показал 180°');
  shapeTool.key(new KeyboardEvent('keyup', { key: 'Shift' }));
  await waitFor(() => angleInput().value === '60.00', 'отпускание Shift не сняло привязку');

  shapeTool.cancelArc();
  const negativeChain = arcPolyline([0, 0], [4, 0], -1, 3);
  shapeTool.beginArc({ key: 'w1', poly: 0, ring: 0, i: 0, chain: negativeChain }, -1);
  check(angleInput().value === '106.26', 'у дуги с другой стороны не тот угол');
  input(angleInput(), '60');
  check(shapeTool.arc.sagitta < 0 && Math.abs(shapeTool.arc.sagitta + 2 * Math.tan(Math.PI / 12)) < 1e-9,
    'ввод угла перевернул сторону изгиба');

  shapeTool.cancelArc();
  const circleEdge = { key: 'w1', poly: 0, ring: 0, i: 0, chain: circleRing([0, 0], 5, 8),
    circle: { center: [0, 0], radius: 5, phase: 0, direction: 1 } };
  shapeTool.beginArc(circleEdge, 5);
  check(visibleLabels().length === 2, 'у окружности лишние поля');
  check(angleInput().parentElement.hidden, 'у окружности должно быть скрыто поле угла');
  check(!radiusInput().parentElement.hidden, 'у окружности должно быть поле радиуса');

  shapeTool.cancelArc();
  shapeTool.beginArc({ ...edge, chain: [chain[0], chain.at(-1)] }, 0, [200, 200]);
  check(shapeTool.key(new KeyboardEvent('keydown', { key: '6', cancelable: true })), 'первая цифра не обработана');
  check(document.activeElement === angleInput() && angleInput().value === '6', 'ввод не направлен в угол');
  input(angleInput(), '60');
  const typedSagitta = shapeTool.arc.sagitta;
  shapeTool.move([200, 100]);
  check(shapeTool.arc.sagitta === typedSagitta, 'курсор изменил набранный угол');
  const typedCommits = commits.length;
  await wait(450);
  check(commits.length === typedCommits, 'первичный ввод применился без подтверждения');
  angleInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  check(commits.length === typedCommits + 1, 'Enter в поле не применил набранный угол');
  shapeTool.cancelArc();

  return 'PASS: дуга — поле угла, ручной ввод, полукруг, окружность без угла';
};

const profile = await mkdtemp(join(tmpdir(), 'arc-angle-'));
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
