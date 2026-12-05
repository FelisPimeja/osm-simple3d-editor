/**
 * Расчёты indoor без здания для карты — в воркере (indoor-worker.ts). Одно задание на подпись: пока оно считается,
 * повторный запрос с той же подписью ждёт его же. Без воркера (или после его ошибки) — undefined: вызывающий считает сам.
 */
import { recordMs } from '../perf';
import { computeDetached, orphanComplexesOf } from './indoor-compute';
import type { Feature3D, IndoorFeature } from '../osm/model';

type Bbox = [number, number, number, number];
let worker: Worker | undefined;
let failed = false;
let nextId = 1;
const jobs = new Map<number, (r: { out?: unknown; error?: string; ms?: number }) => void>();
const pending = new Map<string, Promise<unknown>>();

function getWorker(): Worker | undefined {
  if (failed || typeof Worker === 'undefined') return;
  if (!worker) {
    worker = new Worker(new URL('./indoor-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => { jobs.get(e.data.id)?.(e.data); jobs.delete(e.data.id); };
    worker.onerror = (e) => {
      console.warn('indoor: ошибка воркера — дальше в главном потоке:', e.message);
      worker?.terminate(); worker = undefined; failed = true;
      for (const r of jobs.values()) r({ error: 'worker' });
      jobs.clear();
    };
  }
  return worker;
}

function run<T>(key: string, label: string, msg: object, local: () => T): Promise<T | undefined> {
  const p = pending.get(key);
  if (p) return p as Promise<T | undefined>;
  const w = getWorker();
  const job = (async () => {
    // Без воркера — здесь же, но не в этом стеке вызова (вызывающий уже вернул прежний ответ)
    if (!w) { await new Promise((r) => setTimeout(r, 0)); return local(); }
    const id = nextId++;
    const t = performance.now();
    const r = await new Promise<{ out?: unknown; error?: string; ms?: number }>((res) => {
      jobs.set(id, res);
      const t0 = performance.now();
      w.postMessage({ id, ...msg });
      recordMs(`${label} (отправка)`, performance.now() - t0);
    });
    if (r.error) { console.warn(`[indoor] ${label}:`, r.error); return local(); }
    recordMs(`${label} (воркер)`, r.ms ?? 0, `ожидание ${Math.round(performance.now() - t)} мс`);
    return r.out as T;
  })().finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** Отнесение indoor к зданиям (см. computeDetached). */
export async function indoorWorkerDetached(sig: string, fs: IndoorFeature[], buildings: Feature3D[], groupKeys: Map<string, string>): Promise<Set<string> | undefined> {
  const out = await run<string[] | Set<string>>(`d|${sig}`, 'indoor: отнесение к зданиям', { op: 'detached', fs, buildings, groupKeys }, () => computeDetached(fs, buildings, groupKeys));
  return out && new Set(out);
}

/** Связные комплексы (см. orphanComplexesOf): номера объектов fs по комплексам. */
export async function indoorWorkerComplexes(sig: string, fs: IndoorFeature[]): Promise<{ key: string; box: Bbox; idx: number[] }[] | undefined> {
  return run(`c|${sig}`, 'indoor: комплексы (компоненты)', { op: 'complexes', fs }, () => {
    const index = new Map(fs.map((f, i) => [f, i]));
    return orphanComplexesOf(fs).map((c) => ({ key: c.key, box: c.box, idx: c.features.map((f) => index.get(f)!) }));
  });
}
