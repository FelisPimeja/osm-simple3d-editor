import { fromInputUnit, showLength, unitLabel, toInputUnit } from '../osm/units';
import * as THREE from 'three';
import type { BuildingsLayer, SnapHit, SnapOpts } from '../render/buildings-layer';
import { linkedNote, glueClick, glueSwitch, isGlueKey, loadGlue, saveGlue } from './glue';
import { tr, trn } from '../i18n';
import { MIN_ROOF_HEIGHT } from './push-height';
import { LEVEL_HEIGHT } from '../osm/heights';
import { arcAngle, arcChainStart, arcFrame, arcPolyline, arcSagittaFromAngle, arcVertexCount, detectArc, detectRingArcs, MAX_ARC_VERTICES } from './shape-arc';
import { circleRing, detectCircle, MIN_CIRCLE_VERTICES, MAX_CIRCLE_VERTICES, type CircleProfile } from './shape-circle';
import { FILLET_STRAIGHT_TOLERANCE, filletAutoCount, filletCornerFromArc, filletCountForTags, filletDefaultRadius, filletFrame, filletMaxRadius, filletPolyline, filletTagIndex, type FilletOptions } from './shape-fillet';
import { ToolOptions } from './tool-options';

type Pt = [number, number];
export type ShapeArc = ShapeVert & { chain: Pt[]; circle?: CircleProfile };

type ArcEdit = {
  edge: ShapeArc;
  sagitta: number;
  count?: number;
  grab?: number;
  locked?: boolean;
  semicircle?: boolean;
  saved?: { sagitta: number; count: number };
};
type FilletEdit = {
  edge: ShapeArc;
  /** Исходные стороны угла A–V–C: по ним считается филе и при повторной правке радиуса. */
  base: [Pt, Pt, Pt];
  radius: number;
  min: number;
  max: number;
  /** Ручное число промежуточных вершин; undefined — автоматическое. */
  count?: number;
  /** У угла есть теги: узел переезжает на середину дуги. */
  tagged: boolean;
  points: Pt[];
  /** Индекс промежуточного узла дуги (0…count−1), который займёт узел угла; только при тегах. */
  tagIndex?: number;
  problem?: string;
  /** Филе уже записано в историю; поля остаются открыты для правки. */
  applied: boolean;
  /** После применения поля изменили — есть неприменённая правка. */
  draft: boolean;
  /** Распознанное филе только что выбрано: радиус меняется движением курсора. */
  adjusting?: boolean;
  /** Смещение радиуса относительно проекции курсора на биссектрису. */
  grab?: number;
  /** Идёт запись в сессию: onChange синхронно зовёт refresh, но филе ещё не успело получить новое ребро. */
  committing?: boolean;
};
type FilletEdgeHover = {
  kind: 'arc' | 'fillet' | 'straight';
  edge: ShapeArc;
  sagitta: number;
  /** Контур для подсветки: дуга или одно прямое ребро. */
  outline: Pt[];
};
const ARC_HANDLE_MIN_PX = 44;
const ARC_HANDLE_OFFSET_PX = 16;
const ARC_HANDLE_HOVER_PX = 50;


/** Угол между движением курсора и направлением на экране, при котором движение «прилипает» к нему. */
const AXIS_SNAP_DEG = 15;
/** Курсор ближе к точке захвата — направление ещё не определено. */
const MIN_DRAG_PX = 6;
/** Как близко (px) к вертикальному ребру стены курсор берёт вершину. */
const GRAB_PX = 12;
/** Радиус, в котором вершина остаётся надёжной целью даже рядом с ребром. */
const VERTEX_ZONE_PX = 4;
/** Как близко (px) к стороне (верху или низу стены) курсор берёт точку на ней — новую вершину. */
const EDGE_PX = 8;
/** Точка на стороне ближе этого к её концу (доля длины) — не новая вершина: там уже есть. */
const EDGE_END = 0.02;

/**
 * Захваченная вершина: объект, полигон, кольцо (0 — внешнее, 1… — дыры), номер вершины и точка захвата (метры сцены).
 * insert — захвачена точка на стороне i → i+1 (её положение на стороне, 0…1): там встанет новая вершина.
 * roof — захвачена ручка крыши (верхняя точка): сдвиг только по вертикали, меняется высота крыши; poly, ring, i не нужны.
 * eave — захвачена ручка верха стен (основание крыши): по вертикали, меняется высота стен, крыша едет целиком.
 * also — другие вершины, выбранные рамкой: едут (удаляются) вместе с захваченной.
 * width — захвачена ручка ширины марша (середина боковой стороны полигона лестницы): -1 / 1 — сторона от оси;
 * сдвиг только поперёк оси, обе стороны расходятся симметрично. oneSide (Alt) — едет только эта сторона, ось марша
 * смещается на половину сдвига (остаётся посередине).
 */
export interface ShapeTarget { key: string; poly: number; ring: number; i: number; from: THREE.Vector3; insert?: number; roof?: boolean; eave?: boolean; width?: -1 | 1; oneSide?: boolean; also?: ShapeVert[] }

/** Ручки ширины марша: середины боковых сторон (a — сторона -1, b — сторона 1), dir — единичный от a к b, ширина, м. */
export interface WidthHandles { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3; width: number; /** Ширина проёма арки (свои подсказки), иначе марша. */ passage?: boolean; /** Сам марш и его полигон — не привязки. */ own: string[] }
/** Уже этого марш ручкой ширины не сужается, м. */
const MIN_FLIGHT_WIDTH = 0.3;

/** Вершина кольца: объект, полигон, кольцо (0 — внешнее), номер. */
export interface ShapeVert { key: string; poly: number; ring: number; i: number }
const vertKey = (v: ShapeVert) => `${v.key}:${v.poly}:${v.ring}:${v.i}`;
/** Оси, по которым ходят ручки: вершины основания — в плане, верх стен и крыша — по вертикали. */
const PLAN = [0, 1] as const, VERTICAL = [2] as const;
/** Ниже этого стены ручкой верха не опускаются. */
const MIN_WALL_HEIGHT = 0.2;

type Hover = { index?: number; point?: THREE.Vector3; roof?: number; eave?: number; width?: number };

/** Направления, к которым прилипает движение: оси здания и стороны у вершины. */
type Dir = { v: THREE.Vector3; name: string; axis?: 0 | 1 };

/**
 * Инструмент «Форма»: правка контура выделенных частей по вершинам (ручки — у всех выделенных, выбор нескольких
 * вершин — в пределах одной части, в плане этажа — по всем выделенным) (только в плане — в Simple 3D у вершины нет высоты).
 * 1. клик по вершине выделенной части — захват; вершину можно взять на любой высоте вертикального ребра стены,
 *    маркеры вершин — у основания, видны поверх геометрии (заслонённые — полые). Клик по стороне у основания — новая
 *    вершина ровно на стороне (сразу применяется), дальше её можно отвести, как обычную. Клик мимо — выбрать другой объект
 *    (мимо всех — снять выделение). Shift+клик по вершине или Shift+рамка — выбрать несколько вершин основания: захват
 *    любой из них двигает все, Del удаляет все;
 * 2. движение курсора — вершина едет по горизонтали; прилипает к осям здания и продолжениям сторон у вершины,
 *    привязка к точке другого объекта ставит вершину в неё (по высоте — проекция);
 * 3. второй клик — применить; число + Enter — сдвиг в метрах по текущему направлению. Shift держит направление.
 *    Вершина у соседней по кольцу (на экране) — прилипает к ней, клик сливает их (захваченная пропадает).
 * Del — удалить вершину под курсором (или захваченную).
 * Ручки крыши (конёк, вершина пирамиды или купола, верхнее ребро односкатной) — только по вертикали: верх стен стоит,
 * меняется высота крыши (не ниже MIN_ROOF_HEIGHT); привязка к точке другого объекта — по её высоте.
 * Ручки верха стен (вершины по верху стены) — тоже по вертикали: меняется высота стен, крыша не меняется. У верхнего
 * конца вертикального ребра ручка верха стен важнее вершины: вершину берут ниже по ребру или у основания.
 * Общие с соседями узлы (D): «с соседями» — соседи тянутся следом, «отдельно» — у части новый узел.
 * Esc — отмена, повторный Esc — выйти. Пересчёт геометрии, проверка и правки — снаружи (preview, commit).
 */
export class ShapeTool {
  state: 'off' | 'pick' | 'drag' = 'off';
  snap?: SnapHit;
  glue = loadGlue();
  /** Сколько соседей тянется в текущем превью (задаёт preview). */
  linked = 0;
  private target?: ShapeTarget;
  private offset = new THREE.Vector3();
  private dir?: Dir;
  private locked?: Dir;
  private shiftLock = false;
  private typed = '';
  /** Почему текущее положение нельзя применить (самопересечение и т. п.). */
  private problem?: string;
  /** Под курсором: номер вершины или точка на стороне (новая вершина). */
  private hover?: Hover;
  /** Захваченная вершина у соседней по кольцу — клик сольёт их. */
  private merge = false;
  /** Вершины, выбранные Shift+кликом или рамкой. */
  private picked = new Map<string, ShapeVert>();
  /** Точка захвата в плоскости основания (под курсором в момент захвата). */
  private grabBase = new THREE.Vector3();
  /** Места едущих вершин до сдвига (превью двигает саму геометрию слоя). */
  private origin = new Map<string, [number, number]>();
  /** Свои точки привязки на время сдвига: середины сторон в исходном виде (в превью стороны уже сдвинуты). */
  private extraSnaps: NonNullable<SnapOpts['extra']> = [];
  /** Шаг сдвига по вертикали: высота задана только этажами — целыми этажами. */
  private step?: number;
  /** Высота задана только этажами: пояснение (меняется целыми этажами, как перейти на метры); undefined — в метрах. */
  isOpen?: (key: string) => boolean;
  /** Выбор вершин сразу у нескольких объектов (план этажа); иначе — в пределах одной части. */
  multiObject?: () => boolean;
  levelLock?: (t: ShapeTarget) => string | undefined;
  /** Объект без новых вершин на сторонах (эскалатор — всегда две точки). */
  noInsert?: (key: string) => boolean;
  /** Вершина вставлена в отложенную точку: откладывание сбрасывается. */
  onTracked?: () => void;
  /** Ручки ширины марша выделенного объекта (линия лестницы/эскалатора с полигоном пары). */
  widthHandles?: (key: string) => WidthHandles | undefined;
  /** Какие теги и как изменит сдвиг ручки крыши или верха стен на dz — для панели во время сдвига. */
  tagChanges?: (t: ShapeTarget, dz: number) => string;
  private lastPoint?: [number, number];
  private readonly vcb: HTMLDivElement;
  private readonly options: ToolOptions;
  private arcField?: HTMLLabelElement;
  private arcApply?: HTMLSpanElement;
  private activeArcHandle?: HTMLButtonElement;
  private arcInput?: HTMLInputElement;
  private arcCountLabel?: HTMLSpanElement;
  private angleField?: HTMLLabelElement;
  private angleInput?: HTMLInputElement;
  private radiusField?: HTMLLabelElement;
  private radiusInput?: HTMLInputElement;
  private circleTarget?: ShapeArc & { circle: CircleProfile };
  private arcFrameRequest?: number;
  private arc?: ArcEdit;
  private filletMode = false;
  private fillet?: FilletEdit;
  private filletEdgeHover?: FilletEdgeHover;
  private filletFrameRequest?: number;
  private filletField?: HTMLLabelElement;
  private filletCount?: HTMLInputElement;
  private filletRadiusField?: HTMLLabelElement;
  private filletRadiusInput?: HTMLInputElement;
  private filletApply?: HTMLSpanElement;
  private arcOverlay?: HTMLDivElement;
  private arcPointer?: HTMLButtonElement;
  private arcHover?: Pt;
  private hoveredRoundEdge?: ShapeArc;
  /** Вершина, подсвеченная без выбранной части (одиночный маркер). */
  private focusVertexHover?: ShapeTarget;
  private ringArcs = new Map<string, { signature: string; arcs: ReturnType<typeof detectRingArcs>; circle?: CircleProfile }>();
  private arcButtons: { button: HTMLButtonElement; outline?: Pt[] }[] = [];
  arcEnabled?: (key: string) => boolean;
  /** Видимые части редактируемого здания: цели, пока часть не выбрана или после завершения правки. */
  focusMembers?: () => string[];
  /** Выделить часть здания, по дуге/филе/ребру которой кликнули. */
  selectPart?: (key: string) => void;
  /** У вершины есть теги (узел с тегами). */
  vertexTagged?: (v: ShapeVert) => boolean;
  previewArc?: (edge: ShapeArc, points?: Pt[]) => string | undefined;
  previewFillet?: (edge: ShapeArc, points?: Pt[], options?: FilletOptions) => string | undefined;
  moveInnerRing?: (edge: ShapeArc, from: THREE.Vector3) => void;
  commitArc?: (edge: ShapeArc, points: Pt[]) => ShapeArc | false;
  commitFillet?: (edge: ShapeArc, points: Pt[], options?: FilletOptions) => ShapeArc | false;

  constructor(
    private readonly layer: BuildingsLayer,
    private readonly container: HTMLElement,
    /** Выделенные части, вершины которых правим (члены здания). */
    private readonly selected: () => string[],
    /** Низ и верх стен объекта и высота крыши, м сцены. */
    private readonly walls: (key: string) => { min: number; top: number; roof: number } | undefined,
    /** Объекты, к которым не привязываемся во время сдвига (сам объект и соседи в превью). */
    private readonly moving: () => ReadonlySet<string>,
    /** Превью; строка — почему так нельзя. offset undefined — вернуть как было. */
    private readonly preview: (t: ShapeTarget, offset: THREE.Vector3 | undefined) => string | undefined,
    /** Применить; false — не вышло (сам объяснил). */
    private readonly commit: (t: ShapeTarget, offset: THREE.Vector3) => boolean,
    /** Удалить вершину t; merged — слита с соседней (для сообщения). */
    private readonly remove: (t: ShapeTarget, merged: boolean) => void,
    private readonly onState: (hint: string, error?: boolean) => void,
  ) {
    this.vcb = document.createElement('div');
    this.vcb.className = 'vcb';
    this.vcb.hidden = true;
    this.options = new ToolOptions(container, this.vcb);
    for (const ev of ['mousedown', 'click', 'dblclick'] as const) this.vcb.addEventListener(ev, (e) => e.stopPropagation());
    this.vcb.addEventListener('click', (e) => {
      const g = glueClick(e);
      if (g !== undefined) this.setGlue(g);
    });
    container.addEventListener?.('pointermove', (event) => {
      if (this.state !== 'pick' || this.arc || !this.arcEnabled || this.filletMode) return;
      const bounds = this.container.getBoundingClientRect();
      this.arcHover = [event.clientX - bounds.left, event.clientY - bounds.top];
      this.updateArcVisibility();
    });
    container.addEventListener?.('pointerleave', () => {
      this.arcHover = undefined;
      this.hoveredRoundEdge = undefined;
      this.updateRoundHighlight();
      this.updateArcVisibility();
      if (this.filletMode) {
        this.hover = undefined;
        this.focusVertexHover = undefined;
        if (!this.arc) {
          if (!this.fillet || (this.fillet.applied && !this.fillet.draft)) {
            this.filletEdgeHover = undefined;
            this.updateFilletHoverHighlight();
            this.showHandles();
          }
        } else if (this.arcFinished()) {
          this.filletEdgeHover = undefined;
          this.updateFilletHoverHighlight();
          this.showHandles();
        }
      }
    });
  }

  get active() { return this.state !== 'off'; }
  get editingArc() { return !!this.arc; }
  get filleting() { return this.filletMode; }
  get editingFillet() { return !!this.fillet; }
  get arcDraft() {
    const arc = this.arc;
    return !!arc && (!arc.saved || arc.saved.sagitta !== this.arcSagitta(arc) || arc.saved.count !== this.arcCount(arc));
  }

  /** Вершины, выбранные Shift+кликом или рамкой (для «Распределить»), в порядке выбора. */
  pickedVertices(): ShapeVert[] {
    return [...this.picked.values()];
  }

  cancelArc() {
    if (!this.arc) return;
    this.clearArc();
    this.refresh();
  }

  /** Последняя подсказка: повторно не выдаём — иначе она затёрла бы сообщение о только что применённой правке. */
  private hint?: string;
  private say(hint: string, error = false) {
    if (hint === this.hint && !error) return;
    this.hint = error ? undefined : hint;
    this.onState(hint, error);
  }

  start() {
    this.glue = loadGlue();
    this.clearArc();
    this.clearFilletState();
    this.filletEdgeHover = undefined;
    this.focusVertexHover = undefined;
    this.filletMode = false;
    this.state = 'pick';
    this.refresh();
  }

  /** Режим филе и дуг: вершина — филе, ребро — дуга/филе или новая дуга на прямой. */
  startFillet() {
    this.glue = loadGlue();
    this.clearArc();
    this.cancelDrag();
    this.clearFilletState();
    this.filletMode = true;
    this.state = 'pick';
    this.picked.clear();
    this.hover = undefined;
    this.filletEdgeHover = undefined;
    this.focusVertexHover = undefined;
    this.hint = undefined;
    this.refresh();
  }

  stop() {
    this.clearArc();
    this.clearFilletState();
    this.filletMode = false;
    this.cancelDrag();
    this.state = 'off';
    this.ringArcs.clear();
    this.hover = undefined;
    this.filletEdgeHover = undefined;
    this.focusVertexHover = undefined;
    this.layer.setHandles(undefined);
    this.vcb.hidden = true;
    this.say('');
  }

  setGlue(on: boolean) {
    this.glue = on;
    saveGlue(on);
    if (this.state === 'drag' && this.target) {
      // Превью прежнего режима могло задеть соседей — сбросить его целиком
      this.preview(this.target, undefined);
      this.problem = this.preview(this.target, this.offset);
    }
    this.updateVcb();
    if (this.arc) this.queueArcPreview();
    if (this.fillet && (!this.fillet.applied || this.fillet.draft)) this.queueFilletPreview();
  }

  /** Выделение или геометрия поменялись снаружи — перерисовать маркеры и подсказку. */
  refresh() {
    if (this.arc) {
      if (!this.selected().includes(this.arc.edge.key) || !this.arcEnabled?.(this.arc.edge.key)) this.clearArc();
      else {
        if (this.filletMode && this.arcFinished()) {
          if (this.lastPoint) this.updateFilletHover(this.lastPoint);
          else { this.filletEdgeHover = undefined; this.focusVertexHover = undefined; this.hover = undefined; }
        }
        this.redraw();
        return;
      }
    }
    if (this.fillet) {
      if (this.fillet.committing) return;
      if (!this.selected().includes(this.fillet.edge.key) || !this.filletStillValid()) this.clearFilletState();
      else {
        if (this.fillet.applied && !this.fillet.draft && !this.fillet.adjusting && this.lastPoint) this.updateFilletHover(this.lastPoint);
        else { this.filletEdgeHover = undefined; this.focusVertexHover = undefined; this.hover = undefined; }
        this.redraw();
        this.updateVcb();
        return;
      }
    }
    if (this.state === 'drag') { if (this.lastPoint) this.move(this.lastPoint); return; }
    if (this.state !== 'pick') return;
    const keys = new Set(this.selected());
    this.ringArcs.clear();
    for (const [k, v] of this.picked) if (!keys.has(v.key)) this.picked.delete(k);
    if (this.filletMode) {
      if (this.lastPoint) this.updateFilletHover(this.lastPoint);
      else { this.filletEdgeHover = undefined; this.focusVertexHover = undefined; this.hover = undefined; }
    } else if (this.lastPoint) this.hover = this.hoverAt(this.lastPoint);
    this.redraw();
    this.updateVcb();
    if (this.filletMode) {
      this.say(keys.size
        ? tr('Arc/Fillet: вершина — филе, ребро — дуга или филе. Esc — выйти.')
        : tr('Arc/Fillet: наведите на вершину, ребро, дугу или филе любой части; клик выберет её. Esc — выйти.'));
      return;
    }
    const keysSelected = this.selected();
    this.say(keysSelected.some((key) => this.arcEnabled?.(key))
      ? tr('Форма: потяните фиолетовую ручку для дуги. Shift+клик по соседним вершинам — выбрать цепочку. Esc — выйти.')
      : keysSelected.length
      ? tr('Форма: кликните по вершине выделенной части (на любой высоте ребра стены), по стороне — новая вершина, по ручке крыши — её высота. Клик по другому объекту — выбрать его. Esc — выйти.')
      : tr('Форма: выберите часть здания кликом, затем кликните по её вершине. Esc — выйти.'));
  }

  /** Рамку можно тянуть: инструмент ждёт захвата, часть выделена. */
  get canBox() { return !this.arc && !this.filletMode && this.state === 'pick' && this.selected().length > 0; }

  /**
   * Shift+рамка (px экрана): вершины основания внутри — к выбранным. В плане этажа — у всех выделенных объектов,
   * иначе в пределах одной части: уже выбранной, а если её нет в рамке — той, у которой в рамке больше вершин.
   */
  boxSelect(x0: number, y0: number, x1: number, y1: number) {
    const inside = this.verts().filter((v) => {
      const q = this.layer.focusProject(new THREE.Vector3(v.x, v.y, v.z));
      return q && q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
    });
    const add = (v: ShapeVert) => this.picked.set(vertKey(v), { key: v.key, poly: v.poly, ring: v.ring, i: v.i });
    if (this.multiObject?.()) {
      inside.forEach(add);
      this.showHandles();
      return;
    }
    const count = new Map<string, number>();
    for (const v of inside) count.set(v.key, (count.get(v.key) ?? 0) + 1);
    const pickedKey = this.pickedKey;
    const key = pickedKey && count.has(pickedKey) ? pickedKey : [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!key) return;
    if (key !== pickedKey) this.picked.clear();
    inside.filter((v) => v.key === key).forEach(add);
    this.redraw();
    this.updateVcb();
  }

  /** Отметка земли под точкой плана, м сцены (сцена наброска на карте с рельефом); нет — 0. */
  groundZ?: (x: number, y: number) => number;

  /** Объект выбранных вершин, когда выбор — в пределах одной части. */
  private get pickedKey() { return this.picked.values().next().value?.key; }

  /** Вершины основания всех выделенных частей — по порядку (номер в списке — номер маркера). */
  private verts(keys = this.selected()): (ShapeVert & { key: string; x: number; y: number; z: number; top: number })[] {
    return keys.flatMap((key) => {
      const polys = this.layer.focusPolygons(key), w = this.walls(key);
      if (!polys || !w) return [];
      return polys.flatMap((p, poly) => [p.outer, ...p.inners].flatMap((r, ring) => r.map(([x, y], i) => {
        const g = this.groundZ?.(x, y) ?? 0;
        return { key, poly, ring, i, x, y, z: w.min + g, top: w.top + g };
      })));
    });
  }

  /** true — клик ушёл в инструмент; false — не по вершине (main выбирает объект под курсором). */
  click(point: [number, number], shift = false): boolean {
    if (this.arc) {
      if (this.arc.edge.circle && this.arcDraft) return true;
      if (this.filletMode && this.arcFinished()) {
        this.lastPoint = point;
        const hit = this.filletTargetAt(point);
        if (hit.vertex) {
          this.beginFillet(hit.vertex.target);
          return true;
        }
        if (hit.edge) {
          this.openFilletEdgeTarget(hit.edge, point);
          return true;
        }
        this.cancelArc();
        return false;
      }
      if (!this.arc.locked || this.arcDraft) {
        this.moveArc(point, shift);
        this.applyArc();
        return true;
      }
      this.cancelArc();
      if (this.filletMode) return true;
    }
    if (this.filletMode) {
      this.lastPoint = point;
      const f = this.fillet;
      if (f) {
        if (f.applied && !f.draft) {
          const hit = this.filletTargetAt(point);
          if (hit.vertex) {
            this.clearFilletState();
            this.beginFillet(hit.vertex.target);
            return true;
          }
          if (hit.edge) {
            this.openFilletEdgeTarget(hit.edge, point);
            return true;
          }
          this.clearFilletState();
          this.filletEdgeHover = undefined;
          this.focusVertexHover = undefined;
          this.hover = undefined;
          this.updateVcb();
          this.showHandles();
          this.layer.setShapeHighlight?.(undefined);
          return false;
        }
        this.applyFillet();
        return true;
      }
      const hit = this.filletTargetAt(point);
      if (hit.vertex) {
        this.beginFillet(hit.vertex.target);
        return true;
      }
      if (hit.edge) {
        this.openFilletEdgeTarget(hit.edge, point);
        return true;
      }
      this.filletEdgeHover = undefined;
      this.focusVertexHover = undefined;
      this.hover = undefined;
      this.showHandles();
      this.layer.setShapeHighlight?.(undefined);
      return false;
    }
    if (this.state === 'drag') {
      if (this.merge && this.target) {
        const t = this.target;
        this.cancelDrag();
        this.state = 'pick';
        this.remove(t, true);
        this.refresh();
        return true;
      }
      // Причина уже в панели ввода — не дублируем в строке состояния
      if (this.problem) { this.updateVcb(); return true; }
      this.apply(this.offset);
      return true;
    }
    if (this.state !== 'pick') return false;
    // Ручка ширины марша — поверх вершин и стороны полигона под ней
    const wide = this.widthAt(point);
    if (wide) { this.picked.clear(); this.beginDrag(wide.target); return true; }
    // У верхнего конца ребра — ручка верха стен, а не вершина
    const eave = this.eaveAt(point);
    // Курсор прямо на ручке крыши — она важнее вершины, чьё ребро стены проходит рядом на экране
    const roof = eave ? undefined : this.roofAt(point);
    const v = eave || roof?.onPoint ? undefined : this.vertexAt(point);
    if (v && shift) {
      const k = vertKey(v.target);
      // Вне плана этажа выбор — в пределах одной части: вершина другой начинает выбор заново
      if (!this.multiObject?.() && v.target.key !== this.pickedKey) this.picked.clear();
      if (this.picked.has(k)) this.picked.delete(k); else this.picked.set(k, { key: v.target.key, poly: v.target.poly, ring: v.target.ring, i: v.target.i });
      this.redraw();
      this.updateVcb();
      return true;
    }
    const edge = eave || v || roof ? undefined : this.edgeAt(point);
    const hit = eave ?? v ?? roof ?? edge;
    if (!hit) { this.picked.clear(); this.updateVcb(); return false; }
    const t = hit.target;
    // Захват одной из выбранных — едут все выбранные; иначе выбор сбрасывается
    if (v && this.picked.size > 1 && this.picked.has(vertKey(t))) t.also = [...this.picked.values()].filter((p) => vertKey(p) !== vertKey(t));
    else this.picked.clear();
    if (t.insert !== undefined) {
      // Новая вершина — сразу ровно на стороне; дальше её можно отвести, как обычную (Esc оставит на стороне)
      if (!this.commit(t, new THREE.Vector3())) return true;
      // Отложенная от вершины точка — вершина встаёт ровно в неё, без перетаскивания
      if (edge?.snap?.kind === 'tracked') { this.onTracked?.(); this.refresh(); return true; }
      this.beginDrag({ key: t.key, poly: t.poly, ring: t.ring, i: t.i + 1, from: t.from }, true);
      return true;
    }
    this.beginDrag(t);
    return true;
  }

  /** inserted — вершина только что вставлена на сторону: её середина в исходном виде — тоже привязка. */
  private beginDrag(t: ShapeTarget, inserted = false) {
    // Вершина основания — только в плане: за что бы её ни взяли (ребро стены на любой высоте), движение — в плоскости
    // основания, где маркеры
    const base = !t.roof && !t.eave && !t.width ? this.walls(t.key)?.min : undefined;
    if (base !== undefined) t.from = t.from.clone().setZ(base + (this.groundZ?.(t.from.x, t.from.y) ?? 0));
    // Где луч курсора в момент захвата пересёк плоскость основания: сдвиг — от неё (иначе вершина, взятая за ребро
    // стены выше основания, прыгнула бы под курсор на земле)
    const ray = this.lastPoint && this.layer.focusRay(this.lastPoint);
    this.grabBase = (ray && ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -t.from.z), new THREE.Vector3())) || t.from.clone();
    const hit = { target: t };
    this.target = hit.target;
    this.origin.clear();
    this.extraSnaps = [];
    // Вершины «also» в той же точке — один общий узел (контур этажа, помещение и стена на нём): не перенос нескольких
    const at0 = (v: ShapeVert) => { const p = this.layer.focusPolygons(v.key)?.[v.poly]; return (v.ring ? p?.inners[v.ring - 1] : p?.outer)?.[v.i]; };
    const a0 = at0(t);
    const oneNode = !!a0 && (t.also ?? []).every((v) => { const b = at0(v); return !!b && Math.abs(b[0] - a0[0]) < 1e-6 && Math.abs(b[1] - a0[1]) < 1e-6; });
    if (t.insert === undefined && !t.roof && !t.eave && !t.width) for (const v of [t, ...(t.also ?? [])]) {
      const p = this.layer.focusPolygons(v.key)?.[v.poly], ring = v.ring ? p?.inners[v.ring - 1] : p?.outer, at = ring?.[v.i];
      if (!ring || !at) continue;
      this.origin.set(vertKey(v), at);
      const n = ring.length, prev = ring[(v.i - 1 + n) % n], next = ring[(v.i + 1) % n];
      const mid = (a: [number, number], b: [number, number]) => new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, t.from.z);
      const label = tr('Середина исходной стороны');
      if (!this.isOpen?.(v.key) || v.i > 0) this.extraSnaps.push({ kind: 'midpoint', key: v.key, p: mid(at, prev), label });
      if (!this.isOpen?.(v.key) || v.i + 1 < n) this.extraSnaps.push({ kind: 'midpoint', key: v.key, p: mid(at, next), label });
      if (inserted) this.extraSnaps.push({ kind: 'midpoint', key: v.key, p: mid(prev, next), label });
      // Пересечение продолжений соседних сторон (AB и ED для вершины C): угол встаёт в створ примыкающих стен
      const open = this.isOpen?.(v.key);
      if (!inserted && (!t.also?.length || oneNode) && (!open || (v.i >= 2 && v.i + 2 < n))) {
        const corner = sidesMeet(ring[(v.i - 2 + n) % n], prev, ring[(v.i + 2) % n], next);
        if (corner) this.extraSnaps.push({ kind: 'corner', key: v.key, p: new THREE.Vector3(corner[0], corner[1], t.from.z) });
      }
    }
    const note = t.roof || t.eave ? this.levelLock?.(t) : undefined;
    this.step = note ? LEVEL_HEIGHT : undefined;
    const units = note ? tr('в этажах') : tr('в метрах');
    this.offset.set(0, 0, 0);
    this.dir = this.locked = undefined;
    this.typed = '';
    this.problem = undefined;
    this.state = 'drag';
    this.showArcButtons();
    // Оси, по которым ручка не ходит, — серые: у вершин основания — вертикаль, у верха стен и крыши — горизонтали
    this.layer.setMoveGuide({ from: hit.target.from, gizmoScale: 0.375, free: base !== undefined || t.width ? PLAN : VERTICAL });
    this.updateVcb();
    if (t.width) { this.say(this.widthHandles?.(t.key)?.passage
      ? tr('Ведите курсор поперёк проезда: обе стороны арки расходятся симметрично от оси пути, Alt — двигается одна сторона. Клик — применить, число + Enter — ширина в метрах (тег width), Esc — отмена.')
      : tr('Ведите курсор поперёк марша: обе стороны полигона расходятся симметрично. Клик — применить, число + Enter — ширина в метрах, Esc — отмена.')); return; }
    this.say((hit.target.roof
      ? tr('Ведите курсор вверх или вниз: верх стен стоит, меняется высота крыши. Клик — применить, число + Enter — сдвиг {units}, Esc — отмена.', { units })
      : hit.target.eave
      ? tr('Ведите курсор вверх или вниз: меняется высота стен, крыша едет целиком. Клик — применить, число + Enter — сдвиг {units}, Esc — отмена.', { units })
      : tr('Ведите курсор: вершина едет в плане, прилипает к осям здания и сторонам у вершины. Клик — применить, число + Enter — сдвиг в метрах, Esc — отмена.'))
      + (note ? ' ' + note : ''));
  }

  move(point: [number, number]) {
    this.lastPoint = point;
    if (this.arc) {
      if (this.filletMode && this.arcFinished()) this.updateFilletHover(point);
      else this.moveArc(point);
      return;
    }
    if (this.filletMode) {
      const f = this.fillet;
      if (f && (!f.applied || f.adjusting)) { this.moveFillet(point); return; }
      if (f && f.applied && f.draft) return;
      this.updateFilletHover(point);
      return;
    }
    if (this.state === 'pick') {
      const h = this.hoverAt(point);
      if (h?.index !== this.hover?.index || h?.roof !== this.hover?.roof || h?.eave !== this.hover?.eave || h?.width !== this.hover?.width || !samePoint(h?.point, this.hover?.point)) { this.hover = h; this.showHandles(); }
      return;
    }
    const t = this.target;
    if (this.state !== 'drag' || !t) return;
    if (t.roof || t.eave) { this.moveVertical(point, t); return; }
    if (t.width) { this.moveWidth(point, t); return; }
    const ray = this.layer.focusRay(point);
    const dirs = this.dirs(t);
    if (!ray) return;
    const near = t.insert === undefined && !t.also?.length ? this.neighbourAt(point, t) : undefined;
    this.merge = !!near;
    const prev = this.snap;
    this.snap = near ? undefined : this.layer.snapAt(point, undefined, undefined, { from: t.from, skip: this.snapSkip(t), extra: this.extraSnaps });
    // Привязка на прежнем месте — та же цель (сама вершина стоит там же; подпись — от цели, а не «Вершина»)
    if (this.snap && prev && this.snap.local.distanceToSquared(prev.local) < 1e-6) this.snap = { ...prev, point: this.snap.point };
    let dir = this.locked;
    const offset = new THREE.Vector3();
    if (near) {
      offset.set(near[0] - t.from.x, near[1] - t.from.y, 0);
      dir = undefined;
    } else if (this.snap) {
      offset.subVectors(this.snap.local, t.from).setZ(0);
      // Скаляр — до copy: аргумент вычисляется после того, как copy уже затёр offset
      if (dir) { const along = offset.dot(dir.v); offset.copy(dir.v).multiplyScalar(along); }
    } else if (this.nearGrab(point)) {
      // Курсор у точки захвата — вершина стоит (повторный клик на месте её не сдвигает)
    } else {
      dir ??= this.inferDir(point, this.grabBase, dirs);
      if (dir) offset.copy(dir.v).multiplyScalar(closestOnLine(ray, this.grabBase, dir.v));
      else {
        const hit = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -t.from.z), new THREE.Vector3());
        if (hit) offset.subVectors(hit, this.grabBase).setZ(0);
      }
    }
    this.dir = dir;
    if (this.shiftLock && !this.locked && dir) this.locked = dir;
    this.offset.copy(offset);
    this.problem = this.preview(t, offset);
    if (this.merge) this.problem = undefined; // совпадение с соседней здесь и есть слияние
    this.showHandles();
    this.guide();
    this.updateVcb();
  }

  /** true — клавиша обработана инструментом. */
  key(e: KeyboardEvent): boolean {
    if (!this.active) return false;
    if (this.arc) {
      if (e.key === 'Shift') { this.setArcSemicircle(e.type !== 'keyup'); return true; }
      if (e.type === 'keyup') return false;
      if (e.key === 'Enter') { this.applyArc(); return true; }
      if (isGlueKey(e)) { this.setGlue(!this.glue); return true; }
      if (e.key === 'Escape') { this.cancelArc(); return true; }
      return e.key === 'Delete' || e.key === 'Backspace';
    }
    if (this.filletMode) {
      if (e.type === 'keyup') return false;
      if (isGlueKey(e)) { this.setGlue(!this.glue); return true; }
      if (e.key === 'Escape') {
        if (this.fillet) this.cancelFillet(); else this.stop();
        return true;
      }
      if (this.fillet) {
        if (e.key === 'Enter') { this.applyFillet(); return true; }
        if (e.key === 'Delete' || e.key === 'Backspace') return true;
      }
      return false;
    }
    if (e.type === 'keyup') {
      if (e.key === 'Shift' && this.state === 'drag') { this.shiftLock = false; this.locked = undefined; this.refresh(); return true; }
      if (e.key === 'Alt' && this.state === 'drag' && this.target?.width) { this.target.oneSide = false; if (this.lastPoint) this.move(this.lastPoint); return true; }
      return false;
    }
    if (e.key === 'Escape') {
      if (this.state === 'drag') { this.cancelDrag(); this.state = 'pick'; this.refresh(); }
      else if (this.picked.size) { this.picked.clear(); this.redraw(); this.updateVcb(); }
      else this.stop();
      return true;
    }
    if (isGlueKey(e)) { this.setGlue(!this.glue); return true; }
    // Del (на Mac — Backspace) — удалить вершину под курсором или выбранные; посреди сдвига — захваченную
    // (Backspace там сначала стирает набранное число, а когда его нет — удаляет вершину)
    if (e.key === 'Delete' || (e.key === 'Backspace' && (this.state === 'pick' || !this.typed))) {
      const [first, ...rest] = this.state === 'pick' ? [...this.picked.values()] : [];
      const t = this.state === 'drag' ? this.target
        : first ? { ...first, from: new THREE.Vector3(), also: rest }
        : this.lastPoint && !this.eaveAt(this.lastPoint) ? this.vertexAt(this.lastPoint)?.target : undefined;
      this.picked.clear();
      if (!t || t.insert !== undefined || t.roof || t.eave || t.width) { this.showHandles(); return true; }
      if (this.state === 'drag') { this.cancelDrag(); this.state = 'pick'; }
      this.remove(t, false);
      this.refresh();
      return true;
    }
    if (this.state !== 'drag') return false;
    // Alt у ручки ширины — сдвиг одной стороны (ось марша смещается следом)
    if (e.key === 'Alt' && this.target?.width) {
      e.preventDefault();
      if (!e.repeat) { this.target.oneSide = true; if (this.lastPoint) this.move(this.lastPoint); }
      return true;
    }
    if (e.key === 'Shift') {
      if (e.repeat) return true;
      this.shiftLock = true;
      if (this.dir) this.locked = this.dir;
      this.refresh();
      return true;
    }
    if (/^[\d.,-]$/.test(e.key)) { this.typed += e.key === ',' ? '.' : e.key; this.updateVcb(); return true; }
    if (e.key === 'Backspace') { this.typed = this.typed.slice(0, -1); this.updateVcb(); return true; }
    if (e.key === 'Enter') {
      const dist = this.step ? Number(this.typed) : fromInputUnit(Number(this.typed));
      if (!this.typed || !Number.isFinite(dist) || !this.target) return true;
      // Крыша — число со знаком по вертикали
      // В этажах — число этажей
      if (this.target.roof || this.target.eave) { this.apply(new THREE.Vector3(0, 0, this.clampVertical(this.target, this.step ? dist * this.step : dist))); return true; }
      // Ширина марша — число: новая ширина полотна, м
      if (this.target.width) {
        const h = this.widthHandles?.(this.target.key);
        if (!h || dist < MIN_FLIGHT_WIDTH) return true;
        this.apply(h.dir.clone().multiplyScalar(this.target.width * (dist - h.width) / (this.target.oneSide ? 1 : 2)));
        return true;
      }
      // Направление — прилипшее (в сторону курсора) или текущее направление движения
      let v: THREE.Vector3;
      if (this.dir) v = this.dir.v.clone().multiplyScalar(this.offset.dot(this.dir.v) < 0 ? -1 : 1);
      else if (this.offset.lengthSq() > 1e-6) v = this.offset.clone().normalize();
      else return true;
      const offset = v.multiplyScalar(dist);
      const problem = this.preview(this.target, offset);
      if (problem) { this.problem = problem; this.typed = ''; this.updateVcb(); return true; }
      this.apply(offset);
      return true;
    }
    return false;
  }

  private apply(offset: THREE.Vector3) {
    const t = this.target!;
    this.cancelDrag();
    this.state = 'pick';
    this.picked.clear();
    // Новая вершина вставляется и без сдвига
    if (offset.lengthSq() > 1e-8 || t.insert !== undefined) this.commit(t, offset.clone());
    this.refresh();
  }

  private cancelDrag() {
    if (this.state === 'drag' && this.target) this.preview(this.target, undefined);
    this.layer.setMoveGuide(undefined);
    this.target = undefined;
    this.snap = undefined;
    this.typed = '';
    this.problem = undefined;
    this.shiftLock = false;
    this.locked = this.dir = undefined;
    this.linked = 0;
    this.merge = false;
  }

  /** Перерисовать маркеры (камера повернулась — заслонённость поменялась). */
  redraw() {
    if (!this.active) return;
    if (this.filletMode && !this.arc) {
      const f = this.fillet;
      if (f) {
        if (f.applied && !f.draft) {
          if (this.filletEdgeHover) this.updateFilletHoverHighlight();
          else this.updateFilletHighlight(f);
          this.showHandles();
        } else {
          this.showFilletMarkers(f.points);
          this.updateFilletHighlight(f);
        }
      } else {
        if (this.filletEdgeHover) this.updateFilletHoverHighlight();
        else this.layer.setShapeHighlight?.(undefined);
        this.showHandles();
      }
      return;
    }
    this.showHandles();
    this.showArcButtons();
    if (this.filletMode && this.arc && this.arcFinished()) {
      if (this.filletEdgeHover) this.updateFilletHoverHighlight();
      else this.updateRoundHighlight();
      return;
    }
    if (this.arcDraft && this.arc) this.showArcMarkers(this.arcPoints(this.arc));
    this.updateRoundHighlight();
  }

  /**
   * Привязки во время сдвига вершин: ко всему, в том числе к самой части, кроме едущих вершин и рёбер у них
   * (в превью они уже на новом месте — вершина прилипала бы сама к себе) и центра самой части (он едет вместе с ней).
   */
  private snapSkip(t: ShapeTarget): SnapOpts['skip'] {
    const at = [...this.origin.values()].map(([x, y]) => [x + this.offset.x, y + this.offset.y]);
    // Точка, к которой прилипли в прошлый раз: вершина теперь стоит в ней же — не отбрасывать, иначе привязка мигает
    const kept = this.snap?.local;
    const own = new Set([t, ...(t.also ?? [])].map((v) => v.key));
    return (p, key, kind) => (own.has(key) && (kind === 'center' || kind === 'shape'))
      || (at.some(([x, y]) => Math.abs(p.x - x) < 1e-2 && Math.abs(p.y - y) < 1e-2)
        && !(kind !== 'edge' && kept && p.distanceToSquared(kept) < 1e-6));
  }

  /** Ручка крыши или верха стен: только по вертикали (по лучу курсора или к высоте точки другого объекта). */
  private moveVertical(point: [number, number], t: ShapeTarget) {
    const ray = this.layer.focusRay(point);
    if (!ray) return;
    const moving = this.moving();
    this.snap = this.layer.snapAt(point, (k) => !moving.has(k), undefined, { noEdge: true });
    const dz = this.snap ? this.snap.local.z - t.from.z : closestOnLine(ray, t.from, new THREE.Vector3(0, 0, 1));
    this.offset.set(0, 0, this.clampVertical(t, dz));
    this.problem = this.preview(t, this.offset);
    this.showHandles();
    this.layer.setMoveGuide({ from: t.from, to: t.from.clone().add(this.offset), axis: 2, gizmoScale: 0.375, free: VERTICAL });
    this.updateVcb();
  }

  /** Ручка ширины марша: только поперёк оси (по лучу курсора к прямой через ручку), не уже MIN_FLIGHT_WIDTH. */
  private moveWidth(point: [number, number], t: ShapeTarget) {
    const ray = this.layer.focusRay(point), h = this.widthHandles?.(t.key);
    if (!ray || !h) return;
    const v = h.dir.clone().multiplyScalar(t.width!);
    // Привязка к точке другого объекта: сторона встаёт на её проекцию поперёк оси (вдоль оси ручка не уходит)
    const own = new Set(h.own);
    this.snap = this.layer.snapAt(point, (k) => !own.has(k), undefined, { from: t.from });
    const raw = this.snap ? this.snap.local.clone().sub(t.from).setZ(0).dot(v) : closestOnLine(ray, t.from, v);
    const d = Math.max((MIN_FLIGHT_WIDTH - h.width) / (t.oneSide ? 1 : 2), raw);
    this.offset.copy(v).multiplyScalar(d);
    this.problem = this.preview(t, this.offset);
    this.showHandles();
    this.layer.setMoveGuide({ from: t.from, to: t.from.clone().add(this.offset), gizmoScale: 0.375, free: PLAN });
    this.updateVcb();
  }

  /** Ширина марша после сдвига ручки на offset (обе стороны симметрично). */
  private widthAfter(t: ShapeTarget, h: WidthHandles): number {
    return h.width + (t.oneSide ? 1 : 2) * this.offset.dot(h.dir) * t.width!;
  }

  /** Ручки ширины всех выделенных объектов — по порядку; захваченная пара — на новых местах. */
  private allWidths(): { key: string; side: -1 | 1; p: THREE.Vector3 }[] {
    return this.selected().flatMap((key) => {
      const h = this.widthHandles?.(key);
      if (!h) return [];
      const t = this.state === 'drag' && this.target?.width && this.target.key === key ? this.target : undefined;
      const ext = t ? this.offset.dot(h.dir) * t.width! : 0;
      // Одна сторона (Alt) — вторая ручка стоит
      const ea = t?.oneSide && t.width !== -1 ? 0 : ext, eb = t?.oneSide && t.width !== 1 ? 0 : ext;
      return [{ key, side: -1 as const, p: h.a.clone().addScaledVector(h.dir, -ea) }, { key, side: 1 as const, p: h.b.clone().addScaledVector(h.dir, eb) }];
    });
  }

  private widthAt(point: [number, number]): { target: ShapeTarget; index: number } | undefined {
    const pts = this.allWidths();
    let best: { index: number; d: number } | undefined;
    pts.forEach(({ p }, i) => {
      const q = this.layer.focusProject(p);
      const d = q ? Math.hypot(q[0] - point[0], q[1] - point[1]) : Infinity;
      if (d <= GRAB_PX && (!best || d < best.d)) best = { index: i, d };
    });
    const w = best && pts[best.index];
    return best && w ? { target: { key: w.key, poly: 0, ring: 0, i: 0, width: w.side, from: w.p.clone() }, index: best.index } : undefined;
  }

  /** Крыша не ниже MIN_ROOF_HEIGHT, стены не ниже MIN_WALL_HEIGHT; в этажах — целыми этажами. */
  private clampVertical(t: ShapeTarget, dz: number): number {
    const w = this.walls(t.key);
    if (!w) return dz;
    const lower = t.roof ? MIN_ROOF_HEIGHT - w.roof : w.min + MIN_WALL_HEIGHT - w.top;
    if (!this.step) return Math.max(dz, lower);
    return Math.max(Math.round(dz / this.step), Math.ceil(lower / this.step - 1e-6)) * this.step;
  }

  /** Ручки верха стен: вершины по верху стены; у плоского контура без высоты — нет. */
  private eavePoints(key: string): THREE.Vector3[] {
    const polys = this.layer.focusPolygons(key);
    const w = this.walls(key);
    if (!polys || !w || w.top - w.min < MIN_WALL_HEIGHT) return [];
    const z = w.top + (this.state === 'drag' && this.target?.eave ? this.offset.z : 0);
    return polys.flatMap((p) => [p.outer, ...p.inners].flatMap((r) => r.map(([x, y]) => new THREE.Vector3(x, y, z))));
  }

  /** Ручки верха стен всех выделенных частей — по порядку. */
  private allEaves() { return this.selected().flatMap((key) => this.eavePoints(key).map((p) => ({ key, p }))); }

  private eaveAt(point: [number, number]): { target: ShapeTarget; index: number } | undefined {
    const pts = this.allEaves();
    let best: { index: number; d: number } | undefined;
    pts.forEach(({ p }, i) => {
      const q = this.layer.focusProject(p);
      const d = q ? Math.hypot(q[0] - point[0], q[1] - point[1]) : Infinity;
      if (d <= GRAB_PX && (!best || d < best.d)) best = { index: i, d };
    });
    const e = best && pts[best.index];
    return best && e ? { target: { key: e.key, poly: 0, ring: 0, i: 0, eave: true, from: e.p.clone() }, index: best.index } : undefined;
  }

  /** Ручка крыши под курсором: верхняя точка крыши выделенной части или конёк между двумя такими точками. */
  private roofAt(point: [number, number]): { target: ShapeTarget; index: number; onPoint: boolean } | undefined {
    let found: { target: ShapeTarget; index: number; onPoint: boolean; d: number } | undefined;
    let base = 0; // номер первой ручки части в общем списке
    for (const key of this.selected()) {
      const pts = this.layer.focusRoofTop(key);
      const px = pts.map((p) => this.layer.focusProject(p));
      let best: { index: number; d: number; from: THREE.Vector3 } | undefined;
      px.forEach((q, i) => {
        if (!q) return;
        const d = Math.hypot(q[0] - point[0], q[1] - point[1]);
        if (d <= GRAB_PX && (!best || d < best.d)) best = { index: i, d, from: pts[i].clone() };
      });
      const onPoint = !!best;
      // Конёк — отрезок между двумя верхними точками: взять можно за любую его точку
      if (!best && pts.length === 2 && px[0] && px[1]) {
        const { d, s } = segDist(point, px[0], px[1]);
        if (d <= GRAB_PX) best = { index: s < 0.5 ? 0 : 1, d, from: pts[0].clone().lerp(pts[1], s) };
      }
      // Точная ручка важнее конька рядом, ближняя — дальней
      if (best && (!found || (onPoint && !found.onPoint) || (onPoint === found.onPoint && best.d < found.d))) {
        found = { target: { key, poly: 0, ring: 0, i: 0, roof: true, from: best.from }, index: base + best.index, onPoint, d: best.d };
      }
      base += pts.length;
    }
    return found && { target: found.target, index: found.index, onPoint: found.onPoint };
  }

  /** Курсор у точки захвата (на экране) — сдвига ещё нет. */
  private nearGrab(point: [number, number]): boolean {
    const s0 = this.layer.focusProject(this.grabBase);
    return !!s0 && Math.hypot(point[0] - s0[0], point[1] - s0[1]) < MIN_DRAG_PX;
  }

  /** Соседняя по кольцу вершина (вертикальное ребро стены на экране) у курсора — её место в плане. */
  private neighbourAt(point: [number, number], t: ShapeTarget): [number, number] | undefined {
    const p = this.layer.focusPolygons(t.key)?.[t.poly];
    const ring = p && (t.ring ? p.inners[t.ring - 1] : p.outer);
    const w = this.walls(t.key);
    // У треугольника внешнего кольца сливать нечего; внутреннее при слиянии удаляется целиком
    if (this.isOpen?.(t.key)) return;
    if (!ring || (ring.length <= 3 && !t.ring) || !w) return;
    for (const k of [t.i - 1, t.i + 1]) {
      if (this.isOpen?.(t.key) && (k < 0 || k >= ring.length)) continue;
      const [x, y] = ring[(k + ring.length) % ring.length];
      const g = this.groundZ?.(x, y) ?? 0;
      const a = this.layer.focusProject(new THREE.Vector3(x, y, w.min + g));
      const b = this.layer.focusProject(new THREE.Vector3(x, y, w.top + g));
      if (a && b && segDist(point, a, b).d <= GRAB_PX) return [x, y];
    }
  }

  /** Вершины выделенной части — у основания (верх стен у здания с крышей проходит посреди граней), захваченная — на новом месте. */
  private showHandles() {
    const keys = this.selected();
    if (this.arc && !(this.filletMode && this.arcFinished())) return;
    if (this.fillet && !(this.fillet.applied && !this.fillet.draft)) return;
    if (!keys.length) {
      if (this.filletMode && this.focusVertexHover) this.layer.setHandles([this.focusVertexHover.from.clone()], [0]);
      else this.layer.setHandles(undefined);
      return;
    }
    const dimKeys = this.filletMode ? this.intermediateArcVertexKeys(keys) : undefined;
    const pts: THREE.Vector3[] = [];
    const active: number[] = [];
    const dim: number[] = [];
    const t = this.state === 'drag' ? this.target : undefined;
    // Едущие вершины: захваченная и выбранные вместе с ней — на новых местах
    const moving = new Set(t && t.insert === undefined && !t.roof && !t.width ? [t, ...(t.also ?? [])].map(vertKey) : []);
    for (const v of this.verts()) {
      const k = vertKey(v);
      if (dimKeys?.has(k)) dim.push(pts.length);
      const o = moving.has(k) ? this.origin.get(k) : undefined;
      if (o) {
        active.push(pts.length);
        const x = o[0] + this.offset.x, y = o[1] + this.offset.y;
        pts.push(new THREE.Vector3(x, y, v.z - (this.groundZ?.(v.x, v.y) ?? 0) + (this.groundZ?.(x, y) ?? 0)));
        continue;
      }
      if (this.picked.has(k) || (!t && this.hover?.index === pts.length)) active.push(pts.length);
      pts.push(new THREE.Vector3(v.x, v.y, v.z));
    }
    // Будущая новая вершина под курсором
    if (!t && this.hover?.point) { active.push(pts.length); pts.push(this.hover.point.clone()); }
    // Филе работает только с вершинами основания: ручки крыши и ширины не показываем
    if (this.filletMode) { this.layer.setHandles(pts, active, undefined, undefined, undefined, dim); return; }
    // Ручки крыши — по текущей (в том числе предварительной) геометрии; захваченная или под курсором — выделена
    const roofs = keys.flatMap((key) => this.layer.focusRoofTop(key).map((p) => ({ key, p })));
    const roof = roofs.map((r) => r.p);
    const own = <T extends { key: string; p: THREE.Vector3 }>(list: T[], key: string, p: THREE.Vector3) => {
      const i = nearest(list.filter((r) => r.key === key).map((r) => r.p), p);
      return i === undefined ? undefined : list.findIndex((r) => r.key === key) + i;
    };
    let roofActive = t?.roof ? own(roofs, t.key, t.from.clone().add(this.offset)) : !t ? this.hover?.roof : undefined;
    // Ручки ширины марша — цветом ручек крыши, после них
    const widths = this.allWidths();
    const widthActive = t?.width ? widths.findIndex((w) => w.key === t.key && w.side === t.width) : !t ? this.hover?.width : undefined;
    if (widthActive !== undefined && widthActive >= 0) roofActive = roof.length + widthActive;
    const eaves = this.allEaves();
    const eaveActive = t?.eave ? own(eaves, t.key, t.from) : !t ? this.hover?.eave : undefined;
    this.layer.setHandles(pts, active, { points: [...roof, ...widths.map((w) => w.p)], active: roofActive }, { points: eaves.map((e) => e.p), active: eaveActive });
  }

  private hoverAt(point: [number, number]): Hover | undefined {
    this.snap = undefined;
    const w = this.widthAt(point);
    if (w) return { width: w.index };
    const ev = this.eaveAt(point);
    if (ev) return { eave: ev.index };
    const r = this.roofAt(point);
    if (r?.onPoint) return { roof: r.index };
    const v = this.vertexAt(point);
    if (v) return { index: v.index };
    if (r) return { roof: r.index };
    const e = this.edgeAt(point);
    this.snap = e?.snap;
    return e ? { point: e.target.from } : undefined;
  }

  /**
   * Точка на стороне выделенной части под курсором: сторона — у основания (там же, где маркеры), точка — пересечение
   * луча курсора с горизонталью основания, спроецированное на сторону. Концы сторон — вершины, не тут.
   */
  private edgeAt(point: [number, number]): { target: ShapeTarget; snap?: SnapHit } | undefined {
    const ray = this.layer.focusRay(point);
    if (!ray) return;
    let best: { target: ShapeTarget; d: number } | undefined;
    for (const key of this.selected()) {
    const polys = this.layer.focusPolygons(key), w = this.walls(key);
    if (!polys || !w || this.noInsert?.(key)) continue;
    polys.forEach((p, poly) => [p.outer, ...p.inners].forEach((r, ring) => r.forEach(([ax, ay], i) => {
      if (this.isOpen?.(key) && i === r.length - 1) return;
      const [bx, by] = r[(i + 1) % r.length];
      const ga = this.groundZ?.(ax, ay) ?? 0, gb = this.groundZ?.(bx, by) ?? 0;
      for (const z of [w.min + (ga + gb) / 2]) {
        const a = this.layer.focusProject(new THREE.Vector3(ax, ay, w.min + ga));
        const b = this.layer.focusProject(new THREE.Vector3(bx, by, w.min + gb));
        if (!a || !b) continue;
        const { d } = segDist(point, a, b);
        if (d > EDGE_PX || (best && d >= best.d)) continue;
        const hit = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
        const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey;
        if (!hit || l2 < 1e-8) continue;
        const s = ((hit.x - ax) * ex + (hit.y - ay) * ey) / l2;
        if (s < EDGE_END || s > 1 - EDGE_END) continue;
        best = { target: { key, poly, ring, i, insert: s, from: new THREE.Vector3(ax + s * ex, ay + s * ey, w.min + ga + (gb - ga) * s) }, d };
      }
    })));
    }
    if (!best) return;
    const polys = this.layer.focusPolygons(best.target.key)!, w = this.walls(best.target.key)!;
    // Привязка, лежащая на этой стороне (её середина, чужая вершина на ней): новая вершина встанет точно в неё
    const b: { target: ShapeTarget; snap?: SnapHit } = best;
    const snap = this.layer.snapAt(point, undefined, undefined, { noEdge: true });
    const r = polys[b.target.poly], rr = b.target.ring ? r.inners[b.target.ring - 1] : r.outer;
    const [ax, ay] = rr[b.target.i], [bx, by] = rr[(b.target.i + 1) % rr.length];
    const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey;
    if (snap && l2 > 1e-8) {
      const s = ((snap.local.x - ax) * ex + (snap.local.y - ay) * ey) / l2;
      const off = Math.abs((snap.local.x - ax) * ey - (snap.local.y - ay) * ex) / Math.sqrt(l2);
      if (off < 0.05 && s > EDGE_END && s < 1 - EDGE_END) {
        b.target.insert = s;
        b.target.from.set(ax + s * ex, ay + s * ey, w.min + (this.groundZ?.(ax + s * ex, ay + s * ey) ?? 0));
        b.snap = snap;
      }
    }
    return b;
  }

  /** Вершина выделенной части под курсором: ближайшее на экране вертикальное ребро стены (низ — верх). */
  private vertexAt(point: [number, number], keys = this.selected()): { target: ShapeTarget; index: number; d: number } | undefined {
    let best: { target: ShapeTarget; index: number; d: number } | undefined;
    this.verts(keys).forEach(({ key, poly, ring, i, x, y, z, top }, n) => {
      const a = this.layer.focusProject(new THREE.Vector3(x, y, z));
      const b = this.layer.focusProject(new THREE.Vector3(x, y, top));
      if (!a || !b) return;
      const { d, s } = segDist(point, a, b);
      if (d > GRAB_PX || (best && d >= best.d)) return;
      best = { target: { key, poly, ring, i, from: new THREE.Vector3(x, y, z + s * (top - z)) }, index: n, d };
    });
    return best;
  }

  /** Оси здания и продолжения обеих сторон у захваченной вершины (у новой — сама сторона и перпендикуляр к ней). */
  private dirs(t: ShapeTarget): Dir[] {
    const out: Dir[] = [];
    const f = this.layer.focusAxes;
    if (f) {
      out.push({ v: new THREE.Vector3(f.x[0], f.x[1], 0), name: 'x', axis: 0 }, { v: new THREE.Vector3(f.y[0], f.y[1], 0), name: 'y', axis: 1 });
    }
    const p = this.layer.focusPolygons(t.key)?.[t.poly];
    const ring = p && (t.ring ? p.inners[t.ring - 1] : p.outer);
    if (!ring || ring.length < 2) return out;
    const add = (v: THREE.Vector3, name: string) => {
      if (v.lengthSq() < 1e-8) return;
      v.normalize();
      // По оси здания — уже есть
      if (!out.some((d) => Math.abs(d.v.dot(v)) > 0.9998)) out.push({ v, name });
    };
    if (t.insert !== undefined) {
      const [ax, ay] = ring[t.i], [bx, by] = ring[(t.i + 1) % ring.length];
      add(new THREE.Vector3(bx - ax, by - ay, 0), tr('вдоль стороны'));
      add(new THREE.Vector3(ay - by, bx - ax, 0), tr('перпендикуляр к стороне'));
      return out;
    }
    const [vx, vy] = this.origin.get(vertKey(t)) ?? ring[t.i];
    for (const k of [t.i - 1, t.i + 1]) {
      if (this.isOpen?.(t.key) && (k < 0 || k >= ring.length)) continue;
      const [x, y] = ring[(k + ring.length) % ring.length];
      add(new THREE.Vector3(vx - x, vy - y, 0), tr('вдоль стороны'));
    }
    // Перпендикуляры к сторонам — чтобы отвести вершину (в том числе только что вставленную) поперёк стороны
    for (const k of [t.i - 1, t.i + 1]) {
      if (this.isOpen?.(t.key) && (k < 0 || k >= ring.length)) continue;
      const [x, y] = ring[(k + ring.length) % ring.length];
      add(new THREE.Vector3(y - vy, vx - x, 0), tr('перпендикуляр к стороне'));
    }
    return out;
  }

  /** Направление, вдоль которого (на экране) идёт курсор от точки захвата, с допуском AXIS_SNAP_DEG. */
  private inferDir(point: [number, number], from: THREE.Vector3, dirs: Dir[]): Dir | undefined {
    const s0 = this.layer.focusProject(from);
    if (!s0) return;
    const cx = point[0] - s0[0], cy = point[1] - s0[1];
    const len = Math.hypot(cx, cy);
    if (len < MIN_DRAG_PX) return;
    let best: { d: Dir; angle: number } | undefined;
    for (const d of dirs) {
      const s1 = this.layer.focusProject(from.clone().addScaledVector(d.v, 5));
      if (!s1) continue;
      const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
      const l = Math.hypot(dx, dy);
      if (l < 1) continue; // направление смотрит в камеру
      const angle = Math.acos(Math.min(1, Math.abs((cx * dx + cy * dy) / (len * l)))) * 180 / Math.PI;
      if (!best || angle < best.angle) best = { d, angle };
    }
    return best && best.angle < AXIS_SNAP_DEG ? best.d : undefined;
  }

  private guide() {
    const t = this.target;
    if (!t) return;
    const to = t.from.clone().add(this.offset);
    const d = this.locked ?? this.dir;
    // Сторона у вершины — своя ось x по ней (цвет оси x)
    const axes = d && d.axis === undefined ? { x: [d.v.x, d.v.y] as Pt, y: [-d.v.y, d.v.x] as Pt } : undefined;
    const axis = d ? (d.axis ?? 0) : undefined;
    this.layer.setMoveGuide({ from: t.from, to, axis, locked: this.locked ? axis : undefined, axes, gizmoScale: 0.375, free: PLAN });
  }

  private arcRing({ key, poly, ring }: ShapeVert): Pt[] | undefined {
    const p = this.layer.focusPolygons(key)?.[poly];
    return ring ? p?.inners[ring - 1] : p?.outer;
  }

  private selectedArc(): { edge: ShapeArc; sagitta: number } | undefined {
    const first = this.picked.values().next().value;
    if (!first || !this.arcEnabled?.(first.key)) return;
    const ring = this.arcRing(first);
    if (!ring || [...this.picked.values()].some((v) => v.key !== first.key || v.poly !== first.poly || v.ring !== first.ring || v.i >= ring.length)) return;
    const indices = new Set([...this.picked.values()].map((v) => v.i));
    const i = arcChainStart(indices, ring.length);
    if (i === undefined) return;
    const chain = Array.from({ length: indices.size }, (_, k) => ring[(i + k) % ring.length]);
    const sagitta = detectArc(chain);
    if (sagitta !== undefined) return { edge: { ...first, i, chain }, sagitta };
  }

  private arcPoint(key: string, [x, y]: Pt): THREE.Vector3 {
    return new THREE.Vector3(x, y, (this.walls(key)?.min ?? 0) + (this.groundZ?.(x, y) ?? 0));
  }

  private updateArcVisibility() {
    if (this.arcPointer) return;
    const pointer = this.arcHover;
    for (const { button, outline } of this.arcButtons) {
      button.hidden = !!outline && (!pointer || !outline.some((p, i) => i > 0 && segDist(pointer, outline[i - 1], p).d <= ARC_HANDLE_HOVER_PX));
    }
  }

  private showArcButtons() {
    if (this.filletMode && !this.arc) {
      for (const { button } of this.arcButtons) button.remove();
      this.arcButtons = [];
      this.hoveredRoundEdge = undefined;
      return;
    }
    if (this.arcPointer) {
      if (this.arc && this.arcPointer !== this.activeArcHandle) {
        for (const { button } of this.arcButtons) button.hidden = button !== this.arcPointer;
        this.arcPointer.style.opacity = '0';
      }
      return;
    }
    for (const { button } of this.arcButtons) button.remove();
    this.hoveredRoundEdge = undefined;
    this.arcButtons = [];
    if (this.arc) { this.positionArcHandle(); return; }
    if (this.state !== 'pick' || !this.arcEnabled) return;
    const keys = this.selected().filter((key) => this.arcEnabled?.(key));
    if (!keys.length) return;
    const canvas = this.container.getBoundingClientRect();
    const add = (edge: ShapeArc, mid: Pt, outline?: Pt[], sagitta = 0) => {
      const [x, y] = [mid[0], mid[1] + (edge.circle ? 0 : ARC_HANDLE_OFFSET_PX)];
      if (x < 12 || y < 12 || x > canvas.width - 12 || y > canvas.height - 12) return;
      const button = this.createArcHandle(edge, sagitta);
      button.style.left = `${x}px`;
      button.style.top = `${y}px`;
      this.arcButtons.push({ button, outline });
    };
    const match = this.selectedArc();
    if (match) {
      const mid = this.arcHandleLocation(match.edge, match.sagitta);
      const outline = match.edge.chain.map((p) => this.layer.focusProject(this.arcPoint(match.edge.key, p)));
      if (mid && outline.every((p): p is Pt => !!p)) add(match.edge, mid, outline, match.sagitta);
      this.updateArcVisibility();
      return;
    }
    for (const key of keys) {
      const polys = this.layer.focusPolygons(key) ?? [];
      polys.forEach((p, poly) => [p.outer, ...p.inners].forEach((r, ring) => {
        const projected = r.map((point) => this.layer.focusProject(this.arcPoint(key, point)));
        const curved = new Set<number>();
        const ringKey = `${key}:${poly}:${ring}`;
        const signature = r.join(';');
        let cached = this.ringArcs.get(ringKey);
        if (!cached || cached.signature !== signature) {
          const circle = detectCircle(r);
          cached = { signature, circle, arcs: circle ? [] : detectRingArcs(r) };
          this.ringArcs.set(ringKey, cached);
        }
        if (cached.circle) {
          if (ring) {
            const center = this.ringHandleLocation(key, cached.circle.center);
            if (center) add({ key, poly, ring, i: 0, chain: r, circle: cached.circle }, center, undefined, cached.circle.radius);
          }
          return;
        }
        for (const { start, chain, sagitta } of cached.arcs) {
          const edge = { key, poly, ring, i: start, chain };
          const mid = this.arcHandleLocation(edge, sagitta);
          const outline = chain.map((_, i) => projected[(start + i) % r.length]);
          if (!mid || !outline.every((p): p is Pt => !!p)) continue;
          if (outline.reduce((sum, p, i) => i ? sum + Math.hypot(p[0] - outline[i - 1][0], p[1] - outline[i - 1][1]) : 0, 0) < ARC_HANDLE_MIN_PX) continue;
          add(edge, mid, outline, sagitta);
          chain.slice(1).forEach((_, i) => curved.add((start + i) % r.length));
        }
        r.forEach((a, i) => {
          if (curved.has(i)) return;
          const j = (i + 1) % r.length;
          const b = r[j], from = projected[i], to = projected[j];
          if (!from || !to || Math.hypot(to[0] - from[0], to[1] - from[1]) < ARC_HANDLE_MIN_PX) return;
          const frame = arcFrame(a, b);
          if (frame.length < 0.1) return;
          const mid = this.layer.focusProject(this.arcPoint(key, frame.mid));
          if (mid) add({ key, poly, ring, i, chain: [a, b] }, mid, [from, to]);
        });
      }));
    }
    this.updateArcVisibility();
  }

  private createArcHandle(edge?: ShapeArc, sagitta = 0): HTMLButtonElement {
    if (!this.arcOverlay) {
      this.arcOverlay = document.createElement('div');
      this.arcOverlay.className = 'shape-arc-overlay';
      this.container.appendChild(this.arcOverlay);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'shape-arc-handle';
    const ring = edge?.circle;
    const icon = ring ? 'M6 12a6 6 0 1 0 12 0a6 6 0 1 0-12 0' : 'M5 15 Q12 6 19 15';
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">
      <path class="shape-arc-outline" d="${icon}"/>
      <path class="shape-arc-stroke" d="${icon}"/>
    </svg>`;
    button.title = ring ? tr('Переместить внутреннее кольцо')
      : edge?.chain.length === 2 ? tr('Вытянуть дугу') : tr('Изменить изгиб дуги');
    button.setAttribute('aria-label', button.title);
    if (edge) {
      button.addEventListener('pointerenter', () => {
        this.hoveredRoundEdge = edge;
        this.updateRoundHighlight();
      });
      button.addEventListener('pointerleave', () => {
        if (this.hoveredRoundEdge === edge) this.hoveredRoundEdge = undefined;
        this.updateRoundHighlight();
      });
    }
    if (ring) {
      button.classList.add('shape-ring-handle');
      for (const type of ['pointerdown', 'mousedown', 'dblclick']) button.addEventListener(type, (e) => e.stopPropagation());
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const target = this.arc?.edge ?? edge;
        this.moveInnerRing?.(target, this.arcPoint(target.key, ring.center));
      });
      this.arcOverlay.appendChild(button);
      return button;
    }

    const position = (event: MouseEvent): Pt => {
      const ref = this.container.getBoundingClientRect();
      return [event.clientX - ref.left, event.clientY - ref.top];
    };
    const resume = (point: Pt) => {
      if (!this.arc) return;
      if (document.activeElement instanceof HTMLElement && this.options.bar.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      const offset = this.arcCursorOffset(this.arc.edge, point);
      this.arc.grab = offset === undefined ? undefined : offset - this.arc.sagitta;
      this.arc.locked = false;
    };
    let start: Pt | undefined;
    let dragged = false;
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      start = position(event);
      dragged = false;
      this.arcPointer = button;
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener('pointermove', (event) => {
      if (!start) return;
      const point = position(event);
      if (!dragged) {
        if (Math.hypot(point[0] - start[0], point[1] - start[1]) < MIN_DRAG_PX) return;
        dragged = true;
        if (edge) this.beginArc(edge, sagitta, start);
        else resume(start);
      }
      this.moveArc(point, event.shiftKey);
    });
    const finishPointer = () => {
      start = undefined;
      if (this.arcPointer !== button) return;
      this.arcPointer = undefined;
      if (dragged) this.lockArc();
      // Keep the pointer target through the click following pointerup.
      setTimeout(() => this.showArcButtons(), 0);
    };
    button.addEventListener('pointerup', finishPointer);
    button.addEventListener('pointercancel', finishPointer);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (dragged) return;
      const point = event.detail ? position(event) : undefined;
      if (edge && !this.arc) this.beginArc(edge, sagitta, point);
      else if (!edge && this.arc) {
        if (!this.arc.locked || this.arcDraft) {
          this.setArcSemicircle(event.shiftKey);
          this.applyArc();
          return;
        }
        if (point) resume(point);
        else { this.arc.grab = undefined; this.arc.locked = false; }
      }
      this.setArcSemicircle(event.shiftKey);
    });
    this.arcOverlay.appendChild(button);
    return button;
  }

  private arcHandleLocation({ chain, key }: ShapeArc, sagitta: number): Pt | undefined {
    const frame = arcFrame(chain[0], chain[chain.length - 1]);
    return this.layer.focusProject(this.arcPoint(key, [frame.mid[0] - frame.y * sagitta, frame.mid[1] + frame.x * sagitta]));
  }

  private ringHandleLocation(key: string, center: Pt): Pt | undefined {
    return this.layer.focusProject(this.arcPoint(key, center));
  }

  private positionArcHandle() {
    const arc = this.arc;
    if (!arc || (arc.edge.circle && arc.edge.ring === 0)) return;
    const circle = arc.edge.circle;
    const p = circle ? this.ringHandleLocation(arc.edge.key, circle.center)
      : this.arcHandleLocation(arc.edge, this.arcSagitta(arc));
    if (!p) {
      if (this.activeArcHandle) this.activeArcHandle.hidden = true;
      return;
    }
    const button = this.activeArcHandle ??= this.createArcHandle(circle ? arc.edge : undefined);
    button.hidden = false;
    button.style.left = `${p[0]}px`;
    button.style.top = `${p[1] + (circle ? 0 : ARC_HANDLE_OFFSET_PX)}px`;
  }

  private updateRoundHighlight() {
    if (this.filletMode && !this.arc) return;
    const arc = this.arc;
    const edge = arc?.edge ?? this.hoveredRoundEdge;
    if (!edge) { this.layer.setShapeHighlight?.(undefined); return; }
    const points = arc && this.arcDraft ? this.arcPoints(arc) : edge.chain;
    this.layer.setShapeHighlight?.(points.map((p) => this.arcPoint(edge.key, p)), !!edge.circle);
  }

  private arcCursorOffset(edge: ShapeArc, point: Pt): number | undefined {
    const frame = arcFrame(edge.chain[0], edge.chain[edge.chain.length - 1]);
    const mid = this.arcPoint(edge.key, frame.mid);
    const ray = this.layer.focusRay(point);
    const hit = ray?.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -mid.z), new THREE.Vector3());
    if (hit) return -(hit.x - mid.x) * frame.y + (hit.y - mid.y) * frame.x;
  }

  private beginArc(edge: ShapeArc, sagitta: number, point?: Pt) {
    const offset = point && this.arcCursorOffset(edge, point);
    const count = edge.circle ? edge.chain.length : edge.chain.length > 2 ? edge.chain.length - 2 : undefined;
    this.arc = { edge, sagitta, count, grab: offset === undefined ? undefined : offset - sagitta, locked: !point,
      saved: edge.circle ? { sagitta, count: edge.chain.length } : undefined };
    this.snap = undefined;
    this.showArcButtons();
    this.showRoundFields(this.arcCount(this.arc), edge.circle ? sagitta : undefined);
    this.updateRoundHighlight();
    this.updateVcb();
    if (edge.circle) this.say(tr('Окружность: задайте радиус и число вершин. Применить или Enter — сохранить, Esc — выйти.'));
    this.queueArcPreview();
  }

  private showRoundFields(count: number, radius?: number) {
    if (!this.arcField) this.createArcField();
    const circle = radius !== undefined;
    this.arcField!.hidden = false;
    this.arcCountLabel!.textContent = circle ? tr('Число вершин') : tr('Промежуточные вершины');
    this.arcInput!.min = String(circle ? MIN_CIRCLE_VERTICES : 1);
    this.arcInput!.max = String(circle ? MAX_CIRCLE_VERTICES : MAX_ARC_VERTICES);
    this.arcInput!.defaultValue = this.arcInput!.value = String(count);
    this.radiusField!.hidden = !circle;
    this.angleField!.hidden = circle;
    if (circle) this.radiusInput!.defaultValue = this.radiusInput!.value = showLength(radius);
    else this.syncAngleField();
    this.arcApply!.hidden = false;
    this.options.sync();
  }

  private beginCircleInput(input: HTMLInputElement) {
    if (this.arc || !this.circleTarget) return;
    const value = input.value;
    this.beginArc(this.circleTarget, this.circleTarget.circle.radius);
    input.value = value;
  }

  private hideRoundFields() {
    this.circleTarget = undefined;
    if (this.arcField) this.arcField.hidden = true;
    if (this.arcApply) this.arcApply.hidden = true;
    if (this.radiusField) this.radiusField.hidden = true;
    if (this.angleField) this.angleField.hidden = true;
    if (this.arcField) this.options.sync();
  }

  private syncAngleField() {
    const arc = this.arc;
    if (!arc || arc.edge.circle || !this.angleInput) return;
    if (document.activeElement === this.angleInput) return;
    const angle = Math.min(359.99, arcAngle(this.arcSagitta(arc), this.arcChordLength(arc)) * 180 / Math.PI);
    const value = angle.toFixed(2);
    this.angleInput.defaultValue = this.angleInput.value = value;
  }

  private createArcField() {
    const label = this.arcField = this.options.add(document.createElement('label'));
    label.classList.add('tool-field');
    this.arcCountLabel = document.createElement('span');
    label.appendChild(this.arcCountLabel);
    const input = this.arcInput = document.createElement('input');
    input.type = 'number';
    input.required = true;
    input.min = '1';
    input.max = String(MAX_ARC_VERTICES);
    input.step = '1';
    label.appendChild(input);
    input.addEventListener('focus', () => this.lockArc());
    input.addEventListener('input', () => {
      if (!input.validity.valid) return;
      this.beginCircleInput(input);
      if (!this.arc) return;
      this.arc.count = input.valueAsNumber;
      this.queueArcPreview();
    });
    input.addEventListener('change', () => {
      if (this.arc?.saved && !this.arc.edge.circle && input.validity.valid) this.applyArc();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyArc(); }
      if (event.key === 'Escape') { event.preventDefault(); this.cancelArc(); }
    });
    const angle = this.angleField = this.options.add(document.createElement('label'));
    angle.classList.add('tool-field');
    angle.hidden = true;
    angle.textContent = `${tr('Угол')}, °`;
    const angleInput = this.angleInput = document.createElement('input');
    angleInput.type = 'number';
    angleInput.step = 'any';
    angleInput.min = '0';
    angleInput.max = '359.99';
    angleInput.required = true;
    angle.appendChild(angleInput);
    angleInput.addEventListener('focus', () => this.lockArc());
    angleInput.addEventListener('input', () => {
      if (!angleInput.validity.valid) return;
      const arc = this.arc;
      if (!arc || arc.edge.circle) return;
      const sagitta = arcSagittaFromAngle(angleInput.valueAsNumber * Math.PI / 180, this.arcChordLength(arc),
        this.arcSagitta(arc) < 0 ? -1 : 1);
      if (sagitta === undefined) return;
      arc.sagitta = sagitta;
      arc.semicircle = false;
      this.queueArcPreview();
    });
    angleInput.addEventListener('change', () => {
      if (this.arc?.saved && !this.arc.edge.circle && angleInput.validity.valid) this.applyArc();
    });
    angleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyArc(); }
      if (event.key === 'Escape') { event.preventDefault(); this.cancelArc(); }
    });
    const radius = this.radiusField = this.options.add(document.createElement('label'));
    radius.classList.add('tool-field');
    radius.textContent = `${tr('Радиус')}, ${unitLabel()}`;
    const radiusInput = this.radiusInput = document.createElement('input');
    radiusInput.type = 'number';
    radiusInput.step = 'any';
    radiusInput.min = '0.01';
    radiusInput.required = true;
    radius.appendChild(radiusInput);
    radiusInput.addEventListener('focus', () => this.lockArc());
    radiusInput.addEventListener('input', () => {
      if (!radiusInput.validity.valid) return;
      this.beginCircleInput(radiusInput);
      if (!this.arc?.edge.circle) return;
      this.arc.sagitta = fromInputUnit(radiusInput.valueAsNumber);
      this.queueArcPreview();
    });
    radiusInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyArc(); }
      if (event.key === 'Escape') { event.preventDefault(); this.cancelArc(); }
    });
    const action = this.arcApply = this.options.add(document.createElement('span'));
    action.classList.add('vcb-units');
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.textContent = tr('Применить');
    apply.addEventListener('click', () => this.applyArc());
    action.appendChild(apply);
  }

  private moveArc(point: Pt, semicircle?: boolean) {
    const arc = this.arc;
    if (!arc || arc.edge.circle || arc.locked || this.options.bar.contains(document.activeElement)) return;
    const offset = this.arcCursorOffset(arc.edge, point);
    if (offset === undefined) return;
    arc.grab ??= offset - arc.sagitta;
    arc.sagitta = offset - arc.grab;
    if (semicircle !== undefined) arc.semicircle = semicircle;
    this.queueArcPreview();
  }

  private setArcSemicircle(on: boolean) {
    if (!this.arc || this.arc.edge.circle || !!this.arc.semicircle === on) return;
    this.arc.semicircle = on;
    this.queueArcPreview();
  }

  private lockArc() {
    if (!this.arc) return;
    this.arc.sagitta = this.arcSagitta(this.arc);
    this.arc.semicircle = false;
    this.arc.locked = true;
  }

  private arcChordLength(arc: ArcEdit): number {
    const { chain } = arc.edge;
    return arcFrame(chain[0], chain[chain.length - 1]).length;
  }

  private arcSagitta(arc: ArcEdit): number {
    if (!arc.semicircle) return arc.sagitta;
    return (arc.sagitta < 0 ? -1 : 1) * this.arcChordLength(arc) / 2;
  }

  private arcCount(arc: ArcEdit): number {
    return arc.count ?? arcVertexCount(this.arcChordLength(arc), this.arcSagitta(arc));
  }

  private arcPoints(arc: ArcEdit): Pt[] {
    const { chain, circle } = arc.edge;
    if (circle) return circleRing(circle.center, arc.sagitta, this.arcCount(arc), circle.phase, circle.direction);
    return arcPolyline(chain[0], chain[chain.length - 1], this.arcSagitta(arc), this.arcCount(arc));
  }

  private queueArcPreview() {
    if (this.arcFrameRequest !== undefined) return;
    this.arcFrameRequest = requestAnimationFrame(() => {
      this.arcFrameRequest = undefined;
      const arc = this.arc;
      if (!arc) return;
      this.syncAngleField();
      if (!this.arcDraft) {
        this.previewArc?.(arc.edge);
        this.clearArcMarkers();
        this.positionArcHandle();
        this.updateRoundHighlight();
        return;
      }
      const points = this.arcPoints(arc);
      const error = this.previewArc?.(arc.edge, points);
      this.showArcMarkers(points);
      this.updateRoundHighlight();
      if (this.arcInput && arc.count === undefined && document.activeElement !== this.arcInput) {
        this.arcInput.defaultValue = this.arcInput.value = String(this.arcCount(arc));
      }
      if (arc.edge.circle && this.radiusInput && document.activeElement !== this.radiusInput) {
        this.radiusInput.value = showLength(arc.sagitta);
      }
      if (error) this.say(error, true);
      else this.say(arc.edge.circle ? tr('Окружность: задайте радиус и число вершин. Применить или Enter — сохранить, Esc — выйти.')
        : tr('Дуга: Shift — полукруг, клик или Enter — сохранить, Esc — выйти.'));
    });
  }

  private showArcMarkers(outline: Pt[]) {
    const arc = this.arc;
    if (!arc) return;
    const points = outline.map((p) => this.arcPoint(arc.edge.key, p));
    this.positionArcHandle();
    if (arc.edge.circle) {
      this.layer.setDrawPreview(points, true, false, [], false, true);
      this.layer.setHandles(undefined);
    } else {
      this.layer.setDrawPreview(points, false, true);
      this.layer.setHandles([points[0], points[points.length - 1]], undefined, undefined, undefined, points.slice(1, -1));
    }
  }

  private applyArc() {
    const arc = this.arc;
    if (!arc || !this.arcInput?.reportValidity()) return;
    if (!(arc.edge.circle ? this.radiusInput?.reportValidity() : this.angleInput?.reportValidity())) return;
    this.lockArc();
    if (!this.arcDraft) {
      this.queueArcPreview();
      return;
    }
    const edge = this.commitArc?.(arc.edge, this.arcPoints(arc));
    if (!edge || this.arc !== arc) return;
    const count = edge.circle ? edge.chain.length : edge.chain.length - 2;
    arc.edge = edge;
    arc.saved = { sagitta: arc.sagitta, count };
    arc.count = count;
    this.arcInput.defaultValue = this.arcInput.value = String(count);
    if (edge.circle && this.radiusInput) this.radiusInput.defaultValue = this.radiusInput.value = showLength(arc.sagitta);
    else this.syncAngleField();
    this.picked.clear();
    this.previewArc?.(edge);
    this.clearArcMarkers();
    this.positionArcHandle();
    this.updateRoundHighlight();
  }

  private clearArcMarkers() {
    this.layer.setDrawPreview(undefined);
    this.layer.setHandles(undefined);
  }

  private clearArc() {
    this.arcOverlay?.replaceChildren();
    this.arcButtons = [];
    this.activeArcHandle = undefined;
    this.hoveredRoundEdge = undefined;
    this.layer.setShapeHighlight?.(undefined);
    this.hideRoundFields();
    if (!this.arc) return;
    const { edge } = this.arc;
    this.arc = undefined;
    this.arcPointer = undefined;
    if (this.arcFrameRequest !== undefined) cancelAnimationFrame(this.arcFrameRequest);
    this.arcFrameRequest = undefined;
    this.previewArc?.(edge);
    this.clearArcMarkers();
  }

  /** Только вершина под курсором — применяется там, где ребро пока не выбираем. */
  private filletHoverAt(point: [number, number]): Hover | undefined {
    this.snap = undefined;
    const hit = this.filletTargetAt(point);
    return hit.vertex ? { index: hit.vertex.index } : undefined;
  }

  private filletEdgeKey(target: FilletEdgeHover | undefined): string | undefined {
    if (!target) return undefined;
    const { kind, edge, sagitta } = target;
    return `${kind}|${edge.key}|${edge.poly}|${edge.ring}|${edge.i}|${edge.chain.length}|${sagitta.toFixed(4)}`;
  }

  /** Дуга закончена (второй клик/Enter), но остаётся выбранной для панели свойств. */
  private arcFinished(): boolean {
    const arc = this.arc;
    return !!arc && arc.locked === true && !this.arcDraft;
  }

  private ensurePartSelected(key: string) {
    if (!this.selected().includes(key)) this.selectPart?.(key);
  }

  /**
   * Где ищем цели: выделенные части; без выделения — видимые части здания;
   * после завершения правки — снова все видимые части, чтобы переключиться на другую дугу/филе/ребро.
   */
  private filletTargetKeys(): string[] {
    const enabled = (key: string) => !!this.arcEnabled?.(key);
    const selected = this.selected().filter(enabled);
    const idle = !!((this.fillet?.applied && !this.fillet.draft && !this.fillet.adjusting)
      || this.arcFinished());
    if (selected.length && !idle) return selected;
    const all = (this.focusMembers?.() ?? []).filter(enabled);
    return all.length ? all : selected;
  }

  private ringArcsOf(key: string, poly: number, ring: number, r: Pt[]) {
    const ringKey = `${key}:${poly}:${ring}`;
    const signature = r.join(';');
    let cached = this.ringArcs.get(ringKey);
    if (!cached || cached.signature !== signature) {
      const circle = detectCircle(r);
      cached = { signature, circle, arcs: circle ? [] : detectRingArcs(r) };
      this.ringArcs.set(ringKey, cached);
    }
    return cached;
  }

  /** Промежуточная вершина дуги/филе не выбирается; концевые и обычные — да. */
  private arcVertexRole(v: ShapeTarget): 'intermediate' | 'endpoint' | undefined {
    const part = this.layer.focusPolygons(v.key)?.[v.poly];
    const ring = v.ring ? part?.inners[v.ring - 1] : part?.outer;
    if (!ring) return;
    const cached = this.ringArcsOf(v.key, v.poly, v.ring, ring);
    if (cached.circle) return 'intermediate';
    let endpoint = false;
    for (const { start, chain } of cached.arcs) {
      const n = ring.length;
      const end = (start + chain.length - 1) % n;
      if (v.i === start || v.i === end) endpoint = true;
      else for (let k = 1; k < chain.length - 1; k++) if ((start + k) % n === v.i) return 'intermediate';
    }
    return endpoint ? 'endpoint' : undefined;
  }

  /** Промежуточные вершины распознанных дуг/филе и окружностей — их рисуем приглушённо. */
  private intermediateArcVertexKeys(keys: string[]): Set<string> {
    const out = new Set<string>();
    for (const key of keys) {
      const polys = this.layer.focusPolygons(key) ?? [];
      polys.forEach((p, poly) => [p.outer, ...p.inners].forEach((r, ring) => {
        const cached = this.ringArcsOf(key, poly, ring, r);
        if (cached.circle) {
          for (let i = 0; i < r.length; i++) out.add(`${key}:${poly}:${ring}:${i}`);
          return;
        }
        for (const { start, chain } of cached.arcs) {
          for (let k = 1; k < chain.length - 1; k++) out.add(`${key}:${poly}:${ring}:${(start + k) % r.length}`);
        }
      }));
    }
    return out;
  }

  /**
   * Распознанное ребро под курсором: дуга, филе (та же дуга, но касательная к сторонам) или прямой отрезок.
   * Подсвечивается сама дуга/ребро; филе от дуги отличается только редактором, который откроется по клику.
   */
  private filletEdgeAt(point: [number, number], keys = this.filletTargetKeys()): { target: FilletEdgeHover; d: number } | undefined {
    if (!keys.length) return;
    let best: { target: FilletEdgeHover; d: number } | undefined;
    const consider = (target: FilletEdgeHover, segments: [Pt, Pt][]) => {
      let d = Infinity;
      for (const [a, b] of segments) {
        const pa = this.layer.focusProject(this.arcPoint(target.edge.key, a));
        const pb = this.layer.focusProject(this.arcPoint(target.edge.key, b));
        if (pa && pb) d = Math.min(d, segDist(point, pa, pb).d);
      }
      if (d <= EDGE_PX && (!best || d < best.d)) best = { target, d };
    };
    for (const key of keys) {
      const polys = this.layer.focusPolygons(key) ?? [];
      polys.forEach((p, poly) => [p.outer, ...p.inners].forEach((r, ring) => {
        const cached = this.ringArcsOf(key, poly, ring, r);
        if (cached.circle) return;
        const curved = new Set<number>();
        for (const { start, chain, sagitta, fillet } of cached.arcs) {
          for (let i = 0; i + 1 < chain.length; i++) curved.add((start + i) % r.length);
          const edge: ShapeArc = { key, poly, ring, i: start, chain };
          let kind: FilletEdgeHover['kind'] = 'arc';
          if (fillet) {
            const prev = r[(start - 1 + r.length) % r.length];
            const next = r[(start + chain.length) % r.length];
            if (filletCornerFromArc(prev, chain, next, sagitta)) kind = 'fillet';
          }
          consider({ kind, edge, sagitta, outline: chain },
            chain.slice(1).map((p, i): [Pt, Pt] => [chain[i], p]));
        }
        r.forEach((a, i) => {
          if (this.isOpen?.(key) && i === r.length - 1) return;
          if (curved.has(i)) return;
          const b = r[(i + 1) % r.length];
          const edge: ShapeArc = { key, poly, ring, i, chain: [a, b] };
          consider({ kind: 'straight', edge, sagitta: 0, outline: [a, b] }, [[a, b]]);
        });
      }));
    }
    return best;
  }

  private updateFilletHoverHighlight() {
    const target = this.filletEdgeHover;
    if (target) {
      this.layer.setShapeHighlight?.(target.outline.map((p) => this.arcPoint(target.edge.key, p)), false);
    } else if (this.arc) {
      this.updateRoundHighlight();
    } else if (this.fillet?.applied && !this.fillet.draft) {
      this.updateFilletHighlight(this.fillet);
    } else {
      this.layer.setShapeHighlight?.(undefined);
    }
  }

  /**
   * Ближайшая цель под курсором. Промежуточные вершины дуги/филе не выбираются — только концевые
   * и обычные; возле самой вершины остаётся небольшой радиус для её захвата.
   */
  private filletTargetAt(point: [number, number]): { vertex?: { target: ShapeTarget; index: number }; edge?: FilletEdgeHover } {
    const edge = this.filletEdgeAt(point);
    const selected = this.selected().filter((key) => this.arcEnabled?.(key));
    const vertexAllowed = !this.arc || this.arcFinished();
    // Без выделения вершины ищем по всем видимым частям; при незавершённой дуге — только рёбра.
    const vertexKeys = vertexAllowed ? (selected.length ? selected : this.filletTargetKeys()) : [];
    const vertex = vertexKeys.length ? this.vertexAt(point, vertexKeys) : undefined;
    if (vertex) {
      const role = this.arcVertexRole(vertex.target);
      if (role === 'intermediate') return edge ? { edge: edge.target } : {};
    }
    if (edge && vertex) {
      if (vertex.d <= VERTEX_ZONE_PX) return { vertex };
      if (vertex.d < edge.d) return { vertex };
      if (edge.d < vertex.d) return { edge: edge.target };
      return { vertex };
    }
    if (edge) return { edge: edge.target };
    if (vertex) return { vertex };
    return {};
  }

  private sameFocusVertex(a?: ShapeTarget, b?: ShapeTarget): boolean {
    if (!a && !b) return true;
    return !!a && !!b && a.key === b.key && a.poly === b.poly && a.ring === b.ring && a.i === b.i;
  }

  /** Наведение в режиме филе: вершина угла — филе, ребро — дуга/филе (или новая дуга на прямой). */
  private updateFilletHover(point: [number, number]) {
    this.snap = undefined;
    const hit = this.filletTargetAt(point);
    if (hit.vertex) {
      const focus = this.selected().length ? undefined : hit.vertex.target;
      const changed = !!this.filletEdgeHover || this.hover?.index !== hit.vertex.index
        || !this.sameFocusVertex(this.focusVertexHover, focus);
      this.focusVertexHover = focus;
      this.filletEdgeHover = undefined;
      this.hover = { index: hit.vertex.index };
      if (changed) { this.updateFilletHoverHighlight(); this.showHandles(); }
      return;
    }
    const target = hit.edge;
    const changed = this.filletEdgeKey(target) !== this.filletEdgeKey(this.filletEdgeHover) || this.hover !== undefined;
    this.focusVertexHover = undefined;
    this.filletEdgeHover = target;
    this.hover = undefined;
    if (changed) { this.updateFilletHoverHighlight(); this.showHandles(); }
  }

  /** Угол ещё существует в том же месте контура (иначе незавершённое филе сбрасывается). */
  private filletStillValid(): boolean {
    const f = this.fillet;
    if (!f) return false;
    const ring = this.arcRing(f.edge);
    if (!ring || ring.length < 3 || f.edge.i >= ring.length) return false;
    for (let k = 0; k < f.edge.chain.length; k++) {
      const at = ring[(f.edge.i + k) % ring.length], was = f.edge.chain[k];
      if (!at || Math.abs(at[0] - was[0]) > 0.001 || Math.abs(at[1] - was[1]) > 0.001) return false;
    }
    return true;
  }

  /** Собрать филе по вершине: строка — почему нельзя, иначе заготовка с радиусом по умолчанию. */
  private filletCandidate(v: ShapeTarget): FilletEdit | string {
    if (!this.arcEnabled?.(v.key)) return tr('Скругление угла пока доступно только для зданий.');
    const ring = this.arcRing(v);
    if (!ring) return tr('В кеше нет id узлов или путей этого объекта — нажмите «Обновить данные» в настройках.');
    const n = ring.length;
    const open = !!this.isOpen?.(v.key);
    if (n < 3 || (open && (v.i === 0 || v.i === n - 1))) return tr('Конец линии: для скругления нужны два смежных ребра.');
    const prevIdx = (v.i - 1 + n) % n, nextIdx = (v.i + 1) % n;
    const prev = ring[prevIdx], corner = ring[v.i], next = ring[nextIdx];
    if (!prev || !corner || !next) return tr('Недостаточно места на сторонах для скругления.');
    const frame = filletFrame(prev, corner, next);
    if (!frame) return tr('Недостаточно места на сторонах для скругления.');
    if (frame.sweep < FILLET_STRAIGHT_TOLERANCE) return tr('Угол 180° — скруглять нечего.');
    const max = filletMaxRadius(prev, corner, next);
    const initial = filletDefaultRadius(prev, corner, next);
    if (max === undefined || initial === undefined) return tr('Недостаточно места на сторонах для скругления.');
    const tagged = !!this.vertexTagged?.(v);
    const edge: ShapeArc = { key: v.key, poly: v.poly, ring: v.ring, i: prevIdx, chain: [prev, corner, next] };
    const f: FilletEdit = {
      edge, base: [prev, corner, next], radius: initial, min: initial, max, tagged,
      points: [], applied: false, draft: false,
    };
    if (!this.updateFilletPoints(f)) return tr('Недостаточно места на сторонах для скругления.');
    return f;
  }

  /** Клик по вершине: входим в филе. Радиус стартует с минимального, число вершин — авто. */
  private beginFillet(v: ShapeTarget) {
    this.ensurePartSelected(v.key);
    this.focusVertexHover = undefined;
    const candidate = this.filletCandidate(v);
    if (typeof candidate === 'string') {
      this.say(candidate, true);
      return;
    }
    this.clearArc();
    this.picked.clear();
    this.hover = undefined;
    this.filletEdgeHover = undefined;
    this.fillet = candidate;
    const f = candidate;
    this.showFilletFields();
    this.showFilletMarkers(f.points);
    this.updateFilletHighlight(f);
    this.updateVcb();
    this.queueFilletPreview();
  }

  /** Открыть найденное филе как филе: восстановить исходный угол и загрузить радиус с числом вершин. */
  private beginExistingFillet(target: FilletEdgeHover, point?: [number, number]): boolean {
    if (target.kind !== 'fillet') return false;
    const { edge, sagitta } = target;
    const p = this.layer.focusPolygons(edge.key)?.[edge.poly];
    const ring = edge.ring ? p?.inners[edge.ring - 1] : p?.outer;
    if (!ring) return false;
    const n = ring.length;
    const prevIdx = (edge.i - 1 + n) % n;
    const nextIdx = (edge.i + edge.chain.length) % n;
    const prev = ring[prevIdx], next = ring[nextIdx];
    if (!prev || !next) return false;
    const fit = filletCornerFromArc(prev, edge.chain, next, sagitta);
    if (!fit) return false;
    const count = edge.chain.length - 2;
    const geomDefault = filletDefaultRadius(prev, fit.base[1], next);
    const geomMax = filletMaxRadius(prev, fit.base[1], next);
    let tagged = false;
    for (let k = 1; k < edge.chain.length - 1; k++) {
      if (this.vertexTagged?.({ key: edge.key, poly: edge.poly, ring: edge.ring, i: (edge.i + k) % n })) {
        tagged = true;
        break;
      }
    }
    const chain = [prev, ...edge.chain, next];
    const f: FilletEdit = {
      edge: { ...edge, i: prevIdx, chain },
      base: [prev, fit.base[1], next],
      radius: fit.radius,
      min: Math.min(fit.radius, geomDefault ?? fit.radius),
      max: Math.max(fit.radius, geomMax ?? fit.radius),
      count,
      tagged,
      points: chain,
      tagIndex: tagged ? filletTagIndex(count) : undefined,
      applied: true,
      draft: false,
      adjusting: true,
    };
    if (point) {
      const along = this.filletRadiusAlong(f, point);
      if (along !== undefined) f.grab = f.radius - along;
    }
    this.fillet = f;
    this.filletEdgeHover = undefined;
    this.focusVertexHover = undefined;
    this.hover = undefined;
    this.showFilletFields();
    this.updateFilletHighlight(this.fillet);
    this.updateVcb();
    this.redraw();
    this.say(tr('Скругление: ведите курсор — радиус; клик — применить, Esc — закрыть.'));
    return true;
  }

  /** Клик по ребру: открыть дугу в редакторе, филе — в редакторе филе, прямой отрезок — как новую дугу. */
  private openFilletEdgeTarget(target: FilletEdgeHover, point?: [number, number]) {
    this.ensurePartSelected(target.edge.key);
    this.clearFilletState();
    this.clearArc();
    this.picked.clear();
    this.filletEdgeHover = undefined;
    this.focusVertexHover = undefined;
    this.hover = undefined;
    this.snap = undefined;
    if (target.kind === 'fillet' && this.beginExistingFillet(target, point)) return;
    this.beginArc(target.edge, target.sagitta, point);
  }

  /** Пересчитать точки дуги по текущему радиусу и числу вершин. */
  private updateFilletPoints(f: FilletEdit): boolean {
    const [prev, corner, next] = f.base;
    let count: number;
    if (f.count !== undefined) count = f.count;
    else {
      const auto = filletAutoCount(prev, corner, next, f.radius) ?? 1;
      count = f.tagged ? filletCountForTags(auto) : auto;
    }
    const points = filletPolyline(prev, corner, next, f.radius, count);
    if (!points) return false;
    f.points = points;
    f.tagIndex = f.tagged ? filletTagIndex(count) : undefined;
    return true;
  }

  private autoCountOf(f: FilletEdit): number {
    const [prev, corner, next] = f.base;
    const auto = filletAutoCount(prev, corner, next, f.radius) ?? 1;
    return f.tagged ? filletCountForTags(auto) : auto;
  }

  /** Проекция курсора на биссектрису угла — из неё считается радиус филе. */
  private filletRadiusAlong(f: FilletEdit, point: Pt): number | undefined {
    const [prev, corner, next] = f.base;
    const frame = filletFrame(prev, corner, next);
    const ray = this.layer.focusRay(point);
    if (!frame || !ray) return;
    const z = this.arcPoint(f.edge.key, corner).z;
    const hit = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
    if (!hit) return;
    const bx = frame.u[0] + frame.w[0], by = frame.u[1] + frame.w[1];
    const bl = Math.hypot(bx, by);
    if (bl < 1e-9) return;
    return ((hit.x - corner[0]) * bx + (hit.y - corner[1]) * by) / bl;
  }

  /** Радиус от движения курсора: проекция от угла по биссектрисе, с упором в минимум и максимум. */
  private moveFillet(point: Pt) {
    const f = this.fillet;
    if (!f || (f.applied && !f.adjusting) || this.options.bar.contains(document.activeElement)) return;
    const along = this.filletRadiusAlong(f, point);
    if (along === undefined) return;
    const radius = Math.min(f.max, Math.max(f.min, along + (f.grab ?? 0)));
    if (Math.abs(radius - f.radius) < 1e-9) return;
    f.radius = radius;
    if (f.applied) f.draft = true;
    this.queueFilletPreview();
  }

  private queueFilletPreview() {
    if (this.filletFrameRequest !== undefined) return;
    this.filletFrameRequest = requestAnimationFrame(() => {
      this.filletFrameRequest = undefined;
      this.updateFilletPreview();
    });
  }

  private updateFilletPreview() {
    const f = this.fillet;
    if (!f || (f.applied && !f.draft)) return;
    if (!this.updateFilletPoints(f)) {
      this.say(tr('Недостаточно места на сторонах для скругления.'), true);
      return;
    }
    const options: FilletOptions = f.tagIndex === undefined ? {} : { tagIndex: f.tagIndex };
    const error = this.previewFillet?.(f.edge, f.points, options);
    f.problem = error;
    this.showFilletMarkers(f.points);
    this.updateFilletHighlight(f);
    this.syncFilletFields();
    if (error) this.say(error, true);
    else if (f.applied) this.say(f.adjusting
      ? tr('Скругление: ведите курсор — радиус; клик — применить, Esc — закрыть.')
      : tr('Скругление: правьте радиус и число вершин; клик — применить, Esc — закрыть.'));
    else this.say(tr('Скругление угла: введите радиус или ведите курсор; клик — применить, Esc — отменить.'));
  }

  private showFilletMarkers(points: Pt[]) {
    const f = this.fillet;
    if (!f || !points.length) return;
    const vectors = points.map((p) => this.arcPoint(f.edge.key, p));
    this.layer.setDrawPreview(vectors, false, true);
    this.layer.setHandles([vectors[0], vectors[vectors.length - 1]], undefined, undefined, undefined, vectors.slice(1, -1));
  }

  /** Контур дуги — той же фиолетовой линией, что и в инструменте «Дуга». */
  private updateFilletHighlight(f: FilletEdit | undefined) {
    if (!f) { this.layer.setShapeHighlight?.(undefined); return; }
    const points = f.points.slice(1, -1);
    if (points.length < 2) { this.layer.setShapeHighlight?.(undefined); return; }
    this.layer.setShapeHighlight?.(points.map((p) => this.arcPoint(f.edge.key, p)), false);
  }

  private clearFilletMarkers() {
    this.layer.setDrawPreview(undefined);
    this.layer.setHandles(undefined);
  }

  private showFilletFields() {
    if (!this.filletField) this.createFilletFields();
    this.filletField!.hidden = false;
    this.filletRadiusField!.hidden = false;
    this.filletApply!.hidden = false;
    this.syncFilletFields();
    this.options.sync();
  }

  private hideFilletFields() {
    if (this.filletField) this.filletField.hidden = true;
    if (this.filletRadiusField) this.filletRadiusField.hidden = true;
    if (this.filletApply) this.filletApply.hidden = true;
    this.options.sync();
  }

  private syncFilletFields() {
    const f = this.fillet;
    if (!f) return;
    const countInput = this.filletCount, radiusInput = this.filletRadiusInput;
    if (countInput) {
      if (document.activeElement !== countInput) countInput.value = f.count === undefined ? '' : String(f.count);
      countInput.placeholder = String(this.autoCountOf(f));
    }
    if (radiusInput) {
      radiusInput.min = String(toInputUnit(f.min));
      radiusInput.max = String(toInputUnit(f.max));
      if (document.activeElement !== radiusInput) radiusInput.value = showLength(f.radius);
    }
  }

  private createFilletFields() {
    const count = this.filletField = this.options.add(document.createElement('label'));
    count.classList.add('tool-field');
    count.textContent = tr('Число вершин');
    const countInput = this.filletCount = document.createElement('input');
    countInput.type = 'number';
    countInput.min = '1';
    countInput.max = String(MAX_ARC_VERTICES);
    countInput.step = '1';
    countInput.placeholder = tr('Авто');
    count.appendChild(countInput);
    countInput.addEventListener('input', () => {
      const f = this.fillet;
      if (!f) return;
      if (countInput.value.trim() === '') f.count = undefined;
      else if (countInput.validity.valid) {
        const n = Math.round(countInput.valueAsNumber);
        if (n < 1 || n > MAX_ARC_VERTICES) return;
        f.count = n;
      } else return;
      if (f.applied) f.draft = true;
      this.queueFilletPreview();
    });
    countInput.addEventListener('focus', () => { if (this.fillet) this.fillet.adjusting = false; });
    countInput.addEventListener('blur', () => this.syncFilletFields());
    countInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyFillet(); }
      if (event.key === 'Escape') { event.preventDefault(); this.cancelFillet(); }
    });

    const radius = this.filletRadiusField = this.options.add(document.createElement('label'));
    radius.classList.add('tool-field');
    radius.textContent = `${tr('Радиус')}, ${unitLabel()}`;
    const radiusInput = this.filletRadiusInput = document.createElement('input');
    radiusInput.type = 'number';
    radiusInput.step = 'any';
    radius.appendChild(radiusInput);
    radiusInput.addEventListener('input', () => {
      const f = this.fillet;
      if (!f) return;
      const value = radiusInput.valueAsNumber;
      if (!Number.isFinite(value)) return;
      f.radius = Math.min(f.max, Math.max(f.min, fromInputUnit(value)));
      if (f.applied) f.draft = true;
      this.queueFilletPreview();
    });
    radiusInput.addEventListener('focus', () => { if (this.fillet) this.fillet.adjusting = false; });
    radiusInput.addEventListener('blur', () => {
      if (this.fillet && this.filletRadiusInput) this.filletRadiusInput.value = showLength(this.fillet.radius);
    });
    radiusInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); this.applyFillet(); }
      if (event.key === 'Escape') { event.preventDefault(); this.cancelFillet(); }
    });

    const action = this.filletApply = this.options.add(document.createElement('span'));
    action.classList.add('vcb-units');
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.textContent = tr('Применить');
    apply.addEventListener('click', () => this.applyFillet());
    action.appendChild(apply);
  }

  /** Применить текущее филе. Промах валидации оставляет режим открытым, чтобы поправить радиус. */
  private applyFillet() {
    const f = this.fillet;
    if (!f || (f.applied && !f.draft)) return;
    if (this.filletRadiusInput) this.filletRadiusInput.value = showLength(f.radius);
    if (this.filletCount) this.filletCount.value = f.count === undefined ? '' : String(f.count);
    if (!this.updateFilletPoints(f)) {
      this.say(tr('Недостаточно места на сторонах для скругления.'), true);
      return;
    }
    const options: FilletOptions = f.tagIndex === undefined ? {} : { tagIndex: f.tagIndex };
    let edge: ShapeArc | false | undefined;
    f.committing = true;
    try { edge = this.commitFillet?.(f.edge, f.points, options); }
    finally { f.committing = false; }
    if (!edge) { this.queueFilletPreview(); return; }
    // Следующая подсказка нового угла не должна быть подавлена как повтор прошлой
    this.hint = undefined;
    if (this.filletFrameRequest !== undefined) {
      cancelAnimationFrame(this.filletFrameRequest);
      this.filletFrameRequest = undefined;
    }
    f.edge = edge;
    f.points = edge.chain;
    f.applied = true;
    f.draft = false;
    f.adjusting = false;
    f.grab = undefined;
    f.problem = undefined;
    // Данные уже изменены — снять превью, оставить поля открытыми для правки числа вершин и радиуса
    this.previewFillet?.(f.edge);
    this.clearFilletMarkers();
    this.filletEdgeHover = undefined;
    this.hover = this.lastPoint ? this.filletHoverAt(this.lastPoint) : undefined;
    this.syncFilletFields();
    this.updateVcb();
    this.redraw();
    this.say(tr('Скругление: правьте радиус и число вершин; клик — применить, Esc — закрыть.'));
  }

  private cancelFillet() {
    if (!this.fillet) return;
    this.clearFilletState();
    this.refresh();
  }

  private clearFilletState() {
    const f = this.fillet;
    if (this.filletFrameRequest !== undefined) {
      cancelAnimationFrame(this.filletFrameRequest);
      this.filletFrameRequest = undefined;
    }
    if (document.activeElement instanceof HTMLElement && this.options.bar.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    this.hideFilletFields();
    this.filletEdgeHover = undefined;
    this.layer.setShapeHighlight?.(undefined);
    if (!f) return;
    this.fillet = undefined;
    this.clearFilletMarkers();
    this.previewFillet?.(f.edge);
  }

  private updateVcb() {
    if (!this.active) { this.vcb.hidden = true; return; }
    this.vcb.hidden = false;
    const glue = glueSwitch(this.glue, tr('Общие с соседями узлы: «с соседями» — соседи тянутся следом, «отдельно» — часть отделяется от них (D)'));
    if (this.arc) { this.vcb.innerHTML = glue; return; }
    if (this.filletMode) { this.hideRoundFields(); this.vcb.innerHTML = glue; return; }
    if (this.state !== 'drag') {
      this.vcb.innerHTML = `<span class="vcb-label">${tr('Вершина')}</span>${glue}`;
      const match = this.selectedArc();
      const circles = this.selected().filter((key) => this.arcEnabled?.(key)).flatMap((key) =>
        (this.layer.focusPolygons(key) ?? []).flatMap((p, poly) => [p.outer, ...p.inners].flatMap((chain, ring) => {
          const circle = this.ringArcs.get(`${key}:${poly}:${ring}`)?.circle;
          return circle ? [{ key, poly, ring, i: 0, chain, circle }] : [];
        })));
      const picked = this.picked.values().next().value;
      const selectedCircle = picked && circles.find(({ key, poly, ring }) =>
        picked.key === key && picked.poly === poly && picked.ring === ring);
      const outers = circles.filter(({ ring }) => ring === 0);
      const circle = selectedCircle ?? (circles.length === 1 ? circles[0] : outers.length === 1 ? outers[0] : undefined);
      if (circle) {
        this.circleTarget = circle;
        this.showRoundFields(circle.chain.length, circle.circle.radius);
      } else {
        this.hideRoundFields();
        if (match) {
          const control = document.createElement('span');
          control.className = 'vcb-units';
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = tr('Редактировать как дугу');
          button.addEventListener('click', () => this.beginArc(match.edge, match.sagitta));
          control.appendChild(button);
          this.vcb.appendChild(control);
        }
      }
      return;
    }
    this.hideRoundFields();
    if (this.target?.width) {
      const h = this.widthHandles?.(this.target.key);
      const value = this.typed || (h ? showLength(this.widthAfter(this.target, h)) : '');
      this.vcb.innerHTML = `<span class="vcb-label">${tr('Ширина')}</span><span class="vcb-value${this.typed ? ' typed' : ''}">${value}</span> ${unitLabel()}
        <span class="vcb-axis">${(() => { const arch = this.widthHandles?.(this.target.key)?.passage; const along = this.target.oneSide ? tr('одна сторона, ось следом') : arch ? tr('поперёк проезда, симметрично (Alt — одна сторона)') : tr('поперёк марша, симметрично (Alt — одна сторона)'); return this.snap ? tr('к точке · {along}', { along }) : along; })()}</span>${this.problem ? `<span class="vcb-axis vcb-error">${this.problem}</span>` : ''}`;
      return;
    }
    if (this.target?.roof || this.target?.eave) {
      const w = this.walls(this.target.key);
      const dz = this.offset.z, roof = !!this.target.roof, step = this.step;
      const value = this.typed || (dz >= 0 ? '+' : '') + (step ? String(Math.round(dz / step)) : showLength(dz));
      const info = !w ? '' : `<span class="vcb-axis">${roof ? tr('высота крыши {h}', { h: `${showLength(w.roof + dz)} ${unitLabel()}` })
        : tr('высота стен {h}', { h: `${showLength(w.top - w.min + dz)} ${unitLabel()}` })}</span>`;
      // Какие теги меняются — видно до применения
      const changes = this.tagChanges?.(this.target, dz);
      this.vcb.innerHTML = `<span class="vcb-label">${roof ? tr('Крыша') : tr('Верх стен')}</span><span class="vcb-value${this.typed ? ' typed' : ''}">${value}</span> ${step ? tr('эт.') : unitLabel()}
        <span class="vcb-axis">${this.snap ? tr('до точки') : tr('по вертикали')}</span>${info}${changes ? `<span class="vcb-axis vcb-tags">${changes}</span>` : ''}`;
      return;
    }
    const d = this.locked ?? this.dir;
    const along = !d ? tr('свободно') : this.locked ? tr('{dir} (зафиксировано)', { dir: d.axis === undefined ? d.name : tr('ось {axis}', { axis: d.name }) })
      : d.axis === undefined ? d.name : tr('ось {axis}', { axis: d.name });
    const value = this.typed || showLength(this.offset.length());
    const linked = this.glue ? linkedNote(this.linked) : '';
    const problem = this.merge ? `<span class="vcb-axis vcb-linked">${tr('слить с соседней')}</span>`
      : this.problem ? `<span class="vcb-axis vcb-error">${this.problem}</span>` : '';
    this.vcb.innerHTML = `<span class="vcb-label">${tr('Вершина')}</span><span class="vcb-value${this.typed ? ' typed' : ''}">${value}</span> ${unitLabel()}
      <span class="vcb-axis">${this.snap ? tr('к точке · {along}', { along }) : along}</span>${linked}${problem}${glue}`;
  }
}

/** Номер ближайшей к p точки (в плане). */
function nearest(pts: THREE.Vector3[], p: THREE.Vector3): number | undefined {
  let best: number | undefined, bd = Infinity;
  pts.forEach((q, i) => { const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2; if (d < bd) { bd = d; best = i; } });
  return best;
}

function samePoint(a: THREE.Vector3 | undefined, b: THREE.Vector3 | undefined): boolean {
  return a === b || (!!a && !!b && a.distanceToSquared(b) < 1e-6);
}

/** Расстояние от точки до отрезка на экране и параметр ближайшей точки (0 — a, 1 — b). */
function segDist([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt): { d: number; s: number } {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const s = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return { d: Math.hypot(px - ax - s * dx, py - ay - s * dy), s };
}

/** Параметр t ближайшей к лучу точки прямой from + t·dir (dir единичный). */
function closestOnLine(ray: THREE.Ray, from: THREE.Vector3, dir: THREE.Vector3): number {
  const w0 = ray.origin.clone().sub(from);
  const b = ray.direction.dot(dir), d = ray.direction.dot(w0), e = dir.dot(w0);
  const denom = 1 - b * b;
  if (denom < 1e-6) return 0;
  return (e - b * d) / denom;
}


/** Вершина дальше этого от угла по продолжениям соседних сторон — не привязка (почти параллельные стороны), м. */
const SIDES_MEET_M = 50;

/**
 * Где сходятся продолжения сторон a→b и d→c (b и c — соседи двигаемой вершины): угол, у которого обе примыкающие
 * стороны лежат на своих прямых. undefined — стороны параллельны, общая точка у концов или слишком далеко.
 */
export function sidesMeet(a: Pt, b: Pt, d: Pt, c: Pt): Pt | undefined {
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - d[0], vy = c[1] - d[1];
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy), cross = ux * vy - uy * vx;
  // Меньше ~3° между прямыми — пересечение неустойчиво
  if (lu < 0.05 || lv < 0.05 || Math.abs(cross) < Math.sin(Math.PI / 60) * lu * lv) return;
  const s = ((d[0] - a[0]) * vy - (d[1] - a[1]) * vx) / cross;
  const p: Pt = [a[0] + ux * s, a[1] + uy * s];
  const far = (q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  if (far(a) < 0.05 || far(d) < 0.05 || far(b) > SIDES_MEET_M || far(c) > SIDES_MEET_M) return;
  return p;
}
