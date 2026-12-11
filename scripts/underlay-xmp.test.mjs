import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, transformWithOxc } from 'vite';

// Real browser APIs: XML namespaces, canvas encoding, decoding and pixel preservation.
const run = async () => {
  const { exportUnderlay, readUnderlayMetadata, imageXmp, validateMetadata } = await import('/src/view/underlay-xmp.ts');
  const check = (v, message) => { if (!v) throw Error(message); };
  const canvas = document.createElement('canvas'); canvas.width = 17; canvas.height = 13;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#649acd'; ctx.fillRect(0, 0, 17, 13);
  const placement = { name: 'План & <этаж>.png', width: 17, height: 13, center: [37.6, 55.7], scale: 0.125,
    rotation: 0.3, tilt: Math.PI / 2, spin: -0.5, elevation: 3, level: -1, building: 'relation/123',
    mirror: true, opacity: 0.65, visible: false, locked: true };
  const pixels = async (blob) => {
    const img = await createImageBitmap(blob); ctx.clearRect(0, 0, 17, 13); ctx.drawImage(img, 0, 0); img.close();
    return [...ctx.getImageData(0, 0, 17, 13).data].join(',');
  };
  for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']) {
    let blob = type === 'image/svg+xml'
      ? new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="17" height="13"><rect width="17" height="13" fill="#649acd"/></svg>'], { type })
      : new Blob([Uint8Array.from(atob(canvas.toDataURL(type).split(',')[1]), c => c.charCodeAt(0))], { type });
    check(blob.type === type, 'Encoder missing: ' + type);
    check(await readUnderlayMetadata(blob) === undefined, 'Plain image has no placement');
    const plainExport = await exportUnderlay({ ...placement, blob }, 'x');
    check((await readUnderlayMetadata(plainExport)).server === 'x', 'Export plain image: ' + type);
    if (type !== 'image/svg+xml') {
      check(await pixels(blob) === await pixels(plainExport), 'Plain export pixels: ' + type);
      const existing = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="Original author"/></rdf:RDF></x:xmpmeta>';
      blob = new Blob([imageXmp(new Uint8Array(await blob.arrayBuffer()), (type === 'image/jpeg' ? '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' + existing + '  <?xpacket end="w"?>\0\0' : existing)).data], { type });
    }
    const originalPixels = type === 'image/svg+xml' ? null : await pixels(blob);
    const u = { ...placement, blob, id: 'local-id', added: 5, order: 999 };
    const exported = await exportUnderlay(u, 'https://api.openstreetmap.org/api/0.6');
    const metadata = await readUnderlayMetadata(exported);
    check(JSON.stringify(metadata.placement) === JSON.stringify(validateMetadata({ version: 1, crs: 'EPSG:4326', server: 'x', placement }).placement), 'Round trip: ' + type);
    check(!('id' in metadata.placement) && !('blob' in metadata.placement), 'Local fields excluded');
    if (originalPixels !== null) check(await pixels(exported) === originalPixels, 'Pixels unchanged: ' + type);
    const second = await exportUnderlay({ ...u, blob: exported, scale: 0.25 }, metadata.server);
    check((await readUnderlayMetadata(second)).placement.scale === 0.25, 'Replace old placement: ' + type);
    if (type !== 'image/svg+xml') check(imageXmp(new Uint8Array(await second.arrayBuffer())).xmp.includes('Original author'), 'Existing XMP preserved');
  }
  if (new URLSearchParams(location.search).has('fixture')) {
    const blob = new Blob([await (await fetch('/__fixture')).arrayBuffer()], { type: 'image/jpeg' });
    const bitmap = await createImageBitmap(blob);
    const u = { ...placement, width: bitmap.width, height: bitmap.height, blob };
    bitmap.close();
    const exported = await exportUnderlay(u, 'fixture-server');
    check((await readUnderlayMetadata(exported)).server === 'fixture-server', 'Real JPEG round trip');
    const before = imageXmp(new Uint8Array(await blob.arrayBuffer()), '').data;
    const after = imageXmp(new Uint8Array(await exported.arrayBuffer()), '').data;
    check(before.length === after.length && before.every((v, i) => after[i] === v), 'Real JPEG: all bytes outside XMP unchanged');
  }
  for (const patch of [{ scale: -1 }, { center: [999, 55] }, { opacity: 2 }, { width: 0 }, { spin: 'bad' }]) {
    let failed = false;
    try { validateMetadata({ version: 1, crs: 'EPSG:4326', server: 'x', placement: { ...placement, ...patch } }); } catch { failed = true; }
    check(failed, 'Reject invalid placement: ' + JSON.stringify(patch));
  }
  for (const b of [new Uint8Array([255, 216, 255, 225, 0, 50]), new Uint8Array([137, 80, 78, 71])]) {
    let failed = false; try { imageXmp(b); } catch { failed = true; } check(failed, 'Reject truncated image');
  }
  return 'PASS: PNG, JPEG, WebP, SVG; round trips, replacement, existing XMP, unchanged pixels, validation';
};
const profile = await mkdtemp(join(tmpdir(), 'underlay-xmp-'));
const vite = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 0, ws: false }, appType: 'custom' });
const moduleCode = (await transformWithOxc(await readFile(new URL('../src/view/underlay-xmp.ts', import.meta.url), 'utf8'), 'underlay-xmp.ts')).code.replace(/export /g, '');
const testCode = run.toString().replace("const { exportUnderlay, readUnderlayMetadata, imageXmp, validateMetadata } = await import('/src/view/underlay-xmp.ts');", moduleCode);
const fixture = process.env.UNDERLAY_TEST_IMAGE ? await readFile(process.env.UNDERLAY_TEST_IMAGE) : undefined;
vite.middlewares.use('/__fixture', (_req, res) => { res.setHeader('Content-Type', 'image/jpeg'); res.end(fixture); });
let resolveResult;
const result = new Promise(resolve => { resolveResult = resolve; });
vite.middlewares.use('/__result', (req, res) => {
  let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => { resolveResult(body); res.end('ok'); });
});
vite.middlewares.use('/__underlay_test', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<body>RUNNING<script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script><script type="module">(${testCode})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}))</script>`);
});
let chrome, timer;
try {
  await vite.listen();
  const port = vite.httpServer.address().port;
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + profile,
      '--remote-debugging-port=0', `http://127.0.0.1:${port}/__underlay_test${fixture ? '?fixture' : ''}`], { stdio: 'ignore' });
  const output = await Promise.race([result, new Promise(resolve => { timer = setTimeout(() => resolve('FAIL: browser test timeout'), 20000); })]);
  assert.match(output, /^PASS:/, output);
  console.log(output);
} finally {
  clearTimeout(timer);
  if (chrome) { chrome.kill(); await new Promise(resolve => chrome.once('exit', resolve)); }
  await vite.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
