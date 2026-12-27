import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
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

  let ring = [[0, 0], [4, 0], [4, 4], [0, 4]];
  let open = false;
  const highlights = [];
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
    setShapeHighlight: (points) => highlights.push(points ? points.length : 0),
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
  shapeTool.isOpen = () => open;
  shapeTool.vertexTagged = () => false;
  shapeTool.multiObject = () => false;
  shapeTool.noInsert = () => false;
  shapeTool.previewFillet = (edge, points, options) => {
    if (points) previews.push({ edge, points, options });
  };
  shapeTool.commitFillet = (edge, points, options) => {
    commits.push({ edge, points, options });
    // Сессия синхронно зовёт refresh() внутри commit, когда старый угол уже исчез из геометрии.
    const previous = ring;
    ring = [[10, 10], [12, 10], [12, 12], [10, 12]];
    shapeTool.refresh();
    ring = previous;
    return { ...edge, chain: points };
  };
  const labels = () => [...container.querySelectorAll('label.tool-field')];
  const countInput = () => labels()[0]?.querySelector('input');
  const radiusInput = () => labels()[1]?.querySelector('input');
  const visibleLabels = () => labels().filter((label) => !label.hidden);
  const lastPreview = () => previews.at(-1);
  const input = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  // Угол (0,0): соседи (0,4) и (4,0); радиус по умолчанию 1 м.
  shapeTool.startFillet();
  const beforeHover = previews.length;
  const beforeHoverHighlights = highlights.length;
  shapeTool.move([100, 200]);
  check(previews.length === beforeHover, 'превью филе не должно появляться по наведению');
  check(visibleLabels().length === 0, 'поля показались до клика');
  check(highlights.slice(beforeHoverHighlights).every((n) => n === 0),
    'подсветка контура не должна появляться по наведению');
  const beforeClick = previews.length;
  check(shapeTool.click([100, 200]), 'клик по вершине не начал филе');
  await waitFor(() => previews.length > beforeClick && lastPreview()?.points.length === 7, 'авто-превью не появилось');
  check(labels().length === 2, 'поля радиуса и числа вершин не показаны');
  check(countInput().value === '' && countInput().placeholder === '3', 'авто-число вершин не 3');
  check(Number(radiusInput().value) === 1, 'стартовый радиус не 1 м');
  const radiusHandle = container.querySelector('.shape-fillet-center-handle');
  check(radiusHandle && !radiusHandle.hidden, 'у нового филе нет ручки радиуса');
  check(Number.parseFloat(radiusHandle.style.left) === 150 && Number.parseFloat(radiusHandle.style.top) === 150,
    'ручка нового филе не в центре скругления');
  const first = lastPreview();
  check(first.edge.chain.length === 3
    && first.edge.chain[0][0] === 0 && first.edge.chain[0][1] === 4
    && first.edge.chain[1][0] === 0 && first.edge.chain[1][1] === 0
    && first.edge.chain[2][0] === 4 && first.edge.chain[2][1] === 0, 'не та цепочка угла');
  check(first.options.tagIndex === undefined, 'у угла без тегов не должно быть tagIndex');

  // Ручное число вершин и возврат к авто.
  input(countInput(), '2');
  await waitFor(() => lastPreview()?.points.length === 6, 'ручное число вершин не применилось');
  check(lastPreview().options.tagIndex === undefined, 'tagIndex появился без тегов');
  input(countInput(), '');
  await waitFor(() => lastPreview()?.points.length === 7, 'очистка поля не вернула авто');

  // Ручной ввод радиуса.
  input(radiusInput(), '2.5');
  await waitFor(() => radiusInput().value === '2.50', 'ручной радиус не применился');
  check(lastPreview().points.length !== 7, 'превью не пересчиталось для нового радиуса');

  // Курсор: проекция на биссектрису (центр — под курсором), упоры в минимум и максимум.
  shapeTool.move([175, 125]);
  await waitFor(() => Math.abs(Number(radiusInput().value) - 1.5) < 0.011, 'курсор не задал радиус');
  check(Number.parseFloat(radiusHandle.style.left) === 175 && Number.parseFloat(radiusHandle.style.top) === 125,
    'ручка нового филе не следует за радиусом');
  const rect = container.getBoundingClientRect();
  radiusHandle.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, clientX: rect.left + 176, clientY: rect.top + 124, buttons: 0,
  }));
  check(Math.abs(shapeTool.fillet.radius - 1.52) < 1e-9, 'движение над ручкой нового филе потеряно');
  shapeTool.move([700, -200]);
  await waitFor(() => Math.abs(Number(radiusInput().value) - 3.97) < 0.011, 'радиус не остановился на максимуме');
  shapeTool.move([110, 190]);
  await waitFor(() => Math.abs(Number(radiusInput().value) - 0.2) < 0.011, 'радиус не уменьшился ниже 1 м');
  shapeTool.move([150, 150]);
  await waitFor(() => Number(radiusInput().value) === 1, 'радиус не вернулся к 1 м');

  // Клик по ручке применяет новое филе, как клик по карте; панель остаётся открытой.
  radiusHandle.click();
  check(commits.length === 1, 'клик по ручке не применил новое филе');
  check(commits[0].points.length === 7 && commits[0].options.tagIndex === undefined, 'применены не те точки');
  check(shapeTool.filleting && shapeTool.editingFillet, 'после применения потерялось состояние филе');
  check(visibleLabels().length === 2, 'поля скрылись после применения');
  check(highlights.at(-1) > 0, 'подсветка дуги пропала после применения');

  // После подтверждения радиус курсором уже не меняется, а число вершин можно править вручную.
  shapeTool.move([200, 300]);
  await wait(60);
  check(Number(radiusInput().value) === 1, 'курсор после применения изменил радиус');
  const beforeCountEdit = previews.length;
  input(countInput(), '2');
  await waitFor(() => previews.length > beforeCountEdit && lastPreview()?.points.length === 6,
    'число вершин не правится после применения');
  check(visibleLabels().length === 2, 'поля исчезли при правке после применения');
  check(shapeTool.click([200, 300]), 'клик по карте не применил правку числа вершин');
  check(commits.length === 2, 'правка после применения не применилась');
  check(commits[1].edge.chain.length === 7 && commits[1].points.length === 6,
    'повторное применение не заменило текущую цепочку');
  check(visibleLabels().length === 2, 'поля скрылись после повторного применения');

  // Маленький квадрат с тегами у угла: авто-число нечётное, ручное — ближайший по ходу узел.
  ring = [[0, 0], [1, 0], [1, 1], [0, 1]];
  shapeTool.vertexTagged = () => true;
  shapeTool.move([100, 200]);
  const beforeTagPreview = previews.length;
  check(shapeTool.click([100, 200]), 'второй угол не начал филе');
  await waitFor(() => previews.length > beforeTagPreview && lastPreview()?.points.length === 7,
    'авто-число с тегами не стало нечётным');
  check(countInput().placeholder === '3', 'авто-число с тегами не 3');
  check(lastPreview().options.tagIndex === 1, 'тег не встал на середину дуги');
  input(countInput(), '2');
  await waitFor(() => lastPreview()?.points.length === 6, 'ручное чётное число не применилось');
  check(lastPreview().options.tagIndex === 0, 'при чётном числе нужен первый по ходу узел');
  input(countInput(), '4');
  await waitFor(() => lastPreview()?.points.length === 8, 'ручное число 4 не применилось');
  check(lastPreview().options.tagIndex === 1, 'при 4 вершинах нужен первый по ходу центральный узел');
  input(countInput(), '');
  await waitFor(() => lastPreview()?.points.length === 7, 'авто-число с тегами не вернулось');
  check(lastPreview().options.tagIndex === 1, 'середина дуги потеряла тег');
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(commits.length === 3 && commits[2].options.tagIndex === 1, 'филе с тегами не применено');
  check(visibleLabels().length === 2, 'после применения с тегами поля должны остаться');

  // Конец линии и угол 180° — пояснение в строке состояния, без входа в режим радиуса.
  open = true;
  const before = hints.length;
  shapeTool.click([100, 200]);
  check(hints.length > before && /Конец линии|End of line/.test(hints.at(-1).hint) && hints.at(-1).error,
    'нет пояснения для конца линии');
  check(!shapeTool.editingFillet && labels().every((label) => label.hidden), 'конец линии открыл режим радиуса');
  open = false;
  ring = [[0, 0], [1, 0], [2, 0], [2, 2], [0, 2]];
  const before180 = hints.length;
  shapeTool.click([150, 200]);
  check(hints.length > before180 && /180/.test(hints.at(-1).hint) && hints.at(-1).error,
    'нет пояснения для угла 180°');
  check(!shapeTool.editingFillet && labels().every((label) => label.hidden), 'угол 180° открыл режим радиуса');

  shapeTool.stop();
  ring = [[0, 0], [40, 0], [40, 40], [0, 40]];
  open = false;
  shapeTool.startFillet();
  check(shapeTool.click([100, 200]), 'первичное филе не началось');
  check(shapeTool.key(new KeyboardEvent('keydown', { key: '1', cancelable: true })), 'цифра не обработана');
  check(document.activeElement === radiusInput() && radiusInput().value === '1', 'ввод не направлен в радиус');
  input(radiusInput(), '10');
  shapeTool.move([175, 125]);
  check(shapeTool.fillet.radius === 10, 'курсор изменил набранный радиус');
  const typedCommits = commits.length;
  await wait(450);
  check(commits.length === typedCommits, 'первичный ввод филе применился без подтверждения');
  radiusInput().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
  check(!shapeTool.fillet && shapeTool.filleting, 'пробел в поле должен отменить филе, сохранив инструмент');
  check(commits.length === typedCommits, 'отмена пробелом применила филе');
  check(shapeTool.click([100, 200]), 'повторное филе не началось');
  check(shapeTool.key(new KeyboardEvent('keydown', { key: ' ', code: 'Space' })), 'пробел без поля не обработан');
  check(!shapeTool.fillet && shapeTool.filleting, 'пробел при перетаскивании не равнозначен Esc');
  shapeTool.stop();

  return 'PASS: филе — без превью по наведению, подсветка при правке, поля после применения, ручное число вершин, теги, клик/Enter и пояснения для концов и 180°';
};

const profile = await mkdtemp(join(tmpdir(), 'fillet-tool-'));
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
