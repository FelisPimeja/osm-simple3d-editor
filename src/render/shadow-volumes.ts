import * as THREE from 'three';
import { SUN } from './ground-shade';

/**
 * Аналитические тени зданий на здания: теневые объёмы (stencil shadow volumes, z-fail).
 * Каждый обращённый к солнцу треугольник оболочки вытягивается от солнца в призму до плоскости ниже группы. Точка
 * поверхности внутри хотя бы одной призмы — в тени. Граница тени — точная, без текселей.
 * Призма начинается чуть дальше от солнца, чем сам треугольник: грань не затеняет саму себя.
 */
/**
 * Наибольший отступ начала призмы от грани, м: 5 см на средних зумах не хватало точности глубины — у подножия шёл
 * светлый зубчатый шов. Отступ сдвигает и тень: на крупных зумах у мелких частей (парапеты мавзолея) она отходила от
 * объекта. Поэтому он задаётся в шейдере по масштабу — несколько пикселей экрана, не больше этого.
 */
export const START = 0.5;
/** Ниже самой низкой точки группы, м: дно объёмов. */
const BELOW = 50;

/**
 * Призмы треугольников [from, to) (номера вершин) несвязной сетки positions. Верхние крышки (параллельны своим
 * граням) — отдельно: им нужен тот же сдвиг глубины, что у оболочки; боковым граням он вреден — почти вдоль луча
 * зрения сдвиг огромен, и грань перед поверхностью оказывается за ней.
 */
export function buildVolumes(positions: ArrayLike<number>, ranges: [number, number][], start = START): { caps: Float32Array; sides: Float32Array } {
  let z0 = Infinity, tris = 0;
  for (const [a, b] of ranges) { tris += (b - a) / 3; for (let v = a; v < b; v++) z0 = Math.min(z0, positions[v * 3 + 2]); }
  z0 -= BELOW;
  const caps = new Float32Array(tris * 9), sides = new Float32Array(tris * 7 * 9);
  let oc = 0, os = 0;
  const sx = SUN.x / SUN.z, sy = SUN.y / SUN.z;
  const P = new Float32Array(18); // 3 верхние + 3 нижние вершины
  let out = sides, o = 0;
  const put = (i: number, j: number, k: number) => {
    out[o++] = P[i * 3]; out[o++] = P[i * 3 + 1]; out[o++] = P[i * 3 + 2];
    out[o++] = P[j * 3]; out[o++] = P[j * 3 + 1]; out[o++] = P[j * 3 + 2];
    out[o++] = P[k * 3]; out[o++] = P[k * 3 + 1]; out[o++] = P[k * 3 + 2];
  };
  for (const [from, to] of ranges) {
    for (let t = from; t + 2 < to; t += 3) {
      for (let i = 0; i < 3; i++) {
        const x = positions[(t + i) * 3] - SUN.x * start, y = positions[(t + i) * 3 + 1] - SUN.y * start, z = positions[(t + i) * 3 + 2] - SUN.z * start;
        P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
        const d = z - z0;
        P[9 + i * 3] = x - sx * d; P[9 + i * 3 + 1] = y - sy * d; P[9 + i * 3 + 2] = z0;
      }
      // Нормаль треугольника: верхняя крышка смотрит к солнцу (наружу призмы), нижняя — от него
      const ux = P[3] - P[0], uy = P[4] - P[1], uz = P[5] - P[2], vx = P[6] - P[0], vy = P[7] - P[1], vz = P[8] - P[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const facing = nx * SUN.x + ny * SUN.y + nz * SUN.z;
      // Грань вдоль луча — призма нулевого объёма
      if (Math.abs(facing) < 1e-6 * Math.hypot(nx, ny, nz) || nx * nx + ny * ny + nz * nz < 1e-10) continue;
      const [a, b, c] = facing > 0 ? [0, 1, 2] : [0, 2, 1];
      out = caps; o = oc; put(a, b, c); oc = o;
      out = sides; o = os; put(3 + a, 3 + c, 3 + b);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { put(p, 3 + p, 3 + q); put(p, 3 + q, q); }
      os = o;
    }
  }
  return { caps: caps.subarray(0, oc), sides: sides.subarray(0, os) };
}

/** Отступ призм от граней (от солнца), м — задаётся по масштабу перед проходом объёмов. */
export const VOLUME_START = { value: START };
const VOLUME_SUN = { value: new THREE.Vector3(SUN.x, SUN.y, SUN.z) };
const volumeMaterial = (side: THREE.Side, zFail: THREE.StencilOp, offset: boolean) => new THREE.ShaderMaterial({
  uniforms: { start: VOLUME_START, sun: VOLUME_SUN },
  vertexShader: 'uniform float start; uniform vec3 sun; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position - sun * start, 1.0); }',
  fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
  side, colorWrite: false, depthWrite: false, depthTest: true,
  // Оболочка рисуется со сдвигом глубины (1, 1) — крышкам тот же, иначе крышка в 5 см под гранью оказывается перед ней
  polygonOffset: offset, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilRef: 0, stencilFuncMask: 0xff, stencilWriteMask: 0xff,
  stencilFail: THREE.KeepStencilOp, stencilZFail: zFail, stencilZPass: THREE.KeepStencilOp,
});
/**
 * z-fail (Carmack): грани за поверхностью — задние +1, передние −1. z-pass не годится: камера бывает внутри
 * тени высотки. Дальняя плоскость MapLibre тесная и срезала бы объёмы — проход идёт с EXT_depth_clamp (без него —
 * запасная карта глубины). Знак (в проекции MapLibre y отражён) неважен: тень — ≠ 0.
 */
export const VOLUME_MATERIALS = {
  caps: [volumeMaterial(THREE.BackSide, THREE.IncrementWrapStencilOp, true), volumeMaterial(THREE.FrontSide, THREE.DecrementWrapStencilOp, true)],
  sides: [volumeMaterial(THREE.BackSide, THREE.IncrementWrapStencilOp, false), volumeMaterial(THREE.FrontSide, THREE.DecrementWrapStencilOp, false)],
};

/** Материалу оболочки — тест трафарета: lit — только вне объёмов, иначе — только внутри. */
export function stencilTest(m: THREE.Material, on: boolean, lit: boolean) {
  m.stencilWrite = on;
  m.stencilFunc = lit ? THREE.EqualStencilFunc : THREE.NotEqualStencilFunc;
  m.stencilRef = 0;
  m.stencilFuncMask = 0xff;
  m.stencilWriteMask = 0;
  m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.KeepStencilOp;
}


/** EXT_depth_clamp контекста (WebGL2) или undefined. */
export function depthClamp(gl: WebGL2RenderingContext): { DEPTH_CLAMP_EXT: number } | undefined {
  return (gl.getExtension('EXT_depth_clamp') as { DEPTH_CLAMP_EXT: number } | null) ?? undefined;
}

/**
 * Треугольники части (несвязная сетка), обращённые от солнца. Нужны карте от солнца для градиента (луч от затенённой
 * точки к солнцу первым встречает теневую сторону заслоняющего, а не дальнюю освещённую), остальные — теневым объёмам.
 * Обход граней ненадёжен: у частей с min_height стены и крыша закручены по-разному, низ — нормалью вверх. Поэтому
 * «наружу» — по самой форме: негоризонтальная грань — вверх, у низа части — вниз; вертикальная стена — в ту сторону,
 * где точка рядом со стеной вне контура части в плане. Контур — из данных (footprint): крыша оболочки обрезана там, где
 * на ней стоит соседняя часть, и у стены Кремля, упёртой в башню, торцы по ней не определялись — полосы в тени.
 * Без контура — по проекции крыш и низа самой оболочки.
 */
export function awayFromSun(p: ArrayLike<number>, footprint?: ArrayLike<number>[][]): number[] {
  const tris = p.length / 9;
  let zMin = Infinity;
  for (let i = 2; i < p.length; i += 3) zMin = Math.min(zMin, p[i]);
  const normal = (t: number) => {
    const i = t * 9;
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };
  // Крыши (и низ) в плане — для проверки «накрыта ли точка»
  const covers: number[] = [];
  for (let t = 0; t < tris; t++) if (Math.abs(normal(t)[2]) > 0.05) covers.push(t);
  const inFootprint = (x: number, y: number) => {
    let c = false;
    for (const r of footprint!) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const covered = footprint?.length ? inFootprint : (x: number, y: number) => covers.some((t) => {
    const i = t * 9, ax = p[i], ay = p[i + 1], bx = p[i + 3], by = p[i + 4], cx = p[i + 6], cy = p[i + 7];
    const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by), d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy), d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  });
  const out: number[] = [];
  for (let t = 0; t < tris; t++) {
    const i = t * 9;
    let [nx, ny, nz] = normal(t);
    if (Math.abs(nz) > 0.05) {
      const bottom = Math.max(p[i + 2], p[i + 5], p[i + 8]) <= zMin + 0.01;
      if ((nz > 0) === bottom) { nx = -nx; ny = -ny; nz = -nz; }
    } else if (footprint?.length || covers.length) {
      const cx = (p[i] + p[i + 3] + p[i + 6]) / 3, cy = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
      if (covered(cx + nx * 0.05, cy + ny * 0.05) && !covered(cx - nx * 0.05, cy - ny * 0.05)) { nx = -nx; ny = -ny; }
    }
    if (nx * SUN.x + ny * SUN.y + nz * SUN.z < 0) out.push(t);
  }
  return out;
}
