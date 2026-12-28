import { placeStairLandings } from './stair-profile';
import { stairsCount } from './stairs-count';
import { LEVEL_HEIGHT, looseLength } from '../osm/heights';
import { exposedParapet, type ParapetCover } from './bridge-parapets';
import { isBridge, isIndoorRoad, isElevated, isRailTags, isTunnel, MinHeap, ROAD_LINE_KINDS, roadLevel, roadFloor, roadLineKind, SURFACE_KINDS, type RoadArea, type RoadAreaKind, type RoadWay, kerbHeight } from '../osm/roads';
import { ShapeUtils, Vector2 } from 'three';
import { type Polygon as ClipPolygon } from 'polygon-clipping';
import { parseLevels, pointInRing, type LonLat } from '../osm/model';
import { cleanPolygons, partition, polygonDifference, unionRings, type Footprint } from './road-partition';

/**
 * Объёмные мосты, тоннели и развязки (эксперимент).
 *
 * Высоты. layer — только порядок, а не высота, а пандус обычно тегирован как обычная дорога (layer=0).
 * Поэтому высоту задаём узлам неплоских путей (layer × LEVEL_STEP_M), а по сети дорог от них
 * расходится «конус» с уклоном (ROAD_GRADE и др.): подходы сами поднимаются к мосту (или спускаются в тоннель),
 * сколькими бы путями они ни были нарисованы. Затем высоты сглаживаются вдоль линий — без изломов.
 *
 * Профиль. Лента шириной дороги; в узле, где сходятся ровно два отрезка, — общий стык (miter), поэтому
 * собирать пути в цепочки не нужно. У мостов — настил, парапеты и опоры, у пандусов — стенки до земли,
 * тоннели — полупрозрачная коробка (видна сквозь подложку).
 */

/** Высота одного уровня layer, м. */
export const LEVEL_STEP_M = 6;
/** Подземный пешеходный переход — мельче автомобильного тоннеля: шаг уровня, м. */
const PATH_LEVEL_STEP_M = 4;
/** Переход по лестницам — не мельче, м (габарит прохода и перекрытие). */
const PATH_TUNNEL_MIN_M = 2.5;
/** Уклон подходов: дороги — 8 %, пешеходные — 10 %, рельсы — 5 % (поезду круче нельзя). */
const ROAD_GRADE = 0.08;
const PATH_GRADE = 0.1;
const RAIL_GRADE = 0.05;
/** Уклон лестниц (highway=steps): крутой переход между уровнями, до 30°. */
const STEPS_GRADE = Math.tan(30 * Math.PI / 180);
/** Высота ступени, м (подъём лестницы по step_count). */
const STEP_RISE_M = 0.16;
/** Ровная площадка у края лестничного марша, м. */
const STEPS_LANDING_M = 2;
/** Наибольший уклон марша между площадками (~38°). */
const STEPS_MAX_GRADE = 0.78;
/** Площадка между маршами каскада лестниц — дорожки на земле не длиннее этого, м. */
const STEPS_CASCADE_M = 15;
/** Мост с layer=0 (через ручей и т. п.) — чуть над землёй, м. */
const LOW_BRIDGE_M = 1.5;
/** Пешеходный мост, под которым ничего нет, — середина не выше, м. */
const HUMP_PATH_MAX_M = 2;
/** Шаг сгущения линий, м: высота меняется плавно и между далёкими узлами. */
const DENSIFY_M = 8;
/** Подход smoothstep: во столько раз длиннее прямого с тем же наибольшим уклоном. */
const RAMP_EASE = 1.5;
/** Уклон рампы въезда (паркинг, тоннель) от узла-въезда по пути layer≠0. */
const ENTRANCE_RAMP_GRADE = 0.15;
const SMOOTH_ITERATIONS = 40;
/** Ниже этого |высоты| подход считается лежащим на земле и не рисуется, м. */
const GROUND_EPS = 0.05;
const DECK_M = 1.2;
const PARAPET_M = 1.0;
/** Ограждения открытых краёв рампы начинаются на этой высоте над землёй, м. */
const RAMP_PARAPET_MIN_M = 1;
const PARAPET_WIDTH_M = 0.15;
const RAIL_PARAPET_CLEARANCE_M = 3.3;
const RAIL_BRIDGE_FLARE_M = 30;
const RAIL_BRIDGE_CORNER_SEGMENTS = 6;
const PIER_STEP_M = 30;
const PIER_THICK_M = 1.2;
/** Шаг опор подбирается в этих пределах (одинаковый в пределах моста), м. */
const PIER_STEP_MIN_M = 18;
const PIER_STEP_MAX_M = 45;
/** Опору, всё же вставшую на путь внизу, можно подвинуть на столько, м. */
const PIER_NUDGE_M = 3;
/** У концов моста опор нет (там устой), м. */
const PIER_END_M = 4;
const TUNNEL_CLEARANCE_M = 5;
const RAIL_CLEARANCE_M = 6.5;
const ROAD_CLEARANCE_M = 5;
const PATH_CLEARANCE_M = 2.5;

/** Габарит под мостом, м: над железной дорогой — 6,5, над дорогой — 5, над пешеходной — 2,5. */
function clearance(tags: Record<string, string>): number {
  if (isRailTags(tags)) return RAIL_CLEARANCE_M;
  return PATHS.has(tags.highway) ? PATH_CLEARANCE_M : ROAD_CLEARANCE_M;
}

/**
 * Высота полотна каждого неплоского пути (undefined — путь на земле). Мост, под которым что-то проходит,
 * поднимается так, чтобы под настилом остался габарит нижнего пути; мосты считаются снизу вверх по layer,
 * поэтому мост над мостом учитывает уже поднятый нижний. Мост без пересечений — layer × LEVEL_STEP_M.
 * Пути одного моста (общие узлы, один layer, а также параллельные рядом — встречные полосы, тротуар вдоль)
 * получают общую высоту; group — номер моста.
 */
export function bridgeHeights(ways: RoadWay[], toLocal: (p: LonLat) => [number, number]): { heights: (number | undefined)[]; group: number[] } {
  const level = ways.map((w) => roadLevel(w.tags));
  const pts = ways.map((w) => w.coords.map(toLocal));
  const box = pts.map((ps) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of ps) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return [x0, y0, x1, y1];
  });
  const crosses = (i: number, j: number) => {
    const [a0, b0, a1, b1] = box[i], [c0, d0, c1, d1] = box[j];
    if (a1 < c0 || c1 < a0 || b1 < d0 || d1 < b0) return false;
    const shared = new Set(ways[i].nodes);
    const p = pts[i], q = pts[j];
    for (let k = 1; k < p.length; k++) {
      for (let m = 1; m < q.length; m++) {
        // Общий узел — это примыкание, а не проход под мостом
        if (shared.has(ways[j].nodes[m - 1]) || shared.has(ways[j].nodes[m])) continue;
        if (segmentsCross(p[k - 1], p[k], q[m - 1], q[m])) return true;
      }
    }
    return false;
  };
  const out: (number | undefined)[] = ways.map(() => undefined);
  const order = ways.map((_, i) => i).filter((i) => isElevated(ways[i].tags)).sort((a, b) => level[a] - level[b]);
  const raised = (i: number) => level[i] >= 0 && !(isTunnel(ways[i].tags) && !isBridge(ways[i].tags));
  // Мост, нарисованный несколькими путями (один layer, общие узлы), — одно полотно с общей высотой
  const parent = ways.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byNode = new Map<number, number>();
  for (const i of order) {
    if (!raised(i)) continue;
    for (const n of ways[i].nodes) {
      const j = byNode.get(n);
      if (j === undefined) byNode.set(n, i);
      else if (level[j] === level[i]) parent[find(i)] = find(j);
    }
  }
  // Параллельные пути одного уровня рядом (встречные полосы, тротуар вдоль) — тоже одно полотно
  const raisedOrder = order.filter(raised);
  for (let a = 0; a < raisedOrder.length; a++) for (let b = a + 1; b < raisedOrder.length; b++) {
    const i = raisedOrder[a], j = raisedOrder[b];
    if (level[i] !== level[j] || find(i) === find(j)) continue;
    const [a0, b0, a1, b1] = box[i], [c0, d0, c1, d1] = box[j];
    const tol = (roadWidth(ways[i].tags) + roadWidth(ways[j].tags)) / 2 + SIDE_BY_SIDE_TOL_M;
    if (a1 + tol < c0 || c1 + tol < a0 || b1 + tol < d0 || d1 + tol < b0) continue;
    if (sideBySide(pts[i], pts[j], tol) >= SIDE_BY_SIDE_MIN_M) parent[find(i)] = find(j);
  }
  const floorByGroup = new Map<number, number>();
  ways.forEach((w, i) => { const floor = roadFloor(w.tags); if (floor !== undefined) floorByGroup.set(find(i), Math.max(floorByGroup.get(find(i)) ?? 0, floor)); });
  // По уровням снизу вверх: высоты уровня известны целиком до того, как их проверяют мосты выше
  for (let k = 0; k < order.length;) {
    const l = level[order[k]];
    const same: number[] = [];
    for (; k < order.length && level[order[k]] === l; k++) same.push(order[k]);
    const top = new Map<number, number>();
    for (const i of same) {
      if (!raised(i)) { const step = PATHS.has(ways[i].tags.highway) ? PATH_LEVEL_STEP_M : LEVEL_STEP_M; out[i] = l < 0 ? l * step : -step; continue; }
      let h: number | undefined;
      for (let j = 0; j < ways.length; j++) {
        if (j === i || level[j] >= l || (out[j] ?? 0) < 0 || !crosses(i, j)) continue;
        h = Math.max(h ?? 0, (out[j] ?? 0) + clearance(ways[j].tags) + DECK_M);
      }
      // layer > 0 без bridge и без путей под ним — только порядок слоёв (проезд над подземным гаражом и т. п.):
      // остаётся на земле, если не входит в цепочку настоящего моста
      const floor = floorByGroup.get(find(i));
      if (h === undefined && !isBridge(ways[i].tags) && floor === undefined) continue;
      out[i] = floor !== undefined ? Math.max(h ?? 0, floor) : h ?? (l === 0 ? LOW_BRIDGE_M : l * LEVEL_STEP_M);
      top.set(find(i), Math.max(top.get(find(i)) ?? 0, out[i]!));
    }
    for (const i of same) if (raised(i) && top.has(find(i))) out[i] = top.get(find(i));
  }
  // Пешеходный переход с лестницами, у которых есть step_count, — на глубине подъёма самой высокой из них: лестницы
  // выходят ровно на землю, а не обрываются ниже и не тянут за собой тротуары наверху
  const byNodeAll = new Map<number, number[]>();
  ways.forEach((w, i) => { for (const nd of w.nodes) { const l = byNodeAll.get(nd); if (l) l.push(i); else byNodeAll.set(nd, [i]); } });
  // Связанные общими узлами пешеходные тоннели уровня -1 — один переход с общей глубиной
  const isPathTunnel = (i: number) => !raised(i) && level[i] === -1 && PATHS.has(ways[i].tags.highway) && ways[i].tags.highway !== 'steps';
  const tParent = ways.map((_, i) => i);
  const tFind = (i: number): number => (tParent[i] === i ? i : (tParent[i] = tFind(tParent[i])));
  ways.forEach((w, i) => {
    if (!isPathTunnel(i)) return;
    for (const nd of w.nodes) for (const j of byNodeAll.get(nd) ?? []) if (j !== i && isPathTunnel(j)) tParent[tFind(i)] = tFind(j);
  });
  const depth = new Map<number, number>();
  ways.forEach((w, i) => {
    if (!isPathTunnel(i)) return;
    for (const nd of w.nodes) for (const j of byNodeAll.get(nd) ?? []) {
      const count = Number.parseInt(ways[j].tags.step_count ?? '', 10);
      if (ways[j].tags.highway !== 'steps' || !(count > 0) || isElevated(ways[j].tags)) continue;
      depth.set(tFind(i), Math.max(depth.get(tFind(i)) ?? 0, count * STEP_RISE_M));
    }
  });
  ways.forEach((w, i) => {
    const dpt = depth.get(tFind(i));
    if (dpt !== undefined && !raised(i) && level[i] === -1 && PATHS.has(w.tags.highway)) out[i] = -Math.max(dpt, PATH_TUNNEL_MIN_M);
  });
  return { heights: out, group: ways.map((_, i) => find(i)) };
}

/** Отрезки одного направления (без знака) — угол меньше этого. */
const SIDE_BY_SIDE_COS = Math.cos(20 * Math.PI / 180);
/** Допуск к расстоянию между осями соседних путей сверх полусуммы их ширин, м. */
const SIDE_BY_SIDE_TOL_M = 6;
/** Разделитель между встречными проезжими частями общего полотна: ширина и высота, м. */
const DIVIDER_W_M = 0.6;
const DIVIDER_H_M = 0.8;
/** Подходы рядом сливаются в одно полотно, если их высоты различаются не больше, м. */
const RAMP_JOIN_DH_M = 1;
/** Переход ширины на стыке путей разной ширины: длина на метр разницы ширин и пределы, м. */
const TAPER_PER_M = 8, TAPER_MIN_M = 10, TAPER_MAX_M = 60;
/** Наибольший излом, при котором две ленты в узле с тремя и больше лентами сходятся общим стыком, рад. */
const JOIN_MAX_BEND = (60 * Math.PI) / 180;
/** Наибольший излом, при котором сходятся стыком две ленты в узле (поворот пути), рад. */
const CORNER_MAX_BEND = (120 * Math.PI) / 180;
/** В узле с тремя и больше лентами пара — только близкой ширины: узкая не уже этой доли широкой. */
const JOIN_MIN_WIDTH_RATIO = 0.5;
/** Развилка полос: наибольший угол между ветвями (и между каждой ветвью и продолжением ствола), рад. */
const FORK_MAX_ANGLE = (50 * Math.PI) / 180;
/** Развилка поднятых лент: внутренние края ветвей сводятся к средней линии на столько от узла, м. */
const FORK_TRIM_M = 60;
/** Развилка полос: дальше этого по ветви, м, сдвиг ленты не тянется. */
const FORK_REACH_M = 150;
/** Ленты, разошедшиеся по высоте, с зазором меньше этого сходятся встык по шву со стенкой, м. */
const STEP_SEAM_GAP_M = 3;
/** Наибольший зазор, который шов закрывает, если в нём проезжая часть (area:highway), м. */
const STEP_SEAM_AREA_GAP_M = 8;
/** Наибольшая разница высот, на которую подход подтягивается к параллельному соседу (общий профиль насыпи), м. */
const RAMP_MATCH_DH_M = 3;
/** Зазор над крышей здания под мостом, м. */
/** Доля длины моста внутри здания, с которой здание — тело моста, а не препятствие под ним. */
const BODY_SHARE = 0.6;
/** Конец моста ближе этого к контуру здания — мост ведёт в здание (ко входу), здание ему не препятствие, м. */
const ENTRANCE_TOL_M = 2;
const OBSTACLE_CLEARANCE_M = 1;
/** Здания выше этого мост не перелетает (идёт рядом), м. */
const OBSTACLE_MAX_TOP_M = 40;
/** Полотно выше этого над землёй вырубает деревья под собой, м. */
const TREE_CUT_MIN_M = 1;
/** Откос насыпи железной дороги: заложение на метр высоты (1 : 1,5). */
const SLOPE_RUN = 1.5;
/** Сглаживание ширины вдоль линий (переход ~ √N × 8 м). */
const WIDTH_SMOOTH_ITERATIONS = 20;
/** Заполнение провалов полотна между пересечениями (проходы подъёма к среднему соседей). */
const DECK_FILL_ITERATIONS = 400;
/** Перегон между мостами не длиннее этого и с концами выше RAIL_FILL_MIN_M — без спуска на землю, м. */
const RAIL_FILL_MAX_M = 1000;
const RAIL_FILL_MIN_M = 0.5;
/** Соседний параллельный путь — не дальше, м (междупутье с запасом на несколько путей). */
/** Пролёт полотна моста между пересечениями, который держится прямой (не провисает уклоном подходов), не длиннее, м. */
const DECK_SPAN_MAX_M = 1500;
const RAIL_PARALLEL_M = 15;
/** Путь пучка опускается до соседей не дальше этого от места, где его цепочка выходит на землю, м (подход к насыпи). */
const BUNDLE_GROUND_M = 400;
/** Стрелка, до которой подъём к мосту дошёл ниже этого, остаётся на земле, м. */
const RAIL_JUNCTION_GROUND_M = 1.5;
/**
 * Перекрёсток наземных дорог, до которого подход (съезд из тоннеля, с моста) не успел дойти к земле с обычным уклоном
 * (осталось меньше этого, м), — на земле: улица не проседает, а подход перед ним становится круче, но не круче
 * ROAD_MAX_GRADE. Выше — перекрёсток часть подъёма (примыкание к насыпи у моста).
 */
const ROAD_JUNCTION_GROUND_M = 2.5;
const ROAD_MAX_GRADE = 0.1;
/** Как далеко от вершины над пересечением берёт её высоту параллельное полотно того же моста, м. */
const BRIDGE_SHARE_M = 20;
/** У такого перекрёстка подход последние метры идёт ровно (к стыку — по прямой, без перелома)… */
const JUNCTION_FLAT_M = 8;
/** Площадка стыка: зона ветки — пока её лента перекрывает соседние (полуширины / синус) + запас, м; не длиннее, м. */
const PAD_MARGIN_M = 4;
const PAD_MAX_M = 60;
/** Узел площадки ниже этого над землёй — площадка ровно на земле, м. */
const PAD_GROUND_M = 0.3;
/** Угол между ветками для расчёта зоны — не меньше, ° (почти параллельные иначе дали бы бесконечную зону). */
const PAD_MIN_ANGLE = 8;
/** Сквозной путь площадки: пара веток расходится не меньше чем на 180° − этот угол. */
const PAD_THROUGH_ANGLE = 30;
/** Разгон от края площадки к своему профилю ветки — проверяется на этой длине, м. */
const PAD_RAMP_M = 200;
/** Сдвиг высоты, перенесённый со встречного полотна, гаснет вдоль своей линии на столько метров на метр. */
const PAIR_SHIFT_RATE = 0.04;
/** …а затем уклон нарастает плавно (дуга) на этой длине, м. */
const JUNCTION_EASE_M = 16;
/** Ровный участок подхода у узла, где его лента накрывает ленты других дорог, — не длиннее, м. */
const APPROACH_FLAT_MAX_M = 40;
/** Слияние веток: угол между ними не больше, °; участок вровень с основной (и столько же — переход), м. */
const MERGE_ANGLE = 30;
const MERGE_M = 40;
/** Щель между лентами полотна моста заливается, только если их высоты расходятся не больше, м. */
const MEDIAN_MAX_DZ_M = 0.3;
/** Грань ленты плоская, если четвёртый угол отходит от плоскости трёх не больше, м (иначе — два треугольника). */
const FACE_FLAT_M = 0.01;
/** Точка на границе грани (допуск принадлежности), м. */
const FACE_TOL_M = 0.02;
/** Шаг точек контура слитых лент (высота каждой — в плоскости её грани), м. */
const FACE_STEP_M = 2;
/** Заливки и заплатки длиннее (диагональ рамки), м, рисуются целиком, без вычитания лент. */
const FACE_CUT_MAX_M = 40;
/** Выгрыз на контуре слитых лент: хорда между соседями вогнутой вершины не длиннее, м, вершина от неё не дальше, м. */
const NOTCH_W_M = 3;
const NOTCH_D_M = 1.5;
const NOTCH_MIN_D_M = 0.05;
/** Узкая щель на контуре: устье не шире, м, — срезается и при глубине до, м. */
const NOTCH_SLOT_W_M = 1.5;
const NOTCH_SLOT_D_M = 20;
/** Пологий вырез: хорда до, м, глубина — не больше этой доли хорды (и не больше NOTCH_D_M). */
const NOTCH_SHALLOW_W_M = 25;
const NOTCH_SHALLOW_K = 0.15;
/** Грани в одной плоскости (один полигон): уклоны расходятся не больше (сумма по осям), высоты углов — не больше, м. Главное — высоты: начало подъёма с плавно растущим уклоном (на 0,1–0,2 % за отрезок) иначе резалось на каждом отрезке. */
const PLANE_GRAD_TOL = 0.02;
const PLANE_Z_TOL = 0.03;
/** Пути считаются идущими рядом, если рядом не меньше этой длины, м. */
const SIDE_BY_SIDE_MIN_M = 10;
/**
 * Параллельные проезжие части одной улицы (встречные односторонние): разделительная полоса уже этой, м, входит в
 * общий профиль (заливается); угол между отрезками — не больше, °.
 */
const MEDIAN_MAX_M = 4;
const MEDIAN_MAX_ANGLE = 35;
/** Заливка разделительной продлевается за свой отрезок на столько (перекрытие с соседней), м. */
const MEDIAN_OVERLAP_M = 0.05;
/** Дыры меньше этой площади в объединении с заливкой разделительной полосы — щёлки, закрываются, м². */
const MEDIAN_HOLE_M2 = 4;
/** Дыры объединения уже этого (2·площадь/периметр) — щели стыка, закрываются, м. */
const HOLE_MIN_WIDTH_M = 0.5;

/**
 * Налегающие встречные проезжие части (оси в OSM ближе суммы полуширин): обращённые друг к другу края обеих
 * лент сдвигаются к середине наложения — стык встык вместо полосы, где ленты лежат одна на другой (на спуске с
 * эстакады — на разной высоте, клин). Углы — по координатам: общий угол соседних отрезков сдвигается один раз.
 * Ленты — по 4 угла в ribbons (лево-a, лево-b, право-b, право-a); пары — как в medianFills.
 */
export function trimCarriageways(ribbons: Float32Array, list: number[], dirs: [number, number][], names: (string | undefined)[], ways: number[]) {
  const P = (i: number, c: number): [number, number] => [ribbons[list[i] * 12 + c * 3], ribbons[list[i] * 12 + c * 3 + 1]];
  const G = 32, grid = new Map<string, number[]>(), cos = Math.cos(MEDIAN_MAX_ANGLE * Math.PI / 180);
  list.forEach((_, i) => {
    if (!dirs[i][0] && !dirs[i][1]) return;
    const r = [0, 1, 2, 3].map((c) => P(i, c)), xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
    for (let gx = Math.floor(Math.min(...xs) / G); gx <= Math.floor(Math.max(...xs) / G); gx++)
      for (let gy = Math.floor(Math.min(...ys) / G); gy <= Math.floor(Math.max(...ys) / G); gy++) {
        const k = `${gx},${gy}`, l = grid.get(k); if (l) { if (l[l.length - 1] !== i) l.push(i); } else grid.set(k, [i]);
      }
  });
  const key = (p: [number, number]) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const shift = new Map<string, [number, number]>(), seen = new Set<string>();
  for (const cell of grid.values()) for (const i of cell) for (const j of cell) {
    if (i === j || ways[i] === ways[j] || seen.has(`${i},${j}`)) continue;
    seen.add(`${i},${j}`);
    if (names[i] && names[j] && names[i] !== names[j]) continue;
    if (dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1] > -cos) continue;
    // Ось j и её сторона к i; край i, обращённый к j
    const ja = [(P(j, 0)[0] + P(j, 3)[0]) / 2, (P(j, 0)[1] + P(j, 3)[1]) / 2], jb = [(P(j, 1)[0] + P(j, 2)[0]) / 2, (P(j, 1)[1] + P(j, 2)[1]) / 2];
    const ex = jb[0] - ja[0], ey = jb[1] - ja[1], l = Math.hypot(ex, ey);
    if (l < 0.5) continue;
    const ux = ex / l, uy = ey / l, n = (p: [number, number]) => (p[0] - ja[0]) * uy - (p[1] - ja[1]) * ux;
    const ia = [(P(i, 0)[0] + P(i, 3)[0]) / 2, (P(i, 0)[1] + P(i, 3)[1]) / 2] as [number, number];
    const side = Math.sign(n(ia));
    if (!side) continue;
    // Полуширина j поперёк своей оси (у её начала): обращённый к i край j — на side·hj
    const hj = Math.abs(n(P(j, 0)) - n(P(j, 3))) / 2;
    const facing = n(P(i, 0)) * side < n(P(i, 3)) * side ? [0, 1] : [3, 2];
    for (const c of facing) {
      const p = P(i, c), t = (p[0] - ja[0]) * ux + (p[1] - ja[1]) * uy;
      // Угол напротив отрезка j (не за его концами)
      if (t < -0.5 || t > l + 0.5) continue;
      const d = n(p) * side;
      // Налегание: край i заходит за край j (ближе к оси j, чем её полуширина); ось i — не за осью j (не пересекаются)
      const over = hj - d;
      if (over <= 0.01 || d <= 0) continue;
      // Половина налегания — назад от j, поперёк оси j
      const k = key(p), m = over / 2, o = shift.get(k);
      if (!o || Math.hypot(o[0], o[1]) < m) shift.set(k, [uy * side * m, -ux * side * m]);
    }
  }
  if (!shift.size) return;
  for (const ei of list) for (let c = 0; c < 4; c++) {
    const at = ei * 12 + c * 3, s = shift.get(key([ribbons[at], ribbons[at + 1]]));
    if (s) { ribbons[at] += s[0]; ribbons[at + 1] += s[1]; }
  }
}

/**
 * Развилка поднятых лент (отладка): ствол и две ветви под острым углом друг к другу (эстакада делится на продолжение
 * и съезд). Ветви из центра узла полной шириной лежали одна на другой (и на разной высоте). Теперь: внешний край
 * ветви — стыком с краем ствола на своей стороне; внутренние края обеих ветвей сходятся в точке развилки (их
 * пересечении); середину между торцом ствола и развилкой закрывает заплатка (ключ — ствола).
 */
function assembleRaisedForks(edges: { a: number; b: number; way: number }[], xs: ArrayLike<number>, ys: ArrayLike<number>,
  ribbons: Float32Array, raised: number[], ground: number[], keyOf: (ei: number) => string, out: Map<string, [number, number][][]>) {
  const at = new Map<number, number[]>();
  for (const ei of [...raised, ...ground]) for (const v of [edges[ei].a, edges[ei].b]) { const l = at.get(v); if (l) l.push(ei); else at.set(v, [ei]); }
  const isRaised = new Set(raised);
  const P = (ei: number, c: number): [number, number] => [ribbons[ei * 12 + c * 3], ribbons[ei * 12 + c * 3 + 1]];
  const set = (ei: number, c: number, p: [number, number]) => { ribbons[ei * 12 + c * 3] = p[0]; ribbons[ei * 12 + c * 3 + 1] = p[1]; };
  const cross = (p: [number, number], u: [number, number], q: [number, number], w: [number, number]) => {
    const d = u[0] * w[1] - u[1] * w[0];
    if (Math.abs(d) < 1e-6) return undefined;
    const rx = q[0] - p[0], ry = q[1] - p[1];
    return { s: (rx * w[1] - ry * w[0]) / d, t: (rx * u[1] - ry * u[0]) / d };
  };
  const cosFork = Math.cos(FORK_MAX_ANGLE);
  for (const [v, list] of at) {
    if (list.length !== 3 || !list.some((ei) => isRaised.has(ei))) continue;
    const arms = list.map((ei) => {
      const e = edges[ei], fromA = e.a === v, far = fromA ? e.b : e.a, l = Math.hypot(xs[far] - xs[v], ys[far] - ys[v]) || 1;
      // Углы у узла и на дальнем конце: левый (против часовой от направления из узла) и правый край
      const ccw = fromA ? [0, 1] : [2, 3], cw = fromA ? [3, 2] : [1, 0];
      return { ei, dx: (xs[far] - xs[v]) / l, dy: (ys[far] - ys[v]) / l, l, ccw, cw };
    });
    // Сквозная дорога (тот же путь или почти по прямой) и примыкающая: примыкающая уступает — её углы выводятся за
    // край ленты сквозной по всей длине, пока она на ней лежит; сквозная не меняется
    {
      let m1 = -1, m2 = -1, bestS = -2;
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
        const st = -(arms[i].dx * arms[j].dx + arms[i].dy * arms[j].dy) + (edges[arms[i].ei].way === edges[arms[j].ei].way ? 1 : 0);
        if (st > bestS) { bestS = st; m1 = i; m2 = j; }
      }
      if (bestS > Math.cos(Math.PI / 6)) {
        const M1 = arms[m1], M2 = arms[m2], S = arms[3 - m1 - m2];
        // Снимок изменяемых лент: вывернутая (самопересекающаяся) лента возвращается как была
        const snap = new Map<number, Float32Array>();
        const keep = (ei: number) => { if (!snap.has(ei)) snap.set(ei, ribbons.slice(ei * 12, ei * 12 + 12)); };
        const simpleQ = (ei: number) => {
          const q = [0, 1, 2, 3].map((c) => P(ei, c));
          const o = (p: [number, number], r: [number, number], t: [number, number]) => Math.sign((r[0] - p[0]) * (t[1] - p[1]) - (r[1] - p[1]) * (t[0] - p[0]));
          const x = (a: [number, number], b: [number, number], c: [number, number], d: [number, number]) => o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
          return !x(q[0], q[1], q[2], q[3]) && !x(q[1], q[2], q[3], q[0]);
        };
        const restoreBad = () => { for (const [ei, q] of snap) if (!simpleQ(ei)) ribbons.set(q, ei * 12); };
        keep(M1.ei); keep(M2.ei);
        // Сквозная — стыком (miter): её половины в узле с прямыми торцами на изломе давали выемку
        {
          const dirOf = (p0: [number, number], p1: [number, number]): [number, number] => { const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1; return [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l]; };
          for (const [c1, c2] of [[M1.ccw, M2.cw], [M1.cw, M2.ccw]]) {
            const p0 = P(M1.ei, c1[0]), p1 = P(M1.ei, c1[1]), q0 = P(M2.ei, c2[0]), q1 = P(M2.ei, c2[1]);
            const u = dirOf(p0, p1), w = dirOf(q0, q1), c = cross(p0, u, q0, w);
            if (!c || Math.abs(c.s) > 3 * Math.hypot(p0[0] - xs[v], p0[1] - ys[v]) || c.s > M1.l * 0.9 || c.t > M2.l * 0.9) continue;
            const x: [number, number] = [p0[0] + u[0] * c.s, p0[1] + u[1] * c.s];
            set(M1.ei, c1[0], x); set(M2.ei, c2[0], x);
          }
        }
        // Ось сквозной — ломаная по обеим сторонам от узла, полуширина — по ленте у узла
        const axisOf = (b: typeof T) => {
          const pts: [number, number][] = [];
          let cur = b.ei, nearV = v, d = 0;
          while (d < FORK_TRIM_M) {
            const e = edges[cur], far = e.a === nearV ? e.b : e.a;
            pts.push([xs[far], ys[far]]);
            d += Math.hypot(xs[far] - xs[nearV], ys[far] - ys[nearV]);
            const next = (at.get(far) ?? []).find((ej) => ej !== cur && edges[ej].way === e.way);
            if (next === undefined) break;
            cur = next; nearV = far;
          }
          return pts;
        };
        const axis: [number, number][] = [...axisOf(M1).reverse(), [xs[v], ys[v]], ...axisOf(M2)];
        const half = (b: typeof T) => Math.hypot(P(b.ei, b.ccw[0])[0] - P(b.ei, b.cw[0])[0], P(b.ei, b.ccw[0])[1] - P(b.ei, b.cw[0])[1]) / 2;
        const hMain = Math.min(half(M1), half(M2));
        // Сторона примыкающей — по её дальнему концу
        const sideOf = (p: [number, number]) => {
          let best = Infinity, sg = 0;
          for (let k = 1; k < axis.length; k++) {
            const a0 = axis[k - 1], a1 = axis[k], ex = a1[0] - a0[0], ey = a1[1] - a0[1], l2 = ex * ex + ey * ey || 1e-9;
            const t = Math.max(0, Math.min(1, ((p[0] - a0[0]) * ex + (p[1] - a0[1]) * ey) / l2));
            const d = Math.hypot(p[0] - a0[0] - ex * t, p[1] - a0[1] - ey * t);
            if (d < best) { best = d; sg = Math.sign(ex * (p[1] - a0[1]) - ey * (p[0] - a0[0])); }
          }
          return sg;
        };
        const sg = sideOf([xs[v] + S.dx * Math.min(S.l, 10), ys[v] + S.dy * Math.min(S.l, 10)]);
        if (sg) {
          // Точка p — на край сквозной (по нормали к ближайшему отрезку её оси), если она внутри
          const push = (p: [number, number]): [number, number] | undefined => {
            let best = Infinity, out: [number, number] | undefined;
            for (let k = 1; k < axis.length; k++) {
              const a0 = axis[k - 1], a1 = axis[k], ex = a1[0] - a0[0], ey = a1[1] - a0[1], l = Math.hypot(ex, ey) || 1e-9;
              const t = Math.max(0, Math.min(l, ((p[0] - a0[0]) * ex + (p[1] - a0[1]) * ey) / l));
              const qx = a0[0] + ex / l * t, qy = a0[1] + ey / l * t, d = Math.hypot(p[0] - qx, p[1] - qy);
              if (d >= best) continue;
              best = d;
              const nx = -ey / l * sg, ny = ex / l * sg, s0 = (p[0] - qx) * nx + (p[1] - qy) * ny;
              out = s0 < hMain - 0.01 && s0 > -hMain - 0.01 ? [p[0] + nx * (hMain - s0), p[1] + ny * (hMain - s0)] : undefined;
            }
            return out;
          };
          const moves = new Map<string, [number, number]>(), ck = (p: [number, number]) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
          let cur = S.ei, nearV = v, d = 0;
          const segs: number[] = [];
          while (d < FORK_TRIM_M) {
            const e = edges[cur], far = e.a === nearV ? e.b : e.a;
            segs.push(cur);
            let inside = false;
            for (let c = 0; c < 4; c++) { const p = P(cur, c), m = push(p); if (m) { inside = true; if (!moves.has(ck(p))) moves.set(ck(p), m); } }
            if (!inside) break;
            d += Math.hypot(xs[far] - xs[nearV], ys[far] - ys[nearV]);
            const next = (at.get(far) ?? []).find((ej) => ej !== cur && edges[ej].way === e.way);
            if (next === undefined) break;
            cur = next; nearV = far;
          }
          for (const ei of segs) keep(ei);
          for (const ei of segs) for (let c = 0; c < 4; c++) { const m = moves.get(ck(P(ei, c))); if (m) set(ei, c, m); }
          restoreBad();
          continue;
        }
      }
    }
    // Ветви — самая острая пара; ствол — напротив их биссектрисы
    let bi = -1, bj = -1, bc = -2;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const c = arms[i].dx * arms[j].dx + arms[i].dy * arms[j].dy;
      if (c > bc) { bc = c; bi = i; bj = j; }
    }
    if (bc < cosFork) continue;
    const T = arms[3 - bi - bj];
    let mx = arms[bi].dx + arms[bj].dx, my = arms[bi].dy + arms[bj].dy;
    const ml = Math.hypot(mx, my); mx /= ml; my /= ml;
    if (T.dx * mx + T.dy * my > -Math.cos(Math.PI / 3)) continue;
    // Левая ветвь (против часовой от биссектрисы) и правая
    const side = (a: typeof T) => Math.sign(mx * a.dy - my * a.dx);
    const [L, R] = side(arms[bi]) > 0 ? [arms[bi], arms[bj]] : [arms[bj], arms[bi]];
    if (side(L) <= 0 || side(R) >= 0) continue;
    const dir = (a: [number, number], b: [number, number]): [number, number] => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    // Ветви идут рядом и налегают на десятки метров (расходятся на 10–20°): внутренние края обеих — к средней линии
    // между осями, пока налегают. Цепочка ветви — по своему пути от узла
    const chainOf = (b: typeof T) => {
      const segs: { ei: number; near: number; far: number }[] = [], axis: [number, number][] = [[xs[v], ys[v]]];
      let cur = b.ei, nearV = v, d = 0;
      while (d < FORK_TRIM_M) {
        const e = edges[cur], far = e.a === nearV ? e.b : e.a;
        segs.push({ ei: cur, near: nearV, far });
        axis.push([xs[far], ys[far]]);
        d += Math.hypot(xs[far] - xs[nearV], ys[far] - ys[nearV]);
        const next = (at.get(far) ?? []).find((ej) => ej !== cur && edges[ej].way === e.way);
        if (next === undefined) break;
        cur = next; nearV = far;
      }
      return { segs, axis };
    };
    const nearest = (poly: [number, number][], p: [number, number]): [number, number] => {
      let best = Infinity, out: [number, number] = poly[0];
      for (let k = 1; k < poly.length; k++) {
        const a = poly[k - 1], b = poly[k], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1e-9;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2)), q: [number, number] = [a[0] + ex * t, a[1] + ey * t];
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < best) { best = d; out = q; }
      }
      return out;
    };
    const cl = chainOf(L), crr = chainOf(R);
    const moves = new Map<string, [number, number]>(), ck = (p: [number, number]) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
    // toR — сторона другой ветви: у левой ветви внутренний край правый (по ходу от узла), у правой — левый
    const trim = (own: typeof cl, oth: typeof cl, innerRight: boolean) => {
      for (const sg of own.segs) {
        const fromA = edges[sg.ei].a === sg.near;
        // Углы внутреннего края: у ближнего и дальнего конца
        const cs = innerRight ? (fromA ? [3, 2] : [1, 0]) : (fromA ? [0, 1] : [2, 3]);
        for (const c of cs) {
          const p = P(sg.ei, c), qo = nearest(own.axis, p), qt = nearest(oth.axis, qo);
          let ux = qt[0] - qo[0], uy = qt[1] - qo[1];
          const sep = Math.hypot(ux, uy);
          if (sep < 1e-3) {
            // У самого узла оси совпадают: поперёк ветви в сторону другой
            const e = edges[sg.ei], l = Math.hypot(xs[sg.far] - xs[sg.near], ys[sg.far] - ys[sg.near]) || 1;
            const fx = (xs[sg.far] - xs[sg.near]) / l, fy = (ys[sg.far] - ys[sg.near]) / l;
            void e;
            [ux, uy] = innerRight ? [fy, -fx] : [-fy, fx];
          } else { ux /= sep; uy /= sep; }
          const excess = (p[0] - qo[0]) * ux + (p[1] - qo[1]) * uy - sep / 2;
          if (excess <= 0.01) continue;
          const k = ck(p), m: [number, number] = [p[0] - ux * excess, p[1] - uy * excess];
          if (!moves.has(k)) moves.set(k, m);
        }
      }
    };
    trim(cl, crr, true);
    trim(crr, cl, false);
    if (moves.size) for (const sg of [...cl.segs, ...crr.segs]) for (let c = 0; c < 4; c++) {
      const m = moves.get(ck(P(sg.ei, c)));
      if (m) set(sg.ei, c, m);
    }
    const C: [number, number] = [xs[v], ys[v]];
    // Внешние края — со стыком с краем ствола: левый край левой ветви с правым краем ствола (ствол смотрит назад)
    const joinOuter = (b: typeof T, bc: number[], tc: number[]): [number, number] | undefined => {
      const p0 = P(b.ei, bc[0]), p1 = P(b.ei, bc[1]), q0 = P(T.ei, tc[0]), q1 = P(T.ei, tc[1]);
      const c = cross(p0, dir(p0, p1), q0, dir(q0, q1));
      if (!c || c.s > b.l * 0.9 || c.t > T.l * 0.9 || Math.abs(c.s) > 4 * Math.hypot(p0[0] - xs[v], p0[1] - ys[v])) return undefined;
      return [p0[0] + dir(p0, p1)[0] * c.s, p0[1] + dir(p0, p1)[1] * c.s];
    };
    const oL = joinOuter(L, L.ccw, T.cw), oR = joinOuter(R, R.cw, T.ccw);
    if (oL) { set(L.ei, L.ccw[0], oL); set(T.ei, T.cw[0], oL); }
    if (oR) { set(R.ei, R.cw[0], oR); set(T.ei, T.ccw[0], oR); }
    // Заплатка: торец ствола, внешние углы ветвей, развилка
    const ring: [number, number][] = [P(T.ei, T.ccw[0]), P(R.ei, R.cw[0]), C, P(L.ei, L.ccw[0]), P(T.ei, T.cw[0])];
    const key = keyOf(T.ei);
    if (!key) continue;
    const l = out.get(key);
    if (l) l.push(ring); else out.set(key, [ring]);
  }
}

/** Сборка узла: точка пересечения краёв соседних лент — не дальше этого числа полуширин от узла. */
const NODE_REACH_HALVES = 4;

/**
 * Единый профиль узла, где сходятся три и больше лент на земле (отладка): ленты узла — по кругу; у соседних лент
 * обращённые друг к другу края пересекаются в одной точке, и конец ленты, ещё не собранный стыком (fixed),
 * обрезается по этим точкам своего левого и правого края (без «ушей» за полотно соседа и без выемок между
 * торцами). Середина узла — многоугольник по концам лент (заплатка). Меняет ribbons; заплатки — по ключу слияния.
 */
function assembleNodes(edges: { a: number; b: number; way: number }[], xs: ArrayLike<number>, ys: ArrayLike<number>,
  flat: Map<number, { q: number[]; fixed: [boolean, boolean] }>, ribbons: Float32Array, keyOf: (ei: number) => string, raised: number[] = []): Map<string, [number, number][][]> {
  // Концы поднятых лент по вершинам: лента на земле в той же вершине не заходит за их торец (ветвь, уходящая
  // в сторону от начала эстакады, торчала углом на её сторону)
  const raisedAt = new Map<number, number[]>();
  for (const ei of raised) for (const v of [edges[ei].a, edges[ei].b]) { const l = raisedAt.get(v); if (l) l.push(ei); else raisedAt.set(v, [ei]); }
  const at = new Map<string, number[]>();
  for (const ei of flat.keys()) {
    const k = keyOf(ei);
    if (!k) continue;
    for (const v of [edges[ei].a, edges[ei].b]) { const kk = `${v}|${k}`, l = at.get(kk); if (l) l.push(ei); else at.set(kk, [ei]); }
  }
  const out = new Map<string, [number, number][][]>();
  const P = (ei: number, c: number): [number, number] => [ribbons[ei * 12 + c * 3], ribbons[ei * 12 + c * 3 + 1]];
  for (const [kk, list] of at) {
    const bar = kk.indexOf('|'), v = +kk.slice(0, bar), key = kk.slice(bar + 1);
    for (const ri of raisedAt.get(v) ?? []) {
      const e = edges[ri], fromA = e.a === v;
      const A = P(ri, fromA ? 0 : 1), B = P(ri, fromA ? 3 : 2), far = fromA ? e.b : e.a;
      const sd = (p: [number, number]) => (B[0] - A[0]) * (p[1] - A[1]) - (B[1] - A[1]) * (p[0] - A[0]);
      const sr = Math.sign(sd([xs[far], ys[far]]));
      if (!sr) continue;
      for (const ei of list) {
        const g = edges[ei], ga = g.a === v;
        // Углы у узла и соответствующие на дальнем конце (тот же край)
        for (const [c, f] of (ga ? [[0, 1], [3, 2]] : [[1, 0], [2, 3]])) {
          const pc = P(ei, c), pf = P(ei, f), sc = sd(pc) * sr, sf = sd(pf) * sr;
          if (sc <= 1e-6 || sf >= 0) continue;
          const t = sc / (sc - sf);
          ribbons[ei * 12 + c * 3] = pc[0] + (pf[0] - pc[0]) * t;
          ribbons[ei * 12 + c * 3 + 1] = pc[1] + (pf[1] - pc[1]) * t;
        }
      }
    }
    if (list.length < 3) continue;
    // Концы у узла: левый (против часовой) и правый край — угол у узла и угол на дальнем конце
    const arms = list.map((ei) => {
      const e = edges[ei], fromA = e.a === v, far = fromA ? e.b : e.a;
      const l = Math.hypot(xs[far] - xs[v], ys[far] - ys[v]) || 1;
      // Углы ленты: 0 лево-a, 1 лево-b, 2 право-b, 3 право-a (лево — по ходу a→b)
      const ccw = fromA ? [0, 1] : [2, 3], cw = fromA ? [3, 2] : [1, 0];
      const fx = flat.get(ei)!.fixed[fromA ? 0 : 1];
      const half = Math.hypot(P(ei, ccw[0])[0] - P(ei, cw[0])[0], P(ei, ccw[0])[1] - P(ei, cw[0])[1]) / 2;
      return { ei, dx: (xs[far] - xs[v]) / l, dy: (ys[far] - ys[v]) / l, l, ccw, cw, fixed: fx, half, ang: Math.atan2(ys[far] - ys[v], xs[far] - xs[v]) };
    }).sort((a, b) => a.ang - b.ang);
    const k = arms.length, maxHalf = Math.max(...arms.map((a) => a.half));
    /** Пересечение прямых p+s·u и q+t·w; s, t. */
    const cross = (p: [number, number], u: [number, number], q: [number, number], w: [number, number]) => {
      const d = u[0] * w[1] - u[1] * w[0];
      if (Math.abs(d) < 1e-6) return undefined;
      const rx = q[0] - p[0], ry = q[1] - p[1];
      return { s: (rx * w[1] - ry * w[0]) / d, t: (rx * u[1] - ry * u[0]) / d };
    };
    // Точка между лентой i (левый край) и следующей по кругу (правый край)
    const joint: ([number, number] | undefined)[] = arms.map((a, i) => {
      const b = arms[(i + 1) % k];
      let gap = b.ang - a.ang;
      if (gap <= 0) gap += 2 * Math.PI;
      // Почти развёрнутый и больший угол: края расходятся, точки нет — торцы остаются
      if (gap > Math.PI * 0.95) return undefined;
      const p0 = P(a.ei, a.ccw[0]), p1 = P(a.ei, a.ccw[1]), q0 = P(b.ei, b.cw[0]), q1 = P(b.ei, b.cw[1]);
      const lu = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1, lw = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) || 1;
      const u: [number, number] = [(p1[0] - p0[0]) / lu, (p1[1] - p0[1]) / lu], w: [number, number] = [(q1[0] - q0[0]) / lw, (q1[1] - q0[1]) / lw];
      // Края почти параллельны (пересекаются далеко): угол несобранной ленты — в угол собранного соседа у узла
      // (широкая лента, отходящая под острым углом от стыка двух узких, иначе торчала прямым торцом ступенькой)
      const fallback = gap < Math.PI / 2 ? (a.fixed && !b.fixed ? p0 : b.fixed && !a.fixed ? q0 : undefined) : undefined;
      const c = cross(p0, u, q0, w);
      if (!c) return fallback;
      const x: [number, number] = [p0[0] + u[0] * c.s, p0[1] + u[1] * c.s];
      // Не дальше разумного от узла и в пределах обеих лент (короткая лента не выворачивается)
      if (Math.hypot(x[0] - xs[v], x[1] - ys[v]) > NODE_REACH_HALVES * maxHalf) return fallback;
      if (c.s > lu * 0.9 || c.t > lw * 0.9) return fallback;
      return x;
    });
    // Обрезка несобранных концов: угол у узла — в точку пересечения (если она есть)
    const set = (ei: number, c: number, p: [number, number]) => { ribbons[ei * 12 + c * 3] = p[0]; ribbons[ei * 12 + c * 3 + 1] = p[1]; };
    /** Четырёхугольник ленты простой (противоположные стороны не пересекаются). */
    const simple = (ei: number) => {
      const q = [0, 1, 2, 3].map((c) => P(ei, c));
      const o = (p: [number, number], r: [number, number], t: [number, number]) => Math.sign((r[0] - p[0]) * (t[1] - p[1]) - (r[1] - p[1]) * (t[0] - p[0]));
      const x = (a: [number, number], b: [number, number], c: [number, number], d: [number, number]) => o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
      return !x(q[0], q[1], q[2], q[3]) && !x(q[1], q[2], q[3], q[0]);
    };
    arms.forEach((a, i) => {
      if (a.fixed) return;
      const left = joint[i], right = joint[(i - 1 + k) % k];
      const was = [P(a.ei, a.ccw[0]), P(a.ei, a.cw[0])];
      if (left) set(a.ei, a.ccw[0], left);
      if (right) set(a.ei, a.cw[0], right);
      // Обрезка вывернула ленту (короткий отрезок, далёкая точка) — конец остаётся как был
      if (!simple(a.ei)) { set(a.ei, a.ccw[0], was[0]); set(a.ei, a.cw[0], was[1]); }
    });
    // Заплатка: концы лент по кругу (правый, левый край каждой)
    const ring: [number, number][] = [];
    for (const a of arms) ring.push(P(a.ei, a.cw[0]), P(a.ei, a.ccw[0]));
    const l = out.get(key);
    if (l) l.push(ring); else out.set(key, [ring]);
  }
  return out;
}

/** Направление движения по пути: 1 — по ходу точек, -1 — против, 0 — двустороннее. */
function travelDir(tags: Record<string, string>): number {
  const o = tags.oneway;
  if (o === '-1' || o === 'reverse') return -1;
  if (o === 'yes' || o === 'true' || o === '1') return 1;
  if (o === 'no') return 0;
  return tags.highway === 'motorway' || tags.junction === 'roundabout' ? 1 : 0;
}

/**
 * Заливка разделительной полосы между параллельными проезжими частями: для каждой пары встречных односторонних
 * отрезков разных путей (с одинаковым названием, если оба названы) — четырёхугольник между их обращёнными друг к
 * другу краями, если зазор не шире MEDIAN_MAX_M. Ленты — по 4 угла (лево-a, лево-b, право-b, право-a).
 */
export function medianFills(rib: [number, number][][], dirs: [number, number][], names: (string | undefined)[], ways: number[], anyDir = false, zs?: number[]): [number, number][][] {
  const G = 32, grid = new Map<string, number[]>(), out: [number, number][][] = [];
  const cos = Math.cos(MEDIAN_MAX_ANGLE * Math.PI / 180);
  rib.forEach((r, i) => {
    if (!dirs[i][0] && !dirs[i][1]) return;
    const xs = r.map((p) => p[0]), ys = r.map((p) => p[1]);
    for (let gx = Math.floor((Math.min(...xs) - MEDIAN_MAX_M) / G); gx <= Math.floor((Math.max(...xs) + MEDIAN_MAX_M) / G); gx++)
      for (let gy = Math.floor((Math.min(...ys) - MEDIAN_MAX_M) / G); gy <= Math.floor((Math.max(...ys) + MEDIAN_MAX_M) / G); gy++) {
        const k = `${gx},${gy}`, l = grid.get(k); if (l) { if (l[l.length - 1] !== i) l.push(i); } else grid.set(k, [i]);
      }
  });
  const seen = new Set<string>();
  /** Края ленты: [начало, конец] левого и правого. */
  const sides = (r: [number, number][]) => [[r[0], r[1]], [r[3], r[2]]] as [number, number][][];
  const mid = (s: [number, number][]): [number, number] => [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2];
  for (const cell of grid.values()) for (const i of cell) for (const j of cell) {
    // Обе стороны: край i на край j и край j на край i (на изгибах одна проекция оставляет непокрытые клинья)
    if (i === j || ways[i] === ways[j] || seen.has(`${i},${j}`)) continue;
    seen.add(`${i},${j}`);
    if (!anyDir && names[i] && names[j] && names[i] !== names[j]) continue;
    // Ленты на разной высоте (съезд уже спускается с полотна) — не одно полотно: щель между ними не заливаем
    if (zs && Math.abs(zs[i] - zs[j]) > MEDIAN_MAX_DZ_M) continue;
    const [dix, diy] = dirs[i], [djx, djy] = dirs[j];
    // Встречные: движение навстречу, почти параллельно (полотно моста — попутные: съезд, сходящийся с основной)
    if (anyDir ? dix * djx + diy * djy < cos : dix * djx + diy * djy > -cos) continue;
    const ri = rib[i], rj = rib[j];
    // Обращённые друг к другу края: ближайшие по серединам
    let best = Infinity, si: [number, number][] = [], sj: [number, number][] = [];
    for (const a of sides(ri)) for (const b of sides(rj)) {
      const [ax, ay] = mid(a), [bx, by] = mid(b), d = Math.hypot(ax - bx, ay - by);
      if (d < best) { best = d; si = a; sj = b; }
    }
    // Край j как прямая: часть края i, что проецируется в его пределы, и её проекция
    const [p, q] = sj, ex = q[0] - p[0], ey = q[1] - p[1], l = Math.hypot(ex, ey);
    if (l < 0.1) continue;
    const ux = ex / l, uy = ey / l;
    const t = (c: [number, number]) => (c[0] - p[0]) * ux + (c[1] - p[1]) * uy;
    const n = (c: [number, number]) => (c[0] - p[0]) * uy - (c[1] - p[1]) * ux;
    const [a, b] = si, ta = t(a), tb = t(b);
    if (Math.abs(tb - ta) < 0.1) continue;
    // Узлы двух путей не друг напротив друга: кусок у стыка отрезков бывает в сантиметры — его не терять, а каждую
    // заливку чуть продлить за края (иначе между соседними — щёлки поперёк полосы, «расчёска»)
    const lo = Math.max(Math.min(ta, tb), 0) - MEDIAN_OVERLAP_M, hi = Math.min(Math.max(ta, tb), l) + MEDIAN_OVERLAP_M;
    if (hi - lo < 2 * MEDIAN_OVERLAP_M + 0.01) continue;
    const at = (tt: number): [number, number] => { const k = (tt - ta) / (tb - ta); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]; };
    const c0 = at(lo), c1 = at(hi);
    // Зазор: край i по ту сторону края j, что и ось i. Налегание на концах не повод пропустить: края, сдвинутые к
    // середине (trimCarriageways), ломаются на узлах каждого своего пути и между ними — щёлки («расчёска»)
    const axis = mid([[(ri[0][0] + ri[3][0]) / 2, (ri[0][1] + ri[3][1]) / 2], [(ri[1][0] + ri[2][0]) / 2, (ri[1][1] + ri[2][1]) / 2]]);
    const side = Math.sign(n(axis)), g0 = n(c0) * side, g1 = n(c1) * side;
    if (Math.max(g0, g1) > MEDIAN_MAX_M) continue;
    const pr = (c: [number, number]): [number, number] => { const tt = t(c); return [p[0] + ux * tt, p[1] + uy * tt]; };
    // Заходит на обе ленты на MEDIAN_OVERLAP_M: стык встык давал вырожденные щели в объединении («расчёска»)
    const ox = side * uy * MEDIAN_OVERLAP_M, oy = -side * ux * MEDIAN_OVERLAP_M;
    const inI = (c: [number, number]): [number, number] => [c[0] + ox, c[1] + oy], inJ = (c: [number, number]): [number, number] => [c[0] - ox, c[1] - oy];
    out.push([inI(c0), inI(c1), inJ(pr(c1)), inJ(pr(c0))]);
  }
  return out;
}

/**
 * Сколько метров ломаной p идёт рядом с ломаной q: отрезки почти параллельны, середина отрезка p — не дальше
 * tol от отрезка q (по перпендикуляру) и проецируется на него.
 */
export function sideBySide(p: [number, number][], q: [number, number][], tol: number): number {
  let total = 0;
  for (let k = 1; k < p.length; k++) {
    const [ax, ay] = p[k - 1], [bx, by] = p[k];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.1) continue;
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    for (let m = 1; m < q.length; m++) {
      const [cx, cy] = q[m - 1], [dx, dy] = q[m];
      const lq = Math.hypot(dx - cx, dy - cy);
      if (lq < 0.1) continue;
      const ux = (dx - cx) / lq, uy = (dy - cy) / lq;
      if (Math.abs(((bx - ax) * ux + (by - ay) * uy) / l) < SIDE_BY_SIDE_COS) continue;
      const t = (mx - cx) * ux + (my - cy) * uy;
      if (t < 0 || t > lq) continue;
      if (Math.abs((mx - cx) * uy - (my - cy) * ux) > tol) continue;
      total += l;
      break;
    }
  }
  return total;
}

/** Расстояние между отрезками pq и rs. */
function segmentDistance(p: [number, number], q: [number, number], r: [number, number], t: [number, number]): number {
  if (segmentsCross(p, q, r, t)) return 0;
  const toSeg = ([x, y]: [number, number], [ax, ay]: [number, number], [bx, by]: [number, number]) => {
    const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey || 1e-12;
    const u = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l2));
    return Math.hypot(ax + ex * u - x, ay + ey * u - y);
  };
  return Math.min(toSeg(p, r, t), toSeg(q, r, t), toSeg(r, p, q), toSeg(t, p, q));
}

function segmentsCross([ax, ay]: [number, number], [bx, by]: [number, number], [cx, cy]: [number, number], [dx, dy]: [number, number]): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export interface RoadMeshData {
  /** Непрозрачное: xyz и rgb на вершину, треугольники без индексов; ways — индекс пути на треугольник (для клика). */
  solid: RoadPart;
  /** Полупрозрачное (тоннели, выемки). */
  glass: RoadPart;
  /** Дороги на земле (слой дорог): плоские ленты, без теней и рёбер. */
  ground: RoadPart;
  /**
   * Коридоры для выравнивания рельефа (слой дорог на рельефе): по 7 чисел на отрезок — x1, y1, z1, x2, y2, z2
   * (локальные м, z — отметка профиля), полуширина. Мосты и тоннели — без коридора.
   */
  corridors: Float32Array;
  /** Треугольники площадей покрытия для выравнивания рельефа: x, y, z по три вершины (локальные м, z — отметка). */
  areaTris: Float32Array;
  /**
   * Оси путей под покрытием на земле: по 9 чисел на отрезок — x1, y1, z1, x2, y2, z2 (локальные м, z — верх покрытия),
   * номер пути, материал (0 — проезжая часть, 1 — дорожки), полуширина. Клик по покрытию выбирает ближайшую ось, выделенный путь — подсветка оси.
   */
  axes: Float32Array;
  /** Оси участков, поднятых или опущенных относительно земли: ax, ay, bx, by (локальные м). */
  labelSegments?: Float32Array;
  /** Отладочные данные (панель отладки дорог, только dev): есть, если сборку просили с debug. */
  debug?: RoadDebugData;
  /** Рёбра полотна (solid) для LineSegments: пары вершин xyz (см. deckEdges) — считаются в воркере. */
  edges?: Float32Array;
  /** Сколько путей нарисовано. */
  ways: number;
  /** Полосы поднятого полотна для вырубки деревьев: по 5 чисел — ax, ay, bx, by (локальные м), полуширина. */
  cuts: number[];
}

/** Отладка дорог. Координаты — локальные м, z — отметка (как у полотна). */
export interface RoadDebugData {
  /** По 10 чисел на отрезок графа: x1, y1, z1, x2, y2, z2, путь, нарисован объёмом (1/0), высота над землёй у концов. */
  lines: Float32Array;
  /** Сырая лента отрезка (до разбивки): 4 угла xyz — слева у a, слева у b, справа у b, справа у a. Порядок — как у lines. */
  ribbons: Float32Array;
  /** Оси опор: по 5 чисел — x, y, низ, верх, путь. */
  piers: Float32Array;
  /**
   * Объединённые ленты: накладывающиеся ленты одного полотна (на земле — одного материала, поднятые — одной группы
   * мостов, одного вида пути) слиты в один многоугольник. Контуры: по 9 чисел на отрезок — x1, y1, z1, x2, y2, z2,
   * высота концов над землёй и вид пути (номер в ROAD_LINE_KINDS).
   */
  merged: Float32Array;
  /** Заливка объединённых лент: по 13 чисел на треугольник — 3 вершины xyz, их высоты над землёй и вид пути. */
  mergedTris: Float32Array;
  /** Рёбра между гранями объединённых лент (переломы поверхности): формат как у merged. */
  mergedSeams?: Float32Array;
  /** Высота пути по bridgeHeights (NaN — на земле) и номер полотна (группы слитых мостов). */
  wayHeight: Float32Array;
  group: Int32Array;
}

export interface RoadPart { positions: Float32Array; colors: Float32Array; ways: Int32Array; normals?: Float32Array }

/** Нормали граней на вершины (как computeVertexNormals у неиндексированной сетки). */
function faceNormals(p: Float32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t + 8 < p.length; t += 9) {
    const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2], vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = t; k < t + 9; k += 3) { n[k] = nx; n[k + 1] = ny; n[k + 2] = nz; }
  }
  return n;
}

/** Рёбра полотна: изломы круче этого угла, град. */
const EDGE_ANGLE = 30;
/**
 * Рёбра полотна: изломы круче EDGE_ANGLE и края вертикальных граней. Края горизонтальных граней (верх полотна) — нет:
 * верх собран из кусков (мост, подход, вставка между лентами) без общих вершин, и их стыки шли швами поперёк дороги.
 */
function deckEdges(p: Float32Array): Float32Array {
  // Вершина — номер точки на сетке 2 см (числовые ключи: строки на сотнях тысяч вершин были основной ценой)
  const xyId = new Map<number, number>(), vId = new Map<number, number>();
  const key = (i: number) => {
    const xy = (Math.round(p[i] * 50) + 2 ** 22) * 2 ** 23 + Math.round(p[i + 1] * 50) + 2 ** 22;
    let a = xyId.get(xy);
    if (a === undefined) xyId.set(xy, a = xyId.size);
    const k = a * 2 ** 20 + Math.round(p[i + 2] * 50) + 2 ** 19;
    let v = vId.get(k);
    if (v === undefined) vId.set(k, v = vId.size);
    return v;
  };
  const faces = new Map<number, { a: number; b: number; n: number[][] }>();
  for (let t = 0; t + 8 < p.length; t += 9) {
    const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2], vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) continue;
    nx /= l; ny /= l; nz /= l;
    const ks = [key(t), key(t + 3), key(t + 6)];
    for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) {
      const ki = ks[i], kj = ks[j], k = ki < kj ? ki * 2 ** 26 + kj : kj * 2 ** 26 + ki;
      const f = faces.get(k);
      if (f) f.n.push([nx, ny, nz]); else faces.set(k, { a: t + i * 3, b: t + j * 3, n: [[nx, ny, nz]] });
    }
  }
  const cos = Math.cos(EDGE_ANGLE * Math.PI / 180), out: number[] = [];
  for (const { a, b, n } of faces.values()) {
    // Грани по обе стороны DoubleSide-сетки бывают закручены по-разному: угол — без знака нормали
    const crease = n.length > 1 && n.some((x, i) => n.slice(i + 1).some((y) => Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) < cos));
    const openSide = n.length === 1 && Math.abs(n[0][2]) < 0.9;
    if (crease || openSide) out.push(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2]);
  }
  return Float32Array.from(out);
}

/** Нормали и рёбра полотна — тяжёлое для главного потока (сотни мс на большой сети): считаются там же, где сетка. */
export function finishRoadMesh(d: RoadMeshData): RoadMeshData {
  for (const part of [d.solid, d.glass, d.ground]) part.normals = faceNormals(part.positions);
  d.edges = deckEdges(d.solid.positions);
  return d;
}

/**
 * Часть сборки внутри ячейки [x0, x1) × [y0, y1) (локальные м): треугольники — по центру, отрезки — по середине.
 * Ячейку собирают с запасом вокруг (соседние пути влияют на профиль) — так соседние ячейки стыкуются без щелей
 * и наложений: каждый треугольник достаётся ровно одной. Отладочные данные не режутся (ячейки без отладки).
 */
export function clipRoadMesh(d: RoadMeshData, [x0, y0, x1, y1]: [number, number, number, number]): RoadMeshData {
  const inside = (x: number, y: number) => x >= x0 && x < x1 && y >= y0 && y < y1;
  const part = (p: RoadPart): RoadPart => {
    const P = p.positions, keep: number[] = [];
    for (let t = 0; t < P.length / 9; t++) {
      const i = t * 9;
      if (inside((P[i] + P[i + 3] + P[i + 6]) / 3, (P[i + 1] + P[i + 4] + P[i + 7]) / 3)) keep.push(t);
    }
    const take = (a: Float32Array) => { const o = new Float32Array(keep.length * 9); keep.forEach((t, k) => o.set(a.subarray(t * 9, t * 9 + 9), k * 9)); return o; };
    return { positions: take(P), colors: take(p.colors), normals: p.normals && take(p.normals), ways: Int32Array.from(keep, (t) => p.ways[t]) };
  };
  /** Отсечение по коробке ячейки: точки [x, y, z, h], z и h — линейно. */
  type P4 = number[];
  const lerp = (a: P4, b: P4, t: number) => a.map((v, k) => v + (b[k] - v) * t);
  const planes: [number, number, number][] = [[0, 1, x0], [0, -1, -x1], [1, 1, y0], [1, -1, -y1]];
  const clipPoly = (pts: P4[]) => {
    let cur = pts;
    for (const [ax, sg, lim] of planes) {
      const out: P4[] = [], f = (q: P4) => sg * q[ax] - lim;
      cur.forEach((a, i) => {
        const b = cur[(i + 1) % cur.length], fa = f(a), fb = f(b);
        if (fa >= 0) out.push(a);
        if ((fa >= 0) !== (fb >= 0)) out.push(lerp(a, b, fa / (fa - fb)));
      });
      cur = out;
      if (cur.length < 3) return [];
    }
    return cur;
  };
  const clipSeg = (a: P4, b: P4): [P4, P4] | undefined => {
    let t0 = 0, t1 = 1;
    for (const [ax, sg, lim] of planes) {
      const fa = sg * a[ax] - lim, fb = sg * b[ax] - lim;
      if (fa < 0 && fb < 0) return undefined;
      if (fa < 0) t0 = Math.max(t0, fa / (fa - fb));
      else if (fb < 0) t1 = Math.min(t1, fa / (fa - fb));
    }
    return t0 < t1 ? [lerp(a, b, t0), lerp(a, b, t1)] : undefined;
  };
  /** Отрезки по stride чисел: середина — из (ax, ay) со смещения 0 и (bx, by) со смещения b. */
  const segs = (a: ArrayLike<number>, stride: number, b: number) => {
    const out: number[] = [];
    for (let i = 0; i + stride <= a.length; i += stride) {
      if (!inside((a[i] + a[i + b]) / 2, (a[i + 1] + a[i + b + 1]) / 2)) continue;
      for (let k = 0; k < stride; k++) out.push(a[i + k]);
    }
    return out;
  };
  const tris: number[] = [], T = d.areaTris;
  for (let i = 0; i + 9 <= T.length; i += 9) if (inside((T[i] + T[i + 3] + T[i + 6]) / 3, (T[i + 1] + T[i + 4] + T[i + 7]) / 3)) for (let k = 0; k < 9; k++) tris.push(T[i + k]);
  return {
    solid: part(d.solid), glass: part(d.glass), ground: part(d.ground),
    corridors: Float32Array.from(segs(d.corridors, 7, 3)), areaTris: Float32Array.from(tris), axes: Float32Array.from(segs(d.axes, 9, 3)),
    labelSegments: d.labelSegments && Float32Array.from(segs(d.labelSegments, 4, 2)),
    edges: d.edges && Float32Array.from(segs(d.edges, 6, 3)), ways: d.ways, cuts: segs(d.cuts, 5, 2),
    debug: d.debug && clipDebug(d.debug),
  };
  /** Отладка: отрезки (и их сырые ленты, в том же порядке) — по середине, опоры — по месту; высоты путей — как есть. */
  function clipDebug(g: RoadDebugData): RoadDebugData {
    const L = g.lines, R = g.ribbons, lines: number[] = [], ribbons: number[] = [], piers: number[] = [];
    for (let e = 0; e < L.length / 10; e++) {
      const i = e * 10;
      if (!inside((L[i] + L[i + 3]) / 2, (L[i + 1] + L[i + 4]) / 2)) continue;
      for (let k = 0; k < 10; k++) lines.push(L[i + k]);
      for (let k = 0; k < 12; k++) ribbons.push(R[e * 12 + k]);
    }
    const P = g.piers;
    for (let i = 0; i + 5 <= P.length; i += 5) if (inside(P[i], P[i + 1])) for (let k = 0; k < 5; k++) piers.push(P[i + k]);
    // Объединённые ленты — точно по границе ячейки: соседние ячейки триангулируют общий многоугольник каждая по-своему,
    // и отбор по центру треугольника давал у границы налегания и щели
    const merged: number[] = [], mergedTris: number[] = [], MS = g.merged ?? [], MT = g.mergedTris ?? [];
    for (let i = 0; i + 9 <= MS.length; i += 9) {
      const c = clipSeg([MS[i], MS[i + 1], MS[i + 2], MS[i + 6]], [MS[i + 3], MS[i + 4], MS[i + 5], MS[i + 7]]);
      if (c) merged.push(c[0][0], c[0][1], c[0][2], c[1][0], c[1][1], c[1][2], c[0][3], c[1][3], MS[i + 8]);
    }
    const seams: number[] = [], SS = g.mergedSeams ?? [];
    for (let i = 0; i + 9 <= SS.length; i += 9) {
      const c = clipSeg([SS[i], SS[i + 1], SS[i + 2], SS[i + 6]], [SS[i + 3], SS[i + 4], SS[i + 5], SS[i + 7]]);
      if (c) seams.push(c[0][0], c[0][1], c[0][2], c[1][0], c[1][1], c[1][2], c[0][3], c[1][3], SS[i + 8]);
    }
    for (let i = 0; i + 13 <= MT.length; i += 13) {
      const poly = clipPoly([0, 1, 2].map((k) => [MT[i + k * 3], MT[i + k * 3 + 1], MT[i + k * 3 + 2], MT[i + 9 + k]]));
      for (let k = 1; k + 1 < poly.length; k++) {
        const t = [poly[0], poly[k], poly[k + 1]];
        for (const q of t) mergedTris.push(q[0], q[1], q[2]);
        for (const q of t) mergedTris.push(q[3]);
        mergedTris.push(MT[i + 12]);
      }
    }
    return { lines: Float32Array.from(lines), ribbons: Float32Array.from(ribbons), piers: Float32Array.from(piers), merged: Float32Array.from(merged), mergedTris: Float32Array.from(mergedTris), mergedSeams: Float32Array.from(seams), wayHeight: g.wayHeight, group: g.group };
  }
}

type Rgb = [number, number, number];
const hex = (h: number): Rgb => [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
const ASPHALT = hex(0x6f7378);
/** Балласт рельсового пути. */
const BALLAST = hex(0x8c8378);
/** Рельсы. */
const RAIL = hex(0x4a4642);
const RAIL_H_M = 0.15;
/** Высота балластной призмы рельсового пути на земле, м (откосы — SLOPE_RUN). */
const RAIL_BALLAST_H_M = 0.35;
/** Запас вокруг объёмного полотна, на который из площадей покрытия вырезается след, м. */
const AREA_CUT_MARGIN_M = 0.3;
const PATH_TOP = hex(0xb9a98f);
const CONCRETE = hex(0xcfcac0);
const PARAPET = hex(0xe4e0d8);
const EMBANKMENT = hex(0xb7b2a6);
/** Embankment faces in the immutable mesh palette, before selection recolors them. */
export function isEmbankmentFace(colors: Float32Array, triangle: number): boolean {
  const i = triangle * 9;
  return EMBANKMENT.every((channel, c) => Math.fround(channel) === colors[i + c]);
}
export function isRailFace(colors: Float32Array, triangle: number): boolean {
  const i = triangle * 9;
  return RAIL.every((channel, c) => Math.fround(channel) === colors[i + c]);
}
export function isParapetFace(colors: Float32Array, triangle: number): boolean {
  const i = triangle * 9;
  return PARAPET.every((channel, c) => Math.fround(channel) === colors[i + c]);
}

export function isDeckSurfaceFace(colors: Float32Array, triangle: number): boolean {
  const i = triangle * 9;
  return [ASPHALT, BALLAST, PATH_TOP, RAIL].some(rgb => rgb.every((channel, c) => Math.fround(channel) === colors[i + c]));
}
const TUNNEL = hex(0x3f73c4);

/** Материалы покрытия: метки кусков разбивки и треугольников покрытия (выше номеров путей). */
export const MAT_ROAD = 2_000_000_000, MAT_PATH = 2_000_000_001;
const PATHS = new Set(['footway', 'cycleway', 'path', 'steps', 'pedestrian', 'bridleway', 'track']);

/** Render-only priority among overlapping indoor surfaces. */
export function indoorPavementClass(tags: Record<string, string>): number {
  if (isTunnel(tags) || isRailTags(tags)) return 0;
  if (isBridge(tags) ? parseLevels(tags.level).length === 0 : !isIndoorRoad(tags)) return 0;
  return PATHS.has(tags.highway) || tags.highway === 'corridor' ? 1 : 2;
}

/** Ширина проезжей части, м: width, иначе lanes × 3.5, иначе по классу дороги. */
export function roadWidth(tags: Record<string, string>): number {
  const w = looseLength(tags.width);
  if (Number.isFinite(w) && w > 0.5 && w < 80) return w;
  const lanes = Number.parseFloat(tags.lanes ?? '');
  if (Number.isFinite(lanes) && lanes > 0 && lanes < 20) return lanes * 3.5 + 1;
  if (isRailTags(tags)) return tags.railway === 'tram' || tags.railway === 'funicular' || tags.railway === 'miniature' ? 3 : 4.5;
  const h = tags.highway ?? '';
  if (h === 'motorway' || h === 'trunk') return 11;
  if (h === 'primary') return 9;
  if (h === 'secondary') return 8;
  if (h === 'tertiary') return 7;
  if (h.endsWith('_link')) return 5;
  if (h === 'service' || h === 'track') return 4;
  if (PATHS.has(h)) return 2.5;
  return 6;
}

interface Edge { a: number; b: number; way: number }

/** toLocal — lon/lat в метры сцены (x — восток, y — север). */
/** Здание под возможным мостом: внешние кольца следа и высоты (низ, верх), м. */
export interface Obstacle {
  rings: LonLat[][]; holes?: LonLat[][]; min: number; top: number;
  /** Явный layer здания: порядок относительно пути, а не физическая высота. */
  layer?: number;
  /** Открытая кровля, а не тело здания/моста. min — низ кровли. */
  roof?: boolean;
  /** false: высота кровли лишь запасное значение рендера, не ограничение из тегов. */
  heightKnown?: boolean;
  /** Floor elevations in the containing building, and the rendered flat top of this part. */
  floors?: Record<number, number>;
  floorOnly?: boolean;
  surface?: number;
}

/**
 * Отметки рельефа на регулярной сетке в метрах сцены (x — восток, y — север): узел (i, j) — (x0 + i·step, y0 + j·step),
 * h[j·nx + i]. Собирается в главном потоке (там тайлы DEM), в воркере — билинейная выборка.
 */
export interface TerrainGrid { x0: number; y0: number; step: number; nx: number; ny: number; h: Float32Array }

export function terrainAt(g: TerrainGrid, x: number, y: number): number {
  const fx = Math.min(g.nx - 1, Math.max(0, (x - g.x0) / g.step)), fy = Math.min(g.ny - 1, Math.max(0, (y - g.y0) / g.step));
  const i0 = Math.min(g.nx - 2, Math.floor(fx)), j0 = Math.min(g.ny - 2, Math.floor(fy));
  if (i0 < 0 || j0 < 0) return g.h[0] ?? 0;
  const tx = fx - i0, ty = fy - j0, h = g.h, nx = g.nx;
  const a = h[j0 * nx + i0] * (1 - tx) + h[j0 * nx + i0 + 1] * tx, b = h[(j0 + 1) * nx + i0] * (1 - tx) + h[(j0 + 1) * nx + i0 + 1] * tx;
  return a * (1 - ty) + b * ty;
}

/**
 * Продольный профиль: длина выравнивания, м (на ней неровности рельефа сглаживаются), и наибольший уклон по классу.
 * Магистрали — длинные и пологие, проезды и дорожки повторяют рельеф ближе.
 */
function profileOf(tags: Record<string, string>): { reach: number; grade: number } {
  if (isRailTags(tags)) return { reach: 80, grade: 0.04 };
  const h = (tags.highway ?? '').replace(/_link$/, '');
  if (h === 'steps') return { reach: 2, grade: Infinity };
  if (h === 'motorway' || h === 'trunk') return { reach: 80, grade: 0.06 };
  if (h === 'primary' || h === 'secondary') return { reach: 50, grade: 0.08 };
  if (h === 'tertiary' || h === 'unclassified' || h === 'residential' || h === 'living_street') return { reach: 30, grade: 0.12 };
  if (h === 'service' || h === 'track') return { reach: 15, grade: 0.18 };
  if (PATHS.has(h)) return { reach: 8, grade: 0.25 };
  return { reach: 25, grade: 0.12 };
}
/** Отладочный цвет владельца куска: стабильный по номеру, площади — холоднее, пути — теплее. */
const PROFILE_ITERATIONS = 150;
/** Разбивка: шаг дробления краёв кусков, м; швы — грань, если кусок выше соседа больше чем на это, м; щуп соседа, м. */
const PIECE_STEP_M = 4;
const SEAM_MIN_M = 0.04;
const SEAM_PROBE_M = 0.1;
/** Единый поперечник: наибольший зазор между краями параллельных лент, м, и сила связи поперёк (продольная — ~1). */
const CROSS_GAP_M = 8;
const CROSS_LINK = 25;
const GRADE_PASSES = 30;

/** Дорога на земле чуть над ней, м: пешеходные ниже проезжих — на пересечении сверху проезжая часть. */
const GROUND_ROAD_Z = 0.08;
const TRAM_RAIL_CLEARANCE_M = 0.06;
const GROUND_PATH_Z = 0.05;
const INDOOR_ROAD_Z = 0.012;
/** Сторон многоугольника заплатки на перекрёстке. */
const JUNCTION_SIDES = 12;
/** Точек на дуге скругления угла перекрёстка (разбивка поверхности). */
/** Запас под скругление угла идёт вдоль дороги, пока она почти прямая (до излома больше ~4°: за ним бордюр уходит
 * в сторону, касательная по прямой ложилась мимо него ступенькой; у излома — своё скругление). */
const STRAIGHT_COS = Math.cos((4 * Math.PI) / 180);
/** …и пока узлы не отходят от прямой участка дальше этого, м: малый излом на десятке метров — уже ступенька бордюра. */
const STRAIGHT_OFF_M = 0.1;
const JUNCTION_ARC_STEPS = 4;
/** Щель между параллельными лентами шире этого, м, — не заливаем (газон, разделительная полоса). */
const FILL_GAP_M = 3;
/** Бордюр между дорогой и тротуаром без разметки, м, и радиус действия узла kerb=* на переходе, м. */
const DEFAULT_KERB_M = 0.15;
const KERB_NODE_REACH_M = 4;
/** Грань бордюра (светлый бетон). */
const KERB = hex(0xbdb8ae);
/** Площади покрытия: над рельефом (или основанием дороги рядом), м, и цвет. Контур проезжей части — над лентами. */
const AREA_STYLE: Record<Exclude<RoadAreaKind, 'island' | 'verge' | 'kerb' | 'divider' | 'kerb_point'>, { z: number; colour: number }> = {
  carriageway: { z: 0.1, colour: 0x6f7378 },
  pedestrian: { z: 0.04, colour: 0xb9a98f },
  parking: { z: 0.03, colour: 0x6f7378 },
  platform: { z: 0.25, colour: 0xb9a98f },
  aeroway: { z: 0.03, colour: 0x7a7e83 },
};
/** Боковые стенки платформ (темнее верха). */
const PLATFORM_SIDE = 0x9a8c76;
/** Вершина площади ближе этого к краю ленты дороги берёт отметку её основания, м (иначе — рельеф под собой). */
const AREA_SNAP_M = 6;

/**
 * obstacles — здания и кровли: layer задаёт порядок над/под, высоты — габарит прохода. ground — и дороги на земле (слой дорог):
 * плоские ленты по ширине (width → lanes → класс), стыки в узлах — miter, на перекрёстках — заплатка.
 */
/** Числовой ключ клетки сетки (строки «x,y» на сотнях тысяч поисков были заметной долей сборки). */
const gk = (gx: number, gy: number) => gx * 1_000_003 + gy;
/** Время стадий последней сборки (в воркере — для замеров), мс. */
export const roadStages: Record<string, number> = {};
let stageName = '', stageAt = 0;
/** Добавить к стадии name время с t (вложенный замер внутри стадии). */
const addStage = (name: string, t: number) => { roadStages[name] = (roadStages[name] ?? 0) + performance.now() - t; };
function roadStage(next: string) {
  const t = performance.now();
  if (stageName) roadStages[stageName] = Math.round((roadStages[stageName] ?? 0) + t - stageAt);
  stageName = next; stageAt = t;
  // Отладка зависаний: этап виден снаружи (воркер с globalThis.onRoadStage — см. roadHungJob в roads-layer)
  (globalThis as { onRoadStage?: (s: string) => void }).onRoadStage?.(next);
}
/** Путь с уклоном (incline=up/down/число, не no/0) — возможная связка между уровнями. */
function inclined(tags: Record<string, string>): boolean {
  const v = tags.incline;
  return !!v && v !== 'no' && !/^[+-]?0(\.0*)?\s*(%|°)?$/.test(v);
}

/**
 * «Тоннель» без layer, проходящий под мостом (дорожка под путепроводом), — на земле: tunnel=yes там значит «под
 * мостом», а не «под землёй» (по умолчанию тоннель без layer — уровень −1). Только для сборки: копия тегов с
 * tunnel=covered (на земле), сами пути не меняются.
 */
function groundUnderBridges(ways: RoadWay[], toLocal: (p: LonLat) => [number, number]): RoadWay[] {
  const loose = (t: Record<string, string>) => isTunnel(t) && !isBridge(t) && !Number.isFinite(Number.parseFloat(t.layer ?? ''))
    && !t.level && t.location !== 'underground' && !isIndoorRoad(t);
  const cand = ways.map((w, i) => (loose(w.tags) ? i : -1)).filter((i) => i >= 0);
  if (!cand.length) return ways;
  const above = ways.map((w, i) => (roadLevel(w.tags) > 0 || isBridge(w.tags) ? i : -1)).filter((i) => i >= 0);
  if (!above.length) return ways;
  const pts = new Map<number, [number, number][]>();
  const at = (i: number) => { let p = pts.get(i); if (!p) pts.set(i, p = ways[i].coords.map(toLocal)); return p; };
  const out = ways.slice();
  for (const i of cand) {
    const p = at(i), own = new Set(ways[i].nodes);
    const under = above.some((j) => {
      const q = at(j), nj = ways[j].nodes;
      for (let k = 1; k < p.length; k++) {
        for (let m = 1; m < q.length; m++) {
          if (own.has(nj[m - 1]) || own.has(nj[m])) continue;
          if (segmentsCross(p[k - 1], p[k], q[m - 1], q[m])) return true;
        }
      }
      return false;
    });
    if (under) out[i] = { ...ways[i], tags: { ...ways[i].tags, tunnel: 'covered' } };
  }
  return out;
}

/** Путь на нескольких уровнях, один из которых — земля (level=-1;0): въезд, пандус между уровнем и землёй. */
function groundLevelRange(tags: Record<string, string>): boolean {
  const ls = (tags.level ?? '').split(';').map((x) => Number.parseFloat(x));
  return ls.length > 1 && ls.includes(0);
}

export function buildRoadMesh(ways: RoadWay[], toLocal: (p: LonLat) => [number, number], obstacles: Obstacle[] = [], ground = false, terrain?: TerrainGrid, areas: RoadArea[] = [], partitionMode = 0, debug = false): RoadMeshData {
  /** Разбивка поверхности: 0 — нет, 1 — настоящие цвета, 2 — цвет по владельцу (отладка). */
  for (const k in roadStages) delete roadStages[k];
  roadStage('граф');
  ways = groundUnderBridges(ways, toLocal);
  const partitionDebug = partitionMode > 0;
  // --- Граф: узлы OSM общие для путей, промежуточные точки сгущения — свои у каждого отрезка
  const xs: number[] = [], ys: number[] = [];
  const vertexOf = new Map<number, number>();
  const addVertex = (x: number, y: number) => { xs.push(x); ys.push(y); return xs.length - 1; };
  const edges: Edge[] = [];
  const { heights: wayHeight, group } = bridgeHeights(ways, toLocal);
  const floorByGroup = new Map<number, number>();
  ways.forEach((w, i) => { const floor = roadFloor(w.tags); if (floor !== undefined) floorByGroup.set(group[i], Math.max(floorByGroup.get(group[i]) ?? 0, floor)); });
  // Лифт (узел highway=elevator) соединяет уровни, как лестничный марш, но вертикально: у каждого уровня в нём своя
  // вершина (дорожка на земле не тянется пандусом к тоннелю), а между ними — вертикальное ребро (в отладке)
  const elevatorVertex = new Map<string, number>(), elevatorShafts = new Map<number, Set<number>>();
  // The landing reaches beyond a connected carriageway edge, rather than
  // starting the stair flight inside the road's half width.
  const roadsAt = new Map<number, RoadWay[]>();
  for (const w of ways) if (!PATHS.has(w.tags.highway) && !isRailTags(w.tags)) {
    for (const node of w.nodes) { const list = roadsAt.get(node); if (list) list.push(w); else roadsAt.set(node, [w]); }
  }
  const stairLandings = ways.map(w => [true, false].map(start => {
    if (w.tags.highway !== 'steps' || w.coords.length < 2) return STEPS_LANDING_M;
    const k = start ? 0 : w.coords.length - 1, near = start ? 1 : k - 1;
    const p = toLocal(w.coords[k]), q = toLocal(w.coords[near]);
    const dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx, dy) || 1;
    let landing = STEPS_LANDING_M;
    for (const road of roadsAt.get(w.nodes[k]) ?? []) {
      const i = road.nodes.indexOf(w.nodes[k]);
      for (const j of [i - 1, i + 1]) {
        if (!road.coords[j]) continue;
        const r = toLocal(road.coords[j]), rx = r[0] - p[0], ry = r[1] - p[1];
        const sine = Math.abs(dx * ry - dy * rx) / (length * (Math.hypot(rx, ry) || 1));
        landing = Math.max(landing, roadWidth(road.tags) / 2 / Math.max(.3, sine) + STEPS_LANDING_M);
      }
    }
    return landing;
  }));

  ways.forEach((w, wi) => {
    const ids = w.nodes.map((n, k) => {
      if (w.elevators?.includes(n)) {
        const key = `${n}:${wayHeight[wi] ?? 0}`;
        let v = elevatorVertex.get(key);
        if (v === undefined) { const [x, y] = toLocal(w.coords[k]); elevatorVertex.set(key, v = addVertex(x, y)); if (!vertexOf.has(n)) vertexOf.set(n, v); }
        const shaft = elevatorShafts.get(n); if (shaft) shaft.add(v); else elevatorShafts.set(n, new Set([v]));
        return v;
      }
      // Общий OSM-узел — физическое соединение, даже при разных level/layer путей.
      // Разные отметки в одной точке допустимы только для лифта (ветка выше).
      let v = vertexOf.get(n);
      if (v === undefined) { const [x, y] = toLocal(w.coords[k]); vertexOf.set(n, v = addVertex(x, y)); }
      return v;
    });
    for (let k = 1; k < ids.length; k++) {
      const a = ids[k - 1], b = ids[k];
      if (a === b) continue;
      const len = Math.hypot(xs[b] - xs[a], ys[b] - ys[a]);
      // Мост — хотя бы с точкой посередине: короткому без пересечений есть где подняться горбом
      const steps = Math.max(w.tags.highway === 'steps' ? 3 : isBridge(w.tags) ? 2 : 1, Math.ceil(len / DENSIFY_M));
      const ts: number[] = [];
      for (let s = 1; s < steps; s++) ts.push(s / steps);
      // Лестница — с узлами на краях площадок (STEPS_LANDING_M от концов марша)
      if (w.tags.highway === 'steps' && len > 3 * STEPS_LANDING_M) {
        if (k === 1 && stairLandings[wi][0] < len) ts.push(stairLandings[wi][0] / len);
        if (k === ids.length - 1 && stairLandings[wi][1] < len) ts.push(1 - stairLandings[wi][1] / len);
        ts.sort((x, y) => x - y);
        for (let i = ts.length - 1; i > 0; i--) if ((ts[i] - ts[i - 1]) * len < 1e-6) ts.splice(ts[i] === stairLandings[wi][0] / len || ts[i] === 1 - stairLandings[wi][1] / len ? i - 1 : i, 1);
      }
      let prev = a;
      for (const t of ts) {
        const v = addVertex(xs[a] + (xs[b] - xs[a]) * t, ys[a] + (ys[b] - ys[a]) * t);
        edges.push({ a: prev, b: v, way: wi });
        prev = v;
      }
      edges.push({ a: prev, b, way: wi });
    }
  });
  roadStage('поперечники и рельеф');
  const n = xs.length;
  const other0 = (e: Edge, v: number) => (e.a === v ? e.b : e.a);
  const len0 = (e: Edge) => Math.hypot(xs[e.b] - xs[e.a], ys[e.b] - ys[e.a]);
  // --- Профиль по рельефу (отметка «основания» в каждой вершине; height выше — над ним). Вершина тянется к рельефу
  // под собой и к соседям (мембрана: на длине reach неровности сглаживаются), затем уклон отрезка ограничивается.
  // Мосты и тоннели рельеф под собой не берут — пролёт между концами. Считается до высот мостов: просвет над нижним
  // путём и над зданием — в отметках над морем (основание моста над долиной и дороги в ней разные)
  const base = new Float64Array(n);
  /** Полосы рельефа между параллельными лентами (единый поперечник): треугольники x, y, z — выравниваются по профилю. */
  const bandTris: number[] = [];
  /** Пары параллельных лент: отрезок ei и сосед f по стороне side (0 — слева), проекции концов ei на f (ta, tb). */
  const bandPairs: { ei: number; f: number; side: number; ta: number; tb: number }[] = [];
  const span = edges.map((e) => { const tg = ways[e.way].tags; return isBridge(tg) || isTunnel(tg); });
  // Единый поперечник: параллельные пути рядом (встречные проезжие части, тротуары, велодорожки одного layer) —
  // вершина связана с точкой напротив на соседнем пути по каждую сторону; связь сильнее продольной, и полосы
  // поперёк получают общую отметку (без ступенек между проезжей частью и тротуаром)
  const wOf = ways.map((w) => roadWidth(w.tags));
  const lvl = ways.map((w) => roadLevel(w.tags));
  const LCELL = 20;
  const cellKey = (gx: number, gy: number) => gx * 1_000_003 + gy;
  const lgrid = new Map<number, number[]>();
  edges.forEach((e, ei) => {
    if (span[ei] || isRailTags(ways[e.way].tags)) return;
    const x0 = Math.floor(Math.min(xs[e.a], xs[e.b]) / LCELL), x1 = Math.floor(Math.max(xs[e.a], xs[e.b]) / LCELL);
    const y0 = Math.floor(Math.min(ys[e.a], ys[e.b]) / LCELL), y1 = Math.floor(Math.max(ys[e.a], ys[e.b]) / LCELL);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) { const k = cellKey(gx, gy); const l = lgrid.get(k); if (l) l.push(ei); else lgrid.set(k, [ei]); }
  });
  /** Связь конца end (0 — a, 1 — b) отрезка ei по стороне side: отрезок соседа (−1 — нет) и точка t на нём. */
  const slot = (ei: number, end: number, side: number) => (ei * 2 + end) * 2 + side;
  const linkF = new Int32Array(edges.length * 4).fill(-1), linkT = new Float32Array(edges.length * 4), linkD = new Float32Array(edges.length * 4);
  const seenAt = new Int32Array(edges.length).fill(-1);
  let stamp = 0;
  edges.forEach((e, ei) => {
    if (span[ei] || isRailTags(ways[e.way].tags)) return;
    const l = len0(e);
    if (l < 0.5) return;
    const ux = (xs[e.b] - xs[e.a]) / l, uy = (ys[e.b] - ys[e.a]) / l;
    for (let end = 0; end < 2; end++) {
      const v = end ? e.b : e.a;
      const gx = Math.floor(xs[v] / LCELL), gy = Math.floor(ys[v] / LCELL);
      stamp++;
      for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const fj of lgrid.get(cellKey(gx + ax, gy + ay)) ?? []) {
        if (seenAt[fj] === stamp) continue;
        seenAt[fj] = stamp;
        const f = edges[fj];
        if (f.way === e.way || f.a === v || f.b === v || lvl[f.way] !== lvl[e.way]) continue;
        const lf = len0(f);
        if (lf < 0.5) continue;
        const vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
        if (Math.abs(ux * vx + uy * vy) < SIDE_BY_SIDE_COS) continue;
        const tt = ((xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy) / lf;
        if (tt < 0 || tt > 1) continue;
        const d = (xs[f.a] + vx * lf * tt - xs[v]) * -uy + (ys[f.a] + vy * lf * tt - ys[v]) * ux;
        const ad = Math.abs(d);
        if (ad < 0.5 || ad - (wOf[e.way] + wOf[f.way]) / 2 > CROSS_GAP_M) continue;
        const k = slot(ei, end, d > 0 ? 0 : 1);
        if (linkF[k] < 0 || ad < linkD[k]) { linkF[k] = fj; linkT[k] = tt; linkD[k] = ad; }
      }
    }
  });
  for (let ei = 0; ei < edges.length; ei++) for (let side = 0; side < 2; side++) {
    const fa = linkF[slot(ei, 0, side)], fb = linkF[slot(ei, 1, side)];
    if (fa >= 0 && fa === fb) bandPairs.push({ ei, f: fa, side, ta: linkT[slot(ei, 0, side)], tb: linkT[slot(ei, 1, side)] });
  }
  if (terrain) {
    const t = new Float64Array(n);
    for (let v = 0; v < n; v++) t[v] = terrainAt(terrain, xs[v], ys[v]);
    const prof = edges.map((e) => profileOf(ways[e.way].tags));
    const wData = new Float64Array(n);
    edges.forEach((e, ei) => { if (!span[ei]) { wData[e.a] = 1; wData[e.b] = 1; } });
    const adjB: number[][] = Array.from({ length: n }, () => []);
    edges.forEach((e, i) => { adjB[e.a].push(i); adjB[e.b].push(i); });
    const lam = edges.map((e, ei) => { const l = Math.max(1, len0(e)); return (prof[ei].reach / l) ** 2; });
    const latOf: { f: number; t: number }[][] = Array.from({ length: n }, () => []);
    for (let k = 0; k < linkF.length; k++) if (linkF[k] >= 0) latOf[(k >> 1) & 1 ? edges[k >> 2].b : edges[k >> 2].a].push({ f: linkF[k], t: linkT[k] });
    base.set(t);
    // Гаусс — Зейдель по вершинам. Соседи и поперечные связи — плоскими массивами (CSR): 150 проходов по сотням
    // тысяч вершин через массивы объектов стоили сотни мс; порядок сложения тот же — результат тот же
    const aStart = new Int32Array(n + 1), lStart = new Int32Array(n + 1);
    for (let v = 0; v < n; v++) { aStart[v + 1] = aStart[v] + adjB[v].length; lStart[v + 1] = lStart[v] + latOf[v].length; }
    const aV = new Int32Array(aStart[n]), aW = new Float64Array(aStart[n]);
    const lA = new Int32Array(lStart[n]), lB = new Int32Array(lStart[n]), lT = new Float64Array(lStart[n]);
    for (let v = 0; v < n; v++) {
      adjB[v].forEach((ei, k) => { aV[aStart[v] + k] = other0(edges[ei], v); aW[aStart[v] + k] = lam[ei]; });
      latOf[v].forEach(({ f, t: tt }, k) => { lA[lStart[v] + k] = edges[f].a; lB[lStart[v] + k] = edges[f].b; lT[lStart[v] + k] = tt; });
    }
    for (let it = 0; it < PROFILE_ITERATIONS; it++) {
      for (let v = 0; v < n; v++) {
        let num = wData[v] * t[v], den = wData[v];
        for (let k = aStart[v]; k < aStart[v + 1]; k++) { num += aW[k] * base[aV[k]]; den += aW[k]; }
        for (let k = lStart[v]; k < lStart[v + 1]; k++) { num += CROSS_LINK * (base[lA[k]] + (base[lB[k]] - base[lA[k]]) * lT[k]); den += CROSS_LINK; }
        if (den > 0) base[v] = num / den;
      }
    }
    for (let it = 0; it < GRADE_PASSES; it++) {
      let moved = false;
      edges.forEach((e, ei) => {
        const lim = prof[ei].grade * len0(e), d = base[e.b] - base[e.a];
        if (!(Math.abs(d) > lim + 1e-3)) return;
        const fix = (Math.abs(d) - lim) / 2 * Math.sign(d);
        base[e.a] += fix; base[e.b] -= fix;
        moved = true;
      });
      if (!moved) break;
    }
  }


  roadStage('высоты мостов');
  const other = (e: Edge, v: number) => (e.a === v ? e.b : e.a);
  const len = (e: Edge) => Math.hypot(xs[e.b] - xs[e.a], ys[e.b] - ys[e.a]);

  // --- Какая часть моста держит высоту: над путями под ним (с запасом в полширины нижнего пути + 2 м), между
  // крайними такими местами — ровно; дальше к концам полотно свободно и спускается с уклоном подходов, если
  // под ним ничего нет. Мост без найденных пересечений (над водой, оврагом) — ровный целиком, как и тоннели
  const level = ways.map((w) => roadLevel(w.tags));
  const raised = (wi: number) => (wayHeight[wi] ?? 0) > 0;
  const CELL = 25;
  const grid = new Map<number, number[]>();
  const cells = (ei: number) => {
    const e = edges[ei], out: number[] = [];
    const x0 = Math.floor(Math.min(xs[e.a], xs[e.b]) / CELL), x1 = Math.floor(Math.max(xs[e.a], xs[e.b]) / CELL);
    const y0 = Math.floor(Math.min(ys[e.a], ys[e.b]) / CELL), y1 = Math.floor(Math.max(ys[e.a], ys[e.b]) / CELL);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) out.push(gk(gx, gy));
    return out;
  };
  edges.forEach((_, ei) => { for (const k of cells(ei)) { const l = grid.get(k); if (l) l.push(ei); else grid.set(k, [ei]); } });
  /** Отрезок моста над путём внизу → запас по сторонам, м, и нужная высота полотна там (низ + габарит + настил). */
  /** Параметры точки пересечения на отрезках e и f (0…1). */
  const crossParams = (e: Edge, f: Edge): [number, number] => {
    const rx = xs[e.b] - xs[e.a], ry = ys[e.b] - ys[e.a], sx = xs[f.b] - xs[f.a], sy = ys[f.b] - ys[f.a];
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9) return [0.5, 0.5];
    const qx = xs[f.a] - xs[e.a], qy = ys[f.a] - ys[e.a];
    return [(qx * sy - qy * sx) / den, (qx * ry - qy * rx) / den];
  };
  /** Рельеф под серединой отрезка над его основанием, м (здание стоит на рельефе, а высоты пути — над основанием). */
  const groundOverBase = (ei: number) => {
    if (!terrain) return 0;
    const e = edges[ei];
    return terrainAt(terrain, (xs[e.a] + xs[e.b]) / 2, (ys[e.a] + ys[e.b]) / 2) - (base[e.a] + base[e.b]) / 2;
  };
  const crossAt = new Map<number, { r: number; need: number }>();
  /** Мосты (группы), проходящие над рельсами. */
  const overRail = new Set<number>();
  /** Пересечения «мост над путём»: нижний путь под полотном не выше габарита (см. capUnder). */
  const underPairs: { ei: number; ej: number; te: number; tf: number; dBase: number }[] = [];
  edges.forEach((e, ei) => {
    if (!raised(e.way)) return;
    for (const k of cells(ei)) for (const ej of grid.get(k) ?? []) {
      const f = edges[ej];
      if (level[f.way] >= level[e.way] || (wayHeight[f.way] ?? 0) < 0) continue;
      if (f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) continue;
      if (!segmentsCross([xs[e.a], ys[e.a]], [xs[e.b], ys[e.b]], [xs[f.a], ys[f.a]], [xs[f.b], ys[f.b]])) continue;
      const c = crossAt.get(ei) ?? { r: 0, need: 0 };
      c.r = Math.max(c.r, roadWidth(ways[f.way].tags) / 2 + 2);
      // Высоты путей — над своими основаниями: нижний путь в долине ниже основания моста на разницу оснований
      const [te, tf] = crossParams(e, f);
      const dBase = (base[f.a] + (base[f.b] - base[f.a]) * tf) - (base[e.a] + (base[e.b] - base[e.a]) * te);
      c.need = Math.max(c.need, (wayHeight[f.way] ?? 0) + clearance(ways[f.way].tags) + DECK_M + dBase);
      crossAt.set(ei, c);
      if (isRailTags(ways[f.way].tags)) overRail.add(group[e.way]);
      underPairs.push({ ei, ej, te, tf, dBase });
    }
  });
  // Явный layer и открытые кровли участвуют в порядке над/под. Без layer для обычных
  // зданий сохраняем прежний отбор: поднятые и высокие части не задирают мост.
  const flatIndoor = ways.map(w => isIndoorRoad(w.tags) && w.tags.incline === undefined && parseLevels(w.tags.level).length <= 1);
  const roadFloors = ways.map(w => parseLevels(w.tags.level)[0]);
  const floorVotes = new Map<number, Map<number, number>>();
  const supportByEdge = new Map<number, Obstacle[]>();
  const bridgeObstacle = (o: Obstacle) => !o.floorOnly && (o.layer !== undefined || o.roof || (o.min < 3 && o.top <= OBSTACLE_MAX_TOP_M));
  const obs = obstacles.filter(o => o.floors || o.surface !== undefined || bridgeObstacle(o)).map((o) => {
    const rings = o.rings.map((r) => r.map(toLocal));
    const holes = (o.holes ?? []).map(r => r.map(toLocal));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return { rings, holes, min: o.min, top: o.top, layer: o.layer, roof: o.roof, heightKnown: o.heightKnown, floors: o.floors, surface: o.surface, floorOnly: o.floorOnly, box: [x0, y0, x1, y1] };
  });
  const buildingCaps = new Map<number, number>();
  const contains = (o: typeof obs[number], p: [number, number]) => o.rings.some(r => pointInRing(p, r)) && !o.holes.some(r => pointInRing(p, r));
  const aboveWay = (o: typeof obs[number], wi: number) => o.layer !== undefined && o.layer !== level[wi]
    ? o.layer > level[wi] : !!o.roof && o.min > 0;
  const supportsWay = (o: typeof obs[number], wi: number) => !o.roof && (o.layer === undefined || o.layer === level[wi]);
  if (obs.length) {
    const ogrid = new Map<number, number[]>();
    obs.forEach((o, oi) => {
      for (let gx = Math.floor(o.box[0] / CELL); gx <= Math.floor(o.box[2] / CELL); gx++) for (let gy = Math.floor(o.box[1] / CELL); gy <= Math.floor(o.box[3] / CELL); gy++) {
        const k = gk(gx, gy); const l = ogrid.get(k); if (l) l.push(oi); else ogrid.set(k, [oi]);
      }
    });
    edges.forEach((e, ei) => {
      const tags = ways[e.way].tags;
      if (!isIndoorRoad(tags)) return;
      const bridge = isBridge(tags);
      const x = (xs[e.a] + xs[e.b]) / 2, y = (ys[e.a] + ys[e.b]) / 2;
      const points: [number, number][] = bridge
        ? [[xs[e.a], ys[e.a]], [xs[e.b], ys[e.b]]]
        : [[x, y]];
      const nearby = new Set(points.flatMap(([px, py]) => ogrid.get(gk(Math.floor(px / CELL), Math.floor(py / CELL))) ?? []));
      const local = [...nearby].map(i => obs[i]).filter(o => points.some(p => contains(o, p)
        || (bridge && o.rings.some(r => r.some((a, i) => segDist(p, a, r[(i + 1) % r.length]) < 0.1)))));
      if (!local.length) return;
      if (!bridge) supportByEdge.set(ei, local);
      if (!flatIndoor[e.way]) return;
      const heights = new Set(local.flatMap(o => {
        const z = o.floors?.[roadFloors[e.way]];
        return z === undefined ? [] : [z];
      }));
      const votes = floorVotes.get(e.way) ?? new Map<number, number>();
      for (const z of heights) votes.set(z, (votes.get(z) ?? 0) + len(e));
      floorVotes.set(e.way, votes);
    });
    // Здание — само тело моста (крепостной мост, крытая галерея без indoor): путь моста большей частью лежит внутри
    // контура. Тогда это не препятствие, а опора: полотно — по крыше здания, а не над ней
    // Здание бывает из многих частей (type=building), поэтому считаем покрытие любыми зданиями вместе. Высота полотна
    // тела — медиана крыш над точками пути (зубцы и башни не задирают)
    const wayLen = new Map<number, number>(), tops = new Map<number, number[]>();
    const STEP = 2;
    edges.forEach((e, ei) => {
      if (!raised(e.way) || !isBridge(ways[e.way].tags)) return;
      const L = len(e), cnt = Math.max(1, Math.ceil(L / STEP));
      wayLen.set(e.way, (wayLen.get(e.way) ?? 0) + cnt);
      const near = new Set<number>();
      for (const k of cells(ei)) for (const oi of ogrid.get(k) ?? []) near.add(oi);
      for (let i = 0; i < cnt; i++) {
        const t = (i + 0.5) / cnt, pt: [number, number] = [xs[e.a] + (xs[e.b] - xs[e.a]) * t, ys[e.a] + (ys[e.b] - ys[e.a]) * t];
        let top = -Infinity;
        for (const oi of near) if (bridgeObstacle(obs[oi]) && supportsWay(obs[oi], e.way) && contains(obs[oi], pt)) top = Math.max(top, obs[oi].top);
        if (top > -Infinity) { const l = tops.get(e.way); if (l) l.push(top); else tops.set(e.way, [top]); }
      }
    });
    /** Путь моста → высота полотна по крыше его здания-тела. */
    const bodyTop = new Map<number, number>();
    for (const [w, l] of tops) if (l.length >= BODY_SHARE * wayLen.get(w)!) { l.sort((x, y) => x - y); bodyTop.set(w, l[l.length >> 1]); }
    // Мостик ко входу (галерея, переход в здание) концом упирается в дом — это не мост над ним. Концы моста — концы
    // его путей, не общие с другими путями того же моста
    const endsOf = new Map<number, [number, number][]>();
    {
      const uses = new Map<number, number>();
      ways.forEach((w, wi) => { if (raised(wi)) for (const nd of [w.nodes[0], w.nodes[w.nodes.length - 1]]) uses.set(nd, (uses.get(nd) ?? 0) + 1); });
      ways.forEach((w, wi) => {
        if (!raised(wi)) return;
        for (const nd of [w.nodes[0], w.nodes[w.nodes.length - 1]]) {
          const shared = ways.some((u, ui) => ui !== wi && raised(ui) && group[ui] === group[wi] && u.nodes.includes(nd));
          if (shared) continue;
          const v = vertexOf.get(nd)!;
          const l = endsOf.get(group[wi]); if (l) l.push([xs[v], ys[v]]); else endsOf.set(group[wi], [[xs[v], ys[v]]]);
        }
      });
    }
    const touches = (o: typeof obs[number], p: [number, number]) => o.rings.some((r) => pointInRing(p, r) || r.some((a, i) => segDist(p, a, r[(i + 1) % r.length]) < ENTRANCE_TOL_M));
    edges.forEach((e, ei) => {
      // Только настоящие мосты: у проезда во дворе layer=1 без bridge — обычно над подземным гаражом, а не над домом
      if (!raised(e.way) || !isBridge(ways[e.way].tags)) return;
      const p: [number, number] = [xs[e.a], ys[e.a]], q: [number, number] = [xs[e.b], ys[e.b]];
      const seen = new Set<number>();
      for (const k of cells(ei)) for (const oi of ogrid.get(k) ?? []) {
        if (seen.has(oi)) continue;
        seen.add(oi);
        const o = obs[oi];
        if (!bridgeObstacle(o)) continue;
        const hit = contains(o, p) || contains(o, q) || contains(o, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
          || o.rings.some(r => r.some((a, i) => segmentsCross(p, q, a, r[(i + 1) % r.length])));
        if (!hit) continue;
        if (aboveWay(o, e.way)) {
          // Над головой — нижняя грань здания/кровли, не её верх. Ограничиваем
          // единое полотно, чтобы под навесом не возникала ступенька на границе.
          const cap = Math.max(.05, o.min - clearance(ways[e.way].tags) + groundOverBase(ei));
          // Запасная высота навеса не может отменить явно размеченный этаж моста.
          if (o.roof && o.heightKnown === false && cap < (floorByGroup.get(group[e.way]) ?? 0)) continue;
          // Явный этаж — нижняя граница полотна. Противоречивое положение
          // соседнего здания не превращает размеченный мост в наземную дорожку.
          const floor = floorByGroup.get(group[e.way]) ?? 0;
          buildingCaps.set(group[e.way], Math.min(buildingCaps.get(group[e.way]) ?? Infinity, Math.max(floor, cap)));
          continue;
        }
        const explicitBelow = o.layer !== undefined && o.layer < level[e.way];
        if (!explicitBelow && (endsOf.get(group[e.way]) ?? []).some((pt) => touches(o, pt))) continue;
        const bt = supportsWay(o, e.way) ? bodyTop.get(e.way) : undefined;
        const c = crossAt.get(ei) ?? { r: 0, need: 0 };
        c.r = Math.max(c.r, 2);
        c.need = Math.max(c.need, (bt !== undefined ? bt : o.top + OBSTACLE_CLEARANCE_M + DECK_M) + groundOverBase(ei));
        crossAt.set(ei, c);
      }
    });
  }
  // Пределы кровли применяются до закрепления полотна и расчёта подходов.
  // Нижние пересечения не должны снова поднять мост сквозь верхнее здание.
  ways.forEach((_, wi) => {
    const cap = buildingCaps.get(group[wi]);
    if (cap !== undefined && raised(wi)) wayHeight[wi] = Math.min(wayHeight[wi]!, cap);
  });
  for (const [ei, c] of crossAt) {
    const g = group[edges[ei].way];
    c.need = Math.max(floorByGroup.get(g) ?? 0, Math.min(c.need, buildingCaps.get(g) ?? Infinity));
  }
  const crossedGroups = new Set([...crossAt.keys()].map((ei) => group[edges[ei].way]));
  // Мост без найденных пересечений (и тоннели) — ровный целиком на своей высоте. Мост с пересечениями держит
  // высоту только над ними: у каждого пересечения своя (над дорогой на земле ниже, чем над путём на мосту),
  // с запасом вдоль моста; остальное полотно — по подъёмам и спускам от этих точек (как подходы)
  // Мост, под которым ничего нет (ручей, канава), между путями на земле — горбом: середина не выше уклона подходов
  // от концов (короткий — почти вровень с землёй), пешеходный — не выше пары метров. Концы — на земле, соседи не
  // задираются. Если конец упирается в другой мост — по-старому, ровно
  const humpHeight = new Map<number, number>();
  {
    const gEdges = new Map<number, number[]>();
    edges.forEach((e, ei) => {
      if (!raised(e.way) || crossedGroups.has(group[e.way]) || floorByGroup.has(group[e.way])) return;
      const l = gEdges.get(group[e.way]); if (l) l.push(ei); else gEdges.set(group[e.way], [ei]);
    });
    const incident = new Map<number, number[]>();
    edges.forEach((e, ei) => { for (const v of [e.a, e.b]) { const l = incident.get(v); if (l) l.push(ei); else incident.set(v, [ei]); } });
    for (const ges of gEdges.values()) {
      const inG = new Set(ges);
      const ends: number[] = [];
      let ok = true;
      const wayLen = new Map<number, number>();
      for (const ei of ges) {
        wayLen.set(edges[ei].way, (wayLen.get(edges[ei].way) ?? 0) + len(edges[ei]));
        for (const v of [edges[ei].a, edges[ei].b]) {
          const inc = incident.get(v)!;
          const out = inc.filter((ej) => !inG.has(ej));
          if (out.some((ej) => raised(edges[ej].way))) ok = false;
          if (out.length || inc.length === 1) ends.push(v);
        }
      }
      if (!ok || !ends.length) continue;
      const tags = ways[edges[ges[0]].way].tags;
      // Железная дорога горбом не ходит: мост без пересечений — ровный на своей высоте
      if (isRailTags(tags)) continue;
      const g0 = isRailTags(tags) ? RAIL_GRADE : PATHS.has(tags.highway) ? PATH_GRADE : ROAD_GRADE;
      const span = Math.max(...wayLen.values());
      const cap = Math.min(wayHeight[edges[ges[0]].way]!, PATHS.has(tags.highway) ? HUMP_PATH_MAX_M : Infinity, (g0 * span) / 2);
      // Расстояние по полотну до ближайшего конца
      const dist = new Map<number, number>(ends.map((v) => [v, 0]));
      const heap = new MinHeap();
      for (const v of ends) heap.push(v, 0);
      const gAdj = new Map<number, number[]>();
      for (const ei of ges) for (const v of [edges[ei].a, edges[ei].b]) { const l = gAdj.get(v); if (l) l.push(ei); else gAdj.set(v, [ei]); }
      while (heap.size) {
        const [v, d] = heap.pop();
        if (d > dist.get(v)!) continue;
        for (const ei of gAdj.get(v) ?? []) {
          const u = other(edges[ei], v), nd = d + len(edges[ei]);
          if (nd >= (dist.get(u) ?? Infinity)) continue;
          dist.set(u, nd);
          heap.push(u, nd);
        }
      }
      for (const [v, d] of dist) humpHeight.set(v, Math.min(cap, g0 * d));
    }
  }
  // Лестница-тоннель (мост), одним концом примыкающая к пути на земле, — переход между уровнями: не держит высоту
  // уровня, а поднимается от тоннеля (спускается с моста) к земле своим уклоном
  // Рампа с incline без layer/level, одним концом у пути на уровне (тоннель парковки), другим — у земли: переход,
  // уровень — от соседа (иначе она считается землёй, а перепад достаётся прилегающим путям на земле)
  {
    const endWays = new Map<number, number[]>();
    ways.forEach((w, wi) => { for (const nd of [w.nodes[0], w.nodes[w.nodes.length - 1]]) endWays.set(nd, [...(endWays.get(nd) ?? []), wi]); });
    const nodeWays = new Map<number, number[]>();
    ways.forEach((w, wi) => { for (const nd of w.nodes) if (endWays.has(nd)) nodeWays.set(nd, [...(nodeWays.get(nd) ?? []), wi]); });
    const levelAt = (nd: number, self: number) => (nodeWays.get(nd) ?? []).filter((x) => x !== self && wayHeight[x] !== undefined && !inclined(ways[x].tags)).map((x) => wayHeight[x]!);
    const groundAt = (nd: number, self: number) => (nodeWays.get(nd) ?? []).some((x) => x !== self && wayHeight[x] === undefined);
    ways.forEach((w, wi) => {
      if (wayHeight[wi] !== undefined || !inclined(w.tags) || w.tags.highway === 'steps') return;
      const a = w.nodes[0], b = w.nodes[w.nodes.length - 1], la = levelAt(a, wi), lb = levelAt(b, wi);
      const h = la.length && !lb.length && groundAt(b, wi) ? la[0] : lb.length && !la.length && groundAt(a, wi) ? lb[0] : undefined;
      if (h !== undefined) wayHeight[wi] = h;
    });
  }
  const groundNodes = new Set<number>();
  ways.forEach((w, wi) => { if (wayHeight[wi] === undefined) for (const nd of w.nodes) groundNodes.add(nd); });
  const transitionSteps = new Set<number>();
  ways.forEach((w, wi) => {
    if ((w.tags.highway === 'steps' || inclined(w.tags) || groundLevelRange(w.tags)) && wayHeight[wi] !== undefined && [w.nodes[0], w.nodes[w.nodes.length - 1]].some((nd) => groundNodes.has(nd))) transitionSteps.add(wi);
    // Пандус на нескольких подземных уровнях (спираль парковки, level=-3;-2;-1) — переход между ними, а не путь
    // нижнего уровня: высоту не держит, она — от соседей (иначе вся сеть тянется к нижнему уровню)
    else if (!isTunnel(w.tags) && !isBridge(w.tags) && wayHeight[wi] !== undefined && (w.tags.level ?? '').includes(';')) transitionSteps.add(wi);
  });
  // Въезд на эстакаду: мост без путей под ним одним концом на земле, другим — у моста выше (layer=1 между землёй и
  // layer=2) — пандус от земли до верхнего моста, а не ровное полотно своего уровня со ступеньками на обоих концах
  {
    const heightsAt = new Map<number, number[]>();
    ways.forEach((w, wi) => { const h = wayHeight[wi]; if (h !== undefined && h > 0) for (const nd of [w.nodes[0], w.nodes[w.nodes.length - 1]]) { const l = heightsAt.get(nd); if (l) l.push(h); else heightsAt.set(nd, [h]); } });
    ways.forEach((w, wi) => {
      const h = wayHeight[wi];
      if (h === undefined || h <= 0 || !isBridge(w.tags) || transitionSteps.has(wi) || crossedGroups.has(group[wi])) return;
      const a = w.nodes[0], b = w.nodes[w.nodes.length - 1];
      const top = (nd: number) => Math.max(...(heightsAt.get(nd) ?? [0]));
      const up = groundNodes.has(a) && top(b) > h ? top(b) : groundNodes.has(b) && top(a) > h ? top(a) : undefined;
      if (up === undefined) return;
      wayHeight[wi] = up;
      transitionSteps.add(wi);
    });
  }
  /** Рампы-переходы (incline, не лестница): уклон — постоянный, перепад уровня на всю длину пути. */
  const transitionRamp = (wi: number) => transitionSteps.has(wi) && ways[wi].tags.highway !== 'steps';
  // Высота, заимствованная пандусом у соседнего моста, не делает его мостовой
  // конструкцией. Явный bridge сохраняет настил даже у наклонного пролёта.
  const deckWay = (wi: number) => isBridge(ways[wi].tags)
    || ((wayHeight[wi] ?? 0) > 0 && !inclined(ways[wi].tags) && !transitionRamp(wi));
  const pinnedEdge = new Uint8Array(edges.length);
  edges.forEach((e, ei) => {
    if (wayHeight[e.way] === undefined || transitionSteps.has(e.way) || (raised(e.way) && crossedGroups.has(group[e.way]))) return;
    if (humpHeight.has(e.a) && humpHeight.has(e.b)) return;
    pinnedEdge[ei] = 1;
  });
  const deckAdj = new Map<number, number[]>();
  edges.forEach((e, ei) => {
    if (!raised(e.way) || !crossedGroups.has(group[e.way])) return;
    for (const v of [e.a, e.b]) { const l = deckAdj.get(v); if (l) l.push(ei); else deckAdj.set(v, [ei]); }
  });
  /** Вершина полотна над пересечением (с запасом) → её высота. */
  const coreHeight = new Map<number, number>();
  for (const [ei, { r, need }] of crossAt) {
    const reach = new Map<number, number>([[edges[ei].a, 0], [edges[ei].b, 0]]);
    const queue = [edges[ei].a, edges[ei].b];
    while (queue.length) {
      const v = queue.shift()!;
      coreHeight.set(v, Math.max(coreHeight.get(v) ?? 0, need));
      for (const ej of deckAdj.get(v) ?? []) {
        const u = other(edges[ej], v), d = reach.get(v)! + len(edges[ej]);
        if (d > r || d >= (reach.get(u) ?? Infinity)) continue;
        reach.set(u, d);
        queue.push(u);
      }
    }
  }
  // Параллельные полотна одного моста (проезжая часть и тротуары — отдельные несвязанные пути): пересечение найдено
  // под одним из них, а держать высоту над ним должны все — вершина другого полотна рядом с вершиной над
  // пересечением (не дальше BRIDGE_SHARE_M) получает ту же высоту
  if (coreHeight.size) {
    const comp = new Map<number, number>();
    const cFind = (v: number): number => { let r = v; while (comp.get(r) !== undefined && comp.get(r) !== r) r = comp.get(r)!; return r; };
    for (const v of deckAdj.keys()) comp.set(v, v);
    edges.forEach((e) => { if (comp.has(e.a) && comp.has(e.b) && raised(e.way) && crossedGroups.has(group[e.way])) comp.set(cFind(e.a), cFind(e.b)); });
    const gOf = (v: number) => group[edges[deckAdj.get(v)![0]].way];
    const cores = [...coreHeight].filter(([v]) => deckAdj.has(v)).map(([v, h]) => ({ v, h, c: cFind(v), g: gOf(v) }));
    const add = new Map<number, number>();
    for (const v of deckAdj.keys()) {
      const c = cFind(v), g = gOf(v);
      let best = -Infinity;
      for (const k of cores) {
        if (k.g !== g || k.c === c || k.h <= best) continue;
        if (Math.hypot(xs[k.v] - xs[v], ys[k.v] - ys[v]) <= BRIDGE_SHARE_M) best = k.h;
      }
      if (best > (coreHeight.get(v) ?? -Infinity)) add.set(v, best);
    }
    for (const [v, h] of add) coreHeight.set(v, h);
  }
  // Отдельный пешеходный мост над железной дорогой — прямой, без горба: всё полотно на высоте самого высокого
  // пересечения (лестницы и пандусы к нему — отдельные пути)
  {
    const pathOnly = new Map<number, boolean>(), top = new Map<number, number>();
    edges.forEach((e) => {
      const g = group[e.way];
      if (!overRail.has(g) || !raised(e.way)) return;
      pathOnly.set(g, (pathOnly.get(g) ?? true) && PATHS.has(ways[e.way].tags.highway));
      for (const v of [e.a, e.b]) top.set(g, Math.max(top.get(g) ?? 0, coreHeight.get(v) ?? 0));
    });
    edges.forEach((e) => {
      const g = group[e.way];
      if (!pathOnly.get(g) || !raised(e.way) || ways[e.way].tags.highway === 'steps') return;
      for (const v of [e.a, e.b]) coreHeight.set(v, top.get(g)!);
    });
  }
  const pinned = new Uint8Array(n);
  const height = new Float64Array(n);
  const pinSum = new Float64Array(n), pinCount = new Uint16Array(n);
  edges.forEach((e, ei) => {
    if (!pinnedEdge[ei]) return;
    for (const v of [e.a, e.b]) { pinSum[v] += wayHeight[e.way]!; pinCount[v]++; }
  });
  for (let v = 0; v < n; v++) if (pinCount[v]) { pinned[v] = 1; height[v] = pinSum[v] / pinCount[v]; }
  for (const [v, h] of humpHeight) { pinned[v] = 1; height[v] = h; }
  for (const [v, h] of coreHeight) { pinned[v] = 1; height[v] = Math.max(pinCount[v] ? height[v] : 0, h); }

  const adj: number[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });

  // --- Конусы: подъём к мостам (max) и спуск к тоннелям (min) по свободным вершинам; по лестнице — круто
  const steps = edges.map((e) => ways[e.way].tags.highway === 'steps');
  // Лестница с step_count — уклон по её подъёму (ступень STEP_RISE_M) на её длину, без — STEPS_GRADE
  const wayLenAll = new Float64Array(ways.length);
  edges.forEach((e) => { wayLenAll[e.way] += len(e); });
  const grade = edges.map((e, ei) => {
    const tags = ways[e.way].tags;
    const count = Number.parseInt(tags.step_count ?? '', 10);
    if (transitionRamp(e.way) && wayLenAll[e.way] > 0) return Math.max(PATH_GRADE, Math.abs(wayHeight[e.way]!) / wayLenAll[e.way]);
    if (steps[ei] && count > 0 && wayLenAll[e.way] > 0) return Math.max(0.1, Math.min(1.2, (count * STEP_RISE_M) / wayLenAll[e.way]));
    return steps[ei] ? STEPS_GRADE : isRailTags(tags) ? RAIL_GRADE : PATHS.has(tags.highway) ? PATH_GRADE : ROAD_GRADE;
  });
  // Стык тоннелей разной глубины (layer -1 → -2) — пандус, а не ступенька: у мелкого тоннеля вершины у стыка
  // откреплены на длину спуска (с уклоном конуса), и конус от глубокого ведёт полотно вниз плавно
  {
    const tunnelH = (ei: number) => { const h = wayHeight[edges[ei].way]; return h !== undefined && h < 0 && pinnedEdge[ei] ? h : undefined; };
    const free: number[] = [];
    for (let v = 0; v < n; v++) {
      if (!pinCount[v] || coreHeight.has(v) || humpHeight.has(v)) continue;
      const hs = adj[v].map(tunnelH).filter((h): h is number => h !== undefined);
      if (hs.length < 2) continue;
      const deep = Math.min(...hs), shallow = Math.max(...hs);
      if (shallow - deep < 0.5) continue;
      const reach = new Map<number, number>([[v, 0]]), queue = [v];
      free.push(v);
      while (queue.length) {
        const u = queue.shift()!;
        for (const ei of adj[u]) {
          if (tunnelH(ei) !== shallow) continue;
          const w = other(edges[ei], u), d = reach.get(u)! + len(edges[ei]);
          if (d >= (reach.get(w) ?? Infinity) || d > (shallow - deep) / (grade[ei] / RAMP_EASE)) continue;
          // дальше — вершина с другой глубиной или над пересечением: не трогаем
          if (coreHeight.has(w) || adj[w].some((ej) => { const h = tunnelH(ej); return h !== undefined && h !== shallow; })) continue;
          reach.set(w, d);
          free.push(w);
          queue.push(w);
        }
      }
    }
    for (const v of free) pinned[v] = 0;
  }
  // Въезд (entrance, parking_entrance) на конце пути layer≠0 у пути на земле: переход между уровнями неоднозначен —
  // спуск либо по прилегающим путям на земле (без въезда: конус от уровня, как раньше), либо по самому пути layer≠0.
  // Въезд — на уровне земли: он закреплён на 0, а вершины пути layer≠0 от него откреплены на длину спуска (уклон
  // конуса), и конус ведёт полотно к уровню по нему самому; прилегающие пути на земле остаются на земле
  {
    /** Вершина рампы → высота (у нескольких въездов — ближе к земле). */
    const ramp = new Map<number, number>();
    const put = (v: number, z: number) => { const o = ramp.get(v); if (o === undefined || Math.abs(z) < Math.abs(o)) ramp.set(v, z); };
    // Путь на земле с явным level=0 (вестибюль, indoor) — тоже земля: стык с ним, как въезд, держит землю
    const level0 = new Set<number>();
    ways.forEach((w, wi) => { if (wayHeight[wi] === undefined && (w.tags.level ?? '').trim() === '0') for (const nd of w.nodes) level0.add(nd); });
    ways.forEach((w, wi) => {
      const h = wayHeight[wi];
      if (h === undefined || h === 0 || transitionSteps.has(wi)) return;
      const anchors = new Set([...(w.entrances ?? []).filter((nd) => nd === w.nodes[0] || nd === w.nodes[w.nodes.length - 1]), ...w.nodes.filter((nd) => level0.has(nd))]);
      for (const nd of anchors) {
        if (!groundNodes.has(nd)) continue;
        const v = vertexOf.get(nd);
        if (v === undefined || coreHeight.has(v) || humpHeight.has(v)) continue;
        // Рампа — прямая от въезда к уровню (высоты по расстоянию от въезда). Короче спуска (до вершины, держащей
        // уровень): въезд — на промежуточной высоте, остаток спуска — по прилегающим путям на земле
        const reach = new Map<number, number>([[v, 0]]), queue = [v];
        let need = Infinity, avail = Infinity;
        while (queue.length) {
          const u = queue.shift()!;
          for (const ei of adj[u]) {
            // Рампа идёт по самому пути, а если он короче спуска — дальше по путям того же уровня (проезды паркинга)
            if (ways[edges[ei].way].id !== w.id && !(pinnedEdge[ei] && wayHeight[edges[ei].way] === h)) continue;
            const x = other(edges[ei], u), d = reach.get(u)! + len(edges[ei]);
            need = Math.abs(h) / Math.max(grade[ei], ENTRANCE_RAMP_GRADE);
            if (d >= (reach.get(x) ?? Infinity) || d > need) continue;
            // дальше — вершина над пересечением или у пути другого уровня: держит уровень
            if (coreHeight.has(x) || adj[x].some((ej) => pinnedEdge[ej] && wayHeight[edges[ej].way] !== h)) { avail = Math.min(avail, d); continue; }
            reach.set(x, d);
            queue.push(x);
          }
        }
        if (!Number.isFinite(need)) continue; // от въезда нет рёбер пути — рампы нет
        const run = Math.min(avail, need);
        for (const [x, d] of reach) put(x, h * Math.min(1, (d + need - run) / need));
      }
    });
    for (const [v, z] of ramp) { pinned[v] = 1; height[v] = z; }
  }
  // Полотно моста над пересечениями: (1) участки с разной нужной высотой — без обрывов: низкий поднимаем так, чтобы
  // уклон к высокому вдоль моста был не круче уклона подходов; (2) без провалов между ними — свободные вершины
  // полотна только поднимаем к среднему соседей (полотно тянется прямой от горба к горбу)
  if (coreHeight.size) {
    const best = new Float64Array(n).fill(-Infinity);
    const heap = new MinHeap();
    for (const [v, h] of coreHeight) { best[v] = h; heap.push(v, -h); }
    while (heap.size) {
      const [v, k] = heap.pop();
      if (-k < best[v]) continue;
      for (const ei of deckAdj.get(v) ?? []) {
        const u = other(edges[ei], v), cand = best[v] - grade[ei] * len(edges[ei]);
        if (cand <= best[u]) continue;
        best[u] = cand;
        heap.push(u, -cand);
      }
    }
    for (const v of deckAdj.keys()) if (Number.isFinite(best[v])) height[v] = Math.max(height[v], best[v]);
    // Пролёт между пересечениями — не ниже прямой между ними по полотну. Ближайшее пересечение каждой вершины (по
    // полотну) и путь к нему; ребро, концы которого тянутся к разным пересечениям, замыкает путь от одного до другого —
    // вершины на нём поднимаются до прямой. Итеративное усреднение ниже на длинном пролёте (сотни метров, развилка
    // съезда посередине) не сходилось: середина оставалась спущенной уклоном до земли (way/462817534)
    /** Вершины пролётов между пересечениями: держат высоту, как и сами пересечения (не часть подхода). */
    const span = new Uint8Array(n);
    {
      const dist = new Float64Array(n).fill(Infinity), src = new Int32Array(n).fill(-1), prev = new Int32Array(n).fill(-1);
      const heap = new MinHeap();
      for (const v of coreHeight.keys()) { dist[v] = 0; src[v] = v; heap.push(v, 0); }
      while (heap.size) {
        const [v, k] = heap.pop();
        if (k > dist[v]) continue;
        for (const ei of deckAdj.get(v) ?? []) {
          const u = other(edges[ei], v), d = k + len(edges[ei]);
          if (d >= dist[u]) continue;
          dist[u] = d; src[u] = src[v]; prev[u] = v;
          heap.push(u, d);
        }
      }
      const lift = (v: number, h0: number, slope: number, d0: number) => {
        for (let w = v; w >= 0 && !coreHeight.has(w); w = prev[w]) { height[w] = Math.max(height[w], h0 + slope * (d0 - dist[w])); span[w] = 1; }
      };
      for (const [v, es] of deckAdj) for (const ei of es) {
        const u = other(edges[ei], v);
        if (u < v || src[u] < 0 || src[v] < 0 || src[u] === src[v]) continue;
        const L = dist[v] + len(edges[ei]) + dist[u];
        if (L > DECK_SPAN_MAX_M) continue;
        const hv = height[src[v]], hu = height[src[u]], s = (hu - hv) / L;
        // от пересечения v: высота hv + s × путь; от пересечения u — так же с его стороны
        lift(v, hv + s * dist[v], -s, dist[v]);
        lift(u, hu - s * dist[u], s, dist[u]);
      }
    }
    // И над пересечениями: низкое пересечение между двумя высокими поднимается до прямой между ними (только вверх)
    // Вершины полотна и пары соседей по нему (в развилке — все пары: провал на стыке путей тоже заполняется)
    const deckNb: number[][] = [];
    for (const [v, es] of deckAdj) for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) deckNb.push([v, other(edges[es[i]], v), other(edges[es[j]], v)]);
    for (let it = 0; it < DECK_FILL_ITERATIONS; it++) {
      for (const [v, p, q] of deckNb) height[v] = Math.max(height[v], (height[p] + height[q]) / 2);
    }
    // Пути одного моста рядом (встречные полосы, тротуары — общее полотно) пересекают нижние дороги в разных местах,
    // и их профили расходятся волной. Выравниваем: высота вершины — наибольшая среди вершин других путей того же
    // моста рядом (поперёк — до полусуммы ширин + допуск), затем снова заполняем провалы
    const deckVs = [...deckAdj.keys()];
    const VCELL = 20;
    const vgrid = new Map<number, number[]>();
    const vway = new Map<number, number>();
    for (const v of deckVs) {
      vway.set(v, edges[deckAdj.get(v)![0]].way);
      const k = gk(Math.floor(xs[v] / VCELL), Math.floor(ys[v] / VCELL));
      const l = vgrid.get(k); if (l) l.push(v); else vgrid.set(k, [v]);
    }
    const near = new Map<number, number[]>();
    for (const v of deckVs) {
      const wv = vway.get(v)!, gx = Math.floor(xs[v] / VCELL), gy = Math.floor(ys[v] / VCELL);
      const list: number[] = [];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const u of vgrid.get(gk(gx + dx, gy + dy)) ?? []) {
        const wu = vway.get(u)!;
        if (wu === wv || group[wu] !== group[wv]) continue;
        if (Math.hypot(xs[u] - xs[v], ys[u] - ys[v]) <= (roadWidth(ways[wv].tags) + roadWidth(ways[wu].tags)) / 2 + SIDE_BY_SIDE_TOL_M) list.push(u);
      }
      if (list.length) near.set(v, list);
    }
    for (let round = 0; round < 3; round++) {
      for (const [v, list] of near) for (const u of list) height[v] = Math.max(height[v], height[u]);
      for (let it = 0; it < DECK_FILL_ITERATIONS / 4; it++) {
        for (const [v, p, q] of deckNb) height[v] = Math.max(height[v], (height[p] + height[q]) / 2);
      }
    }
    // Полотно готово — дальше от него, как от закреплённого, расходятся подходы. Закрепляем только части над
    // пересечениями и поднятые между ними; свободные концы полотна, спущенные прямым уклоном, — часть подхода: иначе
    // smoothstep подхода начинался бы с нулевого уклона у конца моста и профиль шёл волной (уклон — полого — уклон)
    const free = new Uint8Array(n);
    // Концы полотна — где к нему примыкает путь на земле (подход); съезд-мост посреди полотна — не конец
    // Пролёт между пересечениями — не конец: съезд-мост, спускающийся к земле с его середины, не делает его подходом
    const holds = (v: number) => coreHeight.has(v) || span[v] === 1;
    const queue = [...deckAdj.keys()].filter((v) => !holds(v) && (adj[v].length === 1 || adj[v].some((ei) => !raised(edges[ei].way))));
    for (const v of queue) free[v] = 1;
    while (queue.length) {
      const v = queue.pop()!;
      for (const ei of deckAdj.get(v)!) { const u = other(edges[ei], v); if (!free[u] && !holds(u)) { free[u] = 1; queue.push(u); } }
    }
    for (const v of deckAdj.keys()) if (height[v] > 0 && !free[v]) pinned[v] = 1;
  }

  // Пешеходный тоннель или мост, упёршийся узлом в проезжую часть на земле, не утаскивает её на свой уровень: узел
  // остаётся на земле, дорожка сама выходит к нему (ошибку разметки показывает валидатор: path-road-node)
  for (let v = 0; v < n; v++) {
    const es = adj[v];
    const groundRoad = es.some((ei) => { const w = edges[ei].way, t = ways[w].tags; return !PATHS.has(t.highway) && !isRailTags(t) && wayHeight[w] === undefined; });
    if (!groundRoad || !es.some((ei) => wayHeight[edges[ei].way] !== undefined)) continue;
    // Переход насквозь (дорожка уровня проходит через узел, а не кончается в нём, way/91324594 layer=1 через
    // съезды к мосту way/1428246388) — не упор: узел на подъёме к мосту, и закреплённый на земле он давал ступеньку
    const through = es.filter((ei) => wayHeight[edges[ei].way] !== undefined).every((ei) => es.some((ej) => ej !== ei && edges[ej].way === edges[ei].way));
    if (through) continue;
    if (es.every((ei) => wayHeight[edges[ei].way] === undefined || PATHS.has(ways[edges[ei].way].tags.highway))) { pinned[v] = 1; height[v] = 0; }
  }

  // Лестница-переход соединяет два уровня: конец на мосту (в тоннеле) держит уровень, а нижний (верхний) конец —
  // на земле, даже если рядом дорожка-пандус, которая не успевает спуститься своим уклоном. Каскад — марш, площадка
  // (дорожки на земле не длиннее STEPS_CASCADE_M), следующий марш — на землю выходит конец последнего марша, площадки
  // между маршами — промежуточные уровни
  {
    const firstEdge = new Int32Array(ways.length).fill(-1), lastEdge = new Int32Array(ways.length).fill(-1);
    edges.forEach((e, ei) => { if (firstEdge[e.way] < 0) firstEdge[e.way] = ei; lastEdge[e.way] = ei; });
    const onLevel = (v: number) => adj[v].some((ei) => { const w = edges[ei].way; return wayHeight[w] !== undefined && !transitionSteps.has(w); });
    const groundSteps = (w: number) => ways[w].tags.highway === 'steps' && wayHeight[w] === undefined;
    const landing = (w: number) => wayHeight[w] === undefined && PATHS.has(ways[w].tags.highway) && ways[w].tags.highway !== 'steps';
    for (const wi of transitionSteps) {
      if (firstEdge[wi] < 0) continue;
      const a = edges[firstEdge[wi]].a, b = edges[lastEdge[wi]].b;
      if (onLevel(a) === onLevel(b)) continue;
      let foot = onLevel(a) ? b : a;
      const seen = new Set([wi]);
      for (let hop = 0; hop < 4; hop++) {
        const dist = new Map([[foot, 0]]), queue = [foot];
        let next = -1, entry = -1;
        while (queue.length && next < 0) {
          const v = queue.shift()!;
          for (const ei of adj[v]) {
            const w = edges[ei].way;
            if (groundSteps(w) && !seen.has(w)) { next = w; entry = v; break; }
            if (!landing(w)) continue;
            const u = other(edges[ei], v), d = dist.get(v)! + len(edges[ei]);
            if (d <= STEPS_CASCADE_M && d < (dist.get(u) ?? Infinity)) { dist.set(u, d); queue.push(u); }
          }
        }
        if (next < 0) break;
        seen.add(next);
        const s = edges[firstEdge[next]].a, t = edges[lastEdge[next]].b;
        foot = entry === s ? t : s;
      }
      if (!pinned[foot] && !onLevel(foot)) { pinned[foot] = 1; height[foot] = 0; }
    }
  }

  /** Пути каскадов маршей (профиль уже задан по всей цепочке — площадки у концов маршей не делаем). */
  const cascadeWays = new Set<number>();
  // Каскад маршей: лестницы и эскалаторы, разбитые на сегменты, и короткие площадки между ними (без ответвлений в узлах
  // стыка) — один спуск: перепад между крайними узлами делится между маршами по длине, площадки ровные
  {
    const wayEdges: number[][] = ways.map(() => []);
    edges.forEach((e, ei) => wayEdges[e.way].push(ei));
    const endsOf = (w: number) => { const es = wayEdges[w]; return es.length ? [edges[es[0]].a, edges[es[es.length - 1]].b] : undefined; };
    const wayLen = (w: number) => wayEdges[w].reduce((s, ei) => s + len(edges[ei]), 0);
    const flight = (w: number) => ways[w].tags.highway === 'steps' || transitionRamp(w);
    const waysAt = (v: number) => [...new Set(adj[v].map((ei) => edges[ei].way))];
    /** Сосед по каскаду через узел v: ровно два пути в узле — продолжение цепочки. */
    const nextAt = (v: number, from: number) => { const ws = waysAt(v); return ws.length === 2 ? ws.find((w) => w !== from) : undefined; };
    /** Путь на нескольких уровнях (level=-1;0) — часть перехода между ними, как марш: в каскад — любой длины. */
    const multiLevel = (w: number) => (ways[w].tags.level ?? '').includes(';');
    const landing = (w: number) => PATHS.has(ways[w].tags.highway) && !flight(w) && (wayLen(w) <= STEPS_CASCADE_M || multiLevel(w));
    const done = new Uint8Array(ways.length);
    for (let w0 = 0; w0 < ways.length; w0++) {
      if (done[w0] || !flight(w0) || !endsOf(w0)) continue;
      // Цепочка в обе стороны от марша: [путь, вход, выход]
      const chain: [number, number, number][] = [];
      const [a0, b0] = endsOf(w0)!;
      const walk = (start: number, w: number, dir: 1 | -1) => {
        const out: [number, number, number][] = [];
        let v = start, cur = w;
        for (let hop = 0; hop < 12; hop++) {
          const nw = nextAt(v, cur);
          if (nw === undefined || done[nw] || out.some((x) => x[0] === nw) || nw === w0) break;
          const e = endsOf(nw);
          if (!e || (e[0] !== v && e[1] !== v) || (!flight(nw) && !landing(nw))) break;
          const far = e[0] === v ? e[1] : e[0];
          out.push(dir === 1 ? [nw, v, far] : [nw, far, v]);
          v = far; cur = nw;
        }
        // Площадка на краю — не часть каскада (кроме пути на нескольких уровнях: он выводит каскад на свой уровень)
        while (out.length && !flight(out[out.length - 1][0]) && !multiLevel(out[out.length - 1][0])) out.pop();
        return out;
      };
      const fwd = walk(b0, w0, 1), back = walk(a0, w0, -1);
      chain.push(...back.reverse(), [w0, a0, b0], ...fwd);
      for (const [w] of chain) done[w] = 1;
      if (chain.length < 2) continue;
      // Уровень крайнего узла: путь на земле — 0, путь уровня — его высота, тупик — уровень самого марша
      const anchor = (v: number, own: number) => {
        const outer = waysAt(v).filter((w) => !chain.some((c) => c[0] === w));
        if (!outer.length) return wayHeight[own] ?? 0;
        if (outer.some((w) => wayHeight[w] === undefined)) return 0;
        return Math.max(...outer.map((w) => wayHeight[w]!));
      };
      const start = chain[0][1], end = chain[chain.length - 1][2];
      const h0 = anchor(start, chain[0][0]), h1 = anchor(end, chain[chain.length - 1][0]);
      if (Math.abs(h1 - h0) < 0.1) continue;
      const total = chain.reduce((s, [w]) => s + (flight(w) ? wayLen(w) : 0), 0);
      if (!(total > 0)) continue;
      for (const [w] of chain) cascadeWays.add(w);
      let run = 0;
      for (const [w, from] of chain) {
        const es = wayEdges[w], fwdDir = edges[es[0]].a === from;
        const order = fwdDir ? es : [...es].reverse();
        let v = from;
        pinned[v] = 1; height[v] = h0 + (h1 - h0) * run / total;
        for (const ei of order) {
          if (flight(w)) run += len(edges[ei]);
          v = other(edges[ei], v);
          pinned[v] = 1; height[v] = h0 + (h1 - h0) * run / total;
        }
      }
    }
  }

  // Подход — S-образный (smoothstep): полого у земли, круче посередине, полого у полотна, без изломов. Наибольший
  // уклон smoothstep — в 1,5 раза больше среднего, поэтому конус идёт с уклоном / 1,5 (подход длиннее), а высота —
  // по доле пройденного спуска от вершины, откуда он начат
  /** Стрелки (три и больше рельсовых отрезка). */
  const railJunction = new Uint8Array(n);
  {
    const deg = new Uint8Array(n);
    edges.forEach((e) => { if (isRailTags(ways[e.way].tags)) { deg[e.a]++; deg[e.b]++; } });
    for (let v = 0; v < n; v++) if (deg[v] >= 3) railJunction[v] = 1;
  }
  /** Рельсовые отрезки и вершины только рельсов (их подход — линейный, см. cone). */
  const railE0 = edges.map((e) => isRailTags(ways[e.way].tags));
  const railVertex = adj.map((es) => es.length > 0 && es.every((ei) => railE0[ei]));
  // --- Встречные проезжие части одной дороги (односторонние полотна в разные стороны, рядом, почти параллельно, на
  // одном уровне) строят профиль по общим ограничениям: закреплённая высота одного полотна (край моста над
  // пересечением) действует и на соседнее — в точке своей проекции на него (источник конуса), перекрёсток на земле
  // у одного — предел высоты и у другого. Иначе каждое спускалось от своего моста к своему перекрёстку, и встречные
  // полосы расходились по высоте на 1–2 м (ТТК: way/218245870 и way/398700595)
  /** Проекции вершины на соседние встречные полотна: концы отрезка соседа и расстояние до них по нему. */
  const pairOf: { u: number; d: number; ei: number }[][] = Array.from({ length: n }, () => []);
  {
    const carriage = edges.map((e) => {
      const t = ways[e.way].tags;
      return !isRailTags(t) && !PATHS.has(t.highway) && t.highway !== 'steps' && travelDir(t) !== 0;
    });
    const wOf = ways.map((w) => roadWidth(w.tags));
    for (let v = 0; v < n; v++) {
      const own = adj[v].filter((ei) => carriage[ei]);
      if (!own.length) continue;
      const e0 = edges[own[0]], w0 = e0.way, l0 = len(e0) || 1;
      // Направление движения в v
      const s0 = travelDir(ways[w0].tags), dx = (xs[e0.b] - xs[e0.a]) / l0 * s0, dy = (ys[e0.b] - ys[e0.a]) / l0 * s0;
      const gx = Math.floor(xs[v] / CELL), gy = Math.floor(ys[v] / CELL);
      for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const fj of grid.get(gk(gx + ax, gy + ay)) ?? []) {
        const f = edges[fj];
        if (!carriage[fj] || f.a === v || f.b === v || adj[v].some((ei) => edges[ei].way === f.way)) continue;
        const tw = ways[w0].tags, tf = ways[f.way].tags;
        if (level[w0] !== level[f.way] || isBridge(tw) !== isBridge(tf) || isTunnel(tw) !== isTunnel(tf)) continue;
        const lf = len(f) || 1, sf = travelDir(tf), vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
        // Встречное: направления движения противоположны
        if ((dx * vx + dy * vy) * sf > -SIDE_BY_SIDE_COS) continue;
        const t = (xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy;
        if (t < 0 || t > lf) continue;
        if (Math.abs((xs[v] - xs[f.a]) * -vy + (ys[v] - ys[f.a]) * vx) > (wOf[w0] + wOf[f.way]) / 2 + SIDE_BY_SIDE_TOL_M) continue;
        pairOf[v].push({ u: f.a, d: t, ei: fj }, { u: f.b, d: lf - t, ei: fj });
      }
    }
  }
  const cone = (sign: 1 | -1) => {
    const best = new Float64Array(n), src = new Float64Array(n);
    // Подъём или спуск от пешеходного моста или перехода идёт только по дорожкам: проезжую часть и рельсы, с которыми
    // дорожка связана (переход через улицу у спуска в подземный переход), он не тянет
    const fromPath = new Uint8Array(n);
    const heap = new MinHeap();
    for (let v = 0; v < n; v++) if (pinned[v] && height[v] * sign > 0) {
      best[v] = src[v] = height[v] * sign;
      fromPath[v] = adj[v].every((ei) => PATHS.has(ways[edges[ei].way].tags.highway)) ? 1 : 0;
      heap.push(v, -best[v]);
    }
    // Закреплённая высота встречного полотна — источник и здесь, в точке проекции (см. pairOf)
    for (let v = 0; v < n; v++) if (pinned[v] && height[v] * sign > 0) for (const { u, d, ei } of pairOf[v]) {
      const cand = height[v] * sign - grade[ei] / RAMP_EASE * d;
      if (pinned[u] || cand <= best[u]) continue;
      best[u] = cand; src[u] = height[v] * sign; fromPath[u] = 0;
      heap.push(u, -cand);
    }
    while (heap.size) {
      const [v, k] = heap.pop();
      if (-k < best[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v);
        if (pinned[u]) continue;
        // ни по проезжей части, ни в узел на ней
        if (fromPath[v] && adj[u].some((ej) => !PATHS.has(ways[edges[ej].way].tags.highway))) continue;
        // Лестница — своим крутым уклоном, без растяжки
        const cand = best[v] - (steps[ei] || railE0[ei] || transitionRamp(edges[ei].way) ? grade[ei] : grade[ei] / RAMP_EASE) * len(edges[ei]);
        if (cand <= best[u]) continue;
        // Стрелка у подножия подъёма остаётся на земле: подход начинается после неё (ответвление в парк не
        // задирается). Стрелка выше — часть подъёма: через неё проходит сам поднимающийся путь
        if (railJunction[u] && cand < RAIL_JUNCTION_GROUND_M) continue;
        best[u] = cand;
        src[u] = src[v];
        fromPath[u] = fromPath[v];
        heap.push(u, -cand);
      }
    }
    // Рельсы — постоянным уклоном (поезду нужен ровный подъём; S-кривая давала площадки на стыках подходов):
    // конус для них — с полным уклоном, а не / RAMP_EASE
    for (let v = 0; v < n; v++) {
      if (pinned[v] || !(best[v] > 0)) continue;
      if (railVertex[v]) continue;
      const t = best[v] / src[v]; best[v] = src[v] * t * t * (3 - 2 * t);
    }
    return best;
  };
  let up = cone(1), down = cone(-1);
  /** Предел высоты от наземного перекрёстка (см. ниже); держится и после сглаживания. */
  let junctionCap: (() => void) | undefined;
  /** Развилка под острым углом вровень (см. «Слияние и развилка»); повторяется после всех пределов высоты. */
  let mergeLevel: (() => void) | undefined;
  for (let v = 0; v < n; v++) if (!pinned[v]) height[v] = up[v] - down[v];
  // Перекрёсток наземных дорог (≥ 3 ветвей проезжей части), куда подход дошёл почти до земли, — на земле; подход
  // перед ним дотягивается до нуля круче (не круче ROAD_MAX_GRADE от перекрёстка)
  {
    const groundJ: number[] = [];
    /** Ровный участок, дуга, затем прямая ROAD_MAX_GRADE: наибольшая высота на расстоянии d от перекрёстка. */
    const junctionLim = (d: number) => {
      const x = Math.max(0, d - JUNCTION_FLAT_M);
      return ROAD_MAX_GRADE * (x < JUNCTION_EASE_M ? (x * x) / (2 * JUNCTION_EASE_M) : x - JUNCTION_EASE_M / 2);
    };
    // Перекрёсток на земле — только если подход успевает к нему спуститься: каждая закреплённая высота (край моста,
    // тоннеля) не выше предела на своём расстоянии. Иначе (мост в паре метров) — обрыв: перекрёсток часть подъёма
    const reachable = (v0: number) => {
      const dist = new Map<number, number>([[v0, 0]]), heap = new MinHeap();
      heap.push(v0, 0);
      while (heap.size) {
        const [v, k] = heap.pop();
        if (k > dist.get(v)!) continue;
        for (const ei of adj[v]) {
          const u = other(edges[ei], v), d = k + len(edges[ei]);
          if (d >= (dist.get(u) ?? Infinity) || d > 150) continue;
          if (pinned[u]) { if (Math.abs(height[u]) > junctionLim(d) + 0.05) return false; continue; }
          dist.set(u, d);
          heap.push(u, d);
        }
      }
      return true;
    };
    for (let v = 0; v < n; v++) {
      if (pinned[v] || height[v] === 0 || Math.abs(height[v]) >= ROAD_JUNCTION_GROUND_M) continue;
      let roads = 0, ok = true;
      for (const ei of adj[v]) {
        const w = edges[ei].way, tags = ways[w].tags;
        if (wayHeight[w] !== undefined || isRailTags(tags)) { ok = false; break; }
        if (!PATHS.has(tags.highway)) roads++;
      }
      if (ok && roads >= 3 && reachable(v)) groundJ.push(v);
    }
    if (groundJ.length) {
      for (const v of groundJ) { pinned[v] = 1; height[v] = 0; }
      up = cone(1); down = cone(-1);
      for (let v = 0; v < n; v++) if (!pinned[v]) height[v] = up[v] - down[v];
      // Предел от перекрёстка: |h| ≤ ROAD_MAX_GRADE × путь до него (по свободным вершинам)
      const dist = new Float64Array(n).fill(Infinity), heap = new MinHeap();
      for (const v of groundJ) { dist[v] = 0; heap.push(v, 0); }
      // Перекрёсток на земле у встречного полотна — предел и здесь, от точки проекции (если отсюда успеть к земле)
      for (const v of groundJ) for (const { u, d } of pairOf[v]) {
        if (pinned[u] || d >= dist[u] || !reachable(u)) continue;
        dist[u] = d; heap.push(u, d);
      }
      while (heap.size) {
        const [v, k] = heap.pop();
        if (k > dist[v]) continue;
        for (const ei of adj[v]) {
          const u = other(edges[ei], v), d = k + len(edges[ei]);
          if (pinned[u] || d >= dist[u] || PATHS.has(ways[edges[ei].way].tags.highway)) continue;
          dist[u] = d;
          heap.push(u, d);
        }
      }
      junctionCap = () => { for (let v = 0; v < n; v++) {
        if (pinned[v] || dist[v] === Infinity) continue;
        const lim = junctionLim(dist[v]);
        height[v] = Math.max(-lim, Math.min(lim, height[v]));
      } };
      junctionCap();
    }
  }

  // Подход, выходящий на землю в узле наземных дорог под острым углом, ложится на их полотно задолго до узла: на
  // земле он должен быть уже там, где его лента начинает накрывать ленты остальных дорог узла (иначе последние метры
  // висят над чужим полотном). Ровно — до этого места, дальше — обычный предел подхода. Считается по текущим высотам
  // при каждом применении предела (профиль подхода появляется только после сглаживания)
  {
    const junctionLim = (d: number) => {
      const x = Math.max(0, d - JUNCTION_FLAT_M);
      return ROAD_MAX_GRADE * (x < JUNCTION_EASE_M ? (x * x) / (2 * JUNCTION_EASE_M) : x - JUNCTION_EASE_M / 2);
    };
    let pairFloor: Float64Array | undefined;
    const approachCap = () => {
      const lim = new Float64Array(n).fill(Infinity);
      let any = false;
      for (let v = 0; v < n; v++) {
        if (height[v] !== 0) continue;
        const roads = adj[v].filter((ei) => !PATHS.has(ways[edges[ei].way].tags.highway) && !isRailTags(ways[edges[ei].way].tags));
        if (roads.length < 2) continue;
        const flatE = (ei: number) => height[edges[ei].a] === 0 && height[edges[ei].b] === 0;
        for (const ei of roads) {
          if (flatE(ei)) continue;
          const u = other(edges[ei], v), l = len(edges[ei]) || 1, ax = (xs[u] - xs[v]) / l, ay = (ys[u] - ys[v]) / l;
          const ha = roadWidth(ways[edges[ei].way].tags) / 2;
          let D = 0;
          for (const ej of roads) {
            if (ej === ei || !flatE(ej)) continue;
            const o = other(edges[ej], v), lo = len(edges[ej]) || 1, ox = (xs[o] - xs[v]) / lo, oy = (ys[o] - ys[v]) / lo;
            // Угол между ветвью и линией другой дороги (в любую сторону)
            const sn = Math.abs(ax * oy - ay * ox), cs = Math.abs(ax * ox + ay * oy);
            if (sn < Math.sin(10 * Math.PI / 180)) continue;
            D = Math.max(D, (roadWidth(ways[edges[ej].way].tags) / 2 + ha * cs) / sn);
          }
          D = Math.min(D, APPROACH_FLAT_MAX_M);
          if (D <= JUNCTION_FLAT_M) continue;
          // Ветвь — по своему пути до закреплённой высоты; предел — только если подход успевает спуститься
          const shift = D - JUNCTION_FLAT_M, way = edges[ei].way, chain: [number, number][] = [];
          let cur = ei, at = v, d = 0, ok = true;
          while (d < 200) {
            const w = other(edges[cur], at);
            d += len(edges[cur]);
            if (pinned[w]) { if (Math.abs(height[w]) > junctionLim(d - shift) + 0.05) ok = false; break; }
            chain.push([w, d]);
            const next = adj[w].find((ej) => ej !== cur && edges[ej].way === way);
            if (next === undefined) break;
            cur = next; at = w;
          }
          if (!ok) continue;
          for (const [w, dd] of chain) lim[w] = Math.min(lim[w], junctionLim(dd - shift));
          any = true;
        }
      }
      if (!any) return;
      // Предел встречного полотна — и здесь: в вершине — по проекциям на его отрезки (предел их концов плюс уклон на
      // расстояние до них), если отсюда успеть спуститься от своих закреплённых высот
      if (!pairFloor) {
        pairFloor = new Float64Array(n).fill(-Infinity);
        const heap = new MinHeap();
        for (let v = 0; v < n; v++) if (pinned[v] && height[v] > 0) { pairFloor[v] = height[v]; heap.push(v, -height[v]); }
        while (heap.size) {
          const [v, k] = heap.pop();
          if (-k < pairFloor[v]) continue;
          for (const ei of adj[v]) {
            const u = other(edges[ei], v), h = pairFloor[v] - ROAD_MAX_GRADE * len(edges[ei]);
            if (h <= 0 || h <= pairFloor[u]) continue;
            pairFloor[u] = h; heap.push(u, -h);
          }
        }
      }
      const own = Float64Array.from(lim);
      for (let v = 0; v < n; v++) {
        if (pinned[v]) continue;
        for (const { u, d } of pairOf[v]) {
          if (own[u] === Infinity) continue;
          const l = own[u] + ROAD_MAX_GRADE * d;
          if (l >= pairFloor[v] - 0.05) lim[v] = Math.min(lim[v], l);
        }
      }
      for (let v = 0; v < n; v++) if (lim[v] < Infinity && !pinned[v]) height[v] = Math.max(-lim[v], Math.min(lim[v], height[v]));
    };
    const prev = junctionCap;
    junctionCap = () => { prev?.(); approachCap(); };
  }

  // Путь под мостом не выше «полотно − настил − габарит»: подъём к своему мосту (насыпь, развязка) начинается после
  // эстакады над ним. Ограничение расходится от места пересечения с уклоном подхода — профиль без ступеньки
  const capUnder = () => {
    if (!underPairs.length) return;
    const lim = new Float64Array(n).fill(Infinity);
    /** Нижний путь, от которого пришёл предел: на полотно другого моста (поднятый путь) предел не переходит —
     * иначе ограничение от дорожки под эстакадой через общий узел опускало соседний мост (излом у стыка) */
    const seedWay = new Int32Array(n).fill(-1);
    const heap = new MinHeap();
    // Нижний путь, который сам вливается в этот мост (въезд на эстакаду, пересекающий в плане её соседнее полотно у
    // слияния), — не проходит под ним: не ограничиваем
    const groupNodes = new Map<number, Set<number>>();
    ways.forEach((w, wi) => { if (!raised(wi)) return; const s = groupNodes.get(group[wi]); if (s) for (const nd of w.nodes) s.add(nd); else groupNodes.set(group[wi], new Set(w.nodes)); });
    for (const { ei, ej, te, tf, dBase } of underPairs) {
      const e = edges[ei], f = edges[ej];
      const gn = groupNodes.get(group[e.way]);
      if (gn && ways[f.way].nodes.some((nd) => gn.has(nd))) continue;
      const deck = height[e.a] + (height[e.b] - height[e.a]) * te;
      const cap = deck - DECK_M - clearance(ways[f.way].tags) - dBase;
      const lf = len(f);
      for (const [v, d] of [[f.a, tf * lf], [f.b, (1 - tf) * lf]] as const) {
        const c = cap + (railE0[ej] ? grade[ej] : grade[ej] / RAMP_EASE) * d;
        if (c < lim[v]) { lim[v] = c; seedWay[v] = f.way; heap.push(v, c); }
      }
    }
    while (heap.size) {
      const [v, c] = heap.pop();
      if (c > lim[v]) continue;
      for (const ei of adj[v]) {
        // Рельсы — полным уклоном, как их подход (см. cone)
        const u = other(edges[ei], v), nc = c + (railE0[ei] ? grade[ei] : grade[ei] / RAMP_EASE) * len(edges[ei]), w = edges[ei].way;
        if (pinned[u] || nc >= lim[u]) continue;
        // (лестница-переход с моста на землю — не полотно)
        const deck = (x: number) => (wayHeight[x] ?? 0) > 0 && !transitionSteps.has(x) && x !== seedWay[v];
        if (deck(w) || adj[u].some((ej) => deck(edges[ej].way))) continue;
        lim[u] = nc;
        seedWay[u] = seedWay[v];
        heap.push(u, nc);
      }
    }
    for (let v = 0; v < n; v++) if (!pinned[v] && height[v] > lim[v]) height[v] = Math.max(lim[v], Math.min(height[v], 0));
  };
  capUnder();

  // --- Сглаживание вдоль линий: только подходы; полотно мостов (закреплённые вершины), развилки и концы держат
  // свою высоту — иначе короткий мост проседает к краям ниже габарита
  // Лестницу не сглаживаем: иначе её крутой уклон расплывётся на соседние дорожки
  // Вершина обычной дороги (без моста, тоннеля, уровня), лежащая до сглаживания на земле, на земле и остаётся: иначе
  // подъём соседнего пути через общий узел «затекал» на неё сглаживанием (сантиметры над землёй, потом — кочка
  // после пределов у перекрёстка, конец way/10631090)
  const groundHold = (v: number) => height[v] === 0 && adj[v].every((ei) => wayHeight[edges[ei].way] === undefined && !railE0[ei]);
  const nb = adj.map((es, v) => (es.length === 2 && !pinned[v] && !groundHold(v) && !es.some((ei) => steps[ei] || transitionRamp(edges[ei].way)) ? [other(edges[es[0]], v), other(edges[es[1]], v)] : undefined));
  const tmp = new Float64Array(n);
  for (let it = 0; it < SMOOTH_ITERATIONS; it++) {
    for (let v = 0; v < n; v++) { const p = nb[v]; tmp[v] = p ? height[v] * 0.5 + (height[p[0]] + height[p[1]]) * 0.25 : height[v]; }
    height.set(tmp);
  }
  junctionCap?.();

  /** Подъём пути от стрелки на земле — после выравнивания путей и ещё раз после последнего сглаживания. */
  let railSwitchCap: (() => void) | undefined;
  // --- Железная дорога между близкими мостами не ныряет на землю: перегон между двумя поднятыми точками (не дальше
  // RAIL_FILL_MAX_M) поднимается до прямой между ними. Горб моста без пересечений тут не остановка — он тоже на прямой
  {
    const railE = edges.map((e) => isRailTags(ways[e.way].tags));
    const railDeg = new Uint8Array(n);
    edges.forEach((e, ei) => { if (railE[ei]) { railDeg[e.a]++; railDeg[e.b]++; } });
    // Соседние параллельные пути (рядом, почти параллельно, с теми же уровнем и признаками моста/тоннеля) — на
    // одной высоте: свободная вершина поднимается до соседа. Разные теги — пути и правда расходятся по уровням
    const sameLevel = (a: number, b: number) => {
      const ta = ways[a].tags, tb = ways[b].tags;
      return level[a] === level[b] && isBridge(ta) === isBridge(tb) && isTunnel(ta) === isTunnel(tb);
    };
    const matchParallel = () => {
      const target = Float64Array.from(height);
      for (let v = 0; v < n; v++) {
        if (railDeg[v] === 0 || (pinned[v] && !humpHeight.has(v)) || !raisedChain[v]) continue;
        const own = adj[v].filter((ei) => railE[ei]);
        const e0 = edges[own[0]], l0 = len(e0) || 1, dx = (xs[e0.b] - xs[e0.a]) / l0, dy = (ys[e0.b] - ys[e0.a]) / l0;
        const gx = Math.floor(xs[v] / CELL), gy = Math.floor(ys[v] / CELL);
        for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const fj of grid.get(gk(gx + ax, gy + ay)) ?? []) {
          if (!railE[fj] || own.some((ei) => edges[ei].way === edges[fj].way) || !sameLevel(e0.way, edges[fj].way)) continue;
          const f = edges[fj], lf = len(f) || 1, vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
          if (Math.abs(dx * vx + dy * vy) < SIDE_BY_SIDE_COS) continue;
          const t = (xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy;
          if (t < 0 || t > lf || Math.abs((xs[v] - xs[f.a]) * -vy + (ys[v] - ys[f.a]) * vx) > RAIL_PARALLEL_M) continue;
          target[v] = Math.max(target[v], height[f.a] + (height[f.b] - height[f.a]) * (t / lf));
        }
      }
      height.set(target);
    };
    const done = new Uint8Array(edges.length);
    // Вершины цепочек, где есть свой мост (закреплённая поднятая вершина): только такие поднимаются по соседу. Иначе
    // путь, поднимающийся к своему мосту, по соседям каскадом поднимал бы весь парк путей на земле
    const raisedChain = new Uint8Array(n);
    // Цепочка — от развилки (конца) до развилки по вершинам с двумя рельсовыми отрезками. Опорные точки — закреплённые
    // вершины (полотно мостов: высота над пересечением — нижняя граница, не точная) и концы цепочки. По верхней
    // огибающей опорных точек: участок между соседними точками огибающей (не длиннее RAIL_FILL_MAX_M, обе выше
    // RAIL_FILL_MIN_M) поднимается до прямой — низкая точка между высокими (край моста, перегон) не даёт провала
    const topo = (v: number) => railDeg[v] !== 2;
    const fillChains = () => { done.fill(0); for (let s0 = 0; s0 < n; s0++) {
      if (!railDeg[s0] || !topo(s0)) continue;
      for (const e0 of adj[s0]) {
        if (!railE[e0] || done[e0]) continue;
        const vs = [s0], ds = [0];
        let v = s0, ei = e0, d = 0;
        for (;;) {
          done[ei] = 1;
          const u = other(edges[ei], v);
          d += len(edges[ei]);
          vs.push(u); ds.push(d);
          if (topo(u)) break;
          const next = adj[u].find((ej) => ej !== ei && railE[ej]);
          if (next === undefined) break;
          v = u; ei = next;
        }
        // Перегон без своего моста (парк путей, ответвление от подхода) не выравниваем: высоты у его концов — от
        // соседних подъёмов, не от его моста
        const s1 = vs[vs.length - 1];
        const betweenRaised = railJunction[s0] && railJunction[s1] && height[s0] > RAIL_FILL_MIN_M && height[s1] > RAIL_FILL_MIN_M;
        if (!betweenRaised && !vs.some((w) => pinned[w] && height[w] > RAIL_FILL_MIN_M)) continue;
        for (const w of vs) raisedChain[w] = 1;
        // Опорные: концы и закреплённые (не горб); верхняя огибающая — монотонной цепью
        const anchors: number[] = [], all: number[] = [];
        for (let i = 0; i < vs.length; i++) {
          if (i !== 0 && i !== vs.length - 1 && !(pinned[vs[i]] && !humpHeight.has(vs[i]))) continue;
          all.push(i);
          while (anchors.length >= 2) {
            const a = anchors[anchors.length - 2], b = anchors[anchors.length - 1];
            // b ниже прямой a–i — не на огибающей
            if ((height[vs[b]] - height[vs[a]]) * (ds[i] - ds[a]) <= (height[vs[i]] - height[vs[a]]) * (ds[b] - ds[a])) anchors.pop(); else break;
          }
          anchors.push(i);
        }
        const fill = (a: number, b: number) => {
          const ha = height[vs[a]], hb = height[vs[b]], span = ds[b] - ds[a];
          if (b - a < 2 || span > RAIL_FILL_MAX_M || ha <= RAIL_FILL_MIN_M || hb <= RAIL_FILL_MIN_M) return false;
          for (let i = a + 1; i < b; i++) height[vs[i]] = Math.max(height[vs[i]], ha + (hb - ha) * ((ds[i] - ds[a]) / span));
          return true;
        };
        for (let k = 1; k < anchors.length; k++) {
          const a = anchors[k - 1], b = anchors[k];
          // Огибающая не вышла (слишком длинный участок) — по соседним опорным точкам внутри
          if (!fill(a, b)) for (let m = all.indexOf(a) + 1; m < all.length && all[m] <= b; m++) fill(all[m - 1], all[m]);
        }
      }
    } };
    // Стрелка посреди поднятого перегона (съезд на насыпи между мостами) — на прямой между соседями по пути
    const liftJunctions = () => {
      for (let v = 0; v < n; v++) {
        if (!railJunction[v]) continue;
        const nb = adj[v].filter((ei) => railE[ei]).map((ei) => other(edges[ei], v)).filter((u) => raisedChain[u]);
        for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) height[v] = Math.max(height[v], (height[nb[i]] + height[nb[j]]) / 2);
      }
    };
    fillChains();
    for (let round = 0; round < 3; round++) { liftJunctions(); matchParallel(); fillChains(); }

    // Путь, уходящий со стрелки на земле к насыпи (подтянутый к высоте параллельного соседа), у стрелки на земле:
    // ровно — пока его лента накрывает ленты остальных путей стрелки (полуширины / синус угла, до APPROACH_FLAT_MAX_M),
    // дальше — с уклоном рельсов. Иначе он взлетает прямо из стрелки. Только если закреплённые высоты достижимы
    const railLim = (d: number) => {
      const x = Math.max(0, d - JUNCTION_FLAT_M);
      return RAIL_GRADE * (x < JUNCTION_EASE_M ? (x * x) / (2 * JUNCTION_EASE_M) : x - JUNCTION_EASE_M / 2);
    };
    const lim = new Float64Array(n).fill(Infinity);
    for (let v = 0; v < n; v++) {
      if (!railJunction[v] || pinned[v]) continue;
      const own = adj[v].filter((ei) => railE[ei]);
      // Стрелка на земле: хотя бы два её пути у неё на земле (саму стрелку могла приподнять liftJunctions)
      if (own.filter((ei) => Math.abs(height[other(edges[ei], v)]) <= 0.05).length < 2) continue;
      lim[v] = 0;
      const dir = (ei: number) => { const u = other(edges[ei], v), l = len(edges[ei]) || 1; return [(xs[u] - xs[v]) / l, (ys[u] - ys[v]) / l]; };
      for (const ei of own) {
        const [ax, ay] = dir(ei), ha = roadWidth(ways[edges[ei].way].tags) / 2;
        let D = 0;
        for (const ej of own) {
          if (ej === ei) continue;
          const [ox, oy] = dir(ej), sn = Math.abs(ax * oy - ay * ox), cs = Math.abs(ax * ox + ay * oy);
          if (sn < Math.sin(2 * Math.PI / 180)) continue;
          D = Math.max(D, (roadWidth(ways[edges[ej].way].tags) / 2 + ha * cs) / sn);
        }
        // Ровный участок не помещается до закреплённой высоты (мост близко) — подъём сразу от стрелки
        const full = Math.max(0, Math.min(D, APPROACH_FLAT_MAX_M) - JUNCTION_FLAT_M);
        for (const shift of full > 0 ? [full, 0] : [0]) {
          const chain: [number, number][] = [];
          let cur = ei, at = v, d = 0, ok = true;
          while (d < 400) {
            const w = other(edges[cur], at);
            d += len(edges[cur]);
            if (pinned[w]) { if (Math.abs(height[w]) > railLim(d - shift) + 0.05) ok = false; break; }
            chain.push([w, d]);
            if (railDeg[w] !== 2) break;
            const next = adj[w].find((ej) => ej !== cur && railE[ej]);
            if (next === undefined) break;
            cur = next; at = w;
          }
          if (!ok) continue;
          for (const [w, dd] of chain) lim[w] = Math.min(lim[w], railLim(dd - shift));
          break;
        }
      }
    }
    railSwitchCap = () => { for (let v = 0; v < n; v++) if (lim[v] < Infinity) height[v] = Math.max(-lim[v], Math.min(lim[v], height[v])); };
    railSwitchCap();

    // Пучок параллельных путей одной насыпи — единой плоскостью: каждый путь подходит к земле со своей стрелкой, и
    // профили соседей расходились на метры (ступени между лентами). Вершина поднятой цепочки опускается до высоты
    // соседнего параллельного пути поднятой цепочки (по пучку — до наименьшей), но не ниже, чем нужно, чтобы с
    // уклоном рельсов успеть подняться к закреплённым высотам (мостам) по своим путям
    const floor = new Float64Array(n).fill(-Infinity);
    {
      const heap = new MinHeap(), best = new Float64Array(n).fill(-Infinity);
      for (let v = 0; v < n; v++) if (pinned[v] && railDeg[v] && height[v] > 0) { best[v] = height[v]; heap.push(v, -height[v]); }
      while (heap.size) {
        const [v, k] = heap.pop();
        if (-k < best[v]) continue;
        for (const ei of adj[v]) {
          if (!railE[ei]) continue;
          const u = other(edges[ei], v), h = best[v] - RAIL_GRADE * len(edges[ei]);
          if (h <= 0 || h <= best[u]) continue;
          best[u] = h;
          heap.push(u, -h);
        }
      }
      floor.set(best);
    }
    // Опускаются только вершины цепочек, выходящих на землю, не дальше BUNDLE_GROUND_M от этого конца: главный ход по насыпи между
    // мостами, рядом с которым спускается парк путей, остаётся на своей высоте. Концы цепочки (стрелки) — нет: стрелка
    // съезда с главного хода — его вершина
    const toGround = new Uint8Array(n);
    {
      const seen = new Uint8Array(edges.length);
      for (let s0 = 0; s0 < n; s0++) {
        if (!railDeg[s0] || railDeg[s0] === 2) continue;
        for (const e0 of adj[s0]) {
          if (!railE[e0] || seen[e0]) continue;
          const vs = [s0], ds = [0];
          let v = s0, ei = e0;
          for (;;) {
            seen[ei] = 1;
            const u = other(edges[ei], v);
            vs.push(u); ds.push(ds[ds.length - 1] + len(edges[ei]));
            if (railDeg[u] !== 2) break;
            const next = adj[u].find((ej) => ej !== ei && railE[ej]);
            if (next === undefined) break;
            v = u; ei = next;
          }
          const last = vs.length - 1, total = ds[last];
          const g0 = Math.abs(height[vs[0]]) <= 0.05, g1 = Math.abs(height[vs[last]]) <= 0.05;
          for (let i = 1; i < last; i++) if ((g0 && ds[i] <= BUNDLE_GROUND_M) || (g1 && total - ds[i] <= BUNDLE_GROUND_M)) toGround[vs[i]] = 1;
        }
      }
    }
    for (let round = 0; round < 30; round++) {
      let changed = false;
      for (let v = 0; v < n; v++) {
        if (!railDeg[v] || pinned[v] || !raisedChain[v] || !toGround[v] || height[v] <= 0.05) continue;
        const own = adj[v].filter((ei) => railE[ei]);
        const e0 = edges[own[0]], l0 = len(e0) || 1, dx = (xs[e0.b] - xs[e0.a]) / l0, dy = (ys[e0.b] - ys[e0.a]) / l0;
        const gx = Math.floor(xs[v] / CELL), gy = Math.floor(ys[v] / CELL);
        let h = height[v];
        for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const fj of grid.get(gk(gx + ax, gy + ay)) ?? []) {
          const f = edges[fj];
          if (!railE[fj] || !raisedChain[f.a] || !raisedChain[f.b] || own.some((ei) => edges[ei].way === f.way) || !sameLevel(e0.way, f.way)) continue;
          const lf = len(f) || 1, vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
          if (Math.abs(dx * vx + dy * vy) < SIDE_BY_SIDE_COS) continue;
          const t = (xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy;
          if (t < 0 || t > lf || Math.abs((xs[v] - xs[f.a]) * -vy + (ys[v] - ys[f.a]) * vx) > RAIL_PARALLEL_M) continue;
          h = Math.min(h, height[f.a] + (height[f.b] - height[f.a]) * (t / lf));
        }
        h = Math.max(h, floor[v]);
        if (h < height[v] - 1e-3) { height[v] = h; changed = true; }
      }
      if (!changed) break;
    }
    // Без обрывов: опущенный путь, примыкающий к высокому, поднимается к нему с уклоном рельсов
    {
      const heap = new MinHeap();
      for (let v = 0; v < n; v++) if (railDeg[v] && height[v] > 0.05) heap.push(v, -height[v]);
      while (heap.size) {
        const [v, k] = heap.pop();
        if (-k < height[v]) continue;
        for (const ei of adj[v]) {
          if (!railE[ei]) continue;
          const u = other(edges[ei], v), h = height[v] - RAIL_GRADE * len(edges[ei]);
          if (pinned[u] || h <= height[u] + 1e-3) continue;
          height[u] = h;
          heap.push(u, -h);
        }
      }
    }
  }
  capUnder();

  // --- Слияние и развилка (две ветки сходятся под острым углом в один путь): боковая ветка выходит на высоту основной
  // заранее — последние MERGE_M идёт с ней вровень, ещё MERGE_M перед этим плавно к ней подводится. Иначе ветка
  // приходит в узел под углом и ленты на стыке расходятся по высоте
  {
    const out = (v: number, ei: number): [number, number] => {
      const u = other(edges[ei], v), l = len(edges[ei]) || 1;
      return [(xs[u] - xs[v]) / l, (ys[u] - ys[v]) / l];
    };
    /** Вершины ветки от v по отрезку ei (по вершинам с двумя отрезками), с расстоянием от v, до limit. */
    const walk = (v: number, ei: number, limit: number) => {
      const res: { v: number; d: number }[] = [{ v, d: 0 }];
      let d = 0;
      for (;;) {
        const u = other(edges[ei], v);
        d += len(edges[ei]);
        res.push({ v: u, d });
        if (d >= limit || adj[u].length !== 2) break;
        ei = adj[u][0] === ei ? adj[u][1] : adj[u][0];
        v = u;
      }
      return res;
    };
    const at = (list: { v: number; d: number }[], d: number, h: Float64Array) => {
      for (let i = 1; i < list.length; i++) if (list[i].d >= d) {
        const a = list[i - 1], b = list[i], t = (d - a.d) / ((b.d - a.d) || 1);
        return h[a.v] + (h[b.v] - h[a.v]) * t;
      }
      return undefined;
    };
    const cos = Math.cos(MERGE_ANGLE * Math.PI / 180);
    mergeLevel = () => {
    const base = Float64Array.from(height);
    for (let v = 0; v < n; v++) {
      const es = adj[v];
      if (es.length !== 3 || es.some((ei) => PATHS.has(ways[edges[ei].way].tags.highway) || isRailTags(ways[edges[ei].way].tags))) continue;
      const d = es.map((ei) => out(v, ei));
      let best: [number, number] | undefined, bestDot = cos;
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const dot = d[i][0] * d[j][0] + d[i][1] * d[j][1]; if (dot > bestDot) { bestDot = dot; best = [i, j]; } }
      if (!best) continue;
      const k = 3 - best[0] - best[1];
      // Основная — та из двух, что продолжает третий путь прямее
      const straight = (i: number) => -(d[i][0] * d[k][0] + d[i][1] * d[k][1]);
      const [main, side] = straight(best[0]) >= straight(best[1]) ? best : [best[1], best[0]];
      const ref = walk(v, es[main], 2 * MERGE_M), sideW = walk(v, es[side], 2 * MERGE_M);
      // Обе ветки — подходы (основная не закреплена: не настил): на общем участке обе по меньшей по модулю отметке —
      // ни одна не выше своего предела (подход к наземному узлу) и обе вровень. Иначе боковая — по основной
      const common = (list: typeof ref, dist: number) => {
        const hm = at(ref, dist, base), hs = at(sideW, dist, base);
        if (hm === undefined || hs === undefined) return undefined;
        return Math.abs(hm) <= Math.abs(hs) ? hm : hs;
      };
      const mainFree = ref.every(({ v: w }, i) => i === 0 || !pinned[w]);
      for (const { v: w, d: dist } of sideW) {
        if (dist === 0 || adj[w].length > 2) continue;
        const href = mainFree ? common(sideW, dist) : at(ref, dist, base);
        if (href === undefined) continue;
        const k2 = dist <= MERGE_M ? 1 : Math.max(0, 1 - (dist - MERGE_M) / MERGE_M);
        height[w] = base[w] + (href - base[w]) * k2;
      }
      if (mainFree) for (const { v: w, d: dist } of ref) {
        if (dist === 0 || adj[w].length > 2) continue;
        const href = common(ref, dist);
        if (href === undefined) continue;
        const k2 = dist <= MERGE_M ? 1 : Math.max(0, 1 - (dist - MERGE_M) / MERGE_M);
        height[w] = base[w] + (href - base[w]) * k2;
      }
    }
    };
    mergeLevel();
  }

  // --- Общий профиль параллельных подходов: встречные проезжие части и тротуары одной насыпи поднимаются каждая к
  // своему мосту, а их мосты начинаются не напротив — профили расходятся на метр-полтора, ленты не стыкуются (щель
  // и боковые стенки посреди насыпи). Вершина подхода поднимается до соседней параллельной ленты рядом (не выше
  // RAMP_MATCH_DH_M разницы); вершины на земле не трогаем (подножие остаётся на месте), кроме тротуаров
  {
    const wOf = ways.map((w) => roadWidth(w.tags));
    const dirAt = (v: number): [number, number] | undefined => {
      let dx = 0, dy = 0;
      for (const ei of adj[v]) {
        const e = edges[ei], s = e.a === v ? 1 : -1, l = len(e) || 1;
        const tx = (xs[e.b] - xs[e.a]) / l * s, ty = (ys[e.b] - ys[e.a]) / l * s;
        // Направления «наружу» из v: второй отрезок разворачиваем, чтобы складывались, а не гасили друг друга
        if (dx * tx + dy * ty < 0) { dx -= tx; dy -= ty; } else { dx += tx; dy += ty; }
      }
      const l = Math.hypot(dx, dy);
      return l ? [dx / l, dy / l] : undefined;
    };
    const target = new Float64Array(n);
    for (let round = 0; round < 2; round++) {
      target.set(height);
      for (let v = 0; v < n; v++) {
        // Рельсы — без этого: соседние пути у стрелки шли бы общей площадкой (их выравнивает свой блок выше)
        if (pinned[v] || !adj[v].length || railVertex[v]) continue;
        const wv = edges[adj[v][0]].way;
        // На земле поднимается только тротуар вдоль проезжей части: его отдельный путь не связан с подходом по сети
        const onGround = height[v] <= GROUND_EPS;
        if (onGround && ways[wv].tags.footway !== 'sidewalk') continue;
        const d = dirAt(v);
        if (!d) continue;
        const gx = Math.floor(xs[v] / CELL), gy = Math.floor(ys[v] / CELL);
        for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const fj of grid.get(gk(gx + ax, gy + ay)) ?? []) {
          const f = edges[fj];
          if (adj[v].some((ei) => edges[ei].way === f.way)) continue;
          if (isRailTags(ways[f.way].tags)) continue;
          // Мосты разных уровней рядом (въезд layer=1 вдоль эстакады layer=2) — разные полотна, не одна насыпь
          if (isBridge(ways[wv].tags) && isBridge(ways[f.way].tags) && roadLevel(ways[wv].tags) !== roadLevel(ways[f.way].tags)) continue;
          // Тротуар на земле поднимается только к подходу проезжей части, не к отдельному пешеходному мосту рядом
          if (onGround && PATHS.has(ways[f.way].tags.highway)) continue;
          const lf = len(f) || 1, vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
          if (Math.abs(d[0] * vx + d[1] * vy) < SIDE_BY_SIDE_COS) continue;
          const t = (xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy;
          if (t < 0 || t > lf) continue;
          const off = Math.abs((xs[v] - xs[f.a]) * -vy + (ys[v] - ys[f.a]) * vx);
          if (off > (wOf[wv] + wOf[f.way]) / 2 + SIDE_BY_SIDE_TOL_M) continue;
          const hf = height[f.a] + (height[f.b] - height[f.a]) * (t / lf);
          if (hf > height[v] && hf - height[v] <= RAMP_MATCH_DH_M) target[v] = Math.max(target[v], hf);
        }
      }
      height.set(target);
    }
    for (let it = 0; it < SMOOTH_ITERATIONS / 2; it++) {
      for (let v = 0; v < n; v++) { const p = nb[v]; tmp[v] = p ? height[v] * 0.5 + (height[p[0]] + height[p[1]]) * 0.25 : height[v]; }
      height.set(tmp);
    }
  }

  roadStage('ширины');
  // --- Какие отрезки рисуем: неплоские пути целиком, подходы — пока они над (под) землёй
  // Ровный выход к наземному перекрёстку — после всех сглаживаний
  junctionCap?.();
  railSwitchCap?.();
  mergeLevel?.();

  // --- Площадки стыков: в узле, где сходятся три и больше пути (дороги с дорогами, рельсы с рельсами), все ветки на
  // длине, где их ленты перекрывают ленты соседних веток (полуширины / синус угла, + запас), лежат в одной плоскости.
  // Плоскость — через узел, с уклоном сквозного пути (пара веток почти по прямой), иначе ровная. Дальше от края
  // площадки ветка уходит на свою высоту не круче своего уклона. Ветка, упёршаяся в закреплённую высоту (мост), не
  // успевающую к плоскости, — площадка на ней короче. Углы лент в зоне площадки — тоже в её плоскости (ниже)
  type Pad = { x: number; y: number; h: number; gx: number; gy: number };
  // Встречное полотно ниже (его мост кончается раньше, у него перекрёсток на земле) — и это опускается к нему, не ниже
  // своего предела (подняться с уклоном дороги к своему мосту). До площадок стыков: узел слияния на высоте встречного,
  // площадка строится уже от неё (way/71912543 у way/218245861 спускался на 60 м позже). Сдвиг вниз гаснет вдоль
  // линии (PAIR_SHIFT_RATE), а не по вершинам — без волн
  const prePair = (partnerH: Float64Array) => {
    const floor = new Float64Array(n).fill(-Infinity);
    const heap = new MinHeap();
    // Полотно моста на своей высоте (и свободный край, пока ровный) — опора: рампа от него не круче уклона дороги (иначе трамплин у моста)
    const deckV = (v: number) => pinned[v] || adj[v].some((ei) => { const h = wayHeight[edges[ei].way] ?? 0; return h > 0 && height[edges[ei].a] >= h - 0.05 && height[edges[ei].b] >= h - 0.05; });
    for (let v = 0; v < n; v++) if (deckV(v)) { floor[v] = height[v]; heap.push(v, -height[v]); }
    while (heap.size) {
      const [v, k] = heap.pop();
      if (-k < floor[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v), h = floor[v] - ROAD_GRADE * len(edges[ei]);
        if (h <= floor[u]) continue;
        floor[u] = h; heap.push(u, -h);
      }
    }
    const shift = new Float64Array(n).fill(Infinity);
    for (let v = 0; v < n; v++) {
      if (deckV(v) || !pairOf[v].length || height[v] <= GROUND_EPS) continue;
      let nb = Infinity;
      for (let k = 0; k < pairOf[v].length; k += 2) {
        const p = pairOf[v][k], q = pairOf[v][k + 1], t = p.d / ((p.d + q.d) || 1);
        nb = Math.min(nb, partnerH[p.u] + (partnerH[q.u] - partnerH[p.u]) * t);
      }
      const target = Math.max(nb, floor[v], 0);
      if (target < height[v] - 0.05) shift[v] = target - height[v];
    }
    for (let it = 0; it < 8; it++) for (let v = 0; v < n; v++) {
      if (deckV(v) || adj[v].length !== 2) continue;
      const p = shift[other(edges[adj[v][0]], v)], q = shift[other(edges[adj[v][1]], v)];
      if (Number.isFinite(p) && Number.isFinite(q)) shift[v] = Math.min(shift[v], (p + q) / 2);
    }
    for (let v = 0; v < n; v++) if (Number.isFinite(shift[v])) heap.push(v, shift[v]);
    while (heap.size) {
      const [v, k] = heap.pop();
      if (k !== shift[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v), c = shift[v] + PAIR_SHIFT_RATE * len(edges[ei]);
        if (deckV(u) || c >= 0 || c >= shift[u]) continue;
        shift[u] = c; heap.push(u, c);
      }
    }
    for (let v = 0; v < n; v++) if (!deckV(v) && shift[v] < 0) height[v] = Math.min(height[v], Math.max(height[v] + shift[v], floor[v], 0));
      // Затем наоборот: полотно ниже встречного (его мост кончается раньше, а встречному ниже нельзя) поднимается к нему —
    // не выше, чем успеть с уклоном дороги к закреплённым высотам и перекрёсткам на земле впереди (way/156362689 и
    // way/218245861 шли на 2 м ниже встречного way/424210187)
    const ceil = new Float64Array(n).fill(Infinity);
    for (let v = 0; v < n; v++) if (pinned[v]) { ceil[v] = height[v]; heap.push(v, height[v]); }
    while (heap.size) {
      const [v, k] = heap.pop();
      if (k > ceil[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v), c = ceil[v] + ROAD_GRADE * len(edges[ei]);
        if (c >= ceil[u]) continue;
        ceil[u] = c; heap.push(u, c);
      }
    }
    const rise = new Float64Array(n).fill(-Infinity);
    for (let v = 0; v < n; v++) {
      if (deckV(v) || !pairOf[v].length) continue;
      let nb = -Infinity;
      for (let k = 0; k < pairOf[v].length; k += 2) {
        const p = pairOf[v][k], q = pairOf[v][k + 1], t = p.d / ((p.d + q.d) || 1);
        const h = partnerH[p.u] + (partnerH[q.u] - partnerH[p.u]) * t, f = Math.max(floor[p.u], 0) + (Math.max(floor[q.u], 0) - Math.max(floor[p.u], 0)) * t;
        // Только к соседу на его пределе (спускается с полным уклоном от своего моста, ниже ему нельзя): полотно держит
        // уровень и спускается вровень с ним. К любому выше — нет: оба тянулись бы друг к другу и менялись местами (волны)
        if (h <= f + 0.05) nb = Math.max(nb, h);
      }
      const target = Math.min(nb, ceil[v]);
      if (target > height[v] + 0.05) rise[v] = target - height[v];
    }
    for (let it = 0; it < 8; it++) for (let v = 0; v < n; v++) {
      if (deckV(v) || adj[v].length !== 2) continue;
      const p = rise[other(edges[adj[v][0]], v)], q = rise[other(edges[adj[v][1]], v)];
      if (Number.isFinite(p) && Number.isFinite(q)) rise[v] = Math.max(rise[v], (p + q) / 2);
    }
    for (let v = 0; v < n; v++) if (Number.isFinite(rise[v])) heap.push(v, -rise[v]);
    while (heap.size) {
      const [v, k] = heap.pop();
      if (-k !== rise[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v), c = rise[v] - PAIR_SHIFT_RATE * len(edges[ei]);
        if (deckV(u) || c <= 0 || c <= rise[u]) continue;
        rise[u] = c; heap.push(u, -c);
      }
    }
    for (let v = 0; v < n; v++) if (!deckV(v) && rise[v] > 0) height[v] = Math.max(height[v], Math.min(height[v] + rise[v], ceil[v]));
  };
  /** Высоты до площадок: что изменили площадки — переносится на встречное полотно (ниже). */
  const pads: Pad[] = [];
  /** Площадка вершины (в её зоне), −1 — нет. */
  const padOf = new Int32Array(n).fill(-1);
  const runPads = () => {
    pads.length = 0; padOf.fill(-1);
    const zOf = (p: Pad, x: number, y: number) => p.h + p.gx * (x - p.x) + p.gy * (y - p.y);
    for (let v = 0; v < n; v++) {
      for (const rail of [false, true]) {
        const arms = adj[v].filter((ei) => isRailTags(ways[edges[ei].way].tags) === rail && !PATHS.has(ways[edges[ei].way].tags.highway));
        if (arms.length < 3) continue;
        const dir = (ei: number) => { const u = other(edges[ei], v), l = len(edges[ei]) || 1; return [(xs[u] - xs[v]) / l, (ys[u] - ys[v]) / l]; };
        const hw = (ei: number) => roadWidth(ways[edges[ei].way].tags) / 2;
        // Ветка: вершины по своему пути (через вершины без развилок) до PAD_MAX_M + разгон
        const walkArm = (ei: number, limit: number) => {
          const res: { w: number; d: number }[] = [];
          let cur = ei, at = v, d = 0;
          while (d < limit) {
            const w = other(edges[cur], at);
            d += len(edges[cur]);
            res.push({ w, d });
            const next = adj[w].find((ej) => ej !== cur && edges[ej].way === edges[cur].way) ?? (adj[w].length === 2 ? adj[w].find((ej) => ej !== cur) : undefined);
            if (next === undefined || adj[w].length > 2 && edges[next].way !== edges[cur].way) break;
            cur = next; at = w;
          }
          return res;
        };
        const grade = rail ? RAIL_GRADE : ROAD_GRADE;
        const armD = arms.map((ei) => {
          const [ax, ay] = dir(ei);
          let D = 0;
          for (const ej of arms) {
            if (ej === ei) continue;
            const [ox, oy] = dir(ej), dot = ax * ox + ay * oy;
            // Ветка в другую сторону (продолжение пути за узлом, тупой угол) — ленты за узлом не перекрываются: зона —
            // на полширины соседней (а не до PAD_MAX_M, как у почти параллельных: way/218245861 за узлом с
            // way/218245871 лежал на земле 60 м)
            if (dot <= 0) { D = Math.max(D, hw(ej)); continue; }
            const sn = Math.max(Math.abs(ax * oy - ay * ox), Math.sin(PAD_MIN_ANGLE * Math.PI / 180));
            D = Math.max(D, (hw(ej) + hw(ei) * dot) / sn);
          }
          return Math.min(PAD_MAX_M, D + PAD_MARGIN_M);
        });
        const walks = arms.map((ei, i) => walkArm(ei, armD[i] + PAD_RAMP_M));
        // Всё на земле — площадка и так ровная
        if (Math.abs(height[v]) < 0.01 && walks.every((wk) => wk.every(({ w }) => Math.abs(height[w]) < 0.01))) continue;
        // Сквозной путь: пара веток почти по прямой — уклон плоскости вдоль неё. Узел на земле — площадка ровная (иначе
        // ветка на земле напротив поднимающейся уходила бы под землю)
        let gx = 0, gy = 0, bestDot = -Math.cos(PAD_THROUGH_ANGLE * Math.PI / 180);
        if (Math.abs(height[v]) >= GROUND_EPS) for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) {
          const [ax, ay] = dir(arms[i]), [bx, by] = dir(arms[j]), dot = ax * bx + ay * by;
          if (dot > bestDot) continue;
          bestDot = dot;
          const at = (wk: typeof walks[0], D: number) => wk.find((q) => q.d >= D) ?? wk[wk.length - 1];
          const pa = at(walks[i], armD[i]), pb = at(walks[j], armD[j]);
          if (!pa || !pb) continue;
          const ux = (xs[pa.w] - xs[pb.w]), uy = (ys[pa.w] - ys[pb.w]), l2 = ux * ux + uy * uy;
          if (l2 < 1) continue;
          const s = (height[pa.w] - height[pb.w]) / l2;
          gx = s * ux; gy = s * uy;
        }
        // Узел почти на земле (подъём только начинается) — площадка ровно на земле: иначе она в паре сантиметров над
        // землёй, наклонная, и полотно у перекрёстка распадалось на несколько плоскостей
        const nearGround = !pinned[v] && Math.abs(height[v]) < PAD_GROUND_M;
        const pad: Pad = { x: xs[v], y: ys[v], h: nearGround ? 0 : height[v], gx: nearGround ? 0 : gx, gy: nearGround ? 0 : gy }, pi = pads.length;
        pads.push(pad);
        if (!pinned[v]) height[v] = pad.h;
        padOf[v] = pi;
        walks.forEach((wk, i) => {
          let D = armD[i];
          // Упор на ветке — закреплённая высота (мост) или другой узел (три и больше отрезков): его высоту площадка не
          // трогает. Не успеть к нему от края площадки — площадка на ветке короче; не успеть и от самого узла — ветка
          // остаётся своим профилем (иначе узел у соседнего перекрёстка проваливался к площадке на земле, ТТК у
          // way/301160868 и way/11651355 — с 5 м до 1.6 м, а у моста way/23581490 — стенка 2 м)
          // (и начало чужого моста — его свободный край: иначе рампа от площадки уходила вниз прямо от края, трамплин
          // у моста way/23016323 перед way/424210187; свой мост ветки спускается дальше с ней)
          const armWay = edges[arms[i]].way;
          const stop = wk.findIndex(({ w }) => pinned[w] || adj[w].length > 2 || adj[w].some((ej) => { const h = wayHeight[edges[ej].way] ?? 0; return edges[ej].way !== armWay && h > 0 && height[edges[ej].a] >= h - 0.05 && height[edges[ej].b] >= h - 0.05; }));
          if (stop >= 0) {
            const { w, d } = wk[stop], dz = Math.abs(height[w] - zOf(pad, xs[w], ys[w]));
            if (dz > 0.05) D = Math.min(D, d - dz / grade);
            if (D < 0) return;
            // Успеть надо от края зоны (её высоты на плоскости там), а не от продолжения плоскости до упора: на рампе
            // наклонная плоскость у упора почти на его высоте, а край зоны — ниже (трамплин перед мостом way/23016323)
            const zAt = (dd: number) => { let z = pad.h; for (const r of wk) { if (r.d > dd) break; z = zOf(pad, xs[r.w], ys[r.w]); } return z; };
            const lastIn = (dd: number) => { let x = 0; for (const r of wk) { if (r.d > dd) break; x = r.d; } return x; };
            while (D > 0 && Math.abs(height[w] - zAt(D)) > grade * (d - lastIn(D)) + 0.05) D -= 1;
            // разгон — от последней вершины зоны
            if (D < armD[i]) D = lastIn(D);
          }
          let edgeZ = pad.h;
          for (let k = 0; k < wk.length; k++) {
            const { w, d } = wk[k];
            if (k === stop) break;
            // Наклонная плоскость не уходит под землю (площадка слияния на рампе тянулась на 60 м и у подножия way/71912543
            // была на −0.4 м): зона на ветке кончается там, где плоскость доходит до земли
            if (d <= D && pad.h >= 0 && zOf(pad, xs[w], ys[w]) < 0) D = d - 1e-6;
            if (d <= D) { height[w] = zOf(pad, xs[w], ys[w]); edgeZ = height[w]; padOf[w] = pi; continue; }
            const lim = grade * (d - D);
            const h = Math.max(edgeZ - lim, Math.min(edgeZ + lim, height[w]));
            if (h === height[w] && d > D + PAD_RAMP_M / 2) break;
            height[w] = h;
          }
        });
      }
    }
  };
  // Встречные полотна и площадки — в два прохода: выравнивание пар до площадок, площадки; затем выравнивание заново от
  // исходных высот, но по высотам встречного после его площадок (площадка на земле у одного полотна — встречное тоже
  // опускается к ней, насколько позволяет его мост), и площадки заново (way/156362689 и way/424210187 у way/218245861)
  prePair(height);
  const beforePads = Float64Array.from(height);
  runPads();
  const afterPads1 = Float64Array.from(height);
  height.set(beforePads);
  prePair(afterPads1);
  const prePad = Float64Array.from(height);
  runPads();
  // Встречное полотно — вслед за площадкой: ветка, которую площадка опустила, задаёт предел и соседнему
  // полотну в точках его проекции (её новая высота плюс уклон дороги на расстояние до них), если оно от своих
  // закреплённых высот успевает (подход у перекрёстка на земле ложится на землю раньше — и встречный тоже)
  {
    const floor = new Float64Array(n).fill(-Infinity);
    const heap = new MinHeap();
    const deckV = (v: number) => pinned[v] || adj[v].some((ei) => { const h = wayHeight[edges[ei].way] ?? 0; return h > 0 && height[edges[ei].a] >= h - 0.05 && height[edges[ei].b] >= h - 0.05; });
    for (let v = 0; v < n; v++) if (deckV(v)) { floor[v] = height[v]; heap.push(v, -height[v]); }
    while (heap.size) {
      const [v, k] = heap.pop();
      if (-k < floor[v]) continue;
      for (const ei of adj[v]) {
        const u = other(edges[ei], v), h = floor[v] - ROAD_GRADE * len(edges[ei]);
        if (h <= floor[u]) continue;
        floor[u] = h; heap.push(u, -h);
      }
    }
    // Предел и подъём — полем вдоль своей линии (от вершин с парой расходятся с уклоном дороги), а не по отдельным
    // вершинам: соседние вершины с парой и без неё иначе шли бы через одну вверх-вниз (волны у подножия)
    const spread = (seed: Float64Array, dir: 1 | -1, rate = ROAD_GRADE) => {
      const heap = new MinHeap();
      for (let v = 0; v < n; v++) if (Number.isFinite(seed[v])) heap.push(v, seed[v] * dir);
      while (heap.size) {
        const [v, k] = heap.pop();
        if (k !== seed[v] * dir) continue;
        for (const ei of adj[v]) {
          const u = other(edges[ei], v), c = seed[v] + dir * rate * len(edges[ei]);
          if (pinned[u] || padOf[u] >= 0 || c * dir >= seed[u] * dir) continue;
          seed[u] = c; heap.push(u, c * dir);
        }
      }
    };
    const pairAt = (v: number, h: Float64Array, pick: (was: number, now: number) => number | undefined) => {
      let r: number | undefined;
      for (let k = 0; k < pairOf[v].length; k += 2) {
        const a = pairOf[v][k], b = pairOf[v][k + 1], t = a.d / ((a.d + b.d) || 1);
        const x = pick(prePad[a.u] + (prePad[b.u] - prePad[a.u]) * t, h[a.u] + (h[b.u] - h[a.u]) * t);
        if (x !== undefined) r = r === undefined ? x : Math.min(r, x);
      }
      return r;
    };
    // Высота соседа в точке проекции — до площадок и после (две записи на отрезок: его концы a и b)
    const hi = new Float64Array(n).fill(Infinity);
    for (let v = 0; v < n; v++) {
      if (pinned[v] || padOf[v] >= 0 || !pairOf[v].length) continue;
      const x = pairAt(v, height, (was, now) => (now < was - 1e-3 ? now : undefined));
      if (x !== undefined && x < height[v]) hi[v] = x;
    }
    // Вершина без пары между вершинами с парой — предел по прямой между ними (иначе через одну 0 и полметра)
    for (let it = 0; it < 8; it++) for (let v = 0; v < n; v++) {
      if (pinned[v] || padOf[v] >= 0 || adj[v].length !== 2) continue;
      const a = hi[other(edges[adj[v][0]], v)], b = hi[other(edges[adj[v][1]], v)];
      if (Number.isFinite(a) && Number.isFinite(b)) hi[v] = Math.min(hi[v], (a + b) / 2);
    }
    // Не высоту, а сдвиг вниз — он гаснет вдоль линии (PAIR_SHIFT_RATE на метр): форма своего профиля сохраняется,
    // без залома там, где вершина с парой опущена, а соседняя без пары нет (конец way/10631090)
    const shift = new Float64Array(n).fill(Infinity);
    for (let v = 0; v < n; v++) if (hi[v] < height[v]) shift[v] = hi[v] - height[v];
    spread(shift, 1, PAIR_SHIFT_RATE);
    const next = Float64Array.from(height);
    for (let v = 0; v < n; v++) if (!deckV(v) && padOf[v] < 0 && shift[v] < 0) next[v] = Math.min(height[v], Math.max(height[v] + shift[v], floor[v], 0));
    // Наоборот: свою ветку площадка опустила, а соседнее полотно за ней не может (ему подниматься к своему мосту) —
    // ветка остаётся вровень с соседом (не выше, чем была до площадки)
    const lo = new Float64Array(n).fill(-Infinity);
    for (let v = 0; v < n; v++) {
      if (pinned[v] || padOf[v] >= 0 || next[v] >= prePad[v] - 1e-3 || !pairOf[v].length) continue;
      let nb = -Infinity;
      for (let k = 0; k < pairOf[v].length; k += 2) {
        const a = pairOf[v][k], b = pairOf[v][k + 1], t = a.d / ((a.d + b.d) || 1);
        nb = Math.max(nb, next[a.u] + (next[b.u] - next[a.u]) * t);
      }
      if (nb > next[v] + 0.05) lo[v] = Math.min(prePad[v], nb);
    }
    for (let it = 0; it < 8; it++) for (let v = 0; v < n; v++) {
      if (pinned[v] || padOf[v] >= 0 || adj[v].length !== 2) continue;
      const a = lo[other(edges[adj[v][0]], v)], b = lo[other(edges[adj[v][1]], v)];
      if (Number.isFinite(a) && Number.isFinite(b)) lo[v] = Math.max(lo[v], Math.min((a + b) / 2, prePad[v]));
    }
    const rise = new Float64Array(n).fill(-Infinity);
    for (let v = 0; v < n; v++) if (lo[v] > next[v]) rise[v] = lo[v] - next[v];
    spread(rise, -1, PAIR_SHIFT_RATE);
    // Не выше, чем отсюда успеть с уклоном дороги к закреплённым высотам и площадкам (перекрёсток на земле впереди:
    // поднятый вслед за встречным way/156362689 обрывался на 2.6 м в узле с way/218245861)
    const ceil = new Float64Array(n).fill(Infinity);
    {
      const heap = new MinHeap();
      for (let v = 0; v < n; v++) if (pinned[v] || padOf[v] >= 0) { ceil[v] = next[v]; heap.push(v, next[v]); }
      while (heap.size) {
        const [v, k] = heap.pop();
        if (k > ceil[v]) continue;
        for (const ei of adj[v]) {
          const u = other(edges[ei], v), c = ceil[v] + ROAD_GRADE * len(edges[ei]);
          if (c >= ceil[u]) continue;
          ceil[u] = c; heap.push(u, c);
        }
      }
    }
    for (let v = 0; v < n; v++) if (!pinned[v] && padOf[v] < 0 && rise[v] > 0) next[v] = Math.max(next[v], Math.min(prePad[v], next[v] + rise[v], ceil[v]));
    height.set(next);
  }
  // Без одиночных бугров: свободная вершина дороги не выше обеих соседних по пути (подтянутая раньше к параллельному
  // соседу вершина оставалась бугром, когда соседей потом опустили площадка и встречное полотно — конец way/10631090)
  for (let it = 0; it < 10; it++) {
    let flat = false;
    for (let v = 0; v < n; v++) {
      if (pinned[v] || padOf[v] >= 0 || adj[v].length !== 2 || adj[v].some((ei) => isRailTags(ways[edges[ei].way].tags))) continue;
      const a = height[other(edges[adj[v][0]], v)], b = height[other(edges[adj[v][1]], v)], m = Math.max(a, b);
      if (height[v] > m + 0.02) { height[v] = m; flat = true; }
    }
    if (!flat) break;
  }
  // Indoor-дорожки без явно заданного перехода — горизонтальные площадки.
  // Работаем с общими вершинами графа, чтобы прилегающие пандусы сохраняли стык.
  // Лифт уже имеет отдельные вершины на разных отметках и здесь не склеивается.
  {
    const parent = new Int32Array(n).fill(-1);
    const find = (v: number): number => { let r=v; while(parent[r]!==r)r=parent[r]; while(parent[v]!==v){const next=parent[v];parent[v]=r;v=next;}return r; };
    for(const e of edges)if(flatIndoor[e.way]){
      if(parent[e.a]<0)parent[e.a]=e.a;if(parent[e.b]<0)parent[e.b]=e.b;
      parent[find(e.b)]=find(e.a);
    }
    const planes = new Map<number, { building?: number; explicit?: number; fallback: number }>();
    const floors = ways.map((_, wi) => [...floorVotes.get(wi) ?? []].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0]);
    for(const e of edges)if(flatIndoor[e.way]){
      const root=find(e.a),p=planes.get(root)??{fallback:-Infinity};
      const levels=parseLevels(ways[e.way].tags.level);
      const buildingFloor = floors[e.way];
      if (buildingFloor !== undefined) p.building = Math.max(p.building ?? -Infinity, buildingFloor);
      if(levels.length===1)p.explicit=Math.max(p.explicit??-Infinity,levels[0]*LEVEL_HEIGHT);
      p.fallback=Math.max(p.fallback,base[e.a]+height[e.a],base[e.b]+height[e.b]);planes.set(root,p);
    }
    for(let v=0;v<n;v++)if(parent[v]>=0){const p=planes.get(find(v))!;height[v]=(p.building??p.explicit??p.fallback)-base[v];}
  }
  // A short unlevelled link on a parking roof can connect two levelled
  // roads. General ramp smoothing runs before the floor planes are resolved,
  // leaving the link's intermediate samples below its two corrected ends.
  const flatLevelConnector = new Uint8Array(ways.length);
  const connectorEdges: number[][] = ways.map(() => []);
  edges.forEach((e, ei) => connectorEdges[e.way].push(ei));
  connectorEdges.forEach((list, wi) => {
    const tags = ways[wi].tags;
    if (!list.length || level[wi] <= 0 || tags.level !== undefined || inclined(tags)
      || isBridge(tags) || isTunnel(tags) || isRailTags(tags) || tags.highway === 'steps') return;
    const start = edges[list[0]].a, end = edges[list.at(-1)!].b;
    const floorAt = (v: number) => adj[v].map(ei => edges[ei].way)
      .filter(w => w !== wi && flatIndoor[w] && level[w] === level[wi]).map(w => roadFloors[w]);
    const left = floorAt(start), right = floorAt(end);
    if (!left.some(floor => floor !== undefined && right.includes(floor))) return;
    const z = base[start] + height[start];
    if (Math.abs(base[end] + height[end] - z) > .01) return;
    if (list.slice(0, -1).some(ei => adj[edges[ei].b].some(fj => edges[fj].way !== wi))) return;
    const supports = list.map(ei => {
      const e = edges[ei], point: [number, number] = [(xs[e.a] + xs[e.b]) / 2, (ys[e.a] + ys[e.b]) / 2];
      return obs.filter(o => !o.floorOnly && supportsWay(o, wi) && contains(o, point)
        && o.surface !== undefined && Math.abs(o.surface - z) < .101);
    });
    if (supports.some(list => !list.length)) return;
    flatLevelConnector[wi] = 1;
    list.forEach((ei, i) => {
      const e = edges[ei];
      height[e.a] = z - base[e.a]; height[e.b] = z - base[e.b];
      supportByEdge.set(ei, supports[i]);
    });
  });

  // Preserve the junction elevations, but interpolate an explicitly inclined
  // road by distance along its centreline after the general network smoothing.
  const constantGrade = ways.map(w => inclined(w.tags) && w.tags.highway !== 'steps'
    && !isRailTags(w.tags) && !isBridge(w.tags) && !isTunnel(w.tags));
  const rampEdges: number[][] = ways.map(() => []);
  edges.forEach((e, ei) => { if (constantGrade[e.way]) rampEdges[e.way].push(ei); });
  const absoluteHeight = (v: number) => base[v] + height[v];
  rampEdges.forEach((list, wi) => {
    if (!list.length) return;
    const start = edges[list[0]].a, end = edges[list.at(-1)!].b;
    const distance = list.reduce((sum, ei) => sum + len(edges[ei]), 0);
    if (!distance || start === end) return;
    const tags = ways[wi].tags;
    const levels = parseLevels(tags.level);
    const down = tags.incline === 'down' || tags.incline.startsWith('-');
    const endLevels = down ? [Math.max(...levels), Math.min(...levels)] : [Math.min(...levels), Math.max(...levels)];
    const endpoint = (v: number, floor: number) => {
      if (levels.length < 2 || adj[v].some(ei => flatIndoor[edges[ei].way])) return absoluteHeight(v);
      const votes = new Map<number, number>();
      for (const ei of list) {
        const candidates = new Set((supportByEdge.get(ei) ?? []).map(o => o.floors?.[floor]));
        for (const z of candidates) if (z !== undefined) votes.set(z, (votes.get(z) ?? 0) + len(edges[ei]));
      }
      return [...votes].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? floor * LEVEL_HEIGHT;
    };
    const za = endpoint(start, endLevels[0]), zb = endpoint(end, endLevels[1]);
    height[start] = za - base[start];
    let walked = 0;
    for (const ei of list) {
      const e = edges[ei];
      walked += len(e);
      height[e.b] = za + (zb - za) * walked / distance - base[e.b];
    }
  });
  const originalStairVertices = new Set([...vertexOf.values(), ...elevatorVertex.values()]);
  let stairSamplesMoved = false;
  // После всех сглаживаний сети: иначе горизонтальные площадки снова превращаются в переходные уклоны.
  // Абсолютные отметки сохраняют горизонтальность площадок и постоянный уклон марша на рельефе.
  // --- Лестничный марш — прямой от конца до конца, без переломов (у краёв — короткие ровные площадки STEPS_LANDING_M:
  // стык с дорожкой ровный). Отрезки пути идут подряд — от первого узла к последнему
  {
    const firstEdge = new Int32Array(ways.length).fill(-1), lastEdge = new Int32Array(ways.length).fill(-1);
    edges.forEach((e, ei) => { if (firstEdge[e.way] < 0) firstEdge[e.way] = ei; lastEdge[e.way] = ei; });
    ways.forEach((w, wi) => {
      if (w.tags.highway !== 'steps' || firstEdge[wi] < 0 || cascadeWays.has(wi)) return;
      const vs = [edges[firstEdge[wi]].a], ds = [0];
      for (let ei = firstEdge[wi]; ei <= lastEdge[wi]; ei++) { vs.push(edges[ei].b); ds.push(ds[ds.length - 1] + len(edges[ei])); }
      const total = ds[ds.length - 1];
      if (vs.length < 3 || total <= 0) return;
      const h0 = base[vs[0]] + height[vs[0]], h1 = base[vs[vs.length - 1]] + height[vs[vs.length - 1]];
      // Площадки — если марш между ними не круче STEPS_MAX_GRADE, иначе короче (вплоть до нуля)
      const [wantA, wantB] = stairLandings[wi];
      const scale = Math.max(0, Math.min(1, (total - Math.abs(h1 - h0) / STEPS_MAX_GRADE) / (wantA + wantB)));
      const landA = wantA * scale, landB = wantB * scale, run = total - landA - landB;
      const samples = placeStairLandings(vs.map(v => ({ x: xs[v], y: ys[v], base: base[v], original: originalStairVertices.has(v) })), landA, landB);
      for (let i = 1; i < vs.length - 1; i++) {
        const v = vs[i], sample = samples[i];
        if (!originalStairVertices.has(v)) {
          stairSamplesMoved ||= Math.abs(ds[i] - sample.d) > 1e-6;
          xs[v] = sample.x; ys[v] = sample.y; base[v] = sample.base;
        }
        ds[i] = sample.d;
        // Средние узлы марша, где к нему примыкают другие пути, не трогаем
        if (adj[vs[i]].length > 2) continue;
        const t = run > 1e-3 ? Math.max(0, Math.min(1, (ds[i] - landA) / run)) : ds[i] / total;
        height[vs[i]] = h0 + (h1 - h0) * t - base[vs[i]];
      }
    });
  }

  if (stairSamplesMoved) {
    grid.clear();
    edges.forEach((_, ei) => { for (const k of cells(ei)) { const list = grid.get(k); if (list) list.push(ei); else grid.set(k, [ei]); } });
  }

  const drawn = edges.map((e, ei) => (flatIndoor[e.way] && supportByEdge.has(ei)) || wayHeight[e.way] !== undefined || Math.max(Math.abs(height[e.a]), Math.abs(height[e.b])) > GROUND_EPS
    || (ways[e.way].tags.highway === 'steps' && !!terrain && Math.abs(base[e.a] - base[e.b]) > GROUND_EPS));
  const drawnAdj: number[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, i) => { if (drawn[i]) { drawnAdj[e.a].push(i); drawnAdj[e.b].push(i); } });
  const widths = ways.map((w) => roadWidth(w.tags));
  // Ширина в вершине: смена ширины (другое число полос, развилка) — плавно, без ступеньки на краю. В узле — по
  // самой широкой ленте (ветки развилки начинаются во всю ширину), дальше сглаживается вдоль линий на ~30–40 м
  const fixedPathWidth = ways.map(w => w.tags.highway === 'steps' || (!isBridge(w.tags) && indoorPavementClass(w.tags) === 1));
  const vertexWidth = new Float64Array(n);
  edges.forEach((e, ei) => {
    if (!drawn[ei]) return;
    for (const v of [e.a, e.b]) vertexWidth[v] = Math.max(vertexWidth[v], widths[e.way]);
  });
  {
    const wnb = drawnAdj.map((es, v) => (es.length === 2 ? [other(edges[es[0]], v), other(edges[es[1]], v)] : undefined));
    // Внутри пути без смены ширины — своя ширина; переход расходится от узла
    const own = Float64Array.from(vertexWidth);
    drawnAdj.forEach((es, v) => { if (es.length === 2 && edges[es[0]].way === edges[es[1]].way) own[v] = widths[edges[es[0]].way]; });
    vertexWidth.set(own);
    const tmpW = new Float64Array(n);
    for (let it = 0; it < WIDTH_SMOOTH_ITERATIONS; it++) {
      for (let v = 0; v < n; v++) { const p = wnb[v]; tmpW[v] = p ? (vertexWidth[p[0]] + vertexWidth[p[1]]) / 2 : vertexWidth[v]; }
      vertexWidth.set(tmpW);
    }
  }

  /** Смещение к левому краю отрезка в вершине v (по направлению a→b), со стыком, если в v сходятся два отрезка. */
  /** Отрезки дорог (не рельсы) в вершине — поднятые и на земле вместе: стык моста с дорогой на земле. */
  const roadAdj: number[][] = Array.from({ length: n }, () => []);
  const railAdj: number[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, ei) => {
    const adj = isRailTags(ways[e.way].tags) ? railAdj : roadAdj;
    adj[e.a].push(ei);
    adj[e.b].push(ei);
  });
  /** Сосед для стыка в вершине: второй поднятый отрезок или, если дорог в вершине ровно две, — отрезок на земле. */
  const joinOf = (ei: number, v: number): number | undefined => {
    const ds = drawnAdj[v];
    const rs = isRailTags(ways[edges[ei].way].tags) ? railAdj[v] : roadAdj[v];
    const oi = ds.length === 2 ? (ds[0] === ei ? ds[1] : ds[0])
      : ds.length === 1 && rs.length === 2 && rs.includes(ei) ? (rs[0] === ei ? rs[1] : rs[0]) : undefined;
    if (oi === undefined) return;
    // Две поднятые ветви у наземного ствола — не продолжение друг друга.
    // Стык между ними разворачивал поперечник почти вдоль оси и вытягивал настил клином.
    const a = other(edges[ei], v), b = other(edges[oi], v);
    const dot = ((xs[a] - xs[v]) * (xs[b] - xs[v]) + (ys[a] - ys[v]) * (ys[b] - ys[v]))
      / ((len(edges[ei]) * len(edges[oi])) || 1);
    return dot < -Math.cos(CORNER_MAX_BEND) ? oi : undefined;
  };
  const leftAt = (ei: number, v: number): [number, number] => {
    const e = edges[ei];
    const half = (fixedPathWidth[e.way] ? widths[e.way] : vertexWidth[v]) / 2;
    const l = len(e) || 1;
    const tx = (xs[e.b] - xs[e.a]) / l, ty = (ys[e.b] - ys[e.a]) / l;
    const nx = -ty, ny = tx;
    const oi = joinOf(ei, v);
    if (oi === undefined || (fixedPathWidth[e.way] &&
      (!fixedPathWidth[edges[oi].way] || widths[e.way] !== widths[edges[oi].way]))) return [nx * half, ny * half];
    const o = edges[oi];
    const far = other(o, v);
    const ol = len(o) || 1;
    // Направление соседа «насквозь» через v в ту же сторону, что a→b
    let ox = (xs[far] - xs[v]) / ol, oy = (ys[far] - ys[v]) / ol;
    if (v === e.a) { ox = -ox; oy = -oy; }
    let mx = nx - oy, my = ny + ox;
    const ml = Math.hypot(mx, my);
    if (ml < 1e-3) return [nx * half, ny * half];
    mx /= ml; my /= ml;
    const k = half / Math.max(mx * nx + my * ny, 0.3);
    return [mx * k, my * k];
  };

  const solid: number[] = [], solidC: number[] = [], solidW: number[] = [];
  const glass: number[] = [], glassC: number[] = [], glassW: number[] = [];
  /** Путь, чьи треугольники сейчас добавляются. */
  let cur = -1;
  const tri = (out: number[], col: number[], c: Rgb, ...p: number[]) => {
    out.push(...p);
    for (let i = 0; i < p.length / 3; i++) col.push(...c);
    (out === solid ? solidW : glassW).push(...Array<number>(p.length / 9).fill(cur));
  };
  /** Четырёхугольник p0 p1 p2 p3 (по кругу) — два треугольника. */
  const quad = (out: number[], col: number[], c: Rgb, p0: number[], p1: number[], p2: number[], p3: number[]) => {
    tri(out, col, c, ...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
  };

  /** Основание пути wi у точки: по ближайшему его отрезку (объёмные части собраны над основанием). */
  const byWay = new Map<number, number[]>();
  edges.forEach((e, ei) => { const l = byWay.get(e.way); if (l) l.push(ei); else byWay.set(e.way, [ei]); });
  const baseOnWay = (x: number, y: number, wi: number): number => {
    if (!terrain) return 0;
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
    let best = Infinity, off = NaN;
    const tryEdge = (ei: number) => {
      const e = edges[ei], dx = xs[e.b] - xs[e.a], dy = ys[e.b] - ys[e.a], l2 = dx * dx + dy * dy;
      const tt = l2 ? Math.max(0, Math.min(1, ((x - xs[e.a]) * dx + (y - ys[e.a]) * dy) / l2)) : 0;
      const d = Math.hypot(x - xs[e.a] - tt * dx, y - ys[e.a] - tt * dy);
      if (d < best) { best = d; off = base[e.a] + (base[e.b] - base[e.a]) * tt; }
    };
    const own = byWay.get(wi);
    // Короткий путь — перебором своих отрезков (точный ближайший), длинный — по клеткам вокруг точки
    if (own && own.length <= 64) for (const ei of own) tryEdge(ei);
    else for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const ei of grid.get(gk(gx + ax, gy + ay)) ?? []) if (edges[ei].way === wi) tryEdge(ei);
    if (Number.isNaN(off)) for (const ei of byWay.get(wi) ?? []) tryEdge(ei);
    return Number.isNaN(off) ? terrainAt(terrain, x, y) : off;
  };

  /** Отладка (debug): оси опор — x, y, низ, верх полотна (над основанием пути, до подъёма на профиль), путь. */
  const dbgPiers: number[] = [];
  /** Отладка: лента отрезка на земле (4 угла xyz, как в RoadDebugData.ribbons) и её материал — по номеру отрезка. */
  const dbgFlatRib = new Map<number, { q: number[]; mat: number; fixed: [boolean, boolean] }>();
  /** Опора-параллелепипед от земли до z: центр (cx, cy), (dx, dy) — единичное направление «вдоль моста». */
  const pierBox = (cx: number, cy: number, dx: number, dy: number, along: number, across: number, z: number) => {
    // Низ — на рельефе (основание моста над долиной выше дна); z и низ — над основанием пути (см. подъём ниже)
    const z0 = terrain && cur >= 0 ? terrainAt(terrain, cx, cy) - baseOnWay(cx, cy, cur) : 0;
    if (debug) dbgPiers.push(cx, cy, z0, z + DECK_M, cur); // верх оси — на полотне (как у линий дорог)
    const tx = dx * along / 2, ty = dy * along / 2, nx = -dy * across / 2, ny = dx * across / 2;
    const corners = [[cx + tx + nx, cy + ty + ny], [cx - tx + nx, cy - ty + ny], [cx - tx - nx, cy - ty - ny], [cx + tx - nx, cy + ty - ny]];
    for (let i = 0; i < 4; i++) {
      const p = corners[i], q = corners[(i + 1) % 4];
      quad(solid, solidC, CONCRETE, [p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z], [p[0], p[1], z]);
    }
  };

  roadStage('объёмы мостов и опоры');
  // --- Общее полотно: у отрезка моста — ближайший параллельный отрезок другого пути того же моста слева и справа
  // (встречные полосы, тротуары вдоль — group общий, см. bridgeHeights). Зазор между лентами закрываем настилом,
  // парапеты и боковины на обращённых к соседу сторонах не рисуем. Индекс стороны: 0 — слева, 1 — справа
  /** Есть ли сосед по общему полотну слева и справа. */
  const joined = [new Uint8Array(edges.length), new Uint8Array(edges.length)];
  /**
   * Полуширина ленты со стороны соседа в вершине (NaN — своя): ленты с узким зазором или перекрытием сходятся
   * встык. По вершинам, а не по отрезкам — край меняется плавно, без ступенек.
   */
  const faceHalf = [new Float64Array(n).fill(NaN), new Float64Array(n).fill(NaN)];
  const edgeWidth = (ei: number) => {
    const { a, b, way } = edges[ei];
    return fixedPathWidth[way] ? widths[way] : (vertexWidth[a] + vertexWidth[b]) / 2;
  };
  /** Контуры площадей проезжей части (area:highway) в локальных координатах — где между лентами дорога, а не газон. */
  const roadAreaRings = areas.filter((a) => a.tags['area:highway']).flatMap((a) => a.polygons.map((p) => {
    const ring = p.outer.map(toLocal);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return { ring, box: [x0, y0, x1, y1] };
  }));
  const segsOfWay = new Map<number, number[]>();
  edges.forEach((g, gi) => { const l = segsOfWay.get(g.way); if (l) l.push(gi); else segsOfWay.set(g.way, [gi]); });
  /** Расстояние от вершины v до оси пути wi (ближайший его отрезок). */
  const distToWay = (v: number, wi: number) => {
    let best = Infinity;
    for (const fj of segsOfWay.get(wi) ?? []) { const f = edges[fj]; best = Math.min(best, segDist([xs[v], ys[v]], [xs[f.a], ys[f.a]], [xs[f.b], ys[f.b]])); }
    return best;
  };
  /** Высота отрезка fj в проекции точки (x, y) на его ось. */
  const heightOnEdge = (fj: number, x: number, y: number) => {
    const f = edges[fj], ex = xs[f.b] - xs[f.a], ey = ys[f.b] - ys[f.a], l2 = ex * ex + ey * ey || 1e-12;
    const u = Math.max(0, Math.min(1, ((x - xs[f.a]) * ex + (y - ys[f.a]) * ey) / l2));
    return height[f.a] + (height[f.b] - height[f.a]) * u;
  };
  const fillers: { ei: number; fj: number; s: number }[] = [];
  /** Отрезок лежит почти поверх соседнего пути: сторона (0 — левая, 1 — правая), которую лента соседа перекрывает, — без парапета и боковины. */
  const onTop = [new Uint8Array(edges.length), new Uint8Array(edges.length)];
  /** Сосед по общему полотну слева и справа (индекс отрезка, -1 — нет). */
  const neighbour = [new Int32Array(edges.length).fill(-1), new Int32Array(edges.length).fill(-1)];
  const sharedRoad = (ei: number) => height[edges[ei].a] >= 0 && height[edges[ei].b] >= 0
    && !isTunnel(ways[edges[ei].way].tags) && !isIndoorRoad(ways[edges[ei].way].tags)
    && ways[edges[ei].way].tags.oneway === 'yes'
    && !PATHS.has(ways[edges[ei].way].tags.highway) && !isRailTags(ways[edges[ei].way].tags);
  edges.forEach((e, ei) => {
    if (!drawn[ei]) return;
    if (fixedPathWidth[e.way]) return;
    // Мост — с путями того же моста; подход (рампа, без тега моста) — с другими подходами той же высоты рядом
    const bridge = (wayHeight[e.way] ?? 0) > 0;
    if (!bridge && Math.max(height[e.a], height[e.b]) <= GROUND_EPS) return;
    const l = len(e) || 1, ux = (xs[e.b] - xs[e.a]) / l, uy = (ys[e.b] - ys[e.a]) / l;
    const mx = (xs[e.a] + xs[e.b]) / 2, my = (ys[e.a] + ys[e.b]) / 2;
    const maxTol = widths[e.way] / 2 + 15 + SIDE_BY_SIDE_TOL_M;
    const best: ({ fj: number; s: number } | undefined)[] = [undefined, undefined];
    const stepBest: ({ fj: number; s: number } | undefined)[] = [undefined, undefined];
    const gx0 = Math.floor((mx - maxTol) / CELL), gx1 = Math.floor((mx + maxTol) / CELL);
    const gy0 = Math.floor((my - maxTol) / CELL), gy1 = Math.floor((my + maxTol) / CELL);
    const seen = new Set<number>();
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const fj of grid.get(gk(gx, gy)) ?? []) {
      if (seen.has(fj)) continue;
      seen.add(fj);
      const f = edges[fj];
      if (f.way === e.way || !drawn[fj] || fixedPathWidth[f.way]) continue;
      const railPair = isRailTags(ways[e.way].tags) && isRailTags(ways[f.way].tags);
      const fBridge = (wayHeight[f.way] ?? 0) > 0;
      // Separate levels must not change each other's deck widths or shoulders.
      if ((railPair || bridge || fBridge) && level[e.way] !== level[f.way]) continue;
      if (bridge && fBridge && group[f.way] !== group[e.way]) continue;
      const lf = len(f) || 1, vx = (xs[f.b] - xs[f.a]) / lf, vy = (ys[f.b] - ys[f.a]) / lf;
      if (Math.abs(ux * vx + uy * vy) < SIDE_BY_SIDE_COS) continue;
      // Встречные автомобильные полотна ниже получают непрерывный sharedProfile.
      // Заплатка по середине отрезка конкурировала с ним и расширяла отдельные
      // куски даже там, где профиль на концах отвергнут из-за перепада высоты.
      if (sharedRoad(ei) && sharedRoad(fj)
        && ways[e.way].tags.highway === ways[f.way].tags.highway
        && ux * vx + uy * vy < -SIDE_BY_SIDE_COS) continue;
      // Середина отрезка e проецируется на отрезок f; поперечное смещение — по нормали e (+ — слева)
      const t = (mx - xs[f.a]) * vx + (my - ys[f.a]) * vy;
      if (t < 0 || t > lf) continue;
      const px = xs[f.a] + vx * t, py = ys[f.a] + vy * t;
      const dh = Math.abs((base[f.a] + height[f.a]
        + (base[f.b] + height[f.b] - base[f.a] - height[f.a]) * (t / lf))
        - (base[e.a] + height[e.a] + base[e.b] + height[e.b]) / 2);
      // A neighbouring approach on another elevation must not reshape a bridge.
      // Rail beds also retain separate shoulders when their heights differ.
      if ((railPair || bridge || fBridge) && dh > RAMP_JOIN_DH_M) continue;
      const step = !(bridge && fBridge) && dh > RAMP_JOIN_DH_M;
      const sOff = (px - mx) * -uy + (py - my) * ux;
      const tol = (widths[e.way] + widths[f.way]) / 2 + (step ? STEP_SEAM_AREA_GAP_M : SIDE_BY_SIDE_TOL_M);
      if (Math.abs(sOff) > tol) continue;
      // Separate approaches can run alongside each other at similar heights.
      // A wide median is filled only when mapped as carriageway, even before
      // the height difference reaches the stepped-seam threshold.
      const gap = Math.abs(sOff) - (edgeWidth(ei) + edgeWidth(fj)) / 2;
      if ((step || (!railPair && !(bridge && fBridge))) && gap >= STEP_SEAM_GAP_M) {
        const gp: [number, number] = [(mx + px) / 2, (my + py) / 2];
        if (!roadAreaRings.some(r => gp[0] >= r.box[0] && gp[0] <= r.box[2]
          && gp[1] >= r.box[1] && gp[1] <= r.box[3] && pointInRing(gp, r.ring))) continue;
      }
      if (step) {
        // Разошлись по высоте (съезд вниз рядом с подъёмом к мосту): общего полотна нет, но вплотную стоящие ленты
        // сходятся встык по шву — без щели и нахлёста; по шву — стенка каждой ленты (видна только у верхней)
        const k = sOff > 0 ? 0 : 1;
        if (!stepBest[k] || Math.abs(sOff) < Math.abs(stepBest[k]!.s)) stepBest[k] = { fj, s: sOff };
        continue;
      }
      // Путь почти поверх соседа (у развилки ветки накрывают друг друга) — парапеты с обеих сторон не нужны
      if (Math.abs(sOff) < (widths[e.way] + widths[f.way]) / 4) {
        // A turnout may cover the track bed without covering the embankment.
        // Keep the slope and let the clearance check shorten it where necessary.
        if (isRailTags(ways[e.way].tags) && !deckWay(e.way)) continue;
        // Край соседа по каждую сторону дальше (или почти вровень) своего края — эта сторона внутри общего полотна
        const he = edgeWidth(ei) / 2, hf = edgeWidth(fj) / 2;
        if (sOff + hf >= he - 0.3) onTop[0][ei] = 1;
        if (-sOff + hf >= he - 0.3) onTop[1][ei] = 1;
        continue;
      }
      const k = sOff > 0 ? 0 : 1;
      if (!best[k] || Math.abs(sOff) < Math.abs(best[k]!.s)) best[k] = { fj, s: sOff };
    }
    for (const k of [0, 1]) {
      const b = stepBest[k];
      // Сосед по общему полотну с этой стороны ближе — шов по нему
      if (!b || (best[k] && Math.abs(best[k]!.s) <= Math.abs(b.s))) continue;
      const wf = edgeWidth(b.fj);
      // Шов — в каждой вершине по её расстоянию до оси соседа: ленты расходятся клином, и ширина по середине
      // отрезка у широкого конца не доходит до соседа (щель)
      for (const v of [e.a, e.b]) {
        const face = distToWay(v, edges[b.fj].way) * vertexWidth[v] / (vertexWidth[v] + wf);
        faceHalf[k][v] = Number.isNaN(faceHalf[k][v]) ? face : Math.max(faceHalf[k][v], face);
      }
      best[k] = undefined;
    }
    for (const k of [0, 1]) {
      const b = best[k];
      if (!b) continue;
      joined[k][ei] = 1;
      neighbour[k][ei] = b.fj;
      const we = edgeWidth(ei), wf = edgeWidth(b.fj);
      const gap = Math.abs(b.s) - (we + wf) / 2;
      // Узкий зазор или перекрытие — край ленты со стороны соседа доводим до стыка (без заплатки и без мерцания),
      // широкий зазор — закрываем настилом
      if (gap < 1) {
        const face = Math.abs(b.s) * we / (we + wf);
        for (const v of [e.a, e.b]) faceHalf[k][v] = Number.isNaN(faceHalf[k][v]) ? face : Math.min(faceHalf[k][v], face);
      } else fillers.push({ ei, fj: b.fj, s: b.s });
    }
  });

  /** Полотно с настилом (мост): под ним пусто. */
  const buildingSurface = edges.map((e, ei) => {
    const z = (base[e.a] + height[e.a] + base[e.b] + height[e.b]) / 2;
    let surface: number | undefined;
    for (const o of supportByEdge.get(ei) ?? []) {
      if (o.floorOnly) continue;
      if (o.surface !== undefined && Math.abs(z - o.surface) <= 0.101) {
        surface = Math.max(surface ?? 0, constantGrade[e.way] ? 0 : o.surface - z);
      } else if (!o.roof && z >= o.min - 0.02 && z <= o.top + 0.02) {
        surface ??= 0;
      }
    }
    return surface;
  });
  const isDeck = (ei: number) => buildingSurface[ei] === undefined && deckWay(edges[ei].way);
  // Opposing carriageways need a continuous inner edge, rather than a filler
  // switched on at the midpoint of each independently sampled segment.
  const sharedProfile = new Map<number, { half: number; blend: number; peer: number }>();
  const profileKey = (ei: number, side: number, v: number) => (ei * 2 + side) * 2 + Number(edges[ei].b === v);

  edges.forEach((e, ei) => {
    if (!drawn[ei] || !sharedRoad(ei)) return;
    const l = len(e) || 1, ux = (xs[e.b] - xs[e.a]) / l, uy = (ys[e.b] - ys[e.a]) / l;
    for (const v of [e.a, e.b]) {
      const reach = vertexWidth[v] / 2 + 15 + SIDE_BY_SIDE_TOL_M;
      const seen = new Set<number>();
      const best: ({ distance: number; peer: number; heightBlend: number } | undefined)[] = [];
      for (let gx = Math.floor((xs[v] - reach) / CELL); gx <= Math.floor((xs[v] + reach) / CELL); gx++)
        for (let gy = Math.floor((ys[v] - reach) / CELL); gy <= Math.floor((ys[v] + reach) / CELL); gy++)
          for (const fj of grid.get(gk(gx, gy)) ?? []) {
            if (seen.has(fj)) continue;
            seen.add(fj);
            const f = edges[fj];
            if (f.way === e.way || !drawn[fj] || !sharedRoad(fj)
              || ways[e.way].tags.highway !== ways[f.way].tags.highway
              || (isBridge(ways[e.way].tags) && isBridge(ways[f.way].tags)
                && (level[e.way] !== level[f.way] || group[e.way] !== group[f.way]))) continue;
            const ownRef = ways[e.way].tags.ref, peerRef = ways[f.way].tags.ref;
            const ownName = ways[e.way].tags.name, peerName = ways[f.way].tags.name;
            if ((ownRef && peerRef && ownRef !== peerRef) || (ownName && peerName && ownName !== peerName)) continue;
            const fl = len(f) || 1, vx = (xs[f.b] - xs[f.a]) / fl, vy = (ys[f.b] - ys[f.a]) / fl;
            if (ux * vx + uy * vy > -SIDE_BY_SIDE_COS) continue;
            const t = ((xs[v] - xs[f.a]) * vx + (ys[v] - ys[f.a]) * vy) / fl;
            if (t < 0 || t > 1) continue;
            const dx = xs[f.a] + vx * fl * t - xs[v], dy = ys[f.a] + vy * fl * t - ys[v];
            const distance = Math.hypot(dx, dy), side = -uy * dx + ux * dy > 0 ? 0 : 1;
            if (distance < (vertexWidth[v] + edgeWidth(fj)) / 4 || distance > reach) continue;
            const dh = Math.abs(base[v] + height[v] - (base[f.a] + height[f.a]
              + (base[f.b] + height[f.b] - base[f.a] - height[f.a]) * t));
            // Разошедшиеся по высоте пролёты сохраняют свои края. Плавный переход
            // вместо порога 15 см не даёт ширине скачком меняться между отсчётами.
            const h = Math.max(0, Math.min(1, 1 - Math.max(0, dh - RAMP_JOIN_DH_M) / RAMP_JOIN_DH_M));
            const heightBlend = h * h * (3 - 2 * h);
            if (!best[side] || distance < best[side]!.distance) best[side] = { distance, peer: fj, heightBlend };
          }
      best.forEach((hit, side) => {
        if (!hit) return;
        const half = vertexWidth[v] / 2, otherHalf = edgeWidth(hit.peer) / 2;
        const gap = hit.distance - half - otherHalf;
        // Close the shared median up to the normal grouping tolerance, including
        // approaches; fade out across a wider separation with zero end slopes.
        const t = Math.max(0, Math.min(1, 1 - (gap - SIDE_BY_SIDE_TOL_M) / SIDE_BY_SIDE_TOL_M));
        const blend = t * t * (3 - 2 * t) * hit.heightBlend;
        // A small overlap prevents cracks between independently sampled curved axes.
        const seam = hit.distance * half / (half + otherHalf) + MEDIAN_OVERLAP_M;
        sharedProfile.set(profileKey(ei, side, v), { half: half + (seam - half) * blend, blend, peer: hit.peer });
      });
    }
  });
  const profileAt = (ei: number, side: number, v: number) => sharedProfile.get(profileKey(ei, side, v));
  const hasSharedProfile = (ei: number, side: number) =>
    !!profileAt(ei, side, edges[ei].a) || !!profileAt(ei, side, edges[ei].b);
  const railDeckHalf = RAIL_PARAPET_CLEARANCE_M + PARAPET_WIDTH_M;
  const defaultRailBridge = ways.map(({ tags }) => {
    const width = looseLength(tags.width);
    return isRailTags(tags) && isBridge(tags) && !(width > 0.5 && width < 80);
  });
  const outerSide = (ei: number, side: number) => !onTop[side][ei] && !joined[side][ei];
  // Two consecutive edges have opposite incidence at the shared node when
  // their stored directions agree. Only two incoming or two outgoing edges
  // need their left/right sides swapped.
  const oppositeEdgeDirection = (a: number, b: number, v: number) =>
    a !== b && (edges[a].a === v) === (edges[b].a === v);
  const railFlare = new Map<number, { edge: number; left: number; right: number }>();
  edges.forEach((bridge, bi) => {
    if (!drawn[bi] || !isDeck(bi) || !defaultRailBridge[bridge.way]) return;
    for (const end of [bridge.a, bridge.b]) {
      let ei = joinOf(bi, end), v = end, distance = 0;
      if (ei === undefined || isDeck(ei)) continue;
      const outward = [outerSide(bi, 0), outerSide(bi, 1)];
      const reverse = oppositeEdgeDirection(bi, ei, end);
      if (reverse) outward.reverse();
      const forward = edges[ei].a === end;
      while (ei !== undefined && drawn[ei] && !isDeck(ei) && distance < RAIL_BRIDGE_FLARE_M) {
        const e = edges[ei];
        if (!isRailTags(ways[e.way].tags)) break;
        const t = 1 - distance / RAIL_BRIDGE_FLARE_M;
        const amount = t * t * (3 - 2 * t);
        const same = (e.a === v) === forward;
        const left = outward[same ? 0 : 1] ? amount : 0;
        const right = outward[same ? 1 : 0] ? amount : 0;
        const prev = railFlare.get(v);
        if (prev) {
          const flip = oppositeEdgeDirection(prev.edge, ei, v);
          railFlare.set(v, { edge: ei, left: Math.max(left, flip ? prev.right : prev.left), right: Math.max(right, flip ? prev.left : prev.right) });
        } else railFlare.set(v, { edge: ei, left, right });
        distance += len(e);
        v = other(e, v);
        if (railAdj[v].length !== 2) break;
        ei = joinOf(ei, v);
      }
    }
  });
  const deckSideScale = (ei: number, side: number, v: number) => {
    const e = edges[ei], half = vertexWidth[v] / 2;
    if (hasSharedProfile(ei, side)) return (profileAt(ei, side, v)?.half ?? half) / half;
    const seam = faceHalf[side][v];
    if (fixedPathWidth[e.way]) return 1;
    if (Number.isFinite(seam)) return seam / half;
    if (!outerSide(ei, side)) return 1;
    if (!isDeck(ei)) {
      const flare = railFlare.get(v);
      if (!flare || !isRailTags(ways[e.way].tags)) return 1;
      const flip = oppositeEdgeDirection(flare.edge, ei, v);
      const amount = side === Number(flip) ? flare.left : flare.right;
      return 1 + (railDeckHalf / half - 1) * amount;
    }
    if (!defaultRailBridge[e.way]) return 1;
    const next = joinOf(ei, v);
    if (next !== undefined && isDeck(next)) {
      const otherEdge = edges[next];
      const nextSide = oppositeEdgeDirection(ei, next, v) ? 1 - side : side;
      if (!defaultRailBridge[otherEdge.way] || !outerSide(next, nextSide)) return 1;
    }
    return railDeckHalf / half;
  };
  const deckRings = new Map<number, number[][]>();
  const connectedDecks = new Map<number, Set<number>>();
  for (const incident of drawnAdj) {
    if (incident.length < 2 || incident.every((ei) => group[edges[ei].way] === group[edges[incident[0]].way])) continue;
    const deckWays = new Set(incident.filter(isDeck).map((ei) => edges[ei].way));
    if (deckWays.size < 2) continue;
    for (const wi of deckWays) {
      const neighbours = connectedDecks.get(wi) ?? new Set<number>();
      for (const wj of deckWays) if (group[wj] !== group[wi]) neighbours.add(wj);
      connectedDecks.set(wi, neighbours);
    }
  }
  const deckSearchPad = widths.reduce((max, width) => Math.max(max, width / 2 + 1), railDeckHalf + 1);
  const deckRing = (ei: number) => {
    let ring = deckRings.get(ei);
    if (ring) return ring;
    const e = edges[ei], [ax, ay] = leftAt(ei, e.a), [bx, by] = leftAt(ei, e.b);
    const k = (side: number, v: number) => deckSideScale(ei, side, v);
    ring = [[xs[e.a]+ax*k(0,e.a),ys[e.a]+ay*k(0,e.a)], [xs[e.b]+bx*k(0,e.b),ys[e.b]+by*k(0,e.b)],
      [xs[e.b]-bx*k(1,e.b),ys[e.b]-by*k(1,e.b)], [xs[e.a]-ax*k(1,e.a),ys[e.a]-ay*k(1,e.a)]];
    deckRings.set(ei, ring); return ring;
  };
  const stairJunctions = new Map<number, Set<number>>();
  // A pedestrian junction can join several embankment ramps, not only
  // bridge decks. Include both directions so the through path also opens
  // its railing for a branch. Height clipping still separates stacked paths.
  const pedestrianJunctions = new Map<number, Set<number>>();
  for (const incident of drawnAdj) {
    const paths = incident.filter(ei => PATHS.has(ways[edges[ei].way].tags.highway)
      && !isTunnel(ways[edges[ei].way].tags)
      && (isBridge(ways[edges[ei].way].tags) || !isIndoorRoad(ways[edges[ei].way].tags)));
    for (const ei of paths) for (const fj of paths) {
      const a = edges[ei].way, b = edges[fj].way;
      const set = pedestrianJunctions.get(a);
      if (set) set.add(b); else pedestrianJunctions.set(a, new Set([b]));
    }
    const stairs = incident.filter(ei => ways[edges[ei].way].tags.highway === 'steps');
    for (const si of stairs) for (const ri of incident) {
      if (PATHS.has(ways[edges[ri].way].tags.highway) || isRailTags(ways[edges[ri].way].tags)) continue;
      for (const [a, b] of [[edges[si].way, edges[ri].way], [edges[ri].way, edges[si].way]]) {
        const set = stairJunctions.get(a); if (set) set.add(b); else stairJunctions.set(a, new Set([b]));
      }
    }
  }
  const exposedDeckSide = (ei: number, a: number[], b: number[]) => {
    const e = edges[ei], covers: ParapetCover[] = [], seen = new Set<number>();
    const pad = deckSearchPad;
    for (let gx=Math.floor((Math.min(a[0],b[0])-pad)/CELL);gx<=Math.floor((Math.max(a[0],b[0])+pad)/CELL);gx++)
      for(let gy=Math.floor((Math.min(a[1],b[1])-pad)/CELL);gy<=Math.floor((Math.max(a[1],b[1])+pad)/CELL);gy++)
        for(const fj of grid.get(gk(gx,gy))??[]){
          if(seen.has(fj))continue;seen.add(fj);
          const f=edges[fj];
          const stairJoin = stairJunctions.get(e.way)?.has(f.way);
          const pedestrianJoin = pedestrianJunctions.get(e.way)?.has(f.way);
          if (fj === ei || (f.way === e.way && !pedestrianJoin) || !drawn[fj]
            || (!isDeck(fj) && !stairJoin && !pedestrianJoin)) continue;
          // Each carriageway contributes one half of the shared median.
          if ([0, 1].some(side => [e.a, e.b].some(v => {
            const profile = profileAt(ei, side, v);
            return profile && edges[profile.peer].way === f.way;
          }))) continue;
          // A ramp can join a deck tagged with a different layer. The height
          // test in exposedParapet still preserves barriers at separated spans.
          if (!stairJoin && !pedestrianJoin && group[f.way] !== group[e.way] && !connectedDecks.get(e.way)?.has(f.way)) continue;
          // Incident pedestrian arms share the same node elevation. Comparing
          // their slopes at the offset edge can nevertheless differ by >15 cm
          // and leave a fence across a perfectly connected ramp mouth.
          const sharedNode = pedestrianJoin && (e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b);
          covers.push({ring:deckRing(fj),heightAt:(x,y)=>heightOnEdge(fj,x,y),
            heightTolerance: sharedNode ? Infinity : undefined});
        }
    return exposedParapet([a[0], a[1], a[2]], [b[0], b[1], b[2]], covers);
  };
  /** Visible transverse sections of the slab, including partially covered joins. */
  const exposedDeckEnd = (ei: number, v: number, a: number[], b: number[]) => {
    const e = edges[ei], u = other(e, v), l = len(e) || 1;
    // Sample just outside this segment. An adjacent slab hides an internal
    // cross section even when its boundary coincides exactly with this one.
    const dx = (xs[v] - xs[u]) / l * 0.001, dy = (ys[v] - ys[u]) / l * 0.001;
    const covers: ParapetCover[] = [], seen = new Set<number>();
    const pad = deckSearchPad;
    for (let gx = Math.floor((xs[v] - pad) / CELL); gx <= Math.floor((xs[v] + pad) / CELL); gx++)
      for (let gy = Math.floor((ys[v] - pad) / CELL); gy <= Math.floor((ys[v] + pad) / CELL); gy++)
        for (const fj of grid.get(gk(gx, gy)) ?? []) {
          if (fj === ei || seen.has(fj)) continue;
          seen.add(fj);
          if (!drawn[fj] || !isDeck(fj)) continue;
          covers.push({ ring: deckRing(fj), heightAt: (x, y) => heightOnEdge(fj, x, y) });
        }
    const shift = (p: number[]): [number, number, number] => [p[0] + dx, p[1] + dy, p[2]];
    return exposedParapet(shift(a), shift(b), covers)
      .map(([p, q]) => [p, q].map(p => [p[0] - dx, p[1] - dy, p[2]]));
  };
  const parapetCaps = new Map<string, { way: number; points: number[][] } | null>();
  const parapet = (ei: number, side: number, exposed: ReturnType<typeof exposedDeckSide>, toGround = false) => {
    const e = edges[ei];
    const [ax, ay] = leftAt(ei, e.a), [bx, by] = leftAt(ei, e.b);
    const sideIndex = side > 0 ? 0 : 1;
    const blendA = profileAt(ei, sideIndex, e.a)?.blend ?? 0;
    const blendB = profileAt(ei, sideIndex, e.b)?.blend ?? 0;
    const wa = -side * (PARAPET_WIDTH_M + (DIVIDER_W_M / 2 - PARAPET_WIDTH_M) * blendA) / ((fixedPathWidth[e.way] ? widths[e.way] : vertexWidth[e.a]) / 2);
    const wb = -side * (PARAPET_WIDTH_M + (DIVIDER_W_M / 2 - PARAPET_WIDTH_M) * blendB) / ((fixedPathWidth[e.way] ? widths[e.way] : vertexWidth[e.b]) / 2);
    const ring = deckRing(ei), start = ring[side > 0 ? 0 : 3], end = ring[side > 0 ? 1 : 2];
    const dx = end[0] - start[0], dy = end[1] - start[1], length2 = dx * dx + dy * dy;
    const inset = (p: number[]) => {
      const t = length2 ? ((p[0] - start[0]) * dx + (p[1] - start[1]) * dy) / length2 : 0;
      return [p[0] + (1 - t) * ax * wa + t * bx * wb, p[1] + (1 - t) * ay * wa + t * by * wb, p[2]];
    };
    const top = ([x, y, z]: number[]) => {
      const t = length2 ? Math.max(0, Math.min(1, ((x - start[0]) * dx + (y - start[1]) * dy) / length2)) : 0;
      return [x, y, z + PARAPET_M + (DIVIDER_H_M - PARAPET_M) * (blendA + (blendB - blendA) * t)];
    };
    const cap = (points: number[][]) => {
      // Adjacent segments share a cap with reversed winding and a different
      // triangle diagonal. Match the entire quad so both internal faces vanish.
      const key = points.map(([x, y, z]) => [x, y, z + baseOnWay(x, y, e.way)]
        .map(value => Math.round(value * 100000)).join(',')).sort().join(';');
      parapetCaps.set(key, parapetCaps.has(key) ? null : { way: e.way, points });
    };
    for (const [p, q] of exposed) {
      const pt = top(p), qt = top(q);
      const bottom = (v: number[]) => toGround ? [v[0], v[1], Math.min(v[2], terrain ? terrainAt(terrain, v[0], v[1]) - baseOnWay(v[0], v[1], e.way) : 0)] : v;
      const pb = bottom(p), qb = bottom(q);
      quad(solid, solidC, PARAPET, pb, qb, qt, pt);
      // Inner and outer corners belong to the same cross section. Projecting
      // the inset corner onto the taper changes its station and height, so
      // adjacent end caps no longer cancel and leave subdivision outlines.
      const r = inset(p), s = inset(q), rt = [r[0], r[1], pt[2]], st = [s[0], s[1], qt[2]];
      const rb = bottom(r), sb = bottom(s);
      quad(solid, solidC, PARAPET, sb, rb, rt, st);
      quad(solid, solidC, PARAPET, pt, qt, st, rt);
      cap([rb, pb, pt, rt]);
      cap([qb, sb, st, qt]);
    }
  };
  const rampParapet = (ei: number, a: number[], b: number[], side: number) => {
    const wi = edges[ei].way;
    // Stair railings continue to the lower landing, including the last riser.
    if (ways[wi].tags.highway === 'steps') {
      parapet(ei, side, exposedDeckSide(ei, a, b), true);
      return;
    }
    const aboveGround = (p: number[]) => p[2] + (terrain
      ? baseOnWay(p[0], p[1], wi) - terrainAt(terrain, p[0], p[1]) : 0);
    const za = aboveGround(a), zb = aboveGround(b);
    if (Math.max(za, zb) < RAMP_PARAPET_MIN_M) return;
    const crossing = (RAMP_PARAPET_MIN_M - za) / (zb - za || 1);
    const lo = za < RAMP_PARAPET_MIN_M ? crossing : 0;
    const hi = zb < RAMP_PARAPET_MIN_M ? crossing : 1;
    const point = (t: number) => a.map((value, i) => value + t * (b[i] - value));
    const p = point(lo), q = point(hi);
    parapet(ei, side, exposedDeckSide(ei, p, q));
  };
  /**
   * Свободное место сбоку от края полотна (точка, направление наружу) до края ближайшего другого пути, м. Пути
   * над откосом (мост выше top) не мешают.
   */
  const freeSide = (x: number, y: number, nx: number, ny: number, wi: number, top = Infinity) => {
    const reach = 25;
    let best = reach;
    const gx0 = Math.floor((x - reach) / CELL), gx1 = Math.floor((x + reach) / CELL);
    const gy0 = Math.floor((y - reach) / CELL), gy1 = Math.floor((y + reach) / CELL);
    const seen = new Set<number>();
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const fj of grid.get(gk(gx, gy)) ?? []) {
      if (seen.has(fj)) continue;
      seen.add(fj);
      const f = edges[fj];
      if (f.way === wi || Math.min(height[f.a], height[f.b]) > top + 1) continue;
      // Пересечение луча наружу с осью f; свободно до края f (полуширина) с запасом 0,5 м
      const ex = xs[f.b] - xs[f.a], ey = ys[f.b] - ys[f.a], den = nx * ey - ny * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((xs[f.a] - x) * ey - (ys[f.a] - y) * ex) / den, u = ((xs[f.a] - x) * ny - (ys[f.a] - y) * nx) / den;
      if (t <= 0 || t > reach || u < 0 || u > 1) continue;
      const along = t - edgeWidth(fj) / 2 - 0.5;
      best = Math.min(best, Math.max(0, along));
    }
    return best;
  };
  // Continue the pavement miter down to the toe so adjacent slope faces share
  // an edge all the way to the ground, including where a retaining wall starts.
  const railSlopeFoot = (ei: number, v: number, p: number[], h: number, sign: number) => {
    const e = edges[ei], l = len(e) || 1;
    const nx = -(ys[e.b] - ys[e.a]) / l, ny = (xs[e.b] - xs[e.a]) / l;
    const next = joinOf(ei, v);
    const [mx, my] = next !== undefined && edges[next].way === e.way
      ? leftAt(ei, v).map((d) => d / (vertexWidth[v] / 2))
      : [nx, ny];
    const scale = Math.hypot(mx, my) || 1;
    const dx = mx * sign / scale, dy = my * sign / scale;
    const run = Math.min(Math.max(0, h) * SLOPE_RUN, freeSide(p[0], p[1], dx, dy, e.way, h) / scale);
    return { p: [p[0] + mx * sign * run, p[1] + my * sign * run], z: Math.max(0, h - run / SLOPE_RUN) };
  };

  // One vertical step grid per way, shared across densified segments and bends.
  // Use absolute elevations so terrain does not tilt the horizontal treads.
  const stairSpans = new Map<number, { min: number; max: number; rise: number }>();
  for (const e of edges) if (ways[e.way].tags.highway === 'steps') {
    const za = base[e.a] + height[e.a], zb = base[e.b] + height[e.b];
    const span = stairSpans.get(e.way) ?? { min: Infinity, max: -Infinity, rise: 0 };
    span.min = Math.min(span.min, za, zb); span.max = Math.max(span.max, za, zb);
    stairSpans.set(e.way, span);
  }
  for (const [wi, span] of stairSpans) {
    const explicit = Number(ways[wi].tags.step_count);
    const count = stairsCount({ bottom: span.min, top: span.max,
      steps: Number.isInteger(explicit) && explicit > 0 ? Math.min(10000, explicit) : undefined });
    span.rise = (span.max - span.min) / Math.min(10000, count);
  }
  const stairTop = (ei: number, La: number[], Ra: number[], Lb: number[], Rb: number[], ha: number, hb: number, color: Rgb, out = solid, colors = solidC, hideSides = false) => {
    const e = edges[ei], span = stairSpans.get(e.way);
    const za = base[e.a] + ha, zb = base[e.b] + hb;
    if (!span || span.rise < 1e-5 || Math.abs(zb - za) < 1e-5) return false;
    const low = Math.min(za, zb), high = Math.max(za, zb);
    const stations = [low];
    for (let k = Math.floor((low - span.min) / span.rise + 1e-6) + 1;
      span.min + k * span.rise < high - 1e-6; k++) stations.push(span.min + k * span.rise);
    stations.push(high);
    const point = (z: number, left: boolean, top: number) => {
      const t = (z - za) / (zb - za), a = left ? La : Ra, b = left ? Lb : Rb;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      return [x, y, top - baseOnWay(x, y, e.way)];
    };
    const stepQuad = (a: number[], b: number[], c: number[], d: number[]) => {
      if (zb > za) quad(out, colors, color, a, b, c, d);
      else quad(out, colors, color, d, c, b, a);
    };
    for (let i = 1; i < stations.length; i++) {
      const a = stations[i - 1], b = stations[i];
      const z = Math.min(span.max, span.min + Math.ceil(((a + b) / 2 - span.min) / span.rise - 1e-6) * span.rise);
      const A = point(a, true, z), B = point(a, false, z), C = point(b, false, z), D = point(b, true, z);
      stepQuad(A, B, C, D);
      // Risers only at actual step boundaries, never at arbitrary subdivision vertices.
      if (Math.abs((a - span.min) / span.rise - Math.round((a - span.min) / span.rise)) < 1e-5)
        stepQuad(point(a, true, a), point(a, false, a), B, A);
      // Close the wedges above the existing sloping slab/retaining wall.
      if (!hideSides) {
        stepQuad(point(a, true, a), A, D, point(b, true, b));
        stepQuad(point(b, false, b), C, B, point(a, false, a));
      }
    }
    return true;
  };

  const usedWays = new Set<number>();
  const cuts: number[] = [];
  edges.forEach((e, ei) => {
    if (!drawn[ei]) return;
    usedWays.add(e.way);
    cur = e.way;
    // Полотно над землёй (мост, насыпь) — деревья под ним и сквозь него не растут
    if (Math.min(height[e.a], height[e.b]) > TREE_CUT_MIN_M) cuts.push(xs[e.a], ys[e.a], xs[e.b], ys[e.b], edgeWidth(ei) / 2);
    const tags = ways[e.way].tags;
    const [lax, lay] = leftAt(ei, e.a), [lbx, lby] = leftAt(ei, e.b);
    const ax = xs[e.a], ay = ys[e.a], bx = xs[e.b], by = ys[e.b];
    const indoor = (isIndoorRoad(tags) || !!flatLevelConnector[e.way]) && !isBridge(tags) && !isTunnel(tags);
    const support = buildingSurface[ei];
    const offset = indoor ? (support ?? 0) + INDOOR_ROAD_Z : 0;
    const rail = isRailTags(tags);
    // At ground level the track still sits on a ballast prism. Match its
    // cross section where the elevated mesh takes over from the ground mesh.
    const railApproach = rail && tags.railway !== 'tram' && !isDeck(ei)
      && !isTunnel(tags) && height[e.a] >= 0 && height[e.b] >= 0;
    const ha = Math.max(height[e.a] + offset, railApproach ? RAIL_BALLAST_H_M : -Infinity);
    const hb = Math.max(height[e.b] + offset, railApproach ? RAIL_BALLAST_H_M : -Infinity);
    const k = (side: number, v: number) => deckSideScale(ei, side, v);
    const ballastScale = (v: number, h: number) => railApproach
      ? 1 - Math.min(0.5, Math.max(0, 2 * RAIL_BALLAST_H_M - h) * SLOPE_RUN / (vertexWidth[v] / 2))
      : 1;
    const sa = ballastScale(e.a, ha), sb = ballastScale(e.b, hb);
    const La = [ax + lax * sa * k(0, e.a), ay + lay * sa * k(0, e.a)], Ra = [ax - lax * sa * k(1, e.a), ay - lay * sa * k(1, e.a)];
    const Lb = [bx + lbx * sb * k(0, e.b), by + lby * sb * k(0, e.b)], Rb = [bx - lbx * sb * k(1, e.b), by - lby * sb * k(1, e.b)];
    const at = (p: number[], z: number) => [p[0], p[1], z];
    const closeSlopeFoot = (a: number[], za: number, b: number[], zb: number) => {
      if (Math.max(za, zb) <= 1e-6) return;
      quad(solid, solidC, EMBANKMENT, at(a, za), at(b, zb), at(b, 0), at(a, 0));
    };
    const top = isRailTags(tags) ? BALLAST : PATHS.has(tags.highway) ? PATH_TOP : ASPHALT;
    if (support !== undefined && indoor) {
      quad(solid, solidC, top, at(La, ha), at(Ra, ha), at(Rb, hb), at(Lb, hb));
      return;
    }
    const terrainSteps = tags.highway === 'steps' && !!terrain;
    const tunnel = isTunnel(tags) || (!indoor && !isBridge(tags) && !terrainSteps && ha <= 0 && hb <= 0);
    if (tunnel) {
      // Коробка тоннеля: пол, стены, потолок — полупрозрачно; выемка (спуск к тоннелю) — без потолка
      const roof = isTunnel(tags);
      const ca = Math.min(ha + TUNNEL_CLEARANCE_M, roof ? Infinity : 0), cb = Math.min(hb + TUNNEL_CLEARANCE_M, roof ? Infinity : 0);
      if (tags.highway !== 'steps' || !stairTop(ei, La, Ra, Lb, Rb, ha, hb, TUNNEL, glass, glassC))
        quad(glass, glassC, TUNNEL, at(La, ha), at(Ra, ha), at(Rb, hb), at(Lb, hb));
      quad(glass, glassC, TUNNEL, at(La, ha), at(Lb, hb), at(Lb, roof ? cb : 0), at(La, roof ? ca : 0));
      quad(glass, glassC, TUNNEL, at(Ra, ha), at(Rb, hb), at(Rb, roof ? cb : 0), at(Ra, roof ? ca : 0));
      if (roof) quad(glass, glassC, TUNNEL, at(La, ca), at(Ra, ca), at(Rb, cb), at(Lb, cb));
      return;
    }
    const stairWalls = tags.highway === 'steps' && !indoor && support === undefined && !isDeck(ei);
    // The full-height side walls occupy the outer 15 cm on each side.
    // Treads meet their inner faces without coplanar side wedges.
    const insetStair = (p: number[], dx: number, dy: number, sign: number) => stairWalls
      ? [p[0] - sign * dx * PARAPET_WIDTH_M / (widths[e.way] / 2), p[1] - sign * dy * PARAPET_WIDTH_M / (widths[e.way] / 2)] : p;
    const stairLa = insetStair(La, lax, lay, 1), stairRa = insetStair(Ra, lax, lay, -1);
    const stairLb = insetStair(Lb, lbx, lby, 1), stairRb = insetStair(Rb, lbx, lby, -1);
    if (tags.highway !== 'steps' || !stairTop(ei, stairLa, stairRa, stairLb, stairRb, ha, hb, top, solid, solidC, stairWalls))
      quad(solid, solidC, top, at(stairLa, ha), at(stairRa, ha), at(stairRb, hb), at(stairLb, hb));
    if (rail) {
      // Два рельса по оси пути: колея 1520 мм (узкоколейка — 750), рельс 0,1 × 0,15 м
      const af = 2 / vertexWidth[e.a], bf = 2 / vertexWidth[e.b];
      const g = tags.railway === 'narrow_gauge' ? 0.375 : 0.76;
      for (const off of [g, -g]) {
        const box = (d: number) => [[ax + lax * af * (off + d), ay + lay * af * (off + d)], [bx + lbx * bf * (off + d), by + lby * bf * (off + d)]];
        const [a1, b1] = box(0.05), [a2, b2] = box(-0.05);
        quad(solid, solidC, RAIL, at(a1, ha + RAIL_H_M), at(b1, hb + RAIL_H_M), at(b2, hb + RAIL_H_M), at(a2, ha + RAIL_H_M));
        quad(solid, solidC, RAIL, at(a1, ha), at(b1, hb), at(b1, hb + RAIL_H_M), at(a1, ha + RAIL_H_M));
        quad(solid, solidC, RAIL, at(a2, ha), at(b2, hb), at(b2, hb + RAIL_H_M), at(a2, ha + RAIL_H_M));
      }
    }
    if (isDeck(ei)) {
      // Настил: низ и боковины, парапеты по краям
      const da = ha - DECK_M, db = hb - DECK_M;
      quad(solid, solidC, CONCRETE, at(La, da), at(Ra, da), at(Rb, db), at(Lb, db));
      // Close every externally visible end, not just degree-one graph nodes:
      // a narrower continuation can leave part of the slab exposed.
      for (const [v, L, R, h] of [[e.a, La, Ra, ha], [e.b, Lb, Rb, hb]] as const) {
        for (const [p, q] of exposedDeckEnd(ei, v, at(L, h), at(R, h))) {
          quad(solid, solidC, CONCRETE, p, q, at(q, q[2] - DECK_M), at(p, p[2] - DECK_M));
        }
      }
      const hasParapet = isBridge(tags) || (!isIndoorRoad(tags) && !PATHS.has(tags.highway));
      const deckSide = (side: number, a: number[], b: number[]) => {
        if (!hasSharedProfile(ei, side) && (onTop[side][ei] || joined[side][ei])) return;
        // A buried side wall would still produce a dark outline on the adjacent deck.
        const exposed = exposedDeckSide(ei, a, b);
        for (const [p, q] of exposed) {
          quad(solid, solidC, CONCRETE, p, q, at(q, q[2] - DECK_M), at(p, p[2] - DECK_M));
        }
        if (hasParapet) parapet(ei, side === 0 ? 1 : -1, exposed);
      };
      deckSide(0, at(La, ha), at(Lb, hb));
      deckSide(1, at(Ra, ha), at(Rb, hb));
    } else {
      // Подход на насыпи: подпорные стенки до земли; у железной дороги — откосы 1 : 1,5, насколько позволяет место
      // до соседних путей (остаток высоты — стенка у подножия)
      // Торец насыпи там, где она переходит в мост (под настилом пусто) или лента обрывается над землёй: у дороги —
      // стенка, у железной дороги — откос вперёд по ходу пути (под мост) с клиньями к боковым откосам
      for (const [v, L, R, h, out] of [[e.a, La, Ra, ha, -1], [e.b, Lb, Rb, hb, 1]] as const) {
        if (ground && railApproach && railAdj[v].some((ej) => !drawn[ej])) continue;
        if (h <= GROUND_EPS) continue;
        if (drawnAdj[v].length !== 1 && !drawnAdj[v].some((ej) => ej !== ei && isDeck(ej))) continue;
        // Переход в мост: стенка — от низа настила, её верх не ложится на полотно швом поперёк дороги
        const meetsDeck = drawnAdj[v].some((ej) => ej !== ei && isDeck(ej));
        const top = meetsDeck ? Math.max(0, h - DECK_M) : h;
        if (!rail) { quad(solid, solidC, stairWalls ? PARAPET : EMBANKMENT, at(L, top), at(R, top), at(R, 0), at(L, 0)); continue; }
        const l = len(e) || 1, dx = (bx - ax) / l * out, dy = (by - ay) / l * out;
        const w = Math.min(h * SLOPE_RUN, freeSide(xs[v], ys[v], dx, dy, e.way, h));
        const z = Math.max(0, h - w / SLOPE_RUN);
        const Lf = [L[0] + dx * w, L[1] + dy * w], Rf = [R[0] + dx * w, R[1] + dy * w];
        quad(solid, solidC, EMBANKMENT, at(L, h), at(R, h), at(Rf, z), at(Lf, z));
        closeSlopeFoot(Lf, z, Rf, z);
        // Join the side and end profiles with a short quarter-ellipse at a bridge.
        for (const [P, sgn] of [[L, 1], [R, -1]] as const) {
          const side = railSlopeFoot(ei, v, P, h, sgn);
          const end = P === L ? Lf : Rf;
          const segments = meetsDeck ? RAIL_BRIDGE_CORNER_SEGMENTS : 1;
          let previous = side;
          for (let i = 1; i <= segments; i++) {
            const t = i / segments, angle = t * Math.PI / 2;
            const sx = (side.p[0] - P[0]) * Math.cos(angle) + (end[0] - P[0]) * Math.sin(angle);
            const sy = (side.p[1] - P[1]) * Math.cos(angle) + (end[1] - P[1]) * Math.sin(angle);
            const r = Math.hypot(sx, sy);
            const scale = i < segments && r > 1e-6 ? Math.min(1, freeSide(P[0], P[1], sx / r, sy / r, e.way, h) / r) : 1;
            const rise = side.z + (z - side.z) * t;
            const next = i === segments ? { p: end, z } : { p: [P[0] + sx * scale, P[1] + sy * scale], z: h + (rise - h) * scale };
            tri(solid, solidC, EMBANKMENT, P[0], P[1], h, previous.p[0], previous.p[1], previous.z, next.p[0], next.p[1], next.z);
            closeSlopeFoot(previous.p, previous.z, next.p, next.z);
            previous = next;
          }
        }
      }
      for (const [k, A, B, sign] of [[0, La, Lb, 1], [1, Ra, Rb, -1]] as const) {
        if (onTop[k][ei]) continue;
        if (joined[k][ei] && !(rail && isDeck(neighbour[k][ei]))) {
          // Общее полотно с соседом пониже (до RAMP_JOIN_DH_M): стенка по краю — на разницу высот, чтобы при
          // расхождении уровней она росла от нуля, а не появлялась сразу на пороге
          const fj = neighbour[k][ei];
          if (fj < 0) continue;
          const na = heightOnEdge(fj, A[0], A[1]), nb = heightOnEdge(fj, B[0], B[1]);
          if (ha - na > 0.02 || hb - nb > 0.02) quad(solid, solidC, EMBANKMENT, at(A, ha), at(B, hb), at(B, Math.min(hb, Math.max(nb, 0))), at(A, Math.min(ha, Math.max(na, 0))));
          continue;
        }
        if (!rail) {
          if (!stairWalls) quad(solid, solidC, EMBANKMENT, at(A, ha), at(B, hb), at(B, 0), at(A, 0));
          if (!isIndoorRoad(tags) && support === undefined) rampParapet(ei, at(A, ha), at(B, hb), sign);
          continue;
        }
        const fa = railSlopeFoot(ei, e.a, A, ha, sign), fb = railSlopeFoot(ei, e.b, B, hb, sign);
        quad(solid, solidC, EMBANKMENT, at(A, ha), at(B, hb), at(fb.p, fb.z), at(fa.p, fa.z));
        closeSlopeFoot(fa.p, fa.z, fb.p, fb.z);
        for (const [v, p, h, foot] of [[e.a, A, ha, fa], [e.b, B, hb, fb]] as const) {
          const next = joinOf(ei, v);
          if (next === undefined || edges[next].way !== e.way) continue;
          // At the transition into a shared bed the next segment has no slope
          // on this side. Close the exposed cross section down to the ground.
          const otherTrack = neighbour[k][next];
          if (!joined[k][next] || isDeck(otherTrack)) continue;
          quad(solid, solidC, EMBANKMENT, at(p, h), at(foot.p, foot.z), at(foot.p, 0), at(p, 0));
        }
      }
    }
  });

  for (const cap of parapetCaps.values()) {
    if (!cap) continue;
    cur = cap.way;
    const [a, b, c, d] = cap.points;
    quad(solid, solidC, PARAPET, a, b, c, d);
  }

  // Настил в зазоре между лентами общего полотна: от края e (со стороны соседа) до края соседнего пути. Точка на
  // соседе — одна на вершину e и по всему соседнему пути (ближайшая точка его оси), иначе у соседних отрезков края
  // заплатки не совпадают и остаются щели
  const edgesOf = new Map<number, number[]>();
  edges.forEach((e, ei) => { const l = edgesOf.get(e.way); if (l) l.push(ei); else edgesOf.set(e.way, [ei]); });
  const edgeCache = new Map<string, [number, number, number]>();
  const railFillerEnds = new Map<number, { v: number; way: number; otherWay: number; sign: number }[]>();
  for (const { ei, fj, s } of fillers) {
    const e = edges[ei], f = edges[fj];
    if (isDeck(ei) || isDeck(fj) || !isRailTags(ways[e.way].tags) || !isRailTags(ways[f.way].tags)) continue;
    const side = s > 0 ? 0 : 1;
    const ends = [];
    for (const v of [e.a, e.b]) {
      const next = joinOf(ei, v);
      if (next !== undefined && edges[next].way === e.way && joined[side][next]) continue;
      ends.push({ v, way: e.way, otherWay: f.way, sign: s > 0 ? 1 : -1 });
    }
    if (ends.length) railFillerEnds.set(ei * 2 + side, ends);
  }
  const allRailFillerEnds = [...railFillerEnds.entries()].flatMap(([key, ends]) =>
    ends.map(end => ({ ...end, ei: Math.floor(key / 2) })));
  const railFillerEndPoint = (ei: number, v: number, sign: number) => {
    const [dx, dy] = leftAt(ei, v);
    return [xs[v] + dx * sign, ys[v] + dy * sign, height[v]];
  };
  /** Край пути fw, обращённый к вершине v: точка и высота. */
  const facing = (v: number, fw: number): [number, number, number] => {
    const key = `${v}:${fw}`;
    const hit = edgeCache.get(key);
    if (hit) return hit;
    const x = xs[v], y = ys[v];
    let best: { d: number; px: number; py: number; h: number; fj: number } | undefined;
    for (const fj of edgesOf.get(fw) ?? []) {
      const f = edges[fj], ex = xs[f.b] - xs[f.a], ey = ys[f.b] - ys[f.a], l2 = ex * ex + ey * ey || 1e-12;
      const u = Math.max(0, Math.min(1, ((x - xs[f.a]) * ex + (y - ys[f.a]) * ey) / l2));
      const px = xs[f.a] + ex * u, py = ys[f.a] + ey * u, d = Math.hypot(px - x, py - y);
      if (!best || d < best.d) best = { d, px, py, h: height[f.a] + (height[f.b] - height[f.a]) * u, fj };
    }
    if (!best) return [x, y, height[v]];
    // От оси соседа назад к вершине — на его полуширину
    const k = best.d ? edgeWidth(best.fj) / 2 / best.d : 0;
    const out: [number, number, number] = [best.px + (x - best.px) * k, best.py + (y - best.py) * k, best.h];
    edgeCache.set(key, out);
    return out;
  };
  for (const { ei, fj, s: sOff } of fillers) {
    if (hasSharedProfile(ei, sOff > 0 ? 0 : 1)) continue;
    const e = edges[ei], f = edges[fj];
    cur = e.way;
    const sign = sOff > 0 ? 1 : -1;
    const [lax, lay] = leftAt(ei, e.a), [lbx, lby] = leftAt(ei, e.b);
    const lift = (i: number) => {
      const tags = ways[edges[i].way].tags;
      return isIndoorRoad(tags) && !isBridge(tags) && !isTunnel(tags) ? (buildingSurface[i] ?? 0) + INDOOR_ROAD_Z : 0;
    };
    const ownLift = lift(ei), otherLift = lift(fj);
    const pa = [xs[e.a] + sign * lax, ys[e.a] + sign * lay, height[e.a] + ownLift];
    const pb = [xs[e.b] + sign * lbx, ys[e.b] + sign * lby, height[e.b] + ownLift];
    // Каждая лента закрывает свою половину зазора — до середины между краями (сосед закроет другую): пара находится
    // проекцией середины отрезка, и не всегда с обеих сторон
    const half = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    const raisedFacing = (v: number) => {
      const [x, y, z] = facing(v, f.way);
      return [x, y, z + otherLift];
    };
    const fa = raisedFacing(e.a), fb = raisedFacing(e.b);
    const mutual = neighbour[0][fj] >= 0 && edges[neighbour[0][fj]].way === e.way || neighbour[1][fj] >= 0 && edges[neighbour[1][fj]].way === e.way;
    const ends = railFillerEnds.get(ei * 2 + (sign > 0 ? 0 : 1));
    const joinEnd = (v: number, own: number[], fallback: number[]) => {
      if (!ends?.some(end => end.v === v)) return { own, point: fallback };
      let nearest: typeof allRailFillerEnds[number] | undefined;
      let distance = widths[e.way] + widths[f.way] + SIDE_BY_SIDE_TOL_M;
      for (const end of allRailFillerEnds) {
        if (end.way !== f.way || end.otherWay !== e.way) continue;
        const d = Math.hypot(xs[v] - xs[end.v], ys[v] - ys[end.v]);
        if (d >= distance) continue;
        nearest = end;
        distance = d;
      }
      if (!nearest) return { own, point: fallback };
      const outward = (edge: Edge, v: number) => {
        const from = other(edge, v), l = len(edge) || 1;
        return [(xs[v] - xs[from]) / l, (ys[v] - ys[from]) / l];
      };
      const [ax, ay] = outward(e, v), [bx, by] = outward(edges[nearest.ei], nearest.v);
      const dx = ax + bx, dy = ay + by, l = Math.hypot(dx, dy);
      if (l <= 1e-6) return { own, point: fallback };
      const direction = [dx / l, dy / l];
      const peer = railFillerEndPoint(nearest.ei, nearest.v, nearest.sign);
      const inside = railFillerEndPoint(ei, other(e, v), sign);
      const peerInside = railFillerEndPoint(nearest.ei, other(edges[nearest.ei], nearest.v), nearest.sign);
      const along = (p: number[]) => p[0] * direction[0] + p[1] * direction[1];
      // Cut both strips at a common station, within both end segments.
      const station = Math.min(along(own), along(peer));
      const common = station >= Math.max(along(inside), along(peerInside));
      const cut = (end: number[], start: number[]) => {
        const t = (along(end) - station) / (along(end) - along(start) || 1);
        return end.map((value, i) => value + t * (start[i] - value));
      };
      const a = common ? cut(own, inside) : own;
      const b = common ? cut(peer, peerInside) : peer;
      return {
        own: a,
        point: half(a, b),
        direction,
      };
    };
    const endA = joinEnd(e.a, pa, mutual ? half(pa, fa) : fa);
    const endB = joinEnd(e.b, pb, mutual ? half(pb, fb) : fb);
    const qa = endA.point, qb = endB.point;
    const te = ways[e.way].tags, tf = ways[f.way].tags;
    // Между путями — балласт, между тротуарами — их покрытие, иначе асфальт
    const top = isRailTags(te) && isRailTags(tf) ? BALLAST : PATHS.has(te.highway) && PATHS.has(tf.highway) ? PATH_TOP : ASPHALT;
    quad(solid, solidC, top, endA.own, endB.own, qb, qa);
    // Both halves of a shared rail bed end at the same point. Close their
    // exposed cross sections where the two tracks continue on separate slopes.
    for (const end of ends ?? []) {
      const [original, join] = end.v === e.a ? [pa, endA] : [pb, endB];
      const p = join.own, q = join.point;
      if (!join.direction) {
        quad(solid, solidC, EMBANKMENT, p, q, [q[0], q[1], 0], [p[0], p[1], 0]);
        continue;
      }
      const [dx, dy] = join.direction;
      const toe = ([x, y, h]: number[]) => [x + dx * h * SLOPE_RUN, y + dy * h * SLOPE_RUN, 0];
      const pt = toe(p), qt = toe(q);
      quad(solid, solidC, EMBANKMENT, p, q, qt, pt);
      const side = railSlopeFoot(ei, end.v, original, original[2], sign);
      const sideToe = [side.p[0], side.p[1], side.z];
      quad(solid, solidC, EMBANKMENT, p, pt, sideToe, original);
      if (side.z > 1e-6) tri(solid, solidC, EMBANKMENT, ...pt, ...sideToe, side.p[0], side.p[1], 0);
    }
    // Между подходами — насыпь до земли, под ней не видно; между мостами — низ настила
    if (isDeck(ei)) quad(solid, solidC, CONCRETE, [pa[0], pa[1], pa[2] - DECK_M], [qa[0], qa[1], qa[2] - DECK_M], [qb[0], qb[1], qb[2] - DECK_M], [pb[0], pb[1], pb[2] - DECK_M]);
  }

  // Разделитель посередине между встречными проезжими частями общего полотна: невысокий бортик по стыку лент
  // (при широком зазоре — по середине настила между ними)
  const isRoad = (wi: number) => !PATHS.has(ways[wi].tags.highway) && !isRailTags(ways[wi].tags);
  const wayEdges = new Map<number, number[]>();
  const dividerAt = new Map<string, { p: number[][]; own: number; opp: number; hi: number }>();
  edges.forEach((g, gi) => { const l = wayEdges.get(g.way); if (l) l.push(gi); else wayEdges.set(g.way, [gi]); });
  // Встречные пути каждого пути (соседи его отрезков по любую сторону)
  const opposite = new Map<number, Set<number>>();
  edges.forEach((g, gi) => { for (const k of [0, 1]) { const fj = neighbour[k][gi]; if (fj < 0) continue; const set = opposite.get(g.way) ?? new Set(); set.add(edges[fj].way); opposite.set(g.way, set); } });
  edges.forEach((e, ei) => {
    for (const k of [0, 1]) {
      const fj = neighbour[k][ei];
      if (fj < 0) continue;
      if (hasSharedProfile(ei, k)) continue;
      const f = edges[fj];
      if (e.way > f.way || !isRoad(e.way) || !isRoad(f.way)) continue;
      const l = len(e) || 1, lf = len(f) || 1;
      if ((xs[e.b] - xs[e.a]) * (xs[f.b] - xs[f.a]) + (ys[e.b] - ys[e.a]) * (ys[f.b] - ys[f.a]) >= 0) continue;
      cur = e.way;
      const sign = k === 0 ? 1 : -1;
      // Положение — в вершинах, по расстоянию до оси встречного пути (ломаной целиком): соседние куски сходятся в общей
      // вершине. По середине каждого отрезка встречная ось бывала на разном расстоянии — бортик шёл лесенкой
      const wf = edgeWidth(fj);
      const along = (v: number) => {
        const key = `${v}|${sign}`, cached = dividerAt.get(key);
        if (cached) return cached;
        const px = xs[v], py = ys[v];
        let dist = Infinity, hOpp = height[v];
        // Встречная проезжая часть бывает из нескольких путей: на конце соседа f ближе уже следующий
        for (const gi of [...opposite.get(e.way) ?? []].flatMap((w) => wayEdges.get(w) ?? [])) {
          const g = edges[gi], dx = xs[g.b] - xs[g.a], dy = ys[g.b] - ys[g.a], l2 = dx * dx + dy * dy || 1;
          // Только встречные отрезки с той же стороны, что и f
          if (dx * (xs[e.b] - xs[e.a]) + dy * (ys[e.b] - ys[e.a]) >= 0) continue;
          if (sign * ((xs[g.a] + xs[g.b]) / 2 - px) * -(ys[e.b] - ys[e.a]) + sign * ((ys[g.a] + ys[g.b]) / 2 - py) * (xs[e.b] - xs[e.a]) <= 0) continue;
          const t = Math.max(0, Math.min(1, ((px - xs[g.a]) * dx + (py - ys[g.a]) * dy) / l2));
          const d = Math.hypot(xs[g.a] + dx * t - px, ys[g.a] + dy * t - py);
          if (d < dist) { dist = d; hOpp = height[g.a] + (height[g.b] - height[g.a]) * t; }
        }
        if (!Number.isFinite(dist)) {
          const t = Math.max(0, Math.min(1, ((px - xs[f.a]) * (xs[f.b] - xs[f.a]) + (py - ys[f.a]) * (ys[f.b] - ys[f.a])) / (lf * lf)));
          dist = Math.hypot(xs[f.a] + (xs[f.b] - xs[f.a]) * t - px, ys[f.a] + (ys[f.b] - ys[f.a]) * t - py);
        }
        const we = vertexWidth[v], gap = dist - (we + wf) / 2;
        const off = gap < 1 ? dist * we / (we + wf) : we / 2 + gap / 2;
        // leftAt — со стыком: при смещении на полширины даёт точку на краю, масштабом — на расстоянии off от оси
        const [lx, ly] = leftAt(ei, v), half = we / 2 || 1;
        const c = [px + sign * lx * off / half, py + sign * ly * off / half];
        const w = DIVIDER_W_M / 2 / half;
        // Высота — по обоим полотнам: встречные ленты на уклоне бывают чуть разной высоты, а куски бортика строятся то от
        // одной, то от другой — по высоте своей ленты они шли ступеньками. Низ — по нижней, верх — над верхней
        const r = { p: [[c[0] + lx * w, c[1] + ly * w], [c[0] - lx * w, c[1] - ly * w]], own: height[v], opp: hOpp, hi: Math.max(height[v], hOpp) + DIVIDER_H_M };
        // Соседние куски в общей вершине — ровно в одной точке: иначе вершины не сливаются и на стыке рисуется ребро
        dividerAt.set(key, r);
        return r;
      };
      const A = along(e.a), B = along(e.b);
      const [a1, a2] = A.p, [b1, b2] = B.p;
      quad(solid, solidC, PARAPET, [a1[0], a1[1], A.hi], [b1[0], b1[1], B.hi], [b2[0], b2[1], B.hi], [a2[0], a2[1], A.hi]);
      // Каждая сторона — от своей ленты: от нижней из двух основание уходило под верхнюю ленту, и его ребро рвалось.
      // Сторона 1 (+left) смотрит на ленту за разделителем (sign > 0 — встречную), сторона 2 — на другую
      const lo1 = (r: typeof A) => (sign > 0 ? r.opp : r.own), lo2 = (r: typeof A) => (sign > 0 ? r.own : r.opp);
      quad(solid, solidC, PARAPET, [a1[0], a1[1], lo1(A)], [b1[0], b1[1], lo1(B)], [b1[0], b1[1], B.hi], [a1[0], a1[1], A.hi]);
      quad(solid, solidC, PARAPET, [a2[0], a2[1], lo2(A)], [b2[0], b2[1], lo2(B)], [b2[0], b2[1], B.hi], [a2[0], a2[1], A.hi]);
    }
  });

  // --- Опоры мостов: равный шаг вдоль каждого моста, подобранный под пути внизу (см. ниже), — опоры не встают
  // на проезжую часть и рельсы, где это возможно
  const pierWays = new Map<number, number[]>();
  edges.forEach((e, ei) => {
    if (!drawn[ei]) return;
    const tags = ways[e.way].tags;
    if (!isDeck(ei)) return;
    // Коридор внутри здания (indoor) держит само здание — опоры не нужны
    if (isIndoorRoad(tags)) return;
    // Тротуар на общем полотне с проезжей частью держится на её опорах
    if (PATHS.has(tags.highway) && [0, 1].some((k) => neighbour[k][ei] >= 0 && !PATHS.has(ways[edges[neighbour[k][ei]].way].tags.highway))) return;
    const l = pierWays.get(e.way); if (l) l.push(ei); else pierWays.set(e.way, [ei]);
  });
  /** Запас от опоры до края пути внизу: < 0 — задевает. Рельсы — по ширине шпал. */
  const pierClearance = (cx: number, cy: number, nx: number, ny: number, half: number, top: number, wi: number) => {
    // Опора — отрезок поперёк моста (центр ± half по нормали), толщина PIER_THICK_M
    const p: [number, number] = [cx + nx * half, cy + ny * half], q: [number, number] = [cx - nx * half, cy - ny * half];
    let best = Infinity;
    const gx0 = Math.floor((Math.min(p[0], q[0]) - 15) / CELL), gx1 = Math.floor((Math.max(p[0], q[0]) + 15) / CELL);
    const gy0 = Math.floor((Math.min(p[1], q[1]) - 15) / CELL), gy1 = Math.floor((Math.max(p[1], q[1]) + 15) / CELL);
    const seen = new Set<number>();
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) for (const fj of grid.get(gk(gx, gy)) ?? []) {
      if (seen.has(fj)) continue;
      seen.add(fj);
      const f = edges[fj];
      if (group[f.way] === group[wi] || Math.max(height[f.a], height[f.b]) > top - 2) continue;
      // Тоннели и пути под землёй опоре не мешают
      if (isTunnel(ways[f.way].tags) || Math.max(height[f.a], height[f.b]) < -1) continue;
      const tags = ways[f.way].tags;
      const halfF = isRailTags(tags) ? 1.6 : widths[f.way] / 2;
      const d = segmentDistance(p, q, [xs[f.a], ys[f.a]], [xs[f.b], ys[f.b]]) - halfF - PIER_THICK_M / 2 - 0.5;
      best = Math.min(best, d);
    }
    return best;
  };
  for (const [wi, list] of pierWays) {
    // Длина вдоль пути до начала каждого отрезка
    const starts: number[] = [];
    let total = 0;
    for (const ei of list) { starts.push(total); total += len(edges[ei]); }
    const at = (sAlong: number) => {
      let k = 0;
      while (k < list.length - 1 && starts[k + 1] <= sAlong) k++;
      const e = edges[list[k]], l = len(e) || 1, t = Math.max(0, Math.min(1, (sAlong - starts[k]) / l));
      return { ei: list[k], x: xs[e.a] + (xs[e.b] - xs[e.a]) * t, y: ys[e.a] + (ys[e.b] - ys[e.a]) * t, h: height[e.a] + (height[e.b] - height[e.a]) * t, dx: (xs[e.b] - xs[e.a]) / l, dy: (ys[e.b] - ys[e.a]) / l };
    };
    cur = wi;
    // Запас до путей внизу в каждом метре вдоль моста (NaN — полотно слишком низко, опора не нужна)
    const n1 = Math.floor(total) + 1;
    const clr = new Float64Array(n1);
    for (let i = 0; i < n1; i++) {
      const c = at(i);
      clr[i] = c.h - DECK_M < 0.5 ? NaN : pierClearance(c.x, c.y, -c.dy, c.dx, widths[wi] * 0.3, c.h - DECK_M, wi);
    }
    // Шаг (одинаковый в пределах моста) и сдвиг первой опоры — с наименьшим числом опор на путях внизу; при
    // равенстве — шаг ближе к PIER_STEP_M, затем больший наименьший запас
    let best: { step: number; phase: number; bad: number; dev: number; min: number; asym: number } | undefined;
    for (let step = PIER_STEP_MIN_M; step <= PIER_STEP_MAX_M; step++) {
      for (let phase = 0; phase < step; phase++) {
        let bad = 0, min = Infinity, first = -1, last = -1;
        for (let i = phase; i < n1; i += step) {
          if (Number.isNaN(clr[i]) || i < PIER_END_M || i > n1 - 1 - PIER_END_M) continue;
          if (clr[i] < 0) bad++;
          min = Math.min(min, clr[i]);
          if (first < 0) first = i;
          last = i;
        }
        // Опоры — симметрично по мосту (одна — посередине), а не от его начала
        const asym = first < 0 ? Infinity : Math.abs(first - (n1 - 1 - last));
        const dev = Math.abs(step - PIER_STEP_M);
        if (!best || bad < best.bad || (bad === best.bad && (dev < best.dev || (dev === best.dev && (asym < best.asym || (asym === best.asym && min > best.min)))))) best = { step, phase, bad, dev, min, asym };
      }
    }
    if (!best) continue;
    for (let i = best.phase; i < n1; i += best.step) {
      if (Number.isNaN(clr[i]) || i < PIER_END_M || i > n1 - 1 - PIER_END_M) continue;
      // Опора на пути внизу — подвинуть на пару метров, если рядом свободнее
      let j = i;
      for (let d = 1; d <= PIER_NUDGE_M && clr[j] < 0; d++) for (const k of [i - d, i + d]) if (k >= 0 && k < n1 && !Number.isNaN(clr[k]) && clr[k] > clr[j]) j = k;
      const c = at(j);
      if (clr[j] >= 0) { pierBox(c.x, c.y, c.dx, c.dy, PIER_THICK_M, widths[wi] * 0.6, c.h - DECK_M); continue; }
      // Всё же на пути внизу (обычно путь идёт вдоль моста под ним) — опора делится на куски по сторонам от пути
      const half = widths[wi] * 0.3, nx = -c.dy, ny = c.dx, STEP = 0.5;
      let run: number | undefined;
      for (let u = -half; u <= half + STEP / 2; u += STEP) {
        const free = u <= half && pierClearance(c.x + nx * u, c.y + ny * u, nx, ny, 0, c.h - DECK_M, wi) >= 0;
        if (free) { run ??= u; continue; }
        if (run !== undefined && u - STEP - run >= 1) {
          const m = (run + u - STEP) / 2;
          pierBox(c.x + nx * m, c.y + ny * m, c.dx, c.dy, PIER_THICK_M, u - STEP - run, c.h - DECK_M);
        }
        run = undefined;
      }
    }
  }

  roadStage('дороги на земле');
  // --- Дороги на земле: всё, что не нарисовано объёмом (кроме рельсов)
  const groundP: number[] = [], groundC: number[] = [], groundW: number[] = [];
  /**
   * Разбивка поверхности (отладка, этап 1): ленты, пятна перекрёстков, заливки и площади не рисуются сами, а отдают
   * контуры; поверхность — куски встык по приоритету (road-partition), цвет — по владельцу.
   */
  const fps: Footprint[] = [];
  /** Подъём тротуара над дорогой на высоту бордюра, по вершинам (см. щели ниже). */
  const kerbRaise = new Float64Array(n);
  /**
   * Покрытие собирается по материалу, а не по путям: куски не принадлежат линиям (их не выделить — клик выбирает
   * ближайшую линию под куском). Проезжая часть важнее дорожек; площади (area:highway, парковки…) — важнее обеих.
   */
  const matOf = (wi: number) => (PATHS.has(ways[wi].tags.highway) ? MAT_PATH : MAT_ROAD);
  const matPrio = (m: number) => (m === MAT_ROAD ? 3 : 5);
  let areaZAt: ((x: number, y: number) => number) | undefined;
  if (ground) {
    /** Точка ленты: рельеф под коридором выровнен по профилю (road-terrain), лента — ровно по профилю. */
    const onGround = (x: number, y: number, z: number) => [x, y, z];
    const flat = edges.map((e, ei) => !drawn[ei] && !isRailTags(ways[e.way].tags));
    const fAdj: number[][] = Array.from({ length: n }, () => []);
    edges.forEach((e, i) => { if (flat[i]) { fAdj[e.a].push(i); fAdj[e.b].push(i); } });
    const isPath = (wi: number) => PATHS.has(ways[wi].tags.highway);
    const zOf = (wi: number) => (isPath(wi) ? GROUND_PATH_Z : GROUND_ROAD_Z);
    const colOf = (wi: number) => (isPath(wi) ? PATH_TOP : ASPHALT);
    const push = (wi: number, c: Rgb, ...p: number[]) => {
      groundP.push(...p);
      for (let i = 0; i < p.length / 3; i++) groundC.push(...c);
      for (let i = 0; i < p.length / 9; i++) groundW.push(wi);
    };

    // --- Щели между параллельными лентами (единый поперечник): узкие (до FILL_GAP_M) заполняются покрытием. Не
    // заполняем, если в щели газон (landuse=grass, area:highway=verge) или вдоль неё ограждение. Между проезжей
    // частью и тротуаром — бордюр: тротуар и заполнение выше дороги на его высоту (линия barrier=kerb в щели, иначе
    // 0,15 м), у края проезжей части — вертикальная грань; узел kerb=lowered/flush рядом опускает бордюр (переход)
    const fills: { e: number; f: number; side: number; ta: number; tb: number; kerb: number }[] = [];
    {
      const segs = (kind: string) => areas.filter((a) => a.kind === kind).flatMap((a) => {
        const pts = a.polygons[0].outer.map(toLocal), h = kerbHeight(a.tags), out: number[][] = [];
        for (let i = 1; i < pts.length; i++) out.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], h]);
        return out;
      });
      const kerbSegs = segs('kerb'), dividerSegs = segs('divider');
      const kerbPts = areas.filter((a) => a.kind === 'kerb_point').map((a) => { const [x, y] = toLocal(a.polygons[0].outer[0]); return [x, y, kerbHeight(a.tags)]; });
      const verges = areas.filter((a) => a.kind === 'verge').flatMap((a) => a.polygons.map((p) => p.outer.map(toLocal) as [number, number][]));
      const vergeBox = verges.map((r) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; });
      const crosses = (p: [number, number], q: [number, number], list: number[][]) => list.find((sg) => segmentsCross(p, q, [sg[0], sg[1]], [sg[2], sg[3]]));
      const inVerge = (p: [number, number]) => verges.some((r, i) => p[0] >= vergeBox[i][0] && p[0] <= vergeBox[i][2] && p[1] >= vergeBox[i][1] && p[1] <= vergeBox[i][3] && pointInRing(p, r));
      const onRoad = new Uint8Array(n);
      edges.forEach((e, ei) => { if (flat[ei] && !isPath(e.way)) { onRoad[e.a] = 1; onRoad[e.b] = 1; } });
      for (const { ei, f: fj, side, ta, tb } of bandPairs) {
        if (!flat[ei] || !flat[fj]) continue;
        const e = edges[ei], f = edges[fj];
        const pe = isPath(e.way), pf = isPath(f.way);
        // Пара «дорога — тротуар» берётся со стороны дороги; одного вида — от меньшего номера (без двойной заливки)
        if (pe && !pf) continue;
        if (pe === pf && ei > fj) continue;
        const at = (tt: number): [number, number] => [xs[f.a] + (xs[f.b] - xs[f.a]) * tt, ys[f.a] + (ys[f.b] - ys[f.a]) * tt];
        const PA = at(ta), PB = at(tb), A: [number, number] = [xs[e.a], ys[e.a]], B: [number, number] = [xs[e.b], ys[e.b]];
        const half = (widths[e.way] + widths[f.way]) / 2;
        const gA = Math.hypot(PA[0] - A[0], PA[1] - A[1]) - half, gB = Math.hypot(PB[0] - B[0], PB[1] - B[1]) - half;
        if (Math.max(gA, gB) > FILL_GAP_M) continue;
        const mE: [number, number] = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], mF: [number, number] = [(PA[0] + PB[0]) / 2, (PA[1] + PB[1]) / 2];
        if (crosses(mE, mF, dividerSegs) || crosses(A, PA, dividerSegs) || crosses(B, PB, dividerSegs)) continue;
        if (inVerge([(mE[0] + mF[0]) / 2, (mE[1] + mF[1]) / 2])) continue;
        let kerb = 0;
        if (!pe && pf) {
          const k = crosses(mE, mF, kerbSegs) ?? crosses(A, PA, kerbSegs) ?? crosses(B, PB, kerbSegs);
          kerb = k ? k[4] : DEFAULT_KERB_M;
          for (const v of [f.a, f.b]) kerbRaise[v] = Math.max(kerbRaise[v], kerb);
        }
        if (Math.min(gA, gB) > 0.05) fills.push({ e: ei, f: fj, side, ta, tb, kerb });
      }
      // Переход: вершина тротуара на проезжей части — без подъёма; узел kerb=lowered/flush рядом — его высота
      for (let v = 0; v < n; v++) {
        if (!kerbRaise[v]) continue;
        if (onRoad[v]) { kerbRaise[v] = 0; continue; }
        for (const [x, y, h] of kerbPts) if (Math.hypot(x - xs[v], y - ys[v]) < KERB_NODE_REACH_M) kerbRaise[v] = Math.min(kerbRaise[v], h);
      }
    }
    /** Смещение к левому краю (как leftAt, но по сети дорог на земле и со своей шириной пути). */
    /**
     * Продолжение отрезка в узле, где сходятся три и больше лент: самое прямое среди того же класса (проезжая —
     * с проезжей, дорожка — с дорожкой), взаимно и с изломом не больше JOIN_MAX_BEND. С ним — общий стык (miter):
     * иначе торцы прямые и на изломе остаётся клин (дорожка, примкнувшая к узлу изгиба дороги; Т-образный узел).
     */
    /**
     * Смена ширины на стыке (число полос): ширина ленты по отрезку и его концу. На стыке — средняя, к своей ширине
     * пути — линейно на половине длины перехода по каждую сторону (по цепочке отрезков того же пути).
     */
    const taperHalf = new Map<number, number>();
    const halfAt = (ei: number, v: number) => taperHalf.get(ei * 2 + (edges[ei].a === v ? 0 : 1)) ?? widths[edges[ei].way] / 2;
    const throughOf = (ei: number, v: number): number | undefined => {
      const ds = fAdj[v];
      const out = (ej: number) => { const u = other(edges[ej], v), l = Math.hypot(xs[u] - xs[v], ys[u] - ys[v]) || 1; return [(xs[u] - xs[v]) / l, (ys[u] - ys[v]) / l]; };
      /** Излом между ej и ek не больше JOIN_MAX_BEND (два отрезка в одну сторону — не продолжение: стык уходит в бесконечность). */
      const straight = (ej: number, ek: number, bend = JOIN_MAX_BEND) => { const [ax, ay] = out(ej), [bx, by] = out(ek); return ax * bx + ay * by < -Math.cos(bend); };
      // Две ленты: угол (поворот пути) — стыком; почти в одну сторону (две ветви у поднятого ствола) — нет
      if (ds.length === 2) { const o = ds[0] === ei ? ds[1] : ds[0]; return straight(ei, o, CORNER_MAX_BEND) ? o : undefined; }
      // Переход на мост: на земле один отрезок, дорог в вершине две — стык с поднятым
      if (ds.length === 1 && drawnAdj[v].length === 1 && roadAdj[v].length === 2) return drawnAdj[v][0];
      // Развилка полос: торцы ствола и ветвей — поперёк ствола (см. forkCap), без стыка
      if (ds.length < 3 || forkNodes.has(v)) return undefined;
      // Свой путь (продолжение того же пути) — прежде более прямого чужого (примыкающий проезд)
      const best = (ej: number) => {
        const [ax, ay] = out(ej), p = isPath(edges[ej].way);
        let bi: number | undefined, bs = Infinity;
        for (const ek of ds) {
          if (ek === ej || isPath(edges[ek].way) !== p || !straight(ej, ek)) continue;
          // Узкий примыкающий проезд широкой дороге не пара: её торец под его углом — клин (и его короткая лента вырождается)
          const wa = widths[edges[ej].way], wb = widths[edges[ek].way];
          if (Math.min(wa, wb) < Math.max(wa, wb) * JOIN_MIN_WIDTH_RATIO) continue;
          const [bx, by] = out(ek), score = ax * bx + ay * by - (edges[ek].way === edges[ej].way ? 1 : 0);
          if (score < bs) { bs = score; bi = ek; }
        }
        return bi;
      };
      const o = best(ei);
      return o !== undefined && best(o) === ei ? o : undefined;
    };
    const flatLeft = (ei: number, v: number): [number, number] => {
      const e = edges[ei], half = halfAt(ei, v), l = len(e) || 1;
      const nx = -(ys[e.b] - ys[e.a]) / l, ny = (xs[e.b] - xs[e.a]) / l;
      const oi = throughOf(ei, v);
      if (oi === undefined) return [nx * half, ny * half];
      const o = edges[oi], far = other(o, v), ol = len(o) || 1;
      let ox = (xs[far] - xs[v]) / ol, oy = (ys[far] - ys[v]) / ol;
      if (v === e.a) { ox = -ox; oy = -oy; }
      let mx = nx - oy, my = ny + ox;
      const ml = Math.hypot(mx, my);
      if (ml < 1e-3) return [nx * half, ny * half];
      mx /= ml; my /= ml;
      const k = half / Math.max(mx * nx + my * ny, 0.3);
      return [mx * k, my * k];
    };
    /**
     * Развилка полос (4 полосы → 3 + 1): ленты ветвей из одного узла по своим осям ложатся друг на друга, и общий
     * профиль у узла сужается («горлышко»). Ветви сдвигаются поперёк ствола и встают рядом, внешними краями — по краям
     * ствола; дальше сдвиг убывает по мере того, как ветви сами расходятся. Сдвиг — по отрезку и его концу.
     */
    const forkShift = new Map<number, [number, number]>();
    /** Торец ветви в узле развилки — поперёк ствола (своим поперёк — клиновидные щели с торцом ствола): нормаль влево по ходу. */
    const forkCap = new Map<number, [number, number]>();
    /** Сдвиги от разных развилок на одном отрезке (короткий съезд между двумя развилками) складываются. */
    const addShift = (key: number, [x, y]: [number, number]) => { const o = forkShift.get(key); forkShift.set(key, o ? [o[0] + x, o[1] + y] : [x, y]); };
    /** Узлы развилок полос. */
    const forkNodes = new Set<number>();
    const shiftKey = (ei: number, v: number) => ei * 2 + (edges[ei].a === v ? 0 : 1);
    for (let v = 0; v < n; v++) {
      const rs = fAdj[v].filter((ei) => !isPath(edges[ei].way));
      if (rs.length !== 3 || new Set(rs.map((ei) => edges[ei].way)).size !== 3) continue;
      const dir = (ei: number) => { const u = other(edges[ei], v), l = Math.hypot(xs[u] - xs[v], ys[u] - ys[v]) || 1; return [(xs[u] - xs[v]) / l, (ys[u] - ys[v]) / l]; };
      // Ствол — отрезок напротив двух ветвей, ветви — под острым углом друг к другу
      let found: { t: number; br: number[] } | undefined;
      for (const t of rs) {
        const br = rs.filter((ei) => ei !== t), [d1, d2, dt] = [dir(br[0]), dir(br[1]), dir(t)];
        if (d1[0] * d2[0] + d1[1] * d2[1] < Math.cos(FORK_MAX_ANGLE)) continue;
        if (-(dt[0] * d1[0] + dt[1] * d1[1]) < Math.cos(FORK_MAX_ANGLE) || -(dt[0] * d2[0] + dt[1] * d2[1]) < Math.cos(FORK_MAX_ANGLE)) continue;
        found = { t, br };
      }
      if (!found) continue;
      const wt = widths[edges[found.t].way], ws = found.br.map((ei) => widths[edges[ei].way]), sum = ws[0] + ws[1];
      // Ширины ветвей вместе — примерно ствол (полосы делятся), а не съезд с широкой дороги на узкую
      if (sum < wt * 0.7 || sum > wt * 1.6) continue;
      forkNodes.add(v);
      const [tx, ty] = dir(found.t), fx = -tx, fy = -ty, nx = -fy, ny = fx; // по ходу через узел и влево
      const side = found.br.map((ei) => { const [bx, by] = dir(ei); return fx * by - fy * bx; });
      const left = side[0] >= side[1] ? 0 : 1;
      /** Отрезки ветви от узла (пока путь тот же и без развилок), не дальше FORK_REACH_M. */
      const chain = (be: number) => {
        const out: { ei: number; from: number; to: number; at: number }[] = [];
        let ei = be, at = v, walked = 0;
        for (;;) {
          const u = other(edges[ei], at);
          out.push({ ei, from: at, to: u, at: walked += len(edges[ei]) });
          const next = fAdj[u].length === 2 ? fAdj[u].find((ej) => ej !== ei) : undefined;
          if (next === undefined || edges[next].way !== edges[be].way || walked > FORK_REACH_M) return out;
          ei = next; at = u;
        }
      };
      const chains = found.br.map(chain);
      found.br.forEach((be, k) => {
        // Боковое положение оси ветви: левая — у левого края, правая — у правого. Внешние края — по краям ствола
        // (ветви шире него вместе — налегают посередине; уже — посередине начинается разделительная)
        const half = wt / 2, target = k === left ? half - ws[k] / 2 : -(half - ws[k] / 2);
        let f = 1;
        addShift(shiftKey(be, v), [nx * target, ny * target]);
        forkCap.set(shiftKey(be, v), [nx, ny]);
        const ch = chains[k];
        ch.forEach(({ ei, to, at: walked }, i) => {
          // Сдвиг — сколько ещё не хватает до своего бокового положения поперёк ствола: ветвь идёт вдоль ствола, пока
          // сама не разойдётся. Не растёт (дорога, изогнутая назад, не раздувает его) и не медленнее, чем до нуля к
          // FORK_REACH_M
          const sep = (xs[to] - xs[v]) * nx + (ys[to] - ys[v]) * ny;
          f = Math.min(f, Math.max(0, Math.min(1, (target - sep) / target)), Math.max(0, 1 - walked / FORK_REACH_M));
          if (i === ch.length - 1) f = Math.min(f, 0); // конец цепочки — без сдвига (дальше лента своя)
          const sh: [number, number] = [nx * target * f, ny * target * f];
          addShift(shiftKey(ei, to), sh);
          const next = ch[i + 1];
          if (next) addShift(shiftKey(next.ei, to), sh);
        });
      });
    }
    for (let v = 0; v < n; v++) {
      if (forkNodes.has(v)) continue;
      const ds = fAdj[v];
      if (ds.length < 2) continue;
      for (const e1 of ds) {
        const e2 = throughOf(e1, v);
        if (e2 === undefined || e2 < e1) continue;
        const w1 = widths[edges[e1].way], w2 = widths[edges[e2].way];
        if (Math.abs(w1 - w2) < 0.1) continue;
        const mid = (w1 + w2) / 4, reach = Math.min(TAPER_MAX_M, Math.max(TAPER_MIN_M, TAPER_PER_M * Math.abs(w1 - w2))) / 2;
        for (const be of [e1, e2]) {
          const own = widths[edges[be].way] / 2, way = edges[be].way;
          taperHalf.set(shiftKey(be, v), mid);
          let ei = be, at = v, walked = 0;
          for (;;) {
            const u = other(edges[ei], at);
            walked += len(edges[ei]);
            const h = walked >= reach ? own : mid + (own - mid) * (walked / reach);
            taperHalf.set(shiftKey(ei, u), h);
            if (walked >= reach) break;
            const next = fAdj[u].length === 2 ? fAdj[u].find((ej) => ej !== ei) : undefined;
            if (next === undefined || edges[next].way !== way) break;
            taperHalf.set(shiftKey(next, u), h);
            ei = next; at = u;
          }
        }
      }
    }
    edges.forEach((e, ei) => {
      if (!flat[ei]) return;
      const z = zOf(e.way), za = base[e.a] + z + kerbRaise[e.a], zb = base[e.b] + z + kerbRaise[e.b];
      const leftEnd = (v: number): [number, number] => {
        const cap = forkCap.get(shiftKey(ei, v));
        if (!cap) return flatLeft(ei, v);
        // Влево по ходу ствола = влево по отрезку, если он идёт от узла; иначе — вправо
        const k = (v === e.a ? 1 : -1) * widths[e.way] / 2;
        return [cap[0] * k, cap[1] * k];
      };
      const [lax, lay] = leftEnd(e.a), [lbx, lby] = leftEnd(e.b);
      const [sax, say] = forkShift.get(shiftKey(ei, e.a)) ?? [0, 0], [sbx, sby] = forkShift.get(shiftKey(ei, e.b)) ?? [0, 0];
      const ax = xs[e.a] + sax, ay = ys[e.a] + say, bx = xs[e.b] + sbx, by = ys[e.b] + sby;
      const p0 = onGround(ax + lax, ay + lay, za), p1 = onGround(bx + lbx, by + lby, zb);
      const p2 = onGround(bx - lbx, by - lby, zb), p3 = onGround(ax - lax, ay - lay, za);
      // fixed — конец уже собран (стык с продолжением, развилка полос): сборка узла его не трогает
      const fixedAt = (v: number) => throughOf(ei, v) !== undefined || forkNodes.has(v);
      if (debug) dbgFlatRib.set(ei, { q: [...p0, ...p1, ...p2, ...p3], mat: matOf(e.way), fixed: [fixedAt(e.a), fixedAt(e.b)] });
      // Против часовой сверху: нормаль вверх
      // Разбивка: четырёхугольник отрезка (в ячейке Clipper объединит их заливкой; длинный контур участка пересекался
      // с каждой ячейкой целиком и был в разы медленнее)
      if (partitionDebug) { const m = matOf(e.way); fps.push({ owner: m, prio: matPrio(m), shape: [[p0, p1, p2, p3].map((q) => [q[0], q[1]] as [number, number])] }); }
      else push(e.way, colOf(e.way), ...p3, ...p2, ...p1, ...p3, ...p1, ...p0);
    });
    /**
     * Полигон перекрёстка (как в osm2streets): дороги узла по кругу; у соседних по кругу дорог — угол бордюров P,
     * пересечение левого края одной и правого края следующей; угол скругляется: дуга (квадратичная кривая с вершиной в P)
     * от точек на краях дальше P на радиус. Почти прямое продолжение или угол больше развёрнутого — края соединяются
     * прямо на полуширине. Конец каждой дороги — от правого угла до левого.
     */
    /**
     * Скругления на одном бордюре между двумя соседними перекрёстками (нос островка между параллельными проездами):
     * сколько касательная каждого угла хочет занять от своего узла. Не помещаются обе — укорачиваются пропорционально
     * и сходятся касательно: один плавный нос вместо двух дуг встык остриём. Ключ — бордюр: пара узлов и сторона.
     */
    const kerbDemand = new Map<string, { v: number; T: number }[]>();
    let measuring = false;
    const kerbKey = (v: number, end: number, side: number) => (v < end ? `${v}:${end}:${side}` : `${end}:${v}:${-side}`);
    /** Следующий отрезок улицы за узлом at (своим путём или продолжением улицы; узлы, где только дорожки, — насквозь). */
    const nextOf = (cur: number, at: number, wi: number): number | undefined => {
      const roadsHere = fAdj[at].filter((x) => x !== cur && !isPath(edges[x].way));
      const t0 = ways[wi].tags, tn = roadsHere.length === 1 ? ways[edges[roadsHere[0]].way].tags : undefined;
      return tn && (edges[roadsHere[0]].way === wi || (tn.highway === t0.highway && tn.name === t0.name)) ? roadsHere[0] : undefined;
    };
    const junctionRing = (v: number, es: number[]): { ring: [number, number][]; arms: { way: number; ang: number; h: number }[]; corners: { pts: [number, number][]; mid: [number, number] }[] } | undefined => {
      const roads = es.map((ei) => {
        const e = edges[ei], far = other(e, v), l = Math.hypot(xs[far] - xs[v], ys[far] - ys[v]) || 1;
        const dx = (xs[far] - xs[v]) / l, dy = (ys[far] - ys[v]) / l;
        // Запас для скругления — вдоль пути до следующего перекрёстка (узлы пути у перекрёстка часто в паре метров:
        // по первому отрезку скругление обрезалось до крошечного), но почти по прямой: на изгибе край уходит в сторону
        let reach = l, cur = ei, at = far;
        while (reach < 40) {
          // Дальше по своему пути — и через узлы, где примыкают только дорожки (переходы в паре метров от перекрёстка)
          // или на продолжение улицы другим путём (тот же класс и имя)
          const next = nextOf(cur, at, e.way);
          if (next === undefined) break;
          const nf = other(edges[next], at), nl = Math.hypot(xs[nf] - xs[at], ys[nf] - ys[at]);
          if (((xs[nf] - xs[at]) * dx + (ys[nf] - ys[at]) * dy) / (nl || 1) < STRAIGHT_COS || Math.abs((xs[nf] - xs[v]) * -dy + (ys[nf] - ys[v]) * dx) > STRAIGHT_OFF_M) break;
          reach += nl; cur = next; at = nf;
        }
        // Дальше — следующие прямые участки за изломами (до двух): у короткого прямого участка скругление касается
        // бордюра уже за изломом
        const legs = [{ x: xs[v], y: ys[v], dx, dy, len: reach }];
        let total = reach, lcur = cur, lat = at;
        while (legs.length < 3 && total < 40) {
          const nx0 = nextOf(lcur, lat, e.way);
          if (nx0 === undefined) break;
          let f = other(edges[nx0], lat), L0 = Math.hypot(xs[f] - xs[lat], ys[f] - ys[lat]) || 1;
          const ldx = (xs[f] - xs[lat]) / L0, ldy = (ys[f] - ys[lat]) / L0, last = legs[legs.length - 1];
          if (ldx * last.dx + ldy * last.dy < 0.5) break;
          const leg = { x: xs[lat], y: ys[lat], dx: ldx, dy: ldy, len: L0 };
          let c2 = nx0;
          for (;;) {
            const nn = nextOf(c2, f, e.way);
            if (nn === undefined || leg.len + total >= 40) break;
            const g = other(edges[nn], f), gl = Math.hypot(xs[g] - xs[f], ys[g] - ys[f]) || 1;
            if (((xs[g] - xs[f]) * ldx + (ys[g] - ys[f]) * ldy) / gl < STRAIGHT_COS || Math.abs((xs[g] - leg.x) * -ldy + (ys[g] - leg.y) * ldx) > STRAIGHT_OFF_M) break;
            leg.len += gl; c2 = nn; f = g;
          }
          legs.push(leg);
          total += leg.len; lcur = c2; lat = f;
        }
        return { way: e.way, dx, dy, nx: -dy, ny: dx, h: widths[e.way] / 2, len: reach, end: at, ang: Math.atan2(dy, dx), legs };
      }).sort((a, b) => a.ang - b.ang);
      const k = roads.length;
      /** Точка на краю дороги i: side +1 — левый, −1 — правый, на расстоянии t от узла. */
      const edgePt = (i: number, side: number, t: number): [number, number] => {
        const q = roads[i];
        return [xs[v] + q.dx * t + q.nx * q.h * side, ys[v] + q.dy * t + q.ny * q.h * side];
      };
      /** Угол i — между дорогой i и следующей: его точки и середина (по ней граница секторов дорог). */
      /** Угол: точки, середина; ta — где он начинается на левом краю дороги i, tb — где кончается на правом краю следующей. */
      const corners: { pts: [number, number][]; mid: [number, number]; ta: number; tb: number }[] = [];
      for (let i = 0; i < k; i++) {
        const a = roads[i], b = roads[(i + 1) % k];
        // Левый край a: v + n_a h_a + d_a s; правый край b: v − n_b h_b + d_b u
        const ox = -b.nx * b.h - a.nx * a.h, oy = -b.ny * b.h - a.ny * a.h;
        const den = a.dx * -b.dy - a.dy * -b.dx;
        let s = NaN, u = NaN;
        if (Math.abs(den) > 0.05) { s = (ox * -b.dy - oy * -b.dx) / den; u = (a.dx * oy - a.dy * ox) / den; }
        const limit = (q: typeof a) => Math.max(q.h, Math.min(q.len, 4 * q.h + 6));
        const R = Math.min(cornerRadius(a.way), cornerRadius(b.way));
        if (s < 0 && u < 0 && -s <= 2 * Math.max(a.h, b.h) && -u <= 2 * Math.max(a.h, b.h)) {
          // Внешний угол поворота (больше развёрнутого): края сходятся за узлом — остриё, как у ленты со скосом (хорда на
          // полуширине оставляла выемку снаружи поворота)
          const P: [number, number] = [xs[v] + a.nx * a.h + a.dx * s, ys[v] + a.ny * a.h + a.dy * s];
          corners.push({ pts: [P], mid: P, ta: s, tb: u });
          continue;
        }
        if (!(s > 0 && u > 0 && s <= limit(a) && u <= limit(b))) {
          // Без угла: прямо от левого края a к правому краю b
          // У самого узла — там кончаются ленты (на полуширине дальше по краю оставалась выемка между концами лент)
          const p1 = edgePt(i, 1, 0), p2 = edgePt((i + 1) % k, -1, 0);
          corners.push({ pts: [p1, p2], mid: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2], ta: 0, tb: 0 });
          continue;
        }
        const P: [number, number] = [xs[v] + a.nx * a.h + a.dx * s, ys[v] + a.ny * a.h + a.dy * s];
        // Дорожка у проезжей части — прямое примыкание: угол без скругления (дорожка доходит до края проезжей части,
        // без выступа покрытия дороги на дорожку)
        if (isPath(a.way) !== isPath(b.way)) { corners.push({ pts: [P], mid: P, ta: s, tb: u }); continue; }
        // Дуга окружности радиуса R, касательная к обоим краям: касание на расстоянии R / tg(φ/2) от угла P (φ — угол
        // между краями); не хватает длины края — радиус меньше, чтобы дуга вписалась
        type Leg = { x: number; y: number; dx: number; dy: number; len: number };
        /** Край участка: точка начала со смещением на полуширину (side +1 — левый) и направление. */
        const kerbLine = (q: typeof a, g: Leg, side: number) => ({ x: g.x - g.dy * q.h * side, y: g.y + g.dx * q.h * side, dx: g.dx, dy: g.dy });
        /** Пересечение линий p + d·t и q + e·w: [t, w]. */
        const cross = (p: { x: number; y: number; dx: number; dy: number }, q: { x: number; y: number; dx: number; dy: number }): [number, number] | undefined => {
          const dn = p.dx * -q.dy - p.dy * -q.dx;
          if (Math.abs(dn) < 1e-6) return;
          const ox2 = q.x - p.x, oy2 = q.y - p.y;
          return [(ox2 * -q.dy - oy2 * -q.dx) / dn, (p.dx * oy2 - p.dy * ox2) / dn];
        };
        /** Вершины бордюра на изломах до участка m (side): [точки, параметр первой на крае первого участка]. */
        const kerbWalk = (q: typeof a, m: number, side: number): { pts: [number, number][]; t0: number } => {
          const pts: [number, number][] = [];
          let t0 = NaN;
          for (let g = 1; g <= m; g++) {
            const l1 = kerbLine(q, q.legs[g - 1], side), l2 = kerbLine(q, q.legs[g], side), c = cross(l1, l2);
            const t = c ? c[0] : q.legs[g - 1].len;
            pts.push([l1.x + l1.dx * t, l1.y + l1.dy * t]);
            if (g === 1) t0 = t;
          }
          return { pts, t0 };
        };
        /** Дуга радиуса R, касательная к краю участка ia дороги a и участка ib дороги b; касание вне участков — нет. */
        const arcOn = (ia: number, ib: number, Lmax: number | undefined) => {
          const la = kerbLine(a, a.legs[ia], 1), lb = kerbLine(b, b.legs[ib], -1), c = cross(la, lb);
          if (!c) return;
          const [s2, u2] = c;
          const phi = Math.acos(Math.max(-1, Math.min(1, la.dx * lb.dx + la.dy * lb.dy)));
          if (phi < 0.05) return;
          const tanHalf = Math.tan(phi / 2);
          let L = R / Math.max(tanHalf, 1e-3);
          if (Lmax !== undefined) L = Math.min(L, Lmax);
          // Касания — на своих участках (у первого — дальше угла бордюров)
          const ta2 = s2 + L, tb2 = u2 + L;
          if (Lmax === undefined && (ta2 > a.legs[ia].len || tb2 > b.legs[ib].len || ta2 < (ia ? 0 : s2) || tb2 < (ib ? 0 : u2))) return;
          return { P: [la.x + la.dx * s2, la.y + la.dy * s2] as [number, number], la, lb, L, phi, s2, u2 };
        };
        // Полный радиус: по первым участкам, иначе — по краю за изломом (короткий прямой участок у перекрёстка);
        // не вписывается нигде — по первым участкам, меньшим радиусом
        let pick: { ia: number; ib: number; arc: NonNullable<ReturnType<typeof arcOn>> } | undefined;
        const full0 = arcOn(0, 0, undefined);
        // Бордюр общий с соседним перекрёстком и полные касательные на нём не помещаются вдвоём — делить (ниже)
        const shared = !measuring && !!full0 && ([[kerbKey(v, a.end, 1), s, a], [kerbKey(v, b.end, -1), u, b]] as const).some(([key, t0, q]) => {
          const o = kerbDemand.get(key)?.find((d) => d.v !== v);
          return !!o && t0 + full0.L + o.T > q.len;
        });
        if (full0 && !shared && full0.s2 + full0.L <= limit(a) && full0.u2 + full0.L <= limit(b)) pick = { ia: 0, ib: 0, arc: full0 };
        for (let sum = 1; !pick && !shared && sum <= 4; sum++) for (let ia = 0; ia <= sum && !pick; ia++) {
          const ib = sum - ia;
          if (ia >= a.legs.length || ib >= b.legs.length) continue;
          const arc = arcOn(ia, ib, undefined);
          if (arc) pick = { ia, ib, arc };
        }
        if (!pick) {
          const phi0 = Math.acos(Math.max(-1, Math.min(1, a.dx * b.dx + a.dy * b.dy)));
          let L = R / Math.max(Math.tan(phi0 / 2), 1e-3);
          L = Math.min(L, limit(a) - s, limit(b) - u);
          const ka = kerbKey(v, a.end, 1), kb = kerbKey(v, b.end, -1);
          if (measuring) {
            for (const [key, T] of [[ka, s + L], [kb, u + L]] as const) { const l = kerbDemand.get(key); if (l) l.push({ v, T }); else kerbDemand.set(key, [{ v, T }]); }
          } else for (const [key, t0, q] of [[ka, s, a], [kb, u, b]] as const) {
            const o = kerbDemand.get(key)?.find((d) => d.v !== v);
            const T = t0 + L;
            if (o && T + o.T > q.len) L = Math.min(L, (q.len * T) / (T + o.T) - t0);
          }
          const arc = L > 0.05 ? arcOn(0, 0, L) : undefined;
          if (arc) pick = { ia: 0, ib: 0, arc };
        } else if (measuring && pick.ia === 0 && pick.ib === 0) {
          for (const [key, T] of [[kerbKey(v, a.end, 1), s + pick.arc.L], [kerbKey(v, b.end, -1), u + pick.arc.L]] as const) { const l = kerbDemand.get(key); if (l) l.push({ v, T }); else kerbDemand.set(key, [{ v, T }]); }
        }
        if (!pick) { corners.push({ pts: [P], mid: P, ta: s, tb: u }); continue; }
        const { la, lb, L, phi, s2, u2 } = pick.arc, Pc = pick.arc.P;
        const r = L * Math.tan(phi / 2);
        const T1: [number, number] = [Pc[0] + la.dx * L, Pc[1] + la.dy * L], T2: [number, number] = [Pc[0] + lb.dx * L, Pc[1] + lb.dy * L];
        // Центр — на биссектрисе угла, на r / sin(φ/2) от угла бордюров
        const bx = la.dx + lb.dx, by = la.dy + lb.dy, bl = Math.hypot(bx, by) || 1, dc = r / Math.sin(phi / 2);
        const C = [Pc[0] + (bx / bl) * dc, Pc[1] + (by / bl) * dc];
        const a1 = Math.atan2(T1[1] - C[1], T1[0] - C[0]);
        let a2 = Math.atan2(T2[1] - C[1], T2[0] - C[0]);
        // Короткой дугой (меньше π)
        while (a2 - a1 > Math.PI) a2 -= 2 * Math.PI;
        while (a2 - a1 < -Math.PI) a2 += 2 * Math.PI;
        const steps = Math.max(2, Math.min(16, Math.ceil(Math.abs(a2 - a1) * r / 0.5)));
        const arcPts: [number, number][] = [];
        for (let j = 0; j <= steps; j++) { const t = a1 + ((a2 - a1) * j) / steps; arcPts.push([C[0] + Math.cos(t) * r, C[1] + Math.sin(t) * r]); }
        const am = (a1 + a2) / 2;
        // Касание за изломом: контур идёт по бордюру через вершины изломов (от первого участка до дуги и обратно)
        const wa = kerbWalk(a, pick.ia, 1), wb = kerbWalk(b, pick.ib, -1);
        corners.push({
          pts: [...wa.pts, ...arcPts, ...wb.pts.reverse()], mid: [C[0] + Math.cos(am) * r, C[1] + Math.sin(am) * r],
          ta: pick.ia ? wa.t0 : s2 + L, tb: pick.ib ? wb.t0 : u2 + L,
        });
      }
      // Между углами — конец дороги: по её краям до общего сечения (дальний из двух углов), а не наискось от угла к
      // углу — диагональ срезала край ленты клиньями, когда с одной стороны скругление, а с другой остриё за узлом
      const ring: [number, number][] = [];
      corners.forEach((c, i) => {
        ring.push(...c.pts);
        const j = (i + 1) % k, next = corners[j], T = Math.max(c.tb, next.ta, 0);
        if (T > c.tb + 0.01) ring.push(edgePt(j, -1, T));
        if (T > next.ta + 0.01) ring.push(edgePt(j, 1, T));
      });
      return ring.length >= 3 ? { ring, arms: roads.map((q) => ({ way: q.way, ang: q.ang, h: q.h })), corners } : undefined;
    };
    /** Радиус скругления угла перекрёстка по классу дороги, м. */
    /**
     * Радиус скругления угла перекрёстка по классу дороги, м — по нормам (СП 42.13330, СНиП 2.07.01-89): по кромке
     * не менее 8 м на магистральных регулируемого движения, 5 м на местных, 12 м на скоростных и площадях;
     * проезды и въезды — меньше. Угол двух дорог — по меньшему.
     */
    const cornerRadius = (wi: number) => {
      const t = ways[wi].tags, h = (t.highway ?? '').replace(/_link$/, '');
      if (PATHS.has(h)) return 1;
      if (h === 'motorway' || h === 'trunk') return 12;
      if (h === 'primary' || h === 'secondary') return 8;
      if (h === 'tertiary') return 6;
      if (h === 'service') return t.service === 'parking_aisle' || t.service === 'driveway' ? 2 : 3;
      return 5;
    };
    /** Ленты, задающие контур перекрёстка в узле (без диагональных переходов, если проезжих две и больше). */
    const ringOf = (v: number) => {
      const fs = fAdj[v], roadEs = fs.filter((ei) => !isPath(edges[ei].way));
      return roadEs.length >= 2 && roadEs.length < fs.length ? roadEs : fs;
    };
    // Сначала — сколько бордюра хотят скругления каждого узла (общие бордюры соседних перекрёстков делятся)
    if (partitionDebug) {
      measuring = true;
      for (let v = 0; v < n; v++) { const es = ringOf(v); if (es.length >= 2) junctionRing(v, es); }
      measuring = false;
    }
    // Перекрёсток (три и больше лент) и стык с объёмной частью — многоугольник по самой широкой ленте:
    // без него у прямоугольных концов лент на углах дыры
    for (let v = 0; v < n; v++) {
      const fs = fAdj[v];
      if (!fs.length) continue;
      if (fs.length === 2 && !drawnAdj[v].length) {
        // Излом пути (две ленты): с разбивкой — заплатка со скруглением внутреннего угла, если излом заметный
        if (!partitionDebug) continue;
        const [e1, e2] = fs.map((ei) => edges[ei]), f1 = other(e1, v), f2 = other(e2, v);
        const ax = xs[f1] - xs[v], ay = ys[f1] - ys[v], bx = xs[f2] - xs[v], by = ys[f2] - ys[v];
        const cos = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1);
        if (cos < -Math.cos((10 * Math.PI) / 180)) continue;
      }
      if (fs.length === 1 && !drawnAdj[v].length) continue;
      let wi = edges[fs[0]].way;
      for (const ei of fs) if (zOf(edges[ei].way) > zOf(wi) || (zOf(edges[ei].way) === zOf(wi) && widths[edges[ei].way] > widths[wi])) wi = edges[ei].way;
      const r = widths[wi] / 2, z = base[v] + zOf(wi) + kerbRaise[v] + 0.01;
      if (partitionDebug) {
        // Перекрёсток — общая заплатка: ленты узла по кругу, все углы между проезжими скруглены по нормам; материал —
        // проезжей части, если она есть в узле. Чей кусок — не важно: заливка одного материала сливается без швов
        const mat = fs.some((ei) => !isPath(edges[ei].way)) ? MAT_ROAD : MAT_PATH;
        // Дорожки через перекрёсток проезжих (диагональные переходы) его контур не задают: их угол с дорогой — точка
        // пересечения краёв глубоко внутри, контур самопересекался клиньями; их ленты обрежет перекрёсток
        const ringEs = ringOf(v);
        const jr = ringEs.length >= 2 ? junctionRing(v, ringEs) : undefined;
        if (jr) fps.push({ owner: mat, prio: matPrio(mat), shape: [jr.ring] });
        else {
          const disc: [number, number][] = [];
          for (let i = 0; i < JUNCTION_SIDES; i++) { const a0 = (i / JUNCTION_SIDES) * 2 * Math.PI; disc.push([xs[v] + r * Math.cos(a0), ys[v] + r * Math.sin(a0)]); }
          fps.push({ owner: matOf(wi), prio: matPrio(matOf(wi)), shape: [disc] });
        }
        continue;
      }
      for (let i = 0; i < JUNCTION_SIDES; i++) {
        const a0 = (i / JUNCTION_SIDES) * 2 * Math.PI, a1 = ((i + 1) / JUNCTION_SIDES) * 2 * Math.PI;
        push(wi, colOf(wi), ...onGround(xs[v], ys[v], z), ...onGround(xs[v] + r * Math.cos(a0), ys[v] + r * Math.sin(a0), z), ...onGround(xs[v] + r * Math.cos(a1), ys[v] + r * Math.sin(a1), z));
      }
    }
    // Заливка щелей: от края ленты e до края ленты f (по стороне side), на отметках их покрытий; у дороги с тротуаром —
    // покрытие тротуара на его высоте и грань бордюра по краю дороги
    for (const { e: ei, f: fj, side, ta, tb, kerb } of fills) {
      const e = edges[ei], f = edges[fj], l = len(e) || 1;
      const sgn = side === 0 ? 1 : -1, nx = (-(ys[e.b] - ys[e.a]) / l) * sgn, ny = ((xs[e.b] - xs[e.a]) / l) * sgn;
      const he = widths[e.way] / 2, hf = widths[f.way] / 2;
      const at = (tt: number) => [xs[f.a] + (xs[f.b] - xs[f.a]) * tt, ys[f.a] + (ys[f.b] - ys[f.a]) * tt, base[f.a] + kerbRaise[f.a] + (base[f.b] + kerbRaise[f.b] - base[f.a] - kerbRaise[f.a]) * tt];
      const PA = at(ta), PB = at(tb);
      const zE = (v: number) => base[v] + zOf(e.way) + kerbRaise[v];
      const zFill = (P: number[], v: number) => (kerb > 0 ? P[2] + zOf(f.way) : (zE(v) + P[2] + zOf(f.way)) / 2);
      const ea = [xs[e.a] + nx * he, ys[e.a] + ny * he], eb = [xs[e.b] + nx * he, ys[e.b] + ny * he];
      const fa = [PA[0] - nx * hf, PA[1] - ny * hf], fb = [PB[0] - nx * hf, PB[1] - ny * hf];
      const za = zFill(PA, e.a), zb = zFill(PB, e.b);
      const c = kerb > 0 || isPath(e.way) ? colOf(f.way) : colOf(e.way);
      if (partitionDebug) {
        // Заливка у тротуара — покрытие дорожек, между проезжими частями — проезжей части
        const path = kerb > 0 || isPath(e.way);
        fps.push({ owner: path ? MAT_PATH : MAT_ROAD, prio: path ? matPrio(MAT_PATH) : matPrio(MAT_ROAD), shape: [[[ea[0], ea[1]], [eb[0], eb[1]], [fb[0], fb[1]], [fa[0], fa[1]]]] });
        continue;
      }
      push(e.way, c, ea[0], ea[1], za, eb[0], eb[1], zb, fb[0], fb[1], zb, ea[0], ea[1], za, fb[0], fb[1], zb, fa[0], fa[1], za);
      if (kerb > 0) push(e.way, KERB, ea[0], ea[1], zE(e.a), eb[0], eb[1], zE(e.b), eb[0], eb[1], zb, ea[0], ea[1], zE(e.a), eb[0], eb[1], zb, ea[0], ea[1], za);
    }
  }

  roadStage('рельсы');
  // --- Рельсы на земле (слой дорог): балластная призма и два рельса, как на мосту, — объёмом в solid (выбираются по пути)
  if (ground) {
    const railE = edges.map((e, ei) => !drawn[ei] && isRailTags(ways[e.way].tags));
    /** Единичная нормаль влево по a→b и множитель стыка в вершине v (два рельсовых отрезка — по биссектрисе). */
    const normAt = (ei: number, v: number): [number, number] => {
      const e = edges[ei], l = len(e) || 1;
      const nx = -(ys[e.b] - ys[e.a]) / l, ny = (xs[e.b] - xs[e.a]) / l;
      const ds = railAdj[v];
      if (ds.length !== 2) return [nx, ny];
      const o = edges[ds[0] === ei ? ds[1] : ds[0]], ol = len(o) || 1;
      // Нормаль соседа, направленного в ту же сторону, что a→b
      const s = (o.a === v) === (e.b === v) ? 1 : -1;
      const ox = -(ys[o.b] - ys[o.a]) / ol * s, oy = (xs[o.b] - xs[o.a]) / ol * s;
      let mx = nx + ox, my = ny + oy;
      const ml = Math.hypot(mx, my);
      if (ml < 1e-3) return [nx, ny];
      mx /= ml; my /= ml;
      const k = 1 / Math.max(mx * nx + my * ny, 0.3);
      return [mx * k, my * k];
    };
    edges.forEach((e, ei) => {
      if (!railE[ei]) return;
      cur = e.way;
      usedWays.add(e.way);
      const tags = ways[e.way].tags;
      const half = widths[e.way] / 2, topHalf = Math.max(half - RAIL_BALLAST_H_M * SLOPE_RUN, half * 0.5);
      const g = tags.railway === 'narrow_gauge' ? 0.375 : 0.76;
      const na = normAt(ei, e.a), nb = normAt(ei, e.b);
      const P = (v: number, nrm: [number, number], off: number, z: number) => [xs[v] + nrm[0] * off, ys[v] + nrm[1] * off, z];
      // Трамвай без балласта: головка рельса чуть выше покрытия для устойчивой отрисовки под острым углом.
      const tram = tags.railway === 'tram';
      const Z = tram ? GROUND_ROAD_Z + TRAM_RAIL_CLEARANCE_M - RAIL_H_M : RAIL_BALLAST_H_M;
      if (!tram) {
        // Верх призмы и откосы
        quad(solid, solidC, BALLAST, P(e.a, na, topHalf, Z), P(e.a, na, -topHalf, Z), P(e.b, nb, -topHalf, Z), P(e.b, nb, topHalf, Z));
        quad(solid, solidC, BALLAST, P(e.a, na, half, 0), P(e.a, na, topHalf, Z), P(e.b, nb, topHalf, Z), P(e.b, nb, half, 0));
        quad(solid, solidC, BALLAST, P(e.a, na, -topHalf, Z), P(e.a, na, -half, 0), P(e.b, nb, -half, 0), P(e.b, nb, -topHalf, Z));
        // Торец призмы, где путь кончается
        for (const [v, nrm] of [[e.a, na], [e.b, nb]] as const) {
          if (railAdj[v].length === 1) quad(solid, solidC, BALLAST, P(v, nrm, half, 0), P(v, nrm, -half, 0), P(v, nrm, -topHalf, Z), P(v, nrm, topHalf, Z));
        }
      }
      for (const off of [g, -g]) {
        const [o1, o2] = [off + 0.05, off - 0.05];
        quad(solid, solidC, RAIL, P(e.a, na, o1, Z + RAIL_H_M), P(e.b, nb, o1, Z + RAIL_H_M), P(e.b, nb, o2, Z + RAIL_H_M), P(e.a, na, o2, Z + RAIL_H_M));
        quad(solid, solidC, RAIL, P(e.a, na, o1, Z), P(e.b, nb, o1, Z), P(e.b, nb, o1, Z + RAIL_H_M), P(e.a, na, o1, Z + RAIL_H_M));
        quad(solid, solidC, RAIL, P(e.a, na, o2, Z), P(e.b, nb, o2, Z), P(e.b, nb, o2, Z + RAIL_H_M), P(e.a, na, o2, Z + RAIL_H_M));
      }
    });
  }

  roadStage('подъём на профиль');
  // Объёмные части собраны над нулём: поднять на профиль ближайшего отрезка своего пути (низ опор и стенок — на основание)
  if (terrain) {
    // Точки повторяются подряд (квад — 6 вершин из 4 точек, одна точка на разных высотах): кеш последних 16
    const CACHE = 16, cx = new Float64Array(CACHE).fill(NaN), cy = new Float64Array(CACHE), cw = new Int32Array(CACHE), cv = new Float64Array(CACHE);
    let slot = 0;
    const lift = (pos: number[], wOf: number[]) => {
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], wi = wOf[Math.floor(i / 9)];
        let v = NaN;
        for (let c = 0; c < CACHE; c++) if (cx[c] === x && cy[c] === y && cw[c] === wi) { v = cv[c]; break; }
        if (Number.isNaN(v)) { v = baseOnWay(x, y, wi); cx[slot] = x; cy[slot] = y; cw[slot] = wi; cv[slot] = v; slot = (slot + 1) % CACHE; }
        pos[i + 2] += v;
      }
    };
    lift(solid, solidW);
    lift(glass, glassW);
    for (let i = 0; i < dbgPiers.length; i += 5) { const v = baseOnWay(dbgPiers[i], dbgPiers[i + 1], dbgPiers[i + 4]); dbgPiers[i + 2] += v; dbgPiers[i + 3] += v; }
  }

  roadStage('площади');
  // --- Площади покрытия (слой дорог): треугольники с вырезами (островки безопасности вычитаются); отметка вершины —
  // основание дороги рядом (стык с лентой без ступеньки), иначе рельеф. Рельеф под ними выравнивается по тем же
  // треугольникам, края — коридорами нулевой ширины (обочина и откос)
  const areaTris: number[] = [];
  const areaEdges: number[] = [];
  if (ground && areas.length) {
    const toRing = (ring: LonLat[]) => ring.map(toLocal);
    const islands = areas.filter((a) => a.kind === 'island').flatMap((a) => a.polygons.map((p) => [toRing(p.outer), ...p.inners.map(toRing)] as ClipPolygon));
    const islandBox = islands.map((pol) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of pol[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; });
    areaZAt = (x: number, y: number) => zAt(x, y);
    /** Следы объёмных отрезков: прямоугольник по оси с запасом на стык (см. вырезы площадей ниже). */
    const raisedQuads: { poly: ClipPolygon; box: number[] }[] = [];
    edges.forEach((e, ei) => {
      if (!drawn[ei]) return;
      const l = len(e) || 1, tx = (xs[e.b] - xs[e.a]) / l, ty = (ys[e.b] - ys[e.a]) / l;
      // На изломе полотна — вылет на полуширину (закрыть клин между отрезками), на конце — только запас
      const h = edgeWidth(ei) / 2 + AREA_CUT_MARGIN_M;
      const ea = drawnAdj[e.a].length > 1 ? h : AREA_CUT_MARGIN_M, eb = drawnAdj[e.b].length > 1 ? h : AREA_CUT_MARGIN_M;
      const ax = xs[e.a] - tx * ea, ay = ys[e.a] - ty * ea, bx = xs[e.b] + tx * eb, by = ys[e.b] + ty * eb;
      const ring: [number, number][] = [[ax - ty * h, ay + tx * h], [bx - ty * h, by + tx * h], [bx + ty * h, by - tx * h], [ax + ty * h, ay - tx * h]];
      raisedQuads.push({ poly: [ring], box: [Math.min(ax, bx) - h, Math.min(ay, by) - h, Math.max(ax, bx) + h, Math.max(ay, by) + h] });
    });
    const heightAny = height.some((h) => Math.abs(h) > GROUND_EPS);
    const zAt = (x: number, y: number): number => {
      if (!terrain && !heightAny) return 0;
      const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
      let best = Infinity, z = NaN;
      for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (const ei of grid.get(gk(gx + ax, gy + ay)) ?? []) {
        const e = edges[ei], tg = ways[e.way].tags;
        if (isBridge(tg) || isTunnel(tg) || isRailTags(tg) || drawn[ei]) continue;
        const dx = xs[e.b] - xs[e.a], dy = ys[e.b] - ys[e.a], l2 = dx * dx + dy * dy;
        const tt = l2 ? Math.max(0, Math.min(1, ((x - xs[e.a]) * dx + (y - ys[e.a]) * dy) / l2)) : 0;
        const d = Math.hypot(x - xs[e.a] - tt * dx, y - ys[e.a] - tt * dy) - widths[e.way] / 2;
        // Отметка полотна, а не основания: рампа к тоннелю ниже земли, и площадь над ней легла бы крышкой
        if (d < best) { best = d; z = base[e.a] + height[e.a] + (base[e.b] + height[e.b] - base[e.a] - height[e.a]) * tt; }
      }
      return best <= AREA_SNAP_M ? z : terrain ? terrainAt(terrain, x, y) : 0;
    };
    areas.forEach((a, ai) => {
      if (!SURFACE_KINDS.has(a.kind)) return;
      // Треугольники площади помечены -(номер + 1): клик выбирает площадь, а не путь
      const tag = -(ai + 1);
      const st = AREA_STYLE[a.kind as keyof typeof AREA_STYLE];
      const c = hex(st.colour), side = hex(PLATFORM_SIDE);
      for (const poly of a.polygons) {
        let shape: ClipPolygon[] = [[toRing(poly.outer), ...poly.inners.map(toRing)]];
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y] of shape[0][0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const cut = islands.filter((_, i) => islandBox[i][0] <= x1 && islandBox[i][2] >= x0 && islandBox[i][1] <= y1 && islandBox[i][3] >= y0);
        // Полотно над или под землёй (мост, насыпь, выемка) рисуется объёмом: площадь под ним и на нём вырезается,
        // иначе её вершины берут высоту пандуса и треугольники косо прорезают настил
        for (const q of raisedQuads) if (q.box[0] <= x1 && q.box[2] >= x0 && q.box[1] <= y1 && q.box[3] >= y0) cut.push(q.poly);
        // На Clipper2: polygon-clipping здесь зацикливался (см. polygonDifference)
        if (cut.length) { try { shape = polygonDifference(shape as [number, number][][][], cut as [number, number][][][]); } catch { /* без вырезов */ } }
        if (partitionDebug) {
          // Площадные покрытия важнее линейных: лента там, где уже есть площадь, не строится. Внутри — area:highway
          // (1), парковки, платформы, аэродромы (1.2), площадные проезды (1.4), пешеходные площади и place=square (1.6)
          const ah = !!a.tags['area:highway'];
          const prio = ah ? 1 : a.kind === 'carriageway' ? 1.4 : a.kind === 'pedestrian' ? 1.6 : 1.2;
          for (const pol of shape) fps.push({ owner: tag, prio, shape: pol });
          continue;
        }
        for (const [outerR, ...holesR] of shape) {
          const strip = (r: [number, number][]) => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r);
          const outer = strip(outerR as [number, number][]), holes = holesR.map((h) => strip(h as [number, number][]));
          if (outer.length < 3) continue;
          const all = [outer, ...holes];
          const zs = all.map((ring) => ring.map(([x, y]) => zAt(x, y)));
          let tris: number[][];
          try { tris = ShapeUtils.triangulateShape(outer.map(([x, y]) => new Vector2(x, y)), holes.map((h) => h.map(([x, y]) => new Vector2(x, y)))); } catch { continue; }
          const flatPts = all.flat(), flatZ = zs.flat();
          for (const t of tris) {
            // Нормаль вверх: порядок вершин против часовой сверху
            const [i0, i1, i2] = t;
            const ccw = (flatPts[i1][0] - flatPts[i0][0]) * (flatPts[i2][1] - flatPts[i0][1]) - (flatPts[i1][1] - flatPts[i0][1]) * (flatPts[i2][0] - flatPts[i0][0]) > 0;
            const order = ccw ? [i0, i1, i2] : [i0, i2, i1];
            for (const k of order) {
              groundP.push(flatPts[k][0], flatPts[k][1], flatZ[k] + st.z);
              groundC.push(...c);
              if (terrain) areaTris.push(flatPts[k][0], flatPts[k][1], flatZ[k]);
            }
            groundW.push(tag);
          }
          // Платформа приподнята — боковые стенки от земли до её верха
          if (a.kind === 'platform') all.forEach((ring, ri) => ring.forEach((p, k) => {
            const k2 = (k + 1) % ring.length, q = ring[k2], z0 = zs[ri][k], z1 = zs[ri][k2];
            groundP.push(p[0], p[1], z0, q[0], q[1], z1, q[0], q[1], z1 + st.z, p[0], p[1], z0, q[0], q[1], z1 + st.z, p[0], p[1], z0 + st.z);
            for (let n = 0; n < 6; n++) groundC.push(...side);
            groundW.push(tag, tag);
          }));
          if (terrain) all.forEach((ring, ri) => ring.forEach((p, k) => {
            const q = ring[(k + 1) % ring.length];
            areaEdges.push(p[0], p[1], zs[ri][k], q[0], q[1], zs[ri][(k + 1) % ring.length], 0);
          }));
        }
      }
    });
  }

  // Коридоры: полотно по основанию; рампа вниз (к тоннелю, height < 0) — выемка до её отметки, с откосами. Рампа
  // вверх стоит насыпью на земле — коридор по основанию
  /** Треугольники и края кусков разбивки для выравнивания рельефа (вместо коридоров лент и полос). */
  const pieceTris: number[] = [], pieceEdges: number[] = [];
  roadStage('разбивка: подготовка');
  if (partitionDebug && fps.length) {
    /** Верх покрытия пути у точки: по ближайшему отрезку пути — основание, спуск рампы, бордюр — и подъём над основанием. */
    // Отрезки путей на земле по ячейкам (числовой ключ — строковые были узким местом) и по путям
    const WCELL = 16, wkey = (gx: number, gy: number) => gx * 1_000_003 + gy;
    const wgrid = new Map<number, number[]>();
    edges.forEach((e, ei) => {
      const x0 = Math.floor(Math.min(xs[e.a], xs[e.b]) / WCELL), x1 = Math.floor(Math.max(xs[e.a], xs[e.b]) / WCELL);
      const y0 = Math.floor(Math.min(ys[e.a], ys[e.b]) / WCELL), y1 = Math.floor(Math.max(ys[e.a], ys[e.b]) / WCELL);
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) { const k = wkey(gx, gy); const l = wgrid.get(k); if (l) l.push(ei); else wgrid.set(k, [ei]); }
    });
    /** Отрезок покрытия материала m (на земле, не рельсы). */
    // Материал отрезка — один раз (проверка тегов на каждом из сотен тысяч поисков была заметной долей сборки)
    const edgeMat = Float64Array.from(edges, (e, ei) => (!drawn[ei] && !isRailTags(ways[e.way].tags) ? matOf(e.way) : -1));
    const ofMat = (ei: number, m: number) => edgeMat[ei] === m;
    const matTop = (x: number, y: number, m: number): number => {
      let best = Infinity, z = NaN;
      const tryEdge = (ei: number) => {
        const e = edges[ei], dx = xs[e.b] - xs[e.a], dy = ys[e.b] - ys[e.a], l2 = dx * dx + dy * dy;
        const tt = l2 ? Math.max(0, Math.min(1, ((x - xs[e.a]) * dx + (y - ys[e.a]) * dy) / l2)) : 0;
        const d = Math.hypot(x - xs[e.a] - tt * dx, y - ys[e.a] - tt * dy);
        if (d >= best) return;
        best = d;
        const za = base[e.a] + height[e.a] + kerbRaise[e.a], zb = base[e.b] + height[e.b] + kerbRaise[e.b];
        z = za + (zb - za) * tt;
      };
      const gx = Math.floor(x / WCELL), gy = Math.floor(y / WCELL);
      for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) { const l = wgrid.get(wkey(gx + ax, gy + ay)); if (l) for (const ei of l) if (ofMat(ei, m)) tryEdge(ei); }
      return (Number.isNaN(z) ? 0 : z) + (m === MAT_PATH ? GROUND_PATH_Z : GROUND_ROAD_Z);
    };
    const areaStyle = (owner: number) => AREA_STYLE[areas[-owner - 1].kind as keyof typeof AREA_STYLE];
    const isMat = (owner: number) => owner >= MAT_ROAD;
    const topOf = (owner: number) => (x: number, y: number) => (isMat(owner) ? matTop(x, y, owner) : (areaZAt?.(x, y) ?? 0) + areaStyle(owner).z);
    const colourOf = (owner: number): Rgb => (isMat(owner) ? (owner === MAT_PATH ? PATH_TOP : ASPHALT) : hex(areaStyle(owner).colour));
    /** Края дробятся: Clipper убирает точки на прямых, и длинный кусок лёг бы плоско поперёк профиля. */
    const densify = (ring: [number, number][]) => {
      const out: [number, number][] = [];
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]), k = Math.max(1, Math.ceil(L / PIECE_STEP_M));
        for (let j = 0; j < k; j++) out.push([p[0] + (q[0] - p[0]) * j / k, p[1] + (q[1] - p[1]) * j / k]);
      });
      return out;
    };
    roadStage('разбивка (clipper)');
    const pieces = partition(fps).flatMap(({ owner, polygons }) => polygons.map(({ outer, holes }) => ({ owner, outer: densify(outer), holes: holes.map(densify), top: topOf(owner) })));
    roadStage('разбивка: куски и швы');
    // Индекс кусков для швов
    const PCELL = 16;
    const pgrid = new Map<number, number[]>();
    const pbox = pieces.map((pc) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of pc.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; });
    pieces.forEach((_, i) => {
      const [x0, y0, x1, y1] = pbox[i];
      for (let gx = Math.floor(x0 / PCELL); gx <= Math.floor(x1 / PCELL); gx++) for (let gy = Math.floor(y0 / PCELL); gy <= Math.floor(y1 / PCELL); gy++) { const k = gk(gx, gy); const l = pgrid.get(k); if (l) l.push(i); else pgrid.set(k, [i]); }
    });
    const inPiece = (i: number, pt: [number, number]) => { const b = pbox[i]; return pt[0] >= b[0] && pt[0] <= b[2] && pt[1] >= b[1] && pt[1] <= b[3] && pointInRing(pt, pieces[i].outer) && !pieces[i].holes.some((h) => pointInRing(pt, h)); };
    const pieceAt = (pt: [number, number], not: number) => (pgrid.get(gk(Math.floor(pt[0] / PCELL), Math.floor(pt[1] / PCELL))) ?? []).find((i) => i !== not && inPiece(i, pt));
    pieces.forEach((pc, pi) => {
      const c0 = colourOf(pc.owner);
      let tq = performance.now();
      if (pc.outer.length < 3) return;
      let tris: number[][];
      try { tris = ShapeUtils.triangulateShape(pc.outer.map(([x, y]) => new Vector2(x, y)), pc.holes.map((h) => h.map(([x, y]) => new Vector2(x, y)))); } catch { return; }
      addStage('  триангуляция', tq); tq = performance.now();
      const pts = [pc.outer, ...pc.holes].flat();
      let zs: number[];
      /** Отметка покрытия у точки — по ближайшей оси материала куска. */
      let nearest: ((x: number, y: number) => number) | undefined;
      if (isMat(pc.owner)) {
        // Отрезки материала рядом с куском — один раз на кусок, а не поиск по ячейкам для каждой точки
        const [x0, y0, x1, y1] = pbox[pi], cand = new Set<number>();
        for (let gx = Math.floor(x0 / WCELL) - 1; gx <= Math.floor(x1 / WCELL) + 1; gx++) for (let gy = Math.floor(y0 / WCELL) - 1; gy <= Math.floor(y1 / WCELL) + 1; gy++) {
          const l = wgrid.get(wkey(gx, gy));
          if (l) for (const ei of l) if (ofMat(ei, pc.owner)) cand.add(ei);
        }
        const list = [...cand];
        const lift0 = pc.owner === MAT_PATH ? GROUND_PATH_Z : GROUND_ROAD_Z;
        // Большой кусок (сплошная сеть одного материала — тысячи точек и отрезков): сначала клетки вокруг точки;
        // ближайший нашёлся не дальше клетки — он и есть ближайший, иначе — перебор всех
        const big = list.length > 64, near: number[] = [];
        const candidates = (x: number, y: number, all: boolean) => {
          if (all || !big) return list;
          near.length = 0;
          const gx = Math.floor(x / WCELL), gy = Math.floor(y / WCELL);
          for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) { const l = wgrid.get(wkey(gx + ax, gy + ay)); if (l) for (const ei of l) if (cand.has(ei)) near.push(ei); }
          return near;
        };
        nearest = (x, y) => {
          let best = Infinity, z = 0;
          for (let pass = 0; pass < 2; pass++) {
          if (pass && (!big || best <= WCELL * WCELL)) break;
          for (const ei of candidates(x, y, pass === 1)) {
            const e = edges[ei], dx = xs[e.b] - xs[e.a], dy = ys[e.b] - ys[e.a], l2 = dx * dx + dy * dy;
            const tt = l2 ? Math.max(0, Math.min(1, ((x - xs[e.a]) * dx + (y - ys[e.a]) * dy) / l2)) : 0;
            const ex = x - xs[e.a] - tt * dx, ey = y - ys[e.a] - tt * dy, d = ex * ex + ey * ey;
            if (d >= best) continue;
            best = d;
            const za = base[e.a] + height[e.a] + kerbRaise[e.a], zb = base[e.b] + height[e.b] + kerbRaise[e.b];
            z = za + (zb - za) * tt;
          }
          }
          return z + lift0;
        };
        zs = pts.map(([x, y]) => nearest!(x, y));
      } else zs = pts.map(([x, y]) => pc.top(x, y));
      addStage('  отметки', tq); tq = performance.now();
      const lift = isMat(pc.owner) ? (pc.owner === MAT_PATH ? GROUND_PATH_Z : GROUND_ROAD_Z) : areaStyle(pc.owner).z;
      for (const [i0, i1, i2] of tris) {
        const ccw = (pts[i1][0] - pts[i0][0]) * (pts[i2][1] - pts[i0][1]) - (pts[i1][1] - pts[i0][1]) * (pts[i2][0] - pts[i0][0]) > 0;
        const c = c0;
        for (const k of ccw ? [i0, i1, i2] : [i0, i2, i1]) {
          groundP.push(pts[k][0], pts[k][1], zs[k]); groundC.push(...c);
          if (terrain) pieceTris.push(pts[k][0], pts[k][1], zs[k] - lift);
        }
        // Покрытие — метка материала, не пути: клик ищет ближайшую ось (axes)
        groundW.push(pc.owner);
      }
      // Края куска: для рельефа (обочина и откос) и швы — вертикальная грань, где кусок выше соседа (бордюр у
      // тротуара, борт платформы). Проверяем только поднятые куски: тротуар с бордюром и платформы
      addStage('  треугольники', tq); tq = performance.now();
      const raised = isMat(pc.owner) ? pc.owner === MAT_PATH : areas[-pc.owner - 1].kind === 'platform';
      let off = 0;
      [pc.outer, ...pc.holes].forEach((ring) => { const base0 = off; off += ring.length; ring.forEach((p, k) => {
        const q = ring[(k + 1) % ring.length];
        const zAtK = (j: number) => zs[base0 + (j % ring.length)];
        if (terrain && k % 2 === 0) { const q2 = ring[(k + 2) % ring.length]; pieceEdges.push(p[0], p[1], zAtK(k) - lift, q2[0], q2[1], zAtK(k + 2) - lift, 0); }
        if (!raised) return;
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, nx = (q[1] - p[1]) / L, ny = -(q[0] - p[0]) / L;
        const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
        // Наружу — та нормаль, по которой точка рядом не в этом куске
        const s = inPiece(pi, [mx + nx * SEAM_PROBE_M, my + ny * SEAM_PROBE_M]) ? -1 : 1;
        const probe: [number, number] = [mx + nx * SEAM_PROBE_M * s, my + ny * SEAM_PROBE_M * s];
        const nb = pieceAt(probe, pi);
        const zp = zAtK(k), zq = zAtK(k + 1);
        const bp = nb !== undefined ? pieces[nb].top(p[0], p[1]) : terrain ? terrainAt(terrain, p[0], p[1]) : 0;
        const bq = nb !== undefined ? pieces[nb].top(q[0], q[1]) : terrain ? terrainAt(terrain, q[0], q[1]) : 0;
        if (zp - bp < SEAM_MIN_M && zq - bq < SEAM_MIN_M) return;
        groundP.push(p[0], p[1], bp, q[0], q[1], bq, q[0], q[1], zq, p[0], p[1], bp, q[0], q[1], zq, p[0], p[1], zp);
        for (let j = 0; j < 6; j++) groundC.push(...KERB);
        groundW.push(pc.owner, pc.owner);
      }); });
      addStage('  края и швы', tq);
    });
  }

  const labelSegments: number[] = [];
  edges.forEach((e, ei) => {
    if (drawn[ei] && Math.max(Math.abs(height[e.a]), Math.abs(height[e.b])) > GROUND_EPS) {
      labelSegments.push(xs[e.a], ys[e.a], xs[e.b], ys[e.b]);
    }
  });
  const axes: number[] = [];
  if (partitionDebug && ground) edges.forEach((e, ei) => {
    if (drawn[ei] || isRailTags(ways[e.way].tags)) return;
    const m = matOf(e.way), lift = (m === MAT_PATH ? GROUND_PATH_Z : GROUND_ROAD_Z) + 0.02;
    axes.push(xs[e.a], ys[e.a], base[e.a] + height[e.a] + kerbRaise[e.a] + lift, xs[e.b], ys[e.b], base[e.b] + height[e.b] + kerbRaise[e.b] + lift, e.way, m === MAT_PATH ? 1 : 0, widths[e.way] / 2);
  });
  const corridors: number[] = partitionDebug ? [...pieceEdges] : [...areaEdges];
  const cutZ = (v: number) => base[v] + Math.min(0, height[v]);
  if (terrain && ground) edges.forEach((e, ei) => {
    const tg = ways[e.way].tags;
    if (isBridge(tg) || isTunnel(tg)) return;
    // С разбивкой рельеф под покрытием на земле — по кускам; коридоры остаются только у рамп (насыпь, выемка)
    if (partitionDebug && !drawn[ei] && !isRailTags(tg)) return;
    corridors.push(xs[e.a], ys[e.a], cutZ(e.a), xs[e.b], ys[e.b], cutZ(e.b), widths[e.way] / 2);
  });
  // Полосы между параллельными лентами — только если обе на земле: рядом с выемкой или насыпью рельеф уходит в её
  // откос, а не держит ровную площадку до края
  const onGround = (v: number) => Math.abs(height[v]) <= GROUND_EPS;
  for (const { ei, f: fj, ta, tb } of partitionDebug ? [] : bandPairs) {
    const e = edges[ei], f = edges[fj];
    if (![e.a, e.b, f.a, f.b].every(onGround)) continue;
    const pt = (tt: number) => [xs[f.a] + (xs[f.b] - xs[f.a]) * tt, ys[f.a] + (ys[f.b] - ys[f.a]) * tt, base[f.a] + (base[f.b] - base[f.a]) * tt];
    const A = [xs[e.a], ys[e.a], base[e.a]], B = [xs[e.b], ys[e.b], base[e.b]], PA = pt(ta), PB = pt(tb);
    bandTris.push(...A, ...B, ...PB, ...A, ...PB, ...PA);
  }

  // Циклом, не push(...): у большого города аргументов было бы больше предела стека
  if (ground) for (const v of bandTris) areaTris.push(v);
  if (partitionDebug) { areaTris.length = 0; for (const v of pieceTris) areaTris.push(v); }

  roadStage('');
  let dbg: RoadDebugData | undefined;
  if (debug) {
    // Оси и сырые ленты (до разбивки) по каждому отрезку: отметка — верх профиля (основание + высота)
    const lines = new Float32Array(edges.length * 10), ribbons = new Float32Array(edges.length * 12);
    /** Высота над землёй: над рельефом (с ним) или над нулём. */
    const overGround = (v: number, z: number) => z - (terrain ? terrainAt(terrain, xs[v], ys[v]) : 0);
    // Рельсы на земле в покрытие не входят (свой путь — балласт и рельсы): ленты для отладки — своей шириной, со
    // стыком, где сходятся ровно два рельсовых отрезка
    const groundRail = edges.map((e, ei) => !drawn[ei] && isRailTags(ways[e.way].tags));
    const railAdj: number[][] = Array.from({ length: n }, () => []);
    edges.forEach((e, ei) => { if (groundRail[ei]) { railAdj[e.a].push(ei); railAdj[e.b].push(ei); } });
    const railLeft = (ei: number, v: number): [number, number] => {
      const e = edges[ei], half = widths[e.way] / 2, l = len(e) || 1;
      const nx = -(ys[e.b] - ys[e.a]) / l, ny = (xs[e.b] - xs[e.a]) / l, ds = railAdj[v];
      if (ds.length !== 2) return [nx * half, ny * half];
      const o = edges[ds[0] === ei ? ds[1] : ds[0]], far = other(o, v), ol = len(o) || 1;
      let ox = (xs[far] - xs[v]) / ol, oy = (ys[far] - ys[v]) / ol;
      if (v === e.a) { ox = -ox; oy = -oy; }
      let mx = nx - oy, my = ny + ox;
      const ml = Math.hypot(mx, my);
      if (ml < 1e-3) return [nx * half, ny * half];
      mx /= ml; my /= ml;
      const k = half / Math.max(mx * nx + my * ny, 0.3);
      return [mx * k, my * k];
    };
    edges.forEach((e, ei) => {
      const za = base[e.a] + height[e.a], zb = base[e.b] + height[e.b];
      lines.set([xs[e.a], ys[e.a], za, xs[e.b], ys[e.b], zb, e.way, drawn[ei] ? 1 : 0, overGround(e.a, za), overGround(e.b, zb)], ei * 10);
      const [lax, lay] = groundRail[ei] ? railLeft(ei, e.a) : leftAt(ei, e.a), [lbx, lby] = groundRail[ei] ? railLeft(ei, e.b) : leftAt(ei, e.b);
      // На земле — лента сборки покрытия (своя ширина, стыки по сети на земле); leftAt там нулевой ширины
      const fr = dbgFlatRib.get(ei);
      if (fr) ribbons.set(fr.q, ei * 12);
      else ribbons.set([xs[e.a] + lax, ys[e.a] + lay, za, xs[e.b] + lbx, ys[e.b] + lby, zb, xs[e.b] - lbx, ys[e.b] - lby, zb, xs[e.a] - lax, ys[e.a] - lay, za], ei * 12);
    });
    // Объединённые ленты: накладывающиеся ленты одного полотна слиты в один многоугольник (на земле — по материалу,
    // поднятые — по группе слитых мостов). Отметка вершины — по оси ленты, которая её содержит (или ближайшей)
    // Вид пути (как фильтр видов в отладке) — тоже в ключе: сливаются только ленты одного вида
    const mergedKey = (ei: number) => {
      const w = edges[ei].way, kind = ROAD_LINE_KINDS.indexOf(roadLineKind(ways[w].tags)), fr = dbgFlatRib.get(ei);
      // Indoor-коридоры — без лент
      if (ROAD_LINE_KINDS[kind] === 'indoor') return undefined;
      if (fr) return `${kind}|${fr.mat === MAT_PATH ? 'p' : 'r'}`;
      if (groundRail[ei]) return `${kind}|rail`;
      if (!drawn[ei]) return undefined;
      return `${kind}|g${group[w] >= 0 ? group[w] : w}`;
    };
    const nodePatches = assembleNodes(edges, xs, ys, dbgFlatRib, ribbons, (ei) => mergedKey(ei) ?? '', edges.flatMap((_, ei) => (drawn[ei] && mergedKey(ei) ? [ei] : [])));
    {
      const roadKey = (ei: number) => { const k = mergedKey(ei); return k && (k.endsWith('|r') || k.includes('|g')) ? k : undefined; };
      assembleRaisedForks(edges, xs, ys, ribbons, edges.flatMap((_, ei) => (drawn[ei] && roadKey(ei) ? [ei] : [])),
        edges.flatMap((_, ei) => (!drawn[ei] && roadKey(ei) ? [ei] : [])), (ei) => roadKey(ei) ?? '', nodePatches);
    }
    // Встречные проезжие части (на земле и поднятые вместе: налегание земли на эстакаду — тот же клин)
    {
      const roadsList = edges.flatMap((e, ei) => { const k = mergedKey(ei); return k && (k.endsWith('|r') || k.includes('|g')) ? [ei] : []; });
      trimCarriageways(ribbons, roadsList, roadsList.map((ei) => {
        const e = edges[ei], d = travelDir(ways[e.way].tags), l = len(e) || 1;
        return [(xs[e.b] - xs[e.a]) / l * d, (ys[e.b] - ys[e.a]) / l * d] as [number, number];
      }), roadsList.map((ei) => ways[edges[ei].way].tags.name), roadsList.map((ei) => edges[ei].way));
    }
    // Углы лент у вершин в зоне площадки — в её плоскости (поперечный уклон ветки, пришедшей не вдоль уклона площадки)
    edges.forEach((e, ei) => {
      if (flatIndoor[e.way] || constantGrade[e.way]) return;
      for (const [v, cs] of [[e.a, [0, 3]], [e.b, [1, 2]]] as [number, number[]][]) {
        const pi = padOf[v];
        if (pi < 0) continue;
        const p = pads[pi];
        for (const c of cs) ribbons[ei * 12 + c * 3 + 2] = base[v] + p.h + p.gx * (ribbons[ei * 12 + c * 3] - p.x) + p.gy * (ribbons[ei * 12 + c * 3 + 1] - p.y);
      }
    });
    const byKey = new Map<string, number[]>();
    edges.forEach((_, ei) => { const k = mergedKey(ei); if (k === undefined) return; const l = byKey.get(k); if (l) l.push(ei); else byKey.set(k, [ei]); });
    const mergedOut: number[] = [], mergedTris: number[] = [], mergedSeams: number[] = [];
    for (const [k, list] of byKey) {
      const kind = +k.split('|')[0];
      const rings = list.map((ei) => [0, 1, 2, 3].map((c) => [ribbons[ei * 12 + c * 3], ribbons[ei * 12 + c * 3 + 1]] as [number, number]));
      // Параллельные проезжие части одной улицы — единым профилем: узкая разделительная полоса заливается
      // Полотно одного моста (ключ |g) — тоже: съезд, сходящийся с основной проезжей частью, оставлял клин-щель между
      // лентами (way/462817531 у way/462817528); там — попутные односторонние почти параллельные, без условия названия
      const deck = /\|g\d+$/.test(k);
      const fills = k.endsWith('|r') || deck ? medianFills(rings, list.map((ei) => {
        const e = edges[ei], d = travelDir(ways[e.way].tags), l = len(e) || 1;
        return [(xs[e.b] - xs[e.a]) / l * d, (ys[e.b] - ys[e.a]) / l * d] as [number, number];
      }), list.map((ei) => ways[edges[ei].way].tags.name), list.map((ei) => edges[ei].way), deck,
        deck ? list.map((ei) => (ribbons[ei * 12 + 2] + ribbons[ei * 12 + 5] + ribbons[ei * 12 + 8] + ribbons[ei * 12 + 11]) / 4) : undefined) : [];
      let pols: ReturnType<typeof unionRings>;
      const extra = [...fills, ...(nodePatches.get(k) ?? [])];
      try { pols = unionRings(extra.length ? [...rings, ...extra] : rings); } catch { continue; }
      // Заливки соседних отрезков у изломов края оставляют щёлки — мелкие дыры внутри полосы закрываются
      // Тонкие щели (ширина 2·площадь/периметр) — тоже: вырожденная дыра вдоль стыка заливки с лентой ломает
      // триангуляцию (пропадали целые треугольники). Закрытые дыры — заливаются (ниже, как заплатки)
      const closed: [number, number][][] = [];
      for (const pl of pols) pl.holes = pl.holes.filter((h) => {
        let a = 0, per = 0;
        h.forEach((p, i) => { const q = h[(i + 1) % h.length]; a += p[0] * q[1] - q[0] * p[1]; per += Math.hypot(q[0] - p[0], q[1] - p[1]); });
        a = Math.abs(a) / 2;
        const keep = (!extra.length || a >= MEDIAN_HOLE_M2) && 2 * a / (per || 1) >= HOLE_MIN_WIDTH_M;
        if (!keep) closed.push(h);
        return keep;
      });
      // --- Плоские грани: лента — плоский четырёхугольник (или два треугольника, если её углы не в одной плоскости:
      // срезанные под углом концы на уклоне), заливки, заплатки узлов и закрытые дыры — плоские треугольники. Переломы
      // поверхности — только по рёбрам между гранями. Слитый многоугольник режется на куски по граням (кусок — грань
      // без уже взятых раньше), каждый кусок заливается точно в плоскости своей грани
      type Face = { ring: [number, number][]; pl: [number, number, number]; box: [number, number, number, number] };
      const faces: Face[] = [];
      const plane = (p: number[][]): [number, number, number] | undefined => {
        const [a, b, c] = p, ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const nz = ux * vy - uy * vx;
        if (Math.abs(nz) < 1e-6) return undefined;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz;
        // Почти отрезок в плане с разной высотой углов — вырожденная грань: её плоскость почти отвесна, и кусок полигона
        // в ней вставал стенкой (угол съезда way/126463240, прижатый к краю сквозной ленты)
        if (Math.hypot(nx, ny) > 2 * Math.abs(nz)) return undefined;
        return [-nx / nz, -ny / nz, a[2] + (nx * a[0] + ny * a[1]) / nz];
      };
      const addFace = (p: number[][]) => {
        const pl = plane(p);
        if (!pl) return;
        const ring = p.map((q) => [q[0], q[1]] as [number, number]);
        faces.push({ ring, pl, box: [Math.min(...ring.map((q) => q[0])), Math.min(...ring.map((q) => q[1])), Math.max(...ring.map((q) => q[0])), Math.max(...ring.map((q) => q[1]))] });
      };
      for (const ei of list) {
        const c = [0, 1, 2, 3].map((k) => [ribbons[ei * 12 + k * 3], ribbons[ei * 12 + k * 3 + 1], ribbons[ei * 12 + k * 3 + 2]]);
        const pl = plane(c);
        if (pl && Math.abs(pl[0] * c[3][0] + pl[1] * c[3][1] + pl[2] - c[3][2]) <= FACE_FLAT_M) addFace(c);
        else { addFace([c[0], c[1], c[2]]); addFace([c[0], c[2], c[3]]); }
      }
      const nRib = faces.length;
      const G = 16, grid = new Map<number, number[]>(), gk2 = (gx: number, gy: number) => gx * 1_000_003 + gy;
      const toGrid = (fi: number) => {
        const [x0, y0, x1, y1] = faces[fi].box;
        for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++) for (let gy = Math.floor(y0 / G); gy <= Math.floor(y1 / G); gy++) { const kk = gk2(gx, gy), l = grid.get(kk); if (l) l.push(fi); else grid.set(kk, [fi]); }
      };
      for (let fi = 0; fi < nRib; fi++) toGrid(fi);
      const zOn = (f: Face, x: number, y: number) => f.pl[0] * x + f.pl[1] * y + f.pl[2];
      /** Грань, которой принадлежит точка: первая содержащая её (с допуском), иначе ближайшая. */
      const owner = (x: number, y: number, upto = faces.length): Face | undefined => {
        let best: Face | undefined, bd = Infinity;
        for (const fi of grid.get(gk2(Math.floor(x / G), Math.floor(y / G))) ?? []) {
          if (fi >= upto) continue;
          const r = faces[fi].ring;
          let inside = false, d = Infinity;
          for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
            const [ax, ay] = r[i], [bx, by] = r[j];
            if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
            d = Math.min(d, segDist([x, y], r[i], r[j]));
          }
          if (inside || d <= FACE_TOL_M) return faces[fi];
          if (d < bd) { bd = d; best = faces[fi]; }
        }
        return best;
      };
      const zAt = (x: number, y: number) => { const f = owner(x, y, nRib); return f ? zOn(f, x, y) : 0; };
      // Выгрызы на контуре (сложные примыкания, углы заплаток) — спрямляются: вогнутая вершина, у которой хорда между
      // соседями не длиннее NOTCH_W_M и вершина от неё не дальше NOTCH_D_M, срезается (на копии кольца, по нескольку
      // проходов); треугольник — к контуру и как заплатка
      const notches: [number, number][][] = [];
      if (ROAD_LINE_KINDS[kind] === 'road') for (const pl of pols) for (const ring0 of [pl.outer, ...pl.holes]) {
        const ring = ring0.slice();
        for (let pass = 0, changed = true; changed && pass < 4 && ring.length > 3; pass++) {
          changed = false;
          for (let i = 0; i < ring.length && ring.length > 3; i++) {
            const p0 = ring[(i + ring.length - 1) % ring.length], p1 = ring[i], p2 = ring[(i + 1) % ring.length];
            const cx = p2[0] - p0[0], cy = p2[1] - p0[1], c = Math.hypot(cx, cy);
            const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
            // Внутренность — слева (внешнее кольцо против часовой, дыры по часовой): вогнутая — поворот направо
            if (cross >= 0 || c < 1e-3 || c > NOTCH_SHALLOW_W_M) continue;
            const depth = Math.abs((p1[0] - p0[0]) * cy - (p1[1] - p0[1]) * cx) / c;
            // Почти на прямой (меньше NOTCH_MIN_D_M) — не выгрыз: вырожденный треугольник зацикливал вычитание (Clipper)
            // Узкая щель вдоль края (устье до NOTCH_SLOT_W_M) — и глубокая, до NOTCH_SLOT_D_M: клин между лентами,
            // сошедшимися под малым углом. Развилка дорог — не она: устье между расходящимися ветками широкое
            const slot = c <= NOTCH_SLOT_W_M && depth <= NOTCH_SLOT_D_M;
            // Пологий вырез вдоль края (смена ширины, несовпавшие края соседних лент): длинная хорда, малая глубина
            const shallow = depth <= NOTCH_D_M && depth <= c * NOTCH_SHALLOW_K;
            if (!((c <= NOTCH_W_M && depth <= NOTCH_D_M) || slot || shallow) || depth < NOTCH_MIN_D_M) continue;
            notches.push([p0, p1, p2]);
            ring.splice(i, 1); i--; changed = true;
          }
        }
      }
      // Контур — исходный вместе с треугольниками выгрызов (объединением: хорда могла пересечь соседний край, правка
      // колец на месте давала самопересечения, и вычитание зацикливалось)
      if (notches.length) { try { pols = cleanPolygons([...pols, ...notches.map((t) => ({ outer: t, holes: [] }))]); } catch { /* как есть */ } }
      // Заливки, заплатки, закрытые дыры, выгрызы — треугольниками в плоскости грани ленты под их серединой (не по
      // высотам углов с разных лент: иначе каждый треугольник — своя плоскость, отдельный полигон у стыка)
      for (const ring of [...extra, ...closed, ...notches]) {
        let tris: number[][];
        try { tris = ShapeUtils.triangulateShape(ring.map(([x, y]) => new Vector2(x, y)), []); } catch { continue; }
        for (const t of tris) {
          const cx = (ring[t[0]][0] + ring[t[1]][0] + ring[t[2]][0]) / 3, cy = (ring[t[0]][1] + ring[t[1]][1] + ring[t[2]][1]) / 3;
          const o = owner(cx, cy, nRib);
          const fi = faces.length;
          addFace(t.map((c) => [ring[c][0], ring[c][1], o ? zOn(o, ring[c][0], ring[c][1]) : zAt(ring[c][0], ring[c][1])]));
          if (faces.length > fi) toGrid(fi);
        }
      }
      /** Над землёй у точки с отметкой z: над рельефом (с ним) или над нулём. */
      const hAt = (x: number, y: number, z: number) => z - (terrain ? terrainAt(terrain, x, y) : 0);
      // Контур: ребро — кусками не длиннее FACE_STEP_M, высота каждой точки — в плоскости её грани
      for (const { outer, holes } of pols) for (const ring of [outer, ...holes]) ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], m = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / FACE_STEP_M));
        let px = p[0], py = p[1], pz = zAtAll(px, py);
        for (let j = 1; j <= m; j++) {
          const x = p[0] + (q[0] - p[0]) * j / m, y = p[1] + (q[1] - p[1]) * j / m, z = zAtAll(x, y);
          mergedOut.push(px, py, pz, x, y, z, hAt(px, py, pz), hAt(x, y, z), kind);
          px = x; py = y; pz = z;
        }
      });
      function zAtAll(x: number, y: number) { const f = owner(x, y); return f ? zOn(f, x, y) : 0; }
      // Полигоны: соседние грани в одной плоскости (площадка перекрёстка, ровный участок пути) — один многоугольник,
      // переломы — только между ними. Грань входит в полигон, если лежит в плоскости его первой грани (с допуском):
      // сравнение с первой, а не с соседней, — на плавном спуске отклонение иначе накапливалось бы по цепочке
      const cluster = new Int32Array(faces.length).fill(-1);
      const coplanar = (f: Face, rep: Face) => {
        if (Math.abs(f.pl[0] - rep.pl[0]) + Math.abs(f.pl[1] - rep.pl[1]) > PLANE_GRAD_TOL) return false;
        return f.ring.every(([x, y]) => Math.abs(zOn(f, x, y) - zOn(rep, x, y)) <= PLANE_Z_TOL);
      };
      const clusters: number[][] = [];
      // Всё на земле — один полигон, даже не связанный: иначе сеть на земле распадалась на тысячи отдельных кусков, у
      // каждого — своё вычитание.
      // Горизонтальные грани на одной высоте (на земле — поверхность полотна, 8 см) — тоже один полигон
      const flatBy = new Map<number, number[]>();
      faces.forEach((f, fi) => {
        if (Math.abs(f.pl[0]) + Math.abs(f.pl[1]) > 1e-4) return;
        const kz = Math.round(f.pl[2] / PLANE_Z_TOL), l = flatBy.get(kz);
        if (l) l.push(fi); else flatBy.set(kz, [fi]);
      });
      for (const l of flatBy.values()) { for (const fi of l) cluster[fi] = clusters.length; clusters.push(l); }
      for (let s0 = 0; s0 < faces.length; s0++) {
        if (cluster[s0] >= 0) continue;
        const ci = clusters.length, members = [s0], rep = faces[s0];
        cluster[s0] = ci;
        for (let k = 0; k < members.length; k++) {
          const [x0, y0, x1, y1] = faces[members[k]].box;
          for (let gx = Math.floor((x0 - 0.1) / G); gx <= Math.floor((x1 + 0.1) / G); gx++) for (let gy = Math.floor((y0 - 0.1) / G); gy <= Math.floor((y1 + 0.1) / G); gy++)
            for (const fj of grid.get(gk2(gx, gy)) ?? []) {
              if (cluster[fj] >= 0) continue;
              const b2 = faces[fj].box;
              if (b2[0] > x1 + 0.1 || b2[2] < x0 - 0.1 || b2[1] > y1 + 0.1 || b2[3] < y0 - 0.1 || !coplanar(faces[fj], rep)) continue;
              cluster[fj] = ci; members.push(fj);
            }
        }
        clusters.push(members);
      }
      type Pol = { outer: [number, number][]; holes: [number, number][][] };
      const toPols = (ps: [number, number][][][]): Pol[] => ps.map((pol) => ({ outer: pol[0].slice(0, -1), holes: pol.slice(1).map((r) => r.slice(0, -1)) }));
      /** Залить полигоны в плоскости rep; их рёбра — переломы (на внешнем контуре совпадают с ним — он поверх). */
      const emit = (cp: Pol[], rep: Face, seams = true) => {
        for (const { outer, holes } of cp) {
          if (outer.length < 3) continue;
          if (seams) for (const r of [outer, ...holes]) r.forEach((p, i) => {
            const q = r[(i + 1) % r.length], zp = zOn(rep, p[0], p[1]), zq = zOn(rep, q[0], q[1]);
            mergedSeams.push(p[0], p[1], zp, q[0], q[1], zq, hAt(p[0], p[1], zp), hAt(q[0], q[1], zq), kind);
          });
          let tris: number[][];
          try { tris = ShapeUtils.triangulateShape(outer.map(([x, y]) => new Vector2(x, y)), holes.map((h) => h.map(([x, y]) => new Vector2(x, y)))); } catch { continue; }
          const pts = [outer, ...holes].flat();
          for (const t of tris) {
            for (const c of t) mergedTris.push(pts[c][0], pts[c][1], zOn(rep, pts[c][0], pts[c][1]));
            for (const c of t) mergedTris.push(hAt(pts[c][0], pts[c][1], zOn(rep, pts[c][0], pts[c][1])));
            mergedTris.push(kind);
          }
        }
      };
      // Самый большой полигон ключа (обычно всё на земле: тысячи граней) — объединение всего ключа без граней остальных
      // полигонов (второе объединение тех же тысяч граней стоило бы столько же, сколько первое); он уступает всем
      let big = 0;
      clusters.forEach((m, ci) => { if (m.length > clusters[big].length) big = ci; });
      const inBig = new Uint8Array(faces.length);
      for (const fi of clusters[big] ?? []) inBig[fi] = 1;
      clusters.forEach((members, ci) => {
        const rep = faces[members[0]];
        try {
          if (ci === big) {
            // Самый большой полигон (обычно всё на земле, тысячи граней) — по граням: грань без налегающих граней
            // остальных полигонов и своих граней раньше неё (одно вычитание всех чужих граней из объединения ключа у
            // JS-Clipper давало неверный результат — клинья без заливки); рёбра — не рисуем (одна плоскость), контур — общий
            for (const fi of members) {
              const f = faces[fi], [x0, y0, x1, y1] = f.box, prior: [number, number][][][] = [];
              const seen = new Set<number>();
              // Длинные заливки (закрытые дыры между путями) — целиком
              if (!(fi >= nRib && Math.hypot(x1 - x0, y1 - y0) > FACE_CUT_MAX_M)) for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++) for (let gy = Math.floor(y0 / G); gy <= Math.floor(y1 / G); gy++)
                for (const fj of grid.get(gk2(gx, gy)) ?? []) {
                  if (fj === fi || seen.has(fj) || (inBig[fj] && fj > fi)) continue;
                  seen.add(fj);
                  const b2 = faces[fj].box;
                  if (b2[0] < x1 && b2[2] > x0 && b2[1] < y1 && b2[3] > y0 && convexOverlap(f.ring, faces[fj].ring)) prior.push([faces[fj].ring]);
                }
              try { emit(prior.length ? toPols(polygonDifference([[f.ring]], prior)) : [{ outer: f.ring, holes: [] }], rep, false); } catch { /* грань пропущена */ }
            }
            return;
          }
          // Остальные — объединение граней без граней прежних полигонов, что на них налегают (кроме самого большого: он
          // уже уступил). Длинные заливки (закрытые дыры между путями) — без вычитания
          const prior: [number, number][][][] = [], seen = new Set<number>();
          for (const fi of members) {
            const f = faces[fi], [x0, y0, x1, y1] = f.box;
            if (fi >= nRib && Math.hypot(x1 - x0, y1 - y0) > FACE_CUT_MAX_M) continue;
            for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++) for (let gy = Math.floor(y0 / G); gy <= Math.floor(y1 / G); gy++)
              for (const fj of grid.get(gk2(gx, gy)) ?? []) {
                if (cluster[fj] >= ci || inBig[fj] || seen.has(fj)) continue;
                const b2 = faces[fj].box;
                if (b2[0] < x1 && b2[2] > x0 && b2[1] < y1 && b2[3] > y0 && convexOverlap(f.ring, faces[fj].ring)) { seen.add(fj); prior.push([faces[fj].ring]); }
              }
          }
          let cp: Pol[] = members.length === 1 ? [{ outer: rep.ring, holes: [] }] : unionRings(members.map((fi) => faces[fi].ring));
          if (prior.length) cp = toPols(polygonDifference(cp.map((pl) => [pl.outer, ...pl.holes]), prior));
          emit(cp, rep);
        } catch { /* полигон пропущен */ }
      });
    }
    // Шахты лифтов — вертикальные рёбра между вершинами уровней (по высоте, соседние)
    const shaftLines: number[] = [], shaftRibbons: number[] = [];
    for (const vs of elevatorShafts.values()) {
      const zs = [...vs].map((v) => [v, base[v] + height[v]]).sort((p, q) => p[1] - q[1]);
      const way = edges.find((e) => e.a === zs[0][0] || e.b === zs[0][0])?.way ?? 0;
      for (let k = 1; k < zs.length; k++) {
        const [a, za] = zs[k - 1], [b, zb] = zs[k];
        shaftLines.push(xs[a], ys[a], za, xs[b], ys[b], zb, way, 0, overGround(a, za), overGround(b, zb));
        shaftRibbons.push(xs[a], ys[a], za, xs[b], ys[b], zb, xs[b], ys[b], zb, xs[a], ys[a], za);
      }
    }
    const allLines = new Float32Array(lines.length + shaftLines.length), allRibbons = new Float32Array(ribbons.length + shaftRibbons.length);
    allLines.set(lines); allLines.set(shaftLines, lines.length); allRibbons.set(ribbons); allRibbons.set(shaftRibbons, ribbons.length);
    dbg = { lines: allLines, ribbons: allRibbons, piers: new Float32Array(dbgPiers), merged: new Float32Array(mergedOut), mergedTris: new Float32Array(mergedTris), mergedSeams: new Float32Array(mergedSeams), wayHeight: Float32Array.from(wayHeight, (h) => h ?? NaN), group: Int32Array.from(group) };
  }
  return {
    debug: dbg,
    corridors: new Float32Array(corridors),
    areaTris: new Float32Array(areaTris),
    solid: { positions: new Float32Array(solid), colors: new Float32Array(solidC), ways: new Int32Array(solidW) },
    glass: { positions: new Float32Array(glass), colors: new Float32Array(glassC), ways: new Int32Array(glassW) },
    ground: { positions: new Float32Array(groundP), colors: new Float32Array(groundC), ways: new Int32Array(groundW) },
    axes: new Float32Array(axes),
    labelSegments: new Float32Array(labelSegments),
    ways: usedWays.size,
    cuts,
  };
}

/** Выпуклые многоугольники перекрываются (не только касаются: зазор по разделяющей оси до 1 мм — не перекрытие). */
function convexOverlap(p: [number, number][], q: [number, number][]): boolean {
  for (const r of [p, q]) for (let i = 0; i < r.length; i++) {
    const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length], nx = ay - by, ny = bx - ax, l = Math.hypot(nx, ny);
    if (l < 1e-9) continue;
    let p0 = Infinity, p1 = -Infinity, q0 = Infinity, q1 = -Infinity;
    for (const [x, y] of p) { const d = (x * nx + y * ny) / l; p0 = Math.min(p0, d); p1 = Math.max(p1, d); }
    for (const [x, y] of q) { const d = (x * nx + y * ny) / l; q0 = Math.min(q0, d); q1 = Math.max(q1, d); }
    if (p1 <= q0 + 1e-3 || q1 <= p0 + 1e-3) return false;
  }
  return true;
}

/** Расстояние от точки до отрезка. */
function segDist([px, py]: [number, number], [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
