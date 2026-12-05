/**
 * Тень группы зданий — в воркере (shade-worker.ts). Тайлы DEM уходят в воркер по разу (он их хранит до смены
 * источника высот). Без воркера или после его ошибки — undefined: вызывающий строит тень сам.
 */
import { recordMs } from '../perf';
import { ground } from './ground';

let worker: Worker | undefined;
let failed = false;
let nextId = 1;
const jobs = new Map<number, (r: { all?: Float32Array; error?: string; ms?: number }) => void>();
/** Тайлы, уже отправленные в воркер (в текущей эпохе источника высот). */
let sent = new Set<string>();
let sentEpoch = -1;

function getWorker(): Worker | undefined {
  if (failed || typeof Worker === 'undefined') return;
  if (!worker) {
    worker = new Worker(new URL('./shade-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => { jobs.get(e.data.id)?.(e.data); jobs.delete(e.data.id); };
    worker.onerror = (e) => {
      console.warn('тени: ошибка воркера — дальше в главном потоке:', e.message);
      worker?.terminate(); worker = undefined; failed = true;
      for (const r of jobs.values()) r({ error: 'worker' });
      jobs.clear();
    };
    sent = new Set();
  }
  return worker;
}

export const shadeWorkerAvailable = () => !failed && typeof Worker !== 'undefined';

/** Запас вокруг зданий группы для тайлов DEM, м: тень высотки уходит на сотни метров. */
const SHADOW_REACH_M = 400;

/**
 * Тень группы: массив вершин (x, y, z, d) или undefined (воркера нет / ошибка). ox, oy — начало группы в Меркаторе,
 * m — метр в его единицах; bbox — рамка зданий в локальных метрах.
 */
export async function shadeInWorker(ox: number, oy: number, m: number, bbox: [number, number, number, number],
  sources: { positions: Float32Array; vertices: number; glass?: [number, number][] }[]): Promise<Float32Array | undefined> {
  const w = getWorker();
  if (!w) return;
  const t0 = performance.now();
  if (ground.epoch !== sentEpoch) { sent = new Set(); sentEpoch = ground.epoch; }
  const r = SHADOW_REACH_M;
  const fresh = ground.on ? ground.tilesIn(ox + (bbox[0] - r) * m, oy - (bbox[3] + r) * m, ox + (bbox[2] + r) * m, oy - (bbox[1] - r) * m).filter((t) => !sent.has(t.key)) : [];
  for (const t of fresh) sent.add(t.key);
  const id = nextId++;
  const res = await new Promise<{ all?: Float32Array; error?: string; ms?: number }>((resolve) => {
    jobs.set(id, resolve);
    // Копии тайлов (исходные остаются в Dem) и треугольников (они — у зданий)
    w.postMessage({ id, epoch: ground.epoch, tiles: fresh.map((t) => ({ key: t.key, data: t.data.slice() })), ox, oy, m, terrain: ground.on, rev: ground.rev, sources });
    recordMs('тени на земле: отправка в воркер', performance.now() - t0, `${sources.length} зданий, ${fresh.length} тайлов DEM`);
  });
  if (res.error) return;
  recordMs('тени на земле: группа (воркер)', res.ms ?? 0, `ожидание ${Math.round(performance.now() - t0)} мс`);
  return res.all;
}
