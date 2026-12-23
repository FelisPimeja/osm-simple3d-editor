/// <reference lib="webworker" />
/** Web Worker сборки мостов и тоннелей: на плотной развязке это сотни миллисекунд — не в главном потоке. */
import { buildRoadMesh, clipRoadMesh, finishRoadMesh, roadStages, type Obstacle, type TerrainGrid } from './road-geometry';
import type { LonLat } from '../osm/model';
import type { RoadArea, RoadWay } from '../osm/roads';
import { partitionStats, setPolyOps } from './road-partition';
import { wasmPolyOps, type Clipper2Wasm } from './poly-ops-wasm';

/** ox, oy — начало локальной системы в координатах Меркатора, m — метр в них. */
interface Job { id: number; ways: RoadWay[]; obstacles: Obstacle[]; ox: number; oy: number; m: number; ground: boolean; terrain?: TerrainGrid; areas: RoadArea[]; partitionDebug: number; debug?: boolean; cell?: { key: string; box: [number, number, number, number] } }

/**
 * Разбивка поверхности — на wasm-сборке оригинального Clipper2: JS-порт (clipper2-js) изредка зацикливался, и сборка
 * дорог висла. Задания ждут загрузки модуля; не загрузился — считают на JS-порте.
 */
// Модуль — динамическим импортом: не загрузился (например, dev-сервер со старым кешем зависимостей отвечает 504) —
// воркер не падает целиком, а считает на JS-порте
const ready: Promise<unknown> = Promise.all([import('clipper2-wasm/dist/es/clipper2z.js'), import('clipper2-wasm/dist/es/clipper2z.wasm?url')])
  .then(([f, url]) => (f.default as (o: object) => Promise<Clipper2Wasm>)({ locateFile: () => url.default }))
  .then((C) => { setPolyOps(wasmPolyOps(C)); console.info('дороги: разбивка поверхности на clipper2-wasm'); })
  .catch((err) => console.warn('дороги: clipper2-wasm не загрузился — разбивка на clipper2-js:', err));
/** Задания — по очереди (каждое ждёт предыдущее и загрузку wasm). */
let queue = ready;

/** Последнее пришедшее задание: более раннее, ещё не начатое, устарело (набор путей сменился) — не считаем. */
let latest = 0;
/** Ячейки, нужные сейчас: задание ячейки, ушедшей из набора до начала, не считаем. */
let wanted = new Set<string>();
self.onmessage = (e: MessageEvent<Job | { wanted: string[] }>) => {
  if ('wanted' in e.data) { wanted = new Set(e.data.wanted); return; }
  const job = e.data;
  if (!job.cell) latest = Math.max(latest, job.id);
  const stale = () => (job.cell ? !wanted.has(job.cell.key) : job.id < latest);
  // Перед заданием — выход в цикл событий: цепочка промисов идёт микрозадачами, и без этого новый список нужных ячеек
  // (сообщение — макрозадача) не доходил, пока очередь не опустеет: устаревшие задания считались по ~2 с каждое
  queue = queue.then(() => new Promise((r) => setTimeout(r, 0))).then(() => (stale() ? self.postMessage({ id: job.id, skipped: true }) : run(job)));
};

function run(job: Job) {
  const { id, ways, obstacles, ox, oy, m, ground, terrain, areas, partitionDebug, debug } = job;
  // То же, что MercatorCoordinate.fromLngLat, без maplibre в воркере
  const toLocal = ([lng, lat]: LonLat): [number, number] => {
    const x = (lng + 180) / 360;
    const y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
    return [(x - ox) / m, -(y - oy) / m];
  };
  // Начало счёта: таймер зависания в главном потоке идёт с этого момента, а не с постановки в очередь
  self.postMessage({ id, started: true });
  const t0 = performance.now();
  const mesh = buildRoadMesh(ways, toLocal, obstacles, ground, terrain, areas, partitionDebug, debug);
  const t1 = performance.now();
  const full = finishRoadMesh(mesh);
  const data = job.cell ? clipRoadMesh(full, job.cell.box) : full;
  const stages = { ...roadStages, 'нормали и рёбра': Math.round(performance.now() - t1), разбивка: { ...partitionStats } };
  const buffers = [...[data.solid, data.glass, data.ground].flatMap((p) => [p.positions.buffer, p.colors.buffer, p.ways.buffer, p.normals!.buffer]), data.edges!.buffer, data.corridors.buffer, data.areaTris.buffer, data.axes.buffer, ...(data.debug ? [data.debug.lines.buffer, data.debug.ribbons.buffer, data.debug.piers.buffer, data.debug.merged.buffer, data.debug.mergedTris.buffer, ...(data.debug.mergedSeams ? [data.debug.mergedSeams.buffer] : []), data.debug.wayHeight.buffer, data.debug.group.buffer] : [])];
  if (data.labelSegments) buffers.push(data.labelSegments.buffer);
  self.postMessage({ id, data, ms: performance.now() - t0, stages }, buffers);
}
