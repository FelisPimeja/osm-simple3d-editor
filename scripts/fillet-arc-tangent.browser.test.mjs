import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const run = async () => {
  const { ShapeTool } = await import('/src/edit/shape-tool.ts');
  const arc = await import('/src/edit/shape-arc.ts');
  const check = (value, message) => { if (!value) throw Error(message); };
  const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  const container = document.createElement('div');
  container.style.cssText = 'position:relative;width:800px;height:600px';
  document.body.append(container);

  const V = [4, 0];
  const arc1 = arc.arcPolyline([0, 4], V, 1, 6);
  const arc2 = arc.arcPolyline(V, [8, 4], 1, 6);
  let ring = [...arc1, ...arc2.slice(1)];
  const project = (p) => [100 + p[0] * 50, 200 - p[1] * 50];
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
  shapeTool.commitFillet = (edge, points) => {
    commits.push({ edge, points });
    const next = arc.replaceArcChain(ring, edge.chain, points.slice(1, -1));
    if (next) ring = next;
    return { ...edge, chain: points };
  };

  // Скругление угла, где сходятся две дуги.
  shapeTool.startFillet();
  check(shapeTool.click(project(V)), 'клик по углу не начал филе');
  check(shapeTool.filleting && shapeTool.editingFillet, 'филе не открылось');
  const f = shapeTool.fillet;
  const c1 = arc.fitArcCircle(arc1), c2 = arc.fitArcCircle(arc2);
  const T1 = f.points[1], T2 = f.points[f.points.length - 2];
  check(Math.abs(Math.hypot(T1[0] - c1.center[0], T1[1] - c1.center[1]) - c1.radius) < 1e-6,
    'точка касания не на первой дуге (скругление касается хорды)');
  check(Math.abs(Math.hypot(T2[0] - c2.center[0], T2[1] - c2.center[1]) - c2.radius) < 1e-6,
    'точка касания не на второй дуге (скругление касается хорды)');

  // Применить — и убедиться, что обе дуги остались дугами, а не набором вершин.
  shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(commits.length === 1, 'Enter не применил филе');
  const detected = arc.detectRingArcs(ring);
  check(detected.some((a) => a.fillet && a.chain[0][0] === T1[0] && a.chain[0][1] === T1[1]
    && a.chain[a.chain.length - 1][0] === T2[0] && a.chain[a.chain.length - 1][1] === T2[1]),
    'дуга скругления не распознана как филе');
  check(detected.some((a) => !a.fillet && a.chain[a.chain.length - 1][0] === T1[0] && a.chain[a.chain.length - 1][1] === T1[1]),
    'первая дуга не распознана после скругления');
  check(detected.some((a) => !a.fillet && a.chain[0][0] === T2[0] && a.chain[0][1] === T2[1]),
    'вторая дуга не распознана после скругления');

  // Concave circular side -> straight side; its trimmed anchor can wrap
  // across the stored seam. The topology planner requires a real ring index.
  const concave = arc.arcPolyline([8, 8], [8, 0], -2, 12);
  const outline = [...concave, [0, 0], [0, 8]];
  const corner = concave.at(-1);
  shapeTool.commitFillet = (edge, points) => {
    check(edge.i >= 0 && edge.i < ring.length, 'индекс начала филе вышел за пределы кольца');
    check(edge.chain.every((p, i) => p === ring[(edge.i + i) % ring.length]), 'индекс не соответствует цепочке');
    const next = arc.replaceArcChain(ring, edge.chain, points.slice(1, -1));
    check(next, 'не удалось применить цепочку через начало кольца');
    ring = next;
    return { ...edge, chain: points };
  };
  let seamCrossings = 0;
  for (const reversed of [false, true]) {
    const original = reversed ? outline.toReversed() : outline;
    for (let offset = 0; offset < original.length; offset++) {
      shapeTool.stop();
      ring = [...original.slice(offset), ...original.slice(0, offset)];
      shapeTool.startFillet();
      check(shapeTool.click(project(corner)), 'филе вогнутой дуги не началось');
      const fillet = shapeTool.fillet;
      check(fillet && (fillet.prevSide.kind === 'arc' || fillet.nextSide.kind === 'arc'), 'дуга не распознана');
      fillet.radius = 2;
      check(shapeTool.updateFilletPoints(fillet), 'не удалось обрезать вогнутую дугу');
      if (fillet.prevStart + fillet.prevAnchor >= ring.length) seamCrossings++;
      check(fillet.edge.i < ring.length, 'якорь через шов не нормализован');
      const sourceRing = ring;
      ring = [...ring, [100, 100]]; // preview geometry can have a different size
      check(shapeTool.updateFilletPoints(fillet), 'повторный пересчёт превью не удался');
      ring = sourceRing;
      check(fillet.edge.chain[0] === ring[fillet.edge.i], 'превью изменило индекс исходного кольца');
      shapeTool.key(new KeyboardEvent('keydown', { key: 'Enter' }));
      check(fillet.applied, 'филе не применилось');
    }
  }
  check(seamCrossings > 0, 'тест не пересёк начало кольца');
  shapeTool.stop();

  return 'PASS: филе между дугами касается дуг и не ломает их';
};

const profile = await mkdtemp(join(tmpdir(), 'fillet-arc-tangent-'));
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
