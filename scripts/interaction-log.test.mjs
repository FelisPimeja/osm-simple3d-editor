import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, InteractionRecorder, debugValue, instrumentTool;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ InteractionRecorder, debugValue, instrumentTool } = await vite.ssrLoadModule('/src/debug/interaction-log.ts'));
});
after(async () => await vite.close());
const storage = () => { const data = new Map(); return { getItem: k => data.get(k), setItem: (k,v) => data.set(k,v) }; };
test('disabled recorder does not evaluate context; input geometry is snapshotted without losing repeated vertices', () => {
  const r = new InteractionRecorder(); let called = false;
  r.record('input', () => { called = true; }); assert.equal(called, false);
  r.enable(true);
  const p = [1,2], data = { ring: [p,[3,4],p], token: 'secret', password: 'secret' };
  r.record('input', data); p[0] = 9;
  assert.deepEqual(r.snapshot().events.at(-1).data.ring, [[1,2],[3,4],[1,2]]);
  assert.equal(r.snapshot().events.at(-1).data.token, '[redacted]');
  const cycle = {}; cycle.self = cycle;
  assert.equal(debugValue(cycle).self, '[circular]'); r.enable(false);
});
test('journal survives reload in session storage; disabled state and sequence persist', () => {
  const s = storage(), r = new InteractionRecorder(s);
  r.enable(true); r.record('click', { point: [10,20] }); r.flush();
  const resumed = new InteractionRecorder(s);
  assert.equal(resumed.enabled, true); assert.equal(resumed.snapshot().events.at(-1).type, 'click');
  resumed.record('next'); resumed.enable(false);
  const stopped = new InteractionRecorder(s);
  assert.equal(stopped.enabled, false);
  const ids = stopped.snapshot().events.map(e => e.seq);
  assert.deepEqual(ids, [...ids].sort((a,b) => a-b)); r.enable(false);
});
test('bounded history preserves the newest geometry checkpoint and explicitly counts dropped events', () => {
  const r = new InteractionRecorder(storage(), 5, 1200); r.enable(true);
  r.record('checkpoint', { geometry: [[1,2],[3,4]] });
  for (let i=0;i<30;i++) r.record('move', { i, detail: 'x'.repeat(100) });
  r.flush(); const log = r.snapshot();
  assert.ok(log.events.length <= 5); assert.ok(log.dropped > 0);
  assert.ok(log.events.some(e => e.type === 'checkpoint'));
  assert.ok(JSON.stringify(log).length <= 1200); r.enable(false);
});
test('storage failures do not break recording; exported data remains available', () => {
  const r = new InteractionRecorder({ getItem() { throw Error('blocked'); }, setItem() { throw Error('quota'); } });
  r.enable(true); r.record('edit', { key: 'way/-1' }); r.flush();
  assert.match(r.persistenceError, /quota/); assert.equal(r.snapshot().events.at(-1).type, 'edit'); r.enable(false);
});
test('tool probes preserve this, return values, mutations, exact snap outcomes, nested ordering and exceptions', () => {
  const r = new InteractionRecorder(); r.enable(true);
  const failure = new Error('test failure');
  const tool = { state: 'draw', pts: [], snap: undefined,
    pointAt(point) { this.snap = { key: 'way/7', kind: 'edge', local: point }; return point; },
    commit(points) { return points.length < 2 ? 'cut does not cross the room' : undefined; },
    click(point) { this.pts.push(this.pointAt(point)); return this.commit(this.pts); },
    apply() { throw failure; } };
  instrumentTool(r, 'draw', tool, method => { r.record('checkpoint', { method }); return { level: 1 }; });
  assert.equal(tool.click([1,2]), 'cut does not cross the room');
  assert.equal(tool.click([3,4]), undefined); assert.equal(tool.pts.length, 2);
  assert.throws(() => tool.apply(), e => e === failure); assert.equal(r.detailed, 0);
  const events = r.snapshot().events;
  assert.equal(events.find(e => e.type === 'tool.draw.commit.result').data.result, 'cut does not cross the room');
  assert.equal(events.find(e => e.type === 'tool.draw.pointAt.result').data.state.snap.key, 'way/7');
  assert.ok(events.some(e => e.type === 'tool.draw.apply.throw'));
  assert.deepEqual(events.map(e => e.seq), events.map(e => e.seq).sort((a,b) => a-b));
  r.enable(false); assert.equal(tool.click([5,6]), undefined);
});
