import * as THREE from 'three';
import { CONTRAST, lit, toneMapping } from './look';
import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from 'maplibre-gl';
import type { LonLat } from '../osm/model';
import { isBridge, isTunnel, nearElevated, roadLevel, type RoadArea, type RoadWay } from '../osm/roads';
import { perfMark, recordMs, timed } from '../perf';
import { SUN, type ShadeCasters } from './ground-shade';
import { RoadShadowMap, roadShadow, roadShadowVertex, roadShadowFragment } from './road-shadow-map';
import { buildVolumes, depthClamp, VOLUME_MATERIALS } from './shadow-volumes';
import { buildRoadMesh, clipRoadMesh, finishRoadMesh, indoorPavementClass, isEmbankmentFace, isParapetFace, isRailFace, MAT_ROAD, type Obstacle, type RoadMeshData, type RoadPart, type TerrainGrid } from './road-geometry';
import { ground as terrainGround } from './ground';
import { roadCellStore } from './road-cell-store';
import { roadCellInputs, roadElevationContext } from './road-cell-context';
import { indoorRoadLift, indoorRoadLiftShader, tramRailLift, ROAD_DEPTH_OFFSET } from './indoor-road-lift';
import { buildParapetShadows, parapetShadowFragment } from './parapet-shadows';
import { EmbankmentSurface } from './embankment-surface';

/** Шаг решётки отметок для профиля дорог, м (DEM z15 — ~3 м), и наибольшее число узлов по стороне. */
const TERRAIN_STEP_M = 5;
const TERRAIN_MAX_SIDE = 800;

function roadBounds(ways: RoadWay[], areas: RoadArea[]): [number, number, number, number] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const extend = (points: LonLat[]) => {
    for (const [x, y] of points) {
      w = Math.min(w, x); s = Math.min(s, y);
      e = Math.max(e, x); n = Math.max(n, y);
    }
  };
  for (const way of ways) extend(way.coords);
  for (const area of areas) for (const polygon of area.polygons) extend(polygon.outer);
  return [w, s, e, n];
}

/** Отметки рельефа под путями и площадями на решётке в метрах сцены. */
export function terrainGrid(ways: RoadWay[], areas: RoadArea[], ox: number, oy: number, m: number): TerrainGrid | undefined {
  if (!terrainGround.on) return;
  const [w, s, e, n] = roadBounds(ways, areas);
  // A planned cell may contain only obstacles after clipping, without any road geometry.
  if (![w, s, e, n].every(Number.isFinite)) return;
  const sw = MercatorCoordinate.fromLngLat([w, s]), ne = MercatorCoordinate.fromLngLat([e, n]);
  const x0 = (sw.x - ox) / m - 30, x1 = (ne.x - ox) / m + 30;
  const y0 = (oy - sw.y) / m - 30, y1 = (oy - ne.y) / m + 30;
  const step = Math.max(TERRAIN_STEP_M, (x1 - x0) / TERRAIN_MAX_SIDE, (y1 - y0) / TERRAIN_MAX_SIDE);
  const nx = Math.ceil((x1 - x0) / step) + 1, ny = Math.ceil((y1 - y0) / step) + 1;
  const h = new Float32Array(nx * ny);
  // Долгота — по столбцу, широта — по строке (Меркатор разделим): без объекта координат на каждый из сотен тысяч узлов
  const lngs = Float64Array.from({ length: nx }, (_, i) => (ox + (x0 + i * step) * m) * 360 - 180);
  const lats = Float64Array.from({ length: ny }, (_, j) => (360 / Math.PI) * Math.atan(Math.exp((180 - (oy - (y0 + j * step) * m) * 360) * Math.PI / 180)) - 90);
  const p: [number, number] = [0, 0];
  for (let j = 0; j < ny; j++) {
    p[1] = lats[j];
    for (let i = 0; i < nx; i++) { p[0] = lngs[i]; h[j * nx + i] = terrainGround.at(p); }
  }
  return { x0, y0, step, nx, ny, h };
}

// Сдвиг глубины (как у оболочек зданий): рёбра на гранях не тонут в них
const parapetShadowTriangles = { value: null as THREE.DataTexture | null };
const SOLID = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...ROAD_DEPTH_OFFSET });
const ROAD_VOLUME_CAPS = VOLUME_MATERIALS.caps.map(material =>
  Object.assign(material.clone(), ROAD_DEPTH_OFFSET, { polygonOffsetUnits: ROAD_DEPTH_OFFSET.polygonOffsetUnits + 3 }));
/** Рёбра мостов — как у зданий: без них светлые настил, борта и опоры сливались между собой. */
const EDGES = new THREE.LineBasicMaterial({ color: 0x3a3a3a, transparent: true, opacity: 0.55 });
const edgeGeometry = (e: Float32Array) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(e, 3)); return g; };

/**
 * Дороги на земле, без теней и рёбер. Сдвиг глубины — к камере: лента лежит над рельефом на десятки сантиметров, а
 * издалека точности буфера глубины на это не хватает, и рельеф перекрывал ленту.
 */
const GROUND = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
const GLASS = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false });
/** Цвета как у зданий: выделенное, монохром непрозрачного и стекла. */
const HIGHLIGHT = new THREE.Color('#97beff');
/** Подсветка выделенного пути поверх покрытия: полоса по его оси во всю ширину. */
const SELECTED_AXIS = new THREE.MeshBasicMaterial({ color: HIGHLIGHT, transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

/**
 * Высота для градиента тени мостов, м: огромная — градиента нет, тень полной силы, как у основания здания (у здания тень
 * светлеет к своему концу, а полотно висит над землёй — его тень и есть «основание»).
 */
const BRIDGE_SHADE_HEIGHT = 1e6;
/** Полотно ниже этого над землёй, м, тени не даёт: подходы у земли и их низ дают тёмные пятна рядом с дорогой. */
const BRIDGE_SHADE_LIFT = 1;

/**
 * Полотно в тени другого (развязка в несколько уровней): поверх — затемнение там, где трафарет теневых объёмов ≠ 0.
 * Глубина — та же, что у полотна (Equal), поэтому ложится только на него.
 */
const DECK_SHADE = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, depthWrite: false, depthFunc: THREE.EqualDepth,
  ...ROAD_DEPTH_OFFSET,
  // Consume the shadow mask after the first visible receiver fragment.
  // Coplanar road ribbons and junction fills can share the same receiver pixel.
  stencilWrite: true, stencilFunc: THREE.NotEqualStencilFunc, stencilRef: 0, stencilFuncMask: 0xff, stencilWriteMask: 0xff,
  stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.ZeroStencilOp });
// Keep the centimetre-scale mesh separation at close range. At lower zoom,
// give indoor pavement and tram rails additional clearance without rebuilding the mesh.
for (const material of [SOLID, DECK_SHADE]) {
  material.customProgramCacheKey = () => material === SOLID ? 'road-lit' : 'road-volume-shadow';
  material.onBeforeCompile = shader => {
    shader.uniforms.indoorRoadLift = indoorRoadLift;
    shader.uniforms.tramRailLift = tramRailLift;
    Object.assign(shader.uniforms, roadShadow, { parapetShadowTriangles });
    shader.vertexShader = indoorRoadLiftShader + roadShadowVertex + shader.vertexShader.replace(
      '#include <project_vertex>',
      `transformed.z += pavementLift();
      parapetReceiverData = parapetReceiver;
      parapetReceiverPosition = transformed;
      vec3 sun = vec3(${SUN.toArray().map(n => n.toFixed(7)).join(',')});
      float facing = dot(normal, sun);
      vec3 bias = normal * (facing < 0.0 ? -0.08 : 0.08);
      // Vertical faces turned away from the sun receive no direct light.
      // Their thin top edges can fall between depth-map samples.
      float wall = 1.0 - smoothstep(0.02, 0.12, abs(normal.z));
      roadShadowWallFacing = vec2(facing, wall);
      roadShadowPosition = (roadShadowMatrix * vec4(transformed + bias, 1.0)).xyz * 0.5 + 0.5;
      #include <project_vertex>`,
    );
    shader.uniforms.roadShadowOpacity = { value: CONTRAST.shadow };
    shader.fragmentShader = parapetShadowFragment + roadShadowFragment + 'uniform float roadShadowOpacity;\n' + shader.fragmentShader.replace(
      '#include <colorspace_fragment>',
      material === SOLID
        ? '#include <colorspace_fragment>\ngl_FragColor.rgb *= 1.0 - roadShade() * roadShadowOpacity;'
        : `#include <colorspace_fragment>
          // Use the receiver's actual Lambert lighting, as building shadows do.
          // Already unlit sides receive no additional full-strength darkening.
          float direct = dot(reflectedLight.directDiffuse, vec3(1.0));
          float total = dot(reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3(1.0));
          float coverage = max(roadShade(), clamp(4.0 * direct / max(total, 1e-4), 0.0, 1.0));
          gl_FragColor.rgb *= 1.0 - coverage * roadShadowOpacity;`,
    );
  };
}

/** Отладка дорог (панель, только dev): своя группа в сцене слоя, строится из RoadMeshData.debug каждой сборки. */
export interface RoadsDebugHook {
  readonly group: THREE.Object3D;
  /**
   * ways — пути сборки; all — все пути показанных тайлов (не вошедшие в сборку рисуются на земле), at — точка
   * в локальных метрах сборки с отметкой земли.
   */
  install(data: RoadMeshData, ways: RoadWay[], all: RoadWay[], at: (p: LonLat) => [number, number, number]): void;
  clear(): void;
  /** Скрыть модель дорог (полотно и рёбра) — видна только отладка. */
  hideModel(): boolean;
  /** Ключ фильтра модели по видам путей ('' — без фильтра) и сам фильтр по метке треугольника (RoadPart.ways). */
  filterKey(): string;
  /** Центр карты в локальных метрах сборки (каждый кадр): по нему прячутся дальние точки концов линий. */
  setCenter?(x: number, y: number): void;
  modelFilter(): ((label: number) => boolean) | undefined;
}

/** Выбираемое в слое дорог: путь (мост, тоннель, подход, дорога) или площадь покрытия. key — «way/1», «relation/2». */
export interface RoadPick { key: string; type: 'node' | 'way' | 'relation'; id: number; tags: Record<string, string>; way?: RoadWay; area?: RoadArea }
const pickOfWay = (w: RoadWay): RoadPick => ({ key: `way/${w.id}`, type: 'way', id: w.id, tags: w.tags, way: w });
const pickOfArea = (a: RoadArea): RoadPick => ({ key: `${a.type}/${a.id}`, type: a.type, id: a.id, tags: a.tags, area: a });

let worker: Worker | undefined;
/** Воркер упал (не загрузился его модуль и т. п.) — больше его не создаём. */
let workerFailed = false;
let nextJob = 1;
const jobs = new Map<number, (data: RoadMeshData | undefined) => void>();
/** Как пересобрать задание без разбиения поверхности (если воркер завис). */
const retries = new Map<number, () => void>();
/** Запуск таймера зависания задания — когда воркер за него взялся (задания ячеек стоят в очереди друг за другом). */
const starts = new Map<number, () => void>();

/** Сборка в воркере (без воркера или при его ошибке — в главном потоке). ox, oy — начало, m — метр (Меркатор). */
function buildAsync(ways: RoadWay[], obstacles: Obstacle[], ox: number, oy: number, m: number, ground: boolean, terrain: TerrainGrid | undefined, areas: RoadArea[], partitionDebug: number, debug = false, cell?: CellJob): Promise<RoadMeshData | undefined> {
  const clip = (d: RoadMeshData, c?: CellJob) => (c ? clipRoadMesh(d, c.box) : d);
  const local = () => clip(finishRoadMesh(buildRoadMesh(ways, ([lng, lat]: LonLat): [number, number] => {
    const c = MercatorCoordinate.fromLngLat({ lng, lat }, 0);
    return [(c.x - ox) / m, -(c.y - oy) / m];
  }, obstacles, ground, terrain, areas, partitionDebug, debug)), cell);
  // Без воркера или после его ошибки — в главном потоке (новый воркер после ошибки падал бы так же — по кругу)
  if (typeof Worker === 'undefined' || workerFailed) return Promise.resolve(local());
  if (!worker) {
    worker = new Worker(new URL('./road-geometry-worker.ts', import.meta.url), { type: 'module' });
    // Нужные ячейки — сразу: список, посланный до создания воркера, иначе потерялся бы (задания ячеек пропускались)
    worker.postMessage({ wanted: wantedCells });
    worker.onmessage = (e: MessageEvent<{ id: number; data?: RoadMeshData; ms?: number; stages?: Record<string, number>; skipped?: boolean; started?: boolean }>) => {
      if (e.data.started) { starts.get(e.data.id)?.(); starts.delete(e.data.id); return; }
      // skipped — задание устарело до начала (за ним уже новое): ответа-сборки нет
      if (!e.data.skipped) recordMs('дороги: сборка в воркере', e.data.ms!, JSON.stringify(e.data.stages));
      jobs.get(e.data.id)?.(e.data.data);
      jobs.delete(e.data.id);
    };
    worker.onerror = (e) => {
      console.warn('дороги: ошибка воркера — дальше сборка в главном потоке:', e.message);
      worker?.terminate();
      worker = undefined;
      workerFailed = true;
      // Задания этого воркера — заново (без разбиения): иначе их ответ не придёт и индикатор сборки не погаснет
      const stuck = [...retries.values()];
      jobs.clear(); starts.clear();
      retries.clear();
      for (const r of stuck) r();
    };
  }
  const id = nextJob++;
  return new Promise((resolve) => {
    // Страховка: разбиение поверхности (Clipper2) на редких сочетаниях краёв зацикливается — воркер не отвечает.
    // Через BUILD_TIMEOUT_MS он останавливается, это и стоявшие за ним задания — заново без разбиения (ленты внахлёст).
    // Без разбиения тоже не уложилась — сдаёмся (undefined: индикатор гаснет), иначе слой ждал бы ответа вечно
    const retry = () => { void buildAsync(ways, obstacles, ox, oy, m, ground, terrain, areas, 0, debug, cell).then(resolve); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    starts.set(id, () => { timer = setTimeout(() => {
      if (!jobs.has(id)) return;
      // Задание для разбора (dev): globalThis.roadHungJob — повторить в отдельном воркере
      if (import.meta.env.DEV) (globalThis as unknown as { roadHungJob: unknown }).roadHungJob = { ways, obstacles, ox, oy, m, ground, terrain, areas, partitionDebug, debug };
      if (partitionDebug) console.warn(`дороги: сборка с разбиением поверхности не уложилась в ${BUILD_TIMEOUT_MS / 1000} с — воркер перезапущен, поверхность без разбиения`);
      else console.error(`дороги: сборка без разбиения не уложилась в ${BUILD_TIMEOUT_MS / 1000} с — воркер перезапущен, сборка пропущена`);
      if (!partitionDebug) retries.set(id, () => resolve(undefined));
      worker?.terminate();
      worker = undefined;
      const stuck = [...retries.values()];
      jobs.clear(); starts.clear();
      retries.clear();
      for (const r of stuck) r();
    }, BUILD_TIMEOUT_MS); });
    retries.set(id, retry);
    jobs.set(id, (data) => { clearTimeout(timer); starts.delete(id); retries.delete(id); resolve(data); });
    worker!.postMessage({ id, ways, obstacles, ox, oy, m, ground, terrain, areas, partitionDebug, debug, cell });
  });
}
/** Задание ячейки: ключ (по нему воркер узнаёт, нужна ли она ещё) и её рамка в локальных м. */
interface CellJob { key: string; box: [number, number, number, number] }
/** Ячейки, нужные сейчас: воркер не считает задания ушедших до начала. */
let wantedCells: string[] = [];
function postWanted(keys: string[]) { wantedCells = keys; worker?.postMessage({ wanted: keys }); }

/**
 * Сборка по ячейкам: сеть режется на квадраты CELL_M, каждый собирается по путям в нём и в запасе HALO_M вокруг
 * (профиль моста зависит от путей в сотнях метров — при запасе 300 м ячейка совпадала с цельной сборкой треугольник
 * в треугольник), из результата берётся только своё. Собранные ячейки — в кэше по хешу их входов: возврат к уже
 * собранному месту, подгрузка соседнего тайла вдали — без пересборки. Все ячейки — в одной системе с началом на
 * сетке ANCHOR_M (координаты кэша не зависят от охвата сети).
 */
const CELL_M = 1000;
const HALO_M = 400;
/** Запас для наземной сети (разбивка поверхности локальна: на замерах хватало 75 м); мосты и подходы — HALO_M. */
const GROUND_HALO_M = 100;
const ANCHOR_M = 20_000;
/** Сколько собранных ячеек держать в памяти (ячейка — единицы МБ). */
const CELL_CACHE = 40;
interface CellOut { data: RoadMeshData; ways: RoadWay[]; areas: RoadArea[] }
/** Хеш строки (FNV-1a, два 32-битных прохода) — ключ кэша ячейки. */
function strHash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
/** Хеш пути: теги и координаты (тайл перезагрузили с правкой с сервера — тот же id, другой путь). */
const wayHashes = new WeakMap<object, string>();
function wayHash(w: RoadWay): string {
  let h = wayHashes.get(w);
  if (!h) { h = strHash(JSON.stringify(w.tags) + w.nodes.join(',') + `|${w.elevators?.join(',') ?? ''}|${w.entrances?.join(',') ?? ''}|` + w.coords.map((c) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`).join(';')); wayHashes.set(w, h); }
  return h;
}
function areaHash(a: RoadArea): string {
  let h = wayHashes.get(a);
  if (!h) { h = strHash(JSON.stringify(a)); wayHashes.set(a, h); }
  return h;
}

/** Сколько ждать воркер с разбиением поверхности, мс (обычная сборка — около секунды). */
const BUILD_TIMEOUT_MS = 15_000;

/** Сшить ячейки: части — подряд, номера путей и площадей (у треугольников и осей) — в общие списки. */
function mergeCells(outs: CellOut[]): { data: RoadMeshData; ways: RoadWay[]; areas: RoadArea[] } {
  const ways: RoadWay[] = [], areas: RoadArea[] = [], wayIdx = new Map<number, number>(), areaIdx = new Map<string, number>();
  const maps = outs.map((o) => ({
    w: o.ways.map((r) => { let i = wayIdx.get(r.id); if (i === undefined) { wayIdx.set(r.id, i = ways.length); ways.push(r); } return i; }),
    a: o.areas.map((r) => { const k = `${r.type}/${r.id}`; let i = areaIdx.get(k); if (i === undefined) { areaIdx.set(k, i = areas.length); areas.push(r); } return i; }),
  }));
  /** Номер пути (≥ 0), площади (−(i + 1)) или материал (≥ MAT_ROAD) — в общий. */
  const remap = (v: number, k: number) => (v >= MAT_ROAD ? v : v >= 0 ? maps[k].w[v] ?? v : -((maps[k].a[-v - 1] ?? -v - 1) + 1));
  const cat = (arrs: Float32Array[]) => { const o = new Float32Array(arrs.reduce((n, a) => n + a.length, 0)); let at = 0; for (const a of arrs) { o.set(a, at); at += a.length; } return o; };
  const part = (pick: (d: RoadMeshData) => RoadPart): RoadPart => {
    const ps = outs.map((o) => pick(o.data));
    const ids = new Int32Array(ps.reduce((n, p) => n + p.ways.length, 0));
    let at = 0;
    ps.forEach((p, k) => { for (let t = 0; t < p.ways.length; t++) ids[at++] = remap(p.ways[t], k); });
    return { positions: cat(ps.map((p) => p.positions)), colors: cat(ps.map((p) => p.colors)), normals: cat(ps.map((p) => p.normals!)), ways: ids };
  };
  const axes = cat(outs.map((o, k) => { const a = o.data.axes.slice(); for (let i = 6; i < a.length; i += 9) a[i] = remap(a[i], k); return a; }));
  const drawn = new Set<number>();
  for (const o of outs) for (const p of [o.data.solid, o.data.glass, o.data.ground]) for (const v of p.ways) if (v >= 0 && v < MAT_ROAD) drawn.add(o.ways[v]?.id ?? -1);
  // Отладка: номера путей отрезков и опор — в общие, высоты и полотна путей — из ячеек (у общего пути одинаковы)
  let debug: RoadMeshData['debug'];
  if (outs.length && outs.every((o) => o.data.debug)) {
    const wayHeight = new Float32Array(ways.length).fill(NaN), group = new Int32Array(ways.length).fill(-1);
    outs.forEach((o, k) => o.data.debug!.wayHeight.forEach((h, i) => {
      const g = maps[k].w[i];
      if (g === undefined) return;
      if (Number.isNaN(wayHeight[g])) wayHeight[g] = h;
      const r = o.data.debug!.group[i];
      if (group[g] < 0 && r >= 0) group[g] = maps[k].w[r] ?? -1;
    }));
    debug = {
      lines: cat(outs.map((o, k) => { const a = o.data.debug!.lines.slice(); for (let i = 6; i < a.length; i += 10) a[i] = remap(a[i], k); return a; })),
      ribbons: cat(outs.map((o) => o.data.debug!.ribbons)),
      merged: cat(outs.map((o) => o.data.debug!.merged ?? new Float32Array(0))),
      mergedTris: cat(outs.map((o) => o.data.debug!.mergedTris ?? new Float32Array(0))),
      mergedSeams: cat(outs.map((o) => o.data.debug!.mergedSeams ?? new Float32Array(0))),
      piers: cat(outs.map((o, k) => { const a = o.data.debug!.piers.slice(); for (let i = 4; i < a.length; i += 5) a[i] = remap(a[i], k); return a; })),
      wayHeight, group,
    };
  }
  return {
    data: {
      debug,
      solid: part((d) => d.solid), glass: part((d) => d.glass), ground: part((d) => d.ground),
      corridors: cat(outs.map((o) => o.data.corridors)), areaTris: cat(outs.map((o) => o.data.areaTris)), axes,
      labelSegments: cat(outs.map(o => o.data.labelSegments ?? new Float32Array(0))),
      edges: cat(outs.map((o) => o.data.edges ?? new Float32Array(0))), ways: drawn.size, cuts: outs.flatMap((o) => o.data.cuts),
    },
    ways, areas,
  };
}

/**
 * Custom layer MapLibre: мосты, тоннели и развязки из дорог загруженных тайлов (эксперимент).
 * Вся сеть — одна сцена с началом в центре её охвата: пандус и его мост могут лежать в разных тайлах.
 */
export class RoadsLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  private map?: MlMap;
  private renderer?: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly debugScene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private model = new THREE.Matrix4();
  /** Начало локальной системы сборки и метр в единицах Меркатора. */
  private origin = new MercatorCoordinate(0, 0, 0);
  private metre = 1;
  private meshes: THREE.Mesh[] = [];
  private edges: THREE.LineSegments[] = [];
  /** Для клика: части сборки и пути, на которые ссылаются их треугольники. */
  private parts: RoadPart[] = [];
  private ways: RoadWay[] = [];
  /** Оси путей под покрытием (RoadMeshData.axes) и полоса подсветки выделенного. */
  private axes: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private selAxis: THREE.Mesh | undefined;
  /** Площади покрытия последней сборки: треугольник с меткой -(i + 1) — площадь i. */
  private areas: RoadArea[] = [];
  /** Набор путей последней сборки — чтобы не пересобирать то же самое. */
  private signature = '';
  /** Собранные ячейки (LRU: последние использованные — в конце) и считающиеся сейчас. */
  private cellCache = new Map<string, CellOut>();
  private cellPending = new Set<string>();
  /** Последняя собранная версия ячейки (по её месту и виду сборки) — замена, пока считается новая. */
  private cellLast = new Map<string, string>();
  /** Начало системы ячеек (см. ANCHOR_M). */
  private cellOrigin: MercatorCoordinate | undefined;
  /** Ячейки текущей сборки: ключи и начало системы; сколько попаданий в кэш (dev, для замеров). */
  /** Входы путей прошлой сборки (id.rev.hash): изменившиеся пути — их ячейки считаются первыми. */
  private cellWayKeys = new Set<string>();
  private cellPlan: { keys: string[]; boxes: [number, number, number, number][]; region: [number, number, number, number][]; fallback: (string | undefined)[]; origin: MercatorCoordinate; m: number; onTerrain: boolean; shown: RoadWay[]; signature: string } | undefined;
  cellStats = { hits: 0, built: 0 };
  private mergeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Сколько путей нарисовано. */
  drawnWays = 0;
  /** Полосы поднятого полотна в координатах Меркатора: ax, ay, bx, by, полуширина — для вырубки деревьев. */
  treeCuts: Float64Array = new Float64Array(0);
  /** Коридоры дорог на рельефе (Меркатор, см. road-terrain) — для выравнивания рельефа; пусто — не выравнивать. */
  onCorridors?: (c: Float64Array, tris: Float64Array) => void;
  onEmbankments?: (surface: EmbankmentSurface) => void;
  /** Вызывается, когда собрана новая сеть (например, чтобы вырубить деревья под мостами). */
  onBuilt?: () => void;
  /** Идёт ли сборка сети в воркере (для индикатора «Строю дороги»). */
  onBusy?: (busy: boolean) => void;
  /** Оси смещённых дорог, известная территория и ещё не собранные ячейки — в Меркаторе. */
  onLabelSegments?: (segments: Float64Array, region: [number, number, number, number][], pending: [number, number, number, number][]) => void;
  /** Скрыт ли слой сейчас (например, в режиме здания карта убрана): не рисуется и не кликается. */
  hidden: () => boolean = () => false;
  private enabled = false;
  private bridges = true;
  private tunnels = true;
  /** Слой дорог: все дороги, на земле — плоскими лентами. */
  private ground = false;
  private monochrome = false;
  /** Ключи выделенного (клик, Shift+клик): way/…, relation/… — подсвечены, как выделенное здание. */
  private selectedKeys = new Set<string>();
  private debugHook?: RoadsDebugHook;
  /** Применённый к мешам фильтр видов (ключ из debugHook.filterKey; '#' — применить заново). */
  private filterKey = '';

  constructor(readonly id: string) {
    const hemi = lit(new THREE.HemisphereLight(0xffffff, 0xc4c2bc, 1.6));
    hemi.position.set(0, 0, 1);
    const sun = lit(new THREE.DirectionalLight(0xffffff, 1.8));
    sun.position.set(-0.5, -1, 1.5);
    this.scene.add(hemi, sun);
  }

  onAdd(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
  }

  onRemove() {
    this.clear();
    this.roadShadows.dispose();
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  render(_gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    if (!this.enabled || !this.renderer || !this.meshes.length || this.hidden()) return;
    const main = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]);
    this.camera.projectionMatrix = main.multiply(this.model);
    const model = !this.modelHidden;
    if (this.debugHook?.setCenter && this.map) {
      const c = MercatorCoordinate.fromLngLat(this.map.getCenter(), 0);
      this.debugHook.setCenter((c.x - this.origin.x) / this.metre, -(c.y - this.origin.y) / this.metre);
    }
    const fk = this.debugHook?.filterKey() ?? '';
    if (fk !== this.filterKey) { this.filterKey = fk; this.applyFilter(this.debugHook?.modelFilter()); }
    // Рёбра полотна путям не принадлежат — при фильтре видов их не показываем
    for (const o of this.meshes) o.visible = model;
    for (const o of this.edges) o.visible = model && !fk;
    if (this.selAxis) this.selAxis.visible = model;
    this.renderer.resetState();
    toneMapping(this.renderer);
    const zoom = this.map!.getZoom();
    const clearanceScale = THREE.MathUtils.clamp((22 - zoom) / 4, 0, 1);
    indoorRoadLift.value = 0.088 * clearanceScale;
    tramRailLift.value = 0.19 * clearanceScale;
    roadShadow.roadShadowEnabled.value = 0;
    parapetShadowTriangles.value = this.parapetShadows ?? null;
    // With depth clamping, road-to-road shadows use the same geometric
    // volumes as building shadows. Keep the depth map for the fallback path.
    if (model && !(this.volumes && depthClamp(_gl))) {
      const center = MercatorCoordinate.fromLngLat(this.map!.getCenter(), 0);
      const canvas = this.renderer.domElement;
      const mpp = 1 / (this.metre * 512 * 2 ** zoom);
      this.roadShadows.update(this.renderer, (center.x - this.origin.x) / this.metre,
        (this.origin.y - center.y) / this.metre, Math.max(canvas.clientWidth, canvas.clientHeight) * mpp * 1.5);
    }
    this.renderer.render(this.scene, this.camera);
    if (model) this.deckShadows(_gl);
  }

  /** Draw after the building layer has composited ground shadows into the map. */
  renderDebug(options: CustomRenderMethodInput) {
    if (!this.debugHook || !this.enabled || !this.renderer || !this.meshes.length || this.hidden()) return;
    this.camera.projectionMatrix = new THREE.Matrix4()
      .fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]).multiply(this.model);
    this.renderer.resetState();
    toneMapping(this.renderer);
    this.renderer.render(this.debugScene, this.camera);
  }

  /** Подключить (или снять — undefined) отладку дорог; сборка нужна заново — с отладочными данными. */
  setDebug(hook: RoadsDebugHook | undefined) {
    if (hook === this.debugHook) return;
    if (this.debugHook) { this.debugHook.clear(); this.debugScene.remove(this.debugHook.group); }
    this.debugHook = hook;
    if (hook) this.debugScene.add(hook.group);
    this.signature = '';
    this.map?.triggerRepaint();
  }

  /** Треугольники модели — только прошедшие фильтр (индексом); без фильтра — все. Тени берут те же меши. */
  private applyFilter(f: ((label: number) => boolean) | undefined) {
    for (const mesh of this.meshes) {
      const part = this.parts[mesh.userData.part as number];
      if (!part) continue;
      if (!f) { mesh.geometry.setIndex(null); continue; }
      const idx: number[] = [];
      for (let t = 0; t < part.ways.length; t++) if (f(part.ways[t])) idx.push(t * 3, t * 3 + 1, t * 3 + 2);
      mesh.geometry.setIndex(idx);
    }
    if (this.stairGroundShadow) {
      const idx: number[] = [];
      if (f) this.stairGroundShadowWays.forEach((way, t) => { if (f(way)) idx.push(t * 3, t * 3 + 1, t * 3 + 2); });
      this.stairGroundShadow.geometry.setIndex(f ? idx : null);
    }
  }

  /** Модель дорог скрыта отладкой: не рисуется и не даёт теней. */
  get modelHidden(): boolean { return !!this.debugHook?.hideModel(); }

  /** Локальные метры сборки → clip space (для подбора отладочных объектов). */
  get viewProjection(): THREE.Matrix4 { return this.camera.projectionMatrix; }
  repaint() { this.map?.triggerRepaint(); }

  /** Теневые объёмы верха полотна (по сборке). */
  private volumes?: { caps: THREE.Mesh; sides: THREE.Mesh };
  private readonly roadShadows = new RoadShadowMap();
  private parapetShadows?: THREE.DataTexture;
  private stairGroundShadow?: THREE.Mesh;
  private stairGroundShadowWays: number[] = [];
  /** Чужие теневые объёмы (здания): их тень тоже ложится на полотно. */
  otherVolumes?: () => { caps: THREE.Mesh; sides: THREE.Mesh; model: THREE.Matrix4 }[];
  /**
   * Тени от зданий и дорог на полотно: объёмы записываются в трафарет (z-fail), затем полотно затемняется
   * там, где трафарет ≠ 0. Общий трафарет MapLibre очищается после прохода.
   */
  private deckShadows(gl: WebGL2RenderingContext) {
    const solid = this.meshes.find((m) => m.userData.part === 0), renderer = this.renderer!;
    const clamp = depthClamp(gl);
    const own = this.shadowVolumes();
    const volumes = [...(own ? [own] : []), ...(this.otherVolumes?.() ?? [])];
    if (!volumes.length || !solid || !clamp || !this.map) return;
    renderer.resetState();
    gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.enable(clamp.DEPTH_CLAMP_EXT);
    const cam = new THREE.Camera(), main = this.camera.projectionMatrix.clone().multiply(this.model.clone().invert());
    try {
      for (const o of volumes) {
        cam.projectionMatrix = main.clone().multiply(o.model);
        for (const m of ROAD_VOLUME_CAPS) { o.caps.material = m; renderer.render(o.caps, cam); }
        for (const m of VOLUME_MATERIALS.sides) { o.sides.material = m; renderer.render(o.sides, cam); }
      }
    } finally { gl.disable(clamp.DEPTH_CLAMP_EXT); }
    const was = solid.material;
    const hidden = this.scene.children.filter(object => object !== solid && !(object instanceof THREE.Light))
      .map(object => ({ object, visible: object.visible }));
    for (const { object } of hidden) object.visible = false;
    solid.material = DECK_SHADE;
    try { renderer.render(this.scene, this.camera); } finally {
      solid.material = was;
      for (const { object, visible } of hidden) object.visible = visible;
    }
    renderer.resetState();
    gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
    (this.map as unknown as { painter?: { frameRenderContext?: { invalidateTileClippingMasks?: () => void } } })
      .painter?.frameRenderContext?.invalidateTileClippingMasks?.();
  }

  /** Теневые объёмы полотна для трафарета теней зданий: мост затеняет здания под ним. */
  shadowVolumes(): { caps: THREE.Mesh; sides: THREE.Mesh; model: THREE.Matrix4 } | undefined {
    if (!this.enabled || this.hidden() || this.modelHidden || !this.volumes) return;
    return { ...this.volumes, model: this.model };
  }

  /** Use the same caster faces and height cutoff as the ground projection. */
  private buildDeckVolumes({ positions: pos, colors, ways }: RoadPart) {
    const top: number[] = [];
    const mapCasters: number[] = [], owners: number[] = [], stairCasters: number[] = [];
    for (let i = 0; i < pos.length; i += 9) {
      const stairWall = this.ways[ways[i / 9]]?.tags.highway === 'steps' && isParapetFace(colors, i / 9);
      // A wall that reaches the ground must cast all the way to its foot.
      // The road ramp cutoff would leave a detached shadow strip at z=1 m.
      const lift = stairWall ? 0 : BRIDGE_SHADE_LIFT;
      if (stairWall) {
        for (let k = 0; k < 9; k++) stairCasters.push(pos[i + k]);
        this.stairGroundShadowWays.push(ways[i / 9]);
      }
      if (Math.max(pos[i + 2], pos[i + 5], pos[i + 8]) < lift) continue;
      const start = top.length;
      if (Math.min(pos[i + 2], pos[i + 5], pos[i + 8]) >= lift) {
        for (let k = 0; k < 9; k++) top.push(pos[i + k]);
      } else {
        const polygon: number[][] = [];
        for (let k = 0; k < 9; k += 3) {
          const a = i + k, b = i + (k + 3) % 9;
          const az = pos[a + 2], bz = pos[b + 2];
          const above = az >= lift;
          if (above) polygon.push([pos[a], pos[a + 1], az]);
          if (above !== (bz >= lift)) {
            const t = (lift - az) / (bz - az);
            polygon.push([pos[a] + (pos[b] - pos[a]) * t, pos[a + 1] + (pos[b + 1] - pos[a + 1]) * t, lift]);
          }
        }
        for (let k = 1; k + 1 < polygon.length; k++) top.push(...polygon[0], ...polygon[k], ...polygon[k + 1]);
      }
      // Narrow rails alias in the shared depth map, leaving repeated dark patches on the ballast.
      if (!isRailFace(colors, i / 9)) {
        const owner = isParapetFace(colors, i / 9) ? Math.max(0, ways[i / 9] + 1) : 0;
        for (let k = start; k < top.length; k += 3) {
          mapCasters.push(top[k], top[k + 1], top[k + 2]);
          owners.push(owner & 255, (owner >> 8) & 255, (owner >> 16) & 255);
        }
      }
    }
    if (!top.length) return;
    this.roadShadows.setGeometry(Float32Array.from(mapCasters), Uint8Array.from(owners));
    const built = buildVolumes(top, [[0, top.length / 3]]);
    const mesh = (a: Float32Array, material?: THREE.Material) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); const m = new THREE.Mesh(g, material); m.frustumCulled = false; return m; };
    this.volumes = { caps: mesh(built.caps), sides: mesh(built.sides) };
    if (stairCasters.length) {
      this.stairGroundShadow = mesh(Float32Array.from(stairCasters), SOLID);
      this.stairGroundShadow.geometry.computeVertexNormals();
    }
    // Keep the entire closed volume behind its caster, including its sides.
    // A depth-only cap offset leaves side faces intersecting nearly coplanar
    // ramp/junction receivers, so their stencil classification flickers with zoom.
    // Moving along the light ray preserves the projected shadow silhouette.
    for (const volume of [this.volumes.caps, this.volumes.sides]) {
      volume.position.copy(SUN).multiplyScalar(-0.08 / SUN.z);
    }
  }

  /** Непрозрачное полотно для трафарета теней (BuildingsLayer.shadeOccluders): тени с земли не ложатся на мосты. */
  shadeOccluders(): { meshes: THREE.Mesh[]; model: THREE.Matrix4 }[] {
    if (!this.enabled || this.hidden() || this.modelHidden) return [];
    const meshes = this.meshes.filter((m) => m.userData.part === 0);
    return meshes.length ? [{ meshes, model: this.model }] : [];
  }

  /**
   * Тень на земле: непрозрачное полотно мостов и развязок (тоннели — стекло — без тени).
   */
  shadowCasters(): ShadeCasters[] {
    if (!this.enabled || this.hidden() || this.modelHidden) return [];
    const objects = this.meshes.filter((m) => m.userData.part === 0);
    const casters: ShadeCasters[] = objects.length ? [{ objects, model: this.model, height: BRIDGE_SHADE_HEIGHT, lift: BRIDGE_SHADE_LIFT }] : [];
    if (this.stairGroundShadow) casters.push({ objects: [this.stairGroundShadow], model: this.model, height: BRIDGE_SHADE_HEIGHT, lift: 0 });
    return casters;
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) this.clear();
    this.map?.triggerRepaint();
  }

  get isEnabled() { return this.enabled; }

  /** «Убрать цвета» перекрашивает только цвета из тегов — у дорог их нет, цвета остаются. */
  setMonochrome(on: boolean) {
    this.monochrome = on;
    this.paint();
  }

  /** Подсветить пути и площади (ключи way/…, relation/…); пустой список — снять подсветку. */
  select(keys: string[]) {
    if (keys.length === this.selectedKeys.size && keys.every((k) => this.selectedKeys.has(k))) return;
    this.selectedKeys = new Set(keys);
    this.paint();
  }

  /** Цвета вершин: исходные, монохром и подсветка выделенного пути. */
  private paint() {
    const sel = new Set([
      ...this.ways.flatMap((w, i) => (this.selectedKeys.has(`way/${w.id}`) ? [i] : [])),
      ...this.areas.flatMap((a, i) => (this.selectedKeys.has(`${a.type}/${a.id}`) ? [-(i + 1)] : [])),
    ]);
    this.parts.forEach((part, pi) => {
      const attr = this.meshes.find((m) => m.userData.part === pi)?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (!attr) return;
      const out = attr.array as Float32Array;
      for (let t = 0; t < part.ways.length; t++) {
        // Монохром дорог не касается: цвета дорог — по умолчанию, не из тегов
        const c = sel.has(part.ways[t]) ? HIGHLIGHT : undefined;
        for (let k = t * 9; k < t * 9 + 9; k += 3) {
          if (c) { out[k] = c.r; out[k + 1] = c.g; out[k + 2] = c.b; }
          else { out[k] = part.colors[k]; out[k + 1] = part.colors[k + 1]; out[k + 2] = part.colors[k + 2]; }
        }
      }
      attr.needsUpdate = true;
    });
    // Покрытие не принадлежит путям — выделенный путь виден полосой по своей оси
    if (this.selAxis) { this.selAxis.geometry.dispose(); this.scene.remove(this.selAxis); this.selAxis = undefined; }
    const ax = this.axes, quad: number[] = [];
    for (let i = 0; i < ax.length; i += 9) {
      if (!sel.has(ax[i + 6])) continue;
      const dx = ax[i + 3] - ax[i], dy = ax[i + 4] - ax[i + 1], l = Math.hypot(dx, dy) || 1, h = ax[i + 8];
      const nx = (-dy / l) * h, ny = (dx / l) * h;
      const p0 = [ax[i] + nx, ax[i + 1] + ny, ax[i + 2]], p1 = [ax[i + 3] + nx, ax[i + 4] + ny, ax[i + 5]];
      const p2 = [ax[i + 3] - nx, ax[i + 4] - ny, ax[i + 5]], p3 = [ax[i] - nx, ax[i + 1] - ny, ax[i + 2]];
      quad.push(...p3, ...p2, ...p1, ...p3, ...p1, ...p0);
    }
    if (quad.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3));
      this.selAxis = new THREE.Mesh(g, SELECTED_AXIS);
      this.selAxis.renderOrder = 0;
      this.selAxis.frustumCulled = false;
      this.scene.add(this.selAxis);
    }
    this.map?.triggerRepaint();
  }

  /**
   * Что показывать: мосты (и пути выше земли), тоннели (и пути ниже), дороги на земле. Меняется — пересоберём при
   * следующем setRoads.
   */
  setKinds(bridges: boolean, tunnels: boolean, ground = false) {
    if (bridges === this.bridges && tunnels === this.tunnels && ground === this.ground) return;
    this.bridges = bridges;
    this.tunnels = tunnels;
    this.ground = ground;
    this.signature = '';
  }

  /** Пути всех показанных тайлов (с повторами — пути на границе приходят в обоих). */
  /** Сбросить собранные ячейки: следующая сборка — с нуля (отладка). */
  clearCache() {
    void roadCellStore.clear();
    this.cellCache.clear();
    this.cellLast.clear();
    this.signature = '';
  }

  setRoads(all: RoadWay[], obstacles: Obstacle[] = [], allAreas: RoadArea[] = [], region?: [number, number, number, number][]) {
    if (!this.enabled) return;
    const byId = new Map<string, RoadWay>();
    for (const w of all) {
      // Выключенный вид убираем целиком: без него и подходы к нему не поднимаются (не опускаются)
      const level = roadLevel(w.tags);
      if (!this.bridges && (isBridge(w.tags) || level > 0)) continue;
      if (!this.tunnels && (isTunnel(w.tags) || level < 0)) continue;
      byId.set(String(w.id), w);
    }
    // Без слоя дорог — только неплоские пути и подходы к ним
    const ways = this.ground ? [...byId.values()] : nearElevated([...byId.values()]);
    const keys = [...ways].sort((a, b) => a.id - b.id).map((w) => (w.rev ? `${w.id}.${w.rev}` : w.id));
    // Площади покрытия — только со слоем дорог (по разу: на границе тайлов приходят из обоих)
    const areaById = new Map<string, RoadArea>();
    if (this.ground) for (const a of allAreas) areaById.set(`${a.type}/${a.id}`, a);
    const areas = [...areaById.values()];
    // Поверхность дорог — разбивкой на куски встык по материалу (по умолчанию). Отладка: localStorage
    // osm3d.roadPartition = '0' — прежняя сборка наложением лент и площадей
    let partitionDebug = 1;
    try { if (localStorage.getItem('osm3d.roadPartition') === '0') partitionDebug = 0; } catch { /* без хранилища */ }
    // Рельеф: ждём тайлы DEM под дорогами (иначе сборка по нулям, и через секунду — заново); пересборка — только при
    // смене тайлов под дорогами, а не любого пришедшего на экран
    let terrainKey = '-';
    if (terrainGround.on && (ways.length || areas.length)) {
      const [w, s, e, n] = roadBounds(ways, areas);
      const sw = MercatorCoordinate.fromLngLat({ lng: w, lat: s }), ne = MercatorCoordinate.fromLngLat({ lng: e, lat: n });
      const cov = terrainGround.coverage(sw.x, ne.y, ne.x, sw.y);
      if (cov.pending) { this.onBusy?.(true); return; } // придут — Dem.onLoad → новая выборка → setRoads
      terrainKey = cov.key;
    }
    // Отладке нужны и пути вне сборки (все дороги) — их набор тоже в подписи
    const shown = [...byId.values()];
    const debugKey = this.debugHook ? `d${shown.map((w) => w.id).sort((a, b) => a - b).join(',')}` : '';
    const regionKey = region ? region.map((b) => b.map((v) => v.toFixed(5)).join(',')).sort().join(';') : '';
    const obstacleSignature = strHash(obstacles.map(o => `${o.min},${o.top},${o.layer ?? ''},${+!!o.roof},${o.heightKnown ?? ''},${o.surface ?? ''},${+!!o.floorOnly},${JSON.stringify(o.floors ?? {})},${o.rings.map(r => r.map(p => p.join(',')).join(';')).join('/')},${JSON.stringify(o.holes ?? [])}`).sort().join('|'));
    const signature = `${regionKey}${this.debugHook ? 'd' : ''}${partitionDebug}${+this.bridges}${+this.tunnels}${+this.ground}:${terrainKey}:${obstacleSignature}:` + keys.join(',') + '|' + [...areaById.keys()].sort().join(',') + debugKey;
    if (signature === this.signature) return;
    if (import.meta.env.DEV) {
      const [o, n] = [this.signature.split(':'), signature.split(':')];
      perfMark('дороги: новая сборка', ['вид', 'рельеф', 'препятствия', 'пути'].filter((_, i) => o[i] !== n[i]).join(', ') + ` (препятствий ${n[2]}, рельеф ${n[1]})`);
    }
    this.signature = signature;
    if (!ways.length && !areas.length) {
      this.cellPlan = undefined;
      this.clearMeshes();
      this.onEmbankments?.(new EmbankmentSurface());
      this.onBusy?.(false);
      this.onLabelSegments?.(new Float64Array(0), (region ?? []).map(([w, s, e, n]) => {
        const a = MercatorCoordinate.fromLngLat([w, n]), b = MercatorCoordinate.fromLngLat([e, s]);
        return [a.x, a.y, b.x, b.y];
      }), []);
      this.onBuilt?.();
      return;
    }
    this.buildCells(ways, areas, obstacles, partitionDebug, terrainKey, signature, shown, region);
  }

  /** Сборка по ячейкам (см. CELL_M): собранные берутся из кэша, недостающие считаются в воркере по одной. */
  private buildCells(ways: RoadWay[], areas: RoadArea[], obstacles: Obstacle[], partitionDebug: number, terrainKey: string, signature: string, shown: RoadWay[], region?: [number, number, number, number][]) {
    const [w, s, e, n] = roadBounds(ways, areas);
    const c = MercatorCoordinate.fromLngLat({ lng: (w + e) / 2, lat: (s + n) / 2 }, 0);
    // Начало — постоянное, пока сеть рядом с ним: иначе при сдвиге карты номера и ключи всех ячеек менялись бы
    const step = ANCHOR_M * c.meterInMercatorCoordinateUnits();
    if (!this.cellOrigin || Math.max(Math.abs(c.x - this.cellOrigin.x), Math.abs(c.y - this.cellOrigin.y)) > 1.5 * step) this.cellOrigin = new MercatorCoordinate(Math.round(c.x / step) * step, Math.round(c.y / step) * step, 0);
    const origin = this.cellOrigin;
    const m = origin.meterInMercatorCoordinateUnits();
    const toLocal = ([lng, lat]: LonLat): [number, number] => { const q = MercatorCoordinate.fromLngLat({ lng, lat }, 0); return [(q.x - origin.x) / m, -(q.y - origin.y) / m]; };
    type Box = [number, number, number, number];
    const boxOf = (pts: LonLat[], into: Box = [Infinity, Infinity, -Infinity, -Infinity]): Box => {
      for (const p of pts) { const [x, y] = toLocal(p); into[0] = Math.min(into[0], x); into[1] = Math.min(into[1], y); into[2] = Math.max(into[2], x); into[3] = Math.max(into[3], y); }
      return into;
    };
    const areaBox = areas.map((a) => { const b: Box = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of a.polygons) boxOf(p.outer, b); return b; });
    const obstBox = obstacles.map((o) => { const b: Box = [Infinity, Infinity, -Infinity, -Infinity]; for (const r of o.rings) boxOf(r, b); return b; });
    // Ячейки под путями (по отрезкам с шагом в четверть ячейки: длинный путь без узлов внутри ячейки — тоже её) и под площадями
    const cells = new Set<string>();
    const add = (x: number, y: number) => cells.add(`${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`);
    for (const r of ways) {
      let prev: [number, number] | undefined;
      for (const p of r.coords) {
        const q = toLocal(p);
        if (prev) { const k = Math.ceil(Math.hypot(q[0] - prev[0], q[1] - prev[1]) / (CELL_M / 4)); for (let i = 1; i < k; i++) add(prev[0] + (q[0] - prev[0]) * i / k, prev[1] + (q[1] - prev[1]) * i / k); }
        add(q[0], q[1]);
        prev = q;
      }
    }
    for (const b of areaBox) for (let i = Math.floor(b[0] / CELL_M); i <= Math.floor(b[2] / CELL_M); i++) for (let j = Math.floor(b[1] / CELL_M); j <= Math.floor(b[3] / CELL_M); j++) cells.add(`${i},${j}`);
    const obstKeys = new Map<number, string>();
    const obstIndices = new Map(obstacles.map((obstacle, index) => [obstacle, index]));
    const obstKey = (o: Obstacle, k: number) => { let h = obstKeys.get(k); if (h === undefined) obstKeys.set(k, h = strHash(`${o.min},${o.top},${o.layer ?? ''},${+!!o.roof},${o.heightKnown ?? ''},${o.surface ?? ''},${+!!o.floorOnly},${JSON.stringify(o.floors ?? {})},${JSON.stringify(o.holes ?? [])},${o.rings.map((r) => r.map((p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`).join(';')).join('/')}`)); return h; };
    const hit = (b: Box, h: Box) => b[0] <= h[2] && b[2] >= h[0] && b[1] <= h[3] && b[3] >= h[1];
    // Только ячейки над загруженными тайлами: длинный путь уходит за них на километры, строить его там — без окружения
    if (region) {
      const rb = region.map(([rw, rs, re, rn]) => { const p = toLocal([rw, rs]), q = toLocal([re, rn]); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])] as Box; });
      for (const cell of [...cells]) {
        const [i, j] = cell.split(',').map(Number);
        const box: Box = [i * CELL_M, j * CELL_M, (i + 1) * CELL_M, (j + 1) * CELL_M];
        if (!rb.some((r) => hit(box, r))) cells.delete(cell);
      }
    }
    const flags = `floor-surfaces-ramp-grade-path-width|${origin.x},${origin.y}|${this.debugHook ? 'd' : ''}${partitionDebug}${+this.bridges}${+this.tunnels}${+this.ground}|${terrainKey === '-' ? '-' : `area-terrain:${terrainKey}`}`;
    // Мосты, тоннели и всё, что связано с ними по сети (подходы, пути под мостами), — в широкий запас
    const elevated = new Set(nearElevated(ways).map((r) => r.id));
    // Какие ячейки задевает путь — по его отрезкам (рамка длинного косого пути цепляет лишние ячейки, и правка
    // такого пути пересобирала их все); home — ячейки под самим путём, без запаса
    const byCell = new Map<string, RoadWay[]>();
    const home = new Map<string, Set<string>>();
    const wayKey = (r: RoadWay) => `${r.id}.${r.rev ?? ''}.${wayHash(r)}`;
    const changed = new Set(ways.filter((r) => !this.cellWayKeys.has(wayKey(r))).map((r) => r.id));
    for (const r of ways) {
      const pad = elevated.has(r.id) ? HALO_M : GROUND_HALO_M;
      const seen = new Set<string>();
      const pts = r.coords.map(toLocal);
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k], b = pts[Math.min(k + 1, pts.length - 1)];
        const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
        for (let i = Math.floor((x0 - pad) / CELL_M); i <= Math.floor((x1 + pad) / CELL_M); i++) {
          for (let j = Math.floor((y0 - pad) / CELL_M); j <= Math.floor((y1 + pad) / CELL_M); j++) {
            const cell = `${i},${j}`;
            if (seen.has(cell)) continue;
            seen.add(cell);
            const l = byCell.get(cell); if (l) l.push(r); else byCell.set(cell, [r]);
          }
        }
        if (changed.has(r.id)) {
          for (let i = Math.floor(x0 / CELL_M); i <= Math.floor(x1 / CELL_M); i++) {
            for (let j = Math.floor(y0 / CELL_M); j <= Math.floor(y1 / CELL_M); j++) { const cell = `${i},${j}`; const h = home.get(cell); if (h) h.add(String(r.id)); else home.set(cell, new Set([String(r.id)])); }
          }
        }
      }
    }
    this.cellWayKeys = new Set(ways.map(wayKey));
    const elevationContext = roadElevationContext(ways, obstacles, toLocal);
    const jobs: { key: string; box: Box; ways: RoadWay[]; areas: RoadArea[]; obstacles: Obstacle[]; name: string }[] = [];
    for (const cell of cells) {
      const [i, j] = cell.split(',').map(Number);
      const box: Box = [i * CELL_M, j * CELL_M, (i + 1) * CELL_M, (j + 1) * CELL_M];
      const halo: Box = [box[0] - HALO_M, box[1] - HALO_M, box[2] + HALO_M, box[3] + HALO_M];
      const near: Box = [box[0] - GROUND_HALO_M, box[1] - GROUND_HALO_M, box[2] + GROUND_HALO_M, box[3] + GROUND_HALO_M];
      // Входы — в постоянном порядке: порядок тайлов зависит от камеры, а ключ и сборка от него зависеть не должны
      const localWays = byCell.get(cell) ?? [];
      const localObstacles = obstacles.filter((_, k) => hit(obstBox[k], halo));
      const inputs = roadCellInputs(localWays, localObstacles, elevationContext);
      const cw = [...inputs.ways].sort((a, b) => a.id - b.id);
      const ca = areas.filter((_, k) => hit(areaBox[k], near)).sort((a, b) => (a.type === b.type ? a.id - b.id : a.type < b.type ? -1 : 1));
      const co = inputs.obstacles.map(o => ({ o, h: obstKey(o, obstIndices.get(o)!) })).sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0));
      const key = strHash(`${flags}|${cell}|${cw.map(wayKey).join(',')}|${ca.map(areaHash).join(',')}|${co.map((x) => x.h).join('|')}`);
      jobs.push({ key, box, ways: cw, areas: ca, obstacles: co.map((x) => x.o), name: cell });
    }
    const keys = jobs.map((j) => j.key);
    // Пока ячейка с новыми входами считается — на её месте прежняя сборка (иначе дыра на секунды)
    const fallback = jobs.map((j) => (this.cellCache.has(j.key) ? undefined : this.cellLast.get(`${flags}|${j.name}`)));
    for (const j of jobs) if (this.cellCache.has(j.key)) this.cellLast.set(`${flags}|${j.name}`, j.key);
    const regionMercator: [number, number, number, number][] = (region ?? [[w, s, e, n]]).map(([rw, rs, re, rn]) => {
      const a = MercatorCoordinate.fromLngLat([rw, rn]), b = MercatorCoordinate.fromLngLat([re, rs]);
      return [a.x, a.y, b.x, b.y];
    });
    this.cellPlan = { keys, boxes: jobs.map(j => j.box), region: regionMercator, fallback, origin, m, onTerrain: terrainKey !== '-', shown, signature };
    this.publishLabelSegments();
    postWanted(keys);
    const missing = jobs.filter((j) => !this.cellCache.has(j.key) && !this.cellPending.has(j.key));
    this.cellStats.hits += jobs.length - missing.length - jobs.filter((j) => this.cellPending.has(j.key)).length;
    if (import.meta.env.DEV) perfMark('дороги: ячейки', `${jobs.length} ячеек, из кэша ${jobs.length - missing.length}, считать ${missing.length}`);
    // Ближние к центру — первыми
    const mid = [(boxOf([[w, s]])[0] + boxOf([[e, n]])[0]) / 2, (boxOf([[w, s]])[1] + boxOf([[e, n]])[1]) / 2];
    // Правка: сперва ячейки под изменёнными путями (их видно сразу), соседние — следом; иначе — ближние к центру
    const first = (j: { name: string }) => (home.has(j.name) && changed.size < ways.length ? 0 : 1);
    missing.sort((a, b) => first(a) - first(b) || Math.hypot((a.box[0] + a.box[2]) / 2 - mid[0], (a.box[1] + a.box[3]) / 2 - mid[1]) - Math.hypot((b.box[0] + b.box[2]) / 2 - mid[0], (b.box[1] + b.box[3]) / 2 - mid[1]));
    if (missing.length || this.cellPending.size) this.onBusy?.(true);
    for (const job of missing) {
      this.cellPending.add(job.key);
      const terrain = terrainGrid(job.ways, job.areas, origin.x, origin.y, m);
      // Сначала — постоянный кэш (IndexedDB): перезагрузка на том же месте не пересобирает; нет — сборка и запись
      // Ячейка ушла из нужных, пока ждала очереди (карту сдвинули) — не читаем и не считаем: иначе нужные ждут за ней
      const gone = () => !this.cellPlan?.keys.includes(job.key);
      void (gone() ? Promise.resolve(undefined) : roadCellStore.get(job.key)).then((hit) => hit ?? (gone() ? undefined : buildAsync(job.ways, job.obstacles, origin.x, origin.y, m, this.ground, terrain, job.areas, partitionDebug, !!this.debugHook, { key: job.key, box: job.box }).then((d) => {
        if (d) roadCellStore.put(job.key, d);
        return d;
      }))).then((data) => {
        this.cellPending.delete(job.key);
        if (data) {
          this.cellStats.built++;
          this.cellCache.set(job.key, { data, ways: job.ways, areas: job.areas });
          this.cellLast.set(`${flags}|${job.name}`, job.key);
          // Старые — вон (нужные сейчас не выбрасываем)
          const now = new Set([...(this.cellPlan?.keys ?? []), ...(this.cellPlan?.fallback ?? []).filter((k): k is string => !!k)]);
          for (const k of this.cellCache.keys()) { if (this.cellCache.size <= CELL_CACHE) break; if (!now.has(k)) this.cellCache.delete(k); }
        }
        this.scheduleMerge();
      });
    }
    this.scheduleMerge();
  }

  /** Поставить готовые ячейки текущей сборки (не чаще раза в 300 мс; посреди жеста камеры — после него). */
  private scheduleMerge() {
    if (this.mergeTimer) return;
    this.mergeTimer = setTimeout(() => {
      this.mergeTimer = undefined;
      const plan = this.cellPlan;
      if (!plan || !this.enabled || plan.signature !== this.signature) return;
      if (this.map?.isMoving()) { this.map.once('moveend', () => this.scheduleMerge()); return; }
      const outs = plan.keys.map((k, i) => {
        const key = this.cellCache.has(k) ? k : plan.fallback[i];
        const o = key === undefined ? undefined : this.cellCache.get(key);
        if (o) { this.cellCache.delete(key!); this.cellCache.set(key!, o); }
        return o;
      }).filter((o): o is CellOut => !!o);
      const pending = plan.keys.some((k) => this.cellPending.has(k));
      // Ошибка сшивки (отладка и т. п.) не должна оставлять индикатор сборки гореть вечно
      try {
        timed('дороги: ячейки (сшивка)', () => {
          const { data, ways, areas } = mergeCells(outs);
          this.install(ways, areas, data, plan.origin, plan.m, plan.onTerrain, plan.shown);
          this.publishLabelSegments();
        }, () => `${outs.length} из ${plan.keys.length} ячеек`);
      } finally {
        if (!pending) this.onBusy?.(false);
      }
    }, 300);
  }

  private publishLabelSegments() {
    const plan = this.cellPlan;
    if (!plan || !this.onLabelSegments) return;
    const segments: number[] = [];
    const pending: [number, number, number, number][] = [];
    plan.keys.forEach((key, i) => {
      const axes = this.cellCache.get(key)?.data.labelSegments;
      if (axes) {
        for (let j = 0; j < axes.length; j += 2) segments.push(plan.origin.x + axes[j] * plan.m, plan.origin.y - axes[j + 1] * plan.m);
      } else {
        const [x0, y0, x1, y1] = plan.boxes[i];
        pending.push([plan.origin.x + x0 * plan.m, plan.origin.y - y1 * plan.m,
          plan.origin.x + x1 * plan.m, plan.origin.y - y0 * plan.m]);
      }
    });
    this.onLabelSegments(new Float64Array(segments), plan.region, pending);
  }

  /** Поставить собранные меши (вместо прежних). */
  private install(ways: RoadWay[], areas: RoadArea[], data: RoadMeshData, origin: MercatorCoordinate, m: number, onTerrain: boolean, all: RoadWay[] = ways) {
    this.clearMeshes();
    this.origin = origin;
    this.metre = m;
    // Локальная система в метрах: x — восток, y — север, z — вверх (как у групп BuildingsLayer)
    this.model = new THREE.Matrix4().makeTranslation(origin.x, origin.y, 0).scale(new THREE.Vector3(m, -m, m));
    this.drawnWays = data.ways;
    this.treeCuts = Float64Array.from(data.cuts, (v, i) => (i % 5 === 0 || i % 5 === 2 ? origin.x + v * m : i % 5 === 1 || i % 5 === 3 ? origin.y - v * m : v * m));
    this.ways = ways;
    this.areas = areas;
    this.axes = data.axes;
    const c = data.corridors, merc = new Float64Array(c.length);
    for (let i = 0; i < c.length; i += 7) {
      merc[i] = origin.x + c[i] * m; merc[i + 1] = origin.y - c[i + 1] * m; merc[i + 2] = c[i + 2];
      merc[i + 3] = origin.x + c[i + 3] * m; merc[i + 4] = origin.y - c[i + 4] * m; merc[i + 5] = c[i + 5];
      merc[i + 6] = c[i + 6] * m;
    }
    const t = data.areaTris, tris = new Float64Array(t.length);
    for (let i = 0; i < t.length; i += 3) { tris[i] = origin.x + t[i] * m; tris[i + 1] = origin.y - t[i + 1] * m; tris[i + 2] = t[i + 2]; }
    this.onCorridors?.(merc, tris);
    this.parts = [data.solid, data.glass, data.ground];
    const surface = new EmbankmentSurface();
    for (const [part, material, order] of [[data.solid, SOLID, 0], [data.glass, GLASS, 1], [data.ground, GROUND, 2]] as const) {
      if (!part.positions.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
      if (order === 0) {
        const parapets = !onTerrain ? buildParapetShadows(part, this.renderer?.capabilities.maxTextureSize ?? 0) : undefined;
        this.parapetShadows = parapets?.texture;
        g.setAttribute('parapetReceiver', new THREE.BufferAttribute(parapets?.receivers ?? new Float32Array(part.positions.length), 3));
        const classes = ways.map(({ tags }) => indoorPavementClass(tags));
        const bridges = ways.map(({ tags }) => isBridge(tags) ? 1 : 0);
        const trams = ways.map(({ tags }) => tags.railway === 'tram');
        const pavement = new Uint8Array(part.positions.length);
        const embankment = new Uint8Array(part.positions.length / 3);
        part.ways.forEach((way, t) => {
          if (isEmbankmentFace(part.colors, t)) {
            embankment.fill(1, t * 3, t * 3 + 3);
            const point = (i: number): [number, number, number] => [
              origin.x + part.positions[i] * m, origin.y - part.positions[i + 1] * m, part.positions[i + 2],
            ];
            surface.add([point(t * 9), point(t * 9 + 3), point(t * 9 + 6)]);
          }
          const tramRail = trams[way] && isRailFace(part.colors, t);
          if (!classes[way] && !tramRail) return;
          for (let v = t * 9; v < t * 9 + 9; v += 3) {
            pavement[v] = classes[way] ?? 0;
            // Bridges get the base clearance here so the structural mesh keeps its original heights.
            pavement[v + 1] = classes[way] ? bridges[way] : 0;
            pavement[v + 2] = tramRail ? 1 : 0;
          }
        });
        g.setAttribute('indoorPavement', new THREE.BufferAttribute(pavement, 3));
        g.setAttribute('embankment', new THREE.BufferAttribute(embankment, 1));
      }
      // Своя копия цветов: исходные (part.colors) нужны, чтобы снимать монохром и подсветку
      g.setAttribute('color', new THREE.BufferAttribute(part.colors.slice(), 3));
      if (part.normals) g.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3)); else g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, material);
      // Дороги на земле — первыми: полупрозрачные тоннели ложатся поверх
      mesh.renderOrder = order === 2 ? -1 : order;
      mesh.userData.part = order;
      mesh.frustumCulled = false;
      this.meshes.push(mesh);
      this.scene.add(mesh);
      if (order === 0) {
        const lines = new THREE.LineSegments(edgeGeometry(data.edges ?? new Float32Array(0)), EDGES);
        lines.frustumCulled = false;
        lines.renderOrder = 2;
        this.edges.push(lines);
        this.scene.add(lines);
      }
    }
    this.onEmbankments?.(surface);
    // На рельефе z — отметки над морем: порог «полотно над землёй» не работает (тени дорог на рельефе и так выключены)
    if (data.solid.positions.length && !onTerrain) timed('дороги: теневые объёмы', () => this.buildDeckVolumes(data.solid));
    this.paint();
    this.filterKey = '#';
    if (data.debug) timed('дороги: слой отладки', () => this.debugHook?.install(data, ways, all, ([lng, lat]) => {
      const c = MercatorCoordinate.fromLngLat({ lng, lat }, 0);
      return [(c.x - origin.x) / m, -(c.y - origin.y) / m, onTerrain ? terrainGround.at([lng, lat]) : 0];
    }));
    this.onBuilt?.();
  }

  /** Путь под курсором (ближайший треугольник) и глубина попадания в clip space — для сравнения со зданиями. */
  pick(px: number, py: number): { item: RoadPick; depth: number } | undefined {
    if (!this.enabled || !this.map || !this.parts.length || this.hidden()) return;
    const canvas = this.map.getCanvas();
    const x = (px / canvas.clientWidth) * 2 - 1;
    const y = 1 - (py / canvas.clientHeight) * 2;
    const m = this.camera.projectionMatrix;
    const inv = m.clone().invert();
    const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv);
    const far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
    const ray = new THREE.Ray(near, far.sub(near).normalize());
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
    let best: { wi: number; dist: number; p: THREE.Vector3 } | undefined;
    for (const part of this.parts) {
      const pos = part.positions;
      for (let i = 0, t = 0; i < pos.length; i += 9, t++) {
        a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
        if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
        const dist = hit.distanceTo(ray.origin);
        if (!best || dist < best.dist) best = { wi: part.ways[t], dist, p: hit.clone() };
      }
    }
    if (!best) return;
    // Покрытие (метка материала) — ближайшему пути: его ось того же материала ближе всех к точке клика
    if (best.wi >= MAT_ROAD) {
      const ax = this.axes, px0 = best.p.x, py0 = best.p.y;
      let bd = Infinity, bw = -1;
      for (const same of [true, false]) {
        for (let i = 0; i < ax.length; i += 9) {
          if (same && ax[i + 7] !== (best.wi === MAT_ROAD ? 0 : 1)) continue;
          const dx = ax[i + 3] - ax[i], dy = ax[i + 4] - ax[i + 1], l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((px0 - ax[i]) * dx + (py0 - ax[i + 1]) * dy) / l2)) : 0;
          const d = (px0 - ax[i] - t * dx) ** 2 + (py0 - ax[i + 1] - t * dy) ** 2;
          if (d < bd) { bd = d; bw = ax[i + 6]; }
        }
        if (bw >= 0) break;
      }
      if (bw < 0) return;
      best.wi = bw;
    }
    const item = best.wi < 0 ? pickOfArea(this.areas[-best.wi - 1]) : pickOfWay(this.ways[best.wi]);
    return { item, depth: best.p.applyMatrix4(m).z };
  }

  /** Глубина точки (lngLat, высота над землёй) в clip space той же камеры, что у pick. */
  depthOf(lngLat: { lng: number; lat: number }, altitude: number): number {
    const c = MercatorCoordinate.fromLngLat(lngLat, 0);
    const p = new THREE.Vector3((c.x - this.origin.x) / this.metre, -(c.y - this.origin.y) / this.metre, altitude);
    return p.applyMatrix4(this.camera.projectionMatrix).z;
  }

  /** Точка (lngLat, высота над землёй, м) на экране, px; undefined — за камерой или слой не готов. */
  projectAt(lngLat: { lng: number; lat: number }, altitude: number): [number, number] | undefined {
    if (!this.map) return undefined;
    const c = MercatorCoordinate.fromLngLat(lngLat, 0);
    const v = new THREE.Vector4((c.x - this.origin.x) / this.metre, -(c.y - this.origin.y) / this.metre, altitude, 1).applyMatrix4(this.camera.projectionMatrix);
    if (v.w <= 0) return undefined;
    const canvas = this.map.getCanvas();
    return [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
  }

  clear() {
    this.clearMeshes();
    this.onCorridors?.(new Float64Array(0), new Float64Array(0));
    this.onEmbankments?.(new EmbankmentSurface());
    this.signature = '';
  }

  private clearMeshes() {
    this.debugHook?.clear();
    this.roadShadows.setGeometry();
    this.parapetShadows?.dispose();
    this.parapetShadows = undefined;
    this.stairGroundShadow?.geometry.dispose();
    this.stairGroundShadow = undefined;
    this.stairGroundShadowWays = [];
    for (const mesh of this.meshes) { mesh.geometry.dispose(); this.scene.remove(mesh); }
    for (const lines of this.edges) { lines.geometry.dispose(); this.scene.remove(lines); }
    this.edges = [];
    if (this.volumes) { this.volumes.caps.geometry.dispose(); this.volumes.sides.geometry.dispose(); this.volumes = undefined; }
    this.meshes = [];
    this.parts = [];
    this.ways = [];
    this.areas = [];
    this.axes = new Float32Array(0);
    if (this.selAxis) { this.selAxis.geometry.dispose(); this.scene.remove(this.selAxis); this.selAxis = undefined; }
    this.drawnWays = 0;
    this.treeCuts = new Float64Array(0);
  }
}
