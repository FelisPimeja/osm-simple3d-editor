/** Local, opt-in flight recorder. No network calls and no executable replay data. */
export interface DebugEvent { seq: number; time: string; type: string; data: unknown }
interface Recording { schema: 'osm-simple3d-interactions'; version: 1; started: string; enabled: boolean; events: DebugEvent[]; dropped: number }
const KEY = 'simple3d:interaction-debug:v1';
const MAX_EVENTS = 6000, MAX_CHARS = 4_000_000;

/** Snapshot mutable values now, excluding credentials, DOM objects and raster contents. */
export function debugValue(value: unknown): unknown {
  const ancestors: object[] = [];
  return JSON.parse(JSON.stringify(value ?? null, function(key, v) {
    if (/token|password|secret|authorization|cookie/i.test(key)) return '[redacted]';
    if (typeof v === 'function') return '[function]';
    if (typeof v === 'bigint') return String(v);
    if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
    if (typeof Blob !== 'undefined' && v instanceof Blob) return { type: v.type, size: v.size, omitted: 'file contents' };
    if (typeof Element !== 'undefined' && v instanceof Element) return { tag: v.tagName, id: v.id };
    if (v instanceof Map) return [...v];
    if (v instanceof Set) return [...v];
    if (v && typeof v === 'object') {
      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
      if (ancestors.includes(v)) return '[circular]';
      ancestors.push(v);
    }
    return v;
  }));
}

export class InteractionRecorder {
  private recording: Recording = this.fresh();
  private seq = 0;
  /** Nested click/key/commit calls must not lose precise snap results to hover sampling. */
  detailed = 0;
  private timer?: ReturnType<typeof setTimeout>;
  persistenceError?: string;
  onUpdate?: () => void;
  constructor(private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>, private readonly maxEvents = MAX_EVENTS, private readonly maxChars = MAX_CHARS) {
    try {
      const saved = JSON.parse(storage?.getItem(KEY) ?? 'null');
      if (saved?.schema === 'osm-simple3d-interactions' && saved.version === 1 && Array.isArray(saved.events)) {
        this.recording = saved; this.seq = Math.max(0, ...saved.events.map((e: DebugEvent) => e.seq));
      }
    } catch { /* Corrupt/blocked storage must never affect the editor. */ }
  }
  private fresh(): Recording { return { schema: 'osm-simple3d-interactions', version: 1, started: new Date().toISOString(), enabled: false, events: [], dropped: 0 }; }
  get enabled() { return this.recording.enabled; }
  get count() { return this.recording.events.length; }
  enable(on: boolean) {
    if (on) this.recording.enabled = true;
    this.record('recording', { enabled: on });
    this.recording.enabled = on;
    this.flush();
  }
  clear() { const enabled = this.enabled; this.recording = this.fresh(); this.recording.enabled = enabled; this.seq = 0; this.flush(); }
  record(type: string, data?: unknown | (() => unknown)) {
    if (!this.enabled) return;
    try {
      const snapshot = debugValue(typeof data === 'function' ? data() : data);
      this.recording.events.push({ seq: ++this.seq, time: new Date().toISOString(), type, data: snapshot });
      if (this.count > this.maxEvents) { const n = this.count - this.maxEvents; for (let i = 0; i < n; i++) this.dropOldest(); }
      if (!this.timer) this.timer = setTimeout(() => this.flush(), 500);
    } catch (e) { this.persistenceError = String(e); }
  }
  private dropOldest() {
    let keep = -1;
    for (let i = this.count - 1; i >= 0; i--) if (this.recording.events[i].type === 'checkpoint') { keep = i; break; }
    this.recording.events.splice(keep === 0 && this.count > 1 ? 1 : 0, 1); this.recording.dropped++;
  }
  flush() {
    clearTimeout(this.timer); this.timer = undefined;
    try {
      let json = JSON.stringify(this.recording);
      while (json.length > this.maxChars && this.count > 1) {
        const n = Math.max(1, Math.floor(this.count / 4));
        for (let i = 0; i < n; i++) this.dropOldest();
        json = JSON.stringify(this.recording);
      }
      if (json.length > this.maxChars) { this.persistenceError = 'Snapshot exceeds storage budget; download the log before reloading.'; return; }
      this.storage?.setItem(KEY, json);
      this.persistenceError = undefined;
    } catch (e) { this.persistenceError = String(e); }
    finally { try { this.onUpdate?.(); } catch { /* Diagnostics never affect editing. */ } }
  }
  snapshot() { return debugValue({ ...this.recording, persistenceError: this.persistenceError }); }
  download() {
    this.flush();
    const blob = new Blob([JSON.stringify(this.snapshot(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = `simple3d-debug-${new Date().toISOString().replace(/[:.]/g, '-')}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
let storage: Storage | undefined;
try { storage = globalThis.sessionStorage; } catch { /* Private/blocked storage. */ }
export const editorDebug = new InteractionRecorder(storage);

const STATE_FIELDS = ['state', 'shape', 'snap', 'pts', 'steps', 'z', 'cursor', 'axis', 'locked', 'lineLock', 'lastPoint', 'typed', 'tracing', 'frame',
  'dz', 'units', 'linked', 'dir', 'problem', 'hover', 'merge', 'grabBase', 'origin', 'extraSnaps', 'step', 'mode', 'o', 'e1', 'e2', 'n', 'base', 'ref', 'src1', 'dst1', 'src2', 'factor', 'refLen', 'matrix', 'start', 'candidates', 'bends', 'loop', 'side', 'axes', 'shiftLock',
  'keys', 'underlayIds', 'glue', 'pivot', 'u', 'v', 'angle', 'refAngle', 'refPoint', 'shift', 'shiftLocked', 'hovered', 'a', 'b', 'target', 'picked', 'startPoint', 'offset', 'distance', 'sample'];
export function debugToolState(tool: object) {
  const source = tool as Record<string, unknown>;
  return Object.fromEntries(STATE_FIELDS.filter(k => source[k] !== undefined).map(k => [k, source[k]]));
}

/** Observe actual calls/results, without querying snapping a second time or changing results. */
export function instrumentTool(recorder: InteractionRecorder, name: string, tool: object, context: (method: string) => unknown) {
  const source = tool as Record<string, unknown>;
  const methods = ['begin', 'start', 'stop', 'click', 'key', 'move', 'pointAt', 'commit', 'apply', 'finish', 'finishLine', 'reset', 'setTracing', 'setGlue', 'setRing'];
  let lastMove = 0, observingMove = false;
  for (const method of methods) {
    const original = source[method];
    if (typeof original !== 'function') continue;
    source[method] = function(this: unknown, ...args: unknown[]) {
      if (!recorder.enabled) return original.apply(this, args);
      const move = method === 'move', now = performance.now();
      if (observingMove || (move && now - lastMove < 150)) {
        const was = observingMove; observingMove = true;
        try { return original.apply(this, args); } finally { observingMove = was; }
      }
      if (move) lastMove = now;
      if (method === 'key' && (source.state === 'off' || !source.state)) return original.apply(this, args);
      const input = args.map(a => typeof KeyboardEvent !== 'undefined' && a instanceof KeyboardEvent
        ? { type: a.type, key: a.key, code: a.code, shift: a.shiftKey, ctrl: a.ctrlKey, alt: a.altKey, meta: a.metaKey, repeat: a.repeat } : a);
      // A paired call/result preserves ordering through nested callbacks and session writes.
      recorder.record(`tool.${name}.${method}.call`, () => ({ args: input, state: debugToolState(tool), context: move || method === 'pointAt' ? undefined : context(method) }));
      try {
        const precise = !move && method !== 'pointAt';
        if (precise) recorder.detailed++;
        let result;
        try { result = original.apply(this, args); } finally { if (precise) recorder.detailed--; }
        recorder.record(`tool.${name}.${method}.result`, () => ({ result, state: debugToolState(tool) }));
        return result;
      } catch (error) { recorder.record(`tool.${name}.${method}.throw`, { error }); throw error; }
    };
  }
}
