import { recordMs } from '../perf';
import { demHeights, demSourceId } from './dem-tiles';
import { DEM_SIZE, encodeTerrarium, levelled, setLevelData } from './road-terrain-level';

/**
 * Рельеф под дорогами (слой дорог на 3D рельефе): поверхность, которую рисует MapLibre, выравнивается по продольному
 * профилю дорог. Тайлы рельефа идут через свой протокол road-dem://: высоты источника (dem-tiles) + впечатанные
 * коридоры — полотно по профилю чуть ниже ленты дороги, затем откос к исходному рельефу. Отмывка, горизонтали и
 * отметки объектов (Dem) берут исходные высоты — профиль дорог считается по ним же, без обратной связи.
 */

/** Протокол тайлов рельефа с выровненными дорогами. */
export const ROAD_DEM_PROTOCOL = 'road-dem';
/**
 * Адрес тайлов: с номером версии коридоров — новые коридоры дают новые адреса, и MapLibre перечитывает тайлы
 * (reload источника не перечитывает тайлы, которые ещё грузятся, — они оставались невыровненными).
 */
export const roadDemUrl = () => `${ROAD_DEM_PROTOCOL}://${demSourceId()}/{z}/{x}/{y}?v=${version}`;

let corridors: Float64Array = new Float64Array(0);
let areaTris: Float64Array = new Float64Array(0);
let version = 0;
/** Данные выравнивания в главном потоке (только без воркера) устарели. */
let localStale = true;

/**
 * Пул воркеров: тайлы приходят пачкой (10–20 на экран), один воркер считал их по очереди секундами. Тайл — в наименее
 * занятый; коридоры — в каждый.
 */
const POOL = Math.max(1, Math.min(4, (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 2) - 1));
let pool: { w: Worker; busy: number }[] = [];
let workerFailed = false;
let nextJob = 1;
type Reply = { data?: ArrayBuffer; patched?: boolean; error?: string; ms?: number[] };
const jobs = new Map<number, (r: Reply) => void>();
function getWorker(): { w: Worker; busy: number } | undefined {
  if (workerFailed || typeof Worker === 'undefined') return undefined;
  if (!pool.length) {
    pool = Array.from({ length: POOL }, () => {
      const slot = { w: new Worker(new URL('./road-terrain-worker.ts', import.meta.url), { type: 'module' }), busy: 0 };
      slot.w.onmessage = (e: MessageEvent<Reply & { id: number }>) => { slot.busy--; jobs.get(e.data.id)?.(e.data); jobs.delete(e.data.id); };
      slot.w.onerror = (e) => {
        console.warn('рельеф дорог: ошибка воркера — дальше в главном потоке:', e.message);
        for (const p of pool) p.w.terminate();
        pool = []; workerFailed = true;
        for (const r of jobs.values()) r({ error: 'worker' });
        jobs.clear();
      };
      slot.w.postMessage({ type: 'set', c: corridors, tris: areaTris });
      return slot;
    });
  }
  return pool.reduce((a, b) => (b.busy < a.busy ? b : a));
}

/** Задать коридоры (пустой массив — рельеф как у источника). Возвращает true, если что-то поменялось. */
export function setRoadCorridors(c: Float64Array, tris: Float64Array = new Float64Array(0)): boolean {
  const same = (a: Float64Array, b: Float64Array) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(c, corridors) && same(tris, areaTris)) return false;
  corridors = c;
  areaTris = tris;
  localStale = true;
  for (const p of pool) p.w.postMessage({ type: 'set', c, tris });
  version++;
  notifyLevelling();
  return true;
}

/** Отладка (DEV): сколько коридоров и сколько тайлов выровнено. */
const stats = { patched: 0, served: 0 };
if (import.meta.env.DEV) (globalThis as unknown as { roadTerrain: unknown }).roadTerrain = {
  stats, get corridors() { return corridors.length / 7; },
  /** Высота точки в тайле zoom: исходная и выровненная (ближайший пиксель). */
  async probe(lng: number, lat: number, z: number) {
    const n = 2 ** z, fx = ((lng + 180) / 360) * n, s = Math.sin((lat * Math.PI) / 180);
    const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n, x = Math.floor(fx), y = Math.floor(fy);
    const h = await demHeights(z, x, y, undefined, demSourceId());
    if (!h) return;
    const i = Math.min(DEM_SIZE - 1, Math.floor((fx - x) * DEM_SIZE)), j = Math.min(DEM_SIZE - 1, Math.floor((fy - y) * DEM_SIZE));
    if (localStale) { setLevelData(corridors, areaTris); localStale = false; }
    return { raw: h[j * DEM_SIZE + i], lev: levelled(h, z, x, y)[j * DEM_SIZE + i] };
  },
};

/** Тайл: выравнивание и PNG — в воркере (без него или при его ошибке — здесь). */
async function levelledPng(h: Float32Array, z: number, x: number, y: number): Promise<ArrayBuffer> {
  const slot = getWorker();
  if (slot) {
    const id = nextJob++;
    slot.busy++;
    const r = await new Promise<Reply>((res) => {
      jobs.set(id, res);
      // Копия: исходные высоты кешируются в dem-tiles
      const copy = h.slice();
      slot.w.postMessage({ type: 'tile', id, h: copy, z, x, y }, [copy.buffer]);
    });
    if (r.ms) recordMs('рельеф: выравнивание тайла (в воркере)', r.ms[0], `PNG ${r.ms[1]} мс, z${r.ms[2]}`);
    if (r.data) { if (r.patched) stats.patched++; return r.data; }
  }
  if (localStale) { setLevelData(corridors, areaTris); localStale = false; }
  const out = levelled(h, z, x, y);
  if (out !== h) stats.patched++;
  return (await encodeTerrarium(out)).arrayBuffer();
}

/** Обработчик протокола road-dem://<источник>/{z}/{x}/{y}: PNG terrarium. */
export async function roadDemTile(params: { url: string }, abort: AbortController): Promise<{ data: ArrayBuffer }> {
  const m = /^[\w-]+:\/\/([\w-]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
  if (!m) throw new Error(`road-dem url ${params.url}`);
  const [z, x, y] = [Number(m[2]), Number(m[3]), Number(m[4])];
  stats.served++;
  const v = Number(/[?&]v=(\d+)/.exec(params.url)?.[1] ?? version), id = nextTile++;
  inFlight.set(id, v);
  notifyLevelling();
  try { return await roadDemTileImpl(z, x, y, m[1], abort); } finally { inFlight.delete(id); notifyLevelling(); }
}

/**
 * Тайлы рельефа в работе (номер запроса → версия коридоров): пока выравниваются тайлы текущей версии, дороги на
 * рельефе ещё не видны (их закрывает невыровненная поверхность) — индикатор сборки дорог горит.
 */
const inFlight = new Map<number, number>();
let nextTile = 1;
let levellingListener: ((busy: boolean) => void) | undefined;
let levellingBusy = false;
function notifyLevelling() {
  let busy = false;
  if (corridors.length || areaTris.length) for (const v of inFlight.values()) if (v === version) { busy = true; break; }
  if (busy !== levellingBusy) { levellingBusy = busy; levellingListener?.(busy); }
}
/** Слушатель «идёт выравнивание рельефа по дорогам текущей версии». */
export function onRoadTerrainBusy(cb: (busy: boolean) => void) { levellingListener = cb; }

async function roadDemTileImpl(z: number, x: number, y: number, source: string, abort: AbortController): Promise<{ data: ArrayBuffer }> {
  let t = performance.now();
  const h = await demHeights(z, x, y, abort.signal, source);
  recordMs('рельеф: высоты тайла (ожидание)', performance.now() - t);
  if (!h) throw new Error(`DEM нет тайла ${z}/${x}/${y}`);
  t = performance.now();
  const data = await levelledPng(h, z, x, y);
  recordMs('рельеф: выравнивание и PNG (ожидание воркера)', performance.now() - t);
  return { data };
}
