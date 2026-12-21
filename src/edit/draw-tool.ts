import { ToolOptions, type Segment } from './tool-options';
import { RingMode } from './inner-ring';
import { fromInputUnit, showLength, unitLabel } from '../osm/units';
import { localAxes, type AxisRing } from './local-axes';
import * as THREE from 'three';
import type { BuildingsLayer, SnapEdge, SnapHit, SnapKind } from '../render/buildings-layer';
import { tracePath } from './trace';
import { tr } from '../i18n';
import { circleRing, MIN_CIRCLE_VERTICES, MAX_CIRCLE_VERTICES } from './shape-circle';

type Pt = [number, number];

/** line — открытая ломаная (разрез плана этажа), wall — тоже ломаная (линейная стена этажа): Enter или клик в последнюю точку завершает. */
export type DrawShape = 'polygon' | 'rect' | 'circle' | 'ngon' | 'line' | 'wall';

/** Открытая ломаная (не контур). */
const isOpen = (s: DrawShape) => s === 'line' || s === 'wall';
/** Фигуры «центр + точка на окружности». */
const ROUND: DrawShape[] = ['circle', 'ngon'];
/** Способ построения прямоугольника: по двум углам вдоль осей здания, по трём точкам (повёрнутый), от центра. */
export type RectMode = 'corners' | 'three' | 'center';

export const RECT_MODES: RectMode[] = ['corners', 'three', 'center'];
export const RECT_LABELS: Record<RectMode, string> = { corners: tr('по двум углам'), three: tr('по трём точкам'), center: tr('от центра') };
/** Полное название инструмента для каждого способа: «Прямоугольник по двум углам». */
export const RECT_TITLES: Record<RectMode, string> = {
  corners: tr('Прямоугольник по двум углам'), three: tr('Прямоугольник по трём точкам'), center: tr('Прямоугольник от центра'),
};
/** Способ построения круга: центр и радиус; вписанный в прямой угол (касательные по осям здания); по трём точкам окружности. */
export type CircleMode = 'center' | 'corner' | 'three';
export const CIRCLE_MODES: CircleMode[] = ['center', 'corner', 'three'];
export const CIRCLE_LABELS: Record<CircleMode, string> = { center: tr('по центру и радиусу'), corner: tr('по двум касательным под 90°'), three: tr('по трём точкам') };
/** Полное название инструмента для каждого способа: «Круг по центру и радиусу». */
export const CIRCLE_TITLES: Record<CircleMode, string> = {
  center: tr('Круг по центру и радиусу'), corner: tr('Круг по двум касательным под 90°'), three: tr('Круг по трём точкам'),
};
/** Направление ребра ближе этого угла к оси здания — выравниваем по оси, градусы. */
const AXIS_LOCK_DEG = 3;
/** Клик ближе стольких px к первой точке замыкает полигон. */
const CLOSE_PX = 10;
/** Минимальная площадь контура, м². */
/** Порог вырожденного контура, м² (точки на одной линии); колонну в 0,1 м² нарисовать можно. */
const MIN_AREA = 1e-3;
/** Наибольшее отклонение сторон круга от окружности, м. */
const CIRCLE_TOLERANCE = 0.1;
/** Число вершин круга в данных: по допуску, в разумных пределах. */
export function circleSegments(r: number): number {
  const n = Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - CIRCLE_TOLERANCE / Math.max(r, 1e-6))));
  return Math.max(12, Math.min(64, n));
}
export const NGON_MIN = 3, NGON_MAX = 64;

/**
 * Инструменты «Прямоугольник» (R) и «Полигон» (L): плоский контур на земле или на плоской крыше части.
 * Плоскость — по первому клику (привязка или грань крыши под курсором, иначе земля). Точки — с привязкой
 * к вершинам и серединам, без привязки направление рядом с осью здания выравнивается по ней; Shift держит эту ось.
 * Число + Enter — длина текущей стороны (у прямоугольника по двум углам и от центра — «ширина;глубина»).
 * Полигон замыкается кликом в первую точку или Enter, Backspace убирает последнюю точку. Tab — способ
 * построения прямоугольника. Esc — отмена. Что делать с готовым контуром — решает commit снаружи.
 */
/** Формы с трассировкой. */
const TRACED: DrawShape[] = ['polygon', 'wall', 'line'];
/** Замкнутые фигуры: могут быть внутренним кольцом выделенного полигона. */
const RING_SHAPES: DrawShape[] = ['polygon', 'rect', 'circle', 'ngon'];
const TRACE_KEY = 'simple3d:trace';
function loadTracing(): boolean {
  try { return localStorage.getItem(TRACE_KEY) === '1'; } catch { return false; }
}

export class DrawTool {
  shape: DrawShape = 'polygon';
  rectMode: RectMode = 'corners';
  /** Число углов правильного многоугольника. */
  sides = 6;
  circleMode: CircleMode = 'center';
  state: 'off' | 'draw' = 'off';
  snap?: SnapHit;
  private pts: Pt[] = [];
  /** Сколько точек добавил каждый клик (с трассировкой — несколько): Backspace убирает их вместе. */
  private steps: number[] = [];
  /** Трассировка: путь от последней точки до курсора — по рёбрам привязок (у полигона и стены). */
  tracing = loadTracing();
  private traceSrc?: { parts: SnapEdge[][]; all: SnapEdge[] };
  /** Оси от объектов у первой точки; undefined — оси здания. */
  private frame?: NonNullable<BuildingsLayer['focusAxes']>;
  /** Контуры и линии плана, от которых берутся оси (задаёт main). */
  axisRings?: () => AxisRing[];
  private get axes() { return this.frame ?? this.layer.focusAxes; }
  private z = 0;
  private cursor?: Pt;
  private axis?: 0 | 1;
  /** Ось, зафиксированная Shift (пока зажат): точки только по ней от последней. */
  private locked?: 0 | 1;
  /** Shift на привязке «Продолжение»: точка идёт только по прямой этого ребра. */
  private lineLock?: SnapHit;
  private lastPoint?: [number, number];
  private typed = '';
  private readonly vcb: HTMLDivElement;
  /** Форма числа углов (у правильного многоугольника). */
  private readonly opts: HTMLLabelElement;
  private readonly circleOption: HTMLLabelElement;
  private readonly circleInput: HTMLInputElement;
  private circleCount?: number;
  /** Переключатель трассировки (у полигона и стены). */
  /** Одна панель опций инструмента: число углов, трассировка, внутреннее кольцо — что доступно сейчас. */
  private readonly options: ToolOptions;
  private readonly traceOpt: HTMLElement;
  private readonly traceSeg: Segment<boolean>;
  /** Режим «внутреннее кольцо» (общий с «Отступом»): замкнутые фигуры, если ringAvailable. */
  private readonly ringMode: RingMode;
  /** Можно ли рисовать внутреннее кольцо (выделен один полигон); спрашивается при начале рисования. */
  ringAvailable?: () => boolean;
  /** Режим «внутреннее кольцо»: замкнутый контур — дырой в выделенном полигоне. */
  get ring() { return this.ringMode.on; }
  /** Подписи длин сторон контура (HTML поверх карты). */
  private readonly dims: HTMLDivElement;
  /** Стороны для подписей: точки контура, замкнут ли он, какая сторона — текущая (тянется курсором). */
  private dimRing?: { pts: Pt[]; closed: boolean; current?: number };

  /** Способ построения сменили с клавиатуры (Tab) — обновить кнопку. */
  onModeChange?: () => void;
  /** Открытая ломаная из стольких точек завершается сама, без трассировки (эскалатор — 2). */
  maxPoints?: number;
  /** Плоскость рисования задана снаружи (пол этажа на плане): высота z; undefined — по первой точке. */
  plane?: () => number | undefined;

  constructor(
    private readonly layer: BuildingsLayer,
    container: HTMLElement,
    /** Готовый контур (метры сцены, плоскость z); строка — ошибка, контур остаётся для правки. */
    private readonly commit: (ring: Pt[], z: number) => string | undefined,
    private readonly onState: (hint: string, error?: boolean) => void,
  ) {
    this.vcb = document.createElement('div');
    this.vcb.className = 'vcb';
    this.vcb.hidden = true;
    this.options = new ToolOptions(container, this.vcb);
    this.opts = this.options.add(document.createElement('label'));
    this.opts.classList.add('tool-field');
    this.opts.innerHTML = `${tr('Углов')} <input type="number" min="${NGON_MIN}" max="${NGON_MAX}" step="1" />`;
    const input = this.opts.querySelector('input')!;
    input.addEventListener('input', () => {
      const n = Math.round(Number(input.value));
      if (n >= NGON_MIN && n <= NGON_MAX) this.setSides(n);
    });
    input.addEventListener('change', () => { input.value = String(this.sides); });
    // Enter / Esc в поле — назад к рисованию
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); input.blur(); } });
    this.circleOption = this.options.add(document.createElement('label'));
    this.circleOption.classList.add('tool-field');
    this.circleOption.textContent = tr('Число вершин');
    this.circleInput = document.createElement('input');
    this.circleInput.type = 'number';
    this.circleInput.min = String(MIN_CIRCLE_VERTICES);
    this.circleInput.max = String(MAX_CIRCLE_VERTICES);
    this.circleInput.placeholder = tr('Авто');
    this.circleOption.appendChild(this.circleInput);
    this.circleInput.addEventListener('input', () => {
      if (!this.circleInput.validity.valid) return;
      this.circleCount = this.circleInput.value ? this.circleInput.valueAsNumber : undefined;
      this.preview();
    });
    this.circleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); this.circleInput.blur(); }
    });
    this.traceSeg = this.options.segment([{ value: true, label: `${tr('Трассировка')} (T)` }],
      tr('Путь от последней точки до курсора — по сторонам контуров, помещений и стен'), (on) => this.setTracing(on));
    this.traceOpt = this.traceSeg.el;
    this.traceSeg.set(this.tracing);
    this.ringMode = new RingMode(this.options, tr('Что строит контур: новый объект или внутреннее кольцо выделенного полигона (I)'),
      (on) => this.onState(on ? tr('Внутреннее кольцо: замкнутый контур станет дырой в выделенном полигоне. I — новый объект.')
        : tr('Новый объект: замкнутый контур станет отдельным объектом. I — внутреннее кольцо выделенного.')));
    this.dims = document.createElement('div');
    this.dims.className = 'draw-dims';
    container.appendChild(this.dims);
  }

  get active() { return this.state !== 'off'; }

  /** Подпись двухточечной линии в подсказке (эскалатор, лестница). */
  private lineLabel?: string;
  /** Трассировка недоступна (арка — путь на земле, а не по контурам). */
  private noTrace = false;
  begin(shape: DrawShape, maxPoints?: number, lineLabel?: string, noTrace = false) {
    this.noTrace = noTrace;
    this.reset();
    this.shape = shape;
    this.maxPoints = maxPoints;
    this.lineLabel = lineLabel;
    this.state = 'draw';
    this.opts.hidden = shape !== 'ngon';
    this.circleOption.hidden = shape !== 'circle';
    this.circleCount = undefined;
    this.circleInput.value = '';
    this.circleInput.placeholder = tr('Авто');
    this.opts.querySelector('input')!.value = String(this.sides);
    this.traceOpt.hidden = !TRACED.includes(shape) || !!maxPoints || noTrace;
    this.ringMode.reset();
    this.ringMode.show(RING_SHAPES.includes(shape) && !!this.ringAvailable?.());
    this.hint();
  }

  /** Сменить способ построения круга (начатое построение сбрасывается). */
  setCircleMode(mode: CircleMode) {
    this.circleMode = mode;
    if (this.state !== 'draw' || this.shape !== 'circle') return;
    this.reset();
    if (this.lastPoint) this.move(this.lastPoint);
    this.hint();
  }

  /** Число углов многоугольника (и перерисовать набросок). */
  setSides(n: number) {
    this.sides = Math.max(NGON_MIN, Math.min(NGON_MAX, Math.round(n)));
    const input = this.opts.querySelector('input')!;
    if (document.activeElement !== input) input.value = String(this.sides);
    if (this.state === 'draw' && this.shape === 'ngon') { if (this.lastPoint) this.move(this.lastPoint); else this.preview(); this.hint(); }
  }

  /** Сменить способ построения прямоугольника; первая точка остаётся (угол, начало стороны или центр). */
  setRectMode(mode: RectMode) {
    this.rectMode = mode;
    if (this.state !== 'draw' || this.shape !== 'rect') return;
    this.pts = this.pts.slice(0, 1);
    this.typed = '';
    if (this.lastPoint) this.move(this.lastPoint); else this.preview();
    this.hint();
  }

  stop() {
    this.reset();
    this.opts.hidden = true;
    this.circleOption.hidden = true;
    this.traceOpt.hidden = true;
    this.ringMode.show(false);
    this.state = 'off';
    this.onState('');
  }

  click(point: [number, number]): boolean {
    if (this.state !== 'draw') return false;
    const q = this.pointAt(point);
    if (!q) return true;
    // Разрез, вернувшийся в начальную точку, — замкнутая петля (вырезать кольцо в контуре этажа)
    if (this.shape === 'line' && this.pts.length >= 3) {
      const first = this.layer.focusProject(new THREE.Vector3(this.pts[0][0], this.pts[0][1], this.z));
      if (first && Math.hypot(first[0] - point[0], first[1] - point[1]) < CLOSE_PX) {
        const ring = [...this.pts, ...this.traceTo(this.pts[0]), this.pts[0]];
        const fail = this.commit(ring, this.z);
        if (fail) { this.onState(fail, true); return true; }
        this.reset(); this.hint();
        return true;
      }
    }
    if (isOpen(this.shape) && this.pts.length >= 2) {
      const last = this.pts[this.pts.length - 1];
      const px = this.layer.focusProject(new THREE.Vector3(last[0], last[1], this.z));
      if (px && Math.hypot(px[0] - point[0], px[1] - point[1]) < CLOSE_PX) { this.finishLine(); return true; }
    }
    if (this.shape === 'polygon' && this.pts.length >= 3) {
      const first = this.layer.focusProject(new THREE.Vector3(this.pts[0][0], this.pts[0][1], this.z));
      if (first && Math.hypot(first[0] - point[0], first[1] - point[1]) < CLOSE_PX) {
        this.finish([...this.pts, ...this.traceTo(this.pts[0])]);
        return true;
      }
    }
    this.add(q);
    return true;
  }

  move(point: [number, number]) {
    if (this.state !== 'draw') return;
    this.lastPoint = point;
    this.cursor = this.pointAt(point);
    this.preview();
  }

  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    // Shift — держать текущую ось (как при перемещении): пока зажат, точка идёт только вдоль неё
    if (e.key === 'Shift') {
      if (e.type === 'keyup') { this.locked = undefined; this.lineLock = undefined; }
      // У привязки «Продолжение» Shift держит прямую этого ребра
      else if (!e.repeat && this.snap?.kind === 'extension' && this.snap.along) this.lineLock = { ...this.snap, local: this.snap.local.clone() };
      else if (!e.repeat && this.pts.length && this.axis !== undefined) this.locked = this.axis;
      else return true;
      if (this.lastPoint) this.move(this.lastPoint);
      return true;
    }
    if (e.type !== 'keydown') return false;
    if (this.ringMode.key(e)) return true;
    if (e.code === 'KeyT' && TRACED.includes(this.shape) && !this.noTrace && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      this.setTracing(!this.tracing);
      return true;
    }
    if (e.key === 'Escape') {
      if (this.pts.length) { this.reset(); this.hint(); } else this.stop();
      return true;
    }
    if (e.key === 'Tab' && this.shape === 'rect') {
      this.setRectMode(RECT_MODES[(RECT_MODES.indexOf(this.rectMode) + 1) % RECT_MODES.length]);
      return true;
    }
    if (e.key === 'Tab' && this.shape === 'circle') {
      this.setCircleMode(CIRCLE_MODES[(CIRCLE_MODES.indexOf(this.circleMode) + 1) % CIRCLE_MODES.length]);
      this.onModeChange?.();
      return true;
    }
    // «;» — по физической клавише (в русской раскладке там «ж»)
    const ch = e.code === 'Semicolon' ? ';' : e.key;
    if (/^[\d.,;-]$/.test(ch) && this.pts.length) {
      this.typed += ch === ',' ? '.' : ch;
      this.updateVcb();
      return true;
    }
    if (e.key === 'Backspace') {
      if (this.typed) this.typed = this.typed.slice(0, -1);
      else if (this.pts.length) { this.pts.splice(-(this.steps.pop() ?? 1)); if (!this.pts.length) this.hint(); }
      this.preview();
      return true;
    }
    if (e.key === 'Enter') {
      if (this.typed) this.applyTyped();
      else if (this.shape === 'polygon' && this.pts.length >= 3) this.finish(this.pts);
      else if (isOpen(this.shape) && this.pts.length >= 2) this.finishLine();
      return true;
    }
    return false;
  }

  /** Точка на плоскости рисования под курсором: привязка, иначе луч на плоскость (с выравниванием по оси). */
  private pointAt(point: [number, number]): Pt | undefined {
    if (this.lineLock) return this.onLine(point, this.lineLock);
    const last = this.pts[this.pts.length - 1];
    this.snap = this.layer.snapAt(point, undefined, undefined, { from: last && new THREE.Vector3(last[0], last[1], this.z) });
    if (this.snap?.kind === 'center') this.snap = undefined;
    this.axis = undefined;
    const fixed = this.plane?.();
    if (!this.pts.length && fixed !== undefined) {
      this.z = fixed;
      return this.snap ? [this.snap.local.x, this.snap.local.y] : this.planePoint(point);
    }
    if (!this.pts.length) {
      // Плоскость — по первой точке: привязка, плоская крыша под курсором или земля
      if (this.snap) { this.z = this.snap.local.z; return [this.snap.local.x, this.snap.local.y]; }
      const hit = this.layer.focusRayHits(point)[0];
      this.z = hit?.face === 'roof' && this.flatAt(hit.key, hit.local.z) ? hit.local.z : 0;
      return this.planePoint(point);
    }
    if (this.locked !== undefined) {
      // Ось зафиксирована: точка привязки или курсора — проекцией на ось от последней точки
      const q = this.snap ? [this.snap.local.x, this.snap.local.y] as Pt : this.planePoint(point);
      if (!q) return;
      const ax = this.locked ? this.axes?.y ?? [0, 1] : this.axes?.x ?? [1, 0];
      const t = (q[0] - last[0]) * ax[0] + (q[1] - last[1]) * ax[1];
      this.axis = this.locked;
      return [last[0] + ax[0] * t, last[1] + ax[1] * t];
    }
    if (this.snap) return [this.snap.local.x, this.snap.local.y];
    const q = this.planePoint(point);
    if (!q) return;
    return this.lockAxis(this.pts[this.pts.length - 1], q);
  }

  /** Точка на зафиксированной прямой продолжения ребра: проекция привязки или курсора (на плоскости прямой). */
  private onLine(point: [number, number], lock: SnapHit): Pt | undefined {
    const a = lock.along!;
    const d = new THREE.Vector2(lock.local.x - a.x, lock.local.y - a.y);
    if (d.lengthSq() < 1e-8) return;
    d.normalize();
    this.z = lock.local.z;
    const s = this.layer.snapAt(point, undefined, undefined, {});
    const q = s && s.kind !== 'center' ? [s.local.x, s.local.y] as Pt : this.planePoint(point);
    if (!q) return;
    const t = (q[0] - a.x) * d.x + (q[1] - a.y) * d.y;
    const p = new THREE.Vector3(a.x + d.x * t, a.y + d.y * t, this.z);
    this.axis = undefined;
    // Маркер и пунктир — как у привязки «Продолжение», в новой точке
    this.snap = { ...lock, local: p, point: this.layer.focusProject(p) ?? lock.point };
    return [p.x, p.y];
  }

  /** Крыша объекта плоская на этой высоте (рисовать на скатах нельзя). */
  private flatAt(key: string, z: number): boolean {
    const box = this.layer.focusItemBox(key);
    return !!box && Math.abs(box.max.z - z) < 0.05;
  }

  private planePoint(point: [number, number]): Pt | undefined {
    const ray = this.layer.focusRay(point);
    if (!ray || Math.abs(ray.direction.z) < 1e-6) return;
    const t = (this.z - ray.origin.z) / ray.direction.z;
    if (t <= 0) return;
    const q = ray.at(t, new THREE.Vector3());
    return [q.x, q.y];
  }

  /** Направление от a к q почти вдоль оси здания — точно по оси. */
  private lockAxis(a: Pt, q: Pt): Pt {
    const f = this.axes;
    if (!f) return q;
    const d: Pt = [q[0] - a[0], q[1] - a[1]];
    const len = Math.hypot(d[0], d[1]);
    if (len < 1e-6) return q;
    for (const i of [0, 1] as const) {
      const ax = i ? f.y : f.x;
      const t = d[0] * ax[0] + d[1] * ax[1];
      if (Math.abs(t) / len > Math.cos(AXIS_LOCK_DEG * Math.PI / 180)) {
        this.axis = i;
        return [a[0] + ax[0] * t, a[1] + ax[1] * t];
      }
    }
    return q;
  }

  private add(q: Pt) {
    this.typed = '';
    // Двойной клик и повторный клик в ту же точку — не новая вершина
    const last = this.pts[this.pts.length - 1];
    if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 0.01) return;
    const path = last ? this.traceTo(q) : [];
    this.pts.push(...path, q);
    this.steps.push(path.length + 1);
    if (this.pts.length === 1) {
      const f = this.layer.focusAxes, axes = f && this.axisRings ? localAxes(q, this.axisRings(), f.x) : undefined;
      this.frame = f && axes && { ...f, ...axes };
    }
    if (this.shape === 'circle' && this.circleMode === 'three') {
      if (this.pts.length < 3) { this.hint(); this.preview(); return; }
      const c = this.circleOf(this.pts);
      if (!c) { this.pts.pop(); this.onState(tr('Три точки на одной прямой — окружность через них не проходит.'), true); this.preview(); return; }
      this.finish(circleRing(c.c, c.r, this.circleCount ?? circleSegments(c.r)));
      return;
    }
    if (isOpen(this.shape) && this.maxPoints && this.pts.length >= this.maxPoints) { this.finishLine(); return; }
    if (ROUND.includes(this.shape) && this.pts.length === 2) {
      const c = this.shape === 'circle' ? this.circleOf(this.pts) : undefined;
      this.finish(this.shape === 'circle' ? (c ? circleRing(c.c, c.r, this.circleCount ?? circleSegments(c.r)) : [])
        : this.roundRing(this.pts[0], this.pts[1]) ?? []);
      return;
    }
    // Разрез, доведённый до другой линии (стены, стороны помещения), завершается сам, если уже что-то рассекает;
    // не рассекает (точка посреди помещения, ещё не насквозь) — ждём следующую точку.
    // Рисование стены заканчиваем только на настоящей стене, а не на вершине полигона пола.
    // Вершина плана этажа ниже — лишь опора для точки (поворот линии), не конец
    // Точка не на самой привязке (Shift держит ось: вершина задаёт лишь расстояние по ней) — тоже не конец
    if (isOpen(this.shape) && this.pts.length >= 2 && this.snap && ON_LINE.includes(this.snap.kind) && Math.hypot(q[0] - this.snap.local.x, q[1] - this.snap.local.y) < 1e-3
      && !this.layer.belowOnlySnap(this.snap) && (this.shape !== 'wall' || this.layer.wallJunctionSnap(this.snap)) && !this.commit(this.pts, this.z)) {
      this.reset();
      this.hint();
      return;
    }
    if (this.shape === 'rect') {
      const need = this.rectMode === 'three' ? 3 : 2;
      if (this.pts.length === need) { this.finish(this.rectRing(this.pts)!); return; }
    }
    this.hint();
    this.preview();
  }

  /** Правильный многоугольник: центр c и вершина e. */
  private roundRing(c: Pt, e: Pt): Pt[] | undefined {
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
    if (r < 1e-3) return;
    return circleRing(c, r, this.sides, Math.atan2(e[1] - c[1], e[0] - c[0]));
  }

  /** Круг по двум точкам: центр и точка окружности, или вершина прямого угла и курсор (круг вписан в угол). */
  private circleOf(p: Pt[]): { c: Pt; r: number } | undefined {
    if (this.circleMode === 'three') return p.length >= 3 ? circumcircle(p[0], p[1], p[2]) : undefined;
    if (p.length < 2) return;
    const [a, b] = p;
    if (this.circleMode !== 'corner') { const r = Math.hypot(b[0] - a[0], b[1] - a[1]); return r > 1e-3 ? { c: a, r } : undefined; }
    // Касательные — оси здания через вершину угла; диаметр — больший катет до курсора, в его четверть
    const f = this.axes;
    const ax: Pt = f?.x ?? [1, 0], ay: Pt = f?.y ?? [0, 1];
    const d: Pt = [b[0] - a[0], b[1] - a[1]];
    const u = d[0] * ax[0] + d[1] * ax[1], v = d[0] * ay[0] + d[1] * ay[1];
    const r = Math.max(Math.abs(u), Math.abs(v)) / 2;
    if (r < 1e-3) return;
    const su = Math.sign(u) || 1, sv = Math.sign(v) || 1;
    return { c: [a[0] + (ax[0] * su + ay[0] * sv) * r, a[1] + (ax[1] * su + ay[1] * sv) * r], r };
  }

  /** Прямоугольник по введённым точкам (последняя может быть курсором). */
  private rectRing(p: Pt[]): Pt[] | undefined {
    const f = this.axes;
    const ax: Pt = f?.x ?? [1, 0], ay: Pt = f?.y ?? [0, 1];
    const dot = (v: Pt, u: Pt) => v[0] * u[0] + v[1] * u[1];
    const at = (o: Pt, u: number, v: number, x: Pt = ax, y: Pt = ay): Pt => [o[0] + x[0] * u + y[0] * v, o[1] + x[1] * u + y[1] * v];
    if (this.rectMode === 'three') {
      if (p.length < 2) return;
      const [a, b] = p;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-6) return;
      const x: Pt = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], y: Pt = [-x[1], x[0]];
      if (p.length < 3) return [a, b];
      const w = dot([p[2][0] - b[0], p[2][1] - b[1]], y);
      return [a, b, at(b, 0, w, x, y), at(a, 0, w, x, y)];
    }
    if (p.length < 2) return;
    const [a, b] = p;
    const d: Pt = [b[0] - a[0], b[1] - a[1]];
    const u = dot(d, ax), v = dot(d, ay);
    if (this.rectMode === 'center') return [at(a, -u, -v), at(a, u, -v), at(a, u, v), at(a, -u, v)];
    return [a, at(a, u, 0), at(a, u, v), at(a, 0, v)];
  }

  /** Число + Enter: длина стороны (полигон, первая сторона по трём точкам) или «ширина;глубина». */
  private applyTyped() {
    const nums = this.typed.split(';').map((v) => fromInputUnit(Number(v)));
    this.typed = '';
    if (nums.some((n) => !Number.isFinite(n))) { this.updateVcb(); return; }
    const last = this.pts[this.pts.length - 1];
    const cur = this.cursor ?? last;
    const dir: Pt = [cur[0] - last[0], cur[1] - last[1]];
    const len = Math.hypot(dir[0], dir[1]);
    if (this.shape === 'circle' && this.circleMode === 'corner') {
      // Радиус: круг в четверти угла, где курсор
      const f = this.axes;
      const ax: Pt = f?.x ?? [1, 0], ay: Pt = f?.y ?? [0, 1];
      const su = Math.sign(dir[0] * ax[0] + dir[1] * ax[1]) || 1, sv = Math.sign(dir[0] * ay[0] + dir[1] * ay[1]) || 1;
      if (!(nums[0] > 0)) { this.onState(tr('Радиус должен быть больше нуля.'), true); return; }
      const k = 2 * nums[0];
      this.add([last[0] + (ax[0] * su + ay[0] * sv) * k, last[1] + (ax[1] * su + ay[1] * sv) * k]);
      return;
    }
    if (ROUND.includes(this.shape)) {
      // Радиус — в сторону курсора (без направления — по оси x здания)
      const ax = this.axes?.x ?? [1, 0];
      const u: Pt = len > 1e-6 ? [dir[0] / len, dir[1] / len] : [ax[0], ax[1]];
      if (!(nums[0] > 0)) { this.onState(tr('Радиус должен быть больше нуля.'), true); return; }
      this.add([last[0] + u[0] * nums[0], last[1] + u[1] * nums[0]]);
      return;
    }
    if (this.shape === 'rect' && this.rectMode !== 'three' || this.shape === 'rect' && this.pts.length === 2) {
      const f = this.axes;
      if (this.rectMode === 'three') {
        // Ширина повёрнутого прямоугольника: в сторону курсора
        const [a, b] = this.pts;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const y: Pt = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
        const s = Math.sign((cur[0] - b[0]) * y[0] + (cur[1] - b[1]) * y[1]) || 1;
        this.add([b[0] + y[0] * nums[0] * s, b[1] + y[1] * nums[0] * s]);
        return;
      }
      const ax: Pt = f?.x ?? [1, 0], ay: Pt = f?.y ?? [0, 1];
      const su = Math.sign(dir[0] * ax[0] + dir[1] * ax[1]) || 1, sv = Math.sign(dir[0] * ay[0] + dir[1] * ay[1]) || 1;
      const k = this.rectMode === 'center' ? 0.5 : 1;
      const u = nums[0] * k * su, v = (nums[1] ?? nums[0]) * k * sv;
      this.add([last[0] + ax[0] * u + ay[0] * v, last[1] + ax[1] * u + ay[1] * v]);
      return;
    }
    if (len < 1e-6) { this.onState(tr('Укажите направление курсором, затем введите длину.'), true); return; }
    this.add([last[0] + dir[0] / len * nums[0], last[1] + dir[1] / len * nums[0]]);
  }

  private finish(ring: Pt[]) {
    const shortCircle = this.shape === 'circle' && ring.some((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.02;
    });
    const err = shortCircle ? tr('Вершины окружности слишком близко. Уменьшите их количество или увеличьте радиус.') : validRing(ring);
    if (err) { this.onState(err, true); if (this.shape === 'rect' || ROUND.includes(this.shape)) { this.pts.pop(); this.preview(); } return; }
    const fail = this.commit(ring, this.z);
    if (fail) { this.onState(fail, true); return; }
    this.reset();
    this.hint();
  }

  private finishLine() {
    const fail = this.commit(this.pts, this.z);
    if (fail) { this.onState(fail, true); if (this.maxPoints) { this.pts.pop(); this.steps.pop(); this.preview(); } return; }
    this.reset();
    this.hint();
  }

  setTracing(on: boolean) {
    this.tracing = on;
    try { localStorage.setItem(TRACE_KEY, on ? '1' : '0'); } catch { /* без запоминания */ }
    this.traceSeg.set(on);
    this.onState(on ? tr('Трассировка включена: путь до курсора идёт по сторонам контуров, помещений и стен. T — выключить.')
      : tr('Трассировка выключена. T — включить.'));
    if (this.lastPoint) this.move(this.lastPoint);
  }

  /** Промежуточные точки трассировки от последней точки до q (пусто — трассировка выключена или пути нет). */
  private traceTo(q: Pt): Pt[] {
    const last = this.pts[this.pts.length - 1];
    if (!this.tracing || this.noTrace || !TRACED.includes(this.shape) || !last || this.maxPoints) return [];
    const parts = this.layer.traceEdges();
    if (!this.traceSrc || parts.some((p, i) => p !== this.traceSrc!.parts[i])) this.traceSrc = { parts, all: parts.flat() };
    return tracePath(this.traceSrc.all, this.z, last, q) ?? [];
  }

  /** Подписи длин сторон у их середин на экране (и после движения камеры). */
  relabel() {
    const r = this.dimRing;
    if (!r || this.state !== 'draw') { this.dims.innerHTML = ''; return; }
    const n = r.closed ? r.pts.length : r.pts.length - 1;
    let html = '';
    for (let i = 0; i < n; i++) {
      const a = r.pts[i], b = r.pts[(i + 1) % r.pts.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.05) continue;
      const px = this.layer.focusProject(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, this.z));
      if (!px) continue;
      html += `<span class="draw-dim${i === r.current ? ' current' : ''}" style="left:${px[0].toFixed(1)}px;top:${px[1].toFixed(1)}px">${showLength(len)} ${unitLabel()}</span>`;
    }
    this.dims.innerHTML = html;
  }

  private reset() {
    this.dimRing = undefined;
    this.dims.innerHTML = '';
    this.pts = [];
    this.steps = [];
    this.frame = undefined;
    this.cursor = undefined;
    this.snap = undefined;
    this.typed = '';
    this.locked = undefined;
    this.lineLock = undefined;
    this.layer.setDrawPreview(undefined);
    this.layer.setMoveGuide(undefined);
    this.vcb.hidden = true;
  }

  private preview() {
    const v = (p: Pt) => new THREE.Vector3(p[0], p[1], this.z);
    const pts = this.cursor ? [...this.pts, ...(this.pts.length ? this.traceTo(this.cursor) : []), this.cursor] : this.pts;
    const round = ROUND.includes(this.shape);
    const circ = this.shape === 'circle' ? this.circleOf(pts) : undefined;
    if (this.shape === 'circle') this.circleInput.placeholder = circ ? String(circleSegments(circ.r)) : tr('Авто');
    const ring = this.shape === 'rect' ? this.rectRing(pts) : circ ? circleRing(circ.c, circ.r, this.circleCount ?? circleSegments(circ.r))
      : this.shape === 'circle' ? (this.circleMode === 'three' ? pts : undefined)
      : round ? (pts.length === 2 ? this.roundRing(pts[0], pts[1]) : undefined) : pts;
    this.layer.setDrawPreview(ring?.map(v), this.shape === 'rect' || round, false, [], false, !!circ);
    // Размеры: у прямоугольника — ширина и глубина (две соседние стороны), у полигона — все стороны и тянущаяся
    this.dimRing = circ ? { pts: [circ.c, [circ.c[0] + circ.r * (this.axes?.x[0] ?? 1), circ.c[1] + circ.r * (this.axes?.x[1] ?? 0)]], closed: false }
      : round ? (pts.length === 2 ? { pts: [pts[0], pts[1]], closed: false } : undefined)
      : !ring || ring.length < 2 ? undefined
      : this.shape === 'rect' ? { pts: ring.length > 2 ? ring.slice(0, 3) : ring, closed: false }
      : { pts: ring, closed: false, current: this.cursor && this.pts.length ? ring.length - 2 : undefined };
    this.relabel();
    // Ось, по которой выровнено текущее ребро, — цветом оси
    const last = this.pts[this.pts.length - 1];
    if (last && this.cursor && this.axis !== undefined) this.layer.setMoveGuide({ from: v(last), to: v(this.cursor), axis: this.axis, locked: this.locked, axes: this.axes });
    else this.layer.setMoveGuide(undefined);
    this.updateVcb();
  }

  private updateVcb() {
    const last = this.pts[this.pts.length - 1];
    if (!last || !this.cursor) { this.vcb.hidden = true; return; }
    this.vcb.hidden = false;
    let label = tr('Длина'), value: string;
    if (ROUND.includes(this.shape)) {
      label = tr('Радиус');
      const c = this.shape === 'circle' ? this.circleOf([...this.pts, this.cursor]) : undefined;
      value = showLength(c ? c.r : Math.hypot(this.cursor[0] - last[0], this.cursor[1] - last[1]));
    } else if (this.shape === 'rect' && !(this.rectMode === 'three' && this.pts.length === 1)) {
      const r = this.rectRing([...this.pts, this.cursor]);
      const side = (i: number) => r && r.length === 4 ? Math.hypot(r[i + 1][0] - r[i][0], r[i + 1][1] - r[i][1]) : 0;
      label = this.rectMode === 'three' ? tr('Ширина') : tr('Размер');
      value = this.rectMode === 'three' ? showLength(side(1)) : `${showLength(side(0))}; ${showLength(side(1))}`;
    } else value = showLength(Math.hypot(this.cursor[0] - last[0], this.cursor[1] - last[1]));
    this.vcb.innerHTML = `<span class="vcb-label">${label}</span><span class="vcb-value${this.typed ? ' typed' : ''}">${this.typed || value}</span> ${unitLabel()}
      <span class="vcb-axis">${this.snap ? tr('привязка') : this.axis === 0 ? tr('по оси X') : this.axis === 1 ? tr('по оси Y') : ''}${this.locked !== undefined ? ' (Shift)' : ''}</span>`;
  }

  private hint() {
    if (this.shape === 'circle' && this.circleMode === 'three') {
      this.onState(tr('Круг по трём точкам (Tab — сменить способ): точка {i} из 3 на окружности. Backspace — убрать точку, Esc — {esc}.',
        { i: this.pts.length + 1, esc: this.pts.length ? tr('отмена') : tr('выйти') }));
      return;
    }
    if (this.shape === 'circle' && this.circleMode === 'corner') {
      this.onState(this.pts.length
        ? tr('Круг в прямом угле: размер — курсором в нужную четверть (число + Enter — радиус). Esc — отмена.')
        : tr('Круг по двум касательным под 90° (Tab — сменить способ): кликните вершину угла (касательные идут по осям здания). Esc — выйти.'));
      return;
    }
    if (ROUND.includes(this.shape)) {
      const what = this.shape === 'circle' ? tr('Круг (Tab — сменить способ)') : tr('Многоугольник, углов: {n} (поле «Углов»)', { n: this.sides });
      this.onState(this.pts.length
        ? tr('{what}: {target} (число + Enter — радиус). Esc — отмена.', { what, target: this.shape === 'circle' ? tr('точка на окружности') : tr('вершина') })
        : tr('{what}: кликните центр на земле или на плоской крыше. Esc — выйти.', { what }));
      return;
    }
    if (this.shape === 'wall' && this.maxPoints === 2) {
      this.onState(this.pts.length
        ? tr('{what}: кликните верхний конец. Esc — отмена.', { what: this.lineLabel ?? tr('Эскалатор') })
        : tr('{what}: кликните нижний конец на плане этажа. Esc — выйти.', { what: this.lineLabel ?? tr('Эскалатор') }));
      return;
    }
    if (this.shape === 'wall' && this.lineLabel && !this.maxPoints) {
      this.onState(this.pts.length
        ? tr('{what}: следующая точка; Enter или клик в последнюю точку — закончить, Backspace — убрать точку, Esc — отмена.', { what: this.lineLabel })
        : tr('{what}: кликните начало пути через здание на земле. Esc — выйти.', { what: this.lineLabel }));
      return;
    }
    if (this.shape === 'wall') {
      this.onState(this.pts.length
        ? tr('Стена: следующая точка (на другой линии — закончить); Enter или клик в последнюю точку — закончить, Backspace — убрать точку, Esc — отмена.')
        : tr('Стена: кликните начало линейной стены на плане этажа. Esc — выйти.'));
      return;
    }
    if (this.shape === 'line') {
      this.onState(this.pts.length
        ? tr('Разрез: следующая точка (на стене — рассечь сразу); Enter или клик в последнюю точку — рассечь, Backspace — убрать точку, Esc — отмена.')
        : tr('Рассечь план: проведите линию через помещение или пустую площадь — от стены до стены. Esc — выйти.'));
      return;
    }
    if (this.shape === 'polygon') {
      this.onState(this.pts.length
        ? tr('Следующая точка; клик в первую точку или Enter — замкнуть, число + Enter — длина стороны, Backspace — убрать точку, Esc — отмена.')
        : tr('Полигон: кликните первую точку на земле или на плоской крыше. Esc — выйти.'));
      return;
    }
    const step = this.rectMode === 'three'
      ? [tr('первая точка стороны'), tr('конец стороны (число + Enter — длина)'), tr('ширина (число + Enter)')][this.pts.length]
      : this.rectMode === 'center'
        ? [tr('центр'), tr('угол (число;число + Enter — ширина;глубина)')][this.pts.length]
        : [tr('первый угол'), tr('противоположный угол (число;число + Enter — ширина;глубина)')][this.pts.length];
    this.onState(tr('{mode} (Tab — сменить способ): {step}. Esc — {esc}.',
      { mode: RECT_TITLES[this.rectMode], step, esc: this.pts.length ? tr('отмена') : tr('выйти') }));
  }
}

/** Привязки на существующей линии: разрез, закончившийся на них, пробует рассечь сразу. */
const ON_LINE: SnapKind[] = ['vertex', 'midpoint', 'edge', 'perpendicular'];

/** Окружность через три точки (undefined — точки на одной прямой). */
export function circumcircle(a: Pt, b: Pt, c: Pt): { c: Pt; r: number } | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const scale = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1]));
  if (Math.abs(d) < 1e-6 * scale * scale) return;
  const s = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const x = (s(a) * (b[1] - c[1]) + s(b) * (c[1] - a[1]) + s(c) * (a[1] - b[1])) / d;
  const y = (s(a) * (c[0] - b[0]) + s(b) * (a[0] - c[0]) + s(c) * (b[0] - a[0])) / d;
  return { c: [x, y], r: Math.hypot(a[0] - x, a[1] - y) };
}

/** Контур годится для части: ≥ 3 точек, без самопересечений и не вырожден. */
export function validRing(ring: Pt[]): string | undefined {
  if (ring.length < 3) return tr('Нужно хотя бы три точки.');
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  if (Math.abs(s / 2) < MIN_AREA) return tr('Контур вырожден: у него нет площади.');
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (cross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return tr('Стороны контура пересекаются.');
    }
  }
  return;
}

function cross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}
