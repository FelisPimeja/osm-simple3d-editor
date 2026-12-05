/// <reference lib="webworker" />
/**
 * Выравнивание тайла рельефа по коридорам дорог (см. road-terrain.ts) — чистые вычисления без DOM: считаются в воркере
 * (на плотной сети это сотни мс на тайл), без воркера — в главном потоке.
 */
export const DEM_SIZE = 512;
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

/**
 * Сетка в Меркаторе: клетка — номер записи (смещение в массиве). Без неё каждый тайл перебирал все коридоры
 * (десятки тысяч) — сотни мс на тайл в главном потоке.
 */
const CELL = 1 / 2 ** 15;
interface Index { cells: Map<number, number[]>; maxHalf: number }
let corridorIndex: Index = { cells: new Map(), maxHalf: 0 };
let triIndex: Index = { cells: new Map(), maxHalf: 0 };
const cellKey = (i: number, j: number) => i * 65536 + j;
function buildIndex(a: Float64Array, stride: number, xy: (k: number) => number[], half: (k: number) => number): Index {
  const cells = new Map<number, number[]>();
  let maxHalf = 0;
  for (let k = 0; k < a.length; k += stride) {
    const p = xy(k), h = half(k);
    maxHalf = Math.max(maxHalf, h);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let q = 0; q < p.length; q += 2) { x0 = Math.min(x0, p[q]); x1 = Math.max(x1, p[q]); y0 = Math.min(y0, p[q + 1]); y1 = Math.max(y1, p[q + 1]); }
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) {
      const key = cellKey(i, j);
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(k);
    }
  }
  return { cells, maxHalf };
}
/** Записи, чья рамка (с запасом pad) может задеть прямоугольник; по возрастанию, без повторов. */
function query(ix: Index, x0: number, y0: number, x1: number, y1: number, pad: number): number[] {
  const out = new Set<number>();
  for (let i = Math.floor((x0 - pad) / CELL); i <= Math.floor((x1 + pad) / CELL); i++)
    for (let j = Math.floor((y0 - pad) / CELL); j <= Math.floor((y1 + pad) / CELL); j++) for (const k of ix.cells.get(cellKey(i, j)) ?? []) out.add(k);
  return [...out].sort((a, b) => a - b);
}

/** Новые коридоры и треугольники площадей. */
export function setLevelData(c: Float64Array, tris: Float64Array) {
  corridors = c;
  areaTris = tris;
  corridorIndex = buildIndex(c, 7, (k) => [c[k], c[k + 1], c[k + 3], c[k + 4]], (k) => c[k + 6]);
  triIndex = buildIndex(tris, 9, (k) => [tris[k], tris[k + 1], tris[k + 3], tris[k + 4], tris[k + 6], tris[k + 7]], () => 0);
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Высоты тайла с выровненными дорогами (копия; без коридоров в тайле — исходные). */
export function levelled(h: Float32Array, z: number, x: number, y: number): Float32Array {
  if (z < MIN_ZOOM || (!corridors.length && !areaTris.length)) return h;
  const n = 2 ** z, size = 1 / n, tx0 = x * size, ty0 = y * size;
  // Метр в единицах Меркатора на широте середины тайла
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty0 + size / 2)))), metre = 1 / (40075016.686 * Math.cos(lat));
  const px = size / DEM_SIZE;
  const cellM = size / TERRAIN_MESH / metre;
  const reachMax = (SHOULDER_M + cellM + Math.max(SLOPE_MAX_M, cellM)) * metre;
  /** Вес выравнивания и целевая отметка по пикселям. */
  let weight: Float32Array | undefined, target: Float32Array | undefined;
  for (const k of query(corridorIndex, tx0, ty0, tx0 + size, ty0 + size, corridorIndex.maxHalf + reachMax)) {
    const ax = corridors[k], ay = corridors[k + 1], az = corridors[k + 2], bx = corridors[k + 3], by = corridors[k + 4], bz = corridors[k + 5], half = corridors[k + 6];
    const pad = half + reachMax;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad - tx0) / px)), i1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ax, bx) + pad - tx0) / px));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - pad - ty0) / px)), j1 = Math.min(DEM_SIZE - 1, Math.floor((Math.max(ay, by) + pad - ty0) / px));
    if (i0 > i1 || j0 > j1) continue;
    weight ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    target ??= new Float32Array(DEM_SIZE * DEM_SIZE);
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, inv = l2 ? 1 / l2 : 0;
    const core = half / metre + SHOULDER_M + cellM;
    // Дальше полотна и самого длинного откоса пиксель не трогается: отсев по квадрату расстояния, без корня
    const far = (core + Math.max(cellM, SLOPE_MAX_M)) * metre, far2 = far * far;
    for (let j = j0; j <= j1; j++) {
      const ey = ty0 + (j + 0.5) * px - ay, row = j * DEM_SIZE;
      let ex = tx0 + (i0 + 0.5) * px - ax;
      for (let i = i0; i <= i1; i++, ex += px) {
        const t = Math.max(0, Math.min(1, (ex * dx + ey * dy) * inv));
        const qx = ex - t * dx, qy = ey - t * dy, d2 = qx * qx + qy * qy;
        if (d2 >= far2) continue;
        const d = Math.sqrt(d2) / metre;
        const zt = az + (bz - az) * t - SINK_M, idx = row + i;
        let w = 1;
        if (d > core) {
          const run = Math.max(cellM, Math.min(SLOPE_MAX_M, Math.max(SLOPE_MIN_M, Math.abs(h[idx] - zt) * SLOPE_RUN)));
          if (d >= core + run) continue;
          w = smooth(1 - (d - core) / run);
        }
        // Несколько коридоров над пикселем: берём сильнейший, при равенстве (оба полотно) — ниже (перекрёсток в выемке)
        if (w > weight[idx] || (w === weight[idx] && zt < target[idx])) { weight[idx] = w; target[idx] = zt; }
      }
    }
  }
  // Площади покрытия: пиксели внутри треугольника — на его плоскость (края и откос — коридорами по контуру)
  for (const k of query(triIndex, tx0, ty0, tx0 + size, ty0 + size, 0)) {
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
  const out = Float32Array.from(h);
  for (let i = 0; i < out.length; i++) if (weight[i] > 0) out[i] = h[i] + (target[i] - h[i]) * weight[i];
  return out;
}

/** Высоты → PNG terrarium (как encode в dem-tiles; OffscreenCanvas есть и в воркере). */
export async function encodeTerrarium(h: Float32Array): Promise<Blob> {
  const img = new ImageData(DEM_SIZE, DEM_SIZE);
  const d = img.data;
  for (let i = 0; i < h.length; i++) {
    const v = Math.max(0, Math.min(65535.99, h[i] + 32768));
    d[i * 4] = Math.floor(v / 256); d[i * 4 + 1] = Math.floor(v) % 256; d[i * 4 + 2] = Math.floor((v - Math.floor(v)) * 256); d[i * 4 + 3] = 255;
  }
  const c = new OffscreenCanvas(DEM_SIZE, DEM_SIZE);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}
