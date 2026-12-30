/**
 * Подложки: векторная карта стиля сервера или спутниковые снимки поверх неё (под подписями и зданиями).
 * Только снимки, с которых разрешено обводить для OSM (editor-layer-index, permission_osm), с обязательной
 * атрибуцией. Bing не подключён: нужен свой ключ Bing Maps; Mapbox — только если в сборке задан VITE_MAPBOX_TOKEN.
 * Выбор хранится в localStorage (и в профиле на сервере — настройка simple3d:basemap, см. main.ts).
 */
import * as maplibregl from 'maplibre-gl';
import type { Map as MlMap, RasterTileSource } from 'maplibre-gl';
import { tr } from '../i18n';
import { offsetFields } from './layer-offset';

export interface Imagery {
  id: string;
  name: string;
  tiles: string[];
  tileSize: number;
  /** Последний зум с настоящими снимками; дальше — растягиваем (у Esri выше — заглушки «Map data not yet available»). */
  maxzoom: number;
  attribution: string;
  /** Esri Wayback: дата показанного выпуска. */
  release?: string;
  /** Из плагина (src/plugins.ts): id плагина. */
  plugin?: string;
  /** Лицензия не разрешает обводку для OSM — только для просмотра (подпись в меню). */
  viewOnly?: boolean;
  /** Нумерация рядов TMS (y снизу), как {-y} в editor-layer-index. */
  scheme?: 'tms';
  /** Первый зум со снимками. */
  minzoom?: number;
  /** Из каталога editor-layer-index (src/view/imagery-catalog.ts): строка в меню — только в зоне покрытия. */
  catalog?: boolean;
}

const ESRI_ATTRIBUTION = 'Esri, Maxar, Earthstar Geographics, GIS User Community · '
  + '<a href="https://wiki.openstreetmap.org/wiki/Esri" target="_blank" rel="noopener">Terms &amp; Feedback</a>';

const MAPBOX_TOKEN = import.meta.env?.VITE_MAPBOX_TOKEN ?? '';

export const IMAGERY: Imagery[] = [
  {
    id: 'esri',
    name: 'Esri World Imagery',
    tiles: ['https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false',
      'https://server.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false'],
    tileSize: 256,
    maxzoom: 19,
    attribution: ESRI_ATTRIBUTION,
  },
  {
    id: 'esri-clarity',
    name: 'Esri World Imagery (Clarity) Beta',
    tiles: ['https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false'],
    tileSize: 256,
    maxzoom: 19,
    attribution: ESRI_ATTRIBUTION,
  },
  ...(MAPBOX_TOKEN ? [{
    id: 'mapbox',
    name: 'Mapbox Satellite',
    tiles: [`https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${MAPBOX_TOKEN}`],
    tileSize: 512,
    maxzoom: 22,
    attribution: '<a href="https://www.mapbox.com/about/maps" target="_blank" rel="noopener">© Mapbox</a> · '
      + '<a href="https://www.mapbox.com/map-feedback/" target="_blank" rel="noopener">Terms &amp; Feedback</a>',
  }] : []),
];

/**
 * Esri World Imagery Wayback (src/view/wayback.ts) — для OpenHistoricalMap: выпуск по дате слайдера времени.
 * Адрес тайлов задаёт выбранный выпуск; пока список выпусков не загружен — пусто, слой не показывается.
 */
export const WAYBACK: Imagery = {
  id: 'esri-wayback',
  name: 'Esri Wayback',
  tiles: [],
  tileSize: 256,
  maxzoom: 19,
  attribution: ESRI_ATTRIBUTION,
};

const ALL_IMAGERY = [...IMAGERY, WAYBACK];
export const findImagery = (id: string) => ALL_IMAGERY.find((i) => i.id === id);

/** Снимки из плагинов (src/plugins.ts): добавляются в общий список; меню и слой — по событиям плагинов. */
export function registerImagery(im: Imagery) {
  if (!findImagery(im.id)) ALL_IMAGERY.push(im);
}
export function unregisterImagery(id: string) {
  const i = ALL_IMAGERY.findIndex((im) => im.id === id && (im.plugin || im.catalog));
  if (i >= 0) ALL_IMAGERY.splice(i, 1);
}

/** 'map' — векторная карта без снимков. */
export const MAP_BASEMAP = 'map';
/** Без подложки: ни карты, ни снимков. */
export const NO_BASEMAP = 'none';
export const IMAGERY_LAYER = 'imagery';
/** Общедоступные GPS-треки OSM — эталон, по которому видно смещение снимков. */
export const GPS_LAYER = 'gps-traces';

const STORE_KEY = 'osm3d.basemap';
const GPS_KEY = 'osm3d.gps-traces';

/** Подложки каталога (eli:…) загружаются позже — их выбор сохраняем, слой появится после загрузки каталога. */
export const isBasemap = (id: string | undefined | null): id is string => id === MAP_BASEMAP || id === NO_BASEMAP || ALL_IMAGERY.some((i) => i.id === id)
  || (!!id && id.startsWith(CATALOG_PREFIX));
export const CATALOG_PREFIX = 'eli:';

/** scope — свой выбор у серверов с другим набором снимков (OHM: '.ohm'). */
export function storedBasemap(scope = ''): string {
  let v: string | null = null;
  try { v = localStorage.getItem(STORE_KEY + scope); } catch { /* без хранилища */ }
  return isBasemap(v) ? v : MAP_BASEMAP;
}

export function storeBasemap(id: string, scope = '') {
  try { if (id === MAP_BASEMAP) localStorage.removeItem(STORE_KEY + scope); else localStorage.setItem(STORE_KEY + scope, id); } catch { /* до перезагрузки */ }
}

export function storedGps(): boolean {
  try { return localStorage.getItem(GPS_KEY) === '1'; } catch { return false; }
}

export function storeGps(on: boolean) {
  try { if (on) localStorage.setItem(GPS_KEY, '1'); else localStorage.removeItem(GPS_KEY); } catch { /* до перезагрузки */ }
}

/** Смещение снимка, м: на восток и на север (как сдвинуть картинку, чтобы совпала с GPS-треками). */
export interface Offset { east: number; north: number }

const OFFSETS_KEY = 'osm3d.imagery-offsets';
const offsets: Record<string, Offset> = (() => {
  try { return JSON.parse(localStorage.getItem(OFFSETS_KEY) ?? '{}') as Record<string, Offset>; } catch { return {}; }
})();

export const getOffset = (id: string): Offset => offsets[id] ?? { east: 0, north: 0 };
export const isOffset = (o: Offset) => Math.abs(o.east) >= 0.005 || Math.abs(o.north) >= 0.005;

const OPACITY_KEY = 'osm3d.imagery-opacity';
const opacities: Record<string, number> = (() => {
  try { return JSON.parse(localStorage.getItem(OPACITY_KEY) ?? '{}') as Record<string, number>; } catch { return {}; }
})();

/** Непрозрачность снимка, 0…1. */
export const getOpacity = (id: string): number => opacities[id] ?? 1;

export function storeOpacity(id: string, v: number) {
  if (v < 0.995) opacities[id] = +v.toFixed(2); else delete opacities[id];
  try { localStorage.setItem(OPACITY_KEY, JSON.stringify(opacities)); } catch { /* до перезагрузки */ }
}

/** У снимка изменены настройки (сдвиг или прозрачность) — шестерёнка синяя. */
export const isTuned = (id: string) => isOffset(getOffset(id)) || getOpacity(id) < 0.995;

/** Показать непрозрачность снимка сразу (панель настроек). */
export function setImageryOpacity(map: MlMap, v: number) {
  if (map.getLayer(IMAGERY_LAYER)) map.setPaintProperty(IMAGERY_LAYER, 'raster-opacity', v);
}

/** Запомнить смещение снимка (в этом браузере). */
export function storeOffset(id: string, o: Offset) {
  if (isOffset(o)) offsets[id] = { east: +o.east.toFixed(2), north: +o.north.toFixed(2) };
  else delete offsets[id];
  try { localStorage.setItem(OFFSETS_KEY, JSON.stringify(offsets)); } catch { /* до перезагрузки */ }
}

/**
 * Смещённые снимки: MapLibre не умеет сдвигать растровый слой, поэтому тайл imgoffset://<снимок>/z/x/y?e=&n=
 * собирается из соседних тайлов снимка, нарисованных со сдвигом (метры → пиксели по широте центра тайла).
 * Исходные тайлы кешируются — при перетаскивании тайлы пересобираются без новых запросов.
 */
const PROTOCOL = 'imgoffset';
const EARTH = 2 * Math.PI * 6378137;
const sourceCache = new Map<string, Promise<ImageBitmap | null>>();

function sourceTile(url: string): Promise<ImageBitmap | null> {
  let p = sourceCache.get(url);
  if (p) { sourceCache.delete(url); sourceCache.set(url, p); return p; } // свежий — в конец (LRU)
  p = fetch(url).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b) : null)).catch(() => null);
  sourceCache.set(url, p);
  while (sourceCache.size > 400) {
    const [k, old] = sourceCache.entries().next().value!;
    sourceCache.delete(k);
    void old.then((bmp) => bmp?.close());
  }
  return p;
}

const tileUrl = (im: Imagery, z: number, x: number, y: number) => {
  const n = 2 ** z, R = 20037508.342789244, size = 2 * R / n;
  let q = '';
  for (let i = z; i > 0; i--) { const m = 1 << (i - 1); q += ((x & m) ? 1 : 0) + ((y & m) ? 2 : 0); }
  return im.tiles[(x + y) % im.tiles.length].replace('{z}', String(z)).replace('{x}', String(x))
    .replace('{y}', String(im.scheme === 'tms' ? n - 1 - y : y)).replace('{quadkey}', q)
    .replace('{bbox-epsg-3857}', [-R + x * size, R - (y + 1) * size, -R + (x + 1) * size, R - y * size].join(','));
};

maplibregl.addProtocol(PROTOCOL, async (params) => {
  const u = new URL(params.url);
  const im = findImagery(u.hostname);
  const [z, x, y] = u.pathname.split('/').filter(Boolean).map(Number);
  if (!im) throw new Error(`imgoffset: ${params.url}`);
  const n = 2 ** z, S = im.tileSize;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
  const mpp = (EARTH * Math.cos(lat)) / (n * S);
  // Картинку сдвигаем на восток на px и на север на py (вверх — минус по экранной оси)
  const px = Number(u.searchParams.get('e')) / mpp, py = Number(u.searchParams.get('n')) / mpp;
  const draws: Promise<void>[] = [];
  const canvas = new OffscreenCanvas(S, S);
  const ctx = canvas.getContext('2d')!;
  const parts: { bmp: Promise<ImageBitmap | null>; left: number; top: number }[] = [];
  for (let tx = Math.floor(x - 1 - px / S); tx <= Math.ceil(x + 1 - px / S); tx++) {
    for (let ty = Math.floor(y - 1 + py / S); ty <= Math.ceil(y + 1 + py / S); ty++) {
      const left = (tx - x) * S + px, top = (ty - y) * S - py;
      if (ty < 0 || ty >= n || left >= S || left + S <= 0 || top >= S || top + S <= 0) continue;
      parts.push({ bmp: sourceTile(tileUrl(im, z, ((tx % n) + n) % n, ty)), left, top });
    }
  }
  let drawn = 0;
  for (const p of parts) draws.push(p.bmp.then((bmp) => { if (!bmp) return;
    try { ctx.drawImage(bmp, p.left, p.top, S, S); drawn++; } catch { /* вытеснен из кеша и закрыт */ } }));
  await Promise.all(draws);
  if (!drawn) throw new Error(`imgoffset: нет тайлов ${params.url}`);
  return { data: canvas.transferToImageBitmap() };
});

/** Адреса тайлов снимка с учётом смещения. */
function imageryTiles(im: Imagery): string[] {
  const o = getOffset(im.id);
  return isOffset(o) ? [`${PROTOCOL}://${im.id}/{z}/{x}/{y}?e=${o.east.toFixed(2)}&n=${o.north.toFixed(2)}`] : im.tiles;
}

/** Смещение показываемого снимка изменилось — пересобрать его тайлы. */
export function refreshImagery(map: MlMap, id: string) {
  const im = findImagery(id);
  const src = map.getSource(IMAGERY_LAYER) as RasterTileSource | undefined;
  if (im?.tiles.length && src) src.setTiles(imageryTiles(im));
}

/**
 * Слой, под который кладём растры и горизонтали: первый слой подписей или наших объёмов (getStyle их не видит, а они под подписями —
 * без этого отмывка без рельефа легла бы поверх зданий; с рельефом растры драпируются и порядок не виден).
 */
const firstSymbol = (map: MlMap) => map.getLayersOrder().find((id) => ['symbol', 'fill-extrusion', 'custom'].includes(map.getLayer(id)?.type ?? ''));

/** Область показа [з, ю, в, с]: снимки грузятся только тайлами, задевающими её (режим здания — вокруг здания). */
export type Bounds = [number, number, number, number];

/** GPS-треки поверх подложки (и карты, и снимков), под подписями и зданиями. Возвращает, добавлен ли слой. */
export function applyGpsTraces(map: MlMap, on: boolean, bounds?: Bounds): boolean {
  if (map.getLayer(GPS_LAYER)) map.removeLayer(GPS_LAYER);
  if (map.getSource(GPS_LAYER)) map.removeSource(GPS_LAYER);
  if (!on) return false;
  map.addSource(GPS_LAYER, {
    type: 'raster',
    tiles: ['a', 'b', 'c'].map((s) => `https://${s}.gps-tile.openstreetmap.org/lines/{z}/{x}/{y}.png`),
    tileSize: 256,
    maxzoom: 20,
    ...(bounds && { bounds }),
    attribution: tr('GPS-треки') + ' <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
  });
  map.addLayer({ id: GPS_LAYER, type: 'raster', source: GPS_LAYER, paint: { 'raster-fade-duration': 150 } }, firstSymbol(map));
  return true;
}

/**
 * Показать подложку: снимки — растровым слоем под первым слоем подписей стиля (заливки и линии карты под ним
 * не видны), здания и подписи остаются сверху. Возвращает, добавлен ли слой снимков.
 */
export function applyBasemap(map: MlMap, id: string, bounds?: Bounds): boolean {
  if (map.getLayer(IMAGERY_LAYER)) map.removeLayer(IMAGERY_LAYER);
  if (map.getSource(IMAGERY_LAYER)) map.removeSource(IMAGERY_LAYER);
  const im = findImagery(id);
  if (!im?.tiles.length) return false;
  map.addSource(IMAGERY_LAYER, {
    type: 'raster', tiles: imageryTiles(im), tileSize: im.tileSize, maxzoom: im.maxzoom,
    // Смещённые тайлы (imgoffset) — уже в схеме XYZ
    ...(im.scheme && !isOffset(getOffset(im.id)) && { scheme: im.scheme }), ...(im.minzoom && { minzoom: im.minzoom }),
    attribution: im.release ? `${im.attribution} · Wayback ${im.release}` : im.attribution,
    ...(bounds && { bounds }),
  });
  // Под GPS-треками, если они включены
  const before = map.getLayer(GPS_LAYER) ? GPS_LAYER : map.getLayer(HILLSHADE_LAYER) ? HILLSHADE_LAYER : firstSymbol(map);
  map.addLayer({ id: IMAGERY_LAYER, type: 'raster', source: IMAGERY_LAYER, paint: { 'raster-fade-duration': 150, 'raster-opacity': getOpacity(id) } }, before);
  return true;
}

/**
 * Отмывка рельефа (Mapterhorn) — поверх подложки (и снимков), под GPS-треками и подписями. Свет привязан к карте
 * (с северо-запада, как на топокартах), а не к экрану: при повороте камеры тени не переезжают.
 */
export const HILLSHADE_LAYER = 'hillshade';
const HILLSHADE_KEY = 'osm3d.hillshade';
export function storedHillshade(): boolean {
  try { return localStorage.getItem(HILLSHADE_KEY) === '1'; } catch { return false; }
}
export function storeHillshade(on: boolean) {
  try { if (on) localStorage.setItem(HILLSHADE_KEY, '1'); else localStorage.removeItem(HILLSHADE_KEY); } catch { /* до перезагрузки */ }
}
export function applyHillshade(map: MlMap, on: boolean, tiles: string, attribution: string, maxzoom: number) {
  if (map.getLayer(HILLSHADE_LAYER)) map.removeLayer(HILLSHADE_LAYER);
  if (!on) return;
  // Свой источник, не общий с terrain: MapLibre советует так (разные тайлы для меша и для отмывки)
  if (!map.getSource(HILLSHADE_LAYER)) map.addSource(HILLSHADE_LAYER, { type: 'raster-dem', tiles: [tiles], tileSize: 512, encoding: 'terrarium', maxzoom, attribution });
  const before = map.getLayer(GPS_LAYER) ? GPS_LAYER : firstSymbol(map);
  map.addLayer({ id: HILLSHADE_LAYER, type: 'hillshade', source: HILLSHADE_LAYER, paint: { 'hillshade-illumination-anchor': 'map', 'hillshade-exaggeration': 0.4, 'hillshade-shadow-color': '#473b24', 'hillshade-highlight-color': '#ffffff' } }, before);
}

/** Горизонтали (maplibre-contour из тайлов Mapterhorn) — над отмывкой, под GPS-треками и подписями. */
export const CONTOUR_LAYER = 'contours';
const CONTOUR_LABELS = 'contour-labels';
const CONTOURS_KEY = 'osm3d.contours';
export function storedContours(): boolean {
  try { return localStorage.getItem(CONTOURS_KEY) === '1'; } catch { return false; }
}
export function storeContours(on: boolean) {
  try { if (on) localStorage.setItem(CONTOURS_KEY, '1'); else localStorage.removeItem(CONTOURS_KEY); } catch { /* до перезагрузки */ }
}
export function applyContours(map: MlMap, on: boolean, tiles: string, attribution: string) {
  for (const id of [CONTOUR_LABELS, CONTOUR_LAYER]) if (map.getLayer(id)) map.removeLayer(id);
  if (!on) return;
  if (!map.getSource(CONTOUR_LAYER)) map.addSource(CONTOUR_LAYER, { type: 'vector', tiles: [tiles], maxzoom: 16, attribution });
  const before = map.getLayer(GPS_LAYER) ? GPS_LAYER : firstSymbol(map);
  // level 1 — утолщённая горизонталь (кратна старшему шагу), 0 — основная
  map.addLayer({ id: CONTOUR_LAYER, type: 'line', source: CONTOUR_LAYER, 'source-layer': 'contours',
    layout: { 'line-join': 'round' },
    paint: { 'line-color': '#9a6b3f', 'line-opacity': ['match', ['get', 'level'], 1, 0.7, 0.4], 'line-width': ['match', ['get', 'level'], 1, 1.1, 0.6] } }, before);
  // Подписи — у утолщённых, шрифтом стиля (свой набор глифов у каждой подложки)
  const font = map.getStyle().layers.map((l) => (l.layout as Record<string, unknown> | undefined)?.['text-font']).find((f) => Array.isArray(f)) as string[] | undefined;
  map.addLayer({ id: CONTOUR_LABELS, type: 'symbol', source: CONTOUR_LAYER, 'source-layer': 'contours', filter: ['>', ['get', 'level'], 0],
    layout: { 'symbol-placement': 'line', 'text-size': 10, 'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ' м'], ...(font ? { 'text-font': font } : {}) },
    paint: { 'text-color': '#7a5230', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 2 } }, before);
}

/** Кнопка со списком подложек — в общем блоке кнопок карты (масштаб, компас). */
const BUILDINGS_KEY = 'osm3d.buildings';
const BUILDINGS_OPACITY_KEY = 'osm3d.buildings-opacity';
const WIREFRAME_KEY = 'osm3d.wireframe';

/** Слой 3D-зданий: показан ли и его непрозрачность (1 — как есть). */
export interface BuildingsView { shown: boolean; opacity: number; /** Режим контуров. */ wireframe: boolean }

export function storedBuildings(): BuildingsView {
  try {
    const o = Number(localStorage.getItem(BUILDINGS_OPACITY_KEY) ?? 1);
    return { shown: localStorage.getItem(BUILDINGS_KEY) !== 'off', opacity: Number.isFinite(o) ? Math.min(1, Math.max(0, o)) : 1,
      wireframe: localStorage.getItem(WIREFRAME_KEY) === '1' };
  } catch { return { shown: true, opacity: 1, wireframe: false }; }
}

export function storeBuildings(v: BuildingsView) {
  try {
    if (v.shown) localStorage.removeItem(BUILDINGS_KEY); else localStorage.setItem(BUILDINGS_KEY, 'off');
    if (v.opacity >= 1) localStorage.removeItem(BUILDINGS_OPACITY_KEY); else localStorage.setItem(BUILDINGS_OPACITY_KEY, String(v.opacity));
    if (v.wireframe) localStorage.setItem(WIREFRAME_KEY, '1'); else localStorage.removeItem(WIREFRAME_KEY);
  } catch { /* до перезагрузки */ }
}

// Шестерёнка: 8 одинаковых зубьев и кольцо — всё с центром (8, 8), симметрично
/** Стрелка раскрытия секции настроек слоя (вниз; раскрыта — повёрнута вверх). */
export const FOLD_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.2 8 10.2 12 6.2"/></svg>';
/** Значок инструмента смещения снимка: стрелки во все стороны. */
export const MOVE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.5v13M1.5 8h13M6 3.5 8 1.5l2 2M6 12.5l2 2 2-2M3.5 6 1.5 8l2 2M12.5 6l2 2-2 2"/></svg>';

/** Слой в группе меню (уличные фото). */
export interface OverlaySettings { el: HTMLElement; title: string; filtered: () => boolean; sync?: () => void }
export interface OverlayItem { id: string; label: string; title: string; on: boolean; onChange: (on: boolean) => void; settings?: OverlaySettings }

export class BasemapButton {
  private readonly btn: HTMLButtonElement;
  private readonly menu: HTMLDivElement;
  private readonly gpsInput?: HTMLInputElement;
  private readonly buildingsInput: HTMLInputElement;
  private readonly buildingsGear: HTMLButtonElement;
  private readonly alphaInput: HTMLInputElement;
  private readonly offsetBtns = new Map<string, HTMLButtonElement>();
  /** Секции настроек снимков (видна у выбранного, если раскрыта) и их поля. */
  private readonly imagerySections = new Map<string, { el: HTMLElement; sync: () => void }>();
  private imageryOpen = false;
  private readonly labels = new Map<string, HTMLSpanElement>();

  constructor(group: HTMLElement, private current: string, private readonly onSelect: (id: string) => void,
    private gps: boolean, onGps: (on: boolean) => void, onOffset: (id: string) => void,
    /** Снимки в меню (у OSM — разрешённые для обводки, у OHM — Esri Wayback); пусто — только слой зданий. */
    list: Imagery[],
    /** GPS-треки и пояснение — только у OSM. */
    osm: boolean, private buildings: BuildingsView, onBuildings: (v: BuildingsView) => void,
    /** Сдвиг или прозрачность снимка изменили полями меню: edit — записать (после закрытия инструмента сдвига), потом показать. */
    onImageryEdit: (id: string, edit: () => void) => void = (_, edit) => edit()) {
    group.classList.add('basemap-group');
    const btn = this.btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'maplibregl-ctrl-basemap';
    btn.title = tr('Подложка');
    btn.setAttribute('aria-haspopup', 'true');
    // Стопка слоёв
    btn.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M10 3 18 7.2 10 11.4 2 7.2z" fill="#fff"/><path d="M4.6 9.6 2 11l8 4.2 8-4.2-2.6-1.4"/><path d="M4.6 13.4 2 14.8 10 19l8-4.2-2.6-1.4" opacity=".6"/></svg>';
    btn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleMenu(); });
    const menu = this.menu = document.createElement('div');
    menu.className = 'basemap-menu';
    menu.hidden = true;
    this.onOffset = onOffset;
    this.onImageryEdit = onImageryEdit;
    const items: [string, string][] = [[NO_BASEMAP, tr('Нет')], [MAP_BASEMAP, tr('Карта')], ...list.map((i): [string, string] => [i.id, i.name])];
    for (const [id, label] of items) for (const el of this.imageryRow(id, label)) menu.append(el);
    // 3D-здания: показать или скрыть; шестерёнка — прозрачность (видна подложка сквозь здания)
    const bRow = document.createElement('label');
    bRow.className = list.length ? 'basemap-overlay' : '';
    const bInput = this.buildingsInput = document.createElement('input');
    bInput.type = 'checkbox';
    bInput.checked = buildings.shown;
    bInput.addEventListener('change', () => { this.buildings = { ...this.buildings, shown: bInput.checked }; this.sync(); onBuildings(this.buildings); });
    const alphaRow = document.createElement('label');
    alphaRow.className = 'basemap-alpha';
    alphaRow.hidden = true;
    const alpha = this.alphaInput = document.createElement('input');
    alpha.type = 'range';
    alpha.min = '0';
    alpha.max = '100';
    alpha.step = '5';
    const alphaValue = document.createElement('span');
    const syncAlpha = () => {
      const t = Math.round((1 - this.buildings.opacity) * 100);
      alpha.value = String(t);
      alphaValue.textContent = `${t} %`;
    };
    syncAlpha();
    alpha.addEventListener('input', () => {
      this.buildings = { ...this.buildings, opacity: 1 - Number(alpha.value) / 100 };
      syncAlpha();
      this.sync();
      onBuildings(this.buildings);
    });
    const gear = this.buildingsGear = this.foldBtn(tr('Настройки слоя зданий: прозрачность'), () => {
      alphaRow.hidden = !alphaRow.hidden;
      gear.classList.toggle('open', !alphaRow.hidden);
    });
    alphaRow.append(tr('Прозрачность'), alpha, alphaValue);
    bRow.append(bInput, ` ${tr('3D-здания')}`, gear);
    menu.append(bRow, alphaRow);
    this.buildingsRow = bRow;
    this.buildingsEnd = alphaRow;
    if (!osm && list.length) {
      const note = document.createElement('div');
      note.className = 'basemap-note';
      note.textContent = tr('Esri Wayback: архив снимков с 2014 г. Выпуск — последний до даты слайдера времени (дата выпуска, а не съёмки).');
      menu.append(note);
    }
    if (osm) {
      const gpsRow = document.createElement('label');
      gpsRow.className = 'basemap-overlay';
      gpsRow.title = tr('Общедоступные GPS-треки участников OSM: по ним видно, куда сдвинуты снимки');
      const gpsInput = this.gpsInput = document.createElement('input');
      gpsInput.type = 'checkbox';
      gpsInput.checked = gps;
      gpsInput.addEventListener('change', () => { this.gps = gpsInput.checked; this.sync(); onGps(gpsInput.checked); });
      gpsRow.append(gpsInput, ` ${tr('GPS-треки OSM')}`);
      menu.append(gpsRow);
      this.overlaysAt = gpsRow;
      const note = document.createElement('div');
      note.className = 'basemap-note';
      note.textContent = tr('Снимки, разрешённые для обводки в OSM. Проверяйте сдвиг снимков по GPS-трекам.');
      menu.append(note);
    }
    group.append(btn, menu);
    this.sync();
    document.addEventListener('click', (e) => {
      if (!this.dockShow && !this.menu.hidden && !this.menu.contains(e.target as Node)) this.toggleMenu(false);
    });
  }


  private readonly onOffset: (id: string) => void;
  private readonly onImageryEdit: (id: string, edit: () => void) => void;
  /** Строки подложек по id (строка и секция настроек) — для удаления снимков плагина. */
  private readonly imageryEls = new Map<string, HTMLElement[]>();

  private imageryRow(id: string, label: string): HTMLElement[] {
    const row = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'basemap';
    input.value = id;
    input.addEventListener('change', () => { if (input.checked) this.select(id); });
    const text = document.createElement('span');
    text.textContent = ` ${label}`;
    this.labels.set(id, text);
    row.append(input, text);
    const els: HTMLElement[] = [row];
    if (id !== MAP_BASEMAP && id !== NO_BASEMAP) {
      // Настройки снимка — раскрывающаяся секция под строкой (стрелка видна у выбранного)
      const sec = this.imagerySection(id, this.onOffset, this.onImageryEdit);
      this.imagerySections.set(id, sec);
      const fold = this.foldBtn(tr('Настройки подложки: смещение и прозрачность'), () => {
        this.imageryOpen = !this.imageryOpen;
        this.sync();
      });
      this.offsetBtns.set(id, fold);
      row.append(fold);
      els.push(sec.el);
    }
    this.imageryEls.set(id, els);
    return els;
  }

  /** Снимок из плагина: строка — после последней подложки. */
  addImagery(im: Imagery) {
    if (this.imageryEls.has(im.id)) return;
    const els = this.imageryRow(im.id, im.viewOnly ? `${im.name} ${tr('(только просмотр)')}` : im.name);
    const last = [...this.imageryEls.values()].filter((e) => !els.includes(e[0])).at(-1)?.at(-1);
    if (last) last.after(...els); else this.menu.prepend(...els);
    this.sync();
  }

  /** Плагин отключили: убрать строку снимка. */
  removeImagery(id: string) {
    for (const el of this.imageryEls.get(id) ?? []) el.remove();
    this.imageryEls.delete(id);
    this.imagerySections.delete(id);
    this.offsetBtns.delete(id);
    this.labels.delete(id);
  }


  /** Строка слоя зданий — перед ней встают секции (addSection). */
  private buildingsRow?: HTMLElement;
  /** Последняя строка блока зданий — после неё встают слои, связанные со зданиями (addBuildingsOverlay). */
  private buildingsEnd?: HTMLElement;

  /** Слой сразу под 3D-зданиями (модели 3dmr): своя галка, без шестерёнки. */
  addBuildingsOverlay(label: string, title: string, on: boolean, onChange: (on: boolean) => void) {
    const row = document.createElement('label');
    row.className = 'basemap-overlay-sub';
    row.title = title;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = on;
    input.addEventListener('change', () => onChange(input.checked));
    row.append(input, ` ${label}`);
    if (this.buildingsEnd) this.buildingsEnd.after(row); else this.menu.append(row);
    this.buildingsEnd = row;
  }

  /** Секция меню перед слоем зданий (подложки здания). */
  addSection(el: HTMLElement) {
    if (this.buildingsRow) this.buildingsRow.before(el); else this.menu.append(el);
  }

  /** Строка, после которой встают дополнительные слои (addOverlay). */
  private overlaysAt?: HTMLElement;
  private readonly overlays = new Map<string, { input: HTMLInputElement; on: boolean; gear?: HTMLButtonElement; filtered?: () => boolean }>();

  /** Шестерёнки групп слоёв: синяя — настройки изменены. */
  private readonly groupGears: { gear: HTMLButtonElement; filtered: () => boolean }[] = [];

  /** Стрелка раскрытия секции настроек (в строке слоя). */
  private foldBtn(title: string, toggle: () => void) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'basemap-offset-btn basemap-fold';
    b.title = title;
    b.innerHTML = FOLD_SVG;
    b.addEventListener('click', (e) => {
      e.preventDefault(); // не переключать галку или радиокнопку строки
      e.stopPropagation();
      toggle();
    });
    return b;
  }

  /** Стрелка раскрытия секции settings.el под строкой. */
  private gear(settings: { el: HTMLElement; title: string; sync?: () => void }) {
    settings.el.hidden = true;
    const b: HTMLButtonElement = this.foldBtn(settings.title, () => {
      settings.el.hidden = !settings.el.hidden;
      if (!settings.el.hidden) settings.sync?.();
      b.classList.toggle('open', !settings.el.hidden);
    });
    return b;
  }

  /**
   * Секция настроек снимка: прозрачность, сдвиг полями (м) и кнопки — инструмент сдвига мышью (по карте) и сброс.
   */
  private imagerySection(id: string, onOffset: (id: string) => void, onEdit: (id: string, edit: () => void) => void) {
    const el = document.createElement('div');
    el.className = 'basemap-imagery';
    el.hidden = true;
    el.addEventListener('click', (e) => e.stopPropagation());
    const alphaRow = document.createElement('label');
    alphaRow.className = 'basemap-alpha';
    const alpha = document.createElement('input');
    alpha.type = 'range';
    alpha.min = '0';
    alpha.max = '100';
    alpha.step = '5';
    const alphaValue = document.createElement('span');
    alpha.addEventListener('input', () => onEdit(id, () => storeOpacity(id, 1 - Number(alpha.value) / 100)));
    alphaRow.append(tr('Прозрачность'), alpha, alphaValue);
    const shift = offsetFields({ getOffset: () => getOffset(id), onChange: o => onEdit(id, () => storeOffset(id, o)) });
    const buttons = document.createElement('div');
    buttons.className = 'basemap-shift-buttons';
    const tool = document.createElement('button');
    tool.type = 'button';
    tool.className = 'basemap-shift-tool';
    tool.innerHTML = `${MOVE_SVG}<span>${tr('Сдвинуть мышью')}</span>`;
    tool.title = tr('Инструмент сдвига: щёлкните точку на снимке и ведите её к тому месту, где она должна быть (по GPS-трекам)');
    tool.addEventListener('click', () => { this.toggleMenu(false); onOffset(id); });
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'basemap-shift-reset';
    reset.textContent = tr('Сбросить');
    reset.title = tr('Убрать смещение и прозрачность');
    reset.addEventListener('click', () => onEdit(id, () => { storeOffset(id, { east: 0, north: 0 }); storeOpacity(id, 1); }));
    buttons.append(tool, reset);
    el.append(alphaRow, shift.el, buttons);
    const sync = () => {
      const t = Math.round((1 - getOpacity(id)) * 100);
      alpha.value = String(t);
      alphaValue.textContent = `${t} %`;
      shift.sync();
      reset.disabled = !isTuned(id);
    };
    return { el, sync };
  }

  /**
   * Группа дополнительных слоёв с общими настройками: заголовок с шестерёнкой, под ним настройки и галки слоёв.
   */
  addOverlayGroup(label: string, title: string, settings: { el: HTMLElement; title: string; filtered: () => boolean } | undefined,
    items: OverlayItem[]): { addAction(id: string, label: string, click: () => void): void; add(it: OverlayItem): void; remove(id: string): void; setAvailable(id: string, available: boolean): void } {
    const head = document.createElement('div');
    head.className = 'basemap-overlay basemap-overlay-head';
    head.title = title;
    head.append(label);
    if (settings) {
      const gear = this.gear(settings);
      this.groupGears.push({ gear, filtered: settings.filtered });
      head.append(gear);
    }
    head.hidden = !settings && !items.length;
    const els: HTMLElement[] = settings ? [head, settings.el] : [head];
    const rows = new Map<string, HTMLElement[]>();
    const row = (it: OverlayItem) => {
      const el = document.createElement('label');
      el.className = 'basemap-overlay-sub';
      el.title = it.title;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = it.on;
      const o = { input, on: it.on, gear: undefined as HTMLButtonElement | undefined, filtered: it.settings?.filtered };
      this.overlays.set(it.id, o);
      input.addEventListener('change', () => { o.on = input.checked; this.sync(); it.onChange(input.checked); });
      el.append(input, ` ${it.label}`);
      const parts: HTMLElement[] = [el];
      if (it.settings) {
        el.append(o.gear = this.gear(it.settings));
        it.settings.el.addEventListener('change', () => this.sync());
        parts.push(it.settings.el);
      }
      rows.set(it.id, parts);
      return parts;
    };
    for (const it of items) els.push(...row(it));
    if (this.overlaysAt) this.overlaysAt.after(...els); else this.menu.append(...els);
    let end = els[els.length - 1];
    this.overlaysAt = end;
    this.sync();
    return {
      addAction: (id, label, click) => {
        if (rows.has(id)) return;
        const el = document.createElement('div'); el.className = 'basemap-imagery panel-form';
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
        button.addEventListener('click', click); el.append(button); rows.set(id, [el]);
        const wasEnd = this.overlaysAt === end;
        end.after(el); end = el; if (wasEnd) this.overlaysAt = end;
        head.hidden = false;
      },
      setAvailable: (id, available) => {
        const parts = rows.get(id), overlay = this.overlays.get(id);
        if (!parts || !overlay) return;
        parts[0].hidden = !available && !overlay.on;
        if (parts[0].hidden && parts[1]) { parts[1].hidden = true; overlay.gear?.classList.remove('open'); }
        head.hidden = !settings && ![...rows.values()].some(parts => !parts[0].hidden);
      },
      // Слой из плагина — в конце группы
      add: (it) => {
        if (rows.has(it.id)) return;
        const el = row(it);
        head.hidden = false;
        const wasEnd = this.overlaysAt === end;
        end.after(...el);
        end = el[el.length - 1];
        if (wasEnd) this.overlaysAt = end;
        this.sync();
      },
      remove: (id) => {
        const el = rows.get(id);
        if (!el) return;
        const last = el[el.length - 1];
        if (end === last) end = (el[0].previousElementSibling as HTMLElement | null) ?? head;
        if (this.overlaysAt === last) this.overlaysAt = end;
        for (const part of el) part.remove();
        rows.delete(id);
        head.hidden = !settings && ![...rows.values()].some(parts => !parts[0].hidden);
        this.overlays.delete(id);
        this.sync();
      },
    };
  }

  /**
   * Дополнительный слой поверх карты (галка в меню, после GPS-треков). settings — настройки слоя под строкой,
   * открываются шестерёнкой; filtered() — шестерёнка синяя (настройки изменены).
   */
  addOverlay(id: string, label: string, title: string, on: boolean, onChange: (on: boolean) => void,
    settings?: { el: HTMLElement; title: string; filtered: () => boolean }) {
    const row = document.createElement('label');
    row.title = title;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = on;
    const o = { input, on, gear: undefined as HTMLButtonElement | undefined, filtered: settings?.filtered };
    this.overlays.set(id, o);
    input.addEventListener('change', () => { o.on = input.checked; this.sync(); onChange(input.checked); });
    row.append(input, ` ${label}`);
    let last: HTMLElement = row;
    if (settings) {
      row.append(o.gear = this.gear(settings));
      last = settings.el;
    }
    if (this.overlaysAt) this.overlaysAt.after(row); else this.menu.append(row);
    if (settings) row.after(settings.el);
    this.overlaysAt = last;
    this.sync();
  }

  /** Настройки слоя «Карта» — секция под его строкой, открывается шестерёнкой. */
  mapSettings(el: HTMLElement, title: string) {
    const [row] = this.imageryEls.get(MAP_BASEMAP) ?? [];
    if (!row) return;
    row.append(this.gear({ el, title }));
    row.after(el);
  }

  /** Закрыть меню (открыли инструмент из него); в панели — остаётся. */
  closeMenu() { if (!this.dockShow) this.toggleMenu(false); }

  private dockShow?: (open: boolean) => void;
  private dockOpen?: () => boolean;
  /**
   * Список слоёв — в панели (правая колонка) вместо выпадающего меню: кнопка показывает и скрывает панель.
   * show(true) — показать и развернуть, isOpen — панель видна и развёрнута.
   */
  dock(body: HTMLElement, show: (open: boolean) => void, isOpen: () => boolean) {
    this.dockShow = show;
    this.dockOpen = isOpen;
    this.menu.classList.add('docked');
    this.menu.hidden = false;
    body.append(this.menu);
    this.syncButton();
  }

  /** Состояние кнопки — по видимости панели (её могли свернуть заголовком). */
  syncButton() {
    if (!this.dockOpen) return;
    const open = this.dockOpen();
    this.btn.setAttribute('aria-expanded', String(open));
    this.btn.classList.toggle('panel-open', open);
  }

  /** Открыть меню с раскрытыми настройками выбранного снимка (после инструмента сдвига). */
  openImagery() {
    this.imageryOpen = true;
    this.sync();
    this.toggleMenu(true);
  }

  private toggleMenu(open: boolean = this.dockOpen ? !this.dockOpen() : this.menu.hidden !== false) {
    if (this.dockShow) { this.dockShow(open); this.syncButton(); return; }
    this.menu.hidden = !open;
    this.btn.setAttribute('aria-expanded', String(open));
  }

  private select(id: string) {
    this.current = id;
    this.sync();
    this.onSelect(id);
  }

  /** Слой зданий переключили не из меню (режим контуров — кнопкой или клавишей). */
  setBuildings(v: BuildingsView) {
    this.buildings = v;
    this.sync();
  }

  /** Дополнительный слой включили или выключили не галкой (закрыли его окно). */
  setOverlay(id: string, on: boolean) {
    const o = this.overlays.get(id);
    if (!o) return;
    o.on = on;
    o.input.checked = on;
    this.sync();
  }

  /** GPS-треки включили или выключили не галкой (из профиля). */
  setGps(on: boolean) {
    this.gps = on;
    if (this.gpsInput) this.gpsInput.checked = on;
    this.sync();
  }

  /** Подпись подложки в меню (Esri Wayback — с датой выпуска). */
  setLabel(id: string, label: string) {
    const el = this.labels.get(id);
    if (el) el.textContent = ` ${label}`;
  }

  /** Подложку сменили не кнопкой (пришла из профиля). */
  set(id: string) {
    this.current = id;
    this.sync();
  }

  /** Подсветить кнопки смещения сдвинутых снимков и кнопку слоёв. */
  sync() {
    this.btn.classList.toggle('active', (!!this.current && this.current !== MAP_BASEMAP) || this.gps || [...this.overlays.values()].some((o) => o.on) || !this.buildings.shown || this.buildings.opacity < 1);
    this.buildingsInput.checked = this.buildings.shown;
    // В режиме контуров заливки нет — прозрачность не к чему применять
    this.alphaInput.disabled = this.buildings.wireframe;
    this.buildingsGear.classList.toggle('active', this.buildings.opacity < 1);
    for (const o of this.overlays.values()) o.gear?.classList.toggle('active', !!o.filtered?.());
    for (const g of this.groupGears) g.gear.classList.toggle('active', g.filtered());
    for (const input of this.menu.querySelectorAll<HTMLInputElement>('input[type=radio]')) input.checked = input.value === this.current;
    // Стрелка — только у выбранного снимка; синяя, если сдвиг или прозрачность изменены
    for (const [id, b] of this.offsetBtns) {
      b.hidden = id !== this.current;
      b.classList.toggle('active', isTuned(id));
      b.classList.toggle('open', this.imageryOpen);
    }
    for (const [id, sec] of this.imagerySections) {
      sec.el.hidden = !this.imageryOpen || id !== this.current;
      if (!sec.el.hidden) sec.sync();
    }
  }
}
