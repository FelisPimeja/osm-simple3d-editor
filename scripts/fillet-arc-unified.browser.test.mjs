import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const { arcPolyline } = await import('/src/edit/shape-arc.ts');
  const { filletPolyline } = await import('/src/edit/shape-fillet.ts');
  const check = (value, message) => { if (!value) throw Error(message); };
  const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:800px;height:600px';
  document.body.append(container);

  let ring = [[0, 0], [8, 0], [8, 8], [0, 8]];
  let selection = ['w1'];
  const extraParts = new Map();
  const project = (p) => [100 + p[0] * 50, 200 - p[1] * 50];
  const midScreen = (a, b) => project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  const highlights = [];
  const handleCalls = [];
  const layer = {
    focusPolygons: (key) => {
      const part = key === 'w1' ? ring : extraParts.get(key);
      return part ? [{ outer: part, inners: [] }] : undefined;
    },
    focusProject: (p) => [100 + p.x * 50, 200 - p.y * 50],
    focusRay: (point) => {
      const x = (point[0] - 100) / 50, y = (200 - point[1]) / 50;
      return { intersectPlane: (_plane, out) => { out.set(x, y, 0); return out; } };
    },
    focusRoofTop: () => [],
    focusAxes: undefined,
    snapAt: () => undefined,
    setHandles: (...args) => handleCalls.push(args),
    setDrawPreview: () => {},
    setShapeHighlight: (points) => highlights.push(points ? points.length : 0),
    setMoveGuide: () => {},
  };
  const hints = [];
  const arcPreviews = [];
  const filletPreviews = [];
  const filletCommits = [];
  const shapeTool = new ShapeTool(layer, container, () => selection, () => ({ min: 0, top: 0, roof: 0 }),
    () => new Set(), () => undefined, () => true, () => {},
    (hint, error) => hints.push({ hint, error }));
  shapeTool.groundZ = () => 0;
  shapeTool.arcEnabled = () => true;
  shapeTool.isOpen = () => false;
  shapeTool.vertexTagged = () => false;
  shapeTool.multiObject = () => false;
  shapeTool.noInsert = () => false;
  shapeTool.focusMembers = () => ['w1', ...extraParts.keys()];
  shapeTool.selectPart = (key) => {
    if (selection.includes(key)) return;
    selection = [key];
    shapeTool.refresh();
  };
  shapeTool.previewArc = (edge, points) => { if (points) arcPreviews.push({ edge, points }); };
  shapeTool.commitArc = (edge, points) => ({ ...edge, chain: points });
  shapeTool.previewFillet = (edge, points) => { if (points) filletPreviews.push({ edge, points }); };
  shapeTool.commitFillet = (edge, points, options) => {
    filletCommits.push({ edge, points, options });
    return { ...edge, chain: points };
  };
  const labels = () => [...container.querySelectorAll('label.tool-field')];
  const visibleLabels = () => labels().filter((label) => !label.hidden && label.offsetParent !== null);
  const visibleInput = (re) => visibleLabels().find((label) => re.test(label.textContent.trim()))?.querySelector('input');
  const escape = () => shapeTool.key(new KeyboardEvent('keydown', { key: 'Escape' }));

  // Прямое ребро квадрата: наведение подсвечивает его, клик открывает создание дуги.
  shapeTool.startFillet();
  shapeTool.move(project([0.04, 0]));
  check(shapeTool.filletEdgeHover === undefined && shapeTool.hover?.index !== undefined,
    'в зоне вершины должна выбираться вершина');
  shapeTool.move(project([0.12, 0]));
  check(shapeTool.filletEdgeHover?.kind === 'straight', 'ребро не подсвечивается рядом с вершиной');
  shapeTool.move(project([0, 0]));
  check(shapeTool.filletEdgeHover === undefined && shapeTool.hover?.index !== undefined,
    'в самой вершине цель должна оставаться вершиной');
  const straightPoint = project([4, 0]);
  shapeTool.move(straightPoint);
  check(shapeTool.filletEdgeHover?.kind === 'straight', 'прямое ребро не распознано');
  check(highlights.at(-1) === 2, 'прямое ребро не подсвечено');
  check(visibleLabels().length === 0, 'поля показались до клика по ребру');
  check(shapeTool.click(straightPoint), 'клик по прямому ребру не открыл дугу');
  check(shapeTool.editingArc && !shapeTool.editingFillet, 'прямое ребро открыло не редактор дуги');
  check(visibleLabels().length === 2, 'у дуги должны быть два поля');
  check(visibleInput(/Angle|Угол/), 'у дуги нет поля угла');
  check(!visibleInput(/Radius|Радиус/), 'у дуги не должно быть радиуса');
  check(container.querySelector('.shape-arc-handle'), 'у дуги нет ручки');
  check(shapeTool.arc?.edge.chain.length === 2, 'прямое ребро должно начать дугу из двух концов');
  shapeTool.move([300, 150]);
  check(Math.abs(shapeTool.arc.sagitta - 1) < 1e-6, 'новая дуга не тянется за курсором');
  escape();
  check(!shapeTool.editingArc, 'Escape не закрыл дугу');

  // Обычная дуга: распознаётся как дуга, а не филе.
  const genericChain = arcPolyline([0, 0], [8, 0], 1.5, 3);
  ring = [[0, -2], ...genericChain, [8, -2]];
  shapeTool.startFillet();
  const arcDim = handleCalls.at(-1)?.[5] ?? [];
  check(arcDim.length === genericChain.length - 2 && arcDim.every((i) => i > 1 && i < genericChain.length),
    'промежуточные вершины дуги не приглушены в ручках');
  const genericPoint = midScreen(genericChain[1], genericChain[2]);
  shapeTool.move(project(genericChain[2]));
  check(shapeTool.filletEdgeHover?.kind === 'arc' && shapeTool.hover === undefined,
    'промежуточная вершина распознанной дуги должна выбирать дугу');
  shapeTool.click(project(genericChain[2]));
  check(shapeTool.editingArc && !shapeTool.editingFillet, 'клик по промежуточной вершине дуги открыл не дугу');
  escape();
  for (let k = 0; k + 1 < genericChain.length; k++) {
    shapeTool.move(midScreen(genericChain[k], genericChain[k + 1]));
    check(shapeTool.filletEdgeHover?.kind === 'arc', `дуга не ловится на сегменте ${k}`);
  }
  const genericEnd = project(genericChain[0]);
  shapeTool.move(genericEnd);
  check(shapeTool.filletEdgeHover === undefined && shapeTool.hover?.index !== undefined,
    'концевая вершина дуги не выбирается как вершина');
  shapeTool.click(genericEnd);
  check(shapeTool.editingFillet && !shapeTool.editingArc && shapeTool.fillet?.applied === false,
    'клик по концевой вершине дуги не включил режим филе');
  escape();
  shapeTool.move(genericPoint);
  check(shapeTool.filletEdgeHover?.kind === 'arc', 'обычная дуга не распознана как дуга');
  check(highlights.at(-1) === genericChain.length, 'обычная дуга подсвечена не полностью');
  check(shapeTool.click(genericPoint), 'клик по дуге не выделил её');
  check(shapeTool.editingArc && !shapeTool.editingFillet, 'дуга не выделилась');
  check(visibleLabels().length === 2 && visibleInput(/Angle|Угол/) && !visibleInput(/Radius|Радиус/),
    'у выделенной дуги должны быть угол и число вершин');
  check(shapeTool.arc?.locked === true, 'выделенная дуга не зафиксирована');
  const arcHandle = container.querySelector('.shape-arc-handle');
  check(arcHandle, 'у дуги нет ручки изменения угла');
  arcHandle.click();
  check(shapeTool.arc?.locked === false, 'клик по ручке не включил правку угла');
  const genericSagitta = shapeTool.arc.sagitta;
  shapeTool.move(project([4, 2]));
  shapeTool.move(project([4, 3]));
  check(Math.abs(shapeTool.arc.sagitta - genericSagitta) > 1e-6, 'курсор не меняет угол распознанной дуги');
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(shapeTool.arc?.locked === true, 'второй клик/Enter не завершил редактирование дуги');
  check(visibleLabels().length === 2, 'после завершения дуги поля должны остаться');
  const arcSwitchPoint = project([4, -2]);
  shapeTool.move(arcSwitchPoint);
  check(shapeTool.filletEdgeHover?.kind === 'straight', 'после завершения дуги не подсвечивается другое ребро');
  shapeTool.click(arcSwitchPoint);
  check(shapeTool.editingArc && shapeTool.arc?.edge.chain.length === 2,
    'клик по другому ребру после завершения дуги не переключил редактор');
  escape();
  check(!shapeTool.editingArc, 'Escape не закрыл обычную дугу');

  // Филе: распознаётся отдельно, подсвечивается с касательными сторонами и открывается без угла.
  const filletChain = filletPolyline([0, 10], [0, 0], [12, 0], 3, 3).slice(1, -1);
  ring = [[0, 10], ...filletChain, [12, 0]];
  shapeTool.startFillet();
  const filletDim = handleCalls.at(-1)?.[5] ?? [];
  check(filletDim.length === filletChain.length - 2 && filletDim.every((i) => i > 1 && i < filletChain.length),
    'промежуточные вершины филе не приглушены в ручках');
  const filletEnd = project(filletChain[0]);
  shapeTool.move(filletEnd);
  check(shapeTool.filletEdgeHover === undefined && shapeTool.hover?.index !== undefined,
    'концевая вершина филе не выбирается как вершина');
  const before180 = hints.length;
  shapeTool.click(filletEnd);
  check(!shapeTool.editingFillet && !shapeTool.editingArc && /180/.test(hints.at(-1).hint) && hints.at(-1).error,
    'точка касания филе должна быть гладкой (180°), без нового филе');
  const filletPoint = midScreen(filletChain[1], filletChain[2]);
  shapeTool.move(filletPoint);
  check(shapeTool.filletEdgeHover?.kind === 'fillet', 'филе не распознано как филе');
  check(highlights.at(-1) === filletChain.length, 'филе должно подсвечиваться без соседних сторон');
  check(visibleLabels().length === 0, 'поля показались до клика по филе');
  check(shapeTool.click(filletPoint), 'клик по филе не выделил его');
  check(shapeTool.editingFillet && !shapeTool.editingArc, 'филе не выделилось');
  const filletLabels = visibleLabels().map((label) => label.textContent.trim());
  check(filletLabels.length === 2, 'у филе должно быть два поля');
  check(!filletLabels.some((text) => /Angle|Угол/.test(text)), 'у филе не должно быть угла');
  check(filletLabels.some((text) => /Vertices|Число вершин/.test(text)), 'у филе нет числа вершин');
  check(filletLabels.some((text) => /Radius|Радиус/.test(text)), 'у филе нет радиуса');
  check(visibleInput(/Vertices|Число вершин/)?.value === '3', 'у филе не 3 вершины');
  check(Math.abs(shapeTool.fillet?.radius - 3) < 1e-9, 'у филе не восстановлен радиус');
  check(shapeTool.fillet?.corner[0] === 0 && shapeTool.fillet?.corner[1] === 0, 'у филе не восстановлен исходный угол');
  check(shapeTool.fillet?.edge.chain.length === filletChain.length + 2, 'в филе не вся цепочка с точками касания');
  check(shapeTool.fillet?.adjusting === false, 'выделенное филе не должно сразу включать режим курсора');
  const filletCenter = container.querySelector('.shape-fillet-center-handle');
  check(filletCenter, 'у филе нет ручки изменения радиуса');
  filletCenter.click();
  check(shapeTool.fillet?.adjusting === true, 'клик по ручке не включил режим изменения радиуса');
  shapeTool.move(project([2, 2]));
  check(shapeTool.fillet && Math.abs(shapeTool.fillet.radius - 3) > 1e-6, 'курсор не меняет радиус распознанного филе');
  check(shapeTool.fillet?.draft === true, 'изменение радиуса курсором не стало черновиком');
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(filletCommits.length === 1, 'радиус филе, изменённый курсором, не применён');
  check(shapeTool.fillet?.draft === false && shapeTool.fillet?.adjusting === false,
    'после применения радиус филе не вышел из режима курсора');
  check(visibleLabels().length === 2, 'поля филе скрылись после применения радиуса курсором');

  const radiusInput = visibleInput(/Radius|Радиус/);
  radiusInput.focus();
  radiusInput.value = '2';
  radiusInput.dispatchEvent(new Event('input', { bubbles: true }));
  check(shapeTool.fillet?.draft === true, 'смена радиуса не стала черновиком');
  await wait(500);
  check(filletCommits.length === 2, 'радиус филе не применён после паузы ввода');
  check(visibleLabels().length === 2, 'поля филе скрылись после применения радиуса');
  check(shapeTool.fillet && Math.abs(shapeTool.fillet.radius - 2) < 1e-9, 'радиус филе не обновился');

  // При открытой панели филе наведение на соседнее прямое ребро подсвечивает его,
  // а клик переключает на редактор дуги.
  shapeTool.move(project(filletChain[2]));
  check(shapeTool.filletEdgeHover?.kind === 'fillet', 'при открытой панели филе его дуга не подсвечивается');
  const sidePoint = midScreen(filletChain[filletChain.length - 1], [12, 0]);
  shapeTool.move(sidePoint);
  check(shapeTool.filletEdgeHover?.kind === 'straight', 'при открытой панели филе соседнее ребро не подсвечивается');
  check(shapeTool.click(sidePoint), 'клик по соседнему ребру не переключил редактор');
  check(shapeTool.editingArc && !shapeTool.editingFillet, 'соседнее ребро не открыло редактор дуги');
  check(visibleLabels().length === 2 && visibleInput(/Angle|Угол/) && !visibleInput(/Radius|Радиус/),
    'после переключения на дугу должны остаться только её поля');

  // Без выбранной части: цели подсвечиваются на всех видимых частях, клик выбирает часть;
  // после завершения правки можно переключаться на дуги/филе других частей.
  escape();
  selection = [];
  extraParts.clear();
  const w1Arc = arcPolyline([0, 0], [8, 0], 1.5, 3);
  ring = [[0, -2], ...w1Arc, [8, -2]];
  const w2Chain = filletPolyline([20, 10], [20, 0], [32, 0], 3, 3).slice(1, -1);
  extraParts.set('w2', [[20, 10], ...w2Chain, [32, 0]]);
  shapeTool.startFillet();
  check(shapeTool.selected().length === 0, 'часть всё ещё выбрана перед сценарием без выделения');
  const w1ArcPoint = midScreen(w1Arc[1], w1Arc[2]);
  const w2Point = midScreen(w2Chain[1], w2Chain[2]);
  shapeTool.move(w1ArcPoint);
  check(shapeTool.filletEdgeHover?.kind === 'arc' && shapeTool.filletEdgeHover.edge.key === 'w1',
    'без выбранной части дуга на другой части не подсвечивается');
  shapeTool.move(w2Point);
  check(shapeTool.filletEdgeHover?.kind === 'fillet' && shapeTool.filletEdgeHover.edge.key === 'w2',
    'без выбранной части филе на другой части не подсвечивается');
  shapeTool.click(w2Point);
  check(selection.length === 1 && selection[0] === 'w2', 'клик по филе без выделения не выбрал часть');
  check(shapeTool.editingFillet && shapeTool.fillet?.edge.key === 'w2' && shapeTool.fillet?.adjusting === false,
    'клик по филе без выделения не выделил филе');

  shapeTool.move(w1ArcPoint);
  check(shapeTool.filletEdgeHover?.kind === 'arc' && shapeTool.filletEdgeHover.edge.key === 'w1',
    'после филе не подсвечивается дуга другой части');
  shapeTool.click(w1ArcPoint);
  check(selection.length === 1 && selection[0] === 'w1', 'переключение с филе на дугу не выбрало её часть');
  check(shapeTool.editingArc && shapeTool.arc?.edge.key === 'w1' && shapeTool.arc?.locked === true,
    'переключение с филе не выделило дугу');
  shapeTool.move(w2Point);
  check(shapeTool.filletEdgeHover?.kind === 'fillet' && shapeTool.filletEdgeHover.edge.key === 'w2',
    'после дуги не подсвечивается филе другой части');
  shapeTool.click(w2Point);
  check(selection.length === 1 && selection[0] === 'w2', 'переключение с дуги на филе не выбрало его часть');
  check(shapeTool.editingFillet && shapeTool.fillet?.edge.key === 'w2', 'переключение с дуги не выделило филе');
  escape();
  shapeTool.move(w1ArcPoint);
  check(shapeTool.filletEdgeHover === undefined, 'после выбора части цели других частей не подсвечиваются');

  selection = [];
  shapeTool.startFillet();
  const sharpVertex = project([0, -2]);
  shapeTool.move(sharpVertex);
  check(shapeTool.hover?.index !== undefined && shapeTool.filletEdgeHover === undefined,
    'без выбранной части вершина не подсвечивается');
  shapeTool.click(sharpVertex);
  check(selection.length === 1 && selection[0] === 'w1', 'клик по вершине без выделения не выбрал часть');
  check(shapeTool.editingFillet && shapeTool.fillet?.edge.key === 'w1', 'клик по вершине без выделения не открыл филе');
  escape();

  return 'PASS: единый инструмент — ребро ловится по всей длине, дуги и филе различаются, работают без выделения и переключаются после завершения';
};

const profile = await mkdtemp(join(tmpdir(), 'fillet-arc-unified-'));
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
