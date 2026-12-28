import { ground } from './ground';
import * as THREE from 'three';
import { lit } from './look';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MercatorCoordinate } from 'maplibre-gl';
import type { LonLat } from '../osm/model';
import type { TreeData, TreePoint } from '../osm/trees';
import { hash, NEEDLE_FLAG, scatterTrees, TREE_STRIDE, TreeField as F, WOOD_FLAG } from './tree-scatter';

/** Дерево в 15 м ниже этого на экране (во всём тайле) — упрощённые модели, px. */
const FAR_PX = 30;
const PROBE_HEIGHT = 15;
/** Стволы леса — только если 15-метровое дерево где-то в тайле крупнее этого, px (ближе, чем подробные кроны). */
const WOOD_TRUNK_PX = 90;

let worker: Worker | undefined;
let nextJob = 1;
const jobs = new Map<number, (trees: Float64Array) => void>();

/** Разброс деревьев тайла в воркере (без воркера — в главном потоке). */
export function scatterTreesAsync(own: TreeData, woods: TreeData['woods'], buildings: LonLat[][], bbox: [number, number, number, number]): Promise<Float64Array> {
  if (typeof Worker === 'undefined') return Promise.resolve(scatterTrees(own, woods, buildings, bbox));
  if (!worker) {
    worker = new Worker(new URL('./tree-scatter-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; trees: Float64Array }>) => {
      jobs.get(e.data.id)?.(e.data.trees);
      jobs.delete(e.data.id);
    };
    worker.onerror = (e) => {
      console.warn('деревья: ошибка воркера — разброс в главном потоке:', e.message);
      worker?.terminate();
      worker = undefined;
      for (const done of jobs.values()) done(new Float64Array(0));
      jobs.clear();
    };
  }
  const id = nextJob++;
  return new Promise((resolve) => {
    jobs.set(id, resolve);
    worker!.postMessage({ id, own, woods, buildings, bbox });
  });
}

// Модели: ось z вверх, основание в z = 0, высота и радиус 1 (масштабируются на дерево)
const Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);

/** Ствол — пятигранная призма без торцов. */
const TRUNK_GEO = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true).applyMatrix4(Z_UP).translate(0, 0, 0.5);

/** Лиственная крона — икосаэдр со сдвинутыми вершинами: гранёный «лоу-поли» шар от z = 0 до z = 1. */
const broadCrown = (detail: number) => {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // Сдвиг зависит от положения вершины — у совпадающих вершин соседних граней он один и тот же
    const k = 0.85 + 0.3 * hash(Math.round(v.x * 1000), Math.round(v.y * 1000), Math.round(v.z * 1000));
    p.setXYZ(i, v.x * k, v.y * k, v.z * k);
  }
  g.computeVertexNormals();
  return g.applyMatrix4(Z_UP).scale(1, 1, 0.5).translate(0, 0, 0.5);
};
const BROAD_GEO = broadCrown(1);
/** Низ кроны — доля высоты дерева. */
const BROAD_CROWN_BASE = 0.35, NEEDLE_CROWN_BASE = 0.15;

/** Заместители крон для тени на земле: лиственная — плоский 12-угольник по размеру и высоте кроны; вершин в десятки раз меньше. */
const shadowDisc = (r: number, z: number) => new THREE.CircleGeometry(r, 12).translate(0, 0, z);
const BROAD_SHADOW_GEO = shadowDisc(1, 0.5);
// Хвойная — конус от основания кроны до верхушки: тень вытянута к верхушке, а не кругом
const NEEDLE_SHADOW_GEO = new THREE.ConeGeometry(1, 1, 6, 1, true).toNonIndexed().applyMatrix4(Z_UP).translate(0, 0, 0.5);
// Для отбора солнечной стороны нужны нормали граней, а не сглаженные нормали по окружности.
NEEDLE_SHADOW_GEO.computeVertexNormals();

/** Хвойная крона — три яруса конусов от z = 0 до z = 1; донья не нужны — снизу (pitch ≤ 85°) их не видно. */
const NEEDLE_GEO = (() => {
  const tiers = [[1, 0, 0.5], [0.78, 0.28, 0.45], [0.55, 0.55, 0.45]].map(([r, z, h]) =>
    new THREE.ConeGeometry(r, h, 7, 1, true).applyMatrix4(Z_UP).translate(0, 0, z + h / 2));
  const g = mergeGeometries(tiers.map((t) => t.toNonIndexed()))!;
  g.computeVertexNormals();
  return g;
})();

/**
 * Дальний план — плоские билборды: квадрат на дерево, всегда повёрнутый к камере вокруг вертикали (не ложится при
 * наклоне камеры). В атласе — не картинка, а нормали граней самих моделей крон (вид сбоку): шейдер освещает их тем же
 * светом, что и модели (рассеянный, небо/земля, солнце), — грани и светотень как у объёмных деревьев. Прозрачное
 * отсекается alpha-тестом. Габарит — с запасом под неровную лиственную крону: x в [-X, X], z в [Z0, Z1].
 */
/** Полуразмер кадра атласа в единицах модели (x вправо, y вверх по экрану): крона с запасом при любом ракурсе. */
const ATLAS_E = 1.2;
/** Возвышения ракурсов атласа (рад): сбоку, наискось, почти сверху — шейдер берёт ближайший к камере. */
const ATLAS_ELEV = [0, 0.3, 0.6, 0.9, 1.2, 1.45];
const BILLBOARD_GEO = (() => {
  const g = new THREE.BufferGeometry();
  const E = ATLAS_E;
  g.setAttribute('position', new THREE.Float32BufferAttribute([-E, 0, -E, E, 0, -E, E, 0, E, -E, 0, E], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
})();

/**
 * Нормали видимых граней модели с возвышения elev (зритель на −y, поднят на elev): RGB = (вправо, к зрителю, вверх
 * по экрану) · 0.5 + 0.5, A = 255 там, где модель. Растеризация с буфером глубины в кадр w × w атласа (сдвиг x0, y0).
 */
export function bakeNormals(geo: THREE.BufferGeometry, elev: number, out: Uint8Array, stride: number, x0: number, y0: number, w: number) {
  const pos = geo.getAttribute('position'), idx = geo.getIndex();
  const count = idx ? idx.count : pos.count, at = (i: number) => (idx ? idx.getX(i) : i);
  const depth = new Float32Array(w * w).fill(Infinity);
  const ce = Math.cos(elev), se = Math.sin(elev);
  const view = new THREE.Vector3(0, -ce, se), up = new THREE.Vector3(0, se, ce);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), mid = new THREE.Vector3();
  const sx = (v: THREE.Vector3) => ((v.x + ATLAS_E) / (2 * ATLAS_E)) * w, sy = (v: THREE.Vector3) => ((v.dot(up) + ATLAS_E) / (2 * ATLAS_E)) * w;
  for (let t = 0; t < count; t += 3) {
    a.fromBufferAttribute(pos, at(t)); b.fromBufferAttribute(pos, at(t + 1)); c.fromBufferAttribute(pos, at(t + 2));
    n.subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    // Наружу: от оси дерева (у открытых конусов изнанка смотрела бы внутрь)
    mid.copy(a).add(b).add(c).divideScalar(3);
    if (n.x * mid.x + n.y * mid.y < 0) n.negate();
    const toward = n.dot(view);
    if (toward <= 0) continue;
    const ax = sx(a), ay = sy(a), bx = sx(b), by = sy(b), cx = sx(c), cy = sy(c);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const da = -a.dot(view), db = -b.dot(view), dc = -c.dot(view);
    const r = Math.round((n.x * 0.5 + 0.5) * 255), g = Math.round((toward * 0.5 + 0.5) * 255), bl = Math.round((n.dot(up) * 0.5 + 0.5) * 255);
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(w - 1, Math.ceil(Math.max(ay, by, cy))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area, w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area, w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const d = w0 * da + w1 * db + w2 * dc;
        if (d >= depth[y * w + x]) continue;
        depth[y * w + x] = d;
        const o = ((y0 + y) * stride + x0 + x) * 4;
        out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = 255;
      }
    }
  }
}

/** Атлас нормалей: столбцы — лиственная и хвойная, строки — ракурсы ATLAS_ELEV снизу вверх. */
let billboardTexture: THREE.DataTexture | undefined;
const billboardTex = () => billboardTexture ??= (() => {
  const W = 128, ROWS = 8, data = new Uint8Array(W * 2 * W * ROWS * 4);
  ATLAS_ELEV.forEach((e, k) => { bakeNormals(BROAD_GEO, e, data, W * 2, 0, k * W, W); bakeNormals(NEEDLE_GEO, e, data, W * 2, W, k * W, W); });
  // Строк — степень двойки, лишние пустые
  const t = new THREE.DataTexture(data, W * 2, W * ROWS);
  // Без фильтрации: усреднённые нормали соседних граней смотрят вверх и к камере — крона светлее и глаже модели
  t.generateMipmaps = false;
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

const BILLBOARD_VERTEX = `
uniform vec3 eye;
const float ATLAS_ELEV_GLSL[${ATLAS_ELEV.length}] = float[](${ATLAS_ELEV.map((e) => e.toFixed(4)).join(', ')});
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vRight;
varying vec3 vToEye;
varying vec3 vUp;
varying vec3 vScale;
varying float vRow;
void main() {
  vec3 center = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float sx = length(instanceMatrix[0].xyz), sz = length(instanceMatrix[2].xyz);
  vec3 scale = vec3(sx, sx, sz);
  // Ракурс — в единицах модели (до растяжения экземпляра): направление на глаз, делённое на масштаб
  vec3 toEye = normalize((eye - center) / scale);
  vec2 h = normalize(toEye.xy + vec2(1e-6, 0.0));
  float elev = asin(clamp(toEye.z, 0.0, 1.0));
  // Ближайший ракурс атласа: возвышения через равные шаги, кроме последнего
  float row = 0.0;
  for (int k = 1; k < ${ATLAS_ELEV.length}; k++) if (elev > 0.5 * (ATLAS_ELEV_GLSL[k - 1] + ATLAS_ELEV_GLSL[k])) row = float(k);
  float e = ATLAS_ELEV_GLSL[int(row)];
  // Базис ракурса атласа, повёрнутый по азимуту камеры: вправо, к зрителю, вверх по кадру
  vec3 right = vec3(-h.y, h.x, 0.0);
  vec3 view = vec3(h * cos(e), sin(e));
  vec3 up = vec3(-h * sin(e), cos(e));
  vRight = right; vToEye = view; vUp = up; vScale = scale; vRow = row;
  vUv = uv;
  vec3 p = center + (right * position.x + up * position.z) * scale;
  vTint = vec3(1.0);
  #ifdef USE_INSTANCING_COLOR
  vTint = instanceColor;
  #endif
  gl_Position = projectionMatrix * vec4(p, 1.0);
}`;
const BILLBOARD_FRAGMENT = `
uniform sampler2D map;
uniform vec3 colour;
uniform float atlasX;
uniform float ambient;
uniform float hemi;
uniform vec3 hemiGround;
uniform float sunI;
uniform vec3 sunDir;
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vRight;
varying vec3 vToEye;
varying vec3 vUp;
varying vec3 vScale;
varying float vRow;
#include <common>
void main() {
  vec4 t = texture2D(map, vec2(atlasX + vUv.x * 0.5, (floor(vRow + 0.5) + vUv.y) / 8.0));
  if (t.a < 0.5) discard;
  vec3 m = t.xyz * 2.0 - 1.0;
  // Нормаль модели → сцена; растяжение кроны экземпляром меняет наклон граней (нормали — делёнными на масштаб)
  vec3 n = normalize((vRight * m.x + vToEye * m.y + vUp * m.z) / vScale);
  // Как MeshLambertMaterial: (рассеянный + небо/земля + солнце · cos) · альбедо / π
  vec3 irr = vec3(ambient) + mix(hemiGround, vec3(1.0), 0.5 * n.z + 0.5) * hemi + vec3(sunI * max(dot(n, sunDir), 0.0));
  gl_FragColor = vec4(colour * vTint * irr * RECIPROCAL_PI, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
/** Свет билбордов — как у сцены деревьев (яркости меняет «Контрастный свет»). */
export const BILLBOARD_LIGHT = { ambient: { value: 1.6 }, hemi: { value: 1.6 }, hemiGround: { value: new THREE.Color(0xc4c2bc) }, sunI: { value: 1.8 }, sunDir: { value: new THREE.Vector3(-0.5, -1, 1.5).normalize() } };
/** Материал билбордов тайла (eye — своё у каждого тайла: локальные координаты). atlasX — 0 лиственные, 0.5 хвойные. */
function billboardMaterial(atlasX: number, colour: THREE.Color) {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: billboardTex() }, eye: { value: new THREE.Vector3() }, colour: { value: colour }, atlasX: { value: atlasX }, ...BILLBOARD_LIGHT },
    vertexShader: BILLBOARD_VERTEX, fragmentShader: BILLBOARD_FRAGMENT,
  });
}

const COLOURS = { trunk: new THREE.Color('#7a5c43'), broad: new THREE.Color('#79a356'), needle: new THREE.Color('#3f7650') };
const WHITE = new THREE.Color(0xffffff);
const TRUNK_MATERIAL = new THREE.MeshLambertMaterial({ color: COLOURS.trunk, flatShading: true });
/** Цвет лиственных крон целиком в цвете инстанса (сезон, разброс, бледность) — материал белый. */
const BROAD_MATERIAL = new THREE.MeshLambertMaterial({ color: WHITE, flatShading: true });
const NEEDLE_MATERIAL = new THREE.MeshLambertMaterial({ color: COLOURS.needle, flatShading: true });

/** Лиственные по времени года (сегодняшняя дата, южное полушарие — со сдвигом на полгода). */
let seasonal = false;

export function setTreesMonochrome(on: boolean) {
  // Цвета деревьев — по умолчанию, не из тегов: монохром их не меняет
  void on;
  TRUNK_MATERIAL.color.copy(COLOURS.trunk);
  NEEDLE_MATERIAL.color.copy(COLOURS.needle);
}

export function setTreesSeasonal(on: boolean) {
  seasonal = on;
}

/** День года (0–365) без учёта високосных — для календаря листвы. */
const dayOf = (month: number, day: number) => [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][month - 1] + day - 1;
const BARE = new THREE.Color('#8f8578');
const SPRING = new THREE.Color('#a6cc64');
const SUMMER = COLOURS.broad;
const AUTUMN = ['#e0b83a', '#d98a2b', '#c4532c', '#a9b043'].map((c) => new THREE.Color(c));
const LATE = new THREE.Color('#9c7a4c');
/** Календарь листвы умеренного пояса (северное полушарие): опорные дни и цвет кроны в них (r — свой у дерева). */
const SEASON_KEYS: { day: number; colour: (r: number) => THREE.Color }[] = [
  { day: dayOf(4, 5), colour: () => BARE },
  { day: dayOf(5, 5), colour: () => SPRING },
  { day: dayOf(6, 15), colour: () => SUMMER },
  { day: dayOf(9, 5), colour: () => SUMMER },
  { day: dayOf(10, 5), colour: (r) => AUTUMN[Math.floor(r * AUTUMN.length)] },
  { day: dayOf(11, 1), colour: () => LATE },
  { day: dayOf(11, 20), colour: () => BARE },
];
/** Ближе к экватору — вечнозелёные, м. широты. */
const TROPICS = 23.5;

/** Цвет лиственной кроны в день года day на широте lat; seed — разброс по деревьям (сроки ±1 неделя, оттенок осени). */
function seasonColour(out: THREE.Color, day: number, lat: number, seed: number): THREE.Color {
  if (Math.abs(lat) < TROPICS) return out.copy(SUMMER);
  const r1 = hash(Math.round(seed * 1e6), 11), r2 = hash(Math.round(seed * 1e6), 12);
  let d = day + (lat < 0 ? 182 : 0) + (r1 - 0.5) * 14;
  d = ((d % 365) + 365) % 365;
  const n = SEASON_KEYS.length;
  let i = SEASON_KEYS.findIndex((k) => k.day > d) - 1;
  if (i === -2) i = n - 1; // после последней опорной точки
  const a = SEASON_KEYS[(i + n) % n], b = SEASON_KEYS[(i + 1) % n];
  const span = (b.day - a.day + 365) % 365 || 365;
  const t = ((d - a.day + 365) % 365) / span;
  return out.copy(a.colour(r2)).lerp(b.colour(r2), t);
}

/** Круче этого уклона (тангенс, ≈ 50°) деревья леса не растут: отвесы и скальные стенки. */
const CLIFF_SLOPE = Math.tan((50 * Math.PI) / 180);
/** Шаг выборки уклона под деревом, м (по обе стороны). */
const CLIFF_PROBE = 4;

/** Без деревьев леса на отвесах (рельеф: уклон земли под деревом по четырём точкам вокруг). */
function withoutCliffs(trees: Float64Array, unit: number): Float64Array {
  const d = CLIFF_PROBE * unit;
  const at = (mx: number, my: number) => ground.at(new MercatorCoordinate(mx, my, 0).toLngLat().toArray() as [number, number]);
  const keep: number[] = [];
  for (let o = 0; o < trees.length; o += TREE_STRIDE) {
    if (trees[o + F.FLAGS] & WOOD_FLAG) {
      const mx = trees[o + F.MX], my = trees[o + F.MY];
      const gx = (at(mx + d, my) - at(mx - d, my)) / (2 * CLIFF_PROBE), gy = (at(mx, my + d) - at(mx, my - d)) / (2 * CLIFF_PROBE);
      if (Math.hypot(gx, gy) > CLIFF_SLOPE) continue;
    }
    for (let k = 0; k < TREE_STRIDE; k++) keep.push(trees[o + k]);
  }
  return keep.length === trees.length ? trees : Float64Array.from(keep);
}

/**
 * Деревья одного тайла: стволы, лиственные и хвойные кроны — инстансированные меши (по draw call на каждый).
 * Для дальнего плана — те же инстансы с упрощёнными кронами.
 */
const GHOST_CROWN = new THREE.MeshLambertMaterial({ color: 0x6f9a5a, transparent: true, opacity: 0.25, depthWrite: false });
const GHOST_TRUNK = new THREE.MeshLambertMaterial({ color: 0x7a5c44, transparent: true, opacity: 0.25, depthWrite: false });

export class TreeGroup {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.Camera();
  readonly model: THREE.Matrix4;
  readonly count: number;
  private readonly trunks: THREE.InstancedMesh;
  /** Стволы деревьев леса: их много и под пологом их не видно издалека — только совсем вблизи (WOOD_TRUNK_PX). */
  private readonly woodTrunks: THREE.InstancedMesh;
  private readonly broad: THREE.InstancedMesh;
  private readonly pointByCrown = new Map<THREE.InstancedMesh, (string | undefined)[]>();
  private readonly pointByTrunk: (string | undefined)[] = [];
  private readonly pointByWoodTrunk: (string | undefined)[] = [];
  private readonly selectedInstances = new Map<string, { crown: THREE.InstancedMesh; crownIndex: number; trunkIndex?: number; x: number; y: number; z?: number }>();
  private selectedOverlay?: THREE.Group;
  private readonly broadSeeds: Float32Array;
  private readonly lat: number;
  private readonly near: THREE.InstancedMesh[] = [];
  /** Материалы билбордов тайла: в каждом кадре — положение камеры в локальных координатах. */
  private readonly billboards: THREE.ShaderMaterial[] = [];
  private sun?: THREE.DirectionalLight;
  /** Билборд → меш подробных крон с теми же инстансами (клик — по объёмной кроне). */
  private readonly nearOf = new Map<THREE.InstancedMesh, THREE.InstancedMesh>();
  private readonly inv = new THREE.Matrix4();
  private readonly eye = new THREE.Vector4();
  private readonly far: THREE.InstancedMesh[] = [];
  /** Углы и центр тайла (локальные метры) — по ним выбирается детализация. */
  private readonly probes: THREE.Vector3[];
  /** Отметки земли под деревьями тайла (рельеф): от них — пробы отсечения. */
  private zMin = 0;
  private zMax = 0;
  private readonly c = new THREE.Vector4();
  private isFar?: boolean;
  // Свет — как у зданий (MeshGroup)
  private readonly ambient = lit(new THREE.AmbientLight(0xffffff, 1.6));
  private readonly hemi = lit(new THREE.HemisphereLight(0xffffff, 0xc4c2bc, 1.6));

  /** signature — подпись набора лесов и данных тайла: пересобираем, только если она поменялась. */
  /** sources — ключи рядов и лесов по полю SRC (см. TreeField): клик по их дереву выбирает ряд или лес. */
  constructor(bbox: [number, number, number, number], scattered: Float64Array, readonly signature: string, points: TreePoint[] = [], sources: string[] = []) {
    const [w, s, e, n] = bbox;
    const origin = MercatorCoordinate.fromLngLat({ lng: (w + e) / 2, lat: (s + n) / 2 }, 0);
    const unit = origin.meterInMercatorCoordinateUnits();
    this.model = new THREE.Matrix4().makeTranslation(origin.x, origin.y, 0).scale(new THREE.Vector3(unit, -unit, unit));
    const local = (lng: number, lat: number) => {
      const c = MercatorCoordinate.fromLngLat({ lng, lat }, 0);
      return new THREE.Vector3((c.x - origin.x) / unit, -(c.y - origin.y) / unit, 0);
    };
    this.probes = [local(w, s), local(e, s), local(w, n), local(e, n), new THREE.Vector3()];
    const trees = ground.on ? withoutCliffs(scattered, unit) : scattered;

    const total = trees.length / TREE_STRIDE;
    this.count = total;
    let needles = 0, trunked = 0, woodTrunked = 0;
    for (let i = 0; i < total; i++) {
      const flags = trees[i * TREE_STRIDE + F.FLAGS];
      if (flags & NEEDLE_FLAG) needles++;
      if (!(flags & WOOD_FLAG)) trunked++;
      else if (trees[i * TREE_STRIDE + F.TRUNK] > 0) woodTrunked++;
    }
    const trunks = new THREE.InstancedMesh(TRUNK_GEO, TRUNK_MATERIAL, trunked);
    const woodTrunks = new THREE.InstancedMesh(TRUNK_GEO, TRUNK_MATERIAL, woodTrunked);
    const broad = new THREE.InstancedMesh(BROAD_GEO, BROAD_MATERIAL, total - needles);
    const needle = new THREE.InstancedMesh(NEEDLE_GEO, NEEDLE_MATERIAL, needles);
    const pointKeys = new Map<string, string>();
    const coordKey = (x: number, y: number) => `${Math.round(x * 1e12)}:${Math.round(y * 1e12)}`;
    for (const point of points) if (point.key) {
      const c = MercatorCoordinate.fromLngLat({ lng: point.p[0], lat: point.p[1] }, 0);
      pointKeys.set(coordKey(c.x, c.y), point.key);
    }
    const broadKeys: (string | undefined)[] = [], needleKeys: (string | undefined)[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const colour = new THREE.Color();
    let b = 0, nd = 0, tr = 0, wtr = 0;
    this.broadSeeds = new Float32Array(total - needles);
    this.lat = (s + n) / 2;
    for (let i = 0; i < total; i++) {
      const o = i * TREE_STRIDE;
      const height = trees[o + F.HEIGHT], crown = trees[o + F.CROWN], seed = trees[o + F.SEED], flags = trees[o + F.FLAGS];
      const isNeedle = (flags & NEEDLE_FLAG) !== 0;
      const x = (trees[o + F.MX] - origin.x) / unit, y = -(trees[o + F.MY] - origin.y) / unit;
      // Рельеф (эксперимент): дерево — на отметке земли в своей точке
      const gz = trees[o + F.LIFT] + (!ground.on ? 0 : ground.at(new MercatorCoordinate(trees[o + F.MX], trees[o + F.MY], 0).toLngLat().toArray() as [number, number]));
      if (i === 0) { this.zMin = this.zMax = gz; } else { this.zMin = Math.min(this.zMin, gz); this.zMax = Math.max(this.zMax, gz); }
      const key = pointKeys.get(coordKey(trees[o + F.MX], trees[o + F.MY]));
      // Дерево ряда или леса — выбирается его объект (подсветки отдельного экземпляра у него нет)
      const src = trees[o + F.SRC], pickKey = key ?? (src ? sources[src - 1] : undefined);
      // Крона: у лиственного — верхние 65 % высоты, у хвойного — от 15 % до верха; ствол уходит в крону
      const base = height * (isNeedle ? NEEDLE_CROWN_BASE : BROAD_CROWN_BASE);
      q.setFromAxisAngle(zAxis, seed * Math.PI * 2);
      const trunk = trees[o + F.TRUNK];
      if (trunk > 0) {
        m.compose(pos.set(x, y, gz), q, scale.set(trunk, trunk, base + (height - base) * 0.3));
        if (!(flags & WOOD_FLAG)) { trunks.setMatrixAt(tr, m); this.pointByTrunk[tr] = pickKey; tr++; }
        else { woodTrunks.setMatrixAt(wtr, m); this.pointByWoodTrunk[wtr] = pickKey; wtr++; }
      }
      m.compose(pos.set(x, y, gz + base), q, scale.set(crown / 2, crown / 2, height - base));
      // Разброс оттенка: светлее/темнее и чуть теплее/холоднее — множитель к цвету материала
      const l = 0.85 + 0.3 * seed, warm = 0.06 * (hash(i, Math.round(seed * 1e6)) - 0.5);
      colour.setRGB(l * (1 + warm), l, l * (1 - warm));
      if (isNeedle) {
        needle.setMatrixAt(nd, m); needle.setColorAt(nd, colour); needleKeys[nd] = pickKey;
        if (key) this.selectedInstances.set(key, { crown: needle, crownIndex: nd, trunkIndex: trunk > 0 && !(flags & WOOD_FLAG) ? tr - 1 : undefined, x, y, z: gz });
        nd++;
      } else {
        broad.setMatrixAt(b, m); broad.setColorAt(b, colour); broadKeys[b] = pickKey; this.broadSeeds[b] = seed;
        if (key) this.selectedInstances.set(key, { crown: broad, crownIndex: b, trunkIndex: trunk > 0 && !(flags & WOOD_FLAG) ? tr - 1 : undefined, x, y, z: gz });
        b++;
      }
    }
    // Дальний план — те же матрицы и цвета (общие буферы), другие модели
    const farOf = (mesh: THREE.InstancedMesh, material: THREE.ShaderMaterial) => {
      const f = new THREE.InstancedMesh(BILLBOARD_GEO, material, mesh.count);
      this.billboards.push(material);
      this.nearOf.set(f, mesh);
      f.instanceMatrix = mesh.instanceMatrix;
      f.instanceColor = mesh.instanceColor;
      return f;
    };
    // Стволы — только у отдельных деревьев и рядов, их немного: остаются и на дальнем плане (иначе кроны висят в воздухе)
    this.trunks = trunks;
    this.woodTrunks = woodTrunks;
    this.broad = broad;
    this.recolour();
    this.near.push(broad, needle);
    this.far.push(farOf(broad, billboardMaterial(0, WHITE)), farOf(needle, billboardMaterial(0.5, NEEDLE_MATERIAL.color)));
    this.pointByCrown.set(broad, broadKeys);
    this.pointByCrown.set(needle, needleKeys);
    this.pointByCrown.set(this.far[0], broadKeys);
    this.pointByCrown.set(this.far[1], needleKeys);
    for (const mesh of [trunks, woodTrunks, ...this.near, ...this.far]) {
      mesh.frustumCulled = false;
      if (mesh.count) this.scene.add(mesh);
    }
    this.ambient.position.set(0, 0, 1);
    this.hemi.position.set(0, 0, 1);
    const sun = this.sun = lit(new THREE.DirectionalLight(0xffffff, 1.8));
    sun.position.set(-0.5, -1, 1.5);
    this.scene.add(this.ambient, this.hemi, sun);
    this.setFar(false);
  }

  /** Цвета лиственных крон: лето или сегодняшний сезон, разброс оттенка, бледность «Убрать цвета». */
  recolour() {
    const now = new Date();
    const day = dayOf(now.getMonth() + 1, now.getDate());
    const base = new THREE.Color();
    const colour = new THREE.Color();
    this.broadSeeds.forEach((seed, i) => {
      if (seasonal) seasonColour(base, day, this.lat, seed); else base.copy(SUMMER);
      const l = 0.85 + 0.3 * seed, warm = 0.06 * (hash(Math.round(seed * 1e6), 7) - 0.5);
      colour.setRGB(base.r * l * (1 + warm), base.g * l, base.b * l * (1 - warm));
      this.broad.setColorAt(i, colour);
    });
    if (this.broad.instanceColor) this.broad.instanceColor.needsUpdate = true;
  }

  applyLighting(hemisphere: boolean) {
    this.ambient.visible = !hemisphere;
    this.hemi.visible = hemisphere;
  }

  private readonly a = new THREE.Vector4();
  private readonly b = new THREE.Vector4();

  /**
   * Перед кадром (camera.projectionMatrix уже выставлена, viewportHeight — в px): false — тайл целиком вне
   * кадра, не рисовать. Иначе выбирается детализация: если 15-метровое дерево хоть где-то в тайле (углы,
   * центр) крупнее FAR_PX — подробные модели.
   */
  /** Тайл в прошлом кадре был в кадре и вблизи (модели, не спрайты) — только тогда деревья отбрасывают тень. */
  /** Тайл в кадре (ближний или дальний план): тени — у обоих. */
  shown = false;

  /** Тень на земле: стволы и заместители крон (ближний вид; стволы лесов — нет). */
  shadowCasters(): { objects: THREE.Object3D[]; groundZ?: number; top?: number; sunFacingOnly?: boolean }[] {
    // Тени и у дальнего плана (спрайтов): заместители — плоские диски и конусы, их рисовать дёшево
    if (!this.shown) return [];
    // Заместители крон делят с кронами матрицы экземпляров (и скрытые экземпляры тоже)
    this.shadowProxies ??= this.near.map((crown) => {
      const proxy = new THREE.InstancedMesh(crown.geometry === BROAD_GEO ? BROAD_SHADOW_GEO : NEEDLE_SHADOW_GEO, crown.material, crown.instanceMatrix.count);
      proxy.instanceMatrix = crown.instanceMatrix;
      return [crown, proxy] as const;
    });
    for (const [crown, proxy] of this.shadowProxies) proxy.count = crown.count;
    // Стволы — как есть (открытый цилиндр в 5 граней); стволы лесов — без тени. Земля у кроны — ниже её начала:
    // крона с доли k высоты, масштаб по z — (1 − k)·высота
    // Высота дерева в долях ствола (ствол — основание кроны + 30 % кроны; лиственное ≈ 1,83, хвойное ≈ 2,5)
    return [{ objects: [this.trunks], top: 1 / (BROAD_CROWN_BASE + 0.3 * (1 - BROAD_CROWN_BASE)) }, ...this.shadowProxies.map(([crown, proxy]) => {
      const k = crown.geometry === BROAD_GEO ? BROAD_CROWN_BASE : NEEDLE_CROWN_BASE;
      return { objects: [proxy], groundZ: -k / (1 - k), sunFacingOnly: crown.geometry === NEEDLE_GEO };
    })];
  }
  private shadowProxies?: (readonly [THREE.InstancedMesh, THREE.InstancedMesh])[];

  prepare(viewportHeight: number): boolean {
    const pm = this.camera.projectionMatrix;
    let far = true, trunks = false;
    // Отсечение: все углы тайла (на земле и на высоте деревьев) по одну сторону одной плоскости кадра
    let left = 0, right = 0, below = 0, above = 0, behind = 0;
    for (const p of this.probes) {
      this.a.set(p.x, p.y, this.zMin, 1).applyMatrix4(pm);
      this.b.set(p.x, p.y, this.zMin + PROBE_HEIGHT, 1).applyMatrix4(pm);
      this.c.set(p.x, p.y, this.zMax + PROBE_HEIGHT, 1).applyMatrix4(pm);
      for (const v of [this.a, this.b, this.c]) {
        if (v.x < -v.w) left++;
        if (v.x > v.w) right++;
        if (v.y < -v.w) below++;
        if (v.y > v.w) above++;
        if (v.w <= 0) behind++;
      }
      // Точка за камерой — тайл тянется прямо под неё, значит рядом
      if (this.a.w <= 0 || this.b.w <= 0) { far = false; trunks = true; } else {
        const px = Math.abs(this.b.y / this.b.w - this.a.y / this.a.w) * viewportHeight / 2;
        if (px > FAR_PX) far = false;
        if (px > WOOD_TRUNK_PX) trunks = true;
      }
    }
    const all = this.probes.length * 3;
    if (left === all || right === all || below === all || above === all || behind === all) { this.shown = false; return false; }
    this.shown = true;
    this.setFar(far);
    this.woodTrunks.visible = trunks;
    if (far) {
      // Глаз: точка, которая проецируется в (0, 0, ·, 0)
      this.eye.set(0, 0, 1, 0).applyMatrix4(this.inv.copy(pm).invert());
      for (const m of this.billboards) (m.uniforms.eye.value as THREE.Vector3).set(this.eye.x / this.eye.w, this.eye.y / this.eye.w, this.eye.z / this.eye.w);
      // Свет — как в сцене моделей: рассеянный или небо/земля (applyLighting включает один из них)
      BILLBOARD_LIGHT.ambient.value = this.ambient.visible ? this.ambient.intensity : 0;
      BILLBOARD_LIGHT.hemi.value = this.hemi.visible ? this.hemi.intensity : 0;
      if (this.sun) BILLBOARD_LIGHT.sunI.value = this.sun.intensity;
    }
    return true;
  }

  private setFar(far: boolean) {
    if (this.isFar === far) return;
    this.isFar = far;
    for (const mesh of this.near) mesh.visible = !far;
    for (const mesh of this.far) mesh.visible = far;
  }

  /** Точное попадание в видимую геометрию дерева: ключ отдельного дерева (узла), ряда или леса. */
  pick(x: number, y: number, width: number, height: number, projection: THREE.Matrix4): { key: string; depth: number; point: THREE.Vector3 } | undefined {
    const inv = projection.clone().invert();
    const near = new THREE.Vector3(2 * x / width - 1, 1 - 2 * y / height, -1).applyMatrix4(inv);
    const far = new THREE.Vector3(2 * x / width - 1, 1 - 2 * y / height, 1).applyMatrix4(inv);
    const ray = new THREE.Raycaster(near, far.sub(near).normalize());
    this.scene.updateMatrixWorld(true);
    let best: { key: string; depth: number; point: THREE.Vector3 } | undefined;
    for (const shown of [this.trunks, ...this.near, ...this.far]) {
      if (!shown.visible || !shown.count) continue;
      const mesh = this.nearOf.get(shown) ?? shown;
      const keys = mesh === this.trunks ? this.pointByTrunk : this.pointByCrown.get(mesh)!;
      for (const hit of ray.intersectObject(mesh, false)) {
        const key = keys[hit.instanceId ?? -1];
        if (key && (!best || hit.distance < best.depth)) best = { key, depth: hit.distance, point: hit.point.clone() };
      }
    }
    return best;
  }

  /** Скрытые экземпляры полупрозрачных объектов (исходные матрицы — вернуть) и их полупрозрачные копии. */
  private ghostSaved: { mesh: THREE.InstancedMesh; index: number; m: THREE.Matrix4 }[] = [];
  private ghostMeshes: THREE.InstancedMesh[] = [];

  /** Деревья рядов и лесов keys — полупрозрачные (их правят «Формой»: контур и вершины видны сквозь кроны). */
  ghost(keys: ReadonlySet<string>) {
    for (const { mesh, index, m } of this.ghostSaved) { mesh.setMatrixAt(index, m); mesh.instanceMatrix.needsUpdate = true; }
    this.ghostSaved = [];
    for (const g of this.ghostMeshes) { this.scene.remove(g); g.dispose(); }
    this.ghostMeshes = [];
    if (!keys.size) return;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    // Билборды дальнего плана делят матрицы с подробными кронами — каждый буфер один раз
    const done = new Set<THREE.InstancedBufferAttribute>();
    for (const [mesh, ids] of [[this.trunks, this.pointByTrunk] as const, [this.woodTrunks, this.pointByWoodTrunk] as const, ...this.pointByCrown]) {
      if (done.has(mesh.instanceMatrix)) continue;
      done.add(mesh.instanceMatrix);
      const mats: THREE.Matrix4[] = [];
      ids.forEach((k, i) => {
        if (!k || !keys.has(k) || i >= mesh.count) return;
        const m = new THREE.Matrix4();
        mesh.getMatrixAt(i, m);
        this.ghostSaved.push({ mesh, index: i, m });
        mats.push(m);
        mesh.setMatrixAt(i, zero);
      });
      if (!mats.length) continue;
      mesh.instanceMatrix.needsUpdate = true;
      const g = new THREE.InstancedMesh(mesh.geometry, mesh === this.trunks || mesh === this.woodTrunks ? GHOST_TRUNK : GHOST_CROWN, mats.length);
      mats.forEach((m, i) => g.setMatrixAt(i, m));
      g.renderOrder = 10;
      g.frustumCulled = false;
      this.scene.add(g);
      this.ghostMeshes.push(g);
    }
  }

  /** Подсветка кроны и ствола выбранных деревьев, плюс кружок на земле в исходной точке. */
  select(keys: ReadonlySet<string> | undefined) {
    this.clearSelection();
    if (!keys?.size) return;
    const group = new THREE.Group();
    const material = new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    const addMesh = (source: THREE.InstancedMesh, index: number) => {
      const mesh = new THREE.Mesh(source.geometry, material);
      source.getMatrixAt(index, mesh.matrix);
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 1000;
      group.add(mesh);
    };
    for (const key of keys) {
      const selected = this.selectedInstances.get(key);
      if (!selected) continue;
      addMesh(selected.crown, selected.crownIndex);
      if (selected.trunkIndex !== undefined) addMesh(this.trunks, selected.trunkIndex);
      const circle = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.48, 32), material);
      circle.position.set(selected.x, selected.y, (selected.z ?? 0) + 0.08);
      circle.renderOrder = 1001;
      group.add(circle);
    }
    if (!group.children.length) { material.dispose(); return; }
    this.scene.add(group);
    this.selectedOverlay = group;
  }

  private clearSelection() {
    if (!this.selectedOverlay) return;
    this.scene.remove(this.selectedOverlay);
    const materials = new Set<THREE.Material>();
    this.selectedOverlay.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        materials.add(object.material);
        if (object.geometry instanceof THREE.RingGeometry) object.geometry.dispose();
      }
    });
    for (const material of materials) material.dispose();
    this.selectedOverlay = undefined;
  }

  dispose() {
    this.clearSelection();
    for (const g of this.ghostMeshes) g.dispose();
    this.trunks.dispose();
    this.woodTrunks.dispose();
    for (const mesh of this.near) mesh.dispose();
    for (const mesh of this.far) mesh.dispose();
    for (const m of this.billboards) m.dispose();
    this.scene.clear();
  }
}
