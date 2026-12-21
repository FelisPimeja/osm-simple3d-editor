import { fromInputUnit, showLength, unitLabel } from '../osm/units';
import * as THREE from 'three';
import type { BuildingsLayer, SnapHit } from '../render/buildings-layer';
import { tr } from '../i18n';
import type { UnderlayTarget } from './underlay-target';
import { linkedNote, type LinkPreview, glueClick, glueSwitch, isGlueKey, loadGlue, saveGlue } from './glue';
import { ToolOptions } from './tool-options';

/** Угол между движением курсора и осью на экране, при котором движение «прилипает» к оси. */
const AXIS_SNAP_DEG = 15;
/** Курсор ближе к точке захвата — направление ещё не определено. */
const MIN_DRAG_PX = 6;
const AXIS_NAMES = ['x', 'y', 'z'] as const;

type Axis = 0 | 1 | 2;
type Pt = [number, number];

interface MoveGeometry {
  preview: (offset: THREE.Vector3 | undefined, glue: boolean) => number;
  commit: (offset: THREE.Vector3, glue: boolean) => boolean;
}

/**
 * Инструмент «Переместить» (как Move в SketchUp), работает в режиме одного здания:
 * 0. если ничего не выделено — первый клик выбирает объект (состояние 'select', выбор делает main.ts);
 * 1. клик по точке привязки (или поверхности) выбранного объекта — точка захвата;
 * 2. движение курсора: направление прилипает к осям локальной системы здания, если курсор идёт вдоль
 *    одной из них на экране; иначе — свободно по горизонтали. Привязка к точкам других объектов
 *    переносит точку захвата в них (при зафиксированной оси — проекция на ось);
 * 3. второй клик — применить; число с клавиатуры + Enter — сдвиг на столько метров.
 * Shift держит текущую ось, стрелки фиксируют ось (→ x, ← y, ↑ z, ↓ — снять). Esc — отмена.
 */
export class MoveTool {
  state: 'off' | 'select' | 'pick' | 'move' = 'off';
  keys = new Set<string>();
  /** Выделенные подложки (id) — едут вместе с объектами. */
  underlayIds = new Set<string>();
  underlays?: UnderlayTarget;
  validate?: (keys: string[], offset: THREE.Vector3, glue: boolean) => string | undefined;
  objectAnchor?: (point: Pt, keys: ReadonlySet<string>) => THREE.Vector3 | undefined;
  /** Привязка, к которой сейчас тянем (для маркера). */
  snap?: SnapHit;
  /** Общие с соседями узлы: тянуть соседей следом или отделиться (D). */
  glue = loadGlue();
  private from = new THREE.Vector3();
  private offset = new THREE.Vector3();
  private axis?: Axis;
  /** Ось, зафиксированная стрелкой или Shift. */
  private locked?: Axis;
  private shiftLock = false;
  /** Ось зафиксирована стрелкой — отпускание Shift её не снимает. */
  private arrowLock = false;
  private typed = '';
  private lastPoint?: [number, number];
  private readonly vcb: HTMLDivElement;
  /** Превью соседей «с соседями» (подключает main.ts) и сколько их тянется. */
  linkPreview?: LinkPreview;
  private linked = 0;
  /** Разовое перемещение (вставка): сразу тянем от заданной точки, после клика — выход; Esc — отмена всего. */
  private oneShot?: { done: () => void; cancel: () => void; geometry?: MoveGeometry };

  constructor(
    private readonly layer: BuildingsLayer,
    container: HTMLElement,
    private readonly commit: (keys: string[], offset: THREE.Vector3, glue: boolean, underlays: string[]) => void,
    private readonly onState: (hint: string) => void,
  ) {
    this.vcb = document.createElement('div');
    this.vcb.className = 'vcb';
    this.vcb.hidden = true;
    new ToolOptions(container, this.vcb); // общая плашка инструмента по центру внизу
    for (const ev of ['mousedown', 'click', 'dblclick'] as const) this.vcb.addEventListener(ev, (e) => e.stopPropagation());
    this.vcb.addEventListener('click', (e) => { const g = glueClick(e); if (g !== undefined) this.setGlue(g); });
  }

  setGlue(on: boolean) {
    this.glue = on;
    saveGlue(on);
    this.refresh();
    this.updateVcb();
  }

  get active() { return this.state !== 'off'; }
  get movingSubGeometry() { return !!this.oneShot?.geometry; }

  private horizontalOnly = false;

  start(keys: string[], horizontalOnly = false, underlays: string[] = []) {
    this.horizontalOnly = horizontalOnly;
    this.keys = new Set(keys);
    this.underlayIds = new Set(underlays);
    if (!keys.length && !underlays.length) {
      this.state = 'select';
      this.onState(tr('Кликните по объекту здания, который нужно переместить. Esc — выйти из инструмента.'));
      return;
    }
    this.state = 'pick';
    this.onState(tr('Кликните по точке на выбранном объекте — от неё пойдёт перемещение. Esc — выйти из инструмента.'));
  }

  /** Сразу тянуть keys от точки from (без выбора точки захвата); done — после применения, cancel — Esc/выход. */
  /** horizontalOnly — только в плане (indoor-объекты на этаже); части здания — и по высоте. */
  drag(keys: string[], from: THREE.Vector3, hint: string, done: () => void, cancel: () => void, horizontalOnly = false, geometry?: MoveGeometry) {
    this.stop();
    this.keys = new Set(keys);
    this.underlayIds = new Set();
    this.horizontalOnly = horizontalOnly;
    this.from.copy(from);
    this.offset.set(0, 0, 0);
    this.axis = this.locked = undefined;
    this.typed = '';
    this.state = 'move';
    this.glue = loadGlue();
    this.oneShot = { done, cancel, geometry };
    if (geometry) this.lastPoint = undefined;
    this.layer.setMoveGuide({ from: this.from, gizmoScale: this.horizontalOnly ? 0.375 : 1,
      free: geometry && this.horizontalOnly ? [0, 1] : undefined });
    this.updateVcb();
    this.onState(hint);
    this.refresh();
  }

  stop() {
    // Выход посреди разового перемещения (другой инструмент, пробел) — как отмена
    const once = this.oneShot;
    this.cancelMove();
    this.oneShot = undefined;
    if (once) { this.state = 'off'; this.keys = new Set(); this.onState(''); once.cancel(); return; }
    this.state = 'off';
    this.keys = new Set();
    this.underlayIds = new Set();
    this.onState('');
  }

  /** Привязки в режиме выбора точки захвата — только на перемещаемых объектах. */
  pickFilter = (key: string) => this.keys.has(key);

  /** Привязка на перемещаемых подложках (маркер в режиме выбора точки захвата). */
  underlaySnap(point: Pt): SnapHit | undefined {
    return this.underlayIds.size ? this.underlays?.snap(point, this.underlayIds) : undefined;
  }

  /** Под курсором есть за что взяться: привязка или поверхность перемещаемой подложки. */
  grabsUnderlay(point: Pt): boolean {
    return !!this.underlayIds.size && !!(this.underlays?.snap(point, this.underlayIds) ?? this.underlays?.hit(point, this.underlayIds));
  }

  /** Start from a door marker too: its DOM click never reaches the map canvas. */
  beginAt(p: THREE.Vector3) {
      this.from.copy(p);
      this.offset.set(0, 0, 0);
      this.axis = this.locked = undefined;
      this.typed = '';
      this.state = 'move';
      this.glue = loadGlue();
      this.layer.setMoveGuide({ from: this.from, gizmoScale: this.horizontalOnly ? 0.375 : 1 });
      this.updateVcb();
      this.onState(tr('Ведите курсор: вдоль оси здания движение прилипает к ней. Клик — применить, число + Enter — сдвиг в метрах, Esc — отмена.'));
  }

  click(point: [number, number]) {
    if (this.state === 'pick') {
      const s = this.layer.snapAt(point, this.pickFilter);
      const hit = s ? undefined : this.layer.pickHit(point);
      const doorKey = this.layer.pickDoor(point);
      // Привязки (свои и подложек) — раньше поверхностей; у объектов здания приоритет
      const us = s ? undefined : this.underlaySnap(point);
      const p = s?.local ?? us?.local ?? this.objectAnchor?.(point, this.keys) ?? (doorKey && this.keys.has(doorKey) ? this.layer.doorAnchor(doorKey) : undefined) ?? (hit && this.keys.has(hit.key) ? hit.local : undefined)
        ?? (this.underlayIds.size ? this.underlays?.hit(point, this.underlayIds)?.p : undefined);
      if (!p) return this.onState(tr('Кликните по точке на выбранном объекте (подсвеченные привязки — вершины, середины, центр).'));
      this.beginAt(p);
      return;
    }
    if (this.state === 'move') {
      if (this.movingSubGeometry) this.move(point);
      this.apply(this.offset);
    }
  }

  move(point: [number, number]) {
    this.lastPoint = point;
    if (this.state !== 'move') return;
    const axes = this.axes();
    const ray = this.layer.focusRay(point);
    if (!axes || !ray) return;
    const fixed = this.locked;
    this.snap = this.layer.snapAt(point, (k) => !this.keys.has(k), undefined, { from: this.from });
    let axis: Axis | undefined = fixed;
    const offset = new THREE.Vector3();
    if (this.snap) {
      offset.subVectors(this.snap.local, this.from);
      // Проекцию считаем до copy: иначе offset уже перезаписан осью и dot даёт 1
      if (fixed !== undefined) { const along = offset.dot(axes[fixed]); offset.copy(axes[fixed]).multiplyScalar(along); }
    } else {
      if (axis === undefined) axis = this.inferAxis(point, axes);
      if (axis !== undefined) {
        offset.copy(axes[axis]).multiplyScalar(closestOnLine(ray, this.from, axes[axis]));
      } else {
        // Свободно — по горизонтальной плоскости через точку захвата
        const hit = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -this.from.z), new THREE.Vector3());
        if (hit) offset.subVectors(hit, this.from).setZ(0);
      }
    }
    if (this.horizontalOnly) offset.z = 0;
    this.axis = axis;
    if (this.shiftLock && this.locked === undefined && axis !== undefined) this.locked = axis;
    this.offset.copy(offset);
    const geometry = this.oneShot?.geometry;
    if (geometry) this.linked = geometry.preview(offset, this.glue);
    else {
      this.linked = this.linkPreview?.([...this.keys], new THREE.Matrix4().makeTranslation(offset.x, offset.y, 0), this.glue) ?? 0;
      this.layer.setMovePreview([...this.keys], offset);
    }
    if (this.underlayIds.size) this.underlays?.preview(this.underlayIds, new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z));
    this.layer.setMoveGuide({ from: this.from, to: this.from.clone().add(offset), axis, locked: this.locked, gizmoScale: this.horizontalOnly ? 0.375 : 1,
      free: geometry && this.horizontalOnly ? [0, 1] : undefined });
    this.updateVcb();
  }

  /** true — клавиша обработана инструментом. */
  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    if (e.key === 'Escape') {
      if (this.oneShot) { this.stop(); return true; }
      if (this.state === 'move') { this.cancelMove(); this.state = 'pick'; this.start([...this.keys], this.horizontalOnly, [...this.underlayIds]); }
      else this.stop();
      return true;
    }
    if (this.state !== 'move') return false;
    if (e.type === 'keydown' && isGlueKey(e)) { this.setGlue(!this.glue); return true; }
    if (e.type === 'keyup') {
      if (e.key === 'Shift') { this.shiftLock = false; if (!this.arrowLock) this.locked = undefined; this.refresh(); return true; }
      return false;
    }
    if (e.key === 'Shift') {
      if (e.repeat) return true;
      this.shiftLock = true;
      if (this.axis !== undefined) this.locked = this.axis;
      this.refresh();
      return true;
    }
    const arrows: Record<string, Axis | null> = { ArrowRight: 0, ArrowLeft: 1, ArrowUp: 2, ArrowDown: null };
    if (e.key in arrows) {
      const a = arrows[e.key];
      if (this.horizontalOnly && a === 2) return true;
      this.locked = a === null || this.locked === a ? undefined : a;
      this.arrowLock = this.locked !== undefined;
      this.refresh();
      return true;
    }
    if (/^[\d.,-]$/.test(e.key)) { this.typed += e.key === ',' ? '.' : e.key; this.updateVcb(); return true; }
    if (e.key === 'Backspace') { this.typed = this.typed.slice(0, -1); this.updateVcb(); return true; }
    if (e.key === 'Enter') {
      const dist = fromInputUnit(Number(this.typed));
      if (!this.typed || !Number.isFinite(dist)) return true;
      const axes = this.axes()!;
      // Направление — ось (в сторону курсора) или текущее направление движения
      let dir: THREE.Vector3;
      const axis = this.locked ?? this.axis;
      if (axis !== undefined) dir = axes[axis].clone().multiplyScalar(this.offset.dot(axes[axis]) < 0 ? -1 : 1);
      else if (this.offset.lengthSq() > 1e-6) dir = this.offset.clone().normalize();
      else return true;
      this.apply(dir.multiplyScalar(dist));
      return true;
    }
    return false;
  }

  private refresh() {
    if (this.lastPoint) this.move(this.lastPoint);
  }

  private apply(offset: THREE.Vector3) {
    const keys = [...this.keys], underlays = [...this.underlayIds];
    const geometry = this.oneShot?.geometry;
    if (geometry) {
      if (offset.lengthSq() > 1e-8 && !geometry.commit(offset.clone(), this.glue)) return;
    } else {
      const problem = this.validate?.(keys, offset, this.glue);
      if (problem) { this.onState(problem); return; }
    }
    this.cancelMove();
    if (this.oneShot) {
      const once = this.oneShot;
      this.oneShot = undefined;
      this.state = 'off';
      this.keys = new Set();
      if (!geometry && offset.lengthSq() > 1e-8) this.commit(keys, offset.clone(), this.glue, []);
      this.onState('');
      once.done();
      return;
    }
    this.state = 'pick';
    if (offset.lengthSq() > 1e-8) this.commit(keys, offset.clone(), this.glue, underlays);
    this.start(keys, this.horizontalOnly, underlays);
  }

  private cancelMove() {
    if (this.state === 'move') {
      const geometry = this.oneShot?.geometry;
      if (geometry) this.linked = geometry.preview(undefined, this.glue);
      else {
        this.linked = this.linkPreview?.([...this.keys], undefined, false) ?? 0;
        this.layer.setMovePreview([...this.keys], undefined);
      }
      if (this.underlayIds.size) this.underlays?.preview(this.underlayIds, undefined);
    }
    this.layer.setMoveGuide(undefined);
    this.snap = undefined;
    this.typed = '';
    this.shiftLock = this.arrowLock = false;
    this.locked = undefined;
    this.vcb.hidden = true;
  }

  private axes(): [THREE.Vector3, THREE.Vector3, THREE.Vector3] | undefined {
    const f = this.layer.focusAxes;
    if (!f) return;
    return [new THREE.Vector3(f.x[0], f.x[1], 0), new THREE.Vector3(f.y[0], f.y[1], 0), new THREE.Vector3(0, 0, 1)];
  }

  /** Ось, вдоль которой (на экране) идёт курсор от точки захвата, с допуском AXIS_SNAP_DEG. */
  private inferAxis(point: [number, number], axes: THREE.Vector3[]): Axis | undefined {
    const s0 = this.layer.focusProject(this.from);
    if (!s0) return;
    const cx = point[0] - s0[0], cy = point[1] - s0[1];
    const len = Math.hypot(cx, cy);
    if (len < MIN_DRAG_PX) return;
    let best: { axis: Axis; angle: number } | undefined;
    axes.forEach((a, i) => {
      if (this.horizontalOnly && i === 2) return;
      const s1 = this.layer.focusProject(this.from.clone().addScaledVector(a, 5));
      if (!s1) return;
      const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
      const l = Math.hypot(dx, dy);
      if (l < 1) return; // ось смотрит в камеру — по экрану вдоль неё не потянешь
      const angle = Math.acos(Math.min(1, Math.abs((cx * dx + cy * dy) / (len * l)))) * 180 / Math.PI;
      if (!best || angle < best.angle) best = { axis: i as Axis, angle };
    });
    return best && best.angle < AXIS_SNAP_DEG ? best.axis : undefined;
  }

  private updateVcb() {
    if (this.state !== 'move') { this.vcb.hidden = true; return; }
    this.vcb.hidden = false;
    const along = this.locked !== undefined ? tr('ось {axis} (зафиксирована)', { axis: AXIS_NAMES[this.locked] })
      : this.axis !== undefined ? tr('ось {axis}', { axis: AXIS_NAMES[this.axis] }) : tr('свободно');
    const value = this.typed || showLength(this.offset.length());
    this.vcb.innerHTML = `<span class="vcb-label">${tr('Расстояние')}</span><span class="vcb-value${this.typed ? ' typed' : ''}">${value}</span> ${unitLabel()}
      <span class="vcb-axis">${this.snap ? tr('к точке · {along}', { along }) : along}</span>${
      // Только подложки — соседей нет
      this.keys.size ? `${this.glue ? linkedNote(this.linked) : ''}${glueSwitch(this.glue)}` : ''}`;
  }
}

/** Параметр t ближайшей к лучу точки прямой from + t·dir (dir единичный). */
function closestOnLine(ray: THREE.Ray, from: THREE.Vector3, dir: THREE.Vector3): number {
  const w0 = ray.origin.clone().sub(from);
  const b = ray.direction.dot(dir), d = ray.direction.dot(w0), e = dir.dot(w0);
  const denom = 1 - b * b;
  if (denom < 1e-6) return 0;
  return (e - b * d) / denom;
}
