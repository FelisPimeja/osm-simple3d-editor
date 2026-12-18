import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { isBridge, isRailTags, isTunnel, ROAD_LINE_KINDS, roadLevel, roadLineKind, type RoadLineKind, type RoadWay } from '../osm/roads';
import { MAT_PATH, MAT_ROAD, type RoadDebugData, type RoadMeshData } from './road-geometry';
import type { RoadsDebugHook } from './roads-layer';
import type { LonLat } from '../osm/model';

/**
 * Панель отладки дорог (только dev): служебные виды сборки дорог и железных дорог поверх (или вместо) модели.
 * - lines — оси отрезков графа на высоте профиля, цвет по layer (0 — серый, выше — жёлтый → красный, ниже — зелёный → синий);
 * - piers — оси опор мостов;
 * - ribbons — сырые ленты отрезков (до разбивки поверхности), плоские;
 * - merged — объединённые ленты: накладывающиеся ленты одного полотна слиты в один многоугольник, цвет по высоте над землёй;
 * - ramps — объёмы подходов (не мост и не тоннель, нарисованы объёмом); модель дорог при этом скрыта.
 * Всё рисуется без проверки глубины («сквозь» модель и рельеф) и чуть приподнято. Клик выбирает объект.
 */
export type RoadDebugMode = 'lines' | 'piers' | 'ribbons' | 'merged' | 'ramps';
export const ROAD_DEBUG_MODES: RoadDebugMode[] = ['lines', 'piers', 'ribbons', 'merged', 'ramps'];

/** Выбранное в отладке: путь и, для линий и лент, отрезок графа; для опор — номер опоры. */
export interface RoadDebugPick { mode: RoadDebugMode; wi: number; way: RoadWay; edge?: number; pier?: number }

/** Чисел на отрезок в RoadDebugData.lines. */
const LS = 10;
const LINE_LIFT = 0.3, RIBBON_LIFT = 0.05;
/** Треугольник объёма — часть рампы, если его центр не дальше полуширины + этого от отрезка рампы (откосы насыпи), м. */
const RAMP_REACH_M = 12;
/** Радиус попадания по линиям и опорам, px. */
const HIT_PX = 6;
const PICKED = new THREE.Color('#00e5ff');
const PIER = new THREE.Color('#d500f9');
const RAMP = new THREE.Color('#ff7043');
const MERGED_LIFT = 0.1;

const UP = ['#ffd600', '#ff9100', '#e53935', '#8b0000'].map((c) => new THREE.Color(c));
const DOWN = ['#2e7d32', '#1e88e5', '#0d47a1', '#0a1a5c'].map((c) => new THREE.Color(c));
/** Цвет по layer: 0 — чёрный; 1…5 — жёлтый → оранжевый → красный; −1…−5 — зелёный → синий → тёмно-синий. */
export function layerColor(layer: number): THREE.Color {
  if (layer === 0) return new THREE.Color('#808080');
  const stops = layer > 0 ? UP : DOWN;
  const t = Math.min(1, (Math.abs(layer) - 1) / 4) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(t));
  return stops[i].clone().lerp(stops[i + 1], t - i);
}

/** Высота над землёй, ниже которой линия — «на земле» (серая), м; высота, с которой цвет крайний, м. */
const FLAT_M = 0.25, FULL_M = 20;
/**
 * Цвет по высоте над землёй: на земле — серый; выше — жёлтый → оранжевый → красный, ниже — зелёный → синий →
 * тёмно-синий. Шкала — по корню: полметра подъёма уже заметно жёлтые, а 10 и 20 м различимы.
 */
export function heightColor(h: number): THREE.Color {
  if (!Number.isFinite(h) || Math.abs(h) < FLAT_M) return new THREE.Color('#808080');
  const stops = h > 0 ? UP : DOWN;
  const t = Math.min(1, Math.sqrt(Math.abs(h) / FULL_M)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(t));
  return stops[i].clone().lerp(stops[i + 1], t - i);
}
/** Цвет высоты (как heightColor) — тремя числами в массив, без объектов: отладочный слой красит сотни тысяч вершин. */
const GREY = new THREE.Color('#808080');
function pushHeightColor(h: number, out: number[]) {
  if (!Number.isFinite(h) || Math.abs(h) < FLAT_M) { out.push(GREY.r, GREY.g, GREY.b); return; }
  const stops = h > 0 ? UP : DOWN;
  const t = Math.min(1, Math.sqrt(Math.abs(h) / FULL_M)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(t)), f = t - i;
  const a = stops[i], b = stops[i + 1];
  out.push(a.r + (b.r - a.r) * f, a.g + (b.g - a.g) * f, a.b + (b.b - a.b) * f);
}
/**
 * Ж/д — двойная линия с постоянным на экране промежутком: широкая линия цвета высоты и поверх узкая цвета фона.
 * Тоннель — пунктир: штрих и промежуток, м. Мост — светло-серая подложка.
 */
/** Толщина рёбер между гранями объединённых лент, px. */
const SEAM_PX = 0.5;
const RAIL_GAP_PX = 2, DASH_M = 2, GAP_M = 1.5;
/** Точечный штрих (лестницы), м. */
const DOT_M = 0.25, DOT_GAP_M = 0.3;
/** Штрих линии: тоннель — пунктир, лестница — точки. */
type Dash = false | 'dash' | 'dot';
const RAIL_GAP = new THREE.Color('#f4f1ea');
const CASING = new THREE.Color('#b4b4b4');

/** Толщина осей дорог и выбранного, px; размер точек концов путей, px. */
const LINE_PX = 2.5, PICKED_PX = 4, END_PX = 7;
/** Ж/д: две линии по LINE_PX и промежуток между ними. Подложка моста шире линии на столько, px. */
const RAIL_PX = LINE_PX * 2 + RAIL_GAP_PX, CASING_PX = 4;
/** Пешеходные и велодорожки — тонкой линией, px. */
const PATH_PX = 1.2;
/** Лестница — точками, толще дорожки: иначе точки не видны. */
const STEPS_PX = 2.5;
/** Насколько дорожки бледнее (доля цвета фона). */
const PATH_PALE = 0.3;
/** Точки концов дорожек, px. */
const PATH_END_PX = 5;
export { ROAD_LINE_KINDS, type RoadLineKind };
const lineKindOf = roadLineKind;
/** Толстые отрезки (экранная толщина в px): пары вершин xyz, цвета по вершинам или один цвет. */
/**
 * depth: 'write' — проверка и запись глубины (сама линия), 'under' — проверка без записи (подложка: иначе она в той же
 * плоскости спорит с линией по глубине и просвечивает пунктиром), 'over' — со сдвигом к камере (промежуток ж/д
 * поверх своей линии), false — без глубины (подсветка выбранного).
 */
function fatLines(pos: Float32Array, width: number, col?: Float32Array, color?: THREE.Color, dashed: Dash = false, depth: 'write' | 'under' | 'over' | false = 'write'): LineSegments2 {
  const g = new LineSegmentsGeometry();
  g.setPositions(pos);
  if (col) g.setColors(col);
    // С глубиной: здания впереди закрывают линии, позади — нет (подложка, линия и промежуток ж/д — в одной плоскости, LessEqual)
  const m = new LineMaterial({ linewidth: width, vertexColors: !!col, color: color ?? 0xffffff, transparent: !depth, depthTest: !!depth, depthWrite: depth === 'write',
    polygonOffset: depth === 'over', polygonOffsetFactor: -2, polygonOffsetUnits: -8,
    dashed: !!dashed, dashSize: dashed === 'dot' ? DOT_M : DASH_M, gapSize: dashed === 'dot' ? DOT_GAP_M : GAP_M, dashScale: 1 });
  const l = new LineSegments2(g, m);
  if (dashed) l.computeLineDistances();
  const size = new THREE.Vector2();
  // Толщина в пикселях — материалу нужен размер холста
  l.onBeforeRender = (renderer) => { renderer.getSize(size); m.resolution.copy(size); };
  return l;
}
/** Круглая точка (размер точек — в пикселях буфера, квадратные без маски). */
let dot: THREE.Texture | undefined;
function dotTexture(): THREE.Texture {
  if (dot) return dot;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff';
  x.beginPath(); x.arc(32, 32, 30, 0, Math.PI * 2); x.fill();
  return (dot = new THREE.CanvasTexture(c));
}
/** Точки концов путей: белая подложка и цвет поверх. */
/** Точки концов линий — только в этом радиусе от центра карты, м (дальше они сливаются в сплошную рябь). */
const END_RADIUS_M = 1000;
/** Центр карты в локальных метрах сборки — общий для всех материалов точек концов. */
const endCenter = { value: new THREE.Vector2(0, 0) };
function endPoints(pos: Float32Array, col: Float32Array, px0 = END_PX): THREE.Group {
  const g = new THREE.Group(), px = devicePixelRatio || 1;
  const mat = (size: number, o: THREE.PointsMaterialParameters) => {
    const m = new THREE.PointsMaterial({ ...o, size: size * px, sizeAttenuation: false, map: dotTexture(), alphaTest: 0.5, depthTest: true, depthWrite: false });
    m.onBeforeCompile = (sh) => {
      sh.uniforms.endCenter = endCenter;
      sh.vertexShader = sh.vertexShader.replace('void main() {', `uniform vec2 endCenter;\nvoid main() {`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nif (distance(position.xy, endCenter) > ${END_RADIUS_M}.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }`);
      // Keep the marker on the line in screen space, but resolve depth ties in its favour.
      sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\ngl_Position.z -= 0.000001 * gl_Position.w;');
    };
    return m;
  };
  const under = new THREE.Points(geometry(pos), mat(px0 + 3, { color: 0xffffff }));
  const over = new THREE.Points(geometry(pos, col), mat(px0, { vertexColors: true }));
  under.renderOrder = 14; over.renderOrder = 15;
  g.add(under, over);
  return g;
}
const lineMat = (opacity = 1) => new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false });

export class RoadsDebug implements RoadsDebugHook {
  readonly group = new THREE.Group();
  readonly modes: Record<RoadDebugMode, boolean> = { lines: true, piers: false, ribbons: false, merged: false, ramps: false };
  /** Какие виды путей показаны — во всех слоях отладки и в модели дорог. */
  readonly lineKinds: Record<RoadLineKind, boolean> = { road: true, foot: true, rail: true, tram: true, subway: true, indoor: true };
  /** Группы каждого вида во всех слоях (линии, опоры, ленты, рампы) — видимость по lineKinds. */
  private kindGroups = new Map<RoadLineKind, THREE.Group[]>();
  /** Меняется при переключении видов: слой дорог по нему перестраивает фильтр модели. */
  private kindRev = 0;
  /** Вид каждого пути (для выбора: скрытые виды не выбираются). */
  private kindOf: RoadLineKind[] = [];
  /** Скрыть модель дорог и без рамп. */
  hideRoads = false;
  private data?: RoadDebugData;
  private ways: RoadWay[] = [];
  /** Треугольники рамп (xyz × 3) и пути треугольников. */
  private rampPos = new Float32Array(0);
  private rampWays = new Int32Array(0);
  private objects: Partial<Record<RoadDebugMode, THREE.Object3D>> = {};
  /** Сборка слоёв выключенных режимов — до включения. */
  private pending: Partial<Record<RoadDebugMode, () => void>> = {};
  private highlight?: THREE.Object3D;
  /** Выбранные (Shift+клик добавляет и убирает); последний — основной. */
  picks: RoadDebugPick[] = [];
  get picked(): RoadDebugPick | undefined { return this.picks[this.picks.length - 1]; }
  /** Сборка поменялась (выбор снят) или вид переключён — перерисовать карту и панель свойств. */
  onChange?: () => void;

  constructor(private readonly view: { viewProjection: THREE.Matrix4; repaint(): void; canvas(): HTMLCanvasElement }) {
    this.group.renderOrder = 10;
  }

  setCenter(x: number, y: number) { endCenter.value.set(x, y); }

  hideModel() { return this.hideRoads || this.modes.ramps; }

  /** Слой режима строится, когда режим включён: выключенные слои не стоят времени при каждой сшивке ячеек. */
  private lazy(mode: RoadDebugMode, build: () => void) {
    if (this.modes[mode]) build(); else this.pending[mode] = build;
  }

  setMode(mode: RoadDebugMode, on: boolean) {
    this.modes[mode] = on;
    const build = on ? this.pending[mode] : undefined;
    if (build) { delete this.pending[mode]; build(); }
    const o = this.objects[mode];
    if (o) o.visible = on;
    if (!on && this.picks.some((p) => p.mode === mode)) this.setPicks(this.picks.filter((p) => p.mode !== mode));
    this.view.repaint();
  }

  setLineKind(kind: RoadLineKind, on: boolean) {
    this.lineKinds[kind] = on;
    for (const g of this.kindGroups.get(kind) ?? []) g.visible = on;
    this.kindRev++;
    if (!on && this.picks.some((p) => this.kindOf[p.wi] === kind)) this.setPicks(this.picks.filter((p) => this.kindOf[p.wi] !== kind));
    this.view.repaint();
  }

  /** Ключ фильтра модели (меняется с видами). */
  filterKey(): string { return ROAD_LINE_KINDS.every((k) => this.lineKinds[k]) ? '' : `${this.kindRev}`; }

  /**
   * Фильтр треугольников модели по метке (RoadPart.ways): путь (номер в сборке), покрытие проезжей части или
   * дорожек (MAT_ROAD, MAT_PATH), площадь (< 0, к автодорогам). undefined — все виды показаны.
   */
  modelFilter(): ((label: number) => boolean) | undefined {
    if (!this.filterKey()) return;
    const k = this.lineKinds, of = this.kindOf;
    return (label) => label < 0 || label === MAT_ROAD ? k.road : label === MAT_PATH ? k.foot : k[of[label] ?? 'road'];
  }

  /** Группа вида kind внутри корня слоя (видимость — по lineKinds). */
  private kindGroup(root: THREE.Group, kind: RoadLineKind): THREE.Group {
    let g = root.children.find((c) => c.userData.kind === kind) as THREE.Group | undefined;
    if (!g) {
      g = new THREE.Group();
      g.userData.kind = kind;
      g.visible = this.lineKinds[kind];
      root.add(g);
      const list = this.kindGroups.get(kind);
      if (list) list.push(g); else this.kindGroups.set(kind, [g]);
    }
    return g;
  }

  setHideRoads(on: boolean) { this.hideRoads = on; this.view.repaint(); }

  /** Сборка из отладочных данных новой сети. */
  install(data: RoadMeshData, built: RoadWay[], all: RoadWay[], at: (p: LonLat) => [number, number, number]) {
    this.clear();
    // Пути вне сборки (дороги на земле без слоя дорог) — линиями на земле: дописываются после отрезков сборки
    const inBuild = new Set(built.map((w) => w.id)), extra = all.filter((w) => !inBuild.has(w.id));
    const d0 = data.debug!, add: number[] = [];
    extra.forEach((w, k) => {
      const wi = built.length + k;
      let prev: [number, number, number] | undefined;
      for (const c of w.coords) {
        const p = at(c);
        if (prev) add.push(...prev, ...p, wi, 0, 0, 0);
        prev = p;
      }
    });
    const allLines = new Float32Array(d0.lines.length + add.length);
    allLines.set(d0.lines); allLines.set(add, d0.lines.length);
    const wayHeight = new Float32Array(built.length + extra.length).fill(NaN), group = new Int32Array(built.length + extra.length).fill(-1);
    wayHeight.set(d0.wayHeight); group.set(d0.group);
    const d: RoadDebugData = { ...d0, lines: allLines, wayHeight, group };
    const ways = [...built, ...extra];
    this.data = d;
    this.ways = ways;
    const colorOf = ways.map((w) => layerColor(roadLevel(w.tags)));

    // Оси отрезков: цвет — по высоте над землёй у каждого конца (видно, как дорога подстраивается к уклону).
    // Начертание: ж/д — двойная линия, тоннель — пунктир, мост — с тёмной обводкой
    const L = d.lines, nl = L.length / LS;
    const kind = ways.map((w) => {
      const cat = lineKindOf(w.tags), rail = cat === 'rail' || cat === 'tram' || cat === 'subway', path = cat === 'foot' || cat === 'indoor';
      return { cat, rail, path, steps: w.tags.highway === 'steps', tunnel: isTunnel(w.tags), bridge: isBridge(w.tags), px: rail ? RAIL_PX : w.tags.highway === 'steps' ? STEPS_PX : path ? PATH_PX : LINE_PX };
    });
    this.kindOf = kind.map((k) => k.cat);
    // По виду (автодороги, дорожки, ж/д, трамвай) — своя группа: включается отдельно
    type Batch = { p: number[]; c: number[]; px: number; rail: boolean; dashed: Dash };
    const batches = new Map<string, Batch>(), casings = new Map<string, { px: number; p: number[] }>();
    const batch = (cat: RoadLineKind, px: number, rail: boolean, dashed: Dash) => {
      const key = `${cat}/${px}/${dashed}`;
      let b = batches.get(key);
      if (!b) batches.set(key, b = { p: [], c: [], px, rail, dashed });
      return b;
    };
    for (let i = 0; i < nl; i++) {
      const j = i * LS, k = kind[L[j + 6]];
      const ax = L[j], ay = L[j + 1], az = L[j + 2] + LINE_LIFT, bx = L[j + 3], by = L[j + 4], bz = L[j + 5] + LINE_LIFT;
      if (k.bridge) { const key = `${k.cat}/${k.px}`; let cs = casings.get(key); if (!cs) casings.set(key, cs = { px: k.px, p: [] }); cs.p.push(ax, ay, az, bx, by, bz); }
      const out = batch(k.cat, k.px, k.rail, k.steps ? 'dot' : k.tunnel ? 'dash' : false);
      out.p.push(ax, ay, az, bx, by, bz);
      const c0 = out.c.length;
      pushHeightColor(L[j + 8], out.c); pushHeightColor(L[j + 9], out.c);
      // Дорожки — бледнее: цвет высоты разбавлен цветом фона
      // Лестницы — точками, поэтому не бледнее: иначе не читаются
      if (k.path && !k.steps) for (let q = c0; q < c0 + 6; q++) { const bg = q % 3 === 0 ? RAIL_GAP.r : q % 3 === 1 ? RAIL_GAP.g : RAIL_GAP.b; out.c[q] += (bg - out.c[q]) * PATH_PALE; }
    }
    const lines = new THREE.Group();
    const catOf = (key: string) => this.kindGroup(lines, key.split('/')[0] as RoadLineKind);
    for (const [key, { px: w, p }] of casings) {
      const o = fatLines(new Float32Array(p), w + (w < LINE_PX ? CASING_PX / 2 : CASING_PX), undefined, CASING, false, 'under');
      o.renderOrder = 11;
      catOf(key).add(o);
    }
    for (const [key, { p, c, px, rail, dashed }] of batches) {
      const pos = new Float32Array(p);
      const o = fatLines(pos, px, new Float32Array(c), undefined, dashed);
      o.renderOrder = 12;
      catOf(key).add(o);
      if (rail) { const gap = fatLines(pos, RAIL_GAP_PX, undefined, RAIL_GAP, dashed, 'over'); gap.renderOrder = 13; catOf(key).add(gap); }
    }
    // Концы путей: начало первого отрезка и конец последнего (отрезки пути идут подряд). Дорожки — меньше и бледнее
    const endColor = (wi: number, h: number) => { const c = heightColor(h); return kind[wi].path ? c.lerp(RAIL_GAP, PATH_PALE) : c; };
    const ends = new Map<RoadLineKind, { p: number[]; c: number[] }>(ROAD_LINE_KINDS.map((k) => [k, { p: [], c: [] }]));
    const end = (wi: number, x: number, y: number, z: number, h: number) => {
      const c = endColor(wi, h), e = ends.get(kind[wi].cat)!;
      e.p.push(x, y, z + LINE_LIFT); e.c.push(c.r, c.g, c.b);
    };
    for (let i = 0; i < nl; i++) {
      const j = i * LS, wi = L[j + 6];
      if (i === 0 || L[(i - 1) * LS + 6] !== wi) end(wi, L[j], L[j + 1], L[j + 2], L[j + 8]);
      if (i === nl - 1 || L[(i + 1) * LS + 6] !== wi) end(wi, L[j + 3], L[j + 4], L[j + 5], L[j + 9]);
    }
    for (const [cat, e] of ends) if (e.p.length) this.kindGroup(lines, cat).add(endPoints(new Float32Array(e.p), new Float32Array(e.c), cat === 'foot' || cat === 'indoor' ? PATH_END_PX : END_PX));
    this.add('lines', lines, 12);

    this.lazy('piers', () => {
    // Опоры
    const P = d.piers, np = P.length / 5;
    const pierBy = new Map<RoadLineKind, { p: number[]; c: number[] }>();
    for (let i = 0; i < np; i++) {
      const cat = kind[P[i * 5 + 4]]?.cat ?? 'road';
      let e = pierBy.get(cat); if (!e) pierBy.set(cat, e = { p: [], c: [] });
      e.p.push(P[i * 5], P[i * 5 + 1], P[i * 5 + 2], P[i * 5], P[i * 5 + 1], P[i * 5 + 3] + LINE_LIFT);
      e.c.push(PIER.r, PIER.g, PIER.b, PIER.r, PIER.g, PIER.b);
    }
    const piers = new THREE.Group();
    for (const [cat, e] of pierBy) { const o = fatLines(new Float32Array(e.p), LINE_PX, new Float32Array(e.c)); o.renderOrder = 13; this.kindGroup(piers, cat).add(o); }
    this.add('piers', piers, 13);

    });
    const R = d.ribbons;
    this.lazy('ribbons', () => {
    // Сырые ленты: заливка и контур
    const nr = R.length / 12;
    const ribBy = new Map<RoadLineKind, { rp: number[]; rc: number[]; op: number[]; oc: number[] }>();
    for (let i = 0; i < nr; i++) {
      if (kind[L[i * LS + 6]].cat === 'indoor') continue; // indoor-коридоры — без лент
      const wi = L[i * LS + 6], c = colorOf[wi], o = i * 12;
      let e = ribBy.get(kind[wi].cat); if (!e) ribBy.set(kind[wi].cat, e = { rp: [], rc: [], op: [], oc: [] });
      const v = (k: number, arr: number[]) => { arr.push(R[o + k * 3], R[o + k * 3 + 1], R[o + k * 3 + 2] + RIBBON_LIFT); };
      v(0, e.rp); v(1, e.rp); v(2, e.rp); v(0, e.rp); v(2, e.rp); v(3, e.rp);
      v(0, e.op); v(1, e.op); v(1, e.op); v(2, e.op); v(2, e.op); v(3, e.op); v(3, e.op); v(0, e.op);
      for (let k = 0; k < 6; k++) e.rc.push(c.r, c.g, c.b);
      for (let k = 0; k < 8; k++) e.oc.push(c.r, c.g, c.b);
    }
    const ribbons = new THREE.Group();
    for (const [cat, e] of ribBy) {
      const fill = new THREE.Mesh(geometry(new Float32Array(e.rp), new Float32Array(e.rc)), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }));
      const outline = new THREE.LineSegments(geometry(new Float32Array(e.op), new Float32Array(e.oc)), lineMat(0.8));
      fill.renderOrder = 10; outline.renderOrder = 11;
      this.kindGroup(ribbons, cat).add(fill, outline);
    }
    this.add('ribbons', ribbons, 10);

    });
    this.lazy('merged', () => {
    // Объединённые ленты: заливка и контуры цветом по высоте над землёй (как линии)
    // По видам путей (фильтр видов)
    const mBy = new Map<RoadLineKind, { tp: number[]; tc: number[]; mp: number[]; mc: number[]; sp: number[]; sc: number[] }>();
    const mOf = (k: number) => { const cat = ROAD_LINE_KINDS[k] ?? 'road'; let e = mBy.get(cat); if (!e) mBy.set(cat, e = { tp: [], tc: [], mp: [], mc: [], sp: [], sc: [] }); return e; };
    const MT = d.mergedTris ?? new Float32Array(0);
    for (let i = 0; i + 13 <= MT.length; i += 13) {
      const e = mOf(MT[i + 12]);
      for (let k = 0; k < 3; k++) { pushHeightColor(MT[i + 9 + k], e.tc); e.tp.push(MT[i + k * 3], MT[i + k * 3 + 1], MT[i + k * 3 + 2] + MERGED_LIFT); }
    }
    const M = d.merged ?? new Float32Array(0);
    for (let i = 0; i + 9 <= M.length; i += 9) {
      const e = mOf(M[i + 8]);
      e.mp.push(M[i], M[i + 1], M[i + 2] + MERGED_LIFT, M[i + 3], M[i + 4], M[i + 5] + MERGED_LIFT);
      pushHeightColor(M[i + 6], e.mc); pushHeightColor(M[i + 7], e.mc);
    }
    // Рёбра между гранями (переломы поверхности) — тонкими линиями
    const S = d.mergedSeams ?? new Float32Array(0);
    for (let i = 0; i + 9 <= S.length; i += 9) {
      const e = mOf(S[i + 8]);
      e.sp.push(S[i], S[i + 1], S[i + 2] + MERGED_LIFT, S[i + 3], S[i + 4], S[i + 5] + MERGED_LIFT);
      pushHeightColor(S[i + 6], e.sc); pushHeightColor(S[i + 7], e.sc);
    }
    const merged = new THREE.Group();
    for (const [cat, e] of mBy) {
      const g = this.kindGroup(merged, cat);
      if (e.tp.length) { const fill = new THREE.Mesh(geometry(new Float32Array(e.tp), new Float32Array(e.tc)), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false })); fill.renderOrder = 12; g.add(fill); }
      if (e.sp.length) g.add(fatLines(new Float32Array(e.sp), SEAM_PX, new Float32Array(e.sc)));
      if (e.mp.length) g.add(fatLines(new Float32Array(e.mp), 1.5, new Float32Array(e.mc)));
    }
    this.add('merged', merged, 12);

    });
    this.lazy('ramps', () => {
    // Рампы: объём (непрозрачный и стекло) путей, которые не мост и не тоннель, — только у их отрезков, нарисованных
    // объёмом (у ж/д на земле объёмом и рельсы — их не берём)
    const rampEdges = new Map<number, number[]>();
    for (let i = 0; i < nl; i++) {
      const wi = L[i * LS + 6];
      if (!L[i * LS + 7] || isBridge(ways[wi].tags) || isTunnel(ways[wi].tags)) continue;
      const l = rampEdges.get(wi); if (l) l.push(i); else rampEdges.set(wi, [i]);
    }
    // Отрезки рамп — в сетку (клетка RAMP_CELL м, отрезок — во все клетки своей рамки с запасом): треугольник ищет
    // только среди отрезков своей клетки, а не среди всех отрезков пути
    const RAMP_CELL = 20, rampGrid = new Map<number, number[]>(), rk = (gx: number, gy: number) => gx * 100003 + gy;
    const rampR = new Float64Array(nl);
    for (const list of rampEdges.values()) for (const i of list) {
      const j = i * LS, r = Math.hypot(R[i * 12] - R[i * 12 + 9], R[i * 12 + 1] - R[i * 12 + 10]) / 2 + RAMP_REACH_M;
      rampR[i] = r;
      const x0 = Math.floor((Math.min(L[j], L[j + 3]) - r) / RAMP_CELL), x1 = Math.floor((Math.max(L[j], L[j + 3]) + r) / RAMP_CELL);
      const y0 = Math.floor((Math.min(L[j + 1], L[j + 4]) - r) / RAMP_CELL), y1 = Math.floor((Math.max(L[j + 1], L[j + 4]) + r) / RAMP_CELL);
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) { const k = rk(gx, gy); const c = rampGrid.get(k); if (c) c.push(i); else rampGrid.set(k, [i]); }
    }
    const nearRamp = (wi: number, x: number, y: number) => {
      for (const i of rampGrid.get(rk(Math.floor(x / RAMP_CELL), Math.floor(y / RAMP_CELL))) ?? []) {
        const j = i * LS;
        if (L[j + 6] !== wi) continue;
        const dx = L[j + 3] - L[j], dy = L[j + 4] - L[j + 1], l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - L[j]) * dx + (y - L[j + 1]) * dy) / l2)) : 0;
        const r = rampR[i];
        if ((x - L[j] - t * dx) ** 2 + (y - L[j + 1] - t * dy) ** 2 <= r * r) return true;
      }
      return false;
    };
    const tris: number[] = [], tw: number[] = [];
    for (const part of [data.solid, data.glass]) {
      for (let t = 0; t < part.ways.length; t++) {
        const wi = part.ways[t], q = part.positions, k0 = t * 9;
        if (!rampEdges.has(wi) || !nearRamp(wi, (q[k0] + q[k0 + 3] + q[k0 + 6]) / 3, (q[k0 + 1] + q[k0 + 4] + q[k0 + 7]) / 3)) continue;
        for (let k = 0; k < 9; k++) tris.push(part.positions[t * 9 + k]);
        tw.push(wi);
      }
    }
    this.rampPos = new Float32Array(tris);
    this.rampWays = new Int32Array(tw);
    const ramps = new THREE.Group();
    const rampBy = new Map<RoadLineKind, number[]>();
    for (let t = 0; t < tw.length; t++) {
      const cat = kind[tw[t]].cat;
      let e = rampBy.get(cat); if (!e) rampBy.set(cat, e = []);
      for (let k = 0; k < 9; k++) e.push(tris[t * 9 + k]);
    }
    for (const [cat, e] of rampBy) {
      const rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(e), 3));
      rg.computeVertexNormals();
      const mesh = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ color: RAMP, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(rg, 30), new THREE.LineBasicMaterial({ color: 0x5d1f0f, transparent: true, opacity: 0.6 }));
      this.kindGroup(ramps, cat).add(mesh, edges);
    }
    this.add('ramps', ramps, 5);

    });

    // Выбор держится, если путь остался (по id)
    if (this.picks.length) {
      this.setPicks(this.picks.flatMap((p) => {
        const wi = ways.findIndex((w) => w.id === p.way.id);
        return wi >= 0 ? [{ mode: p.mode, wi, way: ways[wi] }] : [];
      }));
    } else this.onChange?.();
    this.view.repaint();
  }

  private add(mode: RoadDebugMode, o: THREE.Object3D, order: number) {
    o.renderOrder = order;
    o.traverse((c) => { c.frustumCulled = false; });
    o.visible = this.modes[mode];
    this.objects[mode] = o;
    this.group.add(o);
  }

  clear() {
    for (const o of [...Object.values(this.objects), this.highlight]) if (o) { this.group.remove(o); dispose(o); }
    this.objects = {};
    this.pending = {};
    this.kindGroups.clear();
    this.highlight = undefined;
    this.data = undefined;
    this.rampPos = new Float32Array(0);
    this.rampWays = new Int32Array(0);
  }

  // --- Выбор

  /** Объект под курсором: линии и опоры — по расстоянию на экране, ленты и рампы — лучом. Порядок — линии, опоры, ленты, рампы. */
  pickAt(px: number, py: number): RoadDebugPick | undefined {
    const d = this.data;
    if (!d) return;
    const m = this.view.viewProjection, canvas = this.view.canvas(), W = canvas.clientWidth, H = canvas.clientHeight;
    const v = new THREE.Vector4();
    const screen = (x: number, y: number, z: number): [number, number] | undefined => {
      v.set(x, y, z, 1).applyMatrix4(m);
      if (v.w <= 0) return;
      return [(v.x / v.w + 1) / 2 * W, (1 - v.y / v.w) / 2 * H];
    };
    const nearSeg = (a: [number, number] | undefined, b: [number, number] | undefined) => {
      if (!a || !b) return Infinity;
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
      return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
    };
    if (this.modes.lines) {
      const L = d.lines;
      let best = HIT_PX, edge = -1;
      for (let i = 0; i < L.length / LS; i++) {
        if (!this.lineKinds[this.kindOf[L[i * LS + 6]]]) continue;
        const dist = nearSeg(screen(L[i * LS], L[i * LS + 1], L[i * LS + 2] + LINE_LIFT), screen(L[i * LS + 3], L[i * LS + 4], L[i * LS + 5] + LINE_LIFT));
        if (dist < best) { best = dist; edge = i; }
      }
      if (edge >= 0) return this.wayPick('lines', L[edge * LS + 6], { edge });
    }
    if (this.modes.piers) {
      const P = d.piers;
      let best = HIT_PX, pier = -1;
      for (let i = 0; i < P.length / 5; i++) {
        if (!this.lineKinds[this.kindOf[P[i * 5 + 4]] ?? 'road']) continue;
        const dist = nearSeg(screen(P[i * 5], P[i * 5 + 1], P[i * 5 + 2]), screen(P[i * 5], P[i * 5 + 1], P[i * 5 + 3]));
        if (dist < best) { best = dist; pier = i; }
      }
      if (pier >= 0) return this.wayPick('piers', P[pier * 5 + 4], { pier });
    }
    // Луч в локальных метрах
    const inv = m.clone().invert(), x = (px / W) * 2 - 1, y = 1 - (py / H) * 2;
    const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv), far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
    const ray = new THREE.Ray(near, far.sub(near).normalize());
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
    if (this.modes.ribbons) {
      const R = d.ribbons;
      let best = Infinity, edge = -1;
      for (let i = 0; i < R.length / 12; i++) {
        const k = this.kindOf[d.lines[i * LS + 6]];
        if (!this.lineKinds[k] || k === 'indoor') continue;
        for (const [i0, i1, i2] of [[0, 1, 2], [0, 2, 3]]) {
          a.fromArray(R, i * 12 + i0 * 3); b.fromArray(R, i * 12 + i1 * 3); c.fromArray(R, i * 12 + i2 * 3);
          if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
          const dist = hit.distanceTo(ray.origin);
          if (dist < best) { best = dist; edge = i; }
        }
      }
      if (edge >= 0) return this.wayPick('ribbons', d.lines[edge * LS + 6], { edge });
    }
    if (this.modes.ramps) {
      const T = this.rampPos;
      let best = Infinity, wi = -1;
      for (let t = 0; t < T.length / 9; t++) {
        if (!this.lineKinds[this.kindOf[this.rampWays[t]]]) continue;
        a.fromArray(T, t * 9); b.fromArray(T, t * 9 + 3); c.fromArray(T, t * 9 + 6);
        if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
        const dist = hit.distanceTo(ray.origin);
        if (dist < best) { best = dist; wi = this.rampWays[t]; }
      }
      if (wi >= 0) return this.wayPick('ramps', wi, {});
    }
  }

  private wayPick(mode: RoadDebugMode, wi: number, extra: { edge?: number; pier?: number }): RoadDebugPick {
    return { mode, wi, way: this.ways[wi], ...extra };
  }

  /** Выбрать (подсветить) или снять выбор; add — Shift: добавить путь к выбранным или убрать его. */
  select(p: RoadDebugPick | undefined, add = false) {
    if (!p) this.setPicks([]);
    else if (!add) this.setPicks([p]);
    else this.setPicks(this.picks.some((q) => q.way.id === p.way.id) ? this.picks.filter((q) => q.way.id !== p.way.id) : [...this.picks, p]);
  }

  private setPicks(picks: RoadDebugPick[]) {
    this.picks = picks;
    if (this.highlight) { this.group.remove(this.highlight); dispose(this.highlight); this.highlight = undefined; }
    const d = this.data;
    if (picks.length && d) {
      const hl = new THREE.Group();
      for (const p of picks) {
      // Весь путь — осью (при любом виде), выбранный отрезок — лентой, опора — линией
      const L = d.lines, seg: number[] = [];
      for (let i = 0; i < L.length / LS; i++) if (L[i * LS + 6] === p.wi) seg.push(L[i * LS], L[i * LS + 1], L[i * LS + 2] + LINE_LIFT, L[i * LS + 3], L[i * LS + 4], L[i * LS + 5] + LINE_LIFT);
      if (seg.length) hl.add(fatLines(new Float32Array(seg), PICKED_PX, undefined, PICKED, false, false));
      // Направление пути — стрелкой в конечной вершине (по последнему отрезку)
      if (seg.length) {
        // Конец — вершина b, из которой не выходит ни один отрезок пути (шахты лифтов — вертикальные, без них); у кольца — последний
        const key = (x: number, y: number, z: number) => `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
        const flat: number[] = [], starts = new Set<string>();
        for (let i = 0; i < seg.length; i += 6) if (Math.hypot(seg[i + 3] - seg[i], seg[i + 4] - seg[i + 1]) > 1e-6) { flat.push(i); starts.add(key(seg[i], seg[i + 1], seg[i + 2])); }
        const e = flat.find((i) => !starts.has(key(seg[i + 3], seg[i + 4], seg[i + 5]))) ?? flat[flat.length - 1] ?? 0;
        const x1 = seg[e + 3], y1 = seg[e + 4], z1 = seg[e + 5];
        const dx = x1 - seg[e], dy = y1 - seg[e + 1], dz = z1 - seg[e + 2], len = Math.hypot(dx, dy, dz);
        if (len > 0) {
          const ux = dx / len, uy = dy / len, uz = dz / len, h = Math.hypot(ux, uy) || 1;
          const px = -uy / h, py = ux / h, A = 2, W = 0.7;
          const bx = x1 - ux * A, by = y1 - uy * A, bz = z1 - uz * A;
          hl.add(new THREE.Mesh(geometry(new Float32Array([x1, y1, z1, bx + px * W, by + py * W, bz, bx - px * W, by - py * W, bz])),
            new THREE.MeshBasicMaterial({ color: PICKED, side: THREE.DoubleSide, depthTest: false, depthWrite: false })));
        }
      }
      if (p.mode === 'ribbons') {
        // Ленты пути — заливкой, выбранный отрезок — ярче
        const R = d.ribbons, way: number[] = [], one: number[] = [];
        for (let i = 0; i < R.length / 12; i++) {
          if (L[i * LS + 6] !== p.wi) continue;
          const q = (k: number) => [R[i * 12 + k * 3], R[i * 12 + k * 3 + 1], R[i * 12 + k * 3 + 2] + RIBBON_LIFT * 2];
          const tri = [...q(0), ...q(1), ...q(2), ...q(0), ...q(2), ...q(3)];
          (i === p.edge ? one : way).push(...tri);
        }
        const mat = (opacity: number) => new THREE.MeshBasicMaterial({ color: PICKED, transparent: true, opacity, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
        hl.add(new THREE.Mesh(geometry(new Float32Array(way)), mat(0.25)), new THREE.Mesh(geometry(new Float32Array(one)), mat(0.6)));
      }
      if (p.mode === 'piers' && p.pier !== undefined) {
        const P = d.piers, i = p.pier * 5;
        hl.add(fatLines(new Float32Array([P[i], P[i + 1], P[i + 2], P[i], P[i + 1], P[i + 3] + LINE_LIFT]), PICKED_PX, undefined, PICKED, false, false));
      }
      if (p.mode === 'ramps') {
        const T = this.rampPos, tris: number[] = [];
        for (let t = 0; t < this.rampWays.length; t++) if (this.rampWays[t] === p.wi) for (let k = 0; k < 9; k++) tris.push(T[t * 9 + k]);
        hl.add(new THREE.Mesh(geometry(new Float32Array(tris)), new THREE.MeshBasicMaterial({ color: PICKED, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthTest: false, depthWrite: false })));
      }
      }
      hl.renderOrder = 20;
      hl.traverse((c) => { c.frustumCulled = false; c.renderOrder = Math.max(c.renderOrder, 20); });
      this.highlight = hl;
      this.group.add(hl);
    }
    this.onChange?.();
    this.view.repaint();
  }

  /** Сводка для панели: сколько чего в сборке. */
  stats(): string {
    const d = this.data;
    if (!d) return 'ждём сборку дорог…';
    return `отрезков ${d.lines.length / LS} · опор ${d.piers.length / 5} · треугольников рамп ${this.rampWays.length}`;
  }

  /** Сведения о выбранном для панели свойств. */
  info(p: RoadDebugPick): { rows: [string, string][]; tags: Record<string, string> } {
    const d = this.data!, w = p.way, L = d.lines, rows: [string, string][] = [];
    const f = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '—');
    let zMin = Infinity, zMax = -Infinity, length = 0, edges = 0, drawn = 0;
    for (let i = 0; i < L.length / LS; i++) {
      if (L[i * LS + 6] !== p.wi) continue;
      zMin = Math.min(zMin, L[i * LS + 2], L[i * LS + 5]); zMax = Math.max(zMax, L[i * LS + 2], L[i * LS + 5]);
      length += Math.hypot(L[i * LS + 3] - L[i * LS], L[i * LS + 4] - L[i * LS + 1]);
      edges++; drawn += L[i * LS + 7];
    }
    const group = d.group[p.wi];
    let inGroup = 0;
    for (let i = 0; i < d.group.length; i++) if (d.group[i] === group && Number.isFinite(d.wayHeight[i])) inGroup++;
    rows.push(['layer', String(roadLevel(w.tags))]);
    rows.push(['вид', isBridge(w.tags) ? 'мост' : isTunnel(w.tags) ? 'тоннель' : drawn ? 'подход (объём)' : 'на земле']);
    rows.push(['высота по bridgeHeights, м', f(d.wayHeight[p.wi])]);
    if (Number.isFinite(d.wayHeight[p.wi])) rows.push(['полотно (группа)', `#${group} · путей: ${inGroup}`]);
    rows.push(['отметка профиля, м', `${f(zMin)} … ${f(zMax)}`]);
    let hMin = Infinity, hMax = -Infinity;
    for (let i = 0; i < L.length / LS; i++) if (L[i * LS + 6] === p.wi) { hMin = Math.min(hMin, L[i * LS + 8], L[i * LS + 9]); hMax = Math.max(hMax, L[i * LS + 8], L[i * LS + 9]); }
    rows.push(['над землёй, м', `${f(hMin)} … ${f(hMax)}`]);
    rows.push(['отрезков (объёмом)', `${edges} (${drawn})`]);
    rows.push(['длина, м', f(length)]);
    {
      // Уклон между началом и концом пути: начало — вершина a, в которую не входит отрезок, конец — b, из которой не выходит
      const key = (j: number) => `${L[j].toFixed(2)},${L[j + 1].toFixed(2)},${L[j + 2].toFixed(2)}`;
      const segs: number[] = [], as = new Set<string>(), bs = new Set<string>();
      for (let i = 0; i < L.length / LS; i++) if (L[i * LS + 6] === p.wi && Math.hypot(L[i * LS + 3] - L[i * LS], L[i * LS + 4] - L[i * LS + 1]) > 1e-6) { segs.push(i * LS); as.add(key(i * LS)); bs.add(key(i * LS + 3)); }
      if (segs.length) {
        const s0 = segs.find((j) => !bs.has(key(j))) ?? segs[0], s1 = segs.find((j) => !as.has(key(j + 3))) ?? segs[segs.length - 1];
        const dz = L[s1 + 5] - L[s0 + 2], run = length > 0 ? length : 1;
        rows.push(['уклон начало → конец', `${f(dz)} м · ${(dz / run * 100).toFixed(1)} % · ${(Math.atan(dz / run) * 180 / Math.PI).toFixed(1)}°`]);
      }
    }
    if (p.edge !== undefined) {
      const i = p.edge * LS;
      rows.push(['отрезок', `#${p.edge} · ${f(Math.hypot(L[i + 3] - L[i], L[i + 4] - L[i + 1]))} м · z ${f(L[i + 2])} → ${f(L[i + 5])} · над землёй ${f(L[i + 8])} → ${f(L[i + 9])}`]);
      if (p.mode === 'ribbons') {
        const R = d.ribbons, j = p.edge * 12;
        rows.push(['ширина ленты, м', `${f(Math.hypot(R[j] - R[j + 9], R[j + 1] - R[j + 10]))} → ${f(Math.hypot(R[j + 3] - R[j + 6], R[j + 4] - R[j + 7]))}`]);
      }
    }
    if (p.pier !== undefined) {
      const i = p.pier * 5;
      rows.push(['опора', `#${p.pier} · низ ${f(d.piers[i + 2])} · полотно ${f(d.piers[i + 3])} · высота ${f(d.piers[i + 3] - d.piers[i + 2])} м`]);
    }
    return { rows, tags: w.tags };
  }
}

function geometry(pos: Float32Array, col?: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function dispose(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
  });
}
