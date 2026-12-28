import { solidWall, wallLocalPolygons, nearestSolidFace, DOOR_ON_FACE, cutSolidWall, findSolidDoorBinding, doorIndex } from './solid-wall-doors';
import polygonClipping, { type MultiPolygon } from 'polygon-clipping';
import { entranceOf, parseLevels, pointInRing, transitOf, pointOnSurface, type BuildingGroup, type Feature3D, type IndoorFeature, type LonLat, type Polygon } from '../osm/model';
import { computeHeights, parseLength, roofShapeOf } from '../osm/heights';
import { roofOnlyPart } from '../osm/inherit';
import { ROOF_SHAPES } from './tag-form';
import { tr, trn } from '../i18n';
import { floatingParts } from '../osm/floating';
import { escalatorLanding } from '../render/escalator-openings';
import { jitterVertices, JITTER_TOL } from '../render/jitter';
import { isBridge, isRailTags, isTunnel, roadLevel, type RoadWay } from '../osm/roads';
import { bridgeHeights } from '../render/road-geometry';

/**
 * Проверка здания по схеме Simple 3D: теги объёма (числа, противоречия высот и этажей), геометрия
 * (вырожденные и самопересекающиеся контуры) и состав здания (части за контуром, покрытие контура частями,
 * части, занимающие один объём). Чистые функции: вход — объекты здания, выход — список проблем.
 */
export type IssueLevel = 'error' | 'warning';

export interface Issue {
  /** Объект с проблемой (для перехода к нему). */
  key: string;
  level: IssueLevel;
  /** Вид проверки — для группировки и подсказок. */
  code: string;
  text: string;
  /** Второй объект (пересечение объёмов). */
  other?: string;
  /** Область проблемы для подсветки заливкой (участок контура, не покрытый частями). */
  area?: Polygon[];
  /** Точки проблемы для подсветки кружком (где стороны контура пересекаются), [lon, lat]. */
  points?: [number, number][];
  /** Высота точек над землёй, м (пересечение под землёй или на мосту); без неё — на земле. */
  pointsAlt?: number;
  /** Однозначное исправление: новые значения тегов объекта key (undefined — удалить тег). */
  fix?: Fix;
}

export interface Fix {
  solidDoorWall?: string;
  /** Объединить дверь key со входом на фасаде (узел): теги двери — во вход, сама дверь убирается. */
  mergeIntoEntrance?: string;
  /** Перенести дверь key с внутренней грани наружной стены на фасад: вход новым узлом контура. */
  moveToFacade?: boolean;
  /** Что сделает кнопка — для подсказки. */
  label: string;
  tags: Record<string, string | undefined>;
  /** Собрать отношение type=building: контур и части внутри него (здание без отношения). */
  createRelation?: { outline: string; parts: string[] };
  /** Исключить объект из указанного отношения type=building. */
  removeFromGroup?: string;
  /** Добавить объект в указанное отношение type=building с ролью part. */
  addToGroup?: string;
  /** Разделить объект по этажам: он остаётся на level из tags, копии (те же узлы или члены) — с этими level. */
  splitLevels?: string[];
  /** Копии пути — на новых узлах в тех же точках (ось эскалатора не должна связывать этажи общими узлами). */
  splitNewNodes?: boolean;
  /** Расширить контур здания до объединения с частями («Обновить контур» режима здания). */
  growOutline?: boolean;
  /** Подогнать контур под объединение частей на земле, входы контура — на новые стены. */
  fitOutline?: boolean;
  /** Убрать узлы (дрожание оцифровки) из всех путей, где они есть, — как Del на вершине со склейкой. */
  dropNodes?: number[];
  /** Добавить часть основного объёма: кольцо (без повтора первой точки), узлы (undefined — новый узел) и теги. */
  addPart?: { pieces: { outer: LonLat[]; ids: (number | undefined)[] }[]; tags: Record<string, string> };
  /**
   * Отсоединить дороги ways от узла node: в каждой узел заменяется одним новым узлом в той же точке at (дороги
   * между собой остаются связаны, рельсовый путь — на прежнем узле).
   */
  detachNode?: { node: number; ways: string[]; at: LonLat };
  /** Вставить узел входа id в контур объекта key между узлами u и v (вход на стене, но не узел контура). */
  threadEntrance?: { id: number; u: number; v: number };
}

/** Высота этажа, ниже и выше которой этажность и высота противоречат друг другу, м. */
const MIN_LEVEL_HEIGHT = 1.5;
const MAX_LEVEL_HEIGHT = 10;
/** Площадь, меньше которой контур вырожден, м² (детали крестов бывают и по 0.005 м² — это нормально). */
const MIN_AREA = 0.0001;
/**
 * Средняя ширина контура (2·площадь/периметр), ниже которой он — «щель» нулевой ширины, м. Не доля от периметра:
 * длинные узкие, но настоящие контуры (ограда в толщину стенки, relation/3023352) иначе выходили вырожденными.
 */
const MIN_WIDTH = 0.05;
/**
 * …и ещё узкий относительно своего размера (средняя ширина меньше этой доли полупериметра): мелкая компактная
 * деталь (столбик 6×6 см на кресте, way/605698045) тоже уже MIN_WIDTH, но это не щель.
 */
const SLIVER_SHARE = 0.1;
/** Части за контуром: допуск по площади, м² и доля части (погрешности обрисовки). */
const OUTSIDE_AREA = 1;
const OUTSIDE_SHARE = 0.03;
/**
 * Автоисправление «части за контуром» — расширить контур — предлагаем, только если он вырастет не больше чем на эту
 * долю площади: при большем расхождении вероятнее ошибка в части, а не в контуре.
 */
export const OUTLINE_GROW_SHARE = 0.1;
/** Насколько контур может отступать от частей, чтобы пробел считался расхождением контуров, а не пропущенной частью, м. */
const FIT_OUTLINE_DIST = 2.5;
/**
 * Как часть стоит относительно земли: raised — приподнята (нависает: консоль, козырёк, верхний ярус), underground —
 * под землёй, ground — стоит на земле. По вики (Simple 3D Buildings, «Underground parts»; обсуждение
 * community.openstreetmap.org/t/137537) контур — след здания на земле, а приподнятые и подземные части в отношении
 * type=building могут выходить за него (им ставят layer=1 / layer=-1).
 */
export function partGround(tags: Record<string, string>): 'raised' | 'underground' | 'ground' {
  const layer = Number(tags.layer);
  if (layer < 0 || tags.location === 'underground') return 'underground';
  const h = computeHeights(tags);
  if (h.top <= 0.01 && tags.height !== undefined && Number(tags.height) !== 0) return 'underground';
  if (h.min < -0.01) return 'underground';
  return h.min > 0.01 ? 'raised' : 'ground';
}

/** Разрыв между отдельными корпусами, после которого предлагаем проверить принадлежность, м. */
/** Часть, лежащая в контуре здания на эту долю площади, — не удалённая. */
const REMOTE_INSIDE = 0.9;
const REMOTE_PART_GAP = 20;
/**
 * Дубликат объёма: две части совпадают по высоте (общий интервал — от этой доли большего) и в плане (DUPLICATE_PLAN). Просто пересечения не ищем: башня с min_height=0 внутри основания —
 * обычная практика обрисовки, это не ошибка.
 */
const DUPLICATE_SHARE = 0.98;
/** …а в плане — от этой доли каждой: схожие, но разные ярусы не считаем дублями. */
const DUPLICATE_PLAN = 0.99;
/** Скрытый низ части: доля её площади внутри охватывающей части и наименьшая скрытая высота, м. */
const HIDDEN_BASE_PLAN = 0.98;
const HIDDEN_BASE_MIN = 1;

const KNOWN_ROOFS = new Set(ROOF_SHAPES);
const LENGTH_TAGS = ['height', 'min_height', 'roof:height'];
const COUNT_TAGS = ['building:levels', 'building:min_level', 'roof:levels'];

/**
 * Ошибочные ключи из разделов «Possible tagging mistakes» вики (Key:building:levels, roof:shape, building:colour,
 * building:material, roof:material, building:part…) → правильный ключ.
 */
const WRONG_KEYS: Record<string, string> = {
  'building:level': 'building:levels', levels: 'building:levels', 'building:height': 'height', 'building:min_height': 'min_height',
  'building:roof:shape': 'roof:shape', roof: 'roof:shape', 'roof:type': 'roof:shape', roof_shape: 'roof:shape',
  'building:facade:colour': 'building:colour', 'building:facade:color': 'building:colour', 'building:color': 'building:colour',
  'building:roof:colour': 'roof:colour', 'building:roof:color': 'roof:colour', 'roof:color': 'roof:colour',
  'building:lateral:material': 'building:material', 'building:facade:material': 'building:material', 'facade:material': 'building:material',
  'building:roof': 'roof:material', 'building:roof:material': 'roof:material',
  buildingpart: 'building:part', building_part: 'building:part', 'roof:level': 'roof:levels', 'building:min_levels': 'building:min_level',
  'building:max_level': 'max_level',
};
/** Значения roof:shape из «Values with problems» без однозначной замены (у остальных — ROOF_SYNONYMS в heights). */
const ROOF_UNCLEAR: Record<string, string> = {};
/** gabled_height_moved в вики — документированное значение, хотя рисуем его как saltbox. */
const ROOF_DOCUMENTED = new Set(['gabled_height_moved', 'many']);
const COMPASS = /^(N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW)$/;
const COMPASS_WORDS: Record<string, string> = { north: 'N', south: 'S', east: 'E', west: 'W' };
const COLOUR_KEYS = ['building:colour', 'roof:colour'];

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

/** Почему длина не разобралась: подсказка по типичным ошибкам из Key:height. */
function lengthHint(v: string): string {
  if (/^\s*-?\d+,\d+/.test(v)) return tr('десятичный разделитель — точка: 0.8, а не 0,8');
  if (/[;]/.test(v)) return tr('нужно одно значение, без «;»');
  if (/^\s*\d+(\.\d+)?\s*-\s*\d/.test(v)) return tr('диапазон не допускается: низ — в min_height, верх — в height');
  if (/^[<>~]/.test(v.trim())) return tr('оценку пишут в est_height, здесь — только число');
  return tr('ожидаются метры: 12, 12.5, «12 m», 40 ft, 7\'4"');
}

type Deprecation = { old: Record<string, string>; replace?: Record<string, string> };
/** Список устаревших тегов iD: грузится отдельно (src/osm/presets.ts), до загрузки — пусто. */
let deprecatedList: readonly Deprecation[] = [];
export function setDeprecatedTags(list: readonly Deprecation[]) { deprecatedList = list; }

/**
 * Длины в метрах: не число (запятая → точка), отрицательное, единица без пробела («0.98m» → «0.98 m»,
 * вики Map_features/Units — данные единообразнее).
 */
function lengthIssues(t: Record<string, string>, keys: readonly string[], add: (level: IssueLevel, code: string, text: string, fix?: Fix) => void): void {
  const set = (tags: Record<string, string>): Fix => ({ label: Object.entries(tags).map(([k, v]) => `${k}=${v}`).join(', '), tags });
  for (const k of keys) {
    const v = t[k];
    if (v === undefined) continue;
    const n = parseLength(v);
    if (n === undefined) {
      // Запятая вместо точки — заменить, если после этого число разбирается
      const dot = /^\s*-?\d+,\d+/.test(v) && !/[;]/.test(v) ? v.replace(',', '.').trim() : undefined;
      add('error', 'number', tr('{tag} — не число: {hint}.', { tag: `${k}=${v}`, hint: lengthHint(v) }), dot && parseLength(dot) !== undefined ? set({ [k]: dot }) : undefined);
    }
    else if (n < 0) add('error', 'number', tr('{tag} — отрицательное значение.', { tag: `${k}=${v}` }));
    else if (/^\s*\d+(\.\d+)?(m|ft)$/.test(v)) add('warning', 'number', tr('{tag} — единицу пишут через пробел: {example}.', { tag: `${k}=${v}`, example: v.trim().replace(/(m|ft)$/, ' $1') }),
      set({ [k]: v.trim().replace(/(m|ft)$/, ' $1') }));
  }
}

/** Проблемы тегов одного объекта. */
export function validateTags(key: string, t: Record<string, string>, hasParts = false): Issue[] {
  const out: Issue[] = [];
  const add = (level: IssueLevel, code: string, text: string, fix?: Fix) => out.push({ key, level, code, text, ...(fix ? { fix } : {}) });
  const set = (tags: Record<string, string | undefined>): Fix => ({
    label: Object.entries(tags).map(([k, v]) => (v === undefined ? tr('удалить {tag}', { tag: k }) : `${k}=${v}`)).join(', '), tags,
  });
  for (const [wrong, right] of Object.entries(WRONG_KEYS)) {
    if (t[wrong] === undefined) continue;
    // roof=* бывает и самостоятельным тегом (roof=yes у навесов) — только когда roof:shape не задан
    if (wrong === 'roof' && (t['roof:shape'] !== undefined || /^(yes|no)$/.test(t.roof))) continue;
    const tag = `${wrong}=${t[wrong]}`;
    add('warning', 'key', t[right] !== undefined
      ? tr('{tag} — ошибочный ключ, правильно {key} (уже задан: {value}).', { tag, key: right, value: t[right] })
      : tr('{tag} — ошибочный ключ, правильно {key}.', { tag, key: right }),
    t[right] === undefined ? { label: tr('переименовать в {key}', { key: right }), tags: { [wrong]: undefined, [right]: t[wrong] } } : undefined);
  }
  // window=* — ключ точки окна; у здания или части признак окон пишут windows=yes/no
  if (!key.startsWith('node/') && (t.building !== undefined || t['building:part'] !== undefined) && /^(yes|no)$/.test(t.window ?? '')) {
    const tag = `window=${t.window}`;
    add('warning', 'key', t.windows !== undefined
      ? tr('{tag} — ключ окна-точки; у здания правильно {key} (уже задан: {value}).', { tag, key: 'windows', value: t.windows })
      : tr('{tag} — ключ окна-точки; у здания правильно {key}.', { tag, key: 'windows' }),
    t.windows === undefined ? { label: tr('переименовать в {key}', { key: 'windows' }), tags: { window: undefined, windows: t.window } } : undefined);
  }
  if (t.building === 'part') add('warning', 'key', tr('building=part — ошибка: части размечают building:part=yes.'),
    t['building:part'] === undefined ? set({ building: undefined, 'building:part': 'yes' }) : undefined);
  if (t.building === 'entrance') add('warning', 'key', tr('building=entrance — вход обозначают узлом entrance=* на контуре здания.'));
  if (t['building:part'] !== undefined && /^\d+$/.test(t['building:part'])) add('warning', 'key', tr('{tag} — число вместо вида части (yes, roof, column…).', { tag: `building:part=${t['building:part']}` }));
  if (t.building !== undefined || t['building:part'] !== undefined) {
    for (const tag of ['min_level', 'max_level'] as const) if (t[tag] !== undefined && !Number.isFinite(Number(t[tag])))
      add('error', 'indoor-level', tr('{tag}={value} — номер этажа должен быть числом.', { tag, value: t[tag] }));
    const minIndoor = Number(t.min_level), maxIndoor = Number(t.max_level);
    if (t.min_level !== undefined && t.max_level !== undefined && Number.isFinite(minIndoor) && Number.isFinite(maxIndoor) && minIndoor > maxIndoor)
      add('error', 'indoor-level', tr('min_level={min} выше max_level={max} — проверьте границы этажей здания.', { min: t.min_level, max: t.max_level }));
  }
  lengthIssues(t, LENGTH_TAGS, add);
  if (parseLength(t.height) === 0) add('warning', 'number', tr('height=0 — у здания нулевая высота.'));

  // Низ задан в метрах (min_height) — building:min_level с ним лишний: убрать
  const dropMinLevel = t['building:min_level'] !== undefined && parseLength(t.min_height) !== undefined ? set({ 'building:min_level': undefined }) : undefined;
  for (const k of COUNT_TAGS) {
    if (t[k] === undefined) continue;
    const n = Number(t[k]);
    if (!Number.isFinite(n)) {
      add('error', 'number', k === 'roof:levels' && /flat/i.test(t[k])
        ? tr('{tag} — не число (форма крыши — roof:shape=flat).', { tag: `${k}=${t[k]}` })
        : tr('{tag} — не число.', { tag: `${k}=${t[k]}` }));
    } else if (n < 0) add('error', 'number', tr('{tag} — отрицательное значение (подземные этажи — building:levels:underground).', { tag: `${k}=${t[k]}` }));
    else if (!Number.isInteger(n)) add('error', 'number', tr('{tag} — этажи считают целыми; дробную высоту задают через {key}.',
      { tag: `${k}=${t[k]}`, key: k === 'building:min_level' ? 'min_height' : k === 'roof:levels' ? 'roof:height' : 'height' }),
      k === 'building:min_level' ? dropMinLevel : undefined);
  }
  const under = t['building:levels:underground'];
  if (under !== undefined && !(Number.isInteger(Number(under)) && Number(under) >= 0)) add('error', 'number', tr('{tag} — нужно целое неотрицательное число подземных этажей.', { tag: `building:levels:underground=${under}` }));
  if (t['building:min_level'] !== undefined && Number(t['building:min_level']) === 0) add('warning', 'levels', tr('building:min_level=0 — лишний тег: часть и так начинается с земли.'), set({ 'building:min_level': undefined }));
  if (t['building:min_level'] !== undefined && t['building:levels'] === undefined) add('warning', 'levels', tr('building:min_level без building:levels — число этажей части не определено.'), dropMinLevel);
  if (Number(t['building:levels']) === 0 && !(Number(t['building:levels:underground']) > 0)) add('warning', 'levels', tr('building:levels=0 — у здания нет надземных этажей (подземное — с building:levels:underground).'));
  const height = parseLength(t.height), min = parseLength(t.min_height), roof = parseLength(t['roof:height']);
  const roofOnly = roofOnlyPart(t);
  const before = out.length;
  if (height !== undefined && min !== undefined && (min > height || (min === height && !roofOnly))) {
    add('error', 'heights', tr('min_height ({min} м) не меньше height ({height} м) — объём вывернут. height отсчитывают от земли до верха, а не от min_height.', { min: fmt(min), height: fmt(height) }));
  } else if (height !== undefined && roof !== undefined && roofShapeOf(t) !== 'flat' && roof > height - (min ?? 0) + 0.01) {
    add('warning', 'heights', tr('roof:height ({roof} м) больше высоты объёма ({height} м) — крыша обрезана.', { roof: fmt(roof), height: fmt(height - (min ?? 0)) }));
  }
  const levels = Number(t['building:levels']), minLevel = Number(t['building:min_level']);
  if (t.location === 'underground' && Number.isFinite(levels) && levels > 0) {
    add('warning', 'underground-levels', tr('location=underground противоречит building:levels={levels}: building:levels задаёт число надземных этажей. Проверьте расположение здания; подземные этажи задаются building:levels:underground.', { levels: t['building:levels'] }));
  }
  if (t['building:levels'] !== undefined && t['building:min_level'] !== undefined && Number.isFinite(levels) && Number.isFinite(minLevel) && (levels < minLevel || (levels === minLevel && !roofOnly))) {
    add('error', 'levels', tr('building:levels ({levels}) не больше building:min_level ({min}) — '
      + 'building:levels считает этажи от земли, включая пропущенные снизу.', { levels: t['building:levels'], min: t['building:min_level'] }));
  } else if (!roofOnly && out.length === before && height !== undefined && t['building:levels'] !== undefined && Number.isFinite(levels) && levels > (Number(minLevel) || 0)) {
    const h = computeHeights(t);
    const step = (h.wallTop - h.min) / (levels - (Number(minLevel) || 0));
    if (step < MIN_LEVEL_HEIGHT || step > MAX_LEVEL_HEIGHT) {
      add('warning', 'levels', tr('building:levels={levels} при высоте стен {walls} м — этаж выходит {step} м.', { levels: t['building:levels'], walls: fmt(h.wallTop - h.min), step: fmt(step) }));
    }
  }
  const raw = t['roof:shape'], shape = raw?.trim().toLowerCase();
  if (shape === 'many' && ((t['building:part'] !== undefined && t['building:part'] !== 'no') || (t.building !== undefined && !hasParts))) {
    add('warning', 'roof-detail', tr('roof:shape=many — для точного 3D-представления уточните формы крыши на отдельных building:part. Сам тег допустим и не требует удаления.'));
  }
  if (shape !== undefined) {
    const main = roofShapeOf(t);
    if (/^\d+(\.\d+)?$/.test(shape)) add('warning', 'roof', tr('roof:shape={value} — число вместо формы; число этажей в крыше — roof:levels.', { value: raw! }));
    else if (ROOF_UNCLEAR[shape]) add('warning', 'roof', tr('roof:shape={value} — {hint}.', { value: raw!, hint: ROOF_UNCLEAR[shape] }));
    else if (!KNOWN_ROOFS.has(main)) add('warning', 'roof', tr('roof:shape={value} — неизвестная форма крыши (рисуется плоской).', { value: raw! }));
    else if (shape !== main && !ROOF_DOCUMENTED.has(shape)) add('warning', 'roof', tr('roof:shape={value} — значение с проблемами, основное — {main}.', { value: raw!, main }), set({ 'roof:shape': main }));
    else if (raw !== shape) add('warning', 'roof', tr('roof:shape={value} — значения пишут строчными: {lower}.', { value: raw!, lower: shape }), set({ 'roof:shape': shape }));
  }
  // roofShapeOf also maps many/mixed to flat for rendering; that fallback says nothing about roof levels.
  if (Number(t['roof:levels']) > 0 && shape === 'flat') {
    add('warning', 'roof', tr('roof:levels={levels} при roof:shape=flat — в плоской крыше нет этажей.', { levels: t['roof:levels'] }));
  }
  const orient = t['roof:orientation'];
  if (orient !== undefined && orient !== 'along' && orient !== 'across') {
    const o = orient.trim().toLowerCase(), word = COMPASS_WORDS[o];
    const hint = o === 'accross' ? tr('правильно across') : word ? tr('сторону света пишут в roof:direction={dir}', { dir: word }) : tr('допустимо along или across');
    const fix = o === 'accross' || o === 'across' || o === 'along' ? set({ 'roof:orientation': o.replace('accross', 'across') })
      : word && t['roof:direction'] === undefined ? set({ 'roof:orientation': undefined, 'roof:direction': word }) : undefined;
    add('warning', 'roof', tr('roof:orientation={value} — {hint}.', { value: orient, hint }), fix);
  }
  const dir = t['roof:direction'];
  if (dir !== undefined) {
    const deg = Number(dir);
    if (dir === 'along' || dir === 'across') add('warning', 'roof', tr('roof:direction={value} — это значение roof:orientation.', { value: dir }),
      orient === undefined ? set({ 'roof:direction': undefined, 'roof:orientation': dir }) : undefined);
    else if (COMPASS_WORDS[dir.toLowerCase()]) add('warning', 'roof', tr('roof:direction={value} — пишут буквой: {letter}.', { value: dir, letter: COMPASS_WORDS[dir.toLowerCase()] }), set({ 'roof:direction': COMPASS_WORDS[dir.toLowerCase()] }));
    else if (COMPASS.test(dir.toUpperCase()) && !COMPASS.test(dir)) add('warning', 'roof', tr('roof:direction={value} — стороны света пишут заглавными: {upper}.', { value: dir, upper: dir.toUpperCase() }), set({ 'roof:direction': dir.toUpperCase() }));
    else if (!COMPASS.test(dir) && !(dir.trim() !== '' && Number.isFinite(deg) && deg >= 0 && deg <= 360)) add('warning', 'roof', tr('roof:direction={value} — ожидаются градусы 0–360 или N, NE, SSW…', { value: dir }));
  }
  if (orient !== undefined && dir !== undefined) add('warning', 'roof', tr('Заданы и roof:orientation, и roof:direction — это альтернативы, оставьте одно.'), set({ 'roof:orientation': undefined }));
  const angle = t['roof:angle'];
  if (angle !== undefined) {
    const a = Number(angle);
    if (!Number.isFinite(a) || a < 0 || a > 90) add('warning', 'roof', tr('roof:angle={value} — ожидается угол в градусах 0–90.', { value: angle }));
  }
  for (const k of COLOUR_KEYS) {
    const v = t[k];
    if (v === undefined) continue;
    if (v.startsWith('#') && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) add('warning', 'colour', tr('{tag} — неверный hex-цвет (нужно #RGB или #RRGGBB).', { tag: `${k}=${v}` }));
    else if (/^gray$/i.test(v)) add('warning', 'colour', tr('{tag} — в OSM британское написание: grey.', { tag: `${k}=${v}` }), set({ [k]: 'grey' }));
  }
  out.push(...validateDeprecated(key, t));
  return out;
}

/**
 * Вход в здание (entrance=*, въезд на парковку) — он же дверь плана этажа: без indoor=door и level=* поэтажный план
 * его толкует сам (этаж 0). Исправление ставит недостающие ключи.
 */
export function entranceIndoorIssue(key: string, t: Record<string, string>): Issue | undefined {
  const kind = entranceOf(t);
  if (!key.startsWith('node/') || !kind || kind === 'no' || (t.indoor !== undefined && (t.level !== undefined || t.repeat_on !== undefined))) return;
  const tags: Record<string, string> = {};
  if (t.indoor === undefined) tags.indoor = 'door';
  if (t.level === undefined && t.repeat_on === undefined) tags.level = '0';
  return { key, level: 'warning', code: 'indoor-door',
    text: tr('Вход без indoor-ключей: для поэтажного плана добавьте {tags}.', { tags: Object.entries(tags).map(([k, v]) => `${k}=${v}`).join(' + ') }),
    fix: { label: Object.entries(tags).map(([k, v]) => `${k}=${v}`).join(', '), tags } };
}

/**
 * Ошибки Simple Indoor Tagging и страниц его ключей. Проверяем только загруженные indoor-объекты.
 * interiorDoor и outerDoor — по геометрии: дверь далеко от наружных стен / на наружной стене на своём этаже.
 */
/** Размеры дерева в метрах (вики Key:circumference, Key:diameter_crown). */
const TREE_LENGTH_TAGS = ['height', 'circumference', 'diameter_crown'];

/** Отдельное дерево на карте (natural=tree): размеры — числа, единица через пробел. */
export function validateTree(key: string, t: Record<string, string>): Issue[] {
  const out: Issue[] = [];
  lengthIssues(t, TREE_LENGTH_TAGS, (level, code, text, fix) => out.push({ key, level, code, text, ...(fix ? { fix } : {}) }));
  return out;
}

/** innerEntrance — вход (entrance=*) не на наружной оболочке своего этажа, а внутри здания. */
export function validateIndoor(f: Pick<IndoorFeature, 'key' | 'tags'>, interiorDoor = false, outerDoor = false, innerEntrance = false): Issue[] {
  if (f.key.endsWith('#poi')) return []; // значок уже представлен площадным объектом
  const { key, tags: t } = f;
  const out: Issue[] = [];
  const add = (level: IssueLevel, code: string, text: string, fix?: Fix) => out.push({ key, level, code, text, ...(fix ? { fix } : {}) });
  const space = ['room', 'area', 'corridor', 'wall', 'level', 'column'].includes(t.indoor);
  if (t.natural === 'tree') lengthIssues(t, TREE_LENGTH_TAGS, add);

  if (t.inside !== undefined) add('warning', 'indoor-key', tr('inside=* — неустоявшийся ключ; проверьте, нужен ли здесь indoor=*.'));
  if (t.indoor === 'highway' || t.indoor === 'stairs') add('warning', 'indoor-key',
    tr('indoor={value} — тип объекта указывают отдельным тегом; для общего признака используют indoor=yes.', { value: t.indoor }));
  if (space && t.level === undefined) add('error', 'indoor-level', tr('У indoor-объекта нет level=* — этаж обязателен для поэтажного плана.'));
  // Платформа и путь в здании вокзала: на плане показаны на этаже 0, пока этаж не указан
  if (transitOf(t) && t.level === undefined && t.repeat_on === undefined) add('warning', 'indoor-level',
    transitOf(t) === 'platform'
      ? tr('Платформа в здании без level=*: на плане показана на этаже 0. Укажите этаж платформы.')
      : tr('Путь в здании без level=*: на плане показан на этаже 0. Укажите этаж пути.'),
    { label: 'level=0', tags: { level: '0' } });
  // Площадная платформа с этажом, но без indoor: на плане показана, но для indoor-схемы это площадка этажа
  if (transitOf(t) === 'platform' && t.indoor === undefined && t.level !== undefined && !(f as Partial<IndoorFeature>).line) add('warning', 'indoor-platform',
    tr('Платформа с level=*, но без indoor=*: для поэтажного плана платформу отмечают как indoor=area.'),
    { label: 'indoor=area', tags: { indoor: 'area' } });
  if (t.room !== undefined && t.indoor !== 'room' && t.indoor !== 'area' && t.indoor !== 'corridor') add('warning', 'indoor-room',
    t.indoor === 'wall' || t.indoor === 'column'
      ? tr('indoor={indoor} несовместим с room={room}: назначение помещения не задаётся стене или колонне. Проверьте тип объекта или удалите room=*.', { indoor: t.indoor, room: t.room })
      : tr('room=* описывает назначение помещения; проверьте indoor=room или indoor=area.'));
  // Только по геометрии: indoor=door + entrance=yes на наружной стене — обычный вход в здание (Simple Indoor Tagging)
  if (t.entrance === 'yes' && interiorDoor) add('warning', 'indoor-door',
    tr('Внутренняя дверь: entrance=yes обозначает вход в здание; используйте indoor=door и door=*.'),
    { label: t.door === undefined ? tr('удалить entrance, добавить door=yes') : tr('удалить entrance'),
      tags: { entrance: undefined, indoor: 'door', ...(t.door === undefined ? { door: 'yes' } : {}) } });
  // Дверь на наружной стене — вход в здание: entrance=* (тип входа — в свойствах двери)
  if (outerDoor && t.entrance === undefined) add('warning', 'indoor-door',
    tr('Дверь на наружной стене: вход в здание обозначают entrance=* (тип входа можно уточнить в свойствах двери).'),
    { label: 'entrance=yes', tags: { entrance: 'yes' } });
  if (t.indoor === 'door' && t.door === undefined && t.entrance !== 'yes') add('warning', 'indoor-door',
    tr('Для внутренней двери indoor=door укажите также door=* (door=no для открытого прохода).'),
    { label: 'door=yes', tags: { door: 'yes' } });
  if (t.door === 'loadingdock') add('warning', 'indoor-door', tr('door=loadingdock — погрузочную платформу обозначают amenity=loading_dock.'));
  // Вход не на контуре, но на наружной стене своего этажа — обычный вход; внутри оболочки — проверить
  if (innerEntrance && t.entrance !== undefined && !(t.entrance === 'yes' && interiorDoor)) add('warning', 'indoor-door',
    tr('Вход (entrance={value}) внутри здания, а не на наружной стене своего этажа: проверьте этаж и положение двери.', { value: t.entrance }));
  const missing = entranceIndoorIssue(key, t);
  if (missing) out.push(missing);
  if (t.entrance === 'gate') add('warning', 'indoor-door', tr('entrance=gate — для ворот проверьте barrier=gate.'));
  if (t['addr:entrance'] === 'yes') add('warning', 'indoor-door', tr('addr:entrance=yes — вход обозначают тегом entrance=*.'));

  for (const tag of ['level', 'repeat_on'] as const) {
    const value = t[tag];
    if (value === undefined) continue;
    const parts = value.split(';').map((s) => s.trim());
    if (parts.some((part) => !/^-?\d+(?:\.\d+)?(?:\s*-\s*-?\d+(?:\.\d+)?)?$/.test(part)) || !parseLevels(value).length)
      add('error', 'indoor-level', tr('{tag}={value} — нужны номера этажей через «;» или диапазон, например -1;0;1 либо -1-1.', { tag, value }));
  }
  // Одинаковая точка на нескольких этажах (дверь лифта, огнетушитель): по Simple Indoor Tagging — level с исходным
  // этажом и repeat_on с остальными. Несколько значений level у точки означают объект на несколько этажей
  const repeatedPoint = key.startsWith('node/') && t.repeat_on === undefined
    && (t.indoor === 'door' || t.door !== undefined || t.entrance !== undefined || t.emergency !== undefined || t.window !== undefined);
  const pointLevels = repeatedPoint && t.level !== undefined ? [...new Set(parseLevels(t.level))].sort((a, b) => a - b) : [];
  if (pointLevels.length > 1) {
    const [base, ...rest] = pointLevels;
    add('warning', 'indoor-level',
      tr('level={value} у точки — одинаковые копии на других этажах задают через repeat_on=*, в level — один этаж.', { value: t.level! }),
      { label: `level=${base}, repeat_on=${rest.join(';')}`, tags: { level: String(base), repeat_on: rest.join(';') } });
  }
  if (t.repeat_on !== undefined && t.level === undefined) add('warning', 'indoor-level',
    tr('repeat_on=* задаёт повторения; исходный этаж укажите в level=*.'));
  if (t.repeat_on !== undefined && t.level !== undefined) {
    const base = new Set(parseLevels(t.level));
    // Исправление: исходные этажи — вон из повторений; не осталось ничего — repeat_on не нужен
    // Точка (дверь лифта и т. п.) с несколькими этажами в level: сразу level — нижний, repeat_on — остальные,
    // иначе после правки сработала бы проверка «level=… у точки»
    const point = key.startsWith('node/') && (t.indoor === 'door' || t.door !== undefined || t.entrance !== undefined || t.emergency !== undefined || t.window !== undefined);
    const all = [...new Set([...base, ...parseLevels(t.repeat_on)])].sort((a, b) => a - b);
    const [low, ...others] = point && base.size > 1 ? all : [undefined, ...all.filter((n) => !base.has(n))];
    const fix: Fix = low !== undefined
      ? { label: `level=${low}, repeat_on=${others.join(';')}`, tags: { level: String(low), repeat_on: others.length ? others.join(';') : undefined } }
      : others.length ? { label: `repeat_on=${others.join(';')}`, tags: { repeat_on: others.join(';') } }
      : { label: tr('убрать repeat_on'), tags: { repeat_on: undefined } };
    if (parseLevels(t.repeat_on).some((n) => base.has(n))) add('warning', 'indoor-level',
      tr('repeat_on=* повторяет этаж из level=* — исходный этаж в список повторений не включают.'), fix);
  }
  out.push(...validateDeprecated(key, t));
  return out;
}

/**
 * Помещение, коридор или зона с несколькими level, у которых двери на разных этажах, — скорее всего одинаковые помещения
 * типовых этажей, записанные одним объектом (а не зал в несколько светов). Предлагаем копию на каждый этаж.
 * Лестницы, лифты и эскалаторы проходят сквозь этажи — их не трогаем.
 */
export function validateRepeatedRooms(features: IndoorFeature[]): Issue[] {
  const doors = features.filter((f) => f.kind === 'poi' && f.point && !f.key.endsWith('#poi')
    && !!(f.tags.door || f.tags.indoor === 'door' || f.tags.entrance));
  const elevators = features.filter((f) => f.kind === 'poi' && f.point && f.tags.highway === 'elevator');
  const same = (a: LonLat, b: LonLat) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  const out: Issue[] = [];
  for (const f of features) {
    const t = f.tags;
    if (f.line || f.escalator || f.escalatorArea || !['room', 'area', 'corridor'].includes(t.indoor)) continue;
    if (t.stairs === 'yes' || t.room === 'stairs' || t.highway === 'steps' || t['area:highway'] === 'steps' || t.conveying !== undefined
      || t.room === 'elevator' || t.highway === 'elevator') continue;
    const levels = [...new Set(parseLevels(t.level))].sort((a, b) => a - b);
    if (levels.length < 2) continue;
    const inside = (p: LonLat) => f.polygons.some((q) => pointInRing(p, q.outer) && !q.inners.some((h) => pointInRing(p, h)));
    if (elevators.some((e) => inside(e.point!))) continue;
    const rings = f.polygons.flatMap((q) => [q.outer, ...q.inners]);
    const doorLevels = new Set<number>();
    for (const d of doors) {
      if (!rings.some((r) => r.some((v) => same(v, d.point!)))) continue;
      for (const l of [...parseLevels(d.tags.level), ...parseLevels(d.tags.repeat_on)]) if (levels.includes(l)) doorLevels.add(l);
    }
    if (doorLevels.size < 2) continue;
    const [base, ...rest] = levels;
    out.push({ key: f.key, level: 'warning', code: 'indoor-level',
      text: tr('level={value}: двери на разных этажах — похоже на одинаковые помещения разных этажей, а не одно помещение в несколько этажей.', { value: t.level }),
      fix: { label: tr('копии на этажах {levels}', { levels: rest.join(';') }), tags: { level: String(base) }, splitLevels: rest.map(String) } });
  }
  return out;
}

/**
 * Эскалатор (ось highway=steps или площадь indoor=area с conveying) с level больше чем на два этажа — стопка
 * эскалаторов одним объектом. Предлагаем разбить на пары соседних этажей; ось — на новых узлах.
 */
/** Ключи линейной стены: снимаются с пути, лежащего на контуре полигональной стены. */
const LINEAR_WALL_KEYS = ['indoor', 'level', 'repeat_on', 'wall', 'height', 'min_height', 'material', 'width', 'area'];

/**
 * Линейная стена на периметре полигональной: путь indoor=wall (член мультиполигона стены или отдельный путь по тем же
 * узлам) на тех же этажах — стена описана дважды. Исправление — снять с пути ключи линейной стены.
 */
export function validateWallPerimeters(features: IndoorFeature[]): Issue[] {
  const walls = features.filter((f) => f.kind === 'wall' && f.tags.indoor === 'wall');
  const polys = walls.filter((f) => !f.line && f.polygons.some((p) => p.outerIds?.length));
  if (!polys.length) return [];
  const rings = polys.map((f) => ({ f, ids: f.polygons.map((p) => new Set([...(p.outerIds ?? []), ...(p.innerIds ?? []).flat()])) }));
  const sameLevels = (a: number[], b: number[]) => { const x = [...new Set(a)].sort(), y = [...new Set(b)].sort(); return x.length === y.length && x.every((n, i) => n === y[i]); };
  const out: Issue[] = [];
  for (const w of walls) {
    if (!w.key.startsWith('way/')) continue;
    const ids = w.polygons[0]?.outerIds;
    if (!ids || ids.length < 2) continue;
    const host = rings.find((r) => r.f.key !== w.key && sameLevels(r.f.levels, w.levels) && r.ids.some((set) => ids.every((id) => set.has(id))));
    if (!host) continue;
    out.push({ key: w.key, other: host.f.key, level: 'warning', code: 'indoor-wall',
      text: tr('Линейная стена на контуре полигональной стены {other}: стена описана дважды. Снимите с пути ключи стены.', { other: host.f.key }),
      fix: { label: tr('снять ключи стены'), tags: Object.fromEntries(LINEAR_WALL_KEYS.filter((k) => w.tags[k] !== undefined).map((k) => [k, undefined])) } });
  }
  return out;
}

/** Заведение узлом внутри здания с поэтажным планом, но без level: на плане оно на каждом этаже (пунктиром). */
export function validateUnleveledPois(features: IndoorFeature[]): Issue[] {
  return features.filter((f) => f.kind === 'poi' && f.noLevel && f.point).map((f) => ({ key: f.key, level: 'warning' as const, code: 'indoor-level',
    text: tr('Нет level: внутри здания с поэтажным планом этаж не указан — на плане объект показан на каждом этаже пунктиром.') }));
}

export function validateStackedEscalators(features: IndoorFeature[]): Issue[] {
  const out: Issue[] = [];
  for (const f of features) {
    const t = f.tags;
    const escalator = !!t.conveying && t.conveying !== 'no' && (t.highway === 'steps' || t.indoor === 'area');
    // Лестница: ось highway=steps или её площадь (stairs=yes, room=stairs, area:highway=steps)
    const stairs = !escalator && (t.highway === 'steps' || t.stairs === 'yes' || t.room === 'stairs' || t['area:highway'] === 'steps');
    if (!escalator && !stairs) continue;
    const levels = [...new Set(parseLevels(t.level))].sort((a, b) => a - b);
    if (levels.length < 3) continue;
    const pairs = levels.slice(1).map((l, i) => `${levels[i]};${l}`);
    const axis = t.highway === 'steps' && !!f.line;
    out.push({ key: f.key, level: 'warning', code: 'indoor-level',
      text: stairs
        ? tr('level={value} у лестницы — похоже на несколько маршей друг над другом; каждый соединяет два соседних этажа.', { value: t.level })
        : tr('level={value} у эскалатора — похоже на несколько эскалаторов друг над другом; каждый соединяет два соседних этажа.', { value: t.level }),
      fix: { label: tr('разделить: {levels}', { levels: pairs.join(', ') }), tags: { level: pairs[0] }, splitLevels: pairs.slice(1), ...(axis ? { splitNewNodes: true } : {}) } });
  }
  return out;
}

/** Наклон эскалатора, °: обычный — 27–35, с допуском. Считается по наклонной части модели — без площадок по концам. */
const ESCALATOR_ANGLE = { min: 15, max: 38 };

/**
 * Эскалаторы (путь highway=steps + conveying): этажи концов, наклон по длине и высоте этажей, концы внутри этажа.
 * floorOf — высота пола этажа, м, и задана ли высота этажей явно; на этаже без контуров (нет помещений, коридоров,
 * indoor=level) концы не проверяются.
 */
export function validateEscalators(features: IndoorFeature[], floorOf: (n: number) => { floor: number; explicit: boolean } | undefined): Issue[] {
  const out: Issue[] = [];
  for (const f of features) {
    if (!f.escalator) continue;
    const t = f.tags, line = f.polygons[0]?.outer ?? [];
    const levels = [...new Set(parseLevels(t.level))].sort((a, b) => a - b);
    if (levels.length < 2) {
      out.push({ key: f.key, level: 'warning', code: 'indoor-level',
        text: tr('У эскалатора level={value}: нужны этажи обоих концов, например 0;1.', { value: t.level ?? '—' }) });
      continue;
    }
    if (t.incline !== 'up' && t.incline !== 'down')
      out.push({ key: f.key, level: 'warning', code: 'tag', text: tr('incline у марша: нужен up или down — иначе неясно, какой конец внизу.') });
    if (line.length > 2)
      out.push({ key: f.key, level: 'warning', code: 'geometry', text: tr('Эскалатор с изломами ({n} точек) — правится только эскалатор из двух точек.', { n: line.length }) });
    const lo = floorOf(levels[0]), hi = floorOf(levels[levels.length - 1]);
    if (line.length >= 2 && lo && hi && hi.floor > lo.floor) {
      const p = projector(line[0]), pts = line.map(p);
      const run = pts.slice(1).reduce((s, b, i) => s + Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]), 0);
      const ramp = run - (f.stairs ? 0 : 2 * escalatorLanding(run)), rise = hi.floor - lo.floor;
      const angle = Math.atan2(rise, Math.max(ramp, 1e-3)) * 180 / Math.PI;
      if (f.stairs) {
        if (angle < 20 || angle > 45) out.push({ key: f.key, level: 'warning', code: 'geometry',
          text: tr('Наклон лестницы {angle}°: длина {run} м, перепад {rise} м; обычно 25–40°. Проверьте level и длину.',
            { angle: Math.round(angle), run: run.toFixed(1), rise: rise.toFixed(1) }) });
      } else if (angle < ESCALATOR_ANGLE.min || angle > ESCALATOR_ANGLE.max)
        out.push({ key: f.key, level: 'warning', code: 'geometry',
          text: tr('Наклон эскалатора {angle}°: наклонная часть {ramp} м (ось {run} м без площадок по концам), перепад {rise} м; обычно 27–35°. Проверьте level и длину.',
            { angle: Math.round(angle), ramp: ramp.toFixed(1), run: run.toFixed(1), rise: rise.toFixed(1) })
            + (lo.explicit && hi.explicit ? '' : ' ' + tr('Высота этажей оценочная (не задана явно) — реальный наклон может быть другим.')) });
    }
    // Концы — внутри помещений, коридоров или контура своего этажа
    const ends: [LonLat | undefined, number][] = t.incline === 'down' ? [[line[0], levels[levels.length - 1]], [line[line.length - 1], levels[0]]]
      : [[line[0], levels[0]], [line[line.length - 1], levels[levels.length - 1]]];
    for (const [at, n] of ends) {
      if (!at) continue;
      const floor = features.filter((g) => !g.line && !g.point && !g.escalator && g.levels.includes(n) && ['room', 'area', 'corridor', 'level'].includes(g.kind));
      if (!floor.length) continue;
      const inside = floor.some((g) => g.polygons.some((q) => pointInRing(at, q.outer) && !q.inners.some((r) => pointInRing(at, r))));
      if (!inside) out.push({ key: f.key, level: 'warning', code: 'geometry',
        text: tr('Конец эскалатора на этаже {n} — вне помещений и контура этажа.', { n }) });
    }
  }
  return out;
}

/** Локальная проекция в метры вокруг точки (для площадей и пересечений в пределах здания). */
function projector(origin: LonLat): ((c: LonLat) => [number, number]) & { back: (c: number[]) => LonLat } {
  const kx = Math.cos((origin[1] * Math.PI) / 180) * 111320, ky = 110540;
  return Object.assign(([x, y]: LonLat): [number, number] => [(x - origin[0]) * kx, (y - origin[1]) * ky],
    { back: ([x, y]: number[]): LonLat => [origin[0] + x / kx, origin[1] + y / ky] });
}

function ringArea(r: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(a) / 2;
}

function perimeter(r: [number, number][]): number {
  let l = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) l += Math.hypot(r[i][0] - r[j][0], r[i][1] - r[j][1]);
  return l;
}

const closed = (r: [number, number][]) => [...r, r[0]];

function toMulti(polys: Polygon[], p: (c: LonLat) => [number, number]): MultiPolygon {
  return polys.map((q) => [closed(q.outer.map(p)), ...q.inners.map((r) => closed(r.map(p)))]);
}

/** Расстояние от точки до отрезка, м. */
function segDist(q: number[], a: number[], b: number[]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}

function multiArea(m: MultiPolygon): number {
  return m.reduce((s, poly) => s + poly.reduce((t, r, i) => t + (i ? -1 : 1) * ringArea(r.slice(0, -1) as [number, number][]), 0), 0);
}

/** Пересекаются ли отрезки ab и cd во внутренних точках. */
function crosses(a: number[], b: number[], c: number[], d: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Самопересечение кольца (несмежные стороны пересекаются); до 2000 вершин — дальше не проверяем. */
export function selfIntersects(r: [number, number][]): boolean {
  const n = r.length;
  if (n < 4 || n > 2000) return false;
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (crosses(a, b, r[j], r[(j + 1) % n])) return true;
    }
  }
  return false;
}

/** Точки, где несмежные стороны кольца пересекаются (до 2000 вершин). */
function crossingPoints(r: [number, number][]): [number, number][] {
  const n = r.length, out: [number, number][] = [];
  if (n < 4 || n > 2000) return out;
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = r[j], d = r[(j + 1) % n];
      if (!crosses(a, b, c, d)) continue;
      const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
      const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

/**
 * Из узлов ids — те, что лишние (дрожание) во всех кольцах features, где встречаются. Узел, который в соседнем
 * пути — настоящий угол (общий узел на стыке зданий), не трогаем: удаление «со склейкой» срезало бы угол соседу.
 */
export function jitterEverywhere(ids: Set<number>, features: Feature3D[]): Set<number> {
  const bad = new Set<number>(), seen = new Set<number>();
  for (const f of features) for (const poly of f.polygons ?? []) {
    for (const [i, ring] of [poly.outer, ...poly.inners].entries()) {
      const rid = i ? poly.innerIds?.[i - 1] : poly.outerIds;
      if (!rid || !rid.some((id) => ids.has(id))) continue;
      const p = projector(ring[0]);
      const closed = rid.length > 1 && rid[0] === rid[rid.length - 1];
      const pts = (closed ? ring.slice(0, -1) : ring).map(p) as [number, number][];
      const gone = new Set(jitterVertices(pts).map((k) => rid[k]));
      for (const id of rid) if (ids.has(id)) { seen.add(id); if (!gone.has(id)) bad.add(id); }
    }
  }
  return new Set([...ids].filter((id) => !bad.has(id)));
}

/** Проблемы геометрии одного объекта. */
export function validateGeometry(f: Feature3D): Issue[] {
  // Открытая линия (линейная стена) и узел (дверь в сессии — «полигон» из одной точки) — не контуры: площади у них нет
  if (!f.polygons.length || (f as { line?: unknown }).line || f.key.startsWith('node/')) return [];
  const p = projector(f.polygons[0].outer[0]);
  const out: Issue[] = [];
  for (const poly of f.polygons) {
    for (const [i, ring] of [poly.outer, ...poly.inners].entries()) {
      const r = ring.map(p);
      const distinct = new Set(r.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`)).size;
      if (distinct >= 3 && selfIntersects(r)) {
        const text = i ? tr('Внутреннее кольцо самопересекается — объём строится неверно.') : tr('Контур самопересекается — объём строится неверно.');
        out.push({ key: f.key, level: 'error', code: 'self', text, points: crossingPoints(r).map(p.back) });
      } else if (distinct < 3 || ringArea(r) < MIN_AREA || (2 * ringArea(r) < MIN_WIDTH * perimeter(r) && 2 * ringArea(r) < SLIVER_SHARE * perimeter(r) ** 2 / 2)) {
        const params = { points: distinct, area: fmt(ringArea(r)) };
        const text = i ? tr('Внутреннее кольцо вырождено (разных точек: {points}, площадь {area} м²).', params)
          : tr('Контур вырожден (разных точек: {points}, площадь {area} м²).', params);
        out.push({ key: f.key, level: 'error', code: 'degenerate', text });
      } else {
        // Гармошка из вершин на прямой стене: на фасаде — вертикальные рёбра (рисуем объём без неё, dropJitter)
        const closed = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];
        const pts = closed ? r.slice(0, -1) : r;
        const gone = jitterVertices(pts as [number, number][]);
        const ids = i ? poly.innerIds?.[i - 1] : poly.outerIds;
        const nodes = ids ? [...new Set(gone.map((k) => ids[k]).filter((id): id is number => id !== undefined))] : [];
        if (gone.length) out.push({ key: f.key, level: 'warning', code: 'jitter', points: gone.map((k) => p.back(pts[k])),
          ...(nodes.length === gone.length ? { fix: { label: tr('Убрать лишние вершины'), tags: {}, dropNodes: nodes } } : {}),
          text: trn(gone.length, 'На контуре {n} лишняя вершина: отходит от прямой стены меньше чем на {tol} см (дрожание оцифровки).|На контуре {n} лишние вершины: отходят от прямой стены меньше чем на {tol} см (дрожание оцифровки).|На контуре {n} лишних вершин: отходят от прямой стены меньше чем на {tol} см (дрожание оцифровки).', { tol: Math.round(JITTER_TOL * 100) }) });
      }
    }
  }
  return out;
}

/** Проверка здания целиком: каждый объект и отношения между ними. */
export function validateBuilding(g: BuildingGroup, features: Feature3D[]): Issue[] {
  const role = new Map(g.members.map((k, i) => [k, g.roles[i]]));
  const out: Issue[] = [];
  for (const f of features) out.push(...validateTags(f.key, f.tags, f.hasParts || (role.get(f.key) === 'outline' && features.some((part) => role.get(part.key) === 'part'))), ...validateGeometry(f));
  const withGeom = features.filter((f) => f.polygons.length);
  if (!withGeom.length) return out;
  const p = projector(withGeom[0].polygons[0].outer[0]);
  const outline = withGeom.find((f) => role.get(f.key) === 'outline');
  const parts = withGeom.filter((f) => role.get(f.key) === 'part');
  // Геометрию с ошибками в булевы операции не пускаем — polygon-clipping на них падает или врёт
  const broken = new Set(out.filter((i) => i.code === 'degenerate' || i.code === 'self').map((i) => i.key));
  const geom = new Map<string, MultiPolygon>();
  const multi = (f: Feature3D) => geom.get(f.key) ?? geom.set(f.key, toMulti(f.polygons, p)).get(f.key)!;
  const safe = <T>(fn: () => T): T | undefined => { try { return fn(); } catch { return undefined; } };

  // Отношение type=building: ровно один контур (outline), члены — с building / building:part (вики Relation:building)
  if (g.type === 'relation' && g.id !== 0) {
    const outlines = g.members.filter((k, i) => g.roles[i] === 'outline');
    if (!outlines.length) out.push({ key: g.key, level: 'warning', code: 'relation', text: tr('В отношении здания нет члена с ролью outline — контура здания.') });
    else if (outlines.length > 1) out.push({ key: g.key, level: 'error', code: 'relation', text: trn(outlines.length, 'В отношении здания {n} контур (роль outline) — должен быть один.|В отношении здания {n} контура (роль outline) — должен быть один.|В отношении здания {n} контуров (роль outline) — должен быть один.') });
    for (const f of features) {
      const r = role.get(f.key);
      if (r === 'outline' && f.tags.building === undefined) out.push({ key: f.key, level: 'warning', code: 'relation', text: tr('Контур здания (роль outline) без тега building.'), fix: { label: 'building=yes', tags: { building: 'yes' } } });
      if (r === 'part' && f.tags['building:part'] === undefined) out.push({ key: f.key, level: 'warning', code: 'relation', text: tr('Часть здания (роль part) без тега building:part.'), fix: { label: 'building:part=yes', tags: { 'building:part': 'yes' } } });
      if (r !== undefined && !['outline', 'part', 'ridge', 'edge'].includes(r)) out.push({ key: f.key, level: 'warning', code: 'relation', text: r ? tr('Роль «{role}» в отношении здания — ожидаются outline или part.', { role: r }) : tr('Роль «пусто» в отношении здания — ожидаются outline или part.') });
    }
  }

  // Ищем корпуса, удалённые от основного скопления частей. Сравниваем именно части:
  // общий outline может охватывать ошибочно добавленный далёкий объект и скрыть разрыв.
  const solidParts = parts.filter((f) => !broken.has(f.key) && f.polygons.length);
  if (g.type === 'relation' && solidParts.length > 1) {
    const boxes = solidParts.map((f) => {
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (const poly of f.polygons) for (const c of poly.outer) {
        const [x, y] = p(c);
        w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y);
      }
      return { w, s, e, n, area: multiArea(multi(f)) };
    });
    const gap = (a: typeof boxes[number], b: typeof boxes[number]) =>
      Math.hypot(Math.max(0, a.w - b.e, b.w - a.e), Math.max(0, a.s - b.n, b.s - a.n));
    const seen = new Set<number>();
    const clusters: number[][] = [];
    for (let i = 0; i < solidParts.length; i++) {
      if (seen.has(i)) continue;
      const cluster = [i];
      seen.add(i);
      for (let j = 0; j < cluster.length; j++) for (let k = 0; k < solidParts.length; k++) {
        if (!seen.has(k) && gap(boxes[cluster[j]], boxes[k]) <= REMOTE_PART_GAP) { seen.add(k); cluster.push(k); }
      }
      clusters.push(cluster);
    }
    if (clusters.length > 1) {
      const om = outline && !broken.has(outline.key) ? multi(outline) : undefined;
      const inOutline = (f: Feature3D) => !!om && (safe(() => multiArea(polygonClipping.intersection(multi(f), om))) ?? 0) >= multiArea(multi(f)) * REMOTE_INSIDE;
      const main = clusters.reduce((best, cluster) => cluster.reduce((sum, i) => sum + boxes[i].area, 0) > best.reduce((sum, i) => sum + boxes[i].area, 0) ? cluster : best);
      for (const cluster of clusters) {
        if (cluster === main) continue;
        for (const i of cluster) {
          const f = solidParts[i];
          // Часть внутри контура здания — его часть, как бы далеко ни стояли остальные (две башни на одном подиуме)
          if (inOutline(f)) continue;
          const distance = Math.min(...main.map((j) => gap(boxes[i], boxes[j])));
          const standalone = !g.members.some((key, j) => key === f.key && g.roles[j] === 'outline');
          out.push({ key: f.key, level: 'warning', code: 'remote-part',
            text: tr('Часть находится отдельно от основного объёма здания (не менее {distance} м). Проверьте, относится ли она к этому зданию.', { distance: fmt(distance) }),
            ...(standalone ? { fix: { label: tr('Исключить из отношения и сделать отдельным зданием'),
              tags: { 'building:part': undefined, building: f.tags.building ?? f.tags['building:part'] ?? 'yes' }, removeFromGroup: g.key } } : {}) });
        }
      }
    }
  }

  if (outline && !broken.has(outline.key)) {
    const o = multi(outline);
    const outlineArea = multiArea(o);
    const inOutline = (c: LonLat) => outline.polygons.some((q) => pointInRing(c, q.outer) && !q.inners.some((h) => pointInRing(c, h)));
    const outside: { f: Feature3D; rest: number }[] = [];
    for (const f of parts) {
      if (broken.has(f.key)) continue;
      // Все вершины внутри — вычитание не нужно (вогнутый контур мог бы обмануть, но такие части видно и глазом)
      if (f.polygons.every((q) => q.outer.every(inOutline))) continue;
      const a = multiArea(multi(f));
      const rest = safe(() => multiArea(polygonClipping.difference(multi(f), o)));
      if (rest !== undefined && rest > OUTSIDE_AREA && rest > a * OUTSIDE_SHARE) {
        outside.push({ f, rest });
      }
    }
    if (outside.length) {
      const hasRelation = g.type === 'relation' && g.id !== 0;
      // Контур — след на земле: расширяем его только по частям, стоящим на земле
      const ok = parts.filter((f) => !broken.has(f.key) && partGround(f.tags) === 'ground');
      const union = safe(() => polygonClipping.union(o, ...ok.map(multi)));
      const share = union && outlineArea > 0 ? (multiArea(union) - outlineArea) / outlineArea : Infinity;
      // Из нескольких кусков (отдельно стоящая часть) — контур станет мультиполигоном с ещё одним внешним кольцом
      const growable = hasRelation && share <= OUTLINE_GROW_SHARE && !!union?.length;
      const pieces = union?.length ?? 1;
      for (const { f, rest } of outside) {
        const ground = partGround(f.tags);
        if (ground === 'ground') {
          out.push({ key: f.key, level: 'warning', code: 'outside', text: tr('Часть выходит за контур здания на {area} м² — контур должен охватывать все части.', { area: fmt(rest) }),
            ...(growable ? { fix: { label: pieces > 1 ? tr('добавить её след в контур отдельным кольцом (мультиполигон, +{pct}% площади)', { pct: fmt(share * 100) }) : tr('расширить контур до частей (+{pct}% площади)', { pct: fmt(share * 100) }), tags: {}, growOutline: true } } : {}) });
          continue;
        }
        const layer = ground === 'raised' ? '1' : '-1';
        if (!hasRelation) {
          // Без отношения часть относят к зданию по попаданию в контур — выступающую нужно связать отношением
          out.push({ key: f.key, level: 'warning', code: 'outside', text: ground === 'raised'
            ? tr('Нависающая часть выходит за контур здания на {area} м² — свяжите её со зданием отношением type=building (контур — след на земле).', { area: fmt(rest) })
            : tr('Подземная часть выходит за контур здания на {area} м² — свяжите её со зданием отношением type=building (контур — след на земле).', { area: fmt(rest) }),
            ...(outline ? { fix: { label: tr('собрать отношение type=building'), tags: {}, createRelation: { outline: outline.key, parts: parts.map((x) => x.key) } } } : {}) });
        } else if (Math.sign(Number(f.tags.layer) || 0) !== Math.sign(Number(layer))) {
          // В отношении выступать можно; вики советует слой, чтобы валидаторы не путали её с тем, что на земле
          out.push({ key: f.key, level: 'warning', code: 'outside-layer', text: ground === 'raised'
            ? tr('Нависающая часть за контуром здания — по вики ей ставят layer=1 (над тем, что на земле).')
            : tr('Подземная часть за контуром здания — по вики ей ставят layer=-1.'),
            fix: { label: `layer=${layer}`, tags: { layer } } });
        }
      }
    }
    // Пробел — место контура, над которым нет ни одной части. Приподнятые части тоже покрывают контур:
    // вырез первого этажа под нависающими этажами (аркада, навес над входом) — не пропущенная часть
    const coverParts = parts.filter((f) => !broken.has(f.key));
    if (coverParts.length && outlineArea > 0) {
      const gap = safe(() => polygonClipping.difference(o, polygonClipping.union(multi(coverParts[0]), ...coverParts.slice(1).map(multi))));
      const missing = gap && multiArea(gap);
      if (gap && missing !== undefined && missing > 1 && missing > outlineArea * 0.001) {
        const ring = (r: number[][]) => r.slice(0, -1).map(p.back);
        // Пробел — узкая полоса вдоль следа частей на земле: контур просто нарисован шире следа, его подгоняют под части
        const ground = coverParts.filter((f) => partGround(f.tags) === 'ground');
        const foot = g.type === 'relation' && g.id !== 0 && ground.length ? safe(() => polygonClipping.union(multi(ground[0]), ...ground.slice(1).map(multi))) : undefined;
        const edges = foot?.length === 1 ? foot[0].flatMap((r) => r.slice(0, -1).map((a, i) => [a, r[i + 1]] as const)) : [];
        const fit = edges.length > 0 && gap.every((poly) => poly.every((r) => r.every((q) => edges.some(([a, b]) => segDist(q, a, b) <= FIT_OUTLINE_DIST))));
        const base = fit ? undefined : safe(() => mainVolumeFix(g, outline, coverParts, o, multi, p));
        out.push({ key: outline.key, level: 'warning', code: 'coverage', text: fit
          ? tr('Контур отступает от частей до {dist} м: {pct}% контура не покрыто частями. Похоже, контур нарисован не по следу здания — подгоните его под части.',
            { dist: fmt(FIT_OUTLINE_DIST), pct: Math.round((missing / outlineArea) * 100) })
          : tr('Части не покрывают {pct}% контура — этот участок не нарисован. Добавьте недостающую часть или проверьте роли в отношении.',
            { pct: Math.round((missing / outlineArea) * 100) }), area: gap.map(([outer, ...holes]) => ({ outer: ring(outer), inners: holes.map(ring) })),
          ...(fit ? { fix: { label: tr('подогнать контур под части (входы — на новые стены)'), tags: {}, fitOutline: true } } : base ? { fix: base } : {}) });
      } else if (!coverParts.some((f) => partGround(f.tags) === 'ground') && coverParts.some((f) => partGround(f.tags) === 'raised')) {
        // Все части приподняты и закрывают контур сверху, а от земли — ничего: контур при частях не рисуется
        const base = safe(() => mainVolumeFix(g, outline, coverParts, o, multi, p));
        if (base) out.push({ key: outline.key, level: 'warning', code: 'no-base', fix: base,
          text: tr('У здания нет частей от земли — только приподнятые. Контур при частях не рисуется, и основной объём под ними пропал.') });
      }
    }
    // Высота контура — максимум по частям (Key:building:part)
    const oh = parseLength(outline.tags.height);
    if (oh !== undefined) {
      // Одно предупреждение на контуре с исправлением (height = самая высокая часть), не по одному на каждую часть выше
      const top = parts.map((f) => ({ f, h: parseLength(f.tags.height) })).filter((x): x is { f: Feature3D; h: number } => x.h !== undefined)
        .reduce<{ f: Feature3D; h: number } | undefined>((a, x) => (!a || x.h > a.h ? x : a), undefined);
      if (top && top.h > oh + 0.5) out.push({ key: outline.key, level: 'warning', code: 'above',
        text: tr('height контура ({outline} м) ниже самой высокой части ({part} м, {key}): на контуре указывают максимальную высоту здания.', { outline: fmt(oh), part: fmt(top.h), key: top.f.key }),
        fix: { label: `height=${top.f.tags.height.trim()}`, tags: { height: top.f.tags.height.trim() } } });
    }
    // Этажность контура — максимум по частям
    const ol = Number(outline.tags['building:levels']);
    if (Number.isFinite(ol)) {
      const maxLevels = Math.max(...parts.map((f) => Number(f.tags['building:levels'])).filter((l) => Number.isInteger(l)));
      if (maxLevels > ol) out.push({ key: outline.key, level: 'warning', code: 'above',
        text: tr('building:levels контура ({outline}) меньше, чем у самой высокой части ({part}): на контуре указывают максимальную этажность здания.', { outline: ol, part: maxLevels }),
        fix: { label: `building:levels=${maxLevels}`, tags: { 'building:levels': String(maxLevels) } } });
    }
  }

  // Высота частей вперемешку: у одних height, у других только этажи — рендеры считают метры на этаж по-разному,
  // и такие части съезжают относительно частей с явной высотой
  const measured = parts.filter((f) => parseLength(f.tags.height) !== undefined);
  if (measured.length) {
    for (const f of parts) {
      if (parseLength(f.tags.height) !== undefined || f.tags['building:levels'] === undefined) continue;
      out.push({ key: f.key, level: 'warning', code: 'mixed-height',
        text: tr('У части только building:levels, а у других частей здания — height: в разных рендерах высота этажа своя, и части могут не совпасть по высоте. Задайте части одинаково.') });
    }
  }

  // Висящая часть: без min_height внутри части, начинающейся выше земли, — столб от земли сквозь неё
  for (const [key, fl] of floatingParts(parts.filter((f) => !broken.has(f.key)))) {
    out.push({ key, other: fl.on, level: 'warning', code: 'floating',
      text: tr('Часть без min_height вложена в приподнятые части (низ с {min} м). Проверьте, должна ли она доходить до земли.',
        { min: fmt(fl.lift) }) });
  }

  // Две части в одном объёме: почти совпадают в плане и по высоте (копия, наложенная поверх)
  const boxes = parts.filter((f) => !broken.has(f.key)).map((f) => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const poly of multi(f)) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    const h = computeHeights(f.tags);
    return { f, w, s, e, n, min: h.min, top: h.top, area: multiArea(multi(f)) };
  });

  // Скрытый низ: часть в плане внутри другой части, начинается не ниже неё, а её стены до верха стен той
  // скрыты в её объёме (шатёр на основании, фронтоны у шатра). Начать часть с верха охватывающей —
  // объёмы не накладываются. Висящая часть (выше) внутри приподнятой — то же: её низ сажаем на верх стен
  // охватывающей, если она и правда стоит в ней (а не только задевает), и вместо «висящей» — это исправление
  const floating = new Map(out.filter((i) => i.code === 'floating').map((i) => [i.key, i]));
  for (const a of boxes) {
    const ha = computeHeights(a.f.tags);
    if (ha.source === 'default' || a.f.tags['building:min_level'] !== undefined || a.area <= 0) continue;
    let seat = -Infinity, on: string | undefined;
    for (const b of boxes) {
      if (b === a || b.f.tags['building:part'] === 'roof' || b.w > a.w + 0.5 || b.e < a.e - 0.5 || b.s > a.s + 0.5 || b.n < a.n - 0.5) continue;
      const hb = computeHeights(b.f.tags);
      if (hb.source === 'default' || (hb.min > ha.min + 0.1 && !floating.has(a.f.key))) continue;
      const level = Math.min(hb.wallTop, ha.wallTop);
      // Низ уже на этой высоте, или часть целиком внутри (тогда она не видна вовсе — другой разговор)
      if (level <= Math.max(seat, ha.min + HIDDEN_BASE_MIN) || ha.top <= hb.wallTop + 0.5) continue;
      const x = safe(() => multiArea(polygonClipping.intersection(multi(a.f), multi(b.f))));
      if (x === undefined || x < a.area * HIDDEN_BASE_PLAN) continue;
      seat = level; on = b.f.key;
    }
    if (!on) continue;
    const hanging = floating.get(a.f.key);
    if (hanging) out.splice(out.indexOf(hanging), 1);
    const v = fmt(seat);
    out.push({ key: a.f.key, other: on, level: 'warning', code: 'hidden-base',
      text: tr('Часть стоит внутри {other} и до {seat} м скрыта в её объёме — объёмы накладываются. Начните её с верха {other}: min_height={seat}.', { other: on, seat: v }),
      // При этажности низ задают и этажами — тут одного min_height мало, пусть решает человек
      ...(a.f.tags['building:levels'] === undefined ? { fix: { label: `min_height=${v}`, tags: { min_height: v } } } : {}) });
  }
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a.e <= b.w || b.e <= a.w || a.n <= b.s || b.n <= a.s) continue;
      if (Math.abs(a.min - b.min) > 0.1 || Math.abs(a.top - b.top) > 0.1) continue;
      const dz = Math.min(a.top, b.top) - Math.max(a.min, b.min);
      if (dz < 0.5 || dz < Math.max(a.top - a.min, b.top - b.min) * DUPLICATE_SHARE) continue;
      const x = safe(() => multiArea(polygonClipping.intersection(multi(a.f), multi(b.f))));
      if (x === undefined || x < a.area * DUPLICATE_PLAN || x < b.area * DUPLICATE_PLAN) continue;
      out.push({ key: a.f.key, other: b.f.key, level: 'warning', code: 'overlap',
        text: tr('Почти совпадает с {other} ({area} м² в плане, высоты {from}–{to} м) — похоже на дубликат части.',
          { other: b.f.key, area: fmt(x), from: fmt(Math.max(a.min, b.min)), to: fmt(Math.min(a.top, b.top)) }) });
    }
  }
  return out;
}

/** Основной объём: остаток контура без частей на земле — от этой площади, м², и средней ширины, м (иначе щель обрисовки). */
const BASE_MIN_AREA = 4;
const BASE_MIN_WIDTH = 1;
/** Кусков остатка не больше: дальше это, скорее, недорисованные части, а не основной объём. */
const BASE_MAX_PIECES = 6;
/** Приподнятая часть над остатком — от этой площади пересечения, м². */
const BASE_TOUCH = 1;
/** Низы приподнятых частей считаем одним уровнем в этих пределах, м. */
const BASE_SAME = 0.3;
/** Приподнятые части, по которым берём высоту, лежат в контуре почти целиком: козырёк над тротуаром — не верх здания. */
const BASE_INSIDE = 0.9;
/** Совпадение вершины остатка с узлом контура или части, м. */
const BASE_NODE = 0.05;
const BASE_SKIP = new Set(['roof', 'carport', 'canopy', 'bridge']);
const BASE_LOOK = /^(building:colou?r|building:material|colou?r|material)$/;
const BASE_OUTLINE = /^(height|min_height|building:levels|building:min_level|roof:)/;

/**
 * Пропущенный основной объём: у здания есть части, поэтому контур не рисуется, а сам объём от земли автор,
 * видимо, имел в виду контуром (relation/17231932 — одна надстройка на крыше). Новая часть — контур минус части
 * на земле (подземные и приподнятые не вычитаются). Верх — по низу приподнятых частей над ней (в той же форме:
 * этажи или метры, как у них), а если их нет — высота и крыша контура (или отношения). Спорное — без исправления:
 * остаток из нескольких кусков или с дырой, узкая полоса, приподнятые части с разными низами (кроме ярусов
 * друг на друге), козырёк за контуром, навесы и мосты вместо здания.
 */
function mainVolumeFix(g: BuildingGroup, outline: Feature3D, parts: Feature3D[], o: MultiPolygon, multi: (f: Feature3D) => MultiPolygon,
  p: ReturnType<typeof projector>): Fix | undefined {
  if (BASE_SKIP.has(outline.tags.building)) return;
  const ground = parts.filter((f) => partGround(f.tags) === 'ground');
  const raised = parts.filter((f) => partGround(f.tags) === 'raised');
  const rest = ground.length ? polygonClipping.difference(o, ...ground.map(multi)) : o;
  const kept = rest.filter((poly) => {
    const a = multiArea([poly]);
    return a >= BASE_MIN_AREA && (2 * a) / perimeter(poly[0] as [number, number][]) >= BASE_MIN_WIDTH;
  });
  // Несколько кусков (части на земле делят контур) — по части на каждый; с дырой — пусть решает человек
  if (!kept.length || kept.length > BASE_MAX_PIECES || kept.some((poly) => poly.length !== 1)) return;
  const piece: MultiPolygon = kept;
  const over = raised.map((f) => ({ f, x: polygonClipping.intersection(multi(f), piece), min: computeHeights(f.tags).min }))
    .filter((r) => multiArea(r.x) > BASE_TOUCH).sort((a, b) => a.min - b.min);
  const tags: Record<string, string> = { 'building:part': 'yes' };
  if (over.length) {
    if (over.some((r) => multiArea(polygonClipping.intersection(multi(r.f), o)) < multiArea(multi(r.f)) * BASE_INSIDE)) return;
    const base = over[0].min;
    if (base <= 0.01) return;
    const seats = over.filter((r) => r.min - base <= BASE_SAME);
    // Выше — только ярусы, стоящие на нижних (уступы башни): их след над остатком почти весь над нижними частями
    const below = polygonClipping.union(seats[0].x, ...seats.slice(1).map((r) => r.x));
    for (const r of over.slice(seats.length)) {
      if (multiArea(polygonClipping.intersection(r.x, below)) < multiArea(r.x) * BASE_INSIDE) return;
    }
    const same = (key: string, num: (v: string) => number | undefined) => {
      const v = seats.map((r) => r.f.tags[key]);
      return v.every((x) => x !== undefined && num(x) !== undefined && Math.abs(num(x)! - num(v[0]!)!) < 0.01) ? v[0]!.trim() : undefined;
    };
    const h = same('min_height', parseLength), l = same('building:min_level', (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined));
    if (h === undefined && l === undefined) return; // низ задан у частей по-разному — пусть решает человек
    if (h !== undefined) tags.height = h;
    if (l !== undefined) tags['building:levels'] = l;
  } else {
    // Высота основного объёма — с контура; нет на нём — с отношения
    const from = outline.tags.height !== undefined || outline.tags['building:levels'] !== undefined ? outline.tags : g.tags;
    for (const [k, v] of Object.entries(from)) if (BASE_OUTLINE.test(k)) tags[k] = v;
  }
  for (const [k, v] of Object.entries(outline.tags)) if (BASE_LOOK.test(k)) tags[k] = v;
  // Узлы: вершины остатка, совпавшие с узлами контура и частей на земле, — те же узлы, остальные — новые
  const nodes: { q: number[]; id: number; c: LonLat }[] = [];
  for (const f of [outline, ...ground]) for (const poly of f.polygons) {
    poly.outer.forEach((c, i) => { const id = poly.outerIds?.[i]; if (id !== undefined) nodes.push({ q: p(c), id, c }); });
    poly.inners.forEach((r, j) => r.forEach((c, i) => { const id = poly.innerIds?.[j]?.[i]; if (id !== undefined) nodes.push({ q: p(c), id, c }); }));
  }
  const pieces: { outer: LonLat[]; ids: (number | undefined)[] }[] = [];
  for (const poly of kept) {
    const ring = poly[0].slice(0, -1);
    const hit = ring.map((q) => nodes.find((n) => Math.hypot(n.q[0] - q[0], n.q[1] - q[1]) <= BASE_NODE));
    const ids = hit.map((n) => n?.id);
    if (new Set(ids.filter((id) => id !== undefined)).size !== ids.filter((id) => id !== undefined).length) return;
    pieces.push({ outer: ring.map((q, i) => hit[i]?.c ?? p.back(q)), ids });
  }
  const what = tags.height !== undefined ? `height=${tags.height}` : tags['building:levels'] !== undefined ? `building:levels=${tags['building:levels']}` : '';
  return { label: what ? tr('добавить часть основного объёма ({tags})', { tags: what }) : tr('добавить часть основного объёма'), tags: {}, addPart: { pieces, tags } };
}

/** Значения room, к которым нужен парный тег amenity. */
export const ROOM_PAIRED_AMENITY: Record<string, string> = { reception: 'reception_desk', dressing: 'dressing_room' };

/** Значения, которые сводим к одному, — их нет в списке iD. */
const OWN_DEPRECATED: readonly Deprecation[] = [
  { old: { room: 'service' }, replace: { room: 'utility' } },
  { old: { room: 'technical' }, replace: { room: 'utility' } },
  { old: { room: 'class' }, replace: { room: 'classroom' } }, // вики Key:room: class → classroom (issue #90)
];

/**
 * Устаревшие теги по списку iD (deprecated.json): предупреждение и замена, как «Обновить теги» в iD. Наши
 * проверки ошибочных ключей (WRONG_KEYS) точнее — их не повторяем. Замены с $1 подставляют старое значение.
 */
const deprecatedIndex = new WeakMap<readonly Deprecation[], Map<string, { d: Deprecation; old: [string, string][] }[]>>();
export function validateDeprecated(key: string, t: Record<string, string>, list: readonly Deprecation[] = deprecatedList): Issue[] {
  const out: Issue[] = [];
  // Записи списка по первому ключу old: на объект — только те, чьи ключи у него есть (список iD — сотни записей)
  let index = deprecatedIndex.get(list);
  if (!index) {
    index = new Map();
    for (const d of [...list, ...OWN_DEPRECATED]) {
      const k = Object.keys(d.old)[0];
      if (k !== undefined) index.set(k, [...index.get(k) ?? [], { d, old: Object.entries(d.old) }]);
    }
    deprecatedIndex.set(list, index);
  }
  const cands = Object.keys(t).flatMap((k) => index!.get(k) ?? []);
  for (const { d, old } of cands) {
    if (!old.every(([k, v]) => t[k] !== undefined && (v === '*' || t[k] === v))) continue;
    if (old.length === 1 && old[0][0] in WRONG_KEYS) continue;
    const was = old.map(([k]) => `${k}=${t[k]}`).join(' + ');
    const star = old.find(([, v]) => v === '*');
    const replace = d.replace && Object.fromEntries(Object.entries(d.replace).map(([k, v]) => [k, v.replace('$1', star ? t[star[0]] : '')]));
    // Замена спорит с уже заданным значением — не исправляем автоматически
    const clash = replace && Object.entries(replace).some(([k, v]) => t[k] !== undefined && t[k] !== v && !(k in d.old));
    if (!replace) { out.push({ key, level: 'warning', code: 'deprecated', text: tr('{tag} — устаревший тег, замены нет: проверьте, нужен ли он.', { tag: was }) }); continue; }
    const now = Object.entries(replace).map(([k, v]) => `${k}=${v}`).join(' + ');
    const tags: Record<string, string | undefined> = Object.fromEntries(old.filter(([k]) => !(k in replace)).map(([k]) => [k, undefined]));
    Object.assign(tags, replace);
    out.push({ key, level: 'warning', code: 'deprecated', text: tr('{tag} — устаревший тег, сейчас пишут {replace}.', { tag: was, replace: now }),
      ...(clash ? {} : { fix: { label: tr('заменить на {replace}', { replace: now }), tags } }) });
  }
  // Колонна, размеченная помещением/площадью: indoor=column
  if ((t.indoor === 'room' || t.indoor === 'area') && t.room === 'column')
    out.push({ key, level: 'warning', code: 'room-column', text: tr('Колонна размечена как indoor={indoor} + room=column.', { indoor: t.indoor }),
      fix: { label: 'indoor=column', tags: { indoor: 'column', room: undefined } } });
  // room остаётся (им размечают в форме), рядом нужен тег из вики
  const paired = ROOM_PAIRED_AMENITY[t.room];
  if (paired && t.amenity === undefined) {
    const tag = `amenity=${paired}`;
    out.push({ key, level: 'warning', code: 'room-amenity', text: tr('У room={room} нет тега {tag}.', { room: t.room, tag }),
      fix: { label: tr('добавить {tag}', { tag }), tags: { amenity: paired } } });
  }
  return out;
}

/** Доля совпадения контуров (пересечение / объединение), начиная с которой объект — копия. */
const DUPLICATE_IOU = 0.95;
/** Габариты копий отличаются не больше чем на столько, м (прикидка перед точным сравнением). */
const DUPLICATE_BOX_M = 3;

type Box = [number, number, number, number];
const boxes = new WeakMap<Feature3D, Box>();
function boxOf(f: Feature3D): Box {
  let b = boxes.get(f);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of f.polygons) for (const [x, y] of p.outer) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    boxes.set(f, b);
  }
  return b;
}

const heightCache = new WeakMap<Feature3D, ReturnType<typeof computeHeights>>();
const heightsOf = (f: Feature3D) => heightCache.get(f) ?? heightCache.set(f, computeHeights(f.tags)).get(f)!;
const duplicateCache = new WeakMap<Feature3D, { cands: Feature3D[]; issues: Issue[] }>();

/**
 * Копии: здание или часть почти совпадает по контуру (пересечение не меньше DUPLICATE_IOU объединения) с объектом
 * другого здания того же вида (здание — со зданием, часть — с частью), и высоты перекрываются. Обычно —
 * скопированное здание вместо второго адреса (бывает, потом чуть подвинута вершина): объёмы мерцают друг в
 * друге, выделение одного не видно. Внутри здания одинаковые части ловит проверка пересечения объёмов.
 * scope — что проверяем, all — с чем сравниваем, building — здание объекта (ключ).
 */
let lastDuplicates: { scope: Feature3D[]; all: Feature3D[]; buildings: string[]; issues: Issue[] } | undefined;

/**
 * Части (building:part) вне всякого здания: не в отношении type=building и не внутри контура с building=*.
 * Рисуем их как есть, но по Simple 3D Buildings часть уточняет здание — контур должен быть.
 * inRelation — входит ли часть в отношение здания (такие проверяет validateBuilding).
 */
export function validateOrphanParts(parts: Feature3D[], buildings: Feature3D[], inRelation: (key: string) => boolean): Issue[] {
  const CELL = 0.0005; // ≈50 м, как в markOutlinesWithParts
  const grid = new Map<string, Feature3D[]>();
  for (const b of buildings) {
    if (b.kind !== 'building' || !b.polygons.length) continue;
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const p of b.polygons) for (const [x, y] of p.outer) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    for (let i = Math.floor(w / CELL); i <= Math.floor(e / CELL); i++) {
      for (let j = Math.floor(s / CELL); j <= Math.floor(n / CELL); j++) (grid.get(`${i},${j}`) ?? grid.set(`${i},${j}`, []).get(`${i},${j}`)!).push(b);
    }
  }
  const out: Issue[] = [];
  for (const f of parts) {
    if (f.kind !== 'part' || !f.polygons.length || inRelation(f.key)) continue;
    const c = pointOnSurface(f.polygons[0]);
    const hosts = grid.get(`${Math.floor(c[0] / CELL)},${Math.floor(c[1] / CELL)}`) ?? [];
    if (hosts.some((b) => b.key !== f.key && b.polygons.some((q) => pointInRing(c, q.outer) && !q.inners.some((h) => pointInRing(c, h))))) continue;
    out.push({ key: f.key, level: 'warning', code: 'orphan-part',
      text: tr('Часть здания (building:part) вне контура здания — нужен контур с building=* вокруг частей или отношение type=building.') });
  }
  return out;
}

/** scopeKeys — весь проверяемый набор, когда scope — его порция (пара «стена не склеена» — один раз на пару). */
export function validateDuplicates(scope: Feature3D[], all: Feature3D[], building: (key: string) => string, scopeKeys?: Set<string>): Issue[] {
  // Те же объекты в тех же зданиях, что в прошлый раз (камера повернулась) — прежний результат
  const buildings = all.map((f) => building(f.key));
  const same = <T>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (lastDuplicates && same(lastDuplicates.scope, scope) && same(lastDuplicates.all, all) && same(lastDuplicates.buildings, buildings)) return lastDuplicates.issues;
  const issues = [...findDuplicates(scope, all, building), ...findOverlaps(scope, all, building, scopeKeys)];
  lastDuplicates = { scope, all, buildings, issues };
  return issues;
}

function findDuplicates(scope: Feature3D[], all: Feature3D[], building: (key: string) => string): Issue[] {
  const isPart = (f: Feature3D) => !!f.tags['building:part'] && !f.tags.building;
  // Кандидаты — по клеткам центра габарита (~0.0001° ≈ 7–11 м): копия — в той же или соседней клетке
  const CELL = 1e-4;
  const cell = (f: Feature3D) => { const b = boxOf(f); return [Math.floor((b[0] + b[2]) / 2 / CELL), Math.floor((b[1] + b[3]) / 2 / CELL)]; };
  const grid = new Map<string, Feature3D[]>();
  for (const f of all) {
    if (!f.polygons?.length) continue;
    const [cx, cy] = cell(f), k = `${cx},${cy}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(f);
  }
  const out: Issue[] = [];
  for (const f of scope) {
    if (!f.polygons?.length) continue;
    const b = boxOf(f), [cx, cy] = cell(f);
    const p = projector([b[0], b[1]]);
    const [w, s] = p([b[0], b[1]]), [e, n] = p([b[2], b[3]]);
    const h = heightsOf(f);
    // Кандидаты: другое здание того же вида, близкий габарит, перекрытие по высоте
    const cands: Feature3D[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const o of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
      if (o.key === f.key || isPart(o) !== isPart(f) || building(o.key) === building(f.key)) continue;
      const ob = boxOf(o), [ow, os] = p([ob[0], ob[1]]), [oe, on] = p([ob[2], ob[3]]);
      if (Math.max(Math.abs(ow - w), Math.abs(os - s), Math.abs(oe - e), Math.abs(on - n)) > DUPLICATE_BOX_M) continue;
      const k = heightsOf(o);
      if (Math.min(h.top, k.top) <= Math.max(h.min, k.min)) continue;
      cands.push(o);
    }
    // Тот же объект с теми же кандидатами — результат прежний (вращение камеры не пересчитывает пересечения)
    const hit = duplicateCache.get(f);
    if (hit && hit.cands.length === cands.length && hit.cands.every((o, i) => o === cands[i])) { out.push(...hit.issues); continue; }
    const found: Issue[] = [];
    let mine: MultiPolygon | undefined, mineArea = 0;
    for (const o of cands) {
      try {
        if (!mine) { mine = toMulti(f.polygons, p); mineArea = multiArea(mine); }
        const theirs = toMulti(o.polygons, p);
        const common = multiArea(polygonClipping.intersection(mine, theirs));
        const union = mineArea + multiArea(theirs) - common;
        if (!(union > 0) || common / union < DUPLICATE_IOU) continue;
      } catch { continue; }
      found.push({ key: f.key, other: o.key, level: 'warning', code: 'duplicate',
        text: tr('Совпадает по контуру и высоте с {other}: похоже на копию. Оставьте один объект (второй адрес можно добавить к нему).', { other: o.key }) });
    }
    duplicateCache.set(f, { cands, issues: found });
    out.push(...found);
  }
  return out;
}

/** Existing doors on a solid wall need an actual OSM notch, not a render-only hole. */
export function validateSolidWallDoors(all:IndoorFeature[]):Issue[]{
 const result:Issue[]=[];
 for(const door of all){
  if(!door.point||!(door.tags.door||door.tags.entrance||door.tags.indoor==='door')||door.key.endsWith('#poi'))continue;
  const origin=door.point,sx=111320*Math.cos(origin[1]*Math.PI/180);
  const local=(p:LonLat):[number,number]=>[(p[0]-origin[0])*sx,(p[1]-origin[1])*111320];
  if(findSolidDoorBinding(all,door,local))continue;
  // Грань ищется в DOOR_ON_FACE от двери: стены дальше по габаритам (с запасом ~1 м) не смотрим
  const near=(f:IndoorFeature)=>f.polygons.some(p=>{let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
   for(const [x,y] of p.outer){if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;}
   return origin[0]>=x0-1e-5&&origin[0]<=x1+1e-5&&origin[1]>=y0-1e-5&&origin[1]<=y1+1e-5;});
  const candidates=doorIndex(all).solid.filter(f=>f.levels.some(l=>door.levels.includes(l))&&near(f))
   .map(wall=>({wall,face:nearestSolidFace(wallLocalPolygons(wall,local),[0,0],DOOR_ON_FACE)})).filter(c=>c.face).sort((a,b)=>a.face!.distance-b.face!.distance);
  const candidate=candidates[0];if(!candidate)continue;
  try{
   const width=Math.max(0.1,parseLength(door.tags.width)??(door.tags.door==='revolving'?parseLength(door.tags.diameter)??2.4:entranceOf(door.tags)==='garage'?2.5:1));
   cutSolidWall(wallLocalPolygons(candidate.wall,local),candidate.face!.at,candidate.face!.face,width);
   result.push({key:door.key,other:candidate.wall.key,level:'warning',code:'indoor-door-notch',text:tr('Дверь на полигональной стене без выемки.'),points:[origin],fix:{label:tr('Создать выемку и обновить соседние контуры'),tags:{},solidDoorWall:candidate.wall.key}});
  }catch{/* A cut that cannot fit is not an unambiguous automatic fix. */}
 }
 return result;
}

/** Пересечение зданий меньше этой площади, м², — не ошибка (неточная общая стена, разные снимки). */
const OVERLAP_MIN_AREA = 2;
/** Средняя толщина пересечения (2·площадь/периметр) меньше этой, м, — полоска вдоль общей стены. */
const OVERLAP_MIN_THICKNESS = 0.6;
/** Доля меньшего здания, начиная с которой одно здание лежит внутри другого. */
const OVERLAP_INSIDE = 0.9;
/** Объёмы должны перекрываться по высоте хотя бы на столько, м. */
const OVERLAP_MIN_DZ = 0.5;
/** Вершина ближе этого к стене другого здания, но не на его узле, — стена не склеена, м. */
const GLUE_GAP = 0.15;
/** Ближе этого — та же точка (общий узел), м. */
const GLUE_SAME = 0.01;
const overlapCache = new WeakMap<Feature3D, { cands: Feature3D[]; issues: Issue[] }>();

/**
 * Пересечение зданий: контуры двух разных зданий (не частей одного) заметно накладываются в плане и по высоте.
 * Общую стену, нарисованную неточно, не считаем: пересечение должно быть не меньше OVERLAP_MIN_AREA и не тоньше
 * OVERLAP_MIN_THICKNESS. Почти совпадающие контуры — копии, их ловит findDuplicates. Навесы (building=roof),
 * подземные и разнесённые по высоте объёмы (min_height) пропускаем.
 */
function findOverlaps(scope: Feature3D[], all: Feature3D[], building: (key: string) => string, scopeKeys?: Set<string>): Issue[] {
  const eligible = (f: Feature3D) => !!f.polygons?.length && !!f.tags.building && f.tags.building !== 'roof' && f.tags.building !== 'no'
    && f.tags.location !== 'underground' && f.tags.building !== 'construction' && !(Number(f.tags.layer) < 0);
  const CELL = 5e-4;
  const grid = new Map<string, Feature3D[]>();
  for (const f of all) {
    if (!eligible(f)) continue;
    const b = boxOf(f);
    for (let i = Math.floor(b[0] / CELL); i <= Math.floor(b[2] / CELL); i++) for (let j = Math.floor(b[1] / CELL); j <= Math.floor(b[3] / CELL); j++) {
      const k = `${i},${j}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push(f);
    }
  }
  const out: Issue[] = [];
  const inScope = scopeKeys ?? new Set(scope.map((f) => f.key));
  const M = 1e-5; // запас габарита ≈1 м: соседи с зазором тоже кандидаты на склейку
  for (const f of scope) {
    if (!eligible(f)) continue;
    const b = boxOf(f), h = heightsOf(f), mineB = building(f.key);
    const seen = new Set<Feature3D>(), cands: Feature3D[] = [];
    for (let i = Math.floor(b[0] / CELL); i <= Math.floor(b[2] / CELL); i++) for (let j = Math.floor(b[1] / CELL); j <= Math.floor(b[3] / CELL); j++) {
      for (const o of grid.get(`${i},${j}`) ?? []) {
        if (seen.has(o)) continue; seen.add(o);
        if (o.key === f.key || building(o.key) === mineB) continue;
        const ob = boxOf(o);
        if (ob[0] > b[2] + M || b[0] > ob[2] + M || ob[1] > b[3] + M || b[1] > ob[3] + M) continue;
        const k = heightsOf(o);
        if (Math.min(h.top, k.top) - Math.max(h.min, k.min) < OVERLAP_MIN_DZ) continue;
        cands.push(o);
      }
    }
    const hit = overlapCache.get(f);
    if (hit && hit.cands.length === cands.length && hit.cands.every((o, i) => o === cands[i])) { out.push(...hit.issues); continue; }
    const found: Issue[] = [];
    const p = projector([b[0], b[1]]);
    let mine: MultiPolygon | undefined, mineArea = 0;
    for (const o of cands) {
      try {
        if (!mine) { mine = toMulti(f.polygons, p); mineArea = multiArea(mine); }
        const theirs = toMulti(o.polygons, p), theirArea = multiArea(theirs);
        const x = polygonClipping.intersection(mine, theirs);
        const common = multiArea(x);
        if (common < OVERLAP_MIN_AREA || (2 * common) / x.reduce((s, poly) => s + poly.reduce((t, r) => t + perimeter(r.slice(0, -1) as [number, number][]), 0), 0) < OVERLAP_MIN_THICKNESS) {
          // Пересечения нет — может, стена общая, но не склеена: о паре сообщаем один раз
          if (inScope.has(o.key) && o.key < f.key && eligible(o)) continue;
          const pts = [...unglued(mine, theirs), ...unglued(theirs, mine)];
          if (pts.length) found.push({ key: f.key, other: o.key, level: 'warning', code: 'unglued-wall', points: pts.map(p.back),
            text: trn(pts.length, 'Стена вплотную к зданию {other}, но без общих узлов ({n} точка ближе {gap} м) — склейте общую стену: общие узлы на общей стене.|Стена вплотную к зданию {other}, но без общих узлов ({n} точки ближе {gap} м) — склейте общую стену: общие узлы на общей стене.|Стена вплотную к зданию {other}, но без общих узлов ({n} точек ближе {gap} м) — склейте общую стену: общие узлы на общей стене.', { other: o.key, gap: fmt(GLUE_GAP) }) });
          continue;
        }
        const per = x.reduce((s, poly) => s + poly.reduce((t, r) => t + perimeter(r.slice(0, -1) as [number, number][]), 0), 0);
        if (!(per > 0) || (2 * common) / per < OVERLAP_MIN_THICKNESS) continue;
        if (common / (mineArea + theirArea - common) >= DUPLICATE_IOU) continue;
        // Другое здание лежит внутри этого — предупреждение у него, тут не повторяем
        if (common >= theirArea * OVERLAP_INSIDE && theirArea <= mineArea) continue;
        const area: Polygon[] = x.map((poly) => ({ outer: poly[0].slice(0, -1).map(p.back), inners: poly.slice(1).map((r) => r.slice(0, -1).map(p.back)) }));
        const inside = common >= mineArea * OVERLAP_INSIDE && mineArea < theirArea;
        found.push({ key: f.key, other: o.key, level: 'warning', code: 'building-overlap', area,
          text: inside
            ? tr('Здание лежит внутри другого здания {other}. Если это часть того здания — разметьте building:part вместо building; если это два здания — разведите контуры.', { other: o.key })
            : tr('Пересекается с другим зданием {other} на {area} м². Здания не должны накладываться: общую стену проводят по общим точкам.', { other: o.key, area: fmt(common) }) });
      } catch { continue; }
    }
    overlapCache.set(f, { cands, issues: found });
    out.push(...found);
  }
  return out;
}

/** Вершины a у стены b (ближе GLUE_GAP), не совпадающие с вершинами b. */
function unglued(a: MultiPolygon, b: MultiPolygon): [number, number][] {
  const out: [number, number][] = [];
  const bv = b.flatMap((poly) => poly.flatMap((r) => r.slice(0, -1)));
  for (const poly of a) for (const r of poly) for (const v of r.slice(0, -1)) {
    if (bv.some((q) => Math.abs(q[0] - v[0]) < GLUE_SAME && Math.abs(q[1] - v[1]) < GLUE_SAME)) continue;
    let near = false;
    for (const poly2 of b) for (const r2 of poly2) for (let i = 1; i < r2.length && !near; i++) if (segDist(v, r2[i - 1], r2[i]) <= GLUE_GAP) near = true;
    if (near) out.push([v[0], v[1]]);
  }
  return out;
}

/** Уровень пути для сравнения дороги и рельсов: layer, тоннель, мост. */
const levelKey = (t: Record<string, string>) => `${roadLevel(t)}/${+isTunnel(t)}/${+isBridge(t)}`;

/**
 * Дорога и рельсовый путь разного уровня (тоннель метро под шоссе, ж/д мост над дорогой) соединены общим узлом.
 * Чаще всего — склейка при правке: в жизни такие пути не пересекаются, а сборка дорог примет узел за примыкание и
 * утянет дорогу на уровень тоннеля или моста (Хорошёвское шоссе, way/28046254, — на −18 м к метро, way/553723871).
 * Исправление однозначно: дорогам этого узла — свой новый узел в той же точке.
 */
const FOOT_WAYS = new Set(['footway', 'cycleway', 'path', 'steps', 'pedestrian', 'bridleway']);

/**
 * Пешеходный тоннель или мост соединён общим узлом с проезжей частью на земле: в жизни переход примыкает к улице
 * лестницей или пандусом, а не узлом на оси. Построитель держит такой узел на земле, и дорожка круто выходит из
 * тоннеля (с моста) прямо в него.
 */
export function validatePathRoadNodes(ways: RoadWay[]): Issue[] {
  const at = new Map<number, { roads: RoadWay[]; paths: RoadWay[]; c: LonLat }>();
  for (const w of ways) {
    const hw = w.tags.highway;
    if (!hw || isRailTags(w.tags)) continue;
    const path = FOOT_WAYS.has(hw);
    // Дорожка — только в тоннеле или на мосту; проезжая часть — только на земле
    if (path ? !(isTunnel(w.tags) || isBridge(w.tags)) : levelKey(w.tags) !== levelKey({})) continue;
    w.nodes.forEach((n, i) => {
      let e = at.get(n);
      if (!e) at.set(n, e = { roads: [], paths: [], c: w.coords[i] });
      const list = path ? e.paths : e.roads;
      if (!list.some((x) => x.id === w.id)) list.push(w);
    });
  }
  const out: Issue[] = [];
  for (const [node, { roads, paths, c }] of at) {
    if (!roads.length || !paths.length) continue;
    const p = paths[0];
    const kind = isTunnel(p.tags) ? tr('тоннель') : tr('мост');
    out.push({
      key: `way/${p.id}`, other: `way/${roads[0].id}`, level: 'warning', code: 'path-road-node', points: [c],
      text: tr('Пешеходный {kind} соединён общим узлом {node} с проезжей частью на земле ({name}): переход примыкает к улице лестницей или пандусом, а не узлом на её оси.', { kind, node, name: roads[0].tags.name ?? `way/${roads[0].id}` }),
      fix: { label: tr('отсоединить дорожку от узла'), tags: {}, detachNode: { node, ways: paths.map((r) => `way/${r.id}`), at: c } },
    });
  }
  return out;
}

/** Дорожка от проезжей части до пешеходного тоннеля (моста) короче этого — спуск круче лестницы, м. */
const PATH_RAMP_MIN_M = 20;

/**
 * Короткая обычная дорожка (не лестница, не тоннель и не мост) соединяет проезжую часть на земле с пешеходным
 * тоннелем или мостом: спуск (подъём) получается почти отвесным — скорее всего, на ней не хватает tunnel/bridge или
 * это лестница (highway=steps).
 */
export function validatePathRamps(ways: RoadWay[]): Issue[] {
  const roadNodes = new Set<number>(), raisedPathNodes = new Set<number>();
  for (const w of ways) {
    const hw = w.tags.highway;
    if (!hw || isRailTags(w.tags)) continue;
    if (FOOT_WAYS.has(hw)) { if (isTunnel(w.tags) || isBridge(w.tags)) for (const n of w.nodes) raisedPathNodes.add(n); }
    else if (levelKey(w.tags) === levelKey({})) for (const n of w.nodes) roadNodes.add(n);
  }
  const metres = (a: LonLat, b: LonLat) => Math.hypot((b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110540);
  const out: Issue[] = [], seen = new Set<number>();
  for (const w of ways) {
    const hw = w.tags.highway;
    if (!hw || !FOOT_WAYS.has(hw) || hw === 'steps' || isTunnel(w.tags) || isBridge(w.tags) || seen.has(w.id)) continue;
    const ri = w.nodes.findIndex((n) => roadNodes.has(n)), ti = w.nodes.findIndex((n) => raisedPathNodes.has(n));
    if (ri < 0 || ti < 0) continue;
    let d = 0;
    for (let i = Math.min(ri, ti); i < Math.max(ri, ti); i++) d += metres(w.coords[i], w.coords[i + 1]);
    if (d >= PATH_RAMP_MIN_M) continue;
    seen.add(w.id);
    out.push({
      key: `way/${w.id}`, level: 'warning', code: 'path-steep-ramp', points: [w.coords[ri]],
      text: tr('Дорожка длиной {len} м ведёт от проезжей части прямо к пешеходному тоннелю или мосту: спуск почти отвесный. Возможно, не хватает tunnel=yes / bridge=yes или это лестница (highway=steps).', { len: d.toFixed(0) }),
    });
  }
  return out;
}

/**
 * Путь (не лестница и не пандус с incline) сразу на трёх и более уровнях — повторение на этажах (проезд парковки на
 * каждом уровне), а не путь между ними: так его ставят на нижний уровень и тянут к нему сеть. Правильно — level
 * одного уровня и repeat_on с остальными (или отдельные пути). Исправление: level — ближайший к земле.
 */
export function validateRepeatedLevels(ways: RoadWay[]): Issue[] {
  const out: Issue[] = [];
  const seen = new Set<number>();
  for (const w of ways) {
    if (seen.has(w.id) || !w.tags.highway || w.tags.highway === 'steps' || w.tags.conveying || (w.tags.incline && w.tags.incline !== 'no')) continue;
    seen.add(w.id);
    const ls = parseLevels(w.tags.level);
    if (ls.length < 3) continue;
    const base = ls.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    const rest = ls.filter((l) => l !== base).concat(parseLevels(w.tags.repeat_on)).filter((l, i, a) => l !== base && a.indexOf(l) === i).sort((a, b) => a - b);
    out.push({
      key: `way/${w.id}`, level: 'warning', code: 'repeat-levels', points: [w.coords[Math.floor(w.coords.length / 2)]],
      text: tr('Путь на {n} уровнях (level={level}) — скорее всего, повторение на этажах: тогда в level — один уровень, остальные — в repeat_on (или отдельными путями). Если это пандус между уровнями — поставьте incline.', { n: ls.length, level: w.tags.level! }),
      fix: { label: `level=${base} + repeat_on=${rest.join(';')}`, tags: { level: String(base), repeat_on: rest.join(';') } },
    });
  }
  return out;
}

export function validateRoadRailNodes(ways: RoadWay[]): Issue[] {
  const at = new Map<number, { roads: RoadWay[]; rails: RoadWay[]; c: LonLat }>();
  for (const w of ways) {
    const rail = isRailTags(w.tags);
    if (!rail && !w.tags.highway) continue;
    w.nodes.forEach((n, i) => {
      let e = at.get(n);
      if (!e) at.set(n, e = { roads: [], rails: [], c: w.coords[i] });
      const list = rail ? e.rails : e.roads;
      // Путь на границе тайлов приходит из обоих — по разу
      if (!list.some((x) => x.id === w.id)) list.push(w);
    });
  }
  const out: Issue[] = [];
  for (const [node, { roads, rails, c }] of at) {
    if (!roads.length || !rails.length) continue;
    const railLevels = new Set(rails.map((r) => levelKey(r.tags)));
    // Дороги другого уровня, чем все рельсовые пути узла (переезд в одном уровне — не ошибка)
    const off = roads.filter((r) => !railLevels.has(levelKey(r.tags)));
    // Рельсы уровня, на котором в узле нет ни одной дороги, когда дорога в узле в одном уровне с другими рельсами
    // (улица и трамвай на земле, а через их узел проходит тоннель метро): отсоединять — этот рельсовый путь
    const roadLevels = new Set(roads.map((r) => levelKey(r.tags)));
    const offRails = rails.filter((r) => !roadLevels.has(levelKey(r.tags)));
    if (off.length < roads.length && offRails.length) {
      const rail = offRails[0];
      const kind = isTunnel(rail.tags) ? tr('тоннель') : isBridge(rail.tags) ? tr('мост') : tr('путь');
      const name = rail.tags.name ?? `way/${rail.id}`;
      out.push({
        key: `way/${rail.id}`, other: `way/${roads[0].id}`, level: 'warning', code: 'road-rail-node', points: [c], pointsAlt: bridgeHeights([rail], (p) => p).heights[0],
        text: tr('Рельсовый путь другого уровня ({kind}: {name}) соединён общим узлом {node} с дорогой на земле — его утянет на её уровень.', { node, kind, name }),
        fix: { label: tr('отсоединить рельсовый путь от узла'), tags: {}, detachNode: { node, ways: offRails.map((r) => `way/${r.id}`), at: c } },
      });
      continue;
    }
    if (!off.length) continue;
    const rail = rails.find((r) => isTunnel(r.tags) || isBridge(r.tags)) ?? rails[0];
    const kind = isTunnel(rail.tags) ? tr('тоннель') : isBridge(rail.tags) ? tr('мост') : tr('путь');
    const name = rail.tags.name ?? `way/${rail.id}`;
    out.push({
      key: `way/${off[0].id}`, other: `way/${rail.id}`, level: 'warning', code: 'road-rail-node', points: [c], pointsAlt: bridgeHeights([rail], (p) => p).heights[0],
      text: tr('Дорога соединена общим узлом {node} с рельсовым путём другого уровня ({kind}: {name}) — дорогу утянет на его уровень.', { node, kind, name }),
      fix: { label: tr('отсоединить дорогу от узла'), tags: {}, detachNode: { node, ways: off.map((r) => `way/${r.id}`), at: c } },
    });
  }
  return out;
}

/** Доля длины тоннеля внутри зданий, с которой он — проезд под домом (арка), а не тоннель. */
const ARCH_INSIDE_SHARE = 0.5;
/** Тоннель длиннее этого — настоящий тоннель, не арка, м. */
const ARCH_MAX_M = 150;

/**
 * Тоннель уровня ниже земли (tunnel=yes + layer<0), большей частью идущий внутри здания, — почти всегда арка в доме,
 * обозначенная как тоннель: проезд на уровне земли под зданием. Правильно — tunnel=building_passage без layer
 * (0 — по умолчанию); иначе построитель уводит дорогу под землю.
 */
export function validateTunnelArches(ways: RoadWay[], buildings: Feature3D[]): Issue[] {
  const metres = (a: LonLat, b: LonLat) => Math.hypot((b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110540);
  const boxes = buildings.map((b) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of b.polygons) for (const c of p.outer) { box[0] = Math.min(box[0], c[0]); box[1] = Math.min(box[1], c[1]); box[2] = Math.max(box[2], c[0]); box[3] = Math.max(box[3], c[1]); }
    return box;
  });
  const out: Issue[] = [], seen = new Set<number>();
  for (const w of ways) {
    const t = w.tags;
    if (seen.has(w.id) || !t.highway || isRailTags(t) || !isTunnel(t) || t.tunnel === 'building_passage' || !(roadLevel(t) < 0)) continue;
    seen.add(w.id);
    let total = 0;
    for (let i = 1; i < w.coords.length; i++) total += metres(w.coords[i - 1], w.coords[i]);
    if (!(total > 0) || total > ARCH_MAX_M) continue;
    const wb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const c of w.coords) { wb[0] = Math.min(wb[0], c[0]); wb[1] = Math.min(wb[1], c[1]); wb[2] = Math.max(wb[2], c[0]); wb[3] = Math.max(wb[3], c[1]); }
    const near = buildings.filter((_, i) => boxes[i][0] <= wb[2] && boxes[i][2] >= wb[0] && boxes[i][1] <= wb[3] && boxes[i][3] >= wb[1]);
    if (!near.length) continue;
    // Доля длины внутри зданий — по точкам через ~1 м
    let inside = 0, host: Feature3D | undefined;
    for (let i = 1; i < w.coords.length; i++) {
      const a = w.coords[i - 1], b = w.coords[i], l = metres(a, b), k = Math.max(1, Math.round(l));
      for (let j = 0; j < k; j++) {
        const s = (j + 0.5) / k, c: LonLat = [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s];
        const h = near.find((f) => f.polygons.some((p) => pointInRing(c, p.outer) && !p.inners.some((r) => pointInRing(c, r))));
        if (h) { inside += l / k; host ??= h; }
      }
    }
    if (!host || inside < ARCH_INSIDE_SHARE * total) continue;
    out.push({
      key: `way/${w.id}`, other: host.key, level: 'warning', code: 'tunnel-arch', points: [w.coords[Math.floor(w.coords.length / 2)]],
      text: tr('Тоннель ({tags}) проходит внутри здания: скорее всего, это арка — проезд под домом на уровне земли.', { tags: [`tunnel=${t.tunnel}`, ...(t.layer ? [`layer=${t.layer}`] : [])].join(', ') }),
      fix: { label: tr('сделать аркой (tunnel=building_passage, без layer)'), tags: { tunnel: 'building_passage', layer: undefined } },
    });
  }
  return out;
}
