import type { Wire } from '../osm/wire';
import { recordMs } from '../perf';
import type { BuildingGroup, Feature3D, IndoorFeature } from '../osm/model';
import type { TreeData } from '../osm/trees';
import type { PassageWay, RoadArea, RoadWay } from '../osm/roads';
import type { BarrierWay } from '../osm/barriers';
import type { ModelNode } from '../osm/model-nodes';

const STORE = 'overpass-tiles';
/** Версия формата записи: при изменении Feature3D старые записи игнорируются. */
// 5 — части отношений терялись при разборе (голая копия пути затирала теги): старые тайлы перезапрашиваем
// 6 — добавлены indoor-объекты (поэтажные планы); записи формата 5 читаются без них и обновляются в фоне
// 7 — догрузка indoor-мультиполигонов на границе тайла; записи 6 показываются и обновляются в фоне
// 8 — деревья и леса (trees); записи 7 показываются без деревьев и обновляются в фоне
// 9 — дороги для мостов и развязок (roads); записи 8 показываются без дорог и обновляются в фоне
// 10 — дороги в Overpass-запросе только при включённых мостах/тоннелях; без них roads не записываются (перекачка при включении)
// 11 — у отдельных деревьев сохраняются id и теги для выбора; старые тайлы обновляются в фоне
// 12 — у лесов и рядов деревьев сохраняются start_date/end_date (фильтр по дате OHM)
// 13 — входы (entrance=*) на контурах зданий; записи 12 показываются без них и обновляются в фоне
// 14 — indoor=yes на линейных объектах (дорожки) больше не площадка; записи 13 показываются и обновляются в фоне
// 15 — входы на стене объекта, не узлы его контура (дверь indoor-стены на фасаде); записи 14 обновляются в фоне
// 16 — арки (tunnel=building_passage, passages); записи 15 показываются без них и обновляются в фоне
// 17 — у арок id узлов (правка формы пути); записи 16 обновляются в фоне
// 18 — ограждения (barrier=wall/fence/hedge, barriers); записи 17 показываются без них и обновляются в фоне
// 19 — ворота и проходы на ограждениях (barriers[].gates); записи 18 показываются без них и обновляются в фоне
// 20 — узлы с моделями 3dmr (modelNodes); записи 19 показываются без них и обновляются в фоне
// 21 — в modelNodes и пути/отношения с 3dmr, не здания (крепость, мост); записи 20 обновляются в фоне
// 26 — арки без highway (tunnel=building_passage, как их создаёт редактор); записи 25 показываются и обновляются в фоне
// 27 — у деревьев подъём min_height (lift); записи 26 показываются и обновляются в фоне
// 30 — разделители для заполнения щелей (газоны, бордюры, ограждения); записи 29 показываются и обновляются в фоне
// 29 — площади покрытия дорог (roadAreas); записи 28 показываются и обновляются в фоне
// 28 — все дороги (слой дорог), а не только мосты, тоннели и подходы; записи 27 показываются и обновляются в фоне
// 31 — indoor-дорожки (highway с indoor=*) в roads; записи 30 показываются и обновляются в фоне
// 32 — лифты (узлы highway=elevator) на дорогах (roads[].elevators); записи 31 показываются и обновляются в фоне
// 33 — въезды (entrance=*, amenity=parking_entrance) на концах дорог (roads[].entrances)
const FORMAT = 33;
/** Роль члена, которая неизвестна (кеш старого формата): при отправке сверяемся с сервером только по type/ref. */
export const UNKNOWN_ROLE = '?';
/** Сколько тайлов хранить; при превышении удаляются самые старые. */
const MAX_TILES = 300;

interface TileRecord { key: string; format: number; fetchedAt: number; features: Feature3D[]; groups: BuildingGroup[]; indoor?: IndoorFeature[]; trees?: TreeData; roads?: RoadWay[]; roadAreas?: RoadArea[]; passages?: PassageWay[]; barriers?: BarrierWay[]; modelNodes?: ModelNode[]; via?: TileVia; wire?: Wire }

/** Откуда пришли данные тайла: OSM API (overpass — старые записи кеша, когда данные брались из Overpass). */
export type TileVia = 'overpass' | 'api';

/** roads — нет у записей до формата 9. */
export interface StoredTile { features: Feature3D[]; groups: BuildingGroup[]; indoor: IndoorFeature[]; trees?: TreeData; roads?: RoadWay[]; roadAreas?: RoadArea[]; passages?: PassageWay[]; barriers?: BarrierWay[]; modelNodes?: ModelNode[]; fetchedAt: number; via?: TileVia; wire?: Wire }

/**
 * Постоянный кеш тайлов (данные OSM API) в IndexedDB.
 * Любая ошибка (приватный режим, квота, заблокированное хранилище) не ломает работу —
 * просто считаем, что кеша нет.
 */
export class TileStore {
  private db?: Promise<IDBDatabase | undefined>;

  /** dbName — своя база на каждый сервер (боевой, тестовый). */
  constructor(private readonly dbName = 'osm-simple3d') {}

  private open(): Promise<IDBDatabase | undefined> {
    this.db ??= new Promise((resolve) => {
      const t = performance.now();
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore(STORE, { keyPath: 'key' });
          store.createIndex('fetchedAt', 'fetchedAt');
        };
        req.onsuccess = () => { recordMs('тайлы: открытие IndexedDB', performance.now() - t); resolve(req.result); };
        req.onerror = () => { console.warn('IndexedDB недоступна:', req.error); resolve(undefined); };
        req.onblocked = () => resolve(undefined);
      } catch (err) {
        console.warn('IndexedDB недоступна:', err);
        resolve(undefined);
      }
    });
    return this.db;
  }

  async get(key: string): Promise<StoredTile | undefined> {
    const rec = await this.request<TileRecord | undefined>('readonly', (s) => s.get(key), 'тайлы: запрос к IndexedDB');
    if (rec?.format === FORMAT) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, roadAreas: rec.roadAreas, passages: rec.passages, barriers: rec.barriers, modelNodes: rec.modelNodes, fetchedAt: rec.fetchedAt, via: rec.via, wire: rec.wire };
    if (rec?.format === 29 || rec?.format === 28 || rec?.format === 27 || rec?.format === 26 || rec?.format === 25 || rec?.format === 24 || rec?.format === 23 || rec?.format === 22 || rec?.format === 21 || rec?.format === 20) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, roadAreas: rec.roadAreas, passages: rec.passages, barriers: rec.barriers, modelNodes: rec.modelNodes, fetchedAt: 0, via: rec.via };
    if (rec?.format === 19) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, passages: rec.passages, barriers: rec.barriers, fetchedAt: 0, via: rec.via };
    if (rec?.format === 18) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, passages: rec.passages, barriers: rec.barriers, fetchedAt: 0, via: rec.via };
    if (rec?.format === 17) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, passages: rec.passages, fetchedAt: 0, via: rec.via };
    if (rec?.format === 16) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 15) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 14) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 13) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 12) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 11) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 10) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, roads: rec.roads, fetchedAt: 0, via: rec.via };
    if (rec?.format === 8 || rec?.format === 9) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], trees: rec.trees, fetchedAt: 0, via: rec.via };
    if (rec?.format === 7) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], fetchedAt: 0, via: rec.via };
    if (rec?.format === 6) return { features: rec.features, groups: rec.groups, indoor: rec.indoor ?? [], fetchedAt: 0, via: rec.via };
    if (rec?.format === 5) return { features: rec.features, groups: rec.groups, indoor: [], fetchedAt: 0, via: rec.via };
    // Формат 3 — группы без ролей: читаем (роли неизвестны) и считаем тайл устаревшим, чтобы он обновился в фоне
    if (rec?.format === 3) {
      const groups = rec.groups.map((g) => ({ ...g, roles: g.roles ?? g.members.map(() => UNKNOWN_ROLE) }));
      return { features: rec.features, groups, indoor: [], fetchedAt: 0 };
    }
    return undefined;
  }

  async put(key: string, { features, groups, indoor, trees, roads, roadAreas, passages, barriers, modelNodes, fetchedAt, via, wire }: StoredTile) {
    const rec: TileRecord = { key, format: FORMAT, fetchedAt, features, groups, indoor, trees, roads, roadAreas, passages, barriers, modelNodes, via, ...(wire && { wire }) };
    const ok = await this.request('readwrite', (s) => s.put(rec));
    if (ok === undefined) {
      // Скорее всего, квота: освобождаем половину и пробуем ещё раз
      await this.evict(Math.floor(MAX_TILES / 2));
      await this.request('readwrite', (s) => s.put(rec));
    }
    await this.evict(MAX_TILES);
  }

  /** Ключи всех сохранённых тайлов (формат записи не проверяется — при чтении устаревшая запись просто не найдётся). */
  async keys(): Promise<string[]> {
    return ((await this.request<IDBValidKey[]>('readonly', (s) => s.getAllKeys())) ?? []).map(String);
  }

  async count(): Promise<number> {
    return (await this.request<number>('readonly', (s) => s.count())) ?? 0;
  }

  async clear() {
    await this.request('readwrite', (s) => s.clear());
  }

  /** Оставляет не больше keep самых свежих тайлов. */
  private async evict(keep: number) {
    const total = await this.count();
    if (total <= keep) return;
    const db = await this.open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        let toDelete = total - keep;
        const cursor = tx.objectStore(STORE).index('fetchedAt').openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c || toDelete-- <= 0) return;
          c.delete();
          c.continue();
        };
        tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /** Выполняет запрос; undefined при любой ошибке. */
  /** label — замер самого запроса (от транзакции до ответа базы, без ожидания основного потока после него). */
  private async request<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest, label?: string): Promise<T | undefined> {
    const db = await this.open();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const t = performance.now();
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        let result: T | undefined;
        req.onsuccess = () => { result = req.result as T; if (label) recordMs(label, performance.now() - t); };
        tx.oncomplete = () => resolve(mode === 'readwrite' ? (result ?? (true as T)) : result);
        tx.onerror = tx.onabort = () => { console.warn('IndexedDB:', tx.error); resolve(undefined); };
      } catch (err) {
        console.warn('IndexedDB:', err);
        resolve(undefined);
      }
    });
  }
}
