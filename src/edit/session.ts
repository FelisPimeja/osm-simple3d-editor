import type { OsmMember } from '../osm/api';
import type { LonLat, Polygon } from '../osm/model';
import { tr } from '../i18n';
import { apseDirection } from '../osm/apse';

export type Tags = Record<string, string>;

/**
 * Объект с тегами: здание/часть (Feature3D, у него ещё и геометрия) или отношение type=building (у него члены).
 * Геометрия не меняется на месте: при правке объекту присваиваются новые полигоны.
 */
export interface Tagged {
  key: string; version: number; tags: Tags; relMembers?: OsmMember[]; polygons?: Polygon[];
  /** Editor-only parent for facade/indoor comment grouping; persisted in draft snapshots. */
  commentBuildingKey?: string;
  /** Путь-член мультиполигона (без своей геометрии здания): узлы по порядку и их координаты. */
  line?: Line;
  /** Путь отрезан от этого пути (при отправке его добавляют рядом с ним во все отношения, где был исходный). */
  splitFrom?: number;
}

/** Узлы пути (у замкнутого первый = последний) и их координаты. */
export interface Line { ids: number[]; coords: LonLat[] }

/** Сдвинутый узел: откуда (как было в данных) и куда. */
export interface NodeMove { id: number; from: LonLat; to: LonLat }

export interface TagChange {
  key: string; // 'way/123'
  feature: Tagged;
  /** Теги, как они пришли из API. */
  before: Tags;
  after: Tags;
  /** Новый объект (ещё нет в OSM). */
  created: boolean;
  /** Объект удалён (уходит в <delete>). */
  deleted?: boolean;
  /** Новый список членов отношения, если он менялся, и исходный. */
  members?: OsmMember[];
  membersBefore?: OsmMember[];
  /** Сдвинутые узлы, если менялась геометрия. */
  nodeMoves?: NodeMove[];
  /** Новый список узлов пути (замкнутый, первый = последний), если он менялся или путь новый, и исходный. */
  wayNodes?: { before: number[]; after: number[] };
  /** Новые узлы (отрицательные id) в этом пути. */
  newNodes?: { id: number; at: LonLat }[];
  /** Изменённые теги: значение undefined — тег удалён/отсутствует. */
  diff: { tag: string; from?: string; to?: string }[];
}

/** Правка одного объекта в шаге истории. before/after = null — объекта нет (создание и его отмена). */
export interface Entry {
  key: string;
  /** Tags actually changed by an explicitly invoked validator fix. Serialized with undo history. */
  autoFixTags?: string[];
  before: Tags | null; after: Tags | null;
  mBefore?: OsmMember[]; mAfter?: OsmMember[];
  gBefore?: Polygon[]; gAfter?: Polygon[];
  /** null — пути-члена не было (правка его добавила): отмена его убирает. */
  lBefore?: Line | null; lAfter?: Line | null;
}
/** Действие интерфейса в общей истории (скрытие частей и т. п.): данные не меняет, но отменяется так же. */
export interface ViewAction {
  undo(): void; redo(): void;
  /** Не про сцену здания (например, правка своей подложки) — при выходе из режима здания остаётся в истории. */
  keep?: boolean;
}
/** Шаг истории — одна или несколько правок, отменяемых вместе, или действие интерфейса. */
type Step = Entry[] | ViewAction;
const isView = (s: Step): s is ViewAction => !Array.isArray(s);

/** Правка в составе одного шага: новые теги и/или геометрия. */
export interface ObjectEdit {
  key: string;
  tags?: Tags;
  polygons?: Polygon[];
  /** Новый состав членов отношения. */
  members?: OsmMember[];
  /** Новые узлы пути-члена; null — путь снова сам несёт полигон. */
  line?: Line | null;
  /** Новый объект (рассечение): создаётся в этом же шаге. */
  create?: Tagged;
  /** Удалить объект (созданный в сессии — просто отменить его создание). */
  delete?: boolean;
}

/** Состояние сессии для автосохранения (IndexedDB): простые данные, без действий интерфейса в истории. */
export interface SessionSnapshot {
  features: Tagged[];
  original: [string, Tags][];
  originalMembers: [string, OsmMember[]][];
  originalGeometry: [string, Polygon[]][];
  originalLine: [string, Line][];
  created: string[]; alive: string[]; deleted: string[];
  undo: Entry[][]; redo: Entry[][];
}

/**
 * Правки поверх данных: исходные теги, состав и геометрия, текущие и история шагов для undo/redo.
 * Теги меняются на месте — рендер и панель всегда видят текущее состояние.
 */
export class EditSession {
  private applyingAutoFix = false;

  /** Synchronous validator commits only; async fixes enter this scope after awaiting their data. */
  withAutoFix<T>(edit: () => T): T {
    const previous = this.applyingAutoFix;
    this.applyingAutoFix = true;
    try { return edit(); } finally { this.applyingAutoFix = previous; }
  }

  private annotateAutoFix(step: Entry[]) {
    if (!this.applyingAutoFix) return;
    for (const e of step) if (e.before && e.after) {
      e.autoFixTags = [...new Set([...Object.keys(e.before), ...Object.keys(e.after)])]
        .filter(tag => e.before![tag] !== e.after![tag]);
    }
  }

  /** Latest effective writer must be an auto-fix, and the result must still differ from the baseline. */
  fixedTags(key: string): string[] {
    const current = this.get(key)?.tags, original = this.original.get(key);
    if (!current || !original || this.created.has(key)) return [];
    const seen = new Set<string>(), fixed: string[] = [];
    for (const step of [...this.undoStack].reverse()) {
      if (isView(step)) continue;
      for (const e of [...step].reverse()) {
        if (e.key !== key || !e.before || !e.after) continue;
        for (const tag of new Set([...Object.keys(e.before), ...Object.keys(e.after)])) {
          if (e.before[tag] === e.after[tag] || seen.has(tag)) continue;
          seen.add(tag);
          if (e.autoFixTags?.includes(tag) && current[tag] === e.after[tag] && current[tag] !== original[tag]) fixed.push(tag);
        }
      }
    }
    return fixed;
  }
  private readonly features = new Map<string, Tagged>();
  private readonly original = new Map<string, Tags>();
  private readonly originalMembers = new Map<string, OsmMember[]>();
  private readonly originalGeometry = new Map<string, Polygon[]>();
  private readonly originalLine = new Map<string, Line>();
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  /** Действие интерфейса, отменяемое вместе с шагом правок (подложка, сдвинутая вместе с частями). */
  private readonly attached = new WeakMap<Entry[], ViewAction>();
  /** Созданные в сессии объекты и те из них, что сейчас существуют (создание можно отменить). */
  private readonly created = new Set<string>();
  private readonly alive = new Set<string>();
  /** Удалённые объекты из данных (созданные при удалении просто перестают существовать). */
  private readonly deleted = new Set<string>();

  constructor(features: Tagged[], private readonly onChange: (keys: string[]) => void) {
    for (const f of features) this.track(f);
  }

  /** Снимок для автосохранения. Действия интерфейса из истории выпадают — после перезагрузки их не к чему применить. */
  snapshot(): SessionSnapshot {
    const data = (steps: Step[]) => steps.filter((st): st is Entry[] => !isView(st));
    return {
      features: [...this.features.values()],
      original: [...this.original], originalMembers: [...this.originalMembers],
      originalGeometry: [...this.originalGeometry], originalLine: [...this.originalLine],
      created: [...this.created], alive: [...this.alive], deleted: [...this.deleted],
      undo: data(this.undoStack), redo: data(this.redoStack),
    };
  }

  /** Вернуть сохранённое состояние (сессия должна быть пустой). Ключи восстановленных объектов. */
  restore(s: SessionSnapshot): string[] {
    for (const f of s.features) this.features.set(f.key, f);
    for (const [k, v] of s.original) this.original.set(k, v);
    for (const [k, v] of s.originalMembers) this.originalMembers.set(k, v);
    for (const [k, v] of s.originalGeometry) this.originalGeometry.set(k, v);
    for (const [k, v] of s.originalLine) this.originalLine.set(k, v);
    for (const k of s.created) this.created.add(k);
    for (const k of s.alive) this.alive.add(k);
    for (const k of s.deleted) this.deleted.add(k);
    this.undoStack = s.undo;
    this.redoStack = s.redo;
    return [...this.features.keys()];
  }

  /** Начать отслеживать объект (если ещё не отслеживается): его текущее состояние становится исходным. */
  track(entity: Tagged): Tagged {
    const known = this.features.get(entity.key);
    if (known) {
      // Indoor objects can initially be tracked for tags only. Attach newly loaded geometry
      // as the baseline without replacing tags or adding an undo step.
      if (!known.polygons && !known.line) {
        if (entity.line) { known.line = entity.line; this.originalLine.set(entity.key, entity.line); }
        else if (entity.polygons) { known.polygons = entity.polygons; this.originalGeometry.set(entity.key, entity.polygons); }
      }
      if (!known.relMembers && entity.relMembers) {
        known.relMembers = entity.relMembers;
        this.originalMembers.set(entity.key, entity.relMembers.map(m => ({ ...m })));
      }
      return known;
    }
    this.features.set(entity.key, entity);
    this.original.set(entity.key, { ...entity.tags });
    if (entity.relMembers) this.originalMembers.set(entity.key, entity.relMembers.map((m) => ({ ...m })));
    if (entity.polygons) this.originalGeometry.set(entity.key, entity.polygons);
    if (entity.line) this.originalLine.set(entity.key, entity.line);
    return entity;
  }

  /** Объект создан, удалён, изменён или есть в шагах истории (отменённых тоже). */
  touched(key: string): boolean {
    return this.created.has(key) || this.deleted.has(key) || (this.has(key) && this.isChanged(key)) ||
      [...this.undoStack, ...this.redoStack].some((step) => !isView(step) && step.some((entry) => entry.key === key));
  }

  /** Обновить исходное состояние объекта, если его ещё не затрагивали правки или история. */
  refresh(entity: Tagged): boolean {
    const key = entity.key;
    if (this.touched(key)) return false;
    this.features.delete(key);
    this.original.delete(key);
    this.originalMembers.delete(key);
    this.originalGeometry.delete(key);
    this.originalLine.delete(key);
    this.track(entity);
    return true;
  }

  /** Отслеживается ли объект (созданный и отменённый — тоже). */
  has(key: string): boolean {
    return this.features.has(key);
  }

  /** Существующие отслеживаемые отношения, в составе которых есть объект key. */
  parentsOf(key: string): Tagged[] {
    return [...this.features.values()].filter((f) => !this.deleted.has(f.key) &&
      f.relMembers?.some((m) => `${m.type}/${m.ref}` === key));
  }

  /** Заменить членов отношения (шаг истории). */
  setMembers(key: string, members: OsmMember[]) {
    const f = this.get(key);
    if (!f?.relMembers || sameMembers(f.relMembers, members)) return;
    const tags = { ...f.tags };
    this.push([{ key, before: tags, after: tags, mBefore: f.relMembers, mAfter: members }]);
  }

  /** Объекты (из данных и сессии), в кольцах или пути которых есть узлы ids: для propagateMoves. */
  private nodeOwners?: (ids: Set<number>) => Tagged[];
  setNodeOwners(fn: (ids: Set<number>) => Tagged[]) { this.nodeOwners = fn; }

  /**
   * Узел общий у нескольких объектов: правка, сдвинувшая его в одном, сдвигает его и у остальных — тем же шагом
   * истории. Иначе сцена рисует соседей по-старому, а после отправки они меняются незаметно.
   */
  private propagateMoves(edits: ObjectEdit[]): ObjectEdit[] {
    if (!this.nodeOwners) return edits;
    const moved = new Map<number, LonLat>();
    for (const e of edits) {
      if (e.create || e.delete || (!e.polygons && !e.line)) continue;
      const f = this.get(e.key);
      if (!f) continue;
      const was = f.line ? lineCoords(f.line) : nodeCoords(f.polygons ?? []);
      const now = e.line ? lineCoords(e.line) : e.polygons ? nodeCoords(e.polygons) : new Map<number, LonLat>();
      for (const [id, to] of now) {
        const from = was.get(id);
        if (from && (from[0] !== to[0] || from[1] !== to[1])) moved.set(id, to);
      }
    }
    if (!moved.size) return edits;
    const keys = new Set(edits.map((e) => e.key));
    const out = [...edits];
    const at = (id: number, c: LonLat) => moved.get(id) ?? c;
    for (const o of this.nodeOwners(new Set(moved.keys()))) {
      if (keys.has(o.key) || this.deleted.has(o.key)) continue;
      keys.add(o.key);
      const f = this.get(o.key) ?? this.track(o);
      if (f.line) {
        out.push({ key: o.key, line: { ids: f.line.ids, coords: f.line.ids.map((id, i) => at(id, f.line!.coords[i])) } });
      } else if (f.polygons) {
        out.push({ key: o.key, polygons: f.polygons.map((p) => ({ ...p,
          outer: p.outer.map((c, i) => at(p.outerIds?.[i] ?? NaN, c)),
          inners: p.inners.map((r, j) => r.map((c, i) => at(p.innerIds?.[j]?.[i] ?? NaN, c))) })) });
      }
    }
    return out;
  }

  /** Несколько правок тегов и геометрии одним шагом истории (перемещение группы объектов). */
  /** Отношения вне сессии (indoor-мультиполигоны здания), в составе которых путь key: их ключи. */
  extraParents?: (key: string) => string[];

  /**
   * Путь, который ещё нужен другому отношению, не удаляется: шаг, переписавший кольца одних отношений, иначе
   * рвал кольцо соседнего (way/1312885597 в relation/17999997).
   */
  private keepSharedWays(edits: ObjectEdit[]): ObjectEdit[] {
    const gone = new Set(edits.filter((e) => e.delete).map((e) => e.key));
    const members = new Map<string, OsmMember[] | undefined>();
    for (const e of edits) {
      if (e.members) members.set(e.key, e.members);
      else if (e.create?.relMembers) members.set(e.key, e.create.relMembers);
    }
    const keeps = (rel: string, way: string) => !gone.has(rel)
      && (members.get(rel) ?? this.features.get(rel)?.relMembers)?.some((m) => `${m.type}/${m.ref}` === way) !== false;
    return edits.filter((e) => {
      if (!e.delete || !e.key.startsWith('way/')) return true;
      const parents = [...this.parentsOf(e.key).map((p) => p.key), ...(this.extraParents?.(e.key) ?? [])];
      return !parents.some((rel) => keeps(rel, e.key));
    });
  }

  /** merge — дописать в последний шаг истории (следствие только что сделанной правки, отменяется вместе с ней). */
  /** После каждой правки (не дописанной в шаг): следствия, которые редактор достраивает сам. */
  afterEdit?: (edits: ObjectEdit[]) => void;
  /** Committed data operations only: excludes undo/redo, restore, saved baselines and view history. */
  onEdit?: () => void;
  /** Проверка шага до применения: строка — шаг отклонён (ничего не меняется), причина — пользователю. */
  guard?: (edits: ObjectEdit[]) => string | undefined;
  editMany(edits: ObjectEdit[], merge = false) {
    edits = this.keepSharedWays(this.propagateMoves(edits));
    const refused = this.guard?.(edits);
    if (refused) throw new Error(refused);
    const step: Entry[] = [];
    for (const e of edits) {
      if (e.create) {
        const c = e.create;
        this.features.set(c.key, c);
        this.original.set(c.key, {});
        if (c.relMembers) this.originalMembers.set(c.key, []);
        this.created.add(c.key);
        step.push({ key: c.key, before: null, after: { ...c.tags }, gAfter: c.polygons, lAfter: c.line });
        continue;
      }
      const f = this.get(e.key);
      if (!f) continue;
      if (e.delete) {
        step.push({ key: e.key, before: { ...f.tags }, after: null, ...(e.polygons ? { gBefore: f.polygons, gAfter: e.polygons } : {}) });
        continue;
      }
      const tags = e.tags ?? f.tags;
      step.push({ key: e.key, before: { ...f.tags }, after: { ...tags },
        ...(e.polygons ? { gBefore: f.polygons, gAfter: e.polygons } : {}),
        ...(e.line !== undefined ? { lBefore: f.line ?? null, lAfter: e.line } : {}),
        ...(e.members ? { mBefore: f.relMembers, mAfter: e.members } : {}) });
    }
    if (!step.length) return;
    const last = this.undoStack.at(-1);
    if (merge && last && !isView(last)) {
      this.annotateAutoFix(step);
      for (const e of step) this.apply(e.key, e.after, e.mAfter, e.gAfter, e.lAfter);
      last.push(...step);
      this.redoStack = [];
      this.onEdit?.();
      this.notify(step);
    } else {
      this.push(step);
      this.afterEdit?.(edits);
    }
  }

  private membersChanged(key: string): boolean {
    const f = this.features.get(key);
    const orig = this.originalMembers.get(key);
    return !!f?.relMembers && !!orig && !sameMembers(orig, f.relMembers);
  }

  /** Узлы, сдвинутые относительно исходной геометрии (по id: список узлов мог измениться). */
  private nodeMoves(key: string): NodeMove[] {
    const f = this.features.get(key);
    const orig = this.originalGeometry.get(key), originalLine = this.originalLine.get(key);
    if (!f) return [];
    if (f.line ? f.line === originalLine : !f.polygons || (!orig && !originalLine) || f.polygons === orig) return [];
    const was = originalLine ? new Map(originalLine.ids.map((id,i) => [id, originalLine.coords[i]] as const)) : nodeCoords(orig ?? []);
    const now = f.line ? new Map(f.line.ids.map((id,i) => [id, f.line!.coords[i]] as const)) : nodeCoords(f.polygons ?? []);
    const moves: NodeMove[] = [];
    for (const [id, to] of now) {
      const from = was.get(id);
      if (from && (from[0] !== to[0] || from[1] !== to[1])) moves.push({ id, from, to });
    }
    return moves;
  }

  /** Список узлов пути (замкнутый) — только у путей из одного кольца. */
  private wayNodes(key: string): { before: number[]; after: number[] } | undefined {
    const f = this.features.get(key);
    const ring = (ps: Polygon[] | undefined) => (ps?.length === 1 && ps[0].outerIds ? [...ps[0].outerIds, ps[0].outerIds[0]] : undefined);
    if (f?.line) {
      const after = f.line.ids;
      // Путь-здание, ставший путём-членом мультиполигона: «было» — его кольцо
      const before = this.created.has(key) ? [] : this.originalLine.get(key)?.ids ?? ring(this.originalGeometry.get(key));
      if (!before || (before.length === after.length && before.every((id, i) => id === after[i]))) return;
      return { before, after };
    }
    if (!f?.polygons || !key.startsWith('way/')) return;
    const after = ring(f.polygons);
    if (!after) return;
    const before = this.created.has(key) ? [] : this.originalLine.get(key)?.ids ?? ring(this.originalGeometry.get(key));
    if (!before || (before.length === after.length && before.every((id, i) => id === after[i]))) return;
    return { before, after };
  }

  /** Отслеживаемый объект как есть — и созданный, но отменённый (для восстановления связей после вставки). */
  tracked(key: string): Tagged | undefined {
    return this.features.get(key);
  }

  /** Откуда отрезан путь — и у исчезнувшего из сессии куска (цепочка разрезов до серверного пути не рвётся). */
  splitFromOf(key: string): number | undefined {
    return this.features.get(key)?.splitFrom;
  }

  get(key: string): Tagged | undefined {
    return this.exists(key) ? this.features.get(key) : undefined;
  }

  private exists(key: string): boolean {
    return !this.deleted.has(key) && (!this.created.has(key) || this.alive.has(key));
  }

  /** Объект из данных удалён в сессии. */
  isDeleted(key: string): boolean {
    return this.deleted.has(key);
  }

  /** Отслеживаемые пути-члены мультиполигонов (существующие сейчас). */
  lineEntities(): Tagged[] {
    return [...this.features.values()].filter((f) => f.line && this.exists(f.key));
  }

  /** Созданные в сессии и существующие сейчас объекты. */
  createdAlive(): Tagged[] {
    return [...this.alive].map((k) => this.features.get(k)!).filter(Boolean);
  }

  isCreated(key: string): boolean {
    return this.created.has(key);
  }

  /** Добавить новый объект (шаг истории). */
  create(entity: Tagged) {
    this.features.set(entity.key, entity);
    this.original.set(entity.key, {});
    if (entity.relMembers) this.originalMembers.set(entity.key, []);
    this.created.add(entity.key);
    this.push([{ key: entity.key, before: null, after: { ...entity.tags } }]);
  }

  originalTags(key: string): Tags | undefined {
    return this.original.get(key);
  }

  /** Explicitly repair a mistaken tag baseline, retaining edits and geometry.
   * The missing initial tag edit is restored at the start of undo history.
   * Call only after reviewing the fresh server state, never as conflict auto-resolution.
   */
  correctTagBaseline(key: string, tags: Tags, version: number): boolean {
    const f = this.get(key), old = this.original.get(key);
    if (!f || !old || this.created.has(key) || sameTags(old, tags)) return false;
    this.original.set(key, { ...tags });
    f.version = version;
    this.undoStack.unshift([{ key, before: { ...tags }, after: { ...old } }]);
    this.onChange([key]);
    return true;
  }

  /** Записать значения тегов (undefined или '' — удалить тег). Один вызов — один шаг истории. */
  setTags(key: string, values: Record<string, string | undefined>) {
    const f = this.get(key);
    if (!f) return;
    const before = { ...f.tags };
    const after = { ...f.tags };
    for (const [tag, raw] of Object.entries(values)) {
      const v = raw?.trim();
      if (v) after[tag] = v;
      else delete after[tag];
    }
    if (sameTags(before, after)) return;
    this.push([{ key, before, after }]);
  }

  /** Вернуть объект к исходным тегам, составу и геометрии (тоже шаг истории). */
  revert(key: string) {
    const f = this.features.get(key);
    const orig = this.original.get(key);
    if (!f || !orig || (!this.deleted.has(key) && !this.isChanged(key))) return;
    if (this.created.has(key)) {
      const nodeId = Number(key.split('/')[1]);
      // A new object must not leave references to an absent temporary ID.
      if ([...this.features.values()].filter((other) => this.exists(other.key)).some((other) => other.key !== key && (
        other.relMembers?.some((m) => `${m.type}/${m.ref}` === key) ||
        (key.startsWith('node/') && (other.line?.ids.includes(nodeId) || other.polygons?.some((p) =>
          p.outerIds?.includes(nodeId) || p.innerIds?.some((ids) => ids.includes(nodeId)))))))) return false;
      this.editMany([{ key, delete: true }]);
      return true;
    }
    const members = this.membersChanged(key) ? this.originalMembers.get(key)!.map((m) => ({ ...m })) : undefined;
    const geometry = this.originalGeometry.get(key);
    const line = this.originalLine.get(key);
    // Узлы встают на место и у соседей, с которыми они общие
    const shared = geometry || line ? this.propagateMoves([{ key, ...(geometry ? { polygons: geometry } : {}), ...(line ? { line } : {}) }]).slice(1) : [];
    this.push([{ key, before: this.deleted.has(key) ? null : { ...f.tags }, after: { ...orig },
      ...(members ? { mBefore: f.relMembers, mAfter: members } : {}),
      ...(geometry ? { gBefore: f.polygons, gAfter: geometry } : {}),
      ...(line ? { lBefore: f.line, lAfter: line } : {}) },
      ...shared.map((e) => { const o = this.get(e.key)!; return { key: e.key, before: { ...o.tags }, after: { ...o.tags },
        ...(e.polygons ? { gBefore: o.polygons, gAfter: e.polygons } : {}), ...(e.line ? { lBefore: o.line ?? null, lAfter: e.line } : {}) }; })]);
    return true;
  }

  /** Discard one tag edit without changing the other edits on this object. */
  revertTag(key: string, tag: string) {
    if (this.created.has(key) || this.deleted.has(key)) return;
    const original = this.original.get(key);
    if (original) this.setTags(key, { [tag]: original[tag] });
  }

  /** Действие интерфейса в историю (уже выполнено): Cmd+Z его отменит. */
  pushView(action: ViewAction) {
    this.undoStack.push(action);
    this.redoStack = [];
    this.onChange([]);
  }

  /**
   * Правки edit и уже выполненное действие интерфейса — одним шагом истории; правок не вышло — только действие
   * (alone = false — тогда в историю ничего). true — действие прикреплено к шагу правок.
   */
  editWithView(action: ViewAction, edit: () => void, alone = true): boolean {
    const n = this.undoStack.length;
    edit();
    const last = this.undoStack.at(-1);
    if (this.undoStack.length > n && last && !isView(last)) { this.attached.set(last, action); return true; }
    if (alone) this.pushView(action);
    return false;
  }

  /** Убрать из истории действия интерфейса (например, при выходе из режима здания — они о его сцене). */
  dropViewActions() {
    const before = this.undoStack.length + this.redoStack.length;
    this.undoStack = this.undoStack.filter((s) => !isView(s) || s.keep);
    this.redoStack = this.redoStack.filter((s) => !isView(s) || s.keep);
    if (this.undoStack.length + this.redoStack.length !== before) this.onChange([]);
  }

  /** Есть ли в истории правки данных (а не только действия интерфейса). */
  hasDataHistory(): boolean {
    return [...this.undoStack, ...this.redoStack].some((s) => !isView(s));
  }

  undo(): string | undefined {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push(step);
    if (isView(step)) { step.undo(); this.onChange([]); return; }
    for (const e of [...step].reverse()) this.apply(e.key, e.before, e.mBefore, e.gBefore, e.lBefore);
    this.attached.get(step)?.undo();
    this.notify(step);
    return step[0].key;
  }

  redo(): string | undefined {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push(step);
    if (isView(step)) { step.redo(); this.onChange([]); return; }
    for (const e of step) this.apply(e.key, e.after, e.mAfter, e.gAfter, e.lAfter);
    this.attached.get(step)?.redo();
    this.notify(step);
    return step[0].key;
  }

  /** Apply successive geometry edits as one undo step; an error rolls the entire operation back. */
  combineEdits(edit: () => string | undefined): string | undefined {
    const depth = this.undoStack.length, redo = this.redoStack.slice();
    const rollback = () => {
      while (this.undoStack.length > depth) this.undo();
      this.redoStack = redo;
      this.onChange([]);
    };
    try {
      const error = edit();
      if (error) { rollback(); return error; }
      const steps = this.undoStack.slice(depth);
      if (steps.some(isView)) throw new Error('combineEdits requires data edits');
      this.undoStack.splice(depth, steps.length, ...(steps.length ? [(steps as Entry[][]).flat()] : []));
      this.onChange([]);
      return;
    } catch (error) { rollback(); throw error; }
  }

  /** Сколько шагов данных (не вида) можно отменить: глубина истории для фоновой проверки пакета. */
  editDepth() { return this.undoStack.filter((s) => !isView(s)).length; }
  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  /** Объекты, теги, состав или геометрия которых отличаются от исходных. */
  changes(): TagChange[] {
    const out: TagChange[] = [];
    for (const [key, f] of this.features) {
      if (this.deleted.has(key)) {
        const before = this.original.get(key)!;
        // Узлы пути — на случай, если удалять его нельзя (он нужен отношению, которого нет в данных редактора):
        // тогда отправка запишет его с этим списком узлов
        out.push({ key, feature: f, created: false, deleted: true, before, after: {}, wayNodes: f.line ? this.wayNodes(key) : undefined,
          diff: [{ tag: tr('(объект)'), from: tr('есть'), to: tr('удалён') }] });
        continue;
      }
      if (!this.exists(key)) continue;
      const before = this.original.get(key)!;
      const created = this.created.has(key);
      const members = this.membersChanged(key);
      const moves = this.nodeMoves(key);
      const nodes = this.wayNodes(key);
      if (!created && !members && !moves.length && !nodes && sameTags(before, f.tags)) continue;
      const tags = [...new Set([...Object.keys(before), ...Object.keys(f.tags)])].sort();
      const diff = tags.filter((t) => before[t] !== f.tags[t]).map((tag) => ({ tag, from: before[tag], to: f.tags[tag] }));
      if (members) {
        const orig = this.originalMembers.get(key)!;
        // '(члены)' — метка-данные: по ней main.ts показывает состав отношения, не переводим
        diff.push({ tag: '(члены)', from: String(orig.length), to: String(f.relMembers!.length) });
      }
      if (moves.length) diff.push({ tag: tr('(геометрия)'), from: '', to: tr('сдвинуто узлов: {n}', { n: moves.length }) });
      const coords = f.line ? new Map(f.line.ids.map((id, i) => [id, f.line!.coords[i]] as const)) : nodeCoords(f.polygons ?? []);
      const newNodes = nodes ? [...coords].filter(([id]) => id < 0).map(([id, at]) => ({ id, at })) : [];
      if (nodes && !created) diff.push({ tag: tr('(узлы)'), from: String(nodes.before.length - 1), to: String(nodes.after.length - 1) });
      out.push({ key, feature: f, created, before, after: { ...f.tags }, diff,
        members: members ? f.relMembers : undefined, membersBefore: members ? this.originalMembers.get(key) : undefined,
        nodeMoves: moves.length ? moves : undefined, wayNodes: nodes, newNodes: newNodes.length ? newNodes : undefined });
    }
    return out;
  }

  isChanged(key: string, tag?: string): boolean {
    const f = this.get(key);
    const orig = this.original.get(key);
    if (!f || !orig) return false;
    // Новый объект изменён целиком; по отдельным тегам «было» нет — не помечаем
    if (this.created.has(key)) return !tag;
    if (!tag && (this.membersChanged(key) || this.nodeMoves(key).length || this.wayNodes(key))) return true;
    return tag ? f.tags[tag] !== orig[tag] : !sameTags(f.tags, orig);
  }

  /**
   * После загрузки: временные (отрицательные) id узлов и путей стали настоящими — заменяем их в геометрии
   * и в членах отношений (до markSaved: иначе исходный состав отношения разойдётся с текущим).
   */
  remapIds(nodes: Map<number, number>, ways: Map<number, number>) {
    if (!nodes.size && !ways.size) return;
    const ids = (a?: number[]) => a?.map((id) => nodes.get(id) ?? id);
    const polys = (ps: Polygon[]) => ps.map((p) => ({ ...p, outerIds: ids(p.outerIds), innerIds: p.innerIds?.map((r) => ids(r)!) }));
    const members = (ms: OsmMember[]) => ms.map((m) => (m.type === 'way' && ways.has(m.ref) ? { ...m, ref: ways.get(m.ref)! } : m));
    const line = (l: Line) => ({ ids: ids(l.ids)!, coords: l.coords });
    for (const [key, f] of this.features) {
      if (f.line) f.line = line(f.line);
      const ol = this.originalLine.get(key);
      if (ol) this.originalLine.set(key, line(ol));
      if (f.splitFrom !== undefined && ways.has(f.splitFrom)) f.splitFrom = ways.get(f.splitFrom);
      if (f.polygons) f.polygons = polys(f.polygons);
      if (f.relMembers) f.relMembers = members(f.relMembers);
      const og = this.originalGeometry.get(key);
      if (og) this.originalGeometry.set(key, polys(og));
      const om = this.originalMembers.get(key);
      if (om) this.originalMembers.set(key, members(om));
    }
  }

  /**
   * После загрузки в OSM: записанное становится исходным, версии — новыми.
   * История очищается — отменять уже отправленное нельзя.
   */
  markSaved(saved: Map<string, { version: number; tags: Tags; newKey?: string }>, deleted: string[] = []) {
    // Удалённые на сервере — больше не отслеживаем
    for (const key of deleted) {
      this.deleted.delete(key);
      this.features.delete(key);
      this.original.delete(key);
      this.originalMembers.delete(key);
      this.originalGeometry.delete(key);
      this.originalLine.delete(key);
    }
    for (const [oldKey, { version, tags, newKey }] of saved) {
      const f = this.features.get(oldKey);
      if (!f) continue;
      // Созданный объект получил настоящий id
      let key = oldKey;
      if (newKey) {
        key = f.key = newKey;
        this.features.delete(oldKey);
        this.original.delete(oldKey);
        this.originalMembers.delete(oldKey);
        this.originalGeometry.delete(oldKey);
        this.originalLine.delete(oldKey);
        this.created.delete(oldKey);
        this.alive.delete(oldKey);
        this.features.set(key, f);
      }
      f.version = version;
      // Удалённый у нас путь, который сервер сохранил для чужого отношения (теги сняты), — больше не удалён
      this.deleted.delete(key);
      this.original.set(key, { ...tags });
      if (f.relMembers) this.originalMembers.set(key, f.relMembers.map((m) => ({ ...m })));
      if (f.polygons) this.originalGeometry.set(key, f.polygons);
      if (f.line) this.originalLine.set(key, f.line);
      f.splitFrom = undefined;
      for (const t of Object.keys(f.tags)) delete f.tags[t];
      Object.assign(f.tags, tags);
    }
    for (const f of this.features.values()) if (f.commentBuildingKey) {
      const parent = saved.get(f.commentBuildingKey);
      if (parent?.newKey) f.commentBuildingKey = parent.newKey;
      else if (deleted.includes(f.commentBuildingKey)) f.commentBuildingKey = undefined;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.onChange([...[...saved].map(([k, s]) => s.newKey ?? k), ...deleted]);
  }

  /**
   * Перед шагом истории: объект, который создаётся в том же шаге (отношение здания без отношения, чьих членов
   * правят), — отменяется вместе с правкой.
   */
  beforeStep?: (keys: string[]) => Tagged | undefined;

  private push(step: Entry[]) {
    this.annotateAutoFix(step);
    const c = this.beforeStep?.(step.map((e) => e.key));
    if (c && !this.features.has(c.key)) {
      this.features.set(c.key, c);
      this.original.set(c.key, {});
      if (c.relMembers) this.originalMembers.set(c.key, []);
      this.created.add(c.key);
      step = [{ key: c.key, before: null, after: { ...c.tags } }, ...step];
    }
    // Апсида без roof:direction — пишем то, что построено: другие редакторы угадывают торец иначе
    for (const e of step) {
      if (!e.after || e.after['roof:direction'] !== undefined) continue;
      const dir = apseDirection(e.after, e.gAfter ?? this.features.get(e.key)?.polygons);
      if (dir !== undefined) e.after = { ...e.after, 'roof:direction': dir };
    }
    this.undoStack.push(step);
    this.redoStack = [];
    for (const e of step) this.apply(e.key, e.after, e.mAfter, e.gAfter, e.lAfter);
    this.onEdit?.();
    this.notify(step);
  }

  private notify(step: Entry[]) {
    this.onChange([...new Set(step.map((e) => e.key))]);
  }

  private apply(key: string, tags: Tags | null, members?: OsmMember[], polygons?: Polygon[], line?: Line | null) {
    const f = this.features.get(key)!;
    if (members) f.relMembers = members;
    if (polygons) f.polygons = polygons;
    if (line) f.line = line;
    else if (line === null) delete f.line;
    if (this.created.has(key)) {
      if (tags) this.alive.add(key);
      else { this.alive.delete(key); return; }
    } else if (tags) this.deleted.delete(key);
    else { this.deleted.add(key); return; }
    // Меняем объект тегов на месте — на него ссылаются рендер и панель.
    // Копия: tags может быть тем же объектом, что f.tags (при создании), — иначе очистка сотрёт и источник
    tags = { ...tags };
    for (const t of Object.keys(f.tags)) delete f.tags[t];
    Object.assign(f.tags, tags);
  }
}

/** id узла → координаты по всем кольцам (без id — пропускаем). */
function lineCoords(l: Line): Map<number, LonLat> {
  return new Map(l.ids.map((id, i) => [id, l.coords[i]] as const));
}

function nodeCoords(polys: Polygon[]): Map<number, LonLat> {
  const out = new Map<number, LonLat>();
  for (const p of polys) {
    p.outerIds?.forEach((id, i) => out.set(id, p.outer[i]));
    p.inners.forEach((r, j) => p.innerIds?.[j]?.forEach((id, i) => out.set(id, r[i])));
  }
  return out;
}

function sameMembers(a: OsmMember[], b: OsmMember[]): boolean {
  return a.length === b.length && a.every((m, i) => m.type === b[i].type && m.ref === b[i].ref && m.role === b[i].role);
}

function sameTags(a: Tags, b: Tags): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
}
