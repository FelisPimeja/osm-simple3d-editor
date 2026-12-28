import { recordMs } from '../perf';
import type { RoadMeshData } from './road-geometry';

declare const __BUILD__: string;

const DB = 'osm-simple3d-road-cells';
const STORE = 'cells';
/** Сколько ячеек хранить; при превышении удаляются давно не нужные. */
const MAX_CELLS = 300;
/** Как часто обновлять отметку использования ячейки. */
const TOUCH_MS = 3_600_000;
const READ_TIMEOUT_MS = 2_000;

/**
 * Версия сборки дорог: ячейка, собранная другим кодом, не годится. В проде — номер сборки, в dev — хеш исходников
 * сборки (правка road-geometry сразу даёт новую версию, старые ячейки не подсовываются).
 */
const version: Promise<string> = import.meta.env.DEV
  ? Promise.all([import('./road-geometry.ts?raw'), import('./stair-profile.ts?raw'), import('./bridge-parapets.ts?raw'), import('./road-partition.ts?raw'), import('../osm/roads.ts?raw'), import('./road-geometry-worker.ts?raw')])
    .then((ms) => hash(ms.map((m) => m.default).join('\n')))
    .catch(() => `dev${Date.now()}`)
  : Promise.resolve(typeof __BUILD__ === 'string' ? __BUILD__ : '0');

function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

interface CellRecord { key: string; at: number; data: RoadMeshData }

/**
 * Постоянный кэш собранных ячеек слоя дорог (IndexedDB): перезагрузка страницы на том же месте не пересобирает
 * дороги. Ключ — хеш входов ячейки и версия сборки. Любая ошибка хранилища — считаем, что кэша нет.
 */
class RoadCellStore {
  private db?: Promise<IDBDatabase | undefined>;
  private opened?: IDBDatabase;
  private puts = 0;
  private v?: string;
  private unavailable = false;
  private pendingReads = 0;

  private open(): Promise<IDBDatabase | undefined> {
    this.db ??= new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('at', 'at');
        req.onsuccess = () => { this.opened = req.result; resolve(req.result); };
        req.onerror = () => resolve(undefined);
        req.onblocked = () => resolve(undefined);
      } catch { resolve(undefined); }
    });
    return this.db;
  }

  async get(key: string): Promise<RoadMeshData | undefined> {
    if (this.unavailable) return undefined;
    const started = performance.now();
    const progress = { opened: false, versionReady: false, transactionStarted: false, requestDone: false, transaction: 'pending' };
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.pendingReads++;
    try {
      return await Promise.race([
        this.read(key, progress, () => {
          if (timedOut) console.info('дороги: IndexedDB ответила после тайм-аута', JSON.stringify({
            key, elapsedMs: Math.round(performance.now() - started), ...progress,
          }));
        }),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            if (!this.unavailable) {
              timedOut = true;
              console.warn('дороги: кэш IndexedDB не ответил, продолжаем без него', JSON.stringify({
                key, elapsedMs: Math.round(performance.now() - started), pendingReads: this.pendingReads,
                visibility: document.visibilityState, ...progress,
              }));
            }
            this.unavailable = true;
            resolve(undefined);
          }, READ_TIMEOUT_MS);
        }),
      ]);
    } finally { clearTimeout(timer); this.pendingReads--; }
  }

  private async read(
    key: string,
    progress: { opened: boolean; versionReady: boolean; transactionStarted: boolean; requestDone: boolean; transaction: string },
    onSettled: () => void,
  ): Promise<RoadMeshData | undefined> {
    const t = performance.now();
    const [db, v] = await Promise.all([
      this.open().then(db => { progress.opened = true; return db; }),
      version.then(v => { progress.versionReady = true; return v; }),
    ]);
    this.v = v;
    if (!db || this.unavailable) { onSettled(); return undefined; }
    const rec = await new Promise<CellRecord | undefined>((resolve) => {
      try {
        // Чтение — в readonly: readwrite-транзакции идут строго по очереди, и чтения нужных ячеек ждали за записями
        // (и перезаписями) мегабайтных ненужных
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(`${v}|${key}`);
        progress.transactionStarted = true;
        tx.oncomplete = () => { progress.transaction = 'complete'; };
        tx.onabort = () => {
          progress.transaction = tx.error?.name ?? 'aborted';
          resolve(undefined);
        };
        req.onsuccess = () => {
          progress.requestDone = true;
          const r = req.result as CellRecord | undefined;
          // Отметка использования (давно не нужные вытесняются первыми) — не чаще раза в TOUCH_MS: это перезапись всей ячейки
          if (!this.unavailable && r && Date.now() - r.at > TOUCH_MS) { try { db.transaction(STORE, 'readwrite').objectStore(STORE).put({ ...r, at: Date.now() }); } catch { /* нет хранилища */ } }
          resolve(r);
        };
        req.onerror = () => {
          progress.requestDone = true;
          progress.transaction = req.error?.name ?? 'request error';
          resolve(undefined);
        };
      } catch { resolve(undefined); }
    });
    onSettled();
    if (rec) recordMs('дороги: ячейка из IndexedDB', performance.now() - t);
    return rec?.data;
  }

  /** Записать ячейку. data копируется сразу (structured clone при put), дальше её можно менять. */
  put(key: string, data: RoadMeshData) {
    // Синхронно (база открыта и версия известна после первого get): копия снимается до того, как data уйдёт в сцену
    const db = this.opened, v = this.v;
    if (this.unavailable || !db || v === undefined) return;
    try {
      db.transaction(STORE, 'readwrite').objectStore(STORE).put({ key: `${v}|${key}`, at: Date.now(), data } satisfies CellRecord);
    } catch { return; }
    if (++this.puts % 20 === 0) void this.evict();
  }

  /** Оставить не больше MAX_CELLS ячеек: удалить давно не нужные (и ячейки прежних версий — они не читаются). */
  private async evict() {
    const db = await this.open();
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite'), s = tx.objectStore(STORE);
      const cnt = s.count();
      cnt.onsuccess = () => {
        let extra = cnt.result - MAX_CELLS;
        if (extra <= 0) return;
        // Курсор по ключам: openCursor читал бы каждую ячейку целиком
        const cur = s.index('at').openKeyCursor();
        cur.onsuccess = () => { const c = cur.result; if (!c || extra-- <= 0) return; s.delete(c.primaryKey); c.continue(); };
      };
    } catch { /* нет хранилища */ }
  }

  async clear() {
    const db = await this.open();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const req = db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      } catch { resolve(); }
    });
  }
}

export const roadCellStore = new RoadCellStore();
