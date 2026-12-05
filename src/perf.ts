/**
 * Логирование производительности: медленные операции и зависания главного потока.
 * Включается в консоли: localStorage['osm3d.perf'] = '1' (и перезагрузка); в dev-сборке включено всегда.
 * Сводка — perfReport() в консоли (в dev); после первой загрузки печатается сама.
 */

const ENABLED = (() => {
  if (typeof window === 'undefined') return false; // тесты в Node
  try { return import.meta.env?.DEV || localStorage.getItem('osm3d.perf') === '1'; } catch { return false; }
})();

/** Операции дольше этого порога пишутся в консоль сразу, мс. */
const SLOW_MS = 30;

interface Stat { count: number; total: number; max: number }
const stats = new Map<string, Stat>();

/** Отметка времени последней замеренной операции (мс от начала загрузки страницы). */
let lastActivity = 0;
let loadReported = false;
let tilesStarted = false;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
/** Сколько тишины считать «загрузка закончилась», мс. */
const QUIET_MS = 3000;

/** Последние операции (конец, длительность, имя) — чтобы приписать зависание. */
const recent: [number, number, string][] = [];
/** Лента событий (в dev — window.perfLog): время от открытия, мс, имя, длительность, подпись. */
const timeline: [number, string, number, string?][] = [];
/** Отметка на ленте (без длительности): смена состояния, например индикатора. */
export function perfMark(label: string, detail?: string) {
  if (ENABLED) timeline.push([Math.round(performance.now()), label, 0, detail]);
}
function record(label: string, ms: number, detail?: string | (() => string)) {
  lastActivity = performance.now();
  if (ms >= 5 || label.startsWith('дороги')) timeline.push([Math.round(lastActivity), label, Math.round(ms), typeof detail === 'string' ? detail : undefined]);
  if (timeline.length > 5000) timeline.splice(0, 1000);
  recent.push([lastActivity, ms, label]);
  if (recent.length > 400) recent.splice(0, 200);
  // Тишину считаем только с первой сборки зданий: до неё грузятся стиль карты, шрифты, база и ответы API
  if (label.includes('треугольники')) tilesStarted = true;
  if (!loadReported && tilesStarted) { clearTimeout(quietTimer); quietTimer = setTimeout(reportLoad, QUIET_MS); }
  const s = stats.get(label) ?? stats.set(label, { count: 0, total: 0, max: 0 }).get(label)!;
  s.count++;
  s.total += ms;
  s.max = Math.max(s.max, ms);
  // Подпись считается только для медленных: у быстрых (тысячи зданий) это лишняя работа
  if (ms >= SLOW_MS) { const d = typeof detail === 'function' ? detail() : detail; console.warn(`[perf] ${label}: ${ms.toFixed(0)} мс${d ? ` (${d})` : ''}`); }
}

/** Замер синхронной операции. detail — строка или функция от результата (например, число объектов). */
export function timed<T>(label: string, fn: () => T, detail?: (r: T) => string): T {
  if (!ENABLED) return fn();
  const t = performance.now();
  const r = fn();
  record(label, performance.now() - t, detail && (() => detail(r)));
  return r;
}

/** Замер асинхронной операции или стадии, засечённой вручную (no-op, если логирование выключено). */
export function recordMs(label: string, ms: number, detail?: string) {
  if (ENABLED) record(label, ms, detail);
}

/** Замер промиса: время от вызова до результата. */
export async function timedAsync<T>(label: string, p: Promise<T>): Promise<T> {
  if (!ENABLED) return p;
  const t = performance.now();
  const r = await p;
  record(label, performance.now() - t);
  return r;
}

/**
 * Первая загрузка закончилась (QUIET_MS без замеренных операций): сводка в консоль. Время — от начала
 * загрузки страницы до последней операции; суммы асинхронных стадий (IndexedDB, воркеры) идут параллельно
 * с основным потоком и могут перекрываться.
 */
function reportLoad() {
  if (loadReported) return;
  loadReported = true;
  console.info(`[perf] загрузка: последняя операция через ${(lastActivity / 1000).toFixed(1)} с после открытия страницы`);
  loadSummary = { lastActivityMs: Math.round(lastActivity), rows: perfReport() };
  if (typeof window !== 'undefined') Object.assign(window, { perfLoad: loadSummary }); // тесты убирают подставной window
}

export function perfReport() {
  const rows = [...stats].map(([label, s]) => ({
    label, count: s.count, 'total, мс': Math.round(s.total), 'avg, мс': +(s.total / s.count).toFixed(1), 'max, мс': Math.round(s.max),
  }));
  rows.sort((a, b) => b['total, мс'] - a['total, мс']);
  console.table(rows);
  return rows;
}

/** Сводка первой загрузки (для чтения из консоли или автотестов): undefined, пока загрузка не закончилась. */
export let loadSummary: { lastActivityMs: number; rows: ReturnType<typeof perfReport> } | undefined;

export function perfReset() {
  stats.clear();
}

if (ENABLED) {
  // Зависания главного потока > 50 мс (Long Tasks API, Chrome/Edge) — с тем, что шло непосредственно перед ними
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        // Операции, закончившиеся внутри зависания (по сумме длительностей по имени)
        const inside = new Map<string, [number, number]>();
        for (const [end, ms, label] of recent) if (end >= e.startTime && end <= e.startTime + e.duration + 1) {
          const v = inside.get(label) ?? [0, 0]; v[0]++; v[1] += ms; inside.set(label, v);
        }
        const parts = [...inside].sort((a, b) => b[1][1] - a[1][1]).map(([l, [n, ms]]) => `${l} ×${n} ${ms.toFixed(0)} мс`);
        console.warn(`[perf] зависание ${e.duration.toFixed(0)} мс${parts.length ? ': ' + parts.join('; ') : ' (незамеренное)'}`);
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* браузер не поддерживает */ }
  Object.assign(window, { perfReport, perfReset, perfLog: timeline });
}
