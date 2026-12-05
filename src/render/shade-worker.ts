/// <reference lib="webworker" />
/**
 * Воркер тени зданий на земле (ground-shade.ts): группа зданий — до сотен мс (каждый луч тени — отметка рельефа),
 * а после пачки тайлов DEM пересчитываются все группы. Отметки — по тайлам DEM, присланным главным потоком.
 */
import { buildShadeArray, type ShadeSource } from './ground-shade';

/** Зум и размер тайлов DEM — как у Dem (view/dem.ts). */
const DEM_ZOOM = 15;
const SIZE = 512;
const N = 2 ** DEM_ZOOM;

const tiles = new Map<string, Float32Array>();
let epoch = -1;

interface Job {
  id: number;
  epoch: number;
  /** Новые тайлы (ключ «x/y» в тайлах z15). */
  tiles: { key: string; data: Float32Array }[];
  /** Начало группы в Меркаторе и метр в его единицах (локальные: x — восток, y — север). */
  ox: number; oy: number; m: number;
  /** Рельеф включён: иначе земля z = 0. */
  terrain: boolean;
  rev: number;
  sources: { positions: Float32Array; vertices: number; glass?: [number, number][] }[];
}

/** Отметка точки в локальных метрах группы — билинейно, как Dem.sample; тайла нет — 0. */
function heightAt(ox: number, oy: number, m: number) {
  return (x: number, y: number): number => {
    const X = (ox + x * m) * N, Y = (oy - y * m) * N;
    const tx = Math.floor(X), ty = Math.floor(Y);
    const t = tiles.get(`${tx}/${ty}`);
    if (!t) return 0;
    const px = Math.min(SIZE - 1, Math.max(0, (X - tx) * SIZE - 0.5)), py = Math.min(SIZE - 1, Math.max(0, (Y - ty) * SIZE - 0.5));
    const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(SIZE - 1, x0 + 1), y1 = Math.min(SIZE - 1, y0 + 1);
    const fx = px - x0, fy = py - y0;
    return (t[y0 * SIZE + x0] * (1 - fx) + t[y0 * SIZE + x1] * fx) * (1 - fy) + (t[y1 * SIZE + x0] * (1 - fx) + t[y1 * SIZE + x1] * fx) * fy;
  };
}

self.onmessage = (e: MessageEvent<Job>) => {
  const j = e.data;
  if (j.epoch !== epoch) { tiles.clear(); epoch = j.epoch; }
  for (const t of j.tiles) tiles.set(t.key, t.data);
  const t0 = performance.now();
  try {
    const height = j.terrain ? heightAt(j.ox, j.oy, j.m) : undefined;
    const sources: ShadeSource[] = j.sources.map((s) => ({ ...s, ...(height && { height, ground: j.rev }) }));
    const r = buildShadeArray(sources);
    const all = r?.all ?? new Float32Array(0);
    (self as DedicatedWorkerGlobalScope).postMessage({ id: j.id, all, ms: performance.now() - t0 }, [all.buffer]);
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id: j.id, error: String(err) });
  }
};
