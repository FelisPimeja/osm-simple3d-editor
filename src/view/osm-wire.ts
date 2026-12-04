import { type ExpressionSpecification, type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import type { Wire } from '../osm/wire';
import type { TagChange } from '../edit/session';

/**
 * Отладочный слой «Каркас OSM»: все точки и линии ответа /map загруженных тайлов как есть — линиями и точками
 * в плоскости земли. Клик выбирает объект (подсветка, ключи во всплывающей карточке); клик по участнику
 * отношения показывает и отношения, где он состоит. Свойства — в панели свойств (main.ts). Правки сессии — поверх
 * серверного: изменённые, созданные, удалённые и задетые сдвигом общих узлов объекты выделены цветом.
 */
const SRC = 'osm-wire';
const L_LINE = 'osm-wire-lines', L_DEL_LINE = 'osm-wire-deleted', L_NODE = 'osm-wire-nodes', L_SEL_LINE = 'osm-wire-sel-lines', L_SEL_NODE = 'osm-wire-sel-nodes';
/** Радиус попадания кликом, px. */
const HIT_PX = 5;

type Tags = Record<string, string>;
/**
 * Состояние объекта относительно сервера: changed — правился сам, created — новый, deleted — удалён (серверная
 * геометрия пунктиром), affected — сам не правился, но его узлы сдвинуты правкой другого объекта (общие узлы).
 */
type Status = 'changed' | 'created' | 'deleted' | 'affected';
interface Obj { key: string; tags?: Tags; version?: number; nodes?: number; closed?: boolean; members?: { type: string; ref: number; role: string }[]; status?: Status; diff?: TagChange['diff'] }

export class OsmWire {
  private enabled = false;
  private objects = new Map<string, Obj>();
  /** Отношения, где состоит объект: ключ участника → ключи отношений. */
  private parents = new Map<string, string[]>();
  private selected: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly map: MlMap, private readonly wires: () => { tiles: Map<string, Wire>; missing: string[] },
    private readonly refreshMissing: () => number, private readonly changes: () => TagChange[]) {
  }

  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) { this.install(); this.refreshMissing(); this.update(); }
    else { this.select([]); this.onUpdate?.(); this.uninstall(); }
  }

  /** Данные тайлов поменялись — пересобрать (с задержкой: тайлы приходят пачками). */
  changed() {
    if (!this.enabled || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.update(); }, 300);
  }

  private install() {
    const m = this.map;
    if (!m.isStyleLoaded()) { m.once('idle', () => { if (this.enabled) { this.install(); this.update(); } }); return; }
    if (m.getSource(SRC)) return;
    m.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'key' });
    const sel: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
    // Зум — верхним выражением; правленые — вдвое толще
    const thick: ExpressionSpecification = ['case', ['has', 'status'], 2, 1];
    const width: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 14, ['*', 0.5, thick], 18, ['*', 1.5, thick]];
    const status = (v: string, other: unknown): ExpressionSpecification => ['match', ['get', 'status'], 'changed', '#e07b00', 'created', '#00a86b', 'deleted', '#d32f2f', 'affected', '#8e24aa', v === 'line' ? other as string : other as string];
    m.addLayer({ id: L_LINE, type: 'line', source: SRC, minzoom: 14, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!=', ['get', 'status'], 'deleted']],
      paint: { 'line-color': status('line', ['case', ['get', 'tagged'], '#1565c0', '#7a8aa0']), 'line-width': width } });
    // Удалённые — серверная геометрия пунктиром (line-dasharray не зависит от данных — свой слой)
    m.addLayer({ id: L_DEL_LINE, type: 'line', source: SRC, minzoom: 14, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['==', ['get', 'status'], 'deleted']],
      paint: { 'line-color': '#d32f2f', 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1, 18, 3], 'line-dasharray': [2, 2] } });
    m.addLayer({ id: L_NODE, type: 'circle', source: SRC, minzoom: 17, filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['case', ['has', 'status'], 3.5, ['get', 'tagged'], 3.5, ['>', ['get', 'ways'], 1], 2.5, 1.6],
        'circle-color': status('node', ['case', ['get', 'tagged'], '#c2185b', ['>', ['get', 'ways'], 1], '#2e7d32', '#455a64']),
        'circle-stroke-width': ['case', ['get', 'tagged'], 1, 0], 'circle-stroke-color': '#fff',
      } });
    // Подсветка выбранного — отдельными слоями поверх (у feature-state нет фильтра по слою)
    m.addLayer({ id: L_SEL_LINE, type: 'line', source: SRC, filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': '#ffd600', 'line-width': 4, 'line-opacity': ['case', sel, 1, 0] } });
    m.addLayer({ id: L_SEL_NODE, type: 'circle', source: SRC, filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 6, 'circle-color': '#ffd600', 'circle-stroke-color': '#000', 'circle-stroke-width': 1, 'circle-opacity': ['case', sel, 1, 0], 'circle-stroke-opacity': ['case', sel, 1, 0] } });
  }

  private uninstall() {
    const m = this.map;
    for (const id of [L_SEL_NODE, L_SEL_LINE, L_NODE, L_DEL_LINE, L_LINE]) if (m.getLayer(id)) m.removeLayer(id);
    if (m.getSource(SRC)) m.removeSource(SRC);
    this.objects.clear();
    this.parents.clear();
  }

  private update() {
    const src = this.map.getSource(SRC) as GeoJSONSource | undefined;
    if (!this.enabled || !src) return;
    const { tiles } = this.wires();
    this.refreshMissing();
    const nodes = new Map<number, { lon: number; lat: number; tags?: Tags }>();
    const ways = new Map<number, Wire['ways'][number]>();
    const rels = new Map<number, Wire['relations'][number]>();
    for (const w of tiles.values()) {
      for (const n of w.nodes) nodes.set(n.id, n);
      for (const x of w.ways) ways.set(x.id, x);
      for (const r of w.relations) rels.set(r.id, r);
    }
    // Правки сессии поверх серверного: теги, удаление, состав отношений, сдвиги и новые узлы, список узлов пути
    const status = new Map<string, Status>(), diffs = new Map<string, TagChange['diff']>();
    const deletedWays = new Map<number, Wire['ways'][number]>();
    const changes = this.changes();
    for (const c of changes) for (const n of c.newNodes ?? []) nodes.set(n.id, { lon: n.at[0], lat: n.at[1] });
    const moved = new Set<number>();
    for (const c of changes) for (const mv of c.nodeMoves ?? []) {
      const n = nodes.get(mv.id);
      nodes.set(mv.id, { ...n, lon: mv.to[0], lat: mv.to[1] });
      moved.add(mv.id);
      status.set(`node/${mv.id}`, 'changed');
    }
    for (const c of changes) for (const n of c.newNodes ?? []) status.set(`node/${n.id}`, 'created');
    for (const c of changes) {
      const [type, sid] = c.key.split('/'), id = Number(sid);
      status.set(c.key, c.deleted ? 'deleted' : c.created ? 'created' : 'changed');
      diffs.set(c.key, c.diff);
      if (type === 'node') {
        if (c.deleted) continue; // серверная точка остаётся — красной
        const n = nodes.get(id);
        if (n) nodes.set(id, { ...n, tags: c.after });
      } else if (type === 'way') {
        const w = ways.get(id);
        const list = c.wayNodes?.after ?? w?.nodes;
        if (c.deleted) { if (w) deletedWays.set(id, w); ways.delete(id); continue; }
        if (list) ways.set(id, { id, version: w?.version ?? 0, nodes: list, tags: c.after });
      } else {
        const r = rels.get(id);
        if (c.deleted) continue;
        const members = c.members ?? r?.members;
        if (members) rels.set(id, { id, version: r?.version ?? 0, members, tags: c.after });
      }
    }
    const wayCount = new Map<number, number>();
    for (const w of ways.values()) for (const id of new Set(w.nodes)) wayCount.set(id, (wayCount.get(id) ?? 0) + 1);
    // Соседи: пути с общими сдвинутыми узлами, сами не правившиеся
    if (moved.size) for (const [id, w] of ways) if (!status.has(`way/${id}`) && w.nodes.some((n) => moved.has(n))) status.set(`way/${id}`, 'affected');
    const objects = new Map<string, Obj>(), parents = new Map<string, string[]>();
    const features: GeoJSON.Feature[] = [];
    const props = (key: string, tags: Tags | undefined, extra: object = {}) => {
      const st = status.get(key);
      return { key, tagged: !!tags && Object.keys(tags).length > 0, ...(st && { status: st }), ...extra };
    };
    for (const [id, n] of nodes) {
      const key = `node/${id}`;
      objects.set(key, { key, tags: n.tags, status: status.get(key), diff: diffs.get(key) });
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [n.lon, n.lat] }, properties: props(key, n.tags, { ways: wayCount.get(id) ?? 0 }) });
    }
    const wayFeatures = (id: number, w: Wire['ways'][number], coord: (nid: number) => [number, number] | undefined) => {
      const key = `way/${id}`;
      const closed = w.nodes.length > 2 && w.nodes[0] === w.nodes[w.nodes.length - 1];
      objects.set(key, { key, tags: w.tags, version: w.version || undefined, nodes: w.nodes.length, closed, status: status.get(key), diff: diffs.get(key) });
      // Узлы за краем загруженного — разрыв линии; куски — отдельными линиями с одним ключом
      const parts: [number, number][][] = [[]];
      for (const nid of w.nodes) {
        const c = coord(nid);
        if (c) parts[parts.length - 1].push(c); else if (parts[parts.length - 1].length) parts.push([]);
      }
      for (const line of parts) if (line.length > 1) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: props(key, w.tags) });
    };
    const at = (nid: number): [number, number] | undefined => { const n = nodes.get(nid); return n && [n.lon, n.lat]; };
    for (const [id, w] of ways) wayFeatures(id, w, at);
    // Удалённый путь — по серверным координатам его узлов (сдвиги уже применены — для удалённого это всё равно
    // ближайшее к серверу, что есть)
    for (const [id, w] of deletedWays) wayFeatures(id, w, at);
    for (const [id, r] of rels) {
      const key = `relation/${id}`;
      objects.set(key, { key, tags: r.tags, version: r.version || undefined, members: r.members, status: status.get(key), diff: diffs.get(key) });
      for (const mb of r.members) {
        const mk = `${mb.type}/${mb.ref}`;
        const l = parents.get(mk);
        if (l) l.push(key); else parents.set(mk, [key]);
      }
    }
    this.objects = objects;
    this.parents = parents;
    src.setData({ type: 'FeatureCollection', features });
    // feature-state переживает setData — выбранное остаётся подсвеченным
    if (this.picked) { this.select([this.picked]); this.onUpdate?.(); }
  }

  /** Клик в точке экрана (px холста): попал в каркас — выбрать объект (onPick) и вернуть true. */
  pickAt(x: number, y: number): boolean {
    if (!this.enabled || !this.map.getLayer(L_LINE)) return false;
    const hits = this.map.queryRenderedFeatures([[x - HIT_PX, y - HIT_PX], [x + HIT_PX, y + HIT_PX]], { layers: [L_NODE, L_LINE, L_DEL_LINE] });
    if (!hits.length) return false;
    // Точка важнее линии, из точек — с тегами
    const pick = hits.find((h) => h.layer.id === L_NODE && h.properties.tagged) ?? hits.find((h) => h.layer.id === L_NODE) ?? hits[0];
    const key = String(pick.properties.key);
    // Повторный клик по выбранному — снять выбор
    if (key === this.picked) { this.select([]); this.onUpdate?.(); return true; }
    this.onPick?.(key);
    return true;
  }

  /** Клик выбрал объект каркаса: панель свойств (main.ts) снимает своё выделение и зовёт select. */
  onPick?: (key: string) => void;
  /** Каркас пересобран (тайлы, правки) — панель перерисовывает свойства выбранного. */
  onUpdate?: () => void;
  /** Выбранный объект (без участников отношения). */
  picked?: string;

  /** Выбрать объекты (отношение — подсвечиваются его загруженные участники). */
  select(keys: string[]) {
    this.picked = keys[0];
    const m = this.map;
    for (const k of this.selected) if (m.getSource(SRC)) m.setFeatureState({ source: SRC, id: k }, { selected: false });
    const all: string[] = [];
    for (const k of keys) {
      const o = this.objects.get(k);
      if (o?.members) for (const mb of o.members) all.push(`${mb.type}/${mb.ref}`); else all.push(k);
    }
    this.selected = all;
    for (const k of all) if (m.getSource(SRC)) m.setFeatureState({ source: SRC, id: k }, { selected: true });
  }

  /** Объект каркаса и отношения, где он состоит (с ролью) — для панели свойств. */
  info(key: string): { obj: Obj; parents: { key: string; type?: string; role: string }[] } | undefined {
    const obj = this.objects.get(key);
    if (!obj) return;
    const parents = (this.parents.get(key) ?? []).map((rk) => {
      const r = this.objects.get(rk);
      return { key: rk, type: r?.tags?.type, role: r?.members?.find((mb) => `${mb.type}/${mb.ref}` === key)?.role ?? '' };
    });
    return { obj, parents };
  }
}
