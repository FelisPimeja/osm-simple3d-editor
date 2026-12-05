/// <reference lib="webworker" />
/** Web Worker сборки мостов и тоннелей: на плотной развязке это сотни миллисекунд — не в главном потоке. */
import { buildRoadMesh, finishRoadMesh, type Obstacle, type TerrainGrid } from './road-geometry';
import type { LonLat } from '../osm/model';
import type { RoadArea, RoadWay } from '../osm/roads';
import { setPolyOps } from './road-partition';
import { wasmPolyOps, type Clipper2Wasm } from './poly-ops-wasm';

/** ox, oy — начало локальной системы в координатах Меркатора, m — метр в них. */
interface Job { id: number; ways: RoadWay[]; obstacles: Obstacle[]; ox: number; oy: number; m: number; ground: boolean; terrain?: TerrainGrid; areas: RoadArea[]; partitionDebug: number }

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

self.onmessage = (e: MessageEvent<Job>) => { queue = queue.then(() => run(e.data)); };

function run(job: Job) {
  const { id, ways, obstacles, ox, oy, m, ground, terrain, areas, partitionDebug } = job;
  // То же, что MercatorCoordinate.fromLngLat, без maplibre в воркере
  const toLocal = ([lng, lat]: LonLat): [number, number] => {
    const x = (lng + 180) / 360;
    const y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
    return [(x - ox) / m, -(y - oy) / m];
  };
  const data = finishRoadMesh(buildRoadMesh(ways, toLocal, obstacles, ground, terrain, areas, partitionDebug));
  const buffers = [...[data.solid, data.glass, data.ground].flatMap((p) => [p.positions.buffer, p.colors.buffer, p.ways.buffer, p.normals!.buffer]), data.edges!.buffer, data.corridors.buffer, data.areaTris.buffer, data.axes.buffer];
  self.postMessage({ id, data }, buffers);
}
