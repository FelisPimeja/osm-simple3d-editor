import { DEM_SIZE, demHeights, demSourceId, encode } from './dem-tiles';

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

/** С этого зума тайлы правим (на дальних планах MapLibre берёт тайлы рельефа мельче зума карты). */
const MIN_ZOOM = 11;
/**
 * Сетка, которой MapLibre рисует тайл рельефа (Terrain.meshSize): вершина на каждые 512 / 128 = 4 пикселя. Между
 * вершинами высоты не видны — узкий коридор проваливался бы между ними, и треугольник брал высоты с откосов. Поэтому
 * полотно шире на шаг сетки (на z14 это ~11 м, на z17 ~1,3 м), и откос не короче шага.
 */
const TERRAIN_MESH = 128;
/** Обочина: ровная полоса за краем ленты, м. */
const SHOULDER_M = 1;
/** Откос: на 1 м перепада — столько по горизонтали, м (1:1,5), в пределах [мин, макс]. */
const SLOPE_RUN = 1.5;
const SLOPE_MIN_M = 2;
const SLOPE_MAX_M = 25;
/** Полотно ниже ленты дороги, м: сетка рельефа грубее, лента не должна тонуть. */
const SINK_M = 0.15;

/** Коридоры в координатах Меркатора: x1, y1, z1 (м), x2, y2, z2, полуширина (ед. Меркатора) на отрезок. */
let corridors: Float64Array = new Float64Array(0);
/** Треугольники площадей покрытия (Меркатор): x, y, z (м) по три вершины — полотно площади. */
let areaTris: Float64Array = new Float64Array(0);
let version = 0;

/** Задать коридоры (пустой массив — рельеф как у источника). Возвращает true, если что-то поменялось. */
export function setRoadCorridors(c: Float64Array, tris: Float64Array = new Float64Array(0)): boolean {
  const same = (a: Float64Array, b: Float64Array) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(c, corridors) && same(tris, areaTris)) return false;
  corridors = c;
  areaTris = tris;
  version++;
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
    return { raw: h[j * DEM_SIZE + i], lev: levelled(h, z, x, y)[j * DEM_SIZE + i] };
  },
};

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Высоты тайла с выровненными дорогами (копия; без коридоров в тайле — исходные). */
function levelled(h: Float32Array, z: number, x: number, y: number): Float32Array {
  if (z < MIN_ZOOM || (!corridors.length && !areaTris.length)) return h;
  const n = 2 ** z, size = 1 / n, tx0 = x * size, ty0 = y * size;
  // Метр в единицах Меркатора на широте середины тайла
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty0 + size / 2)))), metre = 1 / (40075016.686 * Math.cos(lat));
  const px = size / DEM_SIZE;
  const cellM = size / TERRAIN_MESH / metre;
  const reachMax = (SHOULDER_M + cellM + Math.max(SLOPE_MAX_M, cellM)) * metre;
  /** Вес выравнивания и целевая отметка по пикселям. */
  let weight: Float32Array | undefined, target: Float32Array | undefined;
  for (let k = 0; k < corridors.length; k += 7) {
    const ax = corridors[k], ay = corridors[k + 1], az = corridors[k + 2], bx = corridors[k + 3], by = corridors[k + 4], bz = corridors[k + 5], half = corridors[k + 6];
    const pad = half + reachMax;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad - tx0) / px)), i1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ax, bx) + pad - tx0) / px));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - pad - ty0) / px)), j1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ay, by) + pad - ty0) / px));
    if (i0 > i1 || j0 > j1) continue;
    weight ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    target ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    for (let j = j0; j <= j1; j++) {
      const cy = ty0 + (j + 0.5) * px;
      for (let i = i0; i <= i1; i++) {
        const cx = tx0 + (i + 0.5) * px;
        const t = l2 ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / l2)) : 0;
        const d = Math.hypot(cx - ax - t * dx, cy - ay - t * dy) / metre;
        const zt = az + (bz - az) * t - SINK_M, idx = j * DEM_SIZE + i;
        const core = half / metre + SHOULDER_M + cellM;
        const run = Math.max(cellM, Math.min(SLOPE_MAX_M, Math.max(SLOPE_MIN_M, Math.abs(h[idx] - zt) * SLOPE_RUN)));
        const w = d <= core ? 1 : d < core + run ? smooth(1 - (d - core) / run) : 0;
        if (w <= 0) continue;
        // Несколько коридоров над пикселем: берём сильнейший, при равенстве (оба полотно) — ниже (перекрёсток в выемке)
        if (w > weight[idx] || (w === weight[idx] && zt < target[idx])) { weight[idx] = w; target[idx] = zt; }
      }
    }
  }
  // Площади покрытия: пиксели внутри треугольника — на его плоскость (края и откос — коридорами по контуру)
  for (let k = 0; k < areaTris.length; k += 9) {
    const ax = areaTris[k], ay = areaTris[k + 1], az = areaTris[k + 2], bx = areaTris[k + 3], by = areaTris[k + 4], bz = areaTris[k + 5];
    const cx = areaTris[k + 6], cy = areaTris[k + 7], cz = areaTris[k + 8];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - tx0) / px)), i1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ax, bx, cx) - tx0) / px));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - ty0) / px)), j1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ay, by, cy) - ty0) / px));
    if (i0 > i1 || j0 > j1) continue;
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-30) continue;
    weight ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    target ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    for (let j = j0; j <= j1; j++) {
      const qy = ty0 + (j + 0.5) * px;
      for (let i = i0; i <= i1; i++) {
        const qx = tx0 + (i + 0.5) * px;
        const l1 = ((by - cy) * (qx - cx) + (cx - bx) * (qy - cy)) / den, l2 = ((cy - ay) * (qx - cx) + (ax - cx) * (qy - cy)) / den, l3 = 1 - l1 - l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
        const zt = l1 * az + l2 * bz + l3 * cz - SINK_M, idx = j * DEM_SIZE + i;
        if (1 > weight[idx] || zt < target[idx]) { weight[idx] = 1; target[idx] = zt; }
      }
    }
  }
  if (!weight || !target) return h;
  stats.patched++;
  const out = Float32Array.from(h);
  for (let i = 0; i < out.length; i++) if (weight[i] > 0) out[i] = h[i] + (target[i] - h[i]) * weight[i];
  return out;
}

/** Обработчик протокола road-dem://<источник>/{z}/{x}/{y}: PNG terrarium. */
export async function roadDemTile(params: { url: string }, abort: AbortController): Promise<{ data: ArrayBuffer }> {
  const m = /^[\w-]+:\/\/([\w-]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
  if (!m) throw new Error(`road-dem url ${params.url}`);
  const [z, x, y] = [Number(m[2]), Number(m[3]), Number(m[4])];
  stats.served++;
  const h = await demHeights(z, x, y, abort.signal, m[1]);
  if (!h) throw new Error(`DEM нет тайла ${z}/${x}/${y}`);
  return { data: await (await encode(levelled(h, z, x, y))).arrayBuffer() };
}
