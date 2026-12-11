/** Inspect a recorded interaction sequence and rerun captured Split geometry offline. */
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import polygonClipping from 'polygon-clipping';
const path = process.argv[2];
if (!path) { console.error('Usage: node scripts/replay-interactions.mjs /path/to/simple3d-debug.json'); process.exit(1); }
const log = JSON.parse(await readFile(path, 'utf8'));
if (log.schema !== 'osm-simple3d-interactions' || log.version !== 1 || !Array.isArray(log.events)) throw Error('Unsupported interaction log');
const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
try {
  const { finiteCutPieces } = await vite.ssrLoadModule('/src/edit/finite-cut.ts');
  const { cleanPiece } = await vite.ssrLoadModule('/src/edit/free-area.ts');
  const area = ring => Math.abs(ring.slice(0,-1).reduce((s,p,i) => { const q = ring[i+1]; return s+p[0]*q[1]-q[0]*p[1]; },0))/2;
  const polyArea = p => area(p[0])-p.slice(1).reduce((s,r) => s+area(r),0);
  console.log(`Recorded ${log.started}; events ${log.events.length}; dropped ${log.dropped ?? 0}`);
  let replayed = 0, mismatches = 0;
  for (const e of log.events) {
    const d = e.data;
    if (/^input\.(click|keydown)|^session\.change$|^split\.(plan\.(input|result)|reject|clipping-error)|^status$/.test(e.type)) {
      const summary = e.type.startsWith('input.') ? d?.input : e.type === 'session.change' ? { keys: d?.keys, depth: d?.depth }
        : e.type === 'split.reject' ? { key: d?.key, polygon: d?.polygon, reason: d?.reason } : d;
      console.log(e.seq, e.type, JSON.stringify(summary));
    }
    if (e.type !== 'split.clipping' || !d?.plane || !d.local || !d.path) continue;
    const raw = [...polygonClipping.intersection(d.local, d.plane), ...polygonClipping.difference(d.local, d.plane)];
    const finite = finiteCutPieces(raw, d.path, d.local);
    const pieces = finite.flatMap(q => cleanPiece(q, d.thresholds.minArea)).filter(q => polyArea(q) >= d.thresholds.minArea);
    const same = JSON.stringify(pieces) === JSON.stringify(d.pieces);
    console.log(`${e.seq} replay ${d.key} polygon=${d.polygon}: ${same ? 'MATCH' : 'DIFFERENT'}, pieces=${pieces.length}`);
    replayed++; if (!same) mismatches++;
  }
  console.log(`Replayed clipping operations: ${replayed}; mismatches: ${mismatches}`);
  if (mismatches) process.exitCode = 1;
} finally { await vite.close(); }
