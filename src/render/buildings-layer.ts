import { disposeCloudEdlRenderer } from './cloud-edl';
import { pickPointClouds, type PickedCloudPoint } from './plugin-clouds';
import { LIDAR_SNAP_RADIUS_PX } from './cloud-point-pick';
import { indoorRoadLift, indoorRoadLiftShader, tramRailLift, ROAD_DEPTH_OFFSET } from './indoor-road-lift';
import { detectRingArcs, fitArcCircle } from '../edit/shape-arc';
import { detectCircle } from '../edit/shape-circle';
import { filletCornerFromArc } from '../edit/shape-fillet';
import { wallHighlightOffsets } from './wall-highlight';
import { cutIndoorWindows, windowOnWall, windowReveals, windowRevealEdges, windowRearEdges, type IndoorWindow, type LocalWindow } from './indoor-windows';
import { roofOnlyPart } from '../osm/inherit';
import { wireframeEdges } from './wireframe-edges';
import { openRoofOutline } from './open-roof';
import { outlineRemainders } from './outline-remainder';
import { closedWallCap } from './indoor-wall-cap';
import { STAIRS_SLAB, stairsCount, cutEscalatorOpenings, escalatorFloorHoles, escalatorLanding, escalatorOpeningMasks, escalatorOpeningOutline } from './escalator-openings';
import { partitionFloors } from './floor-overlap';
import { occludedByTriangles } from './ray-occlusion';
import { trimIndoorBuildingEdges } from './indoor-building-edges';
import { revolvingDoorDiameter, revolvingDoorModel } from './revolving-door';
import { cutDoorOpenings, doorOpeningHalfWidth, wallDoorwaySpan } from './door-openings';
import { dropSlivers, RECESS_DEPTH, recessEntrances, type RecessPlace } from './entrance-recess';
import { parsePanes, windowPane } from './window-panes';
import { estimatedPartLevels, generateWindows, partWindowSize, wantsGeneratedWindows, windowTuning } from './window-gen';
/** Ниши входов: по умолчанию включены (localStorage entranceNiches=0 и перезагрузка — выключить). */
const entranceNiches = (() => { try { return localStorage.getItem('entranceNiches') !== '0'; } catch { return true; } })();
import * as THREE from 'three';
import { SunShadow, SUN_SHADOW, sunShadowShader, SUN_SHADOW_ZOOM, SUN_SHADOW_FULL_ZOOM, HULL_POINTS } from './sun-shadow';
import { buildVolumes, VOLUME_MATERIALS, stencilTest, depthClamp, awayFromSun } from './shadow-volumes';
import { CONTRAST, lit, setContrastLight, toneMapping } from './look';
import polygonClipping, { type MultiPolygon as ClipMulti } from 'polygon-clipping';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { SUN, buildShade, shadeGeometry, hull2d, overShadeBudget, shadeBudget, startShadeBudget, CAST_MATERIAL, CAST_ON_MAP, CAST_TO_BUF, COMPOSITE_MATERIAL, SHADE_MATERIAL, SHADE_ON_MAP, SHADE_TO_BUF, type ShadeCasters, type ShadeSource } from './ground-shade';
import { ground } from './ground';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LngLat, MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap, type PointLike } from 'maplibre-gl';
import { computeHeights, looseLength, LEVEL_HEIGHT, type Heights } from '../osm/heights';
import { PASSAGE_HEIGHT } from '../osm/roads';
import { clipAbove, prepareSolid, sectionOf, trimCoplanarWalls, trimTriangles, type PreparedSolid } from './shell-trim';
import { nextFrameSlot } from './frame-budget';
import { trimInWorker, trimSync, trimWorkersAvailable, type TrimJob, type TrimResult } from './shell-trim-pool';
import { areaLedgeTriangles } from './area-ledge';
import { dropJitter } from './jitter';
import { floatingParts } from '../osm/floating';
import { INDOOR_GATES, entranceOf, facadeEntranceOf, isWallWindow, pointInRing, pointOnSurface, type Feature3D, type IndoorKind, type LonLat, type Polygon } from '../osm/model';
import { gateWidth } from '../osm/barriers';
import { dropFlatSeams as dropCoveredFlatEdges, dropPartSeams } from './part-seams';
import { COUNTER_DEPTH, closedCounterSplit, counterRing, isClosedCounterRing } from './counter-ring';
import { edgePass } from './edge-pass';
import { silhouetteEdges, type SilhouetteEdges } from './silhouette-edges';
import { bottomTriangles, buildTriangles, roofShell, shapeOf, skillionWallTopAt, type LocalPolygon, type Pt } from './building-geometry';
import { recordMs, timed } from '../perf';
import { shadeInWorker, shadeWorkerAvailable } from './shade-worker-client';
import { orientedFrame, type LocalFrame } from './oriented-box';
import { setTreesMonochrome, setTreesSeasonal, type TreeGroup } from './trees';
import { UnderlayMeshes } from './underlay-meshes';
import { rasterFloorMaterial } from './raster-floor';
import { edgeIntersections } from './edge-intersections';

const DEFAULT_WALL = '#ffffff';
const DEFAULT_ROOF = '#ffffff';
/** Подсветка поверх всего (выбор контура) — яркий оранжевый, чтобы отличалась от выделения. */
const OVERLAY_COLOUR = new THREE.Color('#ff6a00');
const HIGHLIGHT = new THREE.Color('#97beff'); // #2f7cff, смешанный с белым пополам

/** Indoor-объект выбранного этажа: контуры (lon/lat) и высота пола, м. */
export interface IndoorItem { key: string; kind: IndoorKind; polygons: Polygon[]; line?: boolean; z: number; /** Платформа вокзала: снаружи здания её пол вырезает землю вокруг. */ platform?: boolean; /** Путь: ширина колеи, м (рельсы — двумя линиями). */ gauge?: number; /** Путь: ось целиком (геометрия объекта; рельсы — по кускам в здании). */ axis?: Polygon[]; /** Только явные indoor=area могут иметь объёмный свободный край. */ areaLedge?: boolean; /** Заливка по назначению (иначе — по виду). */ colour?: number; /** Свой цвет стены или колонны (colour=*), обе грани. */ paint?: string; /** Ширина дверей в стенах этого помещения, м (туалеты — уже обычных). */ doorWidth?: number;
  /** A closed way without area=yes is a linear wall. */ linearWall?: boolean;
  railing?: boolean;
  /** material=glass у стены-линии или ограждения. */ glass?: boolean;
  /** Прилавок: объём с глубиной вправо от пути. */ counter?: boolean;
  railingHeight?: number;
  /** Забор (barrier=fence без fence_type=railing): полупрозрачный, проходы (турникеты) — проёмами. */
  fence?: boolean;
  /** Шахта лифта выше нижней остановки: без своего пола, и пол других объектов этажа по её контуру вырезан. */ shaft?: boolean;
  /** Стены многоуровневой комнаты на верхнем этаже, без своего пола. */ noFloor?: boolean;
  /** Только вырез (этаж, где лифт проходит без остановки): ни пола, ни стен. */ cutOnly?: boolean;
  /** Бассейн: чаша этой глубины (м) под полом этажа, вода чуть ниже пола. */ pool?: number }
export interface EscalatorItem { key: string; line: LonLat[]; bottom: number; top: number; width: number; incline?: string; pale?: boolean;
  stairs?: boolean; steps?: number; outline?: LonLat[]; handrails?: StairsRails; noHole?: boolean }
/** Поручни лестницы: стороны — относительно направления линии в OSM. */
export interface StairsRails { left: boolean; right: boolean; center: boolean }

/** Заливка пола по виду indoor-объекта. */
const INDOOR_COLOURS: Record<IndoorKind, number> = { level: 0xe7e5e4, area: 0xffffff, corridor: 0xffffff, room: 0xf6ead2, wall: 0xffffff, column: 0xffffff, poi: 0xffffff };
/** Части здания меньше этой площади (м²) на срезе этажа закрываются крышкой — колонны, столбы. */
const SOLID_PART_AREA = 6;
/** Толщина контура внешнего периметра этажа на срезе, px. */
const PERIMETER_WIDTH_PX = 2;
/** Дверной проём в стенах плана: ширина и высота, м; дверь дальше DOOR_SNAP от стены её не режет. */
const DOOR_WIDTH = 1;
const DOOR_HEIGHT = 2.2;
const DOOR_SNAP = 0.15;
/** Дверь туалета (и кабинок) — уже обычной. */
export const TOILET_DOOR_WIDTH = 0.8;
/** Гаражный въезд (entrance=garage) без width — шире обычной двери, м. */
export const GARAGE_WIDTH = 2.5;
/** Ширина из тега width двери (м), если правдоподобна. */
const tagWidth = (tags?: Record<string, string>) => {
  const w = looseLength(tags?.width ?? tags?.['door:width']);
  // Гаражные ворота и въезд парковки бывают шире обычной двери — до 10 м
  const garage = entranceOf(tags) === 'garage';
  return w >= 0.5 && w <= (garage ? 10 : 4) ? w : garage ? GARAGE_WIDTH : tags?.barrier && !tags.door && INDOOR_GATES.has(tags.barrier) ? gateWidth(tags) : undefined;
};
/** Створки двери: door:wings (1–8), у ворот gate:type=double — две; иначе одна. */
export const doorWings = (tags?: Record<string, string>) => {
  const n = parseInt(tags?.['door:wings'] ?? '', 10);
  if (n >= 1 && n <= 8) return n;
  return tags?.['gate:type'] === 'double' ? 2 : 1;
};
/** Высота проёма двери из height / door:height (0,5–6 м: и низкая дверь в приямке), иначе DOOR_HEIGHT. */
const doorHeight = (tags?: Record<string, string>) => {
  const h = looseLength(tags?.height ?? tags?.['door:height']);
  return h >= 0.5 && h <= 6 ? h : DOOR_HEIGHT;
};
/**
 * Высота двери без своего height: обычная, но в низкой части — до низа ската (верха стен) без 10 см, иначе
 * дверь пробивала бы крышу.
 */
export function fittedDoorHeight(tags: Record<string, string> | undefined, partTags: Record<string, string>, wallTop?: number): number {
  if (looseLength(tags?.height ?? tags?.['door:height']) >= 0.5) return doorHeight(tags);
  const h = computeHeights(partTags);
  // wallTop — верх стены у самой двери (под скатом односкатной крыши он выше низкой стороны)
  return Math.max(0.5, Math.min(DOOR_HEIGHT, (wallTop ?? h.wallTop) - h.min - 0.1));
}
/** Перемычка во всю толщину — только в просвете размером с дверь (до двустворчатой) в стене толщиной до 0,5 м:
 * шире или глубже — это проход или узкое место коридора, над ним ничего нет. */
const LINTEL_MAX_GAP = DOOR_WIDTH * 2 + 0.2;
const LINTEL_MAX_DEPTH = 0.5;
/** Плита под полом этажа — по сечению оболочки чуть выше пола, м. */
const SLAB_PROBE = 0.1;
/** Толщина перекрытия: потолок нижнего этажа — на столько ниже пола верхнего, м. */
const SLAB_THICKNESS = 0.3;
/** Насколько ниже потолка этажа проходит срез, м. */
const CUT_BELOW_CEIL = 0.1;
/** Части, начинающиеся не ниже этого под потолком этажа, считаются потолком (срез — под их днищем), м. */
const CEIL_SNAP = 0.5;
/** Стены, перегородки и колонны — белые, как здание; в полную высоту этажа (до среза). */
/** Стены помещений: каждая стена — две грани (по одной на сторону) с цветом помещения со своей стороны. */
// Дальше оболочки здания (у неё 1/1): наружные стены подвала в полосе цоколя лежат в плоскости фасада — фасад поверх
const INDOOR_WALL_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
/**
 * Стена indoor на фасадном ребре оболочки. Раньше — со сдвигом к камере, чтобы перекрыть фасад оболочки в той же
 * плоскости; оболочку на плане теперь не рисуем (абрис пунктиром), а сдвиг выдвигал её наружную грань над верхом
 * внутренней — вдоль толстого среза шла тонкая серая полоса. Сдвиг — как у прочих стен.
 */
const INDOOR_FACADE_WALL_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
/** Насколько в сторону от стены смотреть, в каком она помещении, м. */
const WALL_SIDE_PROBE = 0.05;
/** Выделенное помещение: заливка цветом выделения частей и контур. */
// Прозрачный список (при opacity 1): марши лестниц — тоже в нём; в непрозрачном заливка рисовалась раньше них и, не
// записав глубину, закрывалась маршем за стеной
/** Вынос подсветки выбранной стены от её граней, м (addIndoorHighlight). */
const HIGHLIGHT_LIFT = 0.01;
const INDOOR_SELECT_MATERIAL = new THREE.MeshBasicMaterial({ color: HIGHLIGHT, side: THREE.DoubleSide, depthWrite: false, transparent: true, opacity: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
/** Indoor-объект с проблемой («Подсветить все»): полупрозрачная заливка цветом проблемы. */
const INDOOR_ISSUE_MATERIAL = Object.fromEntries((['error', 'warning'] as const).map((level) => [level, new THREE.MeshBasicMaterial({
  color: level === 'error' ? 0xff1a1a : 0xff8a00, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false,
  polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 })])) as Record<'error' | 'warning', THREE.MeshBasicMaterial>;
/** Выделенное помещение в каркасе — как заливка выделенной части (SELECTED_FILL_MATERIAL). */
const INDOOR_SELECT_WIRE_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
/** Маркер двери на полу проёма: плоский кружок (вид сверху и сбоку) — на любом ракурсе виден. */
export const DOOR_GEO = new THREE.SphereGeometry(0.08, 16, 8).scale(1, 1, 0.35);
export const DOOR_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x000000 });
const WINDOW_POINT_MATERIAL = new THREE.MeshBasicMaterial({ color:0x000000,depthTest:false,depthWrite:false });
const WINDOW_SELECTED_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x2563eb, side: THREE.DoubleSide, depthTest: true, depthWrite: false });
const WINDOW_HIDDEN_MATERIAL = new THREE.MeshBasicMaterial({color:0x2563eb,side:THREE.DoubleSide,transparent:true,opacity:.5,depthFunc:THREE.GreaterDepth,depthWrite:false});
const WINDOW_SILL_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xa1db44, side: THREE.DoubleSide, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const DOOR_SILL_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xf97316, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const DOOR_AXIS_MATERIAL = new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 0.12, gapSize: 0.08, depthTest: false, depthWrite: false });
export const DOOR_SELECTED_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x2563eb });
/** Вход на фасаде (entrance=*): белый прямоугольник 1×2 м чуть перед стеной, с тёмной обводкой. */
const ENTRANCE_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
ENTRANCE_MATERIAL.onBeforeCompile = (shader) => sunShadowShader(shader);
const entranceShades = new WeakMap<THREE.Material, THREE.MeshLambertMaterial>();
function entranceShade(material: THREE.MeshLambertMaterial) {
  let shade = entranceShades.get(material);
  if (!shade) {
    shade = material.clone();
    shade.onBeforeCompile = (shader) => sunShadowShader(shader, true);
    stencilTest(shade, true, false);
    entranceShades.set(material, shade);
  }
  return shade;
}
const OPEN_ENTRANCE_MARKER = new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide, transparent: true, opacity: 0.4, depthWrite: false });
const OPEN_ENTRANCE_SELECTED = OPEN_ENTRANCE_MARKER.clone();
OPEN_ENTRANCE_SELECTED.color.setHex(0x2563eb);
const OPEN_ENTRANCE_HALF = 0.55;

const ENTRANCE_SELECTED_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x97beff, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const ENTRANCE_LINE_MATERIAL = new THREE.LineBasicMaterial({ color: 0x57534e });
/** Козырёк над входом (covered=yes) — белая плита, как здания. */
const CANOPY_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
/** Козырёк выделенного здания (или выбранного входа) — цветом выделения, как и сам объём. */
const CANOPY_SELECTED_MATERIAL = new THREE.MeshLambertMaterial({ color: HIGHLIGHT, side: THREE.DoubleSide });
/** Полотно входа своего цвета (colour=*): копия ENTRANCE_MATERIAL с теми же плоскостями среза. */
const entranceTints = new Map<string, THREE.MeshLambertMaterial>();
function entranceTintMaterial(hex: string): THREE.MeshLambertMaterial {
  let m = entranceTints.get(hex);
  if (!m) {
    m = ENTRANCE_MATERIAL.clone();
    m.onBeforeCompile = ENTRANCE_MATERIAL.onBeforeCompile;
    m.color.set(hex);
    entranceTints.set(hex, m);
  }
  m.clippingPlanes = ENTRANCE_MATERIAL.clippingPlanes;
  return m;
}
// Lines have no polygonOffset; bias their depth like the entrance fill, keeping wall occlusion.
ENTRANCE_LINE_MATERIAL.onBeforeCompile = shader => {
  shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  gl_Position.z -= 2e-5 * gl_Position.w;');
};
/** Вход на фасаде — того же размера, что проём двери на плане этажа: ширина по тегу width, иначе DOOR_WIDTH. */
export const ENTRANCE_WIDTH = DOOR_WIDTH;
export const ENTRANCE_HEIGHT = DOOR_HEIGHT;
/** Прямоугольник входа лежит в плоскости стены (как проём на плане этажа); от мерцания — сдвиг глубины материала. */
const ENTRANCE_OFFSET = entranceNiches ? -RECESS_DEPTH : 0;
/** Вход со скрытого объекта режима здания виден, если стоит не дальше этого от стены видимого, м. */
const ENTRANCE_ON_WALL = 0.3;
/** Расстояние от точки до отрезка ab. */
function distToSegment([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt): number {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
/** Насколько близко к маркеру двери выбирает клик, px. */
const DOOR_PICK_PX = 10;
/** Полы помещений, коридоров и площадок — цвет вершин по виду. */
/** Пол лежит на отметке этажа; сдвиг глубины — чтобы линии на полу (швы, низ стен) не тонули в нём. */
const INDOOR_FLOOR_MATERIAL = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/** Пол бледного нижнего этажа — дальше по глубине: на отметке верха крыльца (цоколя) он уступает ему, а не мерцает. */
const INDOOR_PALE_FLOOR_MATERIAL = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8 });
/** Чёрная крышка среза стен-полигонов и колонн; в каркасе — полупрозрачная. */
const INDOOR_CUT_CAP_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const INDOOR_CUT_CAP_WIRE_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
/** Крышка сечения замкнутых стен и колонн — освещается как верх здания. */
const INDOOR_CAP_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
/** Единичная нормаль (влево) отрезка a→b. */
const normal = (a: Pt, b: Pt): Pt => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l]; };
/** Железнодорожный путь на плане этажа. */
const TRACK_MATERIAL = new THREE.LineBasicMaterial({ color: 0x4a4f55 });
/** Стена помещения совпадает с уже нарисованной (периметр, indoor=wall, соседнее помещение): ближе этого, м. */
const WALL_MERGE_DIST = 0.03;
/** Сколько бледных планов нижних этажей держать готовыми (см. palePlans). */
const PALE_PLAN_CACHE = 24;
/** То же для граней колонн и стен-полигонов: тоньше любой стены. */
const SOLID_MERGE_DIST = 0.03;
/** Внутренний контур помещения тоньше этого, м, — стена (объём с крышкой), а не проём. */
const THIN_HOLE_WIDTH = 0.6;
/** Контуры этажа ниже: заметно бледнее рёбер этажа (не путать с ними), но читаются и на светлом полу, и поверх синей заливки выделения. */
const BELOW_OUTLINE_COLOUR = 0xd6d2cc;
/** Непрозрачность контуров этажа ниже. */
const BELOW_OUTLINE_OPACITY = 0.55;
/**
 * Цветная грань помещения на фасаде изнутри — в плоскости стены здания: односторонняя (снаружи не видна),
 * у оболочки выигрывает сдвигом глубины к камере.
 */
const FACADE_TINT_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
const FACADE_TINT_PALE = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x777777, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
const WALL_MERGE_COS = Math.cos(THREE.MathUtils.degToRad(10));
const INDOOR_LINE_MATERIAL = new THREE.LineBasicMaterial({ color: 0x57534e });
/** Положение камеры в локальных координатах сцены режима здания (обновляется перед её отрисовкой). */
const SIDE_EYE = { value: new THREE.Vector3() };
/**
 * Вертикаль стыка стен стоит ровно в стыке, то есть в плоскости стены, в которую упирается: проверка глубины её
 * оттуда не прячет. Атрибут side — нормаль этой плоскости в сторону своей стены: с другой стороны ребро не рисуется.
 * У прочих линий атрибута нет (0) — не отсекаются.
 */
function withSideCull<T extends THREE.LineBasicMaterial>(material: T, back = false): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.sideEye = SIDE_EYE;
    shader.vertexShader = 'attribute vec3 side;\nuniform vec3 sideEye;\n' + shader.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>\n  if (dot(sideEye - position, side) ${back ? '>' : '<'} 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
  };
  return material;
}
/** Каркас: вертикаль стыка с обратной стороны стены упора — пунктиром, как прочие скрытые рёбра. */
const JUNCTION_HIDDEN_MATERIAL = withSideCull(new THREE.LineDashedMaterial({ color: 0x555555, dashSize: 0.25, gapSize: 0.15, depthTest: false, depthWrite: false }), true);

/** Floor contacts remain depth-tested, with a small bias against coplanar floor faces. */
const FLOOR_CONTACT_MATERIAL = new THREE.LineBasicMaterial({ color: 0x57534e });
FLOOR_CONTACT_MATERIAL.onBeforeCompile = shader => {
  shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n gl_Position.z -= 2e-6 * gl_Position.w;');
};
/** Этаж под вторым светом — бледнее: стены и крышки высветлены, полы смешаны с белым, линии светлее. */
// Дальше оболочки здания (у неё 1/1): наружные стены нижнего этажа лежат в плоскости фасада (цоколь) — фасад поверх
const INDOOR_PALE_WALL = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x777777, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
const INDOOR_PALE_LINE = new THREE.LineBasicMaterial({ color: 0xc4c0bb });
withSideCull(INDOOR_PALE_LINE);
const PALE_MIX = 0.5;
/** Сечение стен в плане соседа: как чёрное у здания, вдвое бледнее. */
const CONTEXT_CAP_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x808080, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/** Чаша бассейна: стенки и дно — светлый кафель; вода — полупрозрачная, на POOL_WATER_DROP ниже пола. */
const POOL_TILE_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
const POOL_WATER_MATERIAL = new THREE.MeshLambertMaterial({ color: 0x2f9bd6, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false });
const POOL_WATER_DROP = 0.2;
/** Грани частей здания ближе этого к полу этажа со вторым светом — вырезаются в пустотах, м. */
const VOID_FACE_DZ = 0.1;

/** Перекрытие этажа со вторым светом (плита с дырами под полом) и край пустоты. */
/** Стеклянная стена, а не низкая преграда: двери в ней — проёмы. */
/** Верх стены на срезе top: ограждение и прилавок — их высота (1.1 м по умолчанию), стена с явной height — она. */
const wallTopOf = (it: IndoorItem, top: number) => it.railing ? Math.min(top, it.z + (it.railingHeight ?? 1.1))
  : it.kind === 'wall' && it.railingHeight !== undefined && Number.isFinite(it.railingHeight) ? Math.min(top, it.z + it.railingHeight) : top;
const tallGlass = (it: IndoorItem) => !!it.glass && !it.counter && (it.railingHeight ?? 0) > DOOR_HEIGHT;
const INDOOR_GLASS_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xbfe3e6, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
/** Крыши частей вне плана в пределах этажа (drawOpenRoofs): цвет вершин — цвет крыши части. */
const OPEN_ROOF_MATERIAL = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/** Забор внутри (barrier=fence, не перила и не стекло) — полупрозрачный, как сетчатые заборы снаружи. */
const INDOOR_FENCE_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.6, depthWrite: false });
const INDOOR_SLAB_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/**
 * Низ перекрытия (потолок нижнего этажа) — дальше по глубине: он лишь на толщину плиты ниже пола, и в аксонометрии
 * (камера очень далеко) буфер глубины их не различал — низ, нарисованный позже, белил полы помещений.
 */
const INDOOR_SLAB_UNDERSIDE_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 16 });
const INDOOR_VOID_EDGE = new THREE.LineBasicMaterial({ color: 0x57534e });
const ESCALATOR_BELT = new THREE.MeshLambertMaterial({ color: 0xb0b6ba, side: THREE.DoubleSide });
const ESCALATOR_SIDE = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
const ESCALATOR_STEP = new THREE.MeshLambertMaterial({ color: 0x9da5aa, side: THREE.DoubleSide });
const ESCALATOR_BALUSTRADE = new THREE.MeshLambertMaterial({ color: 0xb9d3dc, side: THREE.DoubleSide,
  transparent: true, opacity: 0.4, depthWrite: false });
const ESCALATOR_HANDRAIL = new LineMaterial({ color: 0x656d73, linewidth: 5 });
/** Нижние рёбра боковин в каркасе: видимое — сплошной линией, скрытое — пунктиром, как рёбра зданий. */
const ESCALATOR_WIRE = new THREE.LineBasicMaterial({ color: 0x333333 });
const ESCALATOR_WIRE_HIDDEN = new THREE.LineDashedMaterial({ color: 0x555555, dashSize: 0.25, gapSize: 0.15, depthFunc: THREE.GreaterDepth, depthWrite: false });
/** Рёбра чуть снаружи короба: на самой его грани глубина делила бы линию на сплошную и пунктирную половины. */
const ESCALATOR_WIRE_OFFSET = 0.03;
const ESCALATOR_SELECTED = new THREE.MeshLambertMaterial({ color: HIGHLIGHT, side: THREE.DoubleSide });
const ESCALATOR_SELECTED_HANDRAIL = new LineMaterial({ color: HIGHLIGHT.getHex(), linewidth: 5 });
const ESCALATOR_PALE_BELT = new THREE.MeshLambertMaterial({ color: 0xd8dbdd, side: THREE.DoubleSide });
const ESCALATOR_PALE_SIDE = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x777777, side: THREE.DoubleSide });
const ESCALATOR_PALE_STEP = new THREE.MeshLambertMaterial({ color: 0xced2d4, side: THREE.DoubleSide });
const ESCALATOR_PALE_BALUSTRADE = new THREE.MeshLambertMaterial({ color: 0xdce9ed, side: THREE.DoubleSide,
  transparent: true, opacity: 0.4, depthWrite: false });
const ESCALATOR_PALE_HANDRAIL = new LineMaterial({ color: 0xc4c0bb, linewidth: 5 });
const STAIRS_MATERIAL = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 1 });
// Бледный марш нижнего этажа — чуть дальше по глубине: верхняя проступь на отметке пола выше (верх крыльца) не мерцает с ним
const STAIRS_PALE = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x555555, side: THREE.DoubleSide, transparent: true, opacity: 1,
  polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
const STAIRS_ORDER = 51;
const STAIRS_RAIL = new LineMaterial({ color: 0x8a8f93, linewidth: 3, transparent: true });
const STAIRS_PALE_RAIL = new LineMaterial({ color: 0xc4c6c8, linewidth: 3, transparent: true });
/** Ребро по краю проступи: без него белый марш с некоторых ракурсов не читается. */
const STAIRS_NOSING = new THREE.LineBasicMaterial({ color: 0x9aa0a4, transparent: true });
const STAIRS_PALE_NOSING = new THREE.LineBasicMaterial({ color: 0xd4d7d9, transparent: true });
/** Земля вокруг подземной части марша: только глубина (подземные стены здания не рисуются). */
// Прозрачный список и свой renderOrder: земля пишет глубину после стен здания и до марша — закрывает только марш
const STAIRS_EARTH = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, transparent: true, opacity: 1 });

/** Земля на плане этажа: только глубина (см. addEarth). */
const EARTH_MATERIAL = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
/** Рёбра подземного снаружи здания — пунктиром сквозь землю. */
// Рисуется первым (до земли и здания), без глубины и непрозрачным списком: конструкции этажа закрашивают его,
// а подземное до него не доходит — земля уже стоит в глубине. Виден только «сквозь землю»
const UNDERGROUND_EDGE_MATERIAL = new THREE.LineDashedMaterial({ color: 0x9a9fa4, dashSize: 0.25, gapSize: 0.18, depthTest: false, depthWrite: false });

export interface DoorItem { key: string; at: LonLat; z: number; tags?: Record<string, string> }

/** План этажа для слоя. below — этажи под вторым светом (видны сквозь пустоты voids в перекрытии). */
export interface IndoorLevel {
  cut: number;
  /** Высота пола этажа, м. */
  floor: number;
  items: IndoorItem[];
  /** Unfilled floor-level outlines for stair/escalator areas. */
  outlines?: IndoorItem[];
  /** Железнодорожные пути вокзала на полу этажа (railway=rail и т. п.): линии, без заливки. */
  tracks?: IndoorItem[];
  /** Проёмы линейных эскалаторов: вырез в полу без торца перекрытия. */
  bareVoids?: LonLat[][][];
  /** Без перекрытия (комплекс без здания): у проёмов нет торца плиты, только линия края. */
  noSlab?: boolean;
  /** Не рисуются, только подсветка выбора: помещения в несколько этажей выше своего пола (z — пол основания). */
  highlights?: IndoorItem[];
  escalators?: EscalatorItem[];
  /** Все эскалаторы здания (и не видные с этажа): проёмы в планах нижних этажей. */
  cutEscalators?: EscalatorItem[];
  windows?: IndoorWindow[];
  doors?: LonLat[];
  /** Matching rear-face cuts for a doorway through a solid wall. */
  doorCuts?: { at: LonLat; width: number; polygon?: LonLat[] }[];
  /** Пустоты в перекрытии этажа: многоугольники lon/lat ([внешнее кольцо, ...дыры]). */
  voids?: LonLat[][][];
  /** Потолки помещений этажа ниже в проёмах: перекрытие над ними остаётся. */
  ceilings?: LonLat[][][];
  /** Крышки помещений ниже своего этажа (стены ниже потолка этажа): контур и высота, м. */
  lids?: { polygon: LonLat[][][]; z: number }[];
  /** Высоты, на которых пустота прорезает перекрытия (пол этажа и полы промежуточных этажей), — по пустотам. */
  voidCuts?: { polygon: LonLat[][][]; zs: number[] }[];
  /** Подземные этажи (для земли надземного плана): контуры indoor=level и площади лестниц, выходящих наверх. */
  underground?: { z: number; outlines: Polygon[][]; pits: Polygon[][] }[];
  /** Этажи ниже, не видные сквозь проёмы: коробка из контура indoor=level от пола до потолка (пунктир, без скрытых граней). */
  boxes?: { bottom: number; top: number; polygons: Polygon[]; windows?: IndoorWindow[]; columns?: Polygon[]; /** Виден сквозь проёмы (план нарисован). */ seen: boolean; /** Где крыши нет: проёмы текущего этажа над этим этажом. */ cover: LonLat[][][]; /** Рёбра верха пунктиром и под полом этажа: абриса оболочки нет (комплекс без здания). */ topEdges?: boolean }[];
  below?: { windows?: IndoorWindow[]; cut: number; items: IndoorItem[]; /** Площади лестниц и эскалаторов этажа. */ outlines?: IndoorItem[]; doors?: LonLat[]; doorCuts?: { at: LonLat; width: number; polygon?: LonLat[] }[]; doorModels?: DoorItem[]; /** Собственные проёмы этого этажа. */ voids?: LonLat[][][] }[];
}

export interface RenderedFeature { feature: Feature3D; roofApproximated: boolean }

/** Этаж соседа в окружении: его объекты, двери, лестницы и эскалаторы, высота среза. */
export interface ContextPlan { members: string[]; items: IndoorItem[]; doors: LonLat[]; escalators: EscalatorItem[]; cut: number;
  /** Этажи соседа под его пустотами (второй свет): объекты, двери, срез и пустоты каждого. */
  below?: { items: IndoorItem[]; doors: LonLat[]; cut: number; voids: LonLat[][][] }[];
  /** Перекрытие под срезом (сечение этажа без пустот): закрывает нижние этажи, кроме видных сквозь пустоты. */
  slab?: LonLat[][][];
  /** Этажи соседа ниже среза — коробками, как нижние этажи здания режима (IndoorLevel.boxes). */
  boxes?: IndoorLevel['boxes'] }

export interface GraphicsOptions {
  /** Полусферический свет: небо сверху, земля снизу. */
  hemisphere: boolean;
  /** Поддельная окклюзия: затемнение низа стен у земли (цвет вершин). */
  groundAO: boolean;
  /** Контуры рёбер. */
  edges: boolean;
  /** Тени от солнца на земле (только на карте; на рельефе — на плоскости, вписанной в рельеф у объекта). */
  shadows?: boolean;
  /** Тени зданий на соседних зданиях (теневые объёмы и карта от солнца); насыщенность и градиент — как у теней на земле. */
  buildingShadows?: boolean;
  /** Контрастный свет: тонмаппинг Neutral, слабее рассеянный свет, сильнее солнце (look.ts). */
  contrastLight?: boolean;
  /** Размытые края теней и затенения (буфер в полразмера); иначе — чёткие, в CSS-пикселях со сглаживанием. */
  softShadows?: boolean;
  /** Не рисовать стыки соседних частей, чьи грани у стыка лежат в одной плоскости (заметно дороже сборка рёбер). */
  partSeams?: boolean;
  /** Не выделять стекло: стеклянные стены и крыши — как обычные. */
  noGlass?: boolean;
  /** Здания без высоты и этажей поднимать на высоту по умолчанию (иначе — плоский след). */
  defaultHeight?: boolean;
  /** Деревья (natural=tree, ряды, леса) на карте. */
  trees?: boolean;
  /** Цвет лиственных — по времени года (сегодняшняя дата). */
  seasons?: boolean;
  /** Окна по тегам: ниши на узлах контура с window=* (тестовое). */
  windows?: boolean;
  /** Окна, сгенерированные на фасадах без разметки (тестовое). */
  windowsAuto?: boolean;
  /** Заливка стёкол окон; без неё — только обводка. */
  windowFill?: boolean;
  /** Окна у соседей в режиме здания. */
  windowsNeighbours?: boolean;
}

/** Высота здания, при которой затемнение основания достигает полной силы, м. */
const AO_FULL_DEPTH_HEIGHT = 6;
/** Яркость у основания высокого здания. */
const AO_MIN = 0.55;
const GROUND_AO_ENABLED = { value: false };
/** Порог угла между гранями для контуров, градусы: швы триангуляции на плоских гранях не рисуем. */
const EDGE_ANGLE = 25;
/** Пунктир подземной части здания: виден только не закрытый зданием участок (земля карты глубину не пишет). */
const UNDERGROUND_MATERIAL = new THREE.LineDashedMaterial({ color: 0x111111, dashSize: 0.25, gapSize: 0.15, depthWrite: false, transparent: true, opacity: 0.85 });
/** Тот же пунктир у соседей в окружении плана этажа (абрис сечения, коробки нижних этажей) — бледнее. */
/** Обводка сгенерированных окон у выделенной части: бледно-синяя, тонкая. */
const GEN_PANE_SELECTED_MATERIAL = new THREE.LineBasicMaterial({ color: 0x9db8e8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
/** Стыки изолированной части со скрытыми — пунктир по её граням. */
const JUNCTION_LIFT = 0.05;
/** Контуры частей, примкнувших к стене, совпадают неточно: касание — в пределах стольких м. */
const JUNCTION_TOUCH = 0.3;
const JUNCTION_MATERIAL = new THREE.LineDashedMaterial({ color: 0x4b5563, dashSize: 0.35, gapSize: 0.2, depthWrite: false });
const PALE_OUTLINE_MATERIAL = new THREE.LineDashedMaterial({ color: 0xa8a8a8, dashSize: 0.25, gapSize: 0.15, depthWrite: false, transparent: true, opacity: 0.85 });
/** Выбранный контур подземной части — целиком, сквозь здание. */
const UNDERGROUND_SELECTED = new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 0.25, gapSize: 0.15, depthTest: false, depthWrite: false, transparent: true });
/** Насколько близко к пунктиру подземной части выбирает клик, px. */
/** Грани коробок нижних этажей: не видны, только пишут глубину (чуть дальше рёбер — свои рёбра на них видны). */
// Без polygonOffset: он отодвигал грани дальше их выноса, и рёбра плана на контуре пробивали грань
const LEVEL_BOX_OCCLUDER = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
/** Крыша коробки — в плоскости пола текущего этажа: отодвинута по глубине, иначе закрывала бы его заливку. */
const LEVEL_BOX_ROOF = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 });
const UNDERGROUND_PICK_PX = 6;
/** Вынос граней и пунктира коробки нижнего этажа наружу от контура, м (см. drawLevelBoxes). */
const LEVEL_BOX_FACE_OUT = 0.015;
/** Сдвиг глубины пунктира коробки к камере, м: пунктир на самом контуре, но перед вынесенной гранью. */
const LEVEL_BOX_EDGE_PULL = 0.05;
const levelBoxEdgeMaterials = new WeakMap<object, THREE.LineDashedMaterial>();
const paleLevelBoxEdgeMaterials = new WeakMap<object, THREE.LineDashedMaterial>();
/** Те же материалы списком — режим контуров переключает им проверку глубины вместе с UNDERGROUND_MATERIAL. */
const levelBoxEdgeList: THREE.LineDashedMaterial[] = [];
/**
 * Пунктир коробок нижних этажей: на экране — по контуру (без выноса, иначе двоился с пунктиром подземной части и
 * отходил от стен на крупном масштабе), по глубине — на LEVEL_BOX_EDGE_PULL ближе к камере.
 */
function levelBoxEdgeMaterial(eye: { value: THREE.Vector3 }, pale = false): THREE.LineDashedMaterial {
  const cache = pale ? paleLevelBoxEdgeMaterials : levelBoxEdgeMaterials;
  let m = cache.get(eye);
  if (m) return m;
  m = (pale ? PALE_OUTLINE_MATERIAL : UNDERGROUND_MATERIAL).clone();
  levelBoxEdgeList.push(m);
  m.onBeforeCompile = (shader) => {
    shader.uniforms.boxEye = eye;
    shader.vertexShader = 'uniform vec3 boxEye;\n' + shader.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
  vec4 nearer = projectionMatrix * modelViewMatrix * vec4(position + normalize(boxEye - position) * ${LEVEL_BOX_EDGE_PULL.toFixed(2)}, 1.0);
  gl_Position.z = nearer.z / nearer.w * gl_Position.w;`);
  };
  cache.set(eye, m);
  return m;
}

/** Кольцо, раздвинутое наружу на d (вершины — по биссектрисам, ограничено у острых углов). */
function inflateRing(ring: Pt[], d: number): Pt[] {
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const sgn = area > 0 ? 1 : -1; // против часовой — наружу справа от ребра
  const nrm = (a: Pt, b: Pt): Pt => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [sgn * (b[1] - a[1]) / l, -sgn * (b[0] - a[0]) / l]; };
  return ring.map((p, i) => {
    const n0 = nrm(ring[(i - 1 + ring.length) % ring.length], p), n1 = nrm(p, ring[(i + 1) % ring.length]);
    const bx = n0[0] + n1[0], by = n0[1] + n1[1], bl = Math.hypot(bx, by);
    if (bl < 1e-6) return [p[0] + n1[0] * d, p[1] + n1[1] * d];
    const k = Math.min(3, 1 / Math.max(1e-3, (bx * n1[0] + by * n1[1]) / bl));
    return [p[0] + bx / bl * d * k, p[1] + by / bl * d * k];
  });
}
/** Вершина контура на прямой (поворот меньше этого, рад) — не угол: ни вертикали, ни разрыва пунктира. */
const CORNER_MIN_TURN = 0.05;
/** Стены плана: мелкие изломы коротких сегментов не образуют видимого ребра (12°). */
const INDOOR_EDGE_TURN = Math.PI / 15;

/** Вертикаль контура подземной части — в углах с поворотом не меньше этого, рад. */
const UNDERGROUND_POST_TURN = 0.35;
/** Вертикали контура подземной части — не ближе этого друг к другу, м. */
const UNDERGROUND_POST_GAP_M = 1;

/** Вершины выпуклой оболочки кольца (номера). */
function hullIndices(pts: Pt[]): Set<number> {
  const order = pts.map((_, i) => i).sort((a, b) => pts[a][0] - pts[b][0] || pts[a][1] - pts[b][1]);
  const cross = (o: number, a: number, b: number) =>
    (pts[a][0] - pts[o][0]) * (pts[b][1] - pts[o][1]) - (pts[a][1] - pts[o][1]) * (pts[b][0] - pts[o][0]);
  const half = (list: number[]) => {
    const h: number[] = [];
    for (const i of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], i) <= 1e-9) h.pop(); h.push(i); }
    return h;
  };
  return new Set([...half(order), ...half([...order].reverse())]);
}

/** Поворот контура в вершине i, рад (0 — прямая). */
function turnAt(pts: Pt[], i: number): number {
  const p = pts[(i + pts.length - 1) % pts.length], c = pts[i], n = pts[(i + 1) % pts.length];
  const a1 = Math.atan2(c[1] - p[1], c[0] - p[0]), a2 = Math.atan2(n[1] - c[1], n[0] - c[0]);
  return Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1)));
}

/** Кольцо без вершин на прямых участках и без замыкающего повтора первой точки. */
function cornersOnly(ring: Pt[]): Pt[] {
  const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring.slice();
  for (let changed = true; changed && pts.length > 3;) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const p = pts[(i + pts.length - 1) % pts.length], c = pts[i];
      if (turnAt(pts, i) < CORNER_MIN_TURN || Math.hypot(c[0] - p[0], c[1] - p[1]) < 1e-3) { pts.splice(i, 1); changed = true; i--; }
    }
  }
  return pts;
}
const EDGE_OPACITY = 0.55;
export const EDGE_MATERIAL = new THREE.LineBasicMaterial({ color: 0x3a3a3a, transparent: true, opacity: EDGE_OPACITY });
withSideCull(EDGE_MATERIAL);
/** Сдвиг глубины края к камере, м: грань у края почти вдоль луча, polygonOffset её не отодвигает. */
const SILHOUETTE_DEPTH = 0.5;
/** Край гладкой поверхности — копия материала рёбер: стык виден, только если одна его грань смотрит на камеру, другая — нет. */
function silhouetteMaterial<T extends THREE.LineBasicMaterial>(source: T, eye: { value: THREE.Vector3 }): T {
  const material = source.clone() as T;
  material.clippingPlanes = MATERIAL.clippingPlanes;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.silhouetteEye = eye;
    shader.vertexShader = 'attribute vec3 faceA;\nattribute vec3 faceB;\nuniform vec3 silhouetteEye;\n' + shader.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
  vec3 toEye = silhouetteEye - position;
  if (dot(toEye, faceA) * dot(toEye, faceB) > 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  else {
    vec4 nearer = projectionMatrix * modelViewMatrix * vec4(position + normalize(toEye) * ${SILHOUETTE_DEPTH.toFixed(1)}, 1.0);
    gl_Position.z = nearer.z / nearer.w * gl_Position.w;
  }`);
  };
  return material;
}
/** То же для толстой линии выделения: концы отрезка — в атрибутах экземпляра. */
function silhouetteThick(material: LineMaterial, eye: { value: THREE.Vector3 }): LineMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.silhouetteEye = eye;
    shader.vertexShader = 'attribute vec3 faceA;\nattribute vec3 faceB;\nuniform vec3 silhouetteEye;\n' + shader.vertexShader.replace('#include <fog_vertex>',
      `#include <fog_vertex>
  vec3 toEye = silhouetteEye - instanceStart;
  if (dot(toEye, faceA) * dot(toEye, faceB) > 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  else {
    vec4 nearer = projectionMatrix * modelViewMatrix * vec4(instanceStart + normalize(toEye) * ${SILHOUETTE_DEPTH.toFixed(1)}, 1.0);
    gl_Position.z = nearer.z / nearer.w * gl_Position.w;
  }`);
  };
  return material;
}
/** Проход отрисовки: обычный или режим контуров (грани зданий только пишут глубину). */
/**
 * Проход отрисовки групп: 'all' — как есть; 'wire' — режим контуров (грани зданий только в глубину);
 * 'wire-fills' и 'wire-lines' — тот же режим двумя частями, между которыми рисуются поднятые подложки:
 * сначала видимые заливки (полы помещений и прочее), затем грани в глубину и все линии.
 */
type RenderPass = 'all' | 'wire' | 'wire-fills' | 'wire-lines';
/** Рёбра объёмов с проблемами проверки («Подсветить все»): ошибки — красные, предупреждения — оранжевые; толщина, px. */
const ISSUE_COLOUR = { error: 0xff1a1a, warning: 0xff8a00 };
const ISSUE_WIDTH_PX = 3;
/** Цвет рёбер соседей, которые правка тянет за собой (общие узлы). */
const LINKED_COLOUR = 0x7c3aed;
/** Превью автоисправления проверки: каркас объёма после исправления. */
const FIX_COLOUR = 0x16a34a;
/** Цикл анимации превью: пауза на текущем виде, переход, пауза на исправленном, мс. */
const FIX_HOLD_FROM = 500, FIX_MORPH = 900, FIX_HOLD_TO = 900;
/** Сквозь другие объёмы — тоньше и бледнее: проблемная часть может прятаться внутри здания. */
const ISSUE_XRAY_WIDTH_PX = 1.5;
/**
 * Скрытые рёбра выделенного в режиме здания: пунктир рисуется только там, где ребро закрыто
 * (глубина больше записанной). Видимые рёбра пунктиром не мерцают: грани отодвинуты от камеры (polygonOffset).
 * Сдвигать сами линии к камере нельзя: глубина MapLibre сильно нелинейна, и сдвиг на вид небольшой — это метры,
 * пунктир пропадал там, где закрывающая грань близко к ребру (у углов).
 */
const HIDDEN_EDGE_MATERIAL = new THREE.LineDashedMaterial({
  color: 0x2563eb, dashSize: 0.25, gapSize: 0.15, transparent: true, opacity: 0.9,
  depthFunc: THREE.GreaterDepth, depthWrite: false,
});
/** Цвет берётся из вершин (стены/крыша, подсветка, затемнение) — один материал на всё. */
// polygonOffset отодвигает грани от камеры: рёбра на плоскостях (основание части на крыше другой) не тонут в них
/** Пол соседа без indoor на плане этажа — бледнее заливки этажа здания. */
const GHOST_PLAN_FLOOR = new THREE.MeshBasicMaterial({ color: 0xf9f8f6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8 });
/** Линии среза окружения в плане этажа: серые (у здания — чёрные толстые). */
const GHOST_SECTION_MATERIAL = new THREE.LineBasicMaterial({ color: 0x8a8a8a });
/** Окружение в режиме контуров — вдвое бледнее здания. */
const GHOST_FADE = 0.5;
/** Скрытые рёбра окружения в режиме контуров: как у здания (0x555555), вдвое бледнее. */
const GHOST_HIDDEN_MATERIAL = new THREE.LineDashedMaterial({ color: 0x555555, dashSize: .25, gapSize: .15, transparent: true, opacity: GHOST_FADE,
  depthFunc: THREE.GreaterDepth, depthWrite: false });

/**
 * Сгенерированные окна у зданий дальше PANE_FAR_M от камеры не рисуются: на дальних домах их сетка забивает объём.
 * Расстояние — по плану до рамки здания (ближайшей её точки), а не до каждого окна: у здания окна либо все, либо
 * ни одного. У вершин стёкол и их обводок атрибут paneBox — рамка здания (x0, y0, x1, y1), у остальных — нули;
 * камера — в метрах сцены группы (PANE_EYE задаётся перед отрисовкой каждой группы: у групп своё начало координат).
 */
const PANE_FAR_M = 700;
const PANE_EYE = { value: new THREE.Vector3(0, 0, 1e9) };
const PANE_FAR = { value: PANE_FAR_M };
function paneFarShader(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.paneEye = PANE_EYE;
  shader.uniforms.paneFar = PANE_FAR;
  shader.vertexShader = 'attribute vec4 paneBox;\nuniform vec3 paneEye;\nuniform float paneFar;\nvarying float vPaneFar;\n'
    + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vPaneFar = paneBox.z > paneBox.x && distance(paneEye.xy, clamp(paneEye.xy, paneBox.xy, paneBox.zw)) > paneFar ? 1.0 : 0.0;');
  shader.fragmentShader = 'varying float vPaneFar;\n' + shader.fragmentShader.replace('void main() {', 'void main() {\n  if (vPaneFar > 0.5) discard;');
}
/** Рамка здания в плане (x0, y0, x1, y1) вершинам [from, to) атрибута paneBox. */
function fillPaneBox(out: Float32Array, from: number, to: number, box: THREE.Box3) {
  for (let v = from; v < to; v++) { out[v * 4] = box.min.x; out[v * 4 + 1] = box.min.y; out[v * 4 + 2] = box.max.x; out[v * 4 + 3] = box.max.y; }
}
/**
 * Перед отрисовкой объекта группы: камера группы — в общий uniform. Залить его успевает: у группы меш и рёбра —
 * разные материалы, и при смене материала three заново заливает его uniform-ы.
 */
function paneEyeHook(obj: THREE.Object3D, eye: { value: THREE.Vector3 }) {
  obj.onBeforeRender = () => { PANE_EYE.value.copy(eye.value); };
}
const MATERIAL = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/**
 * Плоские контуры нулевой толщины (новая часть на крыше, отступ) лежат в плоскости чужой грани — с общим
 * материалом они мерцают полосами. Им — смещение к камере: всегда поверх своей плоскости, глубина та же.
 */
const THIN_MATERIAL = MATERIAL.clone();
THIN_MATERIAL.polygonOffsetFactor = -1;
THIN_MATERIAL.polygonOffsetUnits = -4;
/** Режим контуров: грани только пишут глубину — рёбра за ними скрыты, а самих граней не видно. */
const DEPTH_ONLY_MATERIAL = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
// Для трафарета смещаем глубину только на постоянную величину: наклонная поправка
// на стене под острым углом сдвигает точку проверки за границу теневого объёма.
const SHADOW_RECEIVER_DEPTH = DEPTH_ONLY_MATERIAL.clone();
SHADOW_RECEIVER_DEPTH.polygonOffsetFactor = 0;
/** Деревья в тени зданий: их глубина — в трафарет теней (до объёмов), после отрисовки — затемнение, где трафарет ≠ 0. */
/**
 * Деревья сцены одним материалом. Дальние — спрайты на своём шейдере (поворот к камере, прозрачность по атласу):
 * простой материал рисовал бы их квадраты пятнами — их пропускаем.
 */
function renderTreesWith(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, material: THREE.Material) {
  const hidden: THREE.Object3D[] = [];
  scene.traverse((o) => { if (o.visible && (o as THREE.Mesh).isMesh && (o as THREE.Mesh).material instanceof THREE.ShaderMaterial) { o.visible = false; hidden.push(o); } });
  scene.overrideMaterial = material;
  try { renderer.render(scene, camera); } finally { scene.overrideMaterial = null; for (const o of hidden) o.visible = true; }
}
const TREE_DEPTH_MATERIAL = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
const TREE_SHADE_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false, depthFunc: THREE.EqualDepth,
  stencilWrite: true, stencilFunc: THREE.NotEqualStencilFunc, stencilRef: 0, stencilFuncMask: 0xff, stencilWriteMask: 0,
  stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp });
/**
 * Пол выбранного этажа (м сцены). Горизонтальные грани оболочки выше него и ниже среза — крыши частей внутри
 * этажа (relation/21547936: часть 6 м при этаже 3.5–7 м) — не рисуются: иначе накрывают план крышкой.
 */
const SHELL_FLOOR = { value: Infinity };
/**
 * Ниже стольких метров над полом верх части — предмет на полу (ступени, подиум, тумба: relation/8432837), а не
 * крышка над планом: его рисуем.
 */
const FLOOR_OBJECT_HEIGHT = 2;
function withLevelRoofCut<T extends THREE.Material>(material: T): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.shellFloor = SHELL_FLOOR;
    paneFarShader(shader);
    shader.vertexShader = 'varying vec3 vShellPos;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vShellPos = position;');
    shader.fragmentShader = 'varying vec3 vShellPos;\nuniform float shellFloor;\n' + shader.fragmentShader.replace('void main() {',
      `void main() {\n  if (vShellPos.z > shellFloor + ${FLOOR_OBJECT_HEIGHT.toFixed(1)} && abs(normalize(cross(dFdx(vShellPos), dFdy(vShellPos))).z) > 0.99) discard;`);
  };
  return material;
}
for (const m of [MATERIAL, THIN_MATERIAL, DEPTH_ONLY_MATERIAL]) withLevelRoofCut(m);
// Evaluate the fade from height above the building base. Extra
// vertices around openings must not change the shading at the same height.
for (const material of [MATERIAL, THIN_MATERIAL]) {
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    base.call(material, shader, renderer);
    shader.uniforms.groundAOEnabled = GROUND_AO_ENABLED;
    shader.vertexShader = 'attribute vec2 groundAO; varying vec2 vGroundAO;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n  vGroundAO = groundAO;',
    );
    shader.fragmentShader = 'uniform bool groundAOEnabled; varying vec2 vGroundAO;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>',
      '#include <color_fragment>\n  if (groundAOEnabled) diffuseColor.rgb *= 1.0 - vGroundAO.y * (1.0 - clamp(vGroundAO.x, 0.0, 1.0));',
    );
  };
}

/** Те же материалы для граней внутри теневых объёмов соседей: прямое солнце гасится на насыщенность тени. */
const [UNLIT_MATERIAL, UNLIT_THIN_MATERIAL] = [MATERIAL, THIN_MATERIAL].map((m) => {
  const u = m.clone(), base = m.onBeforeCompile;
  u.onBeforeCompile = (sh, r) => { base.call(u, sh, r); sunShadowShader(sh, true); };
  return u;
});
for (const m of [MATERIAL, THIN_MATERIAL]) { const base = m.onBeforeCompile; m.onBeforeCompile = (sh, r) => { base.call(m, sh, r); sunShadowShader(sh); }; }
/**
 * Тени зданий на здания: 'volumes' — аналитические теневые объёмы (по умолчанию), 'map' — карта глубины от
 * солнца (запасной вариант: localStorage osm3d.sunShadows = 'map').
 */
const SUN_SHADOW_MODE: 'volumes' | 'map' = (() => { try { return localStorage.getItem('osm3d.sunShadows') === 'map' ? 'map' : 'volumes'; } catch { return 'volumes'; } })();
EDGE_MATERIAL.onBeforeCompile = paneFarShader;
/** Видимые рёбра в режиме контуров — темнее обычных: кроме них от здания может ничего не остаться. */
const WIRE_EDGE_OPACITY = 0.9;
/** Рёбра выделенного в режиме контуров: цвет и толщина, px. */
const SELECTED_EDGE_COLOUR = 0x2563eb;
const SELECTED_EDGE_WIDTH_PX = 2;
/** То же в обычном режиме (с заливкой): тоньше — грани и так видны. */
const SELECTED_EDGE_WIDTH_SOLID_PX = 1;
/**
 * Заливка выделенного в режиме контуров: полупрозрачная голубая, только ближние грани (глубина та же, что у граней,
 * которые пишет DEPTH_ONLY_MATERIAL, — те же polygonOffset).
 */
const SELECTED_FILL_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.25, side: THREE.DoubleSide,
  depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
/** Скрытые рёбра выделенного на карте: пунктир крупнее, чем в режиме здания (видно издалека), синий — как выделение. */
const MAP_HIDDEN_EDGE_MATERIAL = new THREE.LineDashedMaterial({
  color: 0x2563eb, dashSize: 1, gapSize: 0.7, transparent: true, opacity: 0.8,
  depthFunc: THREE.GreaterDepth, depthWrite: false,
});

/** Здание внутри группы: треугольники в локальных метрах и всё, что нужно для раскраски и выбора. */
interface Item {
  feature: Feature3D;
  /** Отметка основания, с которой собран (рельеф): поменялась — пересобрать. */
  lift?: number;
  /** Шов стены и фундамента (рельеф): отрезки xyz по кольцам на отметке основания — добавляются к рёбрам. */
  seam?: Float32Array;
  /** Арка: ниже z объём — контур без полосы проезда (локальные метры). */
  passage?: { z: number; lower: LocalPolygon[]; ways: PassagePiece[] };
  /** Ключи объектов, с которыми у него общие грани (крыша–дно): их правка требует пересборки этого. */
  contacts: string;
  /** Теги для рисования: свои + унаследованные от контура/отношения. */
  tags: Record<string, string>;
  roofApproximated: boolean;
  /** Ждёт скелет из воркера. */
  pending: boolean;
  /** Треугольники: сначала стены, потом крыша, xyz. */
  positions: Float32Array;
  wallVertices: number;
  /** Перекрытия (плиты стеклянных частей и крыша под соседней частью) — последние вершины, после крыши. */
  floorVertices: number;
  /** Стёкла окон — последние из floorVertices (идут вместе с плитами, красятся WINDOW_PANE). */
  paneVertices?: number;
  /** Из них — сгенерированные окна (идут первыми): не объекты OSM, в выделении не синие. */
  genPaneVertices?: number;
  /** Обводки стёкол и переплёты (отрезки xyz): сначала сгенерированных окон, потом по тегам. */
  paneLines?: Float32Array;
  /** Из них у сгенерированных окон — первые столько чисел. */
  genPaneLineFloats?: number;
  wall: THREE.Color;
  roof: THREE.Color;
  /** Цвета в монохроме: заданные тегами — белые, по умолчанию — как есть. */
  monoWall: THREE.Color;
  monoRoof: THREE.Color;
  top: number;
  box: THREE.Box3;
  /** Первая вершина в общей геометрии группы. */
  start: number;
  /** Стеклянные стены/крыша (building:material / roof:material = glass) — рисуются отдельным прозрачным мешем. */
  glassWalls: boolean;
  glassRoof: boolean;
  /** Цвет стекла стен/крыши из явного building:colour / roof:colour (#51); нет — обычное голубое стекло. */
  glassWallColour?: THREE.Color;
  glassRoofColour?: THREE.Color;
  /** Первая вершина в стеклянной геометрии группы. */
  glassStart: number;
  /**
   * Стеклянные стены без участков, закрытых соседней частью (общая стена): вне оболочки этажей они совпадают
   * с соседней гранью и дают рябь. src — из каких positions посчитано; число вершин отличается от исходных стен.
   */
  glassTrim?: { src: Float32Array; walls: Float32Array; deps: Float32Array[] };
  /** Отдельный результат вычитания стен плана: glassTrim остаётся базой при переключении этажей. */
  glassPlanTrim?: { src: Float32Array; walls: Float32Array };
  /** Fully hidden opaque wall triangles exposed by a glass roof; source geometry stays editable. */
  coveredRoofWalls?: { src: Float32Array; deps: Float32Array[]; hidden: number[] };
  /** Рёбра здания (отрезки xyz) — считаются один раз, когда контуры включены. */
  edges?: Float32Array;
  /** Режим этажей: positions — оболочка (без граней внутри соседних частей), здесь — исходные треугольники. */
  full?: { positions: Float32Array; wallVertices: number };
}

/**
 * Группа зданий со своей локальной системой координат (метры от origin).
 * Все здания группы слиты в одну геометрию — один draw call на группу вместо двух на здание.
 */
/** Освободить геометрию поддерева (материалы общие). */
function disposeTree(o: THREE.Object3D) {
  o.parent?.remove(o);
  o.traverse((x) => { if (x instanceof THREE.Mesh || x instanceof THREE.LineSegments) x.geometry.dispose(); });
}

/** Шаг сетки отметок рельефа для теней, м (DEM на z15 — около 4,7 м на пиксель). */
const GROUND_GRID_M = 4;

class MeshGroup {
  /** Сцена режима здания (не тайл). */
  focusScene = false;
  /** Absolute elevation of local z=0; focused tools keep building-relative heights. */
  elevation = 0;
  readonly scene = new THREE.Scene();
  readonly origin: MercatorCoordinate;
  readonly metersToMerc: number;
  readonly model: THREE.Matrix4;
  readonly camera = new THREE.Camera();
  items: Item[] = [];
  readonly byKey = new Map<string, Item>();
  mesh?: THREE.Mesh;
  edges?: THREE.LineSegments;
  wireHidden?: THREE.LineSegments;
  /** Камера в координатах группы — для материалов силуэтов. */
  readonly silhouetteEye = { value: new THREE.Vector3() };
  /** Слитая геометрия устарела: слой скрыт, пересборка отложена до показа. */
  stale = false;
  /** Скрытые (только для показа) объекты: не рисуются, не выбираются, без привязок. */
  readonly hidden = new Set<string>();
  /** Скрытые, но остающиеся объёмом оболочки (часть-гибрид на плане рисует indoor, а срез над ней — по ней). */
  readonly shellKeep = new Set<string>();
  /** Толщина плоского следа, м. */
  footprint = FOOTPRINT_HEIGHT;
  /** Рисовать плоским следом независимо от высоты (голый контур в режиме здания). */
  readonly flat = new Set<string>();
  /** Плоские верхи и дна объектов — чтобы не рисовать совпадающие грани соседних частей. */
  contacts?: Contacts;
  renderFootprints = new Map<string, Polygon[]>();
  /** Обводки контуров под частями (в просмотре вместо заливки). */
  strokes?: THREE.LineSegments;
  /** Выделенный плоский след в режиме здания: толстая обводка и полупрозрачная заливка. */
  strokeSelected: (LineSegments2 | THREE.Mesh | THREE.LineSegments)[] = [];
  /** Из чего посчитана оболочка (исходные треугольники, скрытые и плоские объекты, стекло) — не пересчитывать зря. */
  shellOf?: { bases: Float32Array[]; hidden: string };
  /** Оболочка для планов этажей (buildShell) и по каким данным посчитана — между переключениями этажей не пересчитывается. */
  planShell?: { bases: Float32Array[]; sig: string; shell: Shell };
  /** Висящие части в режиме этажей (ключ → низ, ниже которого части нет): см. floatingParts. */
  lift?: Map<string, number>;
  /** Кеши оболочки нескольких последних вариантов (у этажей свои открытые крыши; выход из этажей — тоже вариант). */
  shellCaches?: Map<string, NonNullable<MeshGroup['shellCache']>>;
  /** Кеш оболочки по частям (см. applyShell): sig — скрытые/голые объекты и стекло. */
  shellCache?: {
    sig: string;
    lifted: Map<Item, { src: Float32Array; lift: number; out: { positions: Float32Array; wallVertices: number } }>;
    solids: Map<Item, { base: Float32Array; solid: PreparedSolid }>;
    trimmed: Map<Item, { base: Float32Array; deps: PreparedSolid[]; positions: Float32Array; wallVertices: number }>;
    /** Подъёмы висящих частей — по тем же объектам (оболочка досчитывается порциями, не считать их каждый кадр). */
    floating?: { feats: Feature3D[]; lift: Map<string, number> };
    /** Рамки граней частей в плане — по тем же массивам вершин. */
    boxes?: WeakMap<Float32Array, [number, number, number, number]>;
    /** Соседи части — пока не менялся набор объёмов (solidsGen): порции не ищут их заново по всем частям. */
    deps?: WeakMap<Item, { base: Float32Array; gen: number; deps: PreparedSolid[] }>;
    solidsGen?: number;
    solidsCount?: number;
  };
  /** Сечения оболочки по высоте (см. sectionAt): те же, пока не менялись объёмы частей. */
  sections?: { solids: PreparedSolid[]; at: Map<number, ClipMulti> };
  private readonly ambient = lit(new THREE.AmbientLight(0xffffff, 1.6));
  // Цвет «земли» — посередине между белым и 0x8a8478: контраст неба и земли вдвое меньше
  private readonly hemi = lit(new THREE.HemisphereLight(0xffffff, 0xc4c2bc, 1.6));

  constructor(center: LonLat) {
    this.origin = MercatorCoordinate.fromLngLat({ lng: center[0], lat: center[1] }, 0);
    this.metersToMerc = this.origin.meterInMercatorCoordinateUnits();
    const s = this.metersToMerc;
    // Локальная система в метрах: x — восток, y — север, z — вверх
    this.model = new THREE.Matrix4().makeTranslation(this.origin.x, this.origin.y, 0).scale(new THREE.Vector3(s, -s, s));
    // HemisphereLight светит вдоль оси up — у нас вверх z
    this.hemi.position.set(0, 0, 1);
    const sun = lit(new THREE.DirectionalLight(0xffffff, 1.8));
    sun.position.set(-0.5, -1, 1.5);
    this.scene.add(this.ambient, this.hemi, sun);
  }

  setElevation(elevation: number) {
    this.elevation = elevation;
    this.model.elements[14] = elevation * this.metersToMerc;
  }

  applyLighting(o: GraphicsOptions) {
    // Полусфера заменяет равномерный рассеянный свет
    this.ambient.visible = !o.hemisphere;
    this.hemi.visible = o.hemisphere;
  }

  toLocal = ([lng, lat]: LonLat): Pt => {
    const c = MercatorCoordinate.fromLngLat({ lng, lat }, 0);
    return [(c.x - this.origin.x) / this.metersToMerc, -(c.y - this.origin.y) / this.metersToMerc];
  };

  fromLocal = ([x, y]: Pt): LonLat => {
    const ll = new MercatorCoordinate(this.origin.x + x * this.metersToMerc, this.origin.y - y * this.metersToMerc, 0).toLngLat();
    return [ll.lng, ll.lat];
  };

  /**
   * Отметка рельефа в локальных метрах для теней: сетка с шагом GROUND_GRID_M, узлы — по запросу (до смены отметок),
   * между ними — билинейно. Прямой запрос (перевод в lon/lat и выборка DEM) на каждый луч тени — сотни мс на группу.
   */
  private groundGrid?: { rev: number; nodes: Map<number, number> };
  groundAt = (x: number, y: number): number => {
    if (this.groundGrid?.rev !== ground.rev) this.groundGrid = { rev: ground.rev, nodes: new Map() };
    const nodes = this.groundGrid.nodes, s = GROUND_GRID_M;
    const fx = x / s, fy = y / s, i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
    const node = (a: number, b: number) => {
      const k = a * 1048576 + b;
      let v = nodes.get(k);
      if (v === undefined) nodes.set(k, v = ground.at(this.fromLocal([a * s, b * s])));
      return v;
    };
    const h00 = node(i, j), h10 = node(i + 1, j), h01 = node(i, j + 1), h11 = node(i + 1, j + 1);
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
  };

  /** Затенение земли группы (ground-shade.ts) и по какой геометрии посчитано. */
  shade?: { of: THREE.BufferGeometry; sig: string; visibility: string; mesh?: THREE.Mesh };
  /** Силуэт для трафарета теней на рельефе (buildings-layer maskGeometry). */
  shadeMaskGeo?: { of: THREE.BufferGeometry; rev: number; geo: THREE.BufferGeometry };
  /** Тайл показан блоками и ещё собирается. */
  partial?: boolean;
  /** Стекло группы — прозрачное, поэтому отдельно от непрозрачной слитой геометрии. */
  glass?: THREE.Mesh;
  /** Рельсы под арками с railway=*. */
  rails?: THREE.Mesh;
  /** Входы на фасадах (entrance=*) и где они стоят — для выбора кликом. */
  entranceObj?: THREE.Group;
  entranceShade?: THREE.Group;
  entrances: EntrancePlace[] = [];
  /** Теги входов группы (id узла → теги) — для подписей номера и квартир. */
  entranceTags = new Map<number, Record<string, string>>();

  disposeEntrances() {
    if (!this.entranceObj) return;
    this.scene.remove(this.entranceObj);
    this.entranceObj.traverse((o) => { if ((o instanceof THREE.Mesh || o instanceof THREE.LineSegments) && o.geometry !== DOOR_GEO) o.geometry.dispose(); });
    this.entranceObj = undefined;
    this.entranceShade = undefined;
  }

  disposeShade() {
    this.shade?.mesh?.geometry.dispose();
    this.shade = undefined;
    this.shadeJob = undefined;
  }
  /** Тень, которая считается в воркере: по какой подписи и геометрии (ответ к другой — устарел). */
  shadeJob?: { sig: string; of: THREE.BufferGeometry };

  disposeMesh(keepShade = false) {
    if (keepShade) this.shadeJob = undefined;
    else this.disposeShade();
    this.shadeMaskGeo?.geo.dispose(); this.shadeMaskGeo = undefined;
    this.disposeEntrances();
    this.disposeEdges();
    this.disposeStrokes();
    if (this.glass) { this.glass.geometry.dispose(); this.scene.remove(this.glass); this.glass = undefined; }
    if (this.rails) { this.rails.geometry.dispose(); this.scene.remove(this.rails); this.rails = undefined; }
    if (!this.mesh) return;
    this.mesh.geometry.dispose();
    this.scene.remove(this.mesh);
    this.mesh = undefined;
  }

  disposeStrokes() {
    for (const o of this.strokeSelected) { this.scene.remove(o); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    this.strokeSelected = [];
    if (!this.strokes) return;
    this.strokes.geometry.dispose();
    this.scene.remove(this.strokes);
    this.strokes = undefined;
  }

  disposeEdges() {
    if(this.wireHidden){for(const c of this.wireHidden.children)((c as THREE.LineSegments).material as THREE.Material).dispose();this.wireHidden.geometry.dispose();(this.wireHidden.material as THREE.Material).dispose();this.scene.remove(this.wireHidden);this.wireHidden=undefined;}
    if (!this.edges) return;
    for (const c of this.edges.children) if (c instanceof THREE.LineSegments) { c.geometry.dispose(); (c.material as THREE.Material).dispose(); }
    this.edges.geometry.dispose();
    this.scene.remove(this.edges);
    this.edges = undefined;
  }
}

/**
 * Матрица проекции MapLibre для отрисовки. Дальняя плоскость MapLibre рассчитана на землю: подземные этажи при
 * наклоне камеры срезаются ею. Сжимаем глубину: ближняя плоскость та же, дальняя — втрое дальше (ndc' = (ndc − 1) / 2).
 */
export function depthMain(options: CustomRenderMethodInput): THREE.Matrix4 {
  const main = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]);
  const e = main.elements;
  for (let c = 0; c < 4; c++) e[c * 4 + 2] = 0.5 * e[c * 4 + 2] - 0.5 * e[c * 4 + 3];
  return main;
}

/**
 * Custom layer MapLibre, рисующий здания OSM через three.js.
 * Здания разбиты на группы (область редактирования, тайлы данных API), у каждой свой origin —
 * так координаты остаются маленькими и точными для float32.
 */

export class BuildingsLayer implements CustomLayerInterface {
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map?: MlMap;
  private renderer?: THREE.WebGLRenderer;
  private readonly groups = new Map<string, MeshGroup>();
  /** Деревья тайлов — только на карте (в режиме здания не рисуются), без выбора и привязок. */
  private readonly trees = new Map<string, TreeGroup>();
  /** Асинхронные сборки групп: новая сборка или удаление группы отменяет предыдущую. */
  private readonly pending = new Map<string, symbol>();
  private selected = new Set<string>();
  /** Все здания белым, без цветов из тегов. */
  private monochrome = false;
  private graphics: GraphicsOptions = { hemisphere: false, groundAO: false, edges: false };
  /** Треугольников в последнем кадре — для оценки производительности. */
  lastTriangles = 0;
  visible = true;
  /** Непрозрачность слоя (1 — как есть): здания рисуются в отдельный буфер и кладутся на карту с этой альфой. */
  private opacity = 1;
  /** Режим контуров: заливки зданий нет (грани только закрывают рёбра за собой), рёбра — темнее. */
  private wireframe = false;
  /** Контуры из настроек графики (в режиме контуров рёбра есть всегда). */
  private userEdges = false;
  private composite?: { target: THREE.WebGLRenderTarget; scene: THREE.Scene; camera: THREE.OrthographicCamera; material: THREE.MeshBasicMaterial };
  /** Режим одного здания: рисуется и выбирается только группа FOCUS_GROUP (здание + земля). */
  private focused = false;
  /** Матрица проекции MapLibre из последнего кадра — чтобы проецировать сцену режима здания до её первой отрисовки. */
  private lastMain?: THREE.Matrix4;
  private lastDrawMain?: THREE.Matrix4;
  /** Глубину не сжимать: рядом рисуются мосты с глубиной MapLibre, иначе здания всегда оказываются ближе них. */
  plainDepth: () => boolean = () => false;
  /** Свои объекты в проходе зданий (ограждения): main — матрица отрисовки (глубина как у зданий), plain — MapLibre. */
  drawExtra?: (renderer: THREE.WebGLRenderer, main: THREE.Matrix4, plain: THREE.Matrix4, reset: () => void) => number;
  /**
   * То же после деревьев (модели 3dmr): у моделей бывают полупрозрачные материалы, они не пишут глубину —
   * нарисованные после деревья легли бы поверх; так деревья перед моделью её закрывают, за ней — просвечивают.
   */
  drawLate?: (renderer: THREE.WebGLRenderer, main: THREE.Matrix4, plain: THREE.Matrix4) => number;
  /** Independent view-only overlays, outside the building opacity/composite pass. */
  drawOverlays?: (renderer: THREE.WebGLRenderer, main: THREE.Matrix4) => void;
  /** Свои объекты, отбрасывающие тень на землю (ограждения, модели 3dmr). */
  shadeExtra?: () => ShadeCasters[];
  /** Чужие теневые объёмы (полотно мостов): тоже затеняют здания. */
  shadeVolumes?: () => { caps: THREE.Mesh; sides: THREE.Mesh; model: THREE.Matrix4 }[];
  /** Готовые тени на рельефе (userData.model — матрица): ограждения. */
  shadeDraped?: () => THREE.Mesh[];
  private drawMain(options: CustomRenderMethodInput): THREE.Matrix4 {
    // Сжатие — только в режиме здания (подземные этажи): на карте глубина общая с черновыми объёмами MapLibre,
    // иначе деревья и всё своё рисуются поверх них, пока здания тайла не пришли из API
    return this.plainDepth() || !this.focused ? new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]) : depthMain(options);
  }
  private selectedTreeKeys: ReadonlySet<string> = new Set();
  private ghostTrees: ReadonlySet<string> = new Set();
  /** Локальная система координат здания в режиме одного здания (в метрах сцены режима). */
  focusAxes?: LocalFrame;
  /** Точки привязки режима одного здания (в метрах сцены режима); undefined — пересчитать. */
  private snaps?: { points: SnapPoint[]; edges: SnapEdge[] };

  /** Подложки пользователя в режиме здания — под зданиями (рисуются первыми). */
  readonly underlays = new UnderlayMeshes(() => this.map?.triggerRepaint());

  constructor(readonly id: string, private readonly minZoom: number) {}

  private get inZoomRange(): boolean {
    return (this.map?.getZoom() ?? Infinity) >= this.minZoom;
  }

  private get treesVisible(): boolean {
    return this.inZoomRange && this.graphics.trees !== false;
  }

  onAdd(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.underlays.attach(this.renderer);
    this.renderer.autoClear = false;
    this.renderer.localClippingEnabled = true; // срез здания выше выбранного этажа
    this.shadeQuad.frustumCulled = false;
  }

  onRemove() {
    this.shadeTarget?.dispose();
    this.shadeBuf?.dispose(); this.shadeBuf = undefined;
    this.shadeTarget = undefined;
    if (this.composite) { this.composite.target.dispose(); this.composite.material.dispose(); this.composite = undefined; }
    if (this.renderer) disposeCloudEdlRenderer(this.renderer);
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    timed(`${this.id}: отрисовка (весь кадр слоя)`, () => this.renderFrame(gl, options));
  }

  private readonly canvasViewport = new THREE.Vector4();

  private renderFrame(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    if (!this.renderer) return;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const viewport = this.renderer.getViewport(this.canvasViewport);
    if (viewport.z !== w || viewport.w !== h) {
      // MapLibre resizes the shared canvas. Three still uses its saved viewport
      // when switching back from a shadow target to the default framebuffer.
      this.renderer.resetState();
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.setScissor(0, 0, w, h);
    }
    // Проекция кадра — и для инструментов, когда слой зданий скрыт (подгонка подложки на карте)
    this.lastMain = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]);
    this.lastDrawMain = this.drawMain(options);
    // Подложки: в режиме здания — его и общие, на карте (и в наброске на ней) — общие; список задаёт main.ts
    const underlays = this.underlays.size > 0;
    // В режиме контуров грани невидимы, но пишут глубину (прячут задние рёбра) — стоящие подложки рисуем до зданий,
    // иначе грани вырезали бы в них дыры; подложки глубину не пишут, рёбра остаются поверх
    // Но заливки (полы помещений) — до подложек: поднятая над полом подложка иначе оказывалась под ним
    const renderScene = this.inZoomRange || this.sketching || this.focused;
    if (!renderScene && !underlays) { this.lastTriangles = 0; return; }
    startShadeBudget();
    toneMapping(this.renderer);
    const overFirst = renderScene && this.visible && this.wireframe;
    // Point clouds must precede the invisible building depth pass in wireframe.
    // Keep fills/raised underlays below them and building edges above them.
    const split = overFirst && (!!this.drawOverlays || underlays && this.underlays.hasOver());
    if (underlays) this.underlays.render(this.drawMain(options), 'under');
    const groundShadows = renderScene && this.visible && !this.wireframe && !this.focused && !this.sketching && this.graphics.shadows && this.opacity > 0;
    // На плоской карте непрозрачные здания уже записали глубину и закрывают тень
    // на границе фасада. У полупрозрачных зданий нужен фон с тенью до композиции слоя.
    const shadeAfterBuildings = !ground.on && this.opacity >= 1;
    if (groundShadows && !shadeAfterBuildings) timed(`${this.id}: тени на земле (кадр)`, () => this.renderShade(options));
    if (renderScene) timed(`${this.id}: солнечная тень (кадр)`, () => this.updateSunShadow());
    const programs = this.renderer.info.programs?.length ?? 0;
    if (split) {
      timed(`${this.id}: кадр (CPU)`, () => this.renderWire(options, 'wire-fills'), () => `${this.groups.size} групп`);
      if (underlays) this.underlays.render(this.drawMain(options), 'over');
      if (this.drawOverlays) {
        this.renderer.resetState();
        this.drawOverlays(this.renderer, this.drawMain(options));
      }
      this.renderWire(options, 'wire-lines');
    } else {
      if (underlays && overFirst) this.underlays.render(this.drawMain(options), 'over');
      if (renderScene && this.visible) timed(`${this.id}: кадр (CPU)`, () => this.renderTranslucent(options), () => `${this.groups.size} групп`);
    }
    if (groundShadows && shadeAfterBuildings) timed(`${this.id}: тени на земле (кадр)`, () => this.renderShade(options));
    if (!renderScene) this.lastTriangles = 0;
    if (underlays && !overFirst) this.underlays.render(this.drawMain(options), 'over');
    if (underlays) this.underlays.render(this.drawMain(options), 'outline');
    // Тени, отложенные бюджетом кадра, — в следующих кадрах
    if (shadeBudget.deferred) this.map?.triggerRepaint();
    // Новые шейдеры three.js компилируются синхронно — в кадре, где их впервые встретили
    const fresh = (this.renderer.info.programs?.length ?? 0) - programs;
    if (fresh > 0) recordMs(`${this.id}: новые шейдеры (шт.)`, fresh);
    if (renderScene && this.drawOverlays && !overFirst) {
      this.renderer.resetState();
      this.drawOverlays(this.renderer, this.drawMain(options));
    }
    // Накладки инструментов (транспортир, оси, превью линий) — последними: поверх и подложек, поднятых над землёй
    const fg = this.groups.get(FOCUS_GROUP);
    if (this.toolOverlay.children.length && fg && this.focused) {
      this.toolCamera.projectionMatrix = this.drawMain(options).clone().multiply(fg.model);
      this.renderer.resetState();
      this.renderer.render(this.toolOverlay, this.toolCamera);
    }
  }

  private shadeTarget?: THREE.WebGLRenderTarget;
  private readonly shadeScene = new THREE.Scene();
  private readonly shadeCamera = new THREE.Camera();
  /** Буфер теней на рельефе (по максимуму), размером с холст. */
  private shadeBuf?: THREE.WebGLRenderTarget;
  private readonly shadeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), COMPOSITE_MATERIAL);
  private readonly shadeQuadScene = new THREE.Scene().add(this.shadeQuad);
  /** Силуэт зданий в трафарет (1): тень на рельефе, прошедшем сквозь здание, не рисуется. */
  private readonly shadeMask = Object.assign(new THREE.Mesh(undefined, new THREE.MeshBasicMaterial({
    colorWrite: false, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilWriteMask: 0xff, stencilFuncMask: 0xff,
  })), { frustumCulled: false });
  /** Поднятое над землёй (полотно мостов) — в трафарет с проверкой глубины: тень с земли под ним не рисуется поверх него. */
  private readonly shadeOccluderMask = new THREE.ShaderMaterial({
    uniforms: { indoorRoadLift, tramRailLift },
    vertexShader: `${indoorRoadLiftShader}
      attribute float embankment;
      varying float vHeightAboveMask;
      void main() {
        vec3 transformed = position;
        transformed.z += pavementLift();
        // Road receivers already include shadows in their own pass. Mask the
        // ramp down to its lifted toe too, or ground shadows darken it twice.
        vHeightAboveMask = transformed.z;
        // An embankment occludes projected ground shadows down to its toe.
        if (embankment > 0.5) vHeightAboveMask = 1.0;
        #include <project_vertex>
      }`,
    fragmentShader: `varying float vHeightAboveMask;
      void main() {
        if (vHeightAboveMask < 0.0) discard;
        gl_FragColor = vec4(0.0);
      }`,
    // Mask only samples where the road actually won the depth test, including
    // the toe of the embankment against raised ground pavement.
    colorWrite: false, depthTest: true, depthWrite: false, depthFunc: THREE.EqualDepth, side: THREE.DoubleSide,
    ...ROAD_DEPTH_OFFSET,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilWriteMask: 0xff, stencilFuncMask: 0xff,
  });
  private drawShadeMask(geometry: THREE.BufferGeometry) {
    this.shadeMask.geometry = geometry;
    // Opaque flat-map objects have already written depth. A raised road can
    // cover their foot: masking the hidden facade would leave a bright strip
    // on that road. Terrain and translucent objects still need a silhouette.
    this.shadeMask.material.depthTest = !ground.on && this.opacity >= 1;
    this.shadeScene.add(this.shadeMask);
    try { this.renderer!.render(this.shadeScene, this.shadeCamera); }
    finally { this.shadeScene.remove(this.shadeMask); }
  }

  /** Что закрывает тени на земле (мосты слоя дорог): меши в локальных метрах (z — над землёй) и их model. */
  shadeOccluders?: () => { meshes: THREE.Mesh[]; model: THREE.Matrix4; silhouette?: boolean }[];

  /** Затенение земли (ground-shade.ts): в буфер меньше холста, затем умножить на карту — до зданий. */
  private renderShade(options: CustomRenderMethodInput) {
    const renderer = this.renderer!;
    const gl = renderer.getContext();
    // Мягкие — в полразмера (размытие всё равно съест детали); чёткие — в CSS-пикселях со сглаживанием: на ретине
    // вчетверо меньше пикселей, чем у холста, а край остаётся резким
    const soft = !!this.graphics.softShadows, scale = soft ? 0.5 : 1 / Math.max(1, devicePixelRatio);
    const w = Math.max(1, Math.round(gl.drawingBufferWidth * scale)), h = Math.max(1, Math.round(gl.drawingBufferHeight * scale));
    const meshes = timed('тени на земле: сетки групп', () => this.activeGroups().map((g) => this.shadeMesh(g)).filter((m): m is THREE.Mesh => !!m));
    if (this.graphics.shadows && ground.on && this.shadeDraped) meshes.push(...timed('тени на земле: на рельефе (ограждения)', () => this.shadeDraped!()));
    const casters: ShadeCasters[] = [];
    if (this.graphics.shadows) {
      if (this.treesVisible) {
        // Тени — до отрисовки деревьев: состояние тайла (в кадре, ближний/дальний план) — на этот кадр, а не прошлый.
        // Иначе пересобранный тайл (пришли данные соседей) кадр оставался без теней — тени мигали при загрузке
        const treeMain = this.drawMain(options), height = gl.drawingBufferHeight;
        timed('тени на земле: деревья', () => { for (const t of this.trees.values()) {
          t.camera.projectionMatrix = treeMain.clone().multiply(t.model);
          t.prepare(height);
          for (const c of t.shadowCasters()) casters.push({ ...c, model: t.model });
        } });
      }
      if (this.shadeExtra) casters.push(...timed('тени на земле: чужие (мосты, ограждения, модели)', () => this.shadeExtra!()));
    }
    if (!meshes.length && !casters.some((c) => c.objects.length)) return;
    const tDraw = performance.now();
    try { this.drawShade(options, meshes, casters, soft, w, h); } finally { recordMs('тени на земле: отрисовка', performance.now() - tDraw); }
  }

  private drawShade(options: CustomRenderMethodInput, meshes: THREE.Mesh[], casters: ShadeCasters[], soft: boolean, w: number, h: number) {
    const renderer = this.renderer!;
    const gl = renderer.getContext();
    // Прямо на карту с проверкой глубины: на рельефе бровка перед тенью закрывает её, на карте — черновые объёмы
    // MapLibre (глубина общая, вне режима здания); картинкой поверх кадра тень легла бы и на них
    const direct = ground.on || this.plainDepth() || !this.focused;
    if (this.shadeTarget && this.shadeTarget.samples !== (soft ? 0 : 4)) { this.shadeTarget.dispose(); this.shadeTarget = undefined; }
    const target = this.shadeTarget ??= new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, samples: soft ? 0 : 4 });
    if (target.width !== w || target.height !== h) target.setSize(w, h);
    const main = this.drawMain(options);
    const prepareMaterial = (mat: THREE.ShaderMaterial) => {
      // Глаз в координатах группы — для сдвига тени к камере (на рельефе)
      if (mat.uniforms.terrainBias) mat.uniforms.terrainBias.value = ground.on ? 1 : 0;
      if (direct) cameraEye(this.shadeCamera.projectionMatrix, mat.uniforms.eye.value);
    };
    // Все тени одним проходом заданными материалами (у клонов материалов свои uniforms — ставим каждому)
    const drawAll = (shadeMat: THREE.ShaderMaterial, castMat: THREE.ShaderMaterial) => {
      shadeMat.uniforms.shadow.value = this.graphics.shadows ? CONTRAST.shadow : 0;
      shadeMat.uniforms.grad.value = CONTRAST.grad; shadeMat.uniforms.gradLen.value = CONTRAST.gradLen;
      for (const m of meshes) {
        m.material = shadeMat;
        this.shadeCamera.projectionMatrix = main.clone().multiply(m.userData.model as THREE.Matrix4);
        prepareMaterial(shadeMat);
        this.shadeScene.add(m);
        renderer.render(this.shadeScene, this.shadeCamera);
        this.shadeScene.remove(m);
      }
      castMat.uniforms.shadow.value = CONTRAST.shadow;
      castMat.uniforms.grad.value = CONTRAST.grad; castMat.uniforms.gradLen.value = CONTRAST.gradLen;
      castMat.uniforms.onBase.value = ground.on ? 1 : 0;
      this.shadeScene.overrideMaterial = castMat;
      for (const c of casters) {
        if (!c.objects.length) continue;
        this.shadeCamera.projectionMatrix = main.clone().multiply(c.model);
        prepareMaterial(castMat);
        castMat.uniforms.sunFacingOnly.value = c.sunFacingOnly ? 1 : 0;
        castMat.uniforms.groundZ.value = c.groundZ ?? 0;
        castMat.uniforms.top.value = c.top ?? 1;
        castMat.uniforms.height.value = c.height ?? 0;
        castMat.uniforms.lift.value = c.lift ?? -0.05;
        // Объект временно в сцене тени (add снимает его с родителя) — потом на прежнее место и с прежней видимостью
        const saved = c.objects.map((o) => ({ o, parent: o.parent, at: o.parent?.children.indexOf(o) ?? -1, visible: o.visible, culled: o.frustumCulled }));
        for (const o of c.objects) { this.shadeScene.add(o); o.visible = true; o.frustumCulled = false; }
        try { renderer.render(this.shadeScene, this.shadeCamera); } finally {
          for (const s of saved) {
            this.shadeScene.remove(s.o);
            s.o.visible = s.visible; s.o.frustumCulled = s.culled;
            if (s.parent) { s.parent.children.splice(s.at, 0, s.o); s.o.parent = s.parent; }
          }
        }
      }
      this.shadeScene.overrideMaterial = null;
    };
    renderer.resetState();
    const clearStencil = () => { gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT); };
    const restoreStencil = () => {
      clearStencil();
      (this.map as unknown as { painter?: { frameRenderContext?: { invalidateTileClippingMasks?: () => void } } })
        .painter?.frameRenderContext?.invalidateTileClippingMasks?.();
    };
    // Мосты (слой дорог рисуется раньше) — в трафарет: тень под ними не ложится поверх полотна
    const occluders = this.shadeOccluders?.() ?? [];
    const maskOccluders = () => {
      this.shadeScene.overrideMaterial = this.shadeOccluderMask;
      for (const o of occluders) {
        this.shadeCamera.projectionMatrix = main.clone().multiply(o.model);
        if (o.silhouette) {
          // Mask the wall itself against the current scene depth, rather than
          // the biased shadow projection in front of its base.
          this.shadeScene.overrideMaterial = null;
          for (const m of o.meshes) {
            this.drawShadeMask(m.geometry);
          }
          this.shadeScene.overrideMaterial = this.shadeOccluderMask;
          continue;
        }
        for (const m of o.meshes) {
          const saved = { parent: m.parent, at: m.parent?.children.indexOf(m) ?? -1 };
          this.shadeScene.add(m);
          renderer.render(this.shadeScene, this.shadeCamera);
          this.shadeScene.remove(m);
          if (saved.parent) { saved.parent.children.splice(saved.at, 0, m); m.parent = saved.parent; }
        }
      }
      this.shadeScene.overrideMaterial = null;
    };
    if (direct) {
      // Сначала в буфер размером с холст по максимуму (перекрытия — самое тёмное), затем та же геометрия — на карту
      // с глубиной и трафаретом, цвет — из буфера
      const fw = gl.drawingBufferWidth, fh = gl.drawingBufferHeight;
      const buf = this.shadeBuf ??= new THREE.WebGLRenderTarget(fw, fh, { depthBuffer: false });
      if (buf.width !== fw || buf.height !== fh) buf.setSize(fw, fh);
      renderer.setRenderTarget(buf);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      drawAll(SHADE_TO_BUF, CAST_TO_BUF);
      renderer.resetState();
      renderer.setRenderTarget(null); clearStencil();
      // Здание стоит на нижней отметке под контуром, и на склоне рельеф проходит сквозь его низкие части: тени на
      // этом рельефе ложились пятнами поверх здания. На рельефе маскируем силуэт целиком;
      // на плоской карте — только видимые грани, с учётом уже записанной глубины дорог.
      for (const g of this.activeGroups()) {
        if (!g.mesh || g.focusScene) continue;
        const geo = this.maskGeometry(g);
        if (!geo) continue;
        this.shadeCamera.projectionMatrix = main.clone().multiply(g.model);
        this.drawShadeMask(geo);
      }
      maskOccluders();
      for (const m of [SHADE_ON_MAP, CAST_ON_MAP]) { m.uniforms.buf.value = buf.texture; m.uniforms.bufTexel.value.set(1 / fw, 1 / fh); }
      drawAll(SHADE_ON_MAP, CAST_ON_MAP);
      // Трафарет — общий с MapLibre (маски тайлов): очистить и попросить нарисовать маски заново
      restoreStencil();
      renderer.resetState();
      return;
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    drawAll(SHADE_MATERIAL, CAST_MATERIAL);
    renderer.setRenderTarget(null);
    COMPOSITE_MATERIAL.uniforms.map.value = target.texture;
    COMPOSITE_MATERIAL.uniforms.texel.value.set(1 / w, 1 / h);
    COMPOSITE_MATERIAL.uniforms.blur.value = soft ? 1.5 : 0;
    renderer.resetState();
    const masked = occluders.length > 0;
    if (masked) { clearStencil(); maskOccluders(); }
    COMPOSITE_MATERIAL.stencilWrite = masked;
    renderer.render(this.shadeQuadScene, this.shadeCamera);
    if (masked) { restoreStencil(); renderer.resetState(); }
  }

  /**
   * Силуэт группы для трафарета теней на рельефе: вершины ниже земли в своей точке подняты на неё. Здание стоит
   * на нижней отметке, и его засыпанная склоном часть иначе вырезала тень у видимого основания.
   */
  private maskGeometry(g: MeshGroup): THREE.BufferGeometry | undefined {
    const of = g.mesh?.geometry, pos = of?.getAttribute('position');
    if (!of || !pos) return;
    if (g.shadeMaskGeo?.of === of && g.shadeMaskGeo.rev === ground.rev) return g.shadeMaskGeo.geo;
    g.shadeMaskGeo?.geo.dispose();
    const out = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), h = g.groundAt(x, y);
      out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = Math.max(pos.getZ(i), h);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
    if (of.index) geo.setIndex(of.index);
    g.shadeMaskGeo = { of, rev: ground.rev, geo };
    return geo;
  }

  /** Меш затенения группы: пересчитывается, когда пересобрана слитая геометрия или сменились скрытые. */
  private shadeMesh(g: MeshGroup): THREE.Mesh | undefined {
    const of = g.mesh?.geometry;
    if (!of || g.focusScene || g.partial) return;
    const visibility = `${+glassEnabled}|${[...g.hidden].join()}|${[...g.flat].join()}`;
    const sig = `${ground.on ? ground.rev : '-'}|${visibility}`;
    if (g.shade && g.shade.visibility !== visibility) g.disposeShade();
    if (g.shade?.of === of && g.shade.sig === sig) return g.shade.mesh;
    if (g.shadeJob?.sig === sig && g.shadeJob.of === of) return g.shade?.mesh;
    // Пересборка тени группы — десятки и сотни мс (каждая вершина — отметка рельефа): после пачки тайлов DEM меняется
    // у всех групп разом. Сверх бюджета кадра — прежняя тень (если она есть), эта группа — в следующем кадре
    if (overShadeBudget()) { shadeBudget.deferred = true; return g.shade?.mesh; }
    const sources: ShadeSource[] = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of g.items) {
      const key = it.feature.key;
      if (it.pending || g.hidden.has(key) || g.flat.has(key) || it.feature.hasParts || it.top <= g.footprint + 0.05) continue;
      sources.push({ positions: it.positions, vertices: it.positions.length / 3 - it.floorVertices, glass: glassRanges(it) });
      const p = it.positions;
      for (let i = 0; i < p.length; i += 3) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); }
    }
    // В воркере (группа — до сотен мс): пока считается — прежняя тень (у новой группы — никакой)
    if (shadeWorkerAvailable()) {
      const job = g.shadeJob = { sig, of };
      void shadeInWorker(g.origin.x, g.origin.y, g.metersToMerc, [x0, y0, x1, y1], sources).then((all) => {
        if (g.shadeJob !== job) return; // группу убрали или заказали новую тень
        g.shadeJob = undefined;
        if (!all) return; // воркер упал — следующий кадр построит здесь
        g.shade?.mesh?.geometry.dispose();
        const mesh = all.length ? new THREE.Mesh(shadeGeometry(all), SHADE_MATERIAL) : undefined;
        if (mesh) { mesh.frustumCulled = false; mesh.userData.model = g.model; }
        g.shade = { of, sig, visibility, mesh };
        this.map?.triggerRepaint();
      });
      return g.shade?.mesh;
    }
    const t0 = performance.now();
    g.disposeShade();
    if (ground.on) for (const src of sources) { src.ground = ground.rev; src.height = g.groundAt; }
    const geo = buildShade(sources);
    const mesh = geo ? new THREE.Mesh(geo, SHADE_MATERIAL) : undefined;
    if (mesh) { mesh.frustumCulled = false; mesh.userData.model = g.model; }
    g.shade = { of, sig, visibility, mesh };
    recordMs('тени на земле: пересборка группы', performance.now() - t0, `${sources.length} зданий`);
    return mesh;
  }

  /** Куда рисуются группы: буфер прозрачного слоя или сама карта. */
  private drawTarget: THREE.WebGLRenderTarget | null = null;

  /** resetState three сбрасывает и цель отрисовки — вернуть её. */
  /** Объёмам нужен EXT_depth_clamp — без него карта глубины. */
  private sunShadowMode(): 'volumes' | 'map' {
    return SUN_SHADOW_MODE === 'volumes' && depthClamp(this.renderer!.getContext() as WebGL2RenderingContext) ? 'volumes' : 'map';
  }
  private sunShadowsWanted(groups: number): boolean {
    return this.visible && !this.wireframe && !this.focused && !this.sketching && !!this.graphics.buildingShadows && groups > 0 && (this.map?.getZoom() ?? 0) >= SUN_SHADOW_ZOOM;
  }
  /** Теневые объёмы и затенённая копия оболочки группы — по слитой геометрии и скрытым. */
  private volumeCache = new WeakMap<THREE.BufferGeometry, { sig: string; caps: THREE.Mesh; sides: THREE.Mesh; unlit: THREE.Mesh; occluder: THREE.Mesh; hulls: Float32Array }>();
  private shadowVolumes(g: MeshGroup) {
    const geom = g.mesh?.geometry;
    if (!geom) return;
    const sig = `${[...g.hidden].join()}|${g.items.length}|${glassEnabled}`;
    const hit = this.volumeCache.get(geom);
    if (hit && hit.sig === sig) return hit;
    if (hit) { hit.caps.geometry.dispose(); hit.sides.geometry.dispose(); hit.occluder.geometry.dispose(); }
    // Из исходных частей: в слитом буфере стекло и скрытые треугольники заменены нулями.
    // По зданию, с кэшем на его треугольники: слитая геометрия меняется часто (пришли крыши, блок тайла), и пересчёт
    // объёмов всего тайла в кадре (тысячи зданий) давал рывки по сотне мс — теперь считаются только новые здания
    const sun = `${SUN.x},${SUN.y},${SUN.z}|${ground.on ? ground.rev : '-'}|${glassEnabled}`;
    const per: ItemVolumes[] = [];
    let stale = false;
    for (const it of g.items) {
      if (it.pending || g.hidden.has(it.feature.key) || strokeOnly(g, it)) continue;
      const n = it.positions.length / 3 - it.floorVertices;
      if (n <= 0) continue;
      let v = itemVolumeCache.get(it.positions);
      // Сверх бюджета кадра — прежние объёмы здания (сдвиг отметки рельефа), пересчёт в следующих кадрах
      if (v && v.sun !== sun && overShadeBudget()) { shadeBudget.deferred = true; stale = true; }
      else if (v?.sun !== sun) itemVolumeCache.set(it.positions, v = itemVolumes(g, it, n, sun));
      per.push(v);
    }
    const cat = (k: 'caps' | 'sides' | 'away' | 'tops') => { let len = 0; for (const v of per) len += v[k].length; const a = new Float32Array(len); let o = 0; for (const v of per) { a.set(v[k], o); o += v[k].length; } return a; };
    const built = timed('теневые объёмы', () => ({ caps: cat('caps'), sides: cat('sides') }));
    const away = cat('away'), tops = cat('tops');
    const objs = new Float32Array(tops.length);
    { let o = 0; per.forEach((v, obj) => { objs.fill(obj, o, o + v.tops.length); o += v.tops.length; }); }
    const hulls = new Float32Array(per.length * HULL_POINTS * 2);
    per.forEach((v, obj) => hulls.set(v.hull, obj * HULL_POINTS * 2));
    const mesh = (a: Float32Array) => { const vg = new THREE.BufferGeometry(); vg.setAttribute('position', new THREE.BufferAttribute(a, 3)); return new THREE.Mesh(vg); };
    const caps = mesh(built.caps), sides = mesh(built.sides), occluder = mesh(away);
    occluder.geometry.setAttribute('shadeTop', new THREE.BufferAttribute(tops, 1));
    occluder.geometry.setAttribute('shadeObj', new THREE.BufferAttribute(objs, 1));
    const unlit = new THREE.Mesh(geom, [UNLIT_MATERIAL, UNLIT_THIN_MATERIAL]);
    // Камера стёкол и матрица карты от солнца — та же, что у оболочки группы
    unlit.onBeforeRender = g.mesh!.onBeforeRender;
    for (const m of [caps, sides, unlit, occluder]) { m.frustumCulled = false; m.renderOrder = g.mesh!.renderOrder; }
    // С прежними объёмами части зданий — подпись не совпадёт, следующий кадр досчитает
    const out = { sig: stale ? `${sig}|stale` : sig, caps, sides, unlit, occluder, hulls };
    this.volumeCache.set(geom, out);
    return out;
  }
  /**
   * Трафарет теней: глубина оболочек всех групп, затем объёмы (z-fail). После — у групп грани вне объёмов рисуются
   * обычным материалом, внутри — без прямого солнца.
   */
  private stencilShadows(groups: MeshGroup[], main: THREE.Matrix4): Map<MeshGroup, THREE.Mesh> {
    const renderer = this.renderer!, out = new Map<MeshGroup, THREE.Mesh>();
    this.resetState();
    // Маску записи и значение очистки MapLibre оставляет своими — трафарет чистим напрямую
    const gl = renderer.getContext();
    gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
    for (const g of groups) {
      if (!g.mesh) continue;
      g.camera.projectionMatrix = main.clone().multiply(g.model);
      const was = g.mesh.material;
      g.mesh.material = SHADOW_RECEIVER_DEPTH;
      try { renderer.render(g.mesh, g.camera); } finally { g.mesh.material = was; }
    }
    // Деревья — тоже приёмники теней: их глубина до объёмов
    if (!this.focused && this.treesVisible) {
      const height = gl.drawingBufferHeight;
      for (const t of this.trees.values()) {
        t.camera.projectionMatrix = main.clone().multiply(t.model);
        if (!t.prepare(height)) continue;
        renderTreesWith(renderer, t.scene, t.camera, TREE_DEPTH_MATERIAL);
      }
    }
    const clamp = depthClamp(gl as WebGL2RenderingContext)!;
    gl.enable(clamp.DEPTH_CLAMP_EXT);
    try { for (const g of groups) {
      const v = this.shadowVolumes(g);
      if (!v) continue;
      g.camera.projectionMatrix = main.clone().multiply(g.model);
      for (const part of ['caps', 'sides'] as const) for (const m of VOLUME_MATERIALS[part]) { v[part].material = m; renderer.render(v[part], g.camera); }
      out.set(g, v.unlit);
    }
    for (const v of this.shadeVolumes?.() ?? []) {
      this.shadeCamera.projectionMatrix = main.clone().multiply(v.model);
      for (const part of ['caps', 'sides'] as const) for (const m of VOLUME_MATERIALS[part]) { v[part].material = m; renderer.render(v[part], this.shadeCamera); }
    } } finally { gl.disable(clamp.DEPTH_CLAMP_EXT); }
    return out;
  }
  /** Теневые объёмы зданий (с их матрицами) — для теней зданий на полотне мостов. */
  volumesForOthers(): { caps: THREE.Mesh; sides: THREE.Mesh; model: THREE.Matrix4 }[] {
    if (!this.renderer || this.sunShadowMode() !== 'volumes') return [];
    const groups = [...this.activeGroups()];
    if (!this.sunShadowsWanted(groups.length)) return [];
    return groups.flatMap((g) => { const v = g.mesh ? this.shadowVolumes(g) : undefined; return v ? [{ caps: v.caps, sides: v.sides, model: g.model }] : []; });
  }
  /** Карта глубины от солнца для теней зданий на здания. */
  private readonly sunShadow = new SunShadow();
  private updateSunShadow() {
    const groups = [...this.activeGroups()];
    const on = this.sunShadowMode() === 'map' && this.sunShadowsWanted(groups.length) && this.sunShadow.fit(this.lastMain!, groups[0].metersToMerc, new THREE.Vector3(groups[0].origin.x, groups[0].origin.y, 0),
        // С рельефом земля у центра экрана — на высоте отметки, не на нуле
        this.map?.getTerrain() ? this.map.queryTerrainElevation(this.map.getCenter()) ?? 0 : 0);
    SUN_SHADOW.on.value = Number(on);
    const k = Math.min(1, Math.max(0, ((this.map?.getZoom() ?? 0) - SUN_SHADOW_ZOOM) / (SUN_SHADOW_FULL_ZOOM - SUN_SHADOW_ZOOM)));
    SUN_SHADOW.fade.value = k * k * (3 - 2 * k);
    SUN_SHADOW.shadow.value = CONTRAST.shadow; SUN_SHADOW.grad.value = CONTRAST.grad; SUN_SHADOW.gradLen.value = CONTRAST.gradLen;
    if (on) this.sunShadow.render(this.renderer!, groups.flatMap((g) => { const v = this.shadowVolumes(g); return v ? [{ mesh: v.occluder, model: g.model, hulls: v.hulls }] : []; }));
    if (this.drawTarget) this.renderer!.setRenderTarget(this.drawTarget);
  }

  private bindSunShadow(mesh: THREE.Mesh, g: MeshGroup) {
    const before = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args) => {
      before.apply(mesh, args);
      SUN_SHADOW.matrix.value.copy(this.sunShadow.light).multiply(g.model);
      SUN_SHADOW.frame.value.copy(this.sunShadow.toFrame).multiply(g.model);
    };
  }
  private resetState() {
    this.renderer!.resetState();
    if (this.drawTarget) this.renderer!.setRenderTarget(this.drawTarget);
  }

  setOpacity(opacity: number) {
    this.opacity = Math.min(1, Math.max(0, opacity));
    this.map?.triggerRepaint();
  }

  /**
   * Прозрачный слой: просто прозрачные материалы просвечивали бы стенами и частями друг сквозь друга (сортировка
   * по объектам, а не по треугольникам) — рисуем здания непрозрачными в свой буфер и кладём его на карту целиком.
   */
  private renderTranslucent(options: CustomRenderMethodInput) {
    if (!this.wireframe) { this.renderFill(options, 'all'); return; }
    this.renderWire(options, 'wire');
  }

  private renderWire(options: CustomRenderMethodInput, pass: RenderPass) {
    EDGE_MATERIAL.opacity = WIRE_EDGE_OPACITY;
    try { this.renderGroups(options, pass); } finally { EDGE_MATERIAL.opacity = EDGE_OPACITY; }
  }

  /** Здания с прозрачностью слоя: непрозрачно — прямо на карту, иначе — через свой буфер. */
  private renderFill(options: CustomRenderMethodInput, pass: RenderPass) {
    const renderer = this.renderer!;
    if (this.opacity >= 1) { this.renderGroups(options, pass); return; }
    if (this.opacity <= 0) { this.lastTriangles = 0; return; }
    const gl = renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    let c = this.composite;
    if (!c) {
      const target = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType, stencilBuffer: true });
      const material = new THREE.MeshBasicMaterial({ map: target.texture, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
      c = this.composite = { target, scene, material, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
    }
    if (c.target.width !== w || c.target.height !== h) c.target.setSize(w, h);
    this.drawTarget = c.target;
    this.resetState();
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    try { this.renderGroups(options, pass); } finally { this.drawTarget = null; }
    c.material.opacity = this.opacity;
    renderer.resetState();
    renderer.render(c.scene, c.camera);
  }

  /** Режим контуров: грани зданий группы — только в глубину. Возвращает, как вернуть сцену обратно. */
  private filterPass(g: MeshGroup, pass: RenderPass): () => void {
    if (pass === 'all') return () => {};
    DEPTH_ONLY_MATERIAL.clippingPlanes = MATERIAL.clippingPlanes;
    const fills = g.entranceObj?.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && !o.userData.entrancePoint) ?? [];
    const planFills: THREE.Mesh[] = [], tints: THREE.Mesh[] = [], selFills: THREE.Mesh[] = [], cutCaps: THREE.Mesh[] = [];
    if (g === this.groups.get(FOCUS_GROUP)) {
      this.indoorObj?.traverseVisible(o => {
        if (!(o instanceof THREE.Mesh) || o.material instanceof LineMaterial) return;
        // Цветная грань фасада в каркасе не нужна, а в глубину она мерцала бы с оболочкой и заливкой выделения части
        // Чёрная крышка среза стен и колонн — полупрозрачной: видна, как в сплошном стиле, но не закрывает рёбер
        (o.name === 'indoor-facade-tint' ? tints : o.name === 'indoor-cut-cap' ? cutCaps : planFills).push(o);
      });
      // Выделенное помещение в каркасе — полупрозрачной заливкой, как выделенная часть
      this.indoorSelObj?.traverseVisible(o => { if (o instanceof THREE.Mesh && !(o.material instanceof LineMaterial)) selFills.push(o); });
    }
    for (const o of tints) o.visible = false;
    const selSwapped = selFills.map((o) => [o, o.material] as const);
    for (const [o] of selSwapped) o.material = INDOOR_SELECT_WIRE_MATERIAL;
    for (const o of cutCaps) o.material = INDOOR_CUT_CAP_WIRE_MATERIAL;
    const swapped = [g.mesh, g.glass, ...fills, ...planFills].filter((o): o is THREE.Mesh => !!o).map((o) => [o, o.material, o.renderOrder] as const);
    for (const [o] of swapped) { o.material = DEPTH_ONLY_MATERIAL; o.renderOrder = -1000; }
    // Половина прохода: прячем то, что рисует другая половина
    const hidden: THREE.Object3D[] = [];
    if (pass !== 'wire') {
      const depthOnly = new Set<THREE.Object3D>(swapped.map(([o]) => o));
      const isLine = (o: THREE.Object3D) => o instanceof THREE.Line || o instanceof THREE.Points
        || (o as THREE.Mesh).material instanceof LineMaterial;
      g.scene.traverseVisible((o) => {
        if (!(o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points || o instanceof THREE.Sprite)) return;
        const line = isLine(o) || depthOnly.has(o);
        if (line === (pass === 'wire-fills')) hidden.push(o);
      });
      for (const o of hidden) o.visible = false;
    }
    return () => {
      for (const [o, m, order] of swapped) { o.material = m; o.renderOrder = order; }
      for (const [o, m] of selSwapped) o.material = m;
      for (const o of cutCaps) o.material = INDOOR_CUT_CAP_MATERIAL;
      for (const o of [...hidden, ...tints]) o.visible = true;
    };
  }

  /** Режим контуров вкл/выкл. */
  setWireframe(on: boolean) {
    if (on === this.wireframe) return;
    this.wireframe = on;
    // В каркасе скрытое и так пунктиром: подземный контур виден целиком, а не только где перед ним нет граней
    for (const m of [UNDERGROUND_MATERIAL, PALE_OUTLINE_MATERIAL, ...levelBoxEdgeList]) { m.depthTest = !on; m.needsUpdate = true; }
    this.setGraphics({ ...this.graphics, edges: this.userEdges });
    if (this.level) { this.applyLevel(); this.applyIndoorSelection(); }
    this.updateHiddenEdges();
  }

  /** Значки осей сцены режима здания, которые масштабируются под экран каждый кадр. */
  private gizmos = new Set<THREE.Object3D>();

  private trackGizmo(o: THREE.Object3D): THREE.Object3D {
    this.gizmos.add(o);
    return o;
  }

  /** Длина стрелок — px пикселей: метров на пиксель у начала значка — по самой длинной на экране из трёх осей. */
  private windowContours=new Set<THREE.Object3D>();
  private updateWindowContours(){
    const g=this.groups.get(FOCUS_GROUP);if(!g)return;
    for(const line of this.windowContours){
      let root:THREE.Object3D=line;while(root.parent)root=root.parent;
      if(!(root instanceof THREE.Scene)){this.windowContours.delete(line);continue;}
      const {center,normal}=line.userData.windowFace as {center:THREE.Vector2;normal:THREE.Vector2};
      const eye=g.silhouetteEye.value;
      line.visible=(eye.x-center.x)*normal.x+(eye.y-center.y)*normal.y>=0;
    }
  }
  private windowHandles=new Set<THREE.Mesh>();
  private fixedWindowHandle(handle:THREE.Mesh){this.windowHandles.add(handle);return handle;}
  private scaleGizmos() {
    if (!this.gizmos.size&&!this.windowHandles.size) return;
    const project = this.focusProjector();
    if (!project) return;
    const p = new THREE.Vector3();
    for(const handle of this.windowHandles){
      let root:THREE.Object3D=handle;while(root.parent)root=root.parent;
      if(!(root instanceof THREE.Scene)){this.windowHandles.delete(handle);continue;}
      const a=project(handle.position);if(!a)continue;
      let pixels=0;
      for(const axis of [[1,0,0],[0,1,0],[0,0,1]]){const b=project(p.copy(handle.position).add(new THREE.Vector3(...axis)));if(b)pixels=Math.max(pixels,Math.hypot(b[0]-a[0],b[1]-a[1]));}
      if(pixels>1e-6)handle.scale.setScalar(6/(.09*pixels));
    }
    for (const o of this.gizmos) {
      // Значок убрали со сцены (сменился инструмент, вышли из режима здания) — больше не следим
      let root: THREE.Object3D = o;
      while (root.parent) root = root.parent;
      if (!(root instanceof THREE.Scene)) { this.gizmos.delete(o); continue; }
      const { px, origin, arrows } = o.userData.gizmo as { px: number; origin: THREE.Vector3; arrows: THREE.Object3D };
      const a = project(origin);
      if (!a) continue;
      let best = 0;
      for (const d of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        const b = project(p.set(origin.x + d[0], origin.y + d[1], origin.z + d[2]));
        if (b) best = Math.max(best, Math.hypot(b[0] - a[0], b[1] - a[1]));
      }
      if (best > 1e-6) arrows.scale.setScalar(px / best);
    }
  }

  private renderGroups(options: CustomRenderMethodInput, pass: RenderPass = 'all') {
    const renderer = this.renderer!;
    this.lastMain = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]);
    this.scaleGizmos();
    this.updateWindowContours();
    const main = this.drawMain(options);
    let triangles = 0;
    // Окружение — полупрозрачное, поверх здания (прозрачное рисуется после непрозрачного)
    this.syncMapIndoor();
    const ghosts = new Set(this.contextGroups());
    // В сплошном стиле окружение — первым: его грани (только в глубину) закрывают здание за ним;
    // в режиме контуров — после здания, чтобы пунктир скрытых рёбер здания не терялся за соседями
    const order = this.wireframe ? [...this.activeGroups(), ...ghosts] : [...ghosts, ...this.activeGroups()];
    if (this.inZoomRange && !this.focused && this.mapIndoorObj?.built.size) order.push(this.mapIndoorObj.g);
    const active = [...this.activeGroups()];
    const shaded = this.sunShadowMode() === 'volumes' && pass !== 'wire-lines' && this.sunShadowsWanted(active.length) ? this.stencilShadows(active.filter((g) => !g.partial), main) : undefined;
    for (const g of order) {
      // Выбор и камера берут projectionMatrix с глубиной MapLibre — сжатая только на время отрисовки
      const pick = g.camera.projectionMatrix = this.lastMain.clone().multiply(g.model);
      if (this.level && g === this.groups.get(FOCUS_GROUP)) cameraEye(pick, SIDE_EYE.value);
      cameraEye(pick, g.silhouetteEye.value);
      // Окружение в режиме контуров — рёбра вдвое бледнее, чем у здания
      const ghost = ghosts.has(g), edgeOpacity = EDGE_MATERIAL.opacity;
      if (ghost && this.wireframe) EDGE_MATERIAL.opacity = edgeOpacity * GHOST_FADE;
      const silhouette = g.edges?.children[0] as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | undefined;
      if (silhouette) silhouette.material.opacity = EDGE_MATERIAL.opacity;
      g.camera.projectionMatrix = main.clone().multiply(g.model);
      this.resetState();
      const restore = this.filterPass(g, pass);
      const unghost = ghost ? this.ghostGroup(g, pass) : () => {};
      const unlit = shaded?.get(g);
      if (unlit) {
        MATERIAL.polygonOffsetFactor = UNLIT_MATERIAL.polygonOffsetFactor = SHADOW_RECEIVER_DEPTH.polygonOffsetFactor;
        stencilTest(MATERIAL, true, true); stencilTest(THIN_MATERIAL, true, true); stencilTest(UNLIT_MATERIAL, true, false); stencilTest(UNLIT_THIN_MATERIAL, true, false); g.scene.add(unlit);
      }
      const doors = unlit && g.entranceShade;
      const litDoors: THREE.Material[] = [];
      if (doors) {
        for (const child of g.entranceObj!.children) {
          if (!(child instanceof THREE.Mesh)) continue;
          const shade = entranceShades.get(child.material);
          if (!shade) continue;
          shade.clippingPlanes = child.material.clippingPlanes;
          stencilTest(child.material, true, true);
          litDoors.push(child.material);
        }
        g.scene.add(doors);
      }
      try { renderer.render(g.scene, g.camera); } finally {
        if (doors) {
          g.scene.remove(doors);
          for (const material of litDoors) stencilTest(material, false, true);
        }
        unghost(); restore(); EDGE_MATERIAL.opacity = edgeOpacity;
        if (unlit) {
          g.scene.remove(unlit);
          stencilTest(MATERIAL, false, true);
          stencilTest(THIN_MATERIAL, false, true);
          MATERIAL.polygonOffsetFactor = UNLIT_MATERIAL.polygonOffsetFactor = DEPTH_ONLY_MATERIAL.polygonOffsetFactor;
        }
      }
      g.camera.projectionMatrix = pick;
      triangles += renderer.info.render.triangles;
    }
    // Ограждения — в той же глубине, что и здания (честное перекрытие); один раз за кадр
    if (pass !== 'wire-lines' && this.drawExtra) { this.resetState(); triangles += this.drawExtra(renderer, main, this.lastMain, () => this.resetState()); }
    // Деревья — один раз: во второй половине режима контуров они уже нарисованы
    // В сцене наброска на карте (инструменты карты) деревья остаются видны
    if ((!this.focused || this.sketching) && this.treesVisible && pass !== 'wire-lines') {
      const height = renderer.getContext().drawingBufferHeight;
      for (const t of this.trees.values()) {
        t.camera.projectionMatrix = main.clone().multiply(t.model);
        if (!t.prepare(height)) continue;
        this.resetState();
        renderer.render(t.scene, t.camera);
        triangles += renderer.info.render.triangles;
        if (shaded?.size) {
          renderTreesWith(renderer, t.scene, t.camera, TREE_SHADE_MATERIAL);
        }
      }
    }
    if (pass !== 'wire-lines' && this.drawLate) { this.resetState(); triangles += this.drawLate(renderer, main, this.lastMain); }
    if (pass === 'wire-lines') this.lastTriangles += triangles; else this.lastTriangles = triangles;
  }

  /** Группы, которые сейчас рисуются и выбираются. */
  private activeGroups(): MeshGroup[] {
    return this.inZoomRange ? this.sceneGroups() : [];
  }

  private sceneGroups(): MeshGroup[] {
    // Набросок нового здания на карте: карта как есть плюс пустая сцена инструментов поверх
    if (this.sketching) return [...this.groups].map(([, g]) => g);
    if (!this.focused) return [...this.groups].filter(([k]) => k !== FOCUS_GROUP).map(([, g]) => g);
    const g = this.groups.get(FOCUS_GROUP);
    return g ? [g] : [];
  }

  /** Окружение в режиме здания: здания карты рядом с ним — рёбрами без заливки, с привязками; в плане этажа — срезаны на высоте этажа. */
  private context?: Set<string>;
  /** Скрытые окружением объекты здания режима (без соседей со своим планом). */
  private contextBase?: Set<string>;

  /** Группы карты, видимые как окружение. */
  private contextGroups(): MeshGroup[] {
    if (!this.inZoomRange || !this.context || this.sketching) return [];
    const gs = [...this.groups].filter(([k]) => k !== FOCUS_GROUP).map(([, g]) => g);
    if (!gs.length && this.contextIndoor.length && this.contextHost) gs.push(this.contextHost);
    return gs;
  }

  /**
   * Пустая группа для планов соседей, когда тайлов карты в сцене нет (площадь над метро: наземных зданий нет,
   * подземные части скрыты) — иначе их некому рисовать. Начало — у здания режима.
   */
  private contextHost?: MeshGroup;
  private syncContextHost() {
    if (this.contextHost) { this.dropGhost(this.contextHost); this.contextHost = undefined; }
    if (!this.contextIndoor.length) return;
    const f = this.groups.get(FOCUS_GROUP);
    const at = f ? f.origin.toLngLat() : undefined;
    const first = at ? [at.lng, at.lat] as LonLat : this.contextIndoor.flatMap((p) => p.items).find((it) => it.polygons[0]?.outer.length)?.polygons[0].outer[0];
    if (!first) return;
    const g = new MeshGroup(first);
    g.applyLighting(this.graphics);
    this.contextHost = g;
  }

  get contextShown() { return !!this.context; }

  /** Этажи соседей на высоте выбранного этажа: их indoor — бледным планом, как нижние этажи здания. */
  private contextIndoor: ContextPlan[] = [];

  setContextIndoor(plans: ContextPlan[]) {
    // Те же планы (из кеша) — ничего не пересобирать
    if (plans.length === this.contextIndoor.length && plans.every((p, i) => p === this.contextIndoor[i])) return;
    const changedPlans = [...this.contextIndoor, ...plans].filter((p) => !plans.includes(p) || !this.contextIndoor.includes(p));
    const changed = new Set(changedPlans.flatMap((p) => p.members));
    this.contextIndoor = plans;
    if (this.contextBase) {
      const prev = this.context;
      this.context = new Set([...this.contextBase, ...plans.flatMap((p) => p.members)]);
      for (const [k, g] of this.groups) if (k !== FOCUS_GROUP) this.syncContextHidden(g, prev);
      this.mapSnaps = new WeakMap();
    }
    for (const [k, g] of this.groups) if (k !== FOCUS_GROUP && ([...changed].some((m) => g.byKey.has(m)) || changedPlans.some((p) => this.ownsPlan(g, p.members)))) this.dropGhost(g);
    this.syncContextHost();
    this.map?.triggerRepaint();
  }

  /** План соседа рисует первая группа карты, где есть его объект (здание бывает на стыке тайлов). */
  /** Режим карты: indoor без здания (подземные переходы, вестибюли) — его план на уровне земли: входы и спуски. */
  private mapIndoor: ContextPlan[] = [];
  /** Своя сцена планов карты: начало — у первого плана (здания карты бывают не в этом слое — векторные тайлы). */
  private mapIndoorObj?: { g: MeshGroup; obj: THREE.Group; built: Map<ContextPlan, THREE.Group> };

  setMapIndoor(plans: ContextPlan[]) {
    if (plans === this.mapIndoor) return;
    this.mapIndoor = plans;
    this.map?.triggerRepaint();
  }

  /** Планы карты в сцене: собрать новые, убрать ушедшие (остальные — как есть). */
  private syncMapIndoor() {
    const first = this.mapIndoor.flatMap((p) => [...p.items, ...p.escalators.map((e) => ({ polygons: [{ outer: e.line }] }))])
      .find((it) => it.polygons[0]?.outer.length)?.polygons[0].outer[0];
    let c = this.mapIndoorObj;
    // Начало далеко (карту увели за километры) — сцена заново, иначе теряется точность
    if (c && first) { const [x, y] = c.g.toLocal(first); if (Math.hypot(x, y) > 5000) { this.dropMapIndoor(); c = undefined; } }
    if (!this.mapIndoor.length && !c) return;
    if (!c) {
      if (!first) return;
      const g = new MeshGroup([first[0], first[1]]);
      g.applyLighting(this.graphics);
      const obj = new THREE.Group();
      obj.name = 'map-indoor';
      g.scene.add(obj);
      c = this.mapIndoorObj = { g, obj, built: new Map() };
    }
    const keep = new Set(this.mapIndoor);
    for (const [p, grp] of c.built) if (!keep.has(p)) { c.obj.remove(grp); disposeTree(grp); c.built.delete(p); }
    // Сборка порциями (~30 мс за кадр): большая станция не подвешивает жест
    const deadline = performance.now() + 30;
    for (const p of this.mapIndoor) if (!c.built.has(p)) {
      if (performance.now() > deadline) { this.map?.triggerRepaint(); break; }
      const grp = new THREE.Group();
      timed('карта: indoor без здания', () => this.drawContextPlan(grp, c!.g, p), () => `${p.items.length} объектов`);
      c.obj.add(grp);
      c.built.set(p, grp);
    }
  }

  private dropMapIndoor() {
    const c = this.mapIndoorObj;
    if (!c) return;
    disposeTree(c.obj);
    this.mapIndoorObj = undefined;
  }

  private ownsPlan(g: MeshGroup, members: string[]): boolean {
    let first: MeshGroup | undefined;
    for (const [k, x] of this.groups) {
      if (k === FOCUS_GROUP) continue;
      first ??= x;
      if (members.some((m) => x.byKey.has(m))) return x === g;
    }
    // План без здания (indoor вне зданий карты) — у первой группы карты, а без тайлов — у группы-хоста
    return (first ?? this.contextHost) === g;
  }

  /** Идёт план соседа: без связей с планом здания режима (его двери, проёмы, сечение у земли). */
  private contextPlanning = false;
  /** Рисуется нижний этаж соседа (сквозь его второй свет): как бледные этажи здания — без крышек и обводки среза. */
  private contextLower = false;

  /** Плита под этажом соседа: нижние этажи — только сквозь пустоты. */
  private drawContextSlab(root: THREE.Group, g: MeshGroup, plan: ContextPlan) {
    const z = (plan.items[0]?.z ?? 0) - SLAB_THICKNESS / 2, pos: number[] = [];
    for (const poly of plan.slab ?? []) {
      const v2 = (r: LonLat[]) => { const pts = r.map(g.toLocal); if (pts.length > 1 && pts[0][0] === pts.at(-1)![0] && pts[0][1] === pts.at(-1)![1]) pts.pop(); return pts.map(([x, y]) => new THREE.Vector2(x, y)); };
      const contour = v2(poly[0]), hs = poly.slice(1).map(v2);
      if (contour.length < 3) continue;
      const pts = [...contour, ...hs.flat()];
      for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) pos.push(pts[i].x, pts[i].y, z);
    }
    if (pos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, INDOOR_SLAB_MATERIAL);
      mesh.frustumCulled = false;
      root.add(mesh);
    }
  }

  /**
   * Сечение соседа на высоте z по следам его частей (у карты оболочки нет): объединение частей, стоящих сквозь z,
   * в локальных координатах — то же, что sectionAt даёт зданию режима.
   */
  private footprintSection(g: MeshGroup, z: number): ClipMulti | undefined {
    const spans: ClipMulti = [];
    for (const it of g.items) {
      if (strokeOnly(g, it) || thinItem(it)) continue;
      const h = computeHeights(it.tags);
      if ((g.lift?.get(it.feature.key) ?? h.min) > z || h.wallTop <= z) continue;
      for (const p of g.renderFootprints?.get(it.feature.key) ?? it.feature.polygons)
        spans.push([p.outer, ...p.inners].map((r) => { const l = r.map(g.toLocal); return [...l, l[0]]; }) as ClipMulti[number]);
    }
    if (!spans.length) return;
    try { return polygonClipping.union(spans[0] as never, ...(spans.slice(1) as never[])) as ClipMulti; } catch { return spans; }
  }

  /** План соседа в группе карты; состояние плана здания режима (рёбра, стекло, проёмы) не трогаем. */
  private drawContextPlan(root: THREE.Group, tile: MeshGroup, plan: ContextPlan) {
    // Фасады плана — только частей этого соседа, а не всех зданий тайла
    const own = new Set(plan.members);
    const g = Object.create(tile) as MeshGroup;
    g.items = tile.items.filter((it) => own.has(it.feature.key));
    Object.defineProperty(g, 'hidden', { value: new Set<string>() }); // в тайле они скрыты окружением — их заменяет этот план
    const occ = this.indoorEdgeOccluders.length, blk = this.indoorGlassBlockers;
    const strokes = this.indoorStrokes, walls = this.indoorWallPositions, openings = new Map(this.doorOpeningEdges);
    this.contextPlanning = true;
    // Один срез на всех: выше плоскости среза этажа здания всё отсекается — крышки и толстые линии тоже
    const top = Math.min(plan.cut, (this.levelCut ?? Infinity) - 0.005);
    try {
      // Этаж без своих объектов (переход: на земле только спуски) — тела плана нет, остальное есть
      if (plan.items.length) this.drawPlanBody(root, g, plan.items, plan.doors, top, true, undefined, plan.escalators);
      // Нижние этажи соседа, видные сквозь его второй свет
      this.contextLower = true;
      try { for (const b of plan.below ?? []) this.drawPlanBody(root, g, b.items, b.doors, Math.min(b.cut, top), true, undefined, plan.escalators, b.voids); }
      finally { this.contextLower = false; }
      this.drawEscalators(root, g, plan.escalators, false);
      this.drawContextSlab(root, g, plan);
      // Как у здания режима: абрис сечения пунктиром (стены — только из indoor) и нижние этажи коробками — бледнее
      const floor = plan.items[0]?.z ?? 0;
      const section = (z: number) => this.footprintSection(g, z);
      this.drawShellOutline(root, g, top, { bottom: floor, section: section(floor + SLAB_PROBE), items: plan.items });
      this.drawLevelBoxes(root, g, { boxes: plan.boxes ?? [], floor, section });
    }
    catch (e) { console.warn('план соседа', e); }
    finally {
      this.contextPlanning = false;
      this.indoorEdgeOccluders.length = occ;
      this.indoorGlassBlockers = blk; this.indoorStrokes = strokes; this.indoorWallPositions = walls;
      this.doorOpeningEdges.clear(); for (const [k, v] of openings) this.doorOpeningEdges.set(k, v);
    }
  }

  /** Рёбра окружения, если у группы карты своих нет (контуры выключены), и скрытые рёбра в режиме контуров. */
  private ghostCache = new WeakMap<MeshGroup, { mesh?: THREE.Mesh; base?: THREE.Object3D; wire: boolean; cut?: number; floor?: number; edges?: THREE.LineSegments; hidden?: THREE.LineSegments; section?: THREE.Object3D; plan?: boolean }>();

  private ghostParts(g: MeshGroup) {
    const c = this.ghostCache.get(g);
    if (c && c.mesh === g.mesh && c.wire === this.wireframe && c.cut === this.levelCut && c.floor === this.level?.floor && c.base === (g.edges ?? c.edges)) return c;
    if (c) this.dropGhost(g);
    const items = g.items.filter((it) => !g.hidden.has(it.feature.key) && !strokeOnly(g, it));
    let edges: THREE.LineSegments | undefined;
    if (!g.edges && g.mesh) timed('окружение: рёбра', () => {
      edges = edgeLines(items, EDGE_MATERIAL);
      const sil = silhouetteLines(items, EDGE_MATERIAL, g.silhouetteEye);
      if (sil) edges!.add(sil);
    }, () => `${items.length} зданий`);
    const base = g.edges ?? edges;
    let hidden: THREE.LineSegments | undefined;
    if (this.wireframe && base) {
      const geometry = new THREE.BufferGeometry();
      // Видимость рёбер меняет проход режима контуров — собираем, временно показав их
      const shown: THREE.Object3D[] = [];
      base.traverse((o) => { if (!o.visible) { shown.push(o); o.visible = true; } });
      try { geometry.setAttribute('position', new THREE.BufferAttribute(wireframeEdges([base]), 3)); } finally { for (const o of shown) o.visible = false; }
      hidden = new THREE.LineSegments(geometry, GHOST_HIDDEN_MATERIAL);
      hidden.computeLineDistances();
      hidden.renderOrder = 998;
      hidden.frustumCulled = false;
    }
    // План этажа (сплошной стиль): соседи — как нижние этажи здания, бледно: срез стен полосой по контуру,
    // пол на отметке этажа; в режиме контуров — серые линии среза
    let section: THREE.Object3D | undefined;
    const cut = this.levelCut, floor = this.level?.floor;
    if (cut !== undefined) {
      // Соседи со своим indoor — его планом, без условных стен и пола
      const planned = this.wireframe ? new Set<string>() : new Set(this.contextIndoor.flatMap((p) => p.members));
      const crossing = items.filter((it) => { const h = computeHeights(it.tags), base = g.lift?.get(it.feature.key) ?? h.min; return base < cut && h.wallTop > cut && !planned.has(it.feature.key); });
      // Без булевых операций (их на тысяче зданий не дождаться): контуры частей как есть
      const rings: Pt[][][] = crossing.flatMap((it) => it.feature.polygons.map((p) => [p.outer.map(g.toLocal), ...p.inners.map((r) => r.map(g.toLocal))]));
      if (this.wireframe) {
        const pos: number[] = [];
        for (const p of rings) for (const ring of p) for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; pos.push(a[0], a[1], cut, b[0], b[1], cut); }
        if (pos.length) {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
          const lines = new THREE.LineSegments(geometry, GHOST_SECTION_MATERIAL);
          lines.frustumCulled = false;
          lines.renderOrder = 997;
          section = lines;
        }
      }
      const ownPlans = this.wireframe ? [] : this.contextIndoor.filter((p) => this.ownsPlan(g, p.members));
      // Соседи без indoor — как здание режима без разметки: оболочки нет, стены строятся только из indoor. Часть,
      // стоящая ниже среза, — бледная пунктирная коробка (как нижние этажи) от своего низа до верха стен или до среза
      const below = this.wireframe ? [] : items.filter((it) => { const h = computeHeights(it.tags); return (g.lift?.get(it.feature.key) ?? h.min) < cut && !planned.has(it.feature.key); });
      if (!this.wireframe && (below.length || ownPlans.length)) {
        const grp = new THREE.Group();
        // Целиком ниже среза — коробка (как нижний этаж); стоящая сквозь срез — как здание режима без разметки:
        // пунктирный абрис без граней (не закрывает соседей) и заливка пола на отметке этажа
        const boxes = below.flatMap((it) => {
          const h = computeHeights(it.tags), bottom = g.lift?.get(it.feature.key) ?? h.min;
          return h.wallTop <= cut && h.wallTop > bottom + 1e-3 ? [{ bottom, top: h.wallTop, polygons: it.feature.polygons, seen: false, cover: [] }] : [];
        });
        timed('окружение: коробки соседей', () => this.drawLevelBoxes(grp, g, { boxes, floor: Infinity, raw: true }), () => `${boxes.length} частей`);
        const lines: number[] = [], floorPos: number[] = [];
        for (const it of below) {
          const h = computeHeights(it.tags);
          if (h.wallTop <= cut) continue;
          const bottom = Math.max(floor ?? -Infinity, g.lift?.get(it.feature.key) ?? h.min);
          if (cut <= bottom + 1e-3) continue;
          for (const p of it.feature.polygons) {
            const rings = [p.outer, ...p.inners].map((r) => r.map(g.toLocal));
            for (const r of rings) {
              const base = cornersOnly(r);
              if (base.length < 3) continue;
              for (let i = 0; i < base.length; i++) {
                const [x0, y0] = base[i], [x1, y1] = base[(i + 1) % base.length];
                for (const z of [bottom, cut]) lines.push(x0, y0, z, x1, y1, z);
                if (turnAt(base, i) >= UNDERGROUND_POST_TURN) lines.push(x0, y0, bottom, x0, y0, cut);
              }
            }
            const v2 = (r: Pt[]) => { const q = r.slice(); if (q.length > 1 && q[0][0] === q.at(-1)![0] && q[0][1] === q.at(-1)![1]) q.pop(); return q.map(([x, y]) => new THREE.Vector2(x, y)); };
            const contour = v2(rings[0]), hs = rings.slice(1).map(v2);
            if (contour.length < 3) continue;
            const all = [...contour, ...hs.flat()];
            for (const t of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const k of t) floorPos.push(all[k].x, all[k].y, bottom + 0.01);
          }
        }
        if (floorPos.length) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.Float32BufferAttribute(floorPos, 3));
          const mesh = new THREE.Mesh(geo, GHOST_PLAN_FLOOR);
          mesh.frustumCulled = false;
          mesh.raycast = () => {};
          grp.add(mesh);
        }
        if (lines.length) {
          const lg = new THREE.BufferGeometry();
          lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
          const dashed = new THREE.LineSegments(lg, PALE_OUTLINE_MATERIAL);
          dashed.computeLineDistances();
          dashed.renderOrder = 998;
          dashed.frustumCulled = false;
          dashed.raycast = () => {};
          grp.add(dashed);
        }
        for (const p of ownPlans) timed('окружение: план соседа', () => this.drawContextPlan(grp, g, p), () => `${p.items.length} объектов`);
        section = grp;
      }
    }
    const out = { mesh: g.mesh, base, wire: this.wireframe, cut, floor, edges, hidden, section, plan: cut !== undefined && !this.wireframe };
    this.ghostCache.set(g, out);
    return out;
  }

  /** Забыть рёбра окружения группы (пересобрана геометрия — построить заново). */
  private dropGhost(g: MeshGroup) {
    const c = this.ghostCache.get(g);
    if (!c) return;
    this.ghostCache.delete(g);
    // Пересобрать сейчас, пока камера стоит: иначе сборка (рёбра, планы соседей, загрузка в GPU) ляжет на первый
    // кадр следующего жеста — подвисание перед паном или зумом
    this.map?.triggerRepaint();
    if (c.section) { c.section.parent?.remove(c.section); c.section.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); }); }
    for (const o of [c.edges, c.hidden]) if (o) { o.parent?.remove(o); o.geometry.dispose(); for (const ch of o.children) { (ch as THREE.LineSegments).geometry.dispose(); ((ch as THREE.LineSegments).material as THREE.Material).dispose(); } }
  }

  /**
   * Группа карты как окружение: грани — только в глубину (рёбра за ними не видны), рёбра — как есть, в режиме
   * контуров ещё и скрытые пунктиром; выделенный сосед — как любое выделение. Вернуть — как было.
   */
  private ghostGroup(g: MeshGroup, pass: RenderPass): () => void {
    const c = this.ghostParts(g);
    // План этажа: окружение срезано на той же высоте, что и здание
    DEPTH_ONLY_MATERIAL.clippingPlanes = GHOST_HIDDEN_MATERIAL.clippingPlanes = MATERIAL.clippingPlanes;
    const face = DEPTH_ONLY_MATERIAL;
    const edgeColour = EDGE_MATERIAL.color.getHex();
    // План этажа (сплошной стиль): оболочек соседей нет, как и у здания режима, — только их планы и коробки (section)
    // Половина режима контуров с заливками — без линий: их рисует вторая половина
    const added = pass === 'wire-fills' ? [] : (c.plan ? [c.section] : [c.edges, c.hidden, c.section]).filter((o): o is THREE.Object3D => !!o);
    for (const o of added) g.scene.add(o);
    const sil = c.edges?.children[0] as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | undefined;
    if (sil) sil.material.opacity = EDGE_MATERIAL.opacity;
    const keep = new Set<THREE.Object3D>([...(g.edges && !c.plan ? [g.edges] : []), ...added, ...(this.selEdges.get(g) ?? [])]);
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[], number][] = [];
    const hidden: THREE.Object3D[] = [];
    for (const o of g.scene.children) {
      if (!o.visible || keep.has(o)) continue;
      if ((o === g.mesh || o === g.glass) && !c.plan) { const m = o as THREE.Mesh; swapped.push([m, m.material, m.renderOrder]); m.material = face; m.renderOrder = -1000; }
      else if (!(o instanceof THREE.Light) && !(o instanceof THREE.Camera)) hidden.push(o);
    }
    for (const o of hidden) o.visible = false;
    return () => {
      for (const [m, mat, order] of swapped) { m.material = mat; m.renderOrder = order; }
      for (const o of hidden) o.visible = true;
      for (const o of added) g.scene.remove(o);
      EDGE_MATERIAL.color.setHex(edgeColour);
    };
  }

  /** Здание окружения под курсором (только просмотр: инструменты его не видят). */
  /**
   * План этажа с окружением: объект indoor плана соседа или комплекса без здания под курсором (на отметке пола) —
   * линия (стена, лестница) ближе допуска главнее площади; из площадей — самая маленькая.
   */
  pickContextIndoor(point: PointLike): string | undefined {
    if (!this.level || !this.contextIndoor.length || !this.map) return;
    const g = this.groups.get(FOCUS_GROUP) ?? this.contextGroups()[0];
    if (!g) return;
    const [px, py] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    const x = (px / canvas.clientWidth) * 2 - 1, y = 1 - (py / canvas.clientHeight) * 2;
    const inv = g.camera.projectionMatrix.clone().invert();
    const n0 = new THREE.Vector3(x, y, -1).applyMatrix4(inv), f0 = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
    const ray = new THREE.Ray(n0, f0.sub(n0).normalize());
    const q = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -(this.level.floor + 0.05)), new THREE.Vector3());
    if (!q) return;
    const at: Pt = [q.x, q.y], LINE_REACH = 0.4;
    // Объекты стоят выше пола (стены на высоту этажа, лестница поднимается к земле): луч — на высотах от пола до
    // верха; задетое на большей высоте ближе к камере. k — номер высоты (больше — ближе), d — промах по горизонтали
    let top = this.level.cut;
    for (const p of this.contextIndoor) for (const e of p.escalators) top = Math.max(top, e.top);
    const H = Math.max(0.5, top - this.level.floor - 0.1), N = 13;
    const heights = Array.from({ length: N }, (_, i) => this.level!.floor + 0.05 + H * i / (N - 1));
    const rayAt = heights.map((z) => ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3()))
      .map((v, i) => v && { p: [v.x, v.y] as Pt, z: heights[i], k: i }).filter((v): v is { p: Pt; z: number; k: number } => !!v);
    type Hit = { key: string; k: number; d: number };
    let best: Hit | undefined, area: { key: string; a: number } | undefined;
    const offer = (h: Hit) => { if (!best || h.k > best.k || (h.k === best.k && h.d < best.d)) best = h; };
    const wallTop = this.level.cut;
    for (const p of this.contextIndoor) for (const it of p.items) for (const pg of it.polygons) {
      const outer = pg.outer.map(g.toLocal);
      // Стены — и замкнутые (контуром): по расстоянию до сторон, внутрь тонкой стены клик почти не попадает
      if (it.line || it.linearWall || it.kind === 'wall') {
        const closed = !it.line && outer.length > 2;
        for (let i = 0; i + 1 < outer.length + (closed ? 1 : 0); i++) for (const r of rayAt) {
          if (r.z > wallTop + 0.05) continue;
          const d = distToSegment(r.p, outer[i], outer[(i + 1) % outer.length]);
          if (d <= LINE_REACH) offer({ key: it.key, k: r.k, d });
        }
        continue;
      }
      if (!pointInLocalRing(at, outer) || pg.inners.some((r) => pointInLocalRing(at, r.map(g.toLocal)))) continue;
      let a = 0;
      for (let i = 0; i < outer.length; i++) { const u = outer[i], v = outer[(i + 1) % outer.length]; a += u[0] * v[1] - v[0] * u[1]; }
      a = Math.abs(a) / 2;
      if (!area || a < area.a) area = { key: it.key, a };
    }
    // Лестницы и эскалаторы: точка луча на полосе и на высоте марша в этом месте (от низа к верху вдоль линии)
    for (const p of this.contextIndoor) for (const e of p.escalators) {
      const l = e.line.map(g.toLocal);
      const lens = l.slice(1).map((b, i) => Math.hypot(b[0] - l[i][0], b[1] - l[i][1])), total = lens.reduce((x, y) => x + y, 0) || 1;
      const down = e.incline === 'down' || e.incline?.startsWith('-');
      for (const r of rayAt) {
        let run = 0;
        for (let i = 0; i + 1 < l.length; i++) {
          const a = l[i], b = l[i + 1], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey || 1;
          const t = Math.max(0, Math.min(1, ((r.p[0] - a[0]) * ex + (r.p[1] - a[1]) * ey) / l2));
          const d = Math.hypot(r.p[0] - a[0] - t * ex, r.p[1] - a[1] - t * ey);
          const s = (run + t * lens[i]) / total;
          run += lens[i];
          if (d > e.width / 2 + 0.2) continue;
          const z = e.bottom + (e.top - e.bottom) * (down ? 1 - s : s);
          if (Math.abs(z - r.z) <= 0.6) offer({ key: e.key, k: r.k, d: Math.max(0, d - e.width / 2) });
        }
      }
    }
    return best?.key ?? area?.key;
  }

  /**
   * Режим здания (объёмы, без плана этажа) с окружением: этажи indoor без здания рядом (приямок, переход) — бледными
   * пунктирными коробками, как этажи в плане: видно, как из них строится объём.
   */
  private contextBoxes: NonNullable<IndoorLevel['boxes']> = [];
  private contextBoxObj?: THREE.Group;
  setContextBoxes(boxes: NonNullable<IndoorLevel['boxes']>) {
    if (!boxes.length && !this.contextBoxes.length) return;
    this.contextBoxes = boxes;
    this.applyContextBoxes();
  }
  private applyContextBoxes() {
    if (this.contextBoxObj) {
      this.contextBoxObj.parent?.remove(this.contextBoxObj);
      this.contextBoxObj.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
      this.contextBoxObj = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || this.level || !this.contextBoxes.length) { this.map?.triggerRepaint(); return; }
    const grp = new THREE.Group();
    grp.name = 'context-level-boxes';
    try { this.drawLevelBoxes(grp, g, { boxes: this.contextBoxes, floor: Infinity, edgesOnly: true }); } catch (e) { console.warn('коробки этажей окружения', e); }
    g.scene.add(grp);
    this.contextBoxObj = grp;
    this.map?.triggerRepaint();
  }

  pickContext(point: PointLike): string | undefined {
    const groups = this.contextGroups();
    if (!groups.length || !this.map) return;
    const [px, py] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    const x = (px / canvas.clientWidth) * 2 - 1, y = 1 - (py / canvas.clientHeight) * 2;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
    let best: { key: string; depth: number } | undefined;
    const planned = new Set(this.contextIndoor.flatMap((p) => p.members));
    // План этажа: всё выше среза отсечено, пола у оболочки нет — сосед под курсором по следу на отметке пола
    if (this.level) {
      const z = this.level.floor + 0.05;
      let near: { key: string; depth: number } | undefined;
      for (const g of groups) {
        const m = g.camera.projectionMatrix, inv = m.clone().invert();
        const n0 = new THREE.Vector3(x, y, -1).applyMatrix4(inv), f0 = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
        const q = new THREE.Ray(n0, f0.sub(n0).normalize()).intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
        if (!q) continue;
        for (const it of g.items) {
          const key = it.feature.key;
          if ((g.hidden.has(key) && !planned.has(key)) || strokeOnly(g, it) || it.box.isEmpty()) continue;
          if (q.x < it.box.min.x || q.x > it.box.max.x || q.y < it.box.min.y || q.y > it.box.max.y) continue;
          // У соседа с планом на этом этаже — без проверки высоты: подземный этаж под частями от земли (вокзал на -2)
          const h = computeHeights(it.tags), base = g.lift?.get(key) ?? h.min;
          if (!planned.has(key) && (base > z || h.top < z)) continue;
          if (!it.feature.polygons.some((p) => pointInLocalRing([q.x, q.y], p.outer.map(g.toLocal)) && !p.inners.some((r) => pointInLocalRing([q.x, q.y], r.map(g.toLocal))))) continue;
          const depth = q.clone().applyMatrix4(m).z;
          if (!near || depth < near.depth) near = { key, depth };
        }
      }
      if (near) return near.key;
      // План без здания (комплекс): объёмов нет — по его помещениям и площадкам на этом полу
      const g = groups[0];
      const m = g.camera.projectionMatrix, inv = m.clone().invert();
      const n0 = new THREE.Vector3(x, y, -1).applyMatrix4(inv), f0 = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
      const q = new THREE.Ray(n0, f0.sub(n0).normalize()).intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
      if (q) for (const p of this.contextIndoor) {
        if ([...this.groups.values()].some((x) => p.members.some((k) => x.byKey.has(k)))) continue;
        if (p.items.some((it) => !it.line && it.polygons.some((pg) => pointInLocalRing([q.x, q.y], pg.outer.map(g.toLocal))))) return p.members[0];
      }
    }
    for (const g of groups) {
      const m = g.camera.projectionMatrix, inv = m.clone().invert();
      const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv), far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
      const ray = new THREE.Ray(near, far.sub(near).normalize());
      if (!ray.intersectsBox(groupBox(g))) continue;
      for (const it of g.items) {
        // Сосед с планом: его оболочка скрыта, но клик по плану — тоже он
        if ((g.hidden.has(it.feature.key) && !planned.has(it.feature.key)) || !ray.intersectsBox(it.box)) continue;
        const pos = it.positions;
        for (let i = 0; i < pos.length; i += 9) {
          a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
          if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
          if (this.levelCut !== undefined && hit.z > this.levelCut + 1e-3) continue; // выше среза этажа не видно
          const depth = hit.applyMatrix4(m).z;
          if (!best || depth < best.depth) best = { key: it.feature.key, depth };
        }
      }
    }
    return best?.key;
  }

  /** Показать окружение (hide — объекты текущего здания: их копии в тайлах не рисуются) или убрать (undefined). */
  setContext(hide: Iterable<string> | undefined) {
    const prev = this.context;
    this.contextBase = hide ? new Set(hide) : undefined;
    if (!hide) this.contextIndoor = [];
    // Соседи со своим планом: их оболочку заменяет план (стены и фасады рисует он)
    this.context = hide ? new Set([...hide, ...this.contextIndoor.flatMap((p) => p.members)]) : undefined;
    for (const [k, g] of this.groups) if (k !== FOCUS_GROUP) this.syncContextHidden(g, prev);
    this.mapSnaps = new WeakMap();
    this.updateHiddenEdges();
    this.map?.triggerRepaint();
  }

  /** Копии объектов здания в группе карты скрыты, пока показано окружение (прежние — prev — вернуть). */
  private syncContextHidden(g: MeshGroup, prev?: Set<string>) {
    let changed = false;
    for (const k of prev ?? []) if (!this.context?.has(k) && g.byKey.has(k) && !this.viewHidden.has(k) && g.hidden.delete(k)) changed = true;
    for (const k of this.context ?? []) if (g.byKey.has(k) && !g.hidden.has(k)) { g.hidden.add(k); changed = true; }
    if (changed) { this.rebuildGeometry(g); this.map?.triggerRepaint(); }
  }

  /**
   * Режим одного здания: только эти объекты и плоскость земли с сеткой под ними, остальное не рисуется.
   * undefined — выйти. Пока режим включён, правки объектов обновляют и его копию (updateFeature).
   */
  /** Набросок нового здания прямо на карте (сцена инструментов без здания, карта не прячется). */
  private sketching = false;

  /**
   * Начать (center) или закончить (undefined) набросок: пустая сцена режима здания с началом в center и осями
   * по сторонам света — в ней работают инструменты рисования (луч на землю, проекция), а карта видна вся.
   */
  setSketch(center: LonLat | undefined) {
    this.mapSnaps = new WeakMap(); // здания карты могли смениться
    this.setFocus(undefined);
    this.focusLock = undefined;
    if (!center) { this.map?.triggerRepaint(); return; }
    const g = new MeshGroup(center);
    g.footprint = 0;
    this.focusAxes = { origin: [0, 0], x: [1, 0], y: [0, 1], size: [0, 0] };
    this.install(FOCUS_GROUP, g);
    this.focused = this.sketching = true;
  }

  /** frame — рамка сцены [w, s, e, n], когда объёмов нет (план без здания: вестибюль, переход). */
  setFocus(features: Feature3D[] | undefined, flat: Iterable<string> = [], frame?: [number, number, number, number]) {
    this.sketching = false;
    this.moveGuide = undefined;
    this.movingEdges?.geometry.dispose();
    this.movingEdges = undefined;
    this.removeGroup(FOCUS_GROUP);
    this.snaps = undefined;
    this.focused = !!features;
    this.syncFocusWindows(!!features);
    if (!features && this.context) this.setContext(undefined);
    if (!features) { this.level = undefined; this.applyLevel(); } // вне режима здания срезов нет
    if (!features || (!features.length && !frame)) { this.focusAxes = undefined; this.focusLock = undefined; this.map?.triggerRepaint(); return; }
    const box = new THREE.Box2();
    for (const f of features) for (const p of f.polygons) for (const [lng, lat] of p.outer) box.expandByPoint(new THREE.Vector2(lng, lat));
    if (frame) { box.expandByPoint(new THREE.Vector2(frame[0], frame[1])); box.expandByPoint(new THREE.Vector2(frame[2], frame[3])); }
    // Начало сцены, оси и сетка фиксируются при входе в режим и не меняются от правок до выхода
    const lock = this.focusLock;
    const c = lock ? new THREE.Vector2(...lock.center) : box.getCenter(new THREE.Vector2());
    const g = new MeshGroup([c.x, c.y]);
    g.focusScene = true;
    g.setElevation(features.length ? groundFor(features[0]) : ground.at([c.x, c.y]));
    g.footprint = 0; // объекты нулевой высоты — точно на своём уровне: к ним привязываются следующие
    for (const k of flat) g.flat.add(k);
    g.contacts = buildContacts(g, features);
    for (const f of features) if (shouldRender(f)) this.addItem(g, f);
    // Земля: квадрат с запасом вокруг здания, сетка 10 м
    const [x0, y0] = g.toLocal([box.min.x, box.min.y]), [x1, y1] = g.toLocal([box.max.x, box.max.y]);
    const size = lock?.size ?? Math.ceil((Math.max(x1 - x0, y1 - y0) * 3 + 60) / 20) * 20;
    // Земля без заливки — видна только сетка; меш остаётся для попадания курсором
    const groundPlane = new THREE.Mesh(new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    groundPlane.position.z = -0.02;
    const pts: Pt[] = features.length ? features.flatMap((f) => f.polygons.flatMap((p) => p.outer.map(g.toLocal)))
      : [[box.min.x, box.min.y], [box.max.x, box.min.y], [box.max.x, box.max.y], [box.min.x, box.max.y]].map((q) => g.toLocal(q as LonLat));
    this.focusAxes = lock ? lock.axes && { ...lock.axes } : orientedFrame(pts);
    // Начало — снаружи угла bbox, чтобы обозначение не сливалось со стенами
    if (this.focusAxes && !lock) {
      const { origin: o, x, y } = this.focusAxes;
      this.focusAxes.origin = [o[0] - (x[0] + y[0]) * ORIGIN_OFFSET, o[1] - (x[1] + y[1]) * ORIGIN_OFFSET];
    }
    if (!lock) this.focusLock = { center: [c.x, c.y], size, axes: this.focusAxes && { ...this.focusAxes } };
    // Сетка — вдоль осей здания, линии через начало координат (центр сетки в нём, шаг 10 м, размер кратен 20)
    const [ox, oy] = this.focusAxes?.origin ?? [0, 0];
    const gridSize = size + Math.ceil(Math.hypot(ox, oy) * 2 / 20) * 20;
    const grid = new THREE.GridHelper(gridSize, gridSize / GRID_STEP, GRID_COLOUR, GRID_COLOUR);
    grid.rotation.x = Math.PI / 2; // GridHelper лежит в XZ, у нас земля — XY
    const gridFrame = new THREE.Group();
    gridFrame.position.set(ox, oy, -0.01);
    if (this.focusAxes) gridFrame.rotation.z = Math.atan2(this.focusAxes.x[1], this.focusAxes.x[0]);
    gridFrame.add(grid);
    gridFrame.visible = this.gridVisible;
    this.gridFrame = gridFrame;
    g.scene.add(groundPlane, gridFrame);
    if (this.focusAxes) g.scene.add(this.trackGizmo(axesGizmo(this.focusAxes, { px: AXES_PX, occluded: true, faint: true })));
    this.install(FOCUS_GROUP, g);
    this.updateHiddenEdges();
    this.applyLevel();
  }

  /** Срез режима здания (высота, м; выше не рисуется и не выбирается) и indoor-объекты выбранного этажа. */
  private level?: IndoorLevel;
  private indoorObj?: THREE.Group;

  /** Выбрать этаж: cut — высота среза, items — помещения этажа; undefined — всё здание без среза. */
  /** Выбранный indoor-объект этажа: пол залит цветом выделения, скрытые рёбра — пунктиром (как у частей). */
  private indoorSelected: string[] = [];
  private indoorIssueHighlighted: string[] = [];
  /** Уровень проблемы подсвеченного indoor-объекта: цвет как у подсветки проблем частей. */
  private indoorIssueLevels = new Map<string, 'error' | 'warning'>();
  private indoorSelObj?: THREE.Group;
  private roomWallSelection: IndoorItem[] = [];
  private indoorWallPositions: number[] = [];
  /** Толстые линии среза и откосов проёмов выбранного этажа: совпадающие с ними рёбра оболочки не рисуются. */
  private indoorStrokes: Float32Array = new Float32Array();
  private indoorEdgeOccluders: number[] = [];
  private indoorGlassBlockers: number[] = [];
  private escalatorObjects = new Map<string, THREE.Group>();
  /** Точные рёбра вырезанных проёмов, собранные при построении стен текущего этажа. */
  private windowPickSurfaces = new Map<string, number[]>();
  private doorOpeningEdges = new Map<string, Map<string, number[]>>();

  /** Точки дверей этажа (узлы OSM): маркеры на линии основания стены в проёме. */
  private doors: DoorItem[] = [];
  private doorObj?: THREE.Group;
  private indoorSnaps?: { points: SnapPoint[]; edges: SnapEdge[] };
  /** Контуры стен и помещений этажа ниже — опора при разметке (включаются на время инструментов indoor). */
  private belowOutlines = false;
  private belowOutlineObj?: THREE.Object3D;
  private belowOutlinePoints: SnapPoint[] = [];

  /** Привязка только к контуру этажа ниже (вершина его плана, которой нет у объектов этого этажа и здания). */
  belowOnlySnap(s: { key: string; local: THREE.Vector3 }): boolean {
    const at = (q: SnapPoint) => q.p.distanceToSquared(s.local) < 1e-6;
    return this.belowOutlinePoints.some((q) => q.key === s.key && at(q)) && ![...(this.snaps?.points ?? []), ...(this.indoorSnaps?.points ?? [])].some(at);
  }

  /** A floor vertex alone is not a wall junction. Check actual wall boundaries on this level. */
  wallJunctionSnap(s: { local: THREE.Vector3 }): boolean {
    const g=this.groups.get(FOCUS_GROUP), level=this.level;
    if(!g || !level)return false;
    const q:Pt=[s.local.x,s.local.y];
    const on=(polygons:Polygon[],line=false)=>polygons.some(p=>[p.outer,...p.inners].some(r=>{
      const ring=r.map(g.toLocal);
      return ring.slice(0,line?-1:undefined).some((a,i)=>distToSegment(q,a,ring[(i+1)%ring.length])<.02);
    }));
    if(level.items.some(it=>!it.cutOnly && ['room','wall','column'].includes(it.kind) && on(it.polygons,!!it.line)))return true;
    return g.items.some(it=>{
      if(g.hidden.has(it.feature.key) || thinItem(it) || strokeOnly(g,it))return false;
      const h=computeHeights(it.tags);
      return (g.lift?.get(it.feature.key)??h.min)<=level.floor+.02 && h.wallTop>level.floor+.02
        && on(g.renderFootprints.get(it.feature.key)??it.feature.polygons);
    });
  }

  setBelowOutlines(on: boolean) {
    if (on === this.belowOutlines) return;
    this.belowOutlines = on;
    this.indoorSnaps = undefined;
    this.attachBelowOutlines();
    this.map?.triggerRepaint();
  }

  /** Бледные контуры этажа прямо под выбранным — на отметке его пола, видны и сквозь заливку выделения. */
  private attachBelowOutlines() {
    if (this.belowOutlineObj) {
      this.belowOutlineObj.parent?.remove(this.belowOutlineObj);
      (this.belowOutlineObj as THREE.Mesh).geometry.dispose();
      ((this.belowOutlineObj as THREE.Mesh).material as THREE.Material).dispose();
      this.belowOutlineObj = undefined;
    }
    this.belowOutlinePoints = [];
    const g = this.groups.get(FOCUS_GROUP), level = this.level;
    if (!this.belowOutlines || !g || !level || !this.indoorObj) return;
    const z = (b: NonNullable<IndoorLevel['below']>[number]) => b.items[0]?.z ?? -Infinity;
    const below = (level.below ?? []).filter((b) => z(b) < level.floor - 1e-3).sort((a, b) => z(b) - z(a))[0];
    if (!below) return;
    const pos: number[] = [];
    for (const it of below.items) {
      if (it.cutOnly || !(it.line || it.kind === 'room' || it.kind === 'wall' || it.kind === 'column')) continue;
      for (const p of it.polygons) for (const ring of [p.outer, ...p.inners]) {
        const rp = ring.map(g.toLocal);
        for (let i = 0; i < rp.length - (it.line ? 1 : 0); i++) {
          const a = rp[i], b = rp[(i + 1) % rp.length];
          pos.push(a[0], a[1], level.floor, b[0], b[1], level.floor);
        }
        for (const [x, y] of rp) this.belowOutlinePoints.push({ key: it.key, kind: 'vertex', p: new THREE.Vector3(x, y, level.floor) });
      }
    }
    if (!pos.length) return;
    let line: THREE.Object3D;
    if (this.map) {
      const canvas = this.map.getCanvas(), dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const geo = new LineSegmentsGeometry(); geo.setPositions(pos);
      // transparent — в один список с заливкой выделения: renderOrder ставит контуры после неё
      const material = new LineMaterial({ color: BELOW_OUTLINE_COLOUR, linewidth: dpr, depthWrite: false, transparent: true, opacity: BELOW_OUTLINE_OPACITY });
      material.resolution.set(canvas.width, canvas.height);
      // Над полом выбранного этажа (та же отметка) — сдвигом глубины к камере
      material.onBeforeCompile = (shader) => { shader.vertexShader = shader.vertexShader.replace('gl_Position = clip;', 'gl_Position = clip; gl_Position.z -= 2e-6 * gl_Position.w;'); };
      line = new LineSegments2(geo, material);
    } else {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      line = new THREE.LineSegments(geo, INDOOR_PALE_LINE.clone());
    }
    line.name = 'indoor-below-outlines';
    line.frustumCulled = false;
    line.renderOrder = 998; // после заливки выделения помещения (997)
    this.indoorObj.add(line);
    this.belowOutlineObj = line;
  }
  private doorMoveOffsets = new Map<string, THREE.Vector3>();

  private doorAt(d: { key: string; at: LonLat }): LonLat {
    if (this.doorPreview?.key === d.key) return this.doorPreview.at;
    const offset = this.doorMoveOffsets.get(d.key), g = this.groups.get(FOCUS_GROUP);
    if (!offset || !g) return d.at;
    const [x, y] = g.toLocal(d.at);
    return this.focusToLngLat(x + offset.x, y + offset.y) ?? d.at;
  }

  doorAnchor(key: string): THREE.Vector3 | undefined {
    const d = this.doors.find(d => d.key === key) ?? this.level?.windows?.find(w => w.key === key), g = this.groups.get(FOCUS_GROUP);
    if (!d || !g) return;
    const [x, y] = g.toLocal(this.doorAt(d));
    return new THREE.Vector3(x, y, d.z);
  }
  /** Перетаскиваемая дверь — её маркер в этой точке. */
  private doorPreview?: { key: string; at: LonLat };

  setDoors(doors: DoorItem[]) {
    this.doors = doors;
    this.applyDoors();
  }

  /** Предпросмотр перетаскивания двери (undefined — убрать): маркер и проём в стене — в новой точке. */
  previewDoor(p: { key: string; at: LonLat } | undefined) {
    this.doorPreview = p;
    this.applyDoors();
    // Проём — пересборкой плана этажа, не чаще кадра
    if (!this.doorFrame) this.doorFrame = requestAnimationFrame(() => { this.doorFrame = 0; this.applyLevel(); this.applyIndoorSelection(); });
    this.map?.triggerRepaint();
  }
  private doorFrame = 0;

  /** Проёмы этажа с перетаскиваемой дверью на её новом месте. */
  private previewDoors(doors: LonLat[]): LonLat[] {
    const p = this.doorPreview;
    const from = p && this.doors.find((d) => d.key === p.key)?.at;
    return doors.map(at => {
      if (p && from && Math.abs(at[0] - from[0]) < 1e-10 && Math.abs(at[1] - from[1]) < 1e-10) return p.at;
      const door = this.doors.find(d => Math.abs(at[0] - d.at[0]) < 1e-10 && Math.abs(at[1] - d.at[1]) < 1e-10);
      return door ? this.doorAt(door) : at;
    });
  }

  private applyDoors() {
    return timed('двери: модели', () => this.applyDoorsImpl());
  }

  private applyDoorsImpl() {
    if (this.doorObj) {
      this.doorObj.parent?.remove(this.doorObj);
      this.doorObj.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
      this.doorObj = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.level) return;
    const root = new THREE.Group();
    const visible = [
      ...this.doors.map(d => ({ d, pale: false, items: this.level!.items, cut: this.level!.cut })),
      ...(this.level.below ?? []).flatMap(b => (b.doorModels ?? []).map(d => ({ d, pale: true, items: b.items, cut: b.cut }))),
    ];
    // Рёбра стен, помещений и фасада в локальных координатах — один раз на список, а не на каждую дверь
    const shell = g.items.map((it) => it.feature);
    const segsOf = new Map<readonly IndoorItem[], [Pt, Pt][]>();
    const segments = (items: readonly IndoorItem[]) => {
      let segs = segsOf.get(items);
      if (!segs) {
        segs = [];
        for (const item of [...items, ...shell]) for (const polygon of item.polygons) for (const ring of [polygon.outer, ...polygon.inners]) {
          const loc = ring.map(g.toLocal);
          for (let i = 1; i < loc.length; i++) segs.push([loc[i - 1], loc[i]]);
        }
        segsOf.set(items, segs);
      }
      return segs;
    };
    for (const { d, pale, items, cut } of visible) {
      const at = this.doorAt(d);
      const [x, y] = g.toLocal(at);
      const sel = this.indoorSelected.includes(d.key) || this.indoorIssueHighlighted.includes(d.key);
      // Направление ближайшей стены (включая границы помещений и фасад: вход на здании без indoor-стен)
      let nearest = Infinity, angle = 0;
      {
        for (const [a, b] of segments(items)) {
          const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
          if (!length2) continue;
          const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length2));
          const distance = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
          if (distance < nearest) { nearest = distance; angle = Math.atan2(dy, dx); }
        }
      }
      const diameter = revolvingDoorDiameter(d.tags);
      if (diameter !== undefined) {
        const model = revolvingDoorModel(diameter, Math.max(0.1, Math.min(DOOR_HEIGHT, cut - d.z)), !pale && sel, pale);
        model.userData.doorKey = d.key;
        model.userData.pale = pale;
        model.position.set(x, y, d.z + 0.04);
        model.rotation.z = angle;
        root.add(model);
      }
      if (pale) {
        if(diameter===undefined){
          const half=(tagWidth(d.tags)??DOOR_WIDTH)/2, height=doorHeight(d.tags), tx=Math.cos(angle),ty=Math.sin(angle);
          const positions:number[]=[];
          // Both sides of the actual wall, without projecting the door onto a
          // different building facade or deriving its height from building tags.
          for(const side of [-.03,.03]){
            const ox=x-ty*side,oy=y+tx*side;
            const a=[ox-tx*half,oy-ty*half],b=[ox+tx*half,oy+ty*half],z0=d.z,z1=Math.min(cut,d.z+height);
            positions.push(a[0],a[1],z0,a[0],a[1],z1,a[0],a[1],z1,b[0],b[1],z1,b[0],b[1],z1,b[0],b[1],z0);
          }
          const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
          const line=new THREE.LineSegments(geo,UNDERGROUND_MATERIAL);line.computeLineDistances();line.userData.doorKey=d.key;line.frustumCulled=false;root.add(line);
        }
        continue;
      }
      if (diameter === undefined) {
        // Порог поперёк проёма: заметная отметка двери на плане сверху
        const sill = new THREE.Mesh(new THREE.PlaneGeometry(tagWidth(d.tags), 0.3), sel ? DOOR_SELECTED_MATERIAL : DOOR_SILL_MATERIAL);
        sill.userData.doorKey = d.key;
        sill.position.set(x, y, d.z + 0.03);
        sill.rotation.z = angle;
        sill.renderOrder = 4;
        sill.frustumCulled = false;
        root.add(sill);
      }
      const dot = new THREE.Mesh(DOOR_GEO, DOOR_MATERIAL);
      dot.userData.doorKey = d.key;
      dot.position.set(x, y, d.z + 0.04);
      dot.renderOrder = 5;
      dot.frustumCulled = false;
      root.add(dot);
      if (sel) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 8, 24), DOOR_SELECTED_MATERIAL);
        ring.userData.doorKey = d.key;
        ring.position.set(x, y, d.z + 0.08);
        ring.renderOrder = 6;
        ring.frustumCulled = false;
        root.add(ring);
        const axisGeometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x, y, d.z + 0.08),
          new THREE.Vector3(x, y, Math.min(cut, d.z + doorHeight(d.tags))),
        ]);
        const axis = new THREE.LineSegments(axisGeometry, DOOR_AXIS_MATERIAL);
        axis.userData.doorKey = d.key;
        axis.computeLineDistances();
        axis.renderOrder = 1000;
        axis.frustumCulled = false;
        root.add(axis);
      }
    }
    for(const w of this.level.windows??[]){
      const [x,y]=g.toLocal(this.doorAt(w));
      const sel=this.indoorSelected.includes(w.key)||this.indoorIssueHighlighted.includes(w.key);
      let angle=0,nearest=Infinity;
      const front=w.polygon?.slice(0,2).map(g.toLocal);
      if(front?.length===2)angle=Math.atan2(front[1][1]-front[0][1],front[1][0]-front[0][0]);
      else for(const [a,b] of segments(this.level.items)){
        const dx=b[0]-a[0],dy=b[1]-a[1],l2=dx*dx+dy*dy;if(l2<1e-8)continue;
        const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/l2));
        const d=Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy);if(d<nearest){nearest=d;angle=Math.atan2(dy,dx);}
      }
      const back=w.polygon?.slice(2,4).map(g.toLocal);
      const cx=front?.length===2&&back?.length===2?(front[0][0]+front[1][0]+back[0][0]+back[1][0])/4:x;
      const cy=front?.length===2&&back?.length===2?(front[0][1]+front[1][1]+back[0][1]+back[1][1])/4:y;
      const depth=front?.length===2&&back?.length===2?Math.abs(((back[0][0]+back[1][0]-front[0][0]-front[1][0])/2)*-Math.sin(angle)+((back[0][1]+back[1][1]-front[0][1]-front[1][1])/2)*Math.cos(angle)):0;
      const sill=new THREE.Mesh(new THREE.PlaneGeometry(w.size.width,depth+.3),sel?WINDOW_SELECTED_MATERIAL:WINDOW_SILL_MATERIAL);
      sill.name='indoor-window-floor-marker';sill.userData.doorKey=w.key;sill.position.set(cx,cy,w.z+.03);sill.rotation.z=angle;sill.renderOrder=999;sill.frustumCulled=false;root.add(sill);
      if(sel){
        const hidden=new THREE.Mesh(sill.geometry.clone(),WINDOW_HIDDEN_MATERIAL);hidden.name='indoor-window-floor-hidden';hidden.userData.doorKey=w.key;hidden.position.copy(sill.position);hidden.rotation.copy(sill.rotation);hidden.renderOrder=999;root.add(hidden);
        if(this.indoorSelected.length===1){const place=this.planWindowPlace(Number(w.key.split('/')[1]));if(place)for(const [kind,v] of windowHandlePoints(place)){const handle=this.fixedWindowHandle(new THREE.Mesh(WINDOW_HANDLE_GEO,WINDOW_HANDLE_MATERIAL));handle.name=`indoor-window-handle-${kind}`;handle.position.copy(v);handle.renderOrder=1001;handle.frustumCulled=false;root.add(handle);}}
        const dot=new THREE.Mesh(DOOR_GEO,WINDOW_POINT_MATERIAL);dot.name='indoor-window-insertion';dot.userData.doorKey=w.key;dot.position.set(x,y,w.z+.04);dot.renderOrder=1000;root.add(dot);
        const axisGeometry=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x,y,w.z+.04),new THREE.Vector3(x,y,w.z+w.size.breast+w.size.height)]);
        const axis=new THREE.LineSegments(axisGeometry,DOOR_AXIS_MATERIAL);axis.name='indoor-window-axis';axis.userData.doorKey=w.key;axis.computeLineDistances();axis.renderOrder=1000;root.add(axis);
      }
    }
    for (const child of root.children) {
      const offset = this.doorMoveOffsets.get(child.userData.doorKey);
      child.userData.doorBasePosition = child.position.clone().sub(offset ?? new THREE.Vector3());
    }
    this.doorObj = root;
    g.scene.add(root);
  }

  /** Дверь под курсором: ближайший маркер не дальше DOOR_PICK_PX. */
  pickDoor(point: [number, number]): string | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.map || !this.lastMain || !this.level) return;
    const ray=this.focusRay(point);
    if(ray){
      let hit: {key:string;distance:number}|undefined;
      const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),at=new THREE.Vector3();
      for(const [key,faces] of this.windowPickSurfaces)for(let i=0;i<faces.length;i+=9){
        a.fromArray(faces,i);b.fromArray(faces,i+3);c.fromArray(faces,i+6);
        if(ray.intersectTriangle(a,b,c,false,at)){
          const distance=at.distanceToSquared(ray.origin);if(!hit||distance<hit.distance)hit={key,distance};
        }
      }
      if(hit)return hit.key;
    }
    const m = this.lastMain.clone().multiply(g.model);
    const canvas = this.map.getCanvas();
    let best: { key: string; d: number } | undefined;
    for (const door of [...this.doors, ...(this.level.windows ?? []).map(w => ({key:w.key,at:w.at,z:w.z}))]) {
      const [x, y] = g.toLocal(door.at);
      const v = new THREE.Vector4(x, y, door.z + 0.04, 1).applyMatrix4(m);
      if (v.w <= 0) continue;
      const px = (v.x / v.w + 1) / 2 * canvas.clientWidth, py = (1 - v.y / v.w) / 2 * canvas.clientHeight;
      const d = Math.hypot(px - point[0], py - point[1]);
      if (d <= DOOR_PICK_PX && (!best || d < best.d)) best = { key: door.key, d };
    }
    return best?.key;
  }

  /** lon/lat → локальные метры здания режима. */
  focusFromLngLat(at: LonLat): Pt | undefined {
    return this.groups.get(FOCUS_GROUP)?.toLocal(at);
  }

  setIndoorSelection(keys: string[]) {
    this.indoorSelected = keys;
    this.applyDoors();
    this.applyIndoorSelection();
    this.map?.triggerRepaint();
  }

  /** Выбранный кусок неразмеченной площади этажа (ещё не объект OSM) — подсвечивается как выделенное помещение. */
  private freeArea?: IndoorItem;
  setFreeArea(item: IndoorItem | undefined) {
    this.freeArea = item;
    this.applyIndoorSelection();
    this.map?.triggerRepaint();
  }

  setRoomWallSelection(items: IndoorItem[]) {
    this.roomWallSelection = items;
    this.applyIndoorSelection();
    this.map?.triggerRepaint();
  }

  setIndoorIssueHighlight(levels: Map<string, 'error' | 'warning'>) {
    const keys = [...levels.keys()];
    if (keys.length === this.indoorIssueHighlighted.length && keys.every((key) => this.indoorIssueLevels.get(key) === levels.get(key))) return;
    this.indoorIssueHighlighted = keys;
    this.indoorIssueLevels = levels;
    this.applyDoors();
    this.applyIndoorSelection();
    this.map?.triggerRepaint();
  }

  private applyIndoorSelection() {
    return timed('этажи: подсветка indoor', () => this.applyIndoorSelectionImpl());
  }

  private applyIndoorSelectionImpl() {
    if (this.indoorSelObj) {
      this.indoorSelObj.parent?.remove(this.indoorSelObj);
      this.indoorSelObj.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof LineSegments2) o.geometry.dispose();
        if (o instanceof LineSegments2 || (o instanceof THREE.Line && o.material instanceof THREE.LineDashedMaterial)) (o.material as THREE.Material).dispose();
        if (o instanceof THREE.Mesh && o.userData.rasterFloor) (o.material as THREE.Material).dispose();
      });
      this.indoorSelObj = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    const keys = new Set([...this.indoorSelected, ...this.indoorIssueHighlighted]);
    for (const [key, group] of this.escalatorObjects) group.traverse((o) => {
      if (!o.userData.escalatorMaterial) return;
      if (o instanceof THREE.Mesh && !(o instanceof Line2)) o.material = keys.has(key) ? ESCALATOR_SELECTED : o.userData.escalatorMaterial;
      else if (o instanceof Line2) o.material = keys.has(key) ? ESCALATOR_SELECTED_HANDRAIL : o.userData.escalatorMaterial;
    });
    const items = [...this.level?.items ?? [], ...this.level?.highlights ?? [], ...this.level?.outlines ?? []].filter((i) => keys.has(i.key));
    if (this.level && this.wireframe) for (const b of this.level.below ?? []) items.push(...b.items.filter(it => keys.has(it.key) && !items.some(other=>other.key===it.key)));
    if (this.level) items.push(...this.roomWallSelection, ...(this.freeArea ? [this.freeArea] : []));
    // Выбранный объект плана окружения (сосед, indoor без здания) — подсветка как у своего
    if (this.level) for (const p of this.contextIndoor) for (const it of p.items) if (keys.has(it.key) && !items.some((o) => o.key === it.key)) items.push(it);
    const tracks = (this.level?.tracks ?? []).filter((t) => keys.has(t.key));
    if (!g || (!items.length && !tracks.length && ![...keys].some((key) => this.doorOpeningEdges.has(key)))) return;
    const root = new THREE.Group();
    this.indoorSelObj = root;
    g.scene.add(root);
    // Выбранный путь: рельсы — синим пунктиром, ось (геометрия объекта) — сплошной синей
    for (const t of tracks) {
      for (const points of trackRails(g, t, 0.03)) {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 0.35, gapSize: 0.2, depthTest: false }));
        line.computeLineDistances(); line.renderOrder = 1000; root.add(line);
      }
      const canvas = this.map!.getCanvas(), dpr = canvas.width / canvas.clientWidth;
      for (const p of t.axis ?? t.polygons) {
        const pts = p.outer.map((q) => g.toLocal(q));
        if (pts.length < 2) continue;
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pts.slice(1).flatMap(([x, y], i) => [pts[i][0], pts[i][1], t.z + 0.03, x, y, t.z + 0.03]));
        const material = new LineMaterial({ color: 0x2563eb, linewidth: 2.5 * dpr, depthTest: false, depthWrite: false });
        material.resolution.set(canvas.width, canvas.height);
        const line = new LineSegments2(geo, material);
        line.renderOrder = 1001; line.frustumCulled = false; root.add(line);
      }
    }
    for (const it of items) {
      const from = root.children.length;
      this.addIndoorHighlight(root, g, it);
      // Только проблема (не выделение) — цветом проблем, а не выделения
      const level = this.indoorSelected.includes(it.key) ? undefined : this.indoorIssueLevels.get(it.key);
      if (level) for (const o of root.children.slice(from)) o.traverse((x) => {
        if (x instanceof LineSegments2 || x instanceof Line2) (x.material as LineMaterial).color.setHex(ISSUE_COLOUR[level]);
        else if (x instanceof THREE.Mesh) x.material = INDOOR_ISSUE_MATERIAL[level];
        else if (x instanceof THREE.LineSegments) x.material = new THREE.LineBasicMaterial({ color: ISSUE_COLOUR[level] });
      });
    }
    for (const key of keys) {
      const raw = [...(this.doorOpeningEdges.get(key)?.values() ?? [])].flat();
      const verticals = new Map<string, number>();
      const verticalKey = (i: number) => Math.hypot(raw[i] - raw[i+3], raw[i+1] - raw[i+4]) < 1e-5
        ? [raw[i], raw[i+1], Math.min(raw[i+2], raw[i+5]), Math.max(raw[i+2], raw[i+5])].map(v => v.toFixed(3)).join(',') : undefined;
      for (let i = 0; i < raw.length; i += 6) {
        const k = verticalKey(i);
        if (k) verticals.set(k, (verticals.get(k) ?? 0) + 1);
      }
      const edges: number[] = [];
      for (let i = 0; i < raw.length; i += 6) {
        const k = verticalKey(i);
        if (!k || verticals.get(k) === 1) edges.push(...raw.slice(i, i+6));
      }
      if (!edges.length) continue;
      const canvas = this.map!.getCanvas();
      const dpr = canvas.width / canvas.clientWidth;
      const geo = new LineSegmentsGeometry();
      geo.setPositions(edges);
      const material = new LineMaterial({ color: 0x2563eb, linewidth: 3 * dpr, depthTest: !!this.level?.windows?.some(w=>w.key===key), depthWrite: false });
      material.resolution.set(canvas.width, canvas.height);
      const line = new LineSegments2(geo, material);
      if(this.level?.windows?.some(w=>w.key===key)){
        const dashed=new LineMaterial({color:0x2563eb,linewidth:dpr,dashed:true,dashSize:.12,gapSize:.08,depthFunc:THREE.GreaterDepth,depthWrite:false});
        dashed.resolution.set(canvas.width,canvas.height);
        const hidden=new LineSegments2(geo,dashed);hidden.name='indoor-window-hidden-edges';hidden.userData.doorKey=key;hidden.position.copy(this.doorMoveOffsets.get(key)??new THREE.Vector3());hidden.computeLineDistances();hidden.renderOrder=1000;root.add(hidden);
      }
      line.userData.doorKey = key;
      line.position.copy(this.doorMoveOffsets.get(key) ?? new THREE.Vector3());
      line.renderOrder = 1000;
      line.frustumCulled = false;
      root.add(line);
    }
  }

  /** Shared opening geometry for wall rendering and selection overlays. */
  private planWindowsLocal(g:MeshGroup,floor:number):LocalWindow[]{
    const sources=this.contextPlanning?[]:[this.level,...(this.level?.below??[])];
    return sources.flatMap(level => level?.windows ?? []).filter(w => Math.abs(w.z-floor)<0.01).map(w => ({
      key:w.key, at:g.toLocal(w.at), z:this.entrancePreview?.id===Number(w.key.split('/')[1])?this.entrancePreview.place.z:w.z+w.size.breast, width:this.entrancePreview?.id===Number(w.key.split('/')[1])?this.entrancePreview.place.width??w.size.width:w.size.width, height:this.entrancePreview?.id===Number(w.key.split('/')[1])?this.entrancePreview.place.window?.height??w.size.height:w.size.height,
      tags:w.tags, polygon:w.polygon?.map(g.toLocal), outline:this.entrancePreview?.id===Number(w.key.split('/')[1])?this.entrancePreview.place.window?.outline:windowOutline(w.tags,w.size.width,w.size.height),
    }));
  }

  /** Подсветка одного выбранного indoor-объекта: пол с контуром или (стена, колонна) вертикальные грани. */
  private addIndoorHighlight(root: THREE.Group, g: MeshGroup, it: IndoorItem) {
    // Стена и колонна — их вертикальные грани от пола до среза
    if (it.kind === 'wall' || it.kind === 'column') {
      const top = wallTopOf(it, this.levelCut ?? this.level!.cut);
      const shell = g === this.groups.get(FOCUS_GROUP) ? planShell(g) : undefined;
      const faces: number[] = [], edges: number[] = [];
      const windows=this.planWindowsLocal(g,it.z);
      // Проёмы этого этажа: те же, что вырезаны в самой стене
      const openings = it.railing && !tallGlass(it) && !it.fence ? [] : [...(this.level!.doors ?? []).map((at) => {
        const [x, y] = g.toLocal(at);
        const door = this.doors.find((d) => Math.abs(d.z - it.z) < 0.1 && Math.hypot(...g.toLocal(this.doorAt(d)).map((v, i) => v - [x, y][i])) < 0.01);
        return { x, y, diameter: revolvingDoorDiameter(door?.tags), width: tagWidth(door?.tags ?? {}) };
      }), ...(this.level!.doorCuts ?? []).map((c) => { const [x, y] = g.toLocal(c.at); return { x, y, diameter: undefined, width: c.width }; })];
      for (const p of it.polygons) for (const ring of it.line ? [p.outer] : [p.outer, ...p.inners]) {
        const footprint = it.counter ? this.counterFootprint(g, it, ring.map(g.toLocal), this.level!.items) : undefined;
        const rp = footprint ?? ring.map(g.toLocal);
        if (footprint) {
          // Замкнутый прилавок — кольцо с дырой
          const k = isClosedCounterRing(footprint) ? closedCounterSplit(footprint) : footprint.length;
          const outer = footprint.slice(0, k), hole = k < footprint.length ? footprint.slice(k + 1) : undefined, all = [...outer, ...(hole ?? [])];
          for (const t of THREE.ShapeUtils.triangulateShape(outer.map((q) => new THREE.Vector2(...q)), hole ? [hole.map((q) => new THREE.Vector2(...q))] : [])) for (const i of t) faces.push(...all[i], top);
        }
        const closed = !it.line || (rp.length > 2 && Math.hypot(rp[0][0] - rp.at(-1)![0], rp[0][1] - rp.at(-1)![1]) < 1e-3);
        if (closed && rp.length > 1 && Math.hypot(rp[0][0] - rp.at(-1)![0], rp[0][1] - rp.at(-1)![1]) < 1e-3) rp.pop();
        const n = closed ? rp.length : rp.length - 1;
        const highlightOffsets=wallHighlightOffsets(rp,closed,HIGHLIGHT_LIFT);
        for (let i = 0; i < n; i++) {
          const [ax, ay] = rp[i], [bx, by] = rp[(i + 1) % rp.length];
          const len = Math.hypot(bx - ax, by - ay);
          const gaps: [number, number][] = [];
          for (const door of openings) {
            if (len < 1e-6) break;
            const dx = (bx - ax) / len, dy = (by - ay) / len;
            const half = doorOpeningHalfWidth((door.x - ax) * dy - (door.y - ay) * dx, door.diameter, door.width ?? DOOR_WIDTH, DOOR_SNAP);
            const t = (door.x - ax) * dx + (door.y - ay) * dy;
            if (half && t + half > 0 && t - half < len) gaps.push([Math.max(0, t - half) / len, Math.min(len, t + half) / len]);
          }
          gaps.sort((p, q) => p[0] - q[0]);
          const x = (t: number) => ax + (bx - ax) * t, y = (t: number) => ay + (by - ay) * t;
          // Верх — как у самой стены: по оболочке здания (скаты крыш), не выше среза
          const part = (lo: number, hi: number, z0: number, z1: number) => {
            if (hi - lo < 1e-6 || z1 - z0 < 1e-6) return;
            // Две копии по обе стороны стены на HIGHLIGHT_LIFT: грани стены и фасада лежат в той же плоскости с
            // точностью до миллиметров, и сдвига глубины не хватало — подсветка мерцала полосами. Копия со стороны
            // камеры теперь всегда перед гранью, задняя — за стеной
            for (const [t0, t1, za, zb] of shellPieces(shell, x(lo), y(lo), x(hi), y(hi), z0, z1)) {
              const u0 = lo + (hi - lo) * t0, u1 = lo + (hi - lo) * t1;
              for (const k of [1, -1]) {
                const a=highlightOffsets[i],b=highlightOffsets[(i+1)%rp.length];
                const offset=(t:number):Pt=>[(a[0]+(b[0]-a[0])*t)*k,(a[1]+(b[1]-a[1])*t)*k];
                const [ox,oy]=offset(u0),[px,py]=offset(u1);
                const face=[x(u0) + ox, y(u0) + oy, z0, x(u1) + px, y(u1) + py, z0, x(u1) + px, y(u1) + py, zb, x(u0) + ox, y(u0) + oy, z0, x(u1) + px, y(u1) + py, zb, x(u0) + ox, y(u0) + oy, za];
                faces.push(...cutIndoorWindows(face,windows,[x(u0)+ox,y(u0)+oy],[x(u1)+px,y(u1)+py]));
              }
            }
          };
          let from = 0;
          for (const [lo, hi] of gaps) {
            part(from, lo, it.z, top);
            part(Math.max(from, lo), hi, Math.min(top, it.z + DOOR_HEIGHT), top); // перемычка над дверью
            if (lo > from) edges.push(x(from), y(from), it.z, x(lo), y(lo), it.z);
            from = Math.max(from, hi);
          }
          part(from, 1, it.z, top);
          if (from < 1) edges.push(x(from), y(from), it.z, bx, by, it.z);
        }
      }
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.Float32BufferAttribute(faces, 3));
      const mesh = new THREE.Mesh(fg, INDOOR_SELECT_MATERIAL);
      mesh.renderOrder = 997;
      mesh.frustumCulled = false;
      root.add(mesh);
      this.addIndoorPerimeter(root, edges);
      return;
    }
    if (it.line) return;
    // На отметке пола, как сам пол: заливку поднимает сдвиг глубины материала, контур — сдвиг в шейдере
    const z = it.z;
    const lines: number[] = [];
    for (const p of it.polygons) {
      const v2 = (r: LonLat[]) => r.map((c) => new THREE.Vector2(...g.toLocal(c)));
      const shape = new THREE.Shape(v2(p.outer));
      for (const h of p.inners) shape.holes.push(new THREE.Path(v2(h)));
      const tint = this.level && ['level', 'area', 'room', 'corridor'].includes(it.kind)
        ? rasterFloorMaterial(INDOOR_SELECT_MATERIAL, () => this.underlays.floorImages(g.model, z), true) : undefined;
      const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), tint?.material ?? INDOOR_SELECT_MATERIAL);
      if (tint) { fill.onBeforeRender = tint.update; fill.userData.rasterFloor = true; }
      fill.position.z = z;
      // Заливка не пишет глубину для контура, поэтому рисуем её после обычного пола.
      fill.renderOrder = 997;
      fill.frustumCulled = false;
      root.add(fill);
      for (const r of [p.outer, ...p.inners]) {
        const rp = r.map(g.toLocal);
        for (let i = 0; i < rp.length; i++) {
          const a = rp[i], b = rp[(i + 1) % rp.length];
          lines.push(a[0], a[1], z, b[0], b[1], z);
        }
      }
    }
    this.addIndoorPerimeter(root, lines);
  }

  /** Торец прилавка лежит на стороне соседней стены. */
  private counterEndOnWall(a: Pt, b: Pt, g: MeshGroup, it: IndoorItem, items: IndoorItem[]): boolean {
    // Площадь (indoor=area) стен не рисует: торец у её стороны — свой, залитый
    const near = (p: Pt) => this.counterEnds(g, it, items.filter((o) => o.kind !== 'area')).some(([c, d]) => {
      const ex = d[0] - c[0], ey = d[1] - c[1], len = Math.hypot(ex, ey), t = ((p[0] - c[0]) * ex + (p[1] - c[1]) * ey) / (len * len || 1);
      return len > 1e-6 && t > -0.02 && t < 1.02 && Math.abs((p[0] - c[0]) * ey - (p[1] - c[1]) * ex) / len < 0.05;
    });
    return near(a) && near(b);
  }

  /** След прилавка с подрезкой торцов по стенам и помещениям этажа, к которым он примыкает. */
  private counterFootprint(g: MeshGroup, it: IndoorItem, line: Pt[], items: IndoorItem[]): Pt[] {
    return counterRing(line, undefined, this.counterEnds(g, it, items));
  }

  /** Стороны стен и помещений этажа: к ним может примыкать прилавок. */
  private counterEnds(g: MeshGroup, it: IndoorItem, items: IndoorItem[]): [Pt, Pt][] {
    const ends: [Pt, Pt][] = [];
    for (const other of items) {
      if (other.key === it.key || other.counter || !['wall', 'room', 'area', 'corridor'].includes(other.kind)) continue;
      for (const p of other.polygons) for (const r of other.line ? [p.outer] : [p.outer, ...p.inners]) {
        const rp = r.map(g.toLocal);
        for (let i = 0; i < (other.line ? rp.length - 1 : rp.length); i++) ends.push([rp[i], rp[(i + 1) % rp.length]]);
      }
    }
    return ends;
  }

  /** Нижний контур: 2 экранных пикселя, скрытые участки — пунктиром. */
  private addIndoorPerimeter(root: THREE.Group, positions: number[], widthPx = 2) {
    const canvas = this.map?.getCanvas();
    const width = canvas?.width ?? 1, height = canvas?.height ?? 1;
    const dpr = width / Math.max(1, canvas?.clientWidth ?? 1);
    for (const hidden of [true, false]) {
      const geo = new LineSegmentsGeometry();
      geo.setPositions(positions);
      // transparent — в одном списке с заливкой выделения (она прозрачная): renderOrder ставит контур после неё
      const material = new LineMaterial({ color: 0x2563eb, linewidth: widthPx * dpr, transparent: true,
        depthTest: !hidden, depthWrite: false,
        dashed: hidden, dashSize: 0.25, gapSize: 0.15 });
      // Сначала сквозной пунктир, затем сплошная линия с проверкой глубины.
      // Как у обычных скрытых рёбер, сдвиг к камере устраняет самозатенение основания.
      material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace('gl_Position = clip;',
          'gl_Position = clip; gl_Position.z -= 0.001 * gl_Position.w;');
      };
      material.resolution.set(width, height);
      const line = new LineSegments2(geo, material);
      line.computeLineDistances();
      line.renderOrder = hidden ? 998 : 999;
      line.frustumCulled = false;
      root.add(line);
    }
  }

  /** doors — двери этажа (lon/lat): в стенах на их месте вырезаются проёмы. */
  setLevel(level: IndoorLevel | undefined) {
    const hadVoids = !!this.level?.voidCuts?.length, hasVoids = !!level?.voidCuts?.length;
    const toggled = !this.level !== !level;
    if (this.level?.floor !== level?.floor) this.snaps = undefined;
    this.level = level;
    this.underlays.setFloor(level?.floor);
    this.indoorSnaps = undefined;
    const focus = this.groups.get(FOCUS_GROUP);
    // Вход в этажи и выход — оболочка здания вместо частей и обратно
    if (focus && (hadVoids || hasVoids || toggled)) {
      // drawPlan needs the shell, but applyLevel merges the meshes after building the plan.
      // Avoid merging and trimming glass twice when entering a floor or changing atrium cuts.
      if (level) this.applyShell(focus);
      else this.rebuildGeometry(focus);
    }
    timed('этажи: план этажа', () => this.applyLevel(), () => `${level?.items.length ?? 0} объектов`);
    this.applyIndoorSelection();
    this.applyDoors();
    this.map?.triggerRepaint();
  }

  /**
   * Высота среза плана: чуть ниже потолка этажа. Части, начинающиеся чуть ниже потолка (ступени мавзолея с 2.8 м
   * при этажах по 3 м, relation/3272772), — тоже потолок: срез под их днищем, иначе днища ложатся на план крышкой.
   */
  private levelCut?: number;
  /** План этажа нарисован по сечению оболочки (а не по следам частей, пока её нет). */
  private planBySection = false;

  private cutZ(): number | undefined {
    const lv = this.level;
    if (!lv) return;
    let cut = lv.cut - CUT_BELOW_CEIL;
    const g = this.groups.get(FOCUS_GROUP);
    for (const it of g?.items ?? []) {
      if (!shellSolid(g!, it) || g!.flat.has(it.feature.key)) continue;
      const min = g!.lift?.get(it.feature.key) ?? computeHeights(it.tags).min;
      if (min < lv.cut && min >= lv.cut - CEIL_SNAP && min > lv.floor + CEIL_SNAP) cut = Math.min(cut, min - CUT_BELOW_CEIL);
    }
    return cut;
  }

  /**
   * Контур здания на высоте h (м сцены): сечение оболочки из объёмов частей (applyShell). undefined — оболочки
   * ещё нет (крыши считаются в воркере). Кеш — по набору объёмов: пересчёт только при изменении частей.
   */
  sectionAt(g: MeshGroup, h: number): ClipMulti | undefined {
    const cache = g.shellCache!;
    if (!cache || !g.shellOf) return;
    const solids = g.items.filter((it) => shellSolid(g, it, it.full?.positions)).map((it) => cache.solids.get(it)?.solid).filter((s): s is PreparedSolid => !!s);
    const memo = g.sections;
    if (!memo || memo.solids.length !== solids.length || memo.solids.some((s, i) => s !== solids[i])) g.sections = { solids, at: new Map() };
    const at = g.sections!.at;
    const key = Math.round(h * 1000) / 1000;
    let out = at.get(key);
    if (!out) at.set(key, out = timed('этажи: сечение оболочки', () => sectionOf(solids, key)));
    return out;
  }

  /** Контур здания режима на высоте h (lon/lat, кольца без замыкающей точки); undefined — оболочки ещё нет. */
  focusSection(h: number): LonLat[][][] | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    const sec = g && this.sectionAt(g, h);
    return sec?.map((poly) => poly.map((r) => r.slice(0, -1).map(([x, y]) => g!.fromLocal([x, y]))));
  }

  /**
   * Земля на плане надземного этажа: плоскость z=0 вокруг здания (с вырезом по его сечению у земли) только пишет
   * глубину — её не видно, но подземные части (стены подвала, приямки) под ней скрыты, как под плитой перекрытия.
   */
  private addEarth(root: THREE.Object3D, g: MeshGroup) {
    const box = new THREE.Box3();
    for (const it of g.items) if (!it.box.isEmpty()) box.union(it.box);
    if (box.isEmpty()) return;
    const pad = 50, [x0, y0, x1, y1] = [box.min.x - pad, box.min.y - pad, box.max.x + pad, box.max.y + pad];
    const square: ClipMulti = [[[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]];
    const sec = this.sectionAt(g, 0.05);
    let earth: ClipMulti = square;
    // Выходы лестниц подвала на поверхность (площадь лестницы снаружи здания): отверстие в земле — виден спуск
    const close = (r: Pt[]) => [...r, r[0]] as [number, number][];
    const pits: ClipMulti = (this.level?.underground ?? []).flatMap((u) => u.pits.flat())
      .map((p) => [close(p.outer.map(g.toLocal)), ...p.inners.map((r) => close(r.map(g.toLocal)))]);
    // Платформы этажа у земли — тоже вырез: снаружи здания их пол в плоскости земли, и земля его закрывала
    // (заливка обрывалась у стены и снова появлялась за 50 м, где земля кончается)
    for (const it of this.level?.items ?? []) if (it.platform && Math.abs(it.z) < 0.05)
      for (const p of it.polygons) pits.push([close(p.outer.map(g.toLocal)), ...p.inners.map((r) => close(r.map(g.toLocal)))] as never);
    // Следы объектов здания у земли: сечение оболочки идёт по частям, а контур с частями (way/231434903) сам объёма
    // не имеет — там, где частей нет, земля ложилась в плоскость пола помещений и спорила с ним глубиной
    const footprints: ClipMulti = g.items.filter((it) => !g.hidden.has(it.feature.key) && !it.box.isEmpty() && it.box.min.z <= 0.05)
      .flatMap((it) => (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons)
        .map((p) => [close(p.outer.map(g.toLocal)), ...p.inners.map((r) => close(r.map(g.toLocal)))] as never));
    try {
      // Следы — отдельными операндами: перекрытые (часть внутри контура) в одном мультиполигоне вычитались бы по чётности
      const cuts = [...(sec?.length ? [sec as unknown as ClipMulti] : []), ...(pits.length ? [pits] : []), ...footprints.map((f) => [f] as ClipMulti)];
      if (cuts.length) earth = polygonClipping.difference(square, ...cuts);
    } catch { /* без выреза — земли нет */ return; }
    const pos: number[] = [];
    for (const poly of earth) {
      const ring = (r: [number, number][]) => r.slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y));
      const outer = ring(poly[0] as [number, number][]), holes = poly.slice(1).map((r) => ring(r as [number, number][]));
      const pts = [...outer, ...holes.flat()];
      for (const tri of THREE.ShapeUtils.triangulateShape(outer, holes)) for (const i of tri) pos.push(pts[i].x, pts[i].y, 0);
    }
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mesh = new THREE.Mesh(geo, EARTH_MATERIAL);
    mesh.name = 'level-earth';
    // Раньше всего: глубина земли уже стоит, когда рисуются подземные части
    mesh.renderOrder = -100;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    root.add(mesh);
    // Подземные этажи — пунктиром сквозь землю: видно, что они есть, но под ней
    const lines: number[] = [];
    // Контур подземного этажа (indoor=level) целиком — низ, верх у земли и вертикали: по куску снаружи не понять,
    // что это подвал всего здания
    const seg = (ax: number, ay: number, bx: number, by: number, z: number) => lines.push(ax, ay, z, bx, by, z);
    for (const u of this.level?.underground ?? []) for (const o of u.outlines.map((polygons) => ({ polygons, z: u.z }))) {
      // Абрис единым объёмом (как коробки этажей и пунктир режима здания): вертикали только в заметных углах
      for (const p of o.polygons) for (const r of [p.outer, ...p.inners]) {
        const pts = cornersOnly(r.map(g.toLocal));
        pts.forEach(([ax, ay], k) => {
          const [bx, by] = pts[(k + 1) % pts.length];
          seg(ax, ay, bx, by, o.z);
          seg(ax, ay, bx, by, 0);
          if (turnAt(pts, k) >= UNDERGROUND_POST_TURN) lines.push(ax, ay, o.z, ax, ay, 0);
        });
      }
    }
    if (!lines.length) return;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const dashed = new THREE.LineSegments(lg, UNDERGROUND_EDGE_MATERIAL);
    dashed.computeLineDistances();
    dashed.name = 'level-underground-edges';
    dashed.renderOrder = -200;
    dashed.frustumCulled = false;
    dashed.raycast = () => {};
    root.add(dashed);
  }

  private applyLevel() {
    this.doorOpeningEdges.clear();
    this.windowPickSurfaces.clear();
    this.indoorWallPositions = [];
    this.indoorStrokes = new Float32Array();
    this.indoorEdgeOccluders = [];
    this.indoorGlassBlockers = [];
    this.escalatorObjects.clear();
    // Чуть ниже потолка: днища частей, начинающихся на потолке, и крыши частей на этой высоте не накрывают план
    const cut = this.levelCut = this.cutZ();
    SHELL_FLOOR.value = cut !== undefined ? this.level!.floor : Infinity;
    const planes = cut !== undefined ? [new THREE.Plane(new THREE.Vector3(0, 0, -1), cut)] : null;
    // Входы на контуре — тоже: у частей выше среза они висели бы в воздухе
    // Оболочка ниже текущего этажа (под его плитой) не рисуется: нижние этажи — пунктирными коробками вместо неё
    const shellPlanes = planes && this.level?.boxes?.length ? [...planes, new THREE.Plane(new THREE.Vector3(0, 0, 1), -(this.level.floor - SLAB_THICKNESS))] : planes;
    for (const m of [MATERIAL, THIN_MATERIAL, GLASS_MATERIAL, EDGE_MATERIAL, HIDDEN_EDGE_MATERIAL]) m.clippingPlanes = shellPlanes;
    // Lower-floor entrances remain on the facade after the solid shell becomes
    // dashed floor boxes. Only the upper cut should hide entrance rectangles.
    for (const m of [ENTRANCE_MATERIAL, ENTRANCE_SELECTED_MATERIAL, OPEN_ENTRANCE_MARKER, OPEN_ENTRANCE_SELECTED, ENTRANCE_LINE_MATERIAL, ...entranceTints.values()]) m.clippingPlanes = planes;
    for (const m of [ESCALATOR_BELT, ESCALATOR_SIDE, ESCALATOR_STEP, ESCALATOR_BALUSTRADE, ESCALATOR_HANDRAIL,
      ESCALATOR_PALE_BELT, ESCALATOR_PALE_SIDE, ESCALATOR_PALE_STEP, ESCALATOR_PALE_BALUSTRADE, ESCALATOR_PALE_HANDRAIL,
      STAIRS_MATERIAL, STAIRS_PALE, STAIRS_RAIL, STAIRS_PALE_RAIL, STAIRS_NOSING, STAIRS_PALE_NOSING]) m.clippingPlanes = planes;
    // Выделенный эскалатор — целиком, без среза потолком этажа
    for (const m of [ESCALATOR_SELECTED, ESCALATOR_SELECTED_HANDRAIL]) m.clippingPlanes = null;
    if (this.indoorObj) {
      this.indoorObj.parent?.remove(this.indoorObj);
      // Кешированные планы нижних этажей — не освобождать: понадобятся при следующем переключении
      for (const o of [...[...this.palePlans.values()].map((p) => p.group), ...[...this.paleLedges.values()].flatMap((l) => l.meshes)]) o.parent?.remove(o);
      this.indoorObj.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof Line2) o.geometry.dispose();
        if (o instanceof THREE.Mesh && o.userData.rasterFloor) (o.material as THREE.Material).dispose();
        if (o.name === 'indoor-steps-outline' && o instanceof THREE.Line) (o.material as THREE.Material).dispose();
        if (o instanceof LineSegments2 && o.material !== ESCALATOR_HANDRAIL && o.material !== ESCALATOR_PALE_HANDRAIL && o.material !== ESCALATOR_SELECTED_HANDRAIL && o.material !== STAIRS_RAIL && o.material !== STAIRS_PALE_RAIL) o.material.dispose();
      });
      this.indoorObj = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    this.syncShellShown();
    if (!g || !this.level) return;
    const root = new THREE.Group();
    this.indoorObj = root;
    for(const it of this.level?.outlines ?? [])for(const p of it.polygons)for(const r of [p.outer,...p.inners]){
      const points=r.map(q=>{const [x,y]=g.toLocal(q);return new THREE.Vector3(x,y,it.z+.01);});
      if(!points.length)continue;
      points.push(points[0].clone());
      const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineDashedMaterial({color:0x666666,dashSize:.2,gapSize:.15,depthTest:false}));
      line.name='indoor-steps-outline';line.computeLineDistances();line.renderOrder=5;root.add(line);
    }
    // Пути вокзала — два рельса по полу этажа: ось пути, сдвинутая на половину колеи в обе стороны (срез углов
    // по биссектрисе)
    for (const it of this.level?.tracks ?? []) for (const points of trackRails(g, it)) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), TRACK_MATERIAL);
      line.name = 'indoor-track'; line.renderOrder = 4; root.add(line);
    }
    g.scene.add(root);
    if (this.level.floor > -0.01) this.addEarth(root, g);
    // Полы и крышки — двумя слитыми мешами (по мешу на полигон — сотни вызовов отрисовки на этаж)
    const capPos: number[] = [], floorPos: number[] = [], floorCol: number[] = [];
    const fill = (outer: Pt[], holes: Pt[][], z: number, colour?: number) => {
      const v2 = (r: Pt[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
      const contour = v2(outer), hs = holes.map(v2);
      if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
      for (const h of hs) if (!THREE.ShapeUtils.isClockWise(h)) h.reverse();
      const pts = [...contour, ...hs.flat()];
      const c = colour === undefined ? undefined : new THREE.Color(colour);
      for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) {
        (c ? floorPos : capPos).push(pts[i].x, pts[i].y, z);
        if (c) floorCol.push(c.r, c.g, c.b);
      }
    };
    const finish = () => {
      for (const [pos, col, mat] of [[capPos, undefined, INDOOR_CAP_MATERIAL], [floorPos, floorCol, INDOOR_FLOOR_MATERIAL]] as const) {
        if (!pos.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        if (col) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        geo.computeVertexNormals();
        const tint = col ? rasterFloorMaterial(mat, () => this.underlays.floorImages(g.model, this.level?.floor ?? NaN)) : undefined;
        const mesh = new THREE.Mesh(geo, tint?.material ?? mat);
        if (tint) { mesh.onBeforeRender = tint.update; mesh.userData.rasterFloor = true; }
        mesh.frustumCulled = false;
        root.add(mesh);
      }
    };
    const top = cut!;
    let shellCache: Shell | undefined;
    const shell = () => (shellCache ??= planShell(g));
    // Внешний периметр этажа: объединение следов объектов здания, которые есть на высоте среза, — толстой линией
    const spans: ClipMulti = [];
    const columnSections: ClipMulti = [];
    // Есть части — контур здания (outline) не в счёт: его след накрывает и то, что у частей лишь крыша
    const hasParts = g.items.some((it) => it.feature.kind === 'part' && !g.hidden.has(it.feature.key));
    // Части, разрезанные срезом, — для проверки «сечение внутри другой части»
    const cutParts = g.items.filter((it) => !g.hidden.has(it.feature.key) && !g.flat.has(it.feature.key) && shellSolid(g, it) && !(hasParts && it.feature.kind === 'building' && it.feature.hasParts)
      && !(glassEnabled && it.glassWalls)).filter((it) => {
      const h = computeHeights(it.tags);
      return (g.lift?.get(it.feature.key) ?? h.min) <= top && h.wallTop >= top;
    }).map((it) => ({ it, rings: (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) })) }));
    const insideCut = (self: Item, outer: Pt[]) => {
      const n = outer.length > 1 && outer[0][0] === outer.at(-1)![0] && outer[0][1] === outer.at(-1)![1] ? outer.length - 1 : outer.length;
      const cx = outer.slice(0, n).reduce((a, v) => a + v[0], 0) / n, cy = outer.slice(0, n).reduce((a, v) => a + v[1], 0) / n;
      const probes = outer.slice(0, n).map(([x, y]): Pt => [x + (cx - x) * 0.02, y + (cy - y) * 0.02]);
      return cutParts.some(({ it, rings }) => it !== self && probes.every((q) => rings.some((r) => pointInLocalRing(q, r.outer) && !r.inners.some((h) => pointInLocalRing(q, h)))));
    };
    for (const it of g.items) {
      if (g.hidden.has(it.feature.key) || g.flat.has(it.feature.key)) continue;
      if (hasParts && it.feature.kind === 'building' && it.feature.hasParts) continue;
      // Срез должен пересекать стены, а не крышу (купол, скат выше стен — без обводки)
      const h = computeHeights(it.tags);
      if ((g.lift?.get(it.feature.key) ?? h.min) > top - 0.5 || h.wallTop < top) continue;
      const column = it.tags['building:part'] === 'column';
      for (const p of g.renderFootprints.get(it.feature.key) ?? it.feature.polygons) {
        const outer = p.outer.map(g.toLocal);
        spans.push([outer, ...p.inners.map((r) => r.map(g.toLocal))].map((rp) => [...rp, rp[0]]));
        // Колонна или мелкая часть (столб, пилон) на срезе — сплошное сечение с крышкой, а не открытая коробка
        if (!column && Math.abs(THREE.ShapeUtils.area(outer.map(([x, y]) => new THREE.Vector2(x, y)))) >= SOLID_PART_AREA) continue;
        // Внутри другой части, разрезанной тем же срезом (гребни в основании), — крышка не нужна: часть скрыта оболочкой
        if (!column && insideCut(it, outer)) continue;
        const holes = p.inners.map((h) => h.map(g.toLocal));
        if (column) columnSections.push([outer, ...holes].map(r => [...r, r[0]]));
        fill(outer, holes, top, column ? 0x000000 : undefined);
      }
    }
    // Периметр — сечение оболочки на высоте среза (под скатом — уже следа); пока оболочки нет — объединение следов
    const section = this.sectionAt(g, top);
    this.planBySection = !!section;
    if ((section?.length || spans.length || g.items.some(it => this.openRoofInPlan(g, it))) && this.map) {
      let union: ClipMulti = section ?? [];
      if (!section) try { union = polygonClipping.union(spans[0], ...spans.slice(1)); } catch (err) { console.warn('[levels] периметр не построен', err); }
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const mat = new LineMaterial({ color: 0x000000, linewidth: PERIMETER_WIDTH_PX * dpr });
      mat.resolution.set(canvas.width, canvas.height);
      // A low sloping annex is opened along its roof, rather than capped at
      // another horizontal level. Preserve the slope in the heavy outline.
      for (const it of g.items) {
        if (!this.openRoofInPlan(g, it)) continue;
        const end = it.positions.length - it.floorVertices * 3;
        const outline = openRoofOutline(it.positions.subarray(it.wallVertices * 3, end), this.level.floor, it.positions.subarray(0, it.wallVertices * 3));
        if (!outline.length) continue;
        const geo = new LineSegmentsGeometry(); geo.setPositions(outline);
        const line = new LineSegments2(geo, mat); line.frustumCulled = false; root.add(line);
      }
      // Периметр по оболочке — только у соседей: своё здание на плане обводят срезы indoor-стен, а где их нет —
      // пунктир абриса оболочки (drawShellOutline)
      for (const poly of [...(this.contextPlanning ? union : []), ...columnSections]) for (const ring of poly) {
        const geo = new LineGeometry();
        geo.setPositions(ring.flatMap(([x, y]) => [x, y, top]));
        const line = new Line2(geo, mat);
        line.frustumCulled = false;
        root.add(line);
      }
    }
    finish();
    // Второй свет: под полом этажа — сплошная плита с дырами-пустотами, под ней бледные планы этажей ниже
    const voids = this.level.voids ?? [];
    {
      const z = this.level.floor;
      const holes: ClipMulti = voids.map((poly) => poly.map((r) => { const rp = r.map(g.toLocal); return [...rp, rp[0]]; }));
      // Лифтовые шахты выше нижней остановки — тоже дыры в плите (обводка края — только у пустот)
      const shafts: ClipMulti = this.level.items.filter((it) => it.shaft).flatMap((it) => it.polygons.map((p) =>
        [p.outer, ...p.inners].map((r) => { const rp = r.map(g.toLocal); return [...rp, rp[0]]; })));
      const pools: ClipMulti = this.level.items.filter(it => it.pool).flatMap(it => it.polygons.map(p =>
        [p.outer, ...p.inners].map(r => { const points = r.map(g.toLocal); return [...points, points[0]]; })));
      const drawn = drawnEscalatorOpenings(this.level.items, (this.level.cutEscalators ?? this.level.escalators ?? []).map(e => ({...e,line:e.line.map(g.toLocal),outline:e.outline?.map(g.toLocal)})), g.toLocal);
      const stairs: ClipMulti = [...escalatorFloorHoles(drawn.auto, this.level.floor), ...drawn.rings.map(r => [[...r, r[0]]] as ClipMulti[number])];
      const mappedFloors: ClipMulti = this.level.items.filter(it => !it.line && !it.shaft && !it.noFloor && !it.cutOnly && !it.pool
        && ['level','area','corridor','room'].includes(it.kind)).flatMap(it => it.polygons.map(p =>
          [p.outer, ...p.inners].map(r => { const points = r.map(g.toLocal); return [...points, points[0]]; })));
      let slab: ClipMulti = [];
      const mappedLevels: ClipMulti = this.level.items.filter(it => it.kind === 'level').flatMap(it => it.polygons.map(p =>
        [p.outer, ...p.inners].map(r => { const points = r.map(g.toLocal); return [...points, points[0]]; })));
      const ceilings: ClipMulti = (this.level.ceilings ?? []).map((poly) => poly.map((r) => { const rp = r.map(g.toLocal); return [...rp, rp[0]]; }));
      const levelSection = mappedLevels.length ? polygonClipping.union(mappedLevels[0], ...mappedLevels.slice(1)) : this.sectionAt(g, this.level.floor + SLAB_PROBE);
      // Потолок помещения под проёмом — тоже перекрытие, хоть его и нет в контуре этажа
      const floorSection = ceilings.length && levelSection ? polygonClipping.union(levelSection, ...ceilings) : levelSection;
      // Низ перекрытия (потолок нижнего этажа) — под всем сечением, кроме пустот: «додуманная» геометрия
      let underside: ClipMulti = [];
      // Под нижним этажом потолка нет: низ плиты торчал бы из-под фасада
      if (this.level.below?.length) try { underside = floorSection ? polygonClipping.difference(floorSection, ...holes, ...shafts, ...pools, ...stairs) : []; } catch (err) { console.warn('[levels] низ перекрытия не построен', err); }
      try { slab = floorSection ? polygonClipping.difference(floorSection, ...holes, ...shafts, ...pools, ...stairs, ...mappedFloors) : spans.length ? polygonClipping.difference(polygonClipping.union(spans[0], ...spans.slice(1)), ...holes, ...shafts, ...pools, ...stairs, ...mappedFloors) : []; } catch (err) { console.warn('[levels] плита не построена', err); }
      const pos: number[] = [];
      for (const poly of slab) {
        const v2 = (r: Pt[]) => r.slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y));
        const contour = v2(poly[0] as Pt[]), hs = poly.slice(1).map((r) => v2(r as Pt[]));
        const pts = [...contour, ...hs.flat()];
        for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) pos.push(pts[i].x, pts[i].y, z);
      }
      if (pos.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.computeVertexNormals();
        // Unmapped space is a floor surface too: use the same unlit compositing
        // as mapped floors, rather than the structural slab lighting.
        const tint = rasterFloorMaterial(INDOOR_FLOOR_MATERIAL, () => this.underlays.floorImages(g.model, this.level?.floor ?? NaN));
        tint.material.vertexColors = false;
        const mesh = new THREE.Mesh(geo, tint.material);
        mesh.onBeforeRender = tint.update;
        mesh.userData.rasterFloor = true;
        mesh.frustumCulled = false;
        root.add(mesh);
      }
      const below = z - SLAB_THICKNESS, under: number[] = [];
      for (const poly of underside) {
        const v2 = (r: Pt[]) => r.slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y));
        const contour = v2(poly[0] as Pt[]), hs = poly.slice(1).map((r) => v2(r as Pt[]));
        const pts = [...contour, ...hs.flat()];
        for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) under.push(pts[i].x, pts[i].y, below);
      }
      // Обводка пустот на уровне пола — край перекрытия
      const edge: number[] = [];
      // A floor opening has no exposed slab edge where a wall already bounds it.
      // Coplanar lines otherwise leak through the wall at the floor elevation.
      const wallSpans: PlanSeg[] = [];
      const addWallRing = (ring: Pt[], closed: boolean) => {
        for (let i = 0; i < ring.length - (closed ? 0 : 1); i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          wallSpans.push([...a, ...b]);
        }
      };
      // The mapped escalator footprint is an outline, not a solid slab fascia.
      for(const it of this.level.outlines ?? [])for(const p of it.polygons)for(const r of [p.outer,...p.inners])addWallRing(r.map(g.toLocal),true);
      // Стекло и ограждения торец перекрытия не закрывают: он виден сквозь стекло и под перилами
      const opaque = (it: IndoorItem) => !it.glass && !it.railing;
      for (const it of this.level.items) if (!it.cutOnly && opaque(it) && ['room','wall','column'].includes(it.kind))
        for (const p of it.polygons) for (const r of [p.outer, ...p.inners]) addWallRing(r.map(g.toLocal), !it.line);
      for(const poly of this.level.bareVoids ?? [])for(const r of poly)addWallRing(r.map(g.toLocal),true);
      for (const lower of this.level.below ?? []) if (lower.cut >= this.level.floor - 1e-3)
        for (const it of lower.items) if (it.z < this.level.floor - 1e-3 && !it.cutOnly && opaque(it) && ['room','wall','column'].includes(it.kind))
          for (const p of it.polygons) for (const r of [p.outer, ...p.inners]) addWallRing(r.map(g.toLocal), !it.line);
      for (const it of g.items) {
        if (g.hidden.has(it.feature.key) || strokeOnly(g, it)) continue;
        const h = computeHeights(it.tags), min = g.lift?.get(it.feature.key) ?? h.min;
        if (min > this.level.floor + .03 || h.wallTop <= this.level.floor + .03) continue;
        for (const p of g.renderFootprints.get(it.feature.key) ?? it.feature.polygons)
          for (const r of [p.outer, ...p.inners]) addWallRing(r.map(g.toLocal), true);
      }
      for (const poly of holes) for (const r of poly) for (let i = 0; i + 1 < r.length; i++) {
        const [ax,ay] = r[i], [bx,by] = r[i+1];
        for (const [lo,hi] of uncoveredSpans(ax,ay,bx,by,wallSpans,.03))
        {
          const [x0, y0, x1, y1] = [ax+(bx-ax)*lo, ay+(by-ay)*lo, ax+(bx-ax)*hi, ay+(by-ay)*hi], f = this.level.floor, b = f - SLAB_THICKNESS;
          if (this.level.noSlab) { edge.push(x0, y0, f, x1, y1, f); continue; }
          edge.push(x0, y0, f, x1, y1, f, x0, y0, b, x1, y1, b);
          // Торец перекрытия у пустоты
          under.push(x0, y0, b, x1, y1, b, x1, y1, f, x0, y0, b, x1, y1, f, x0, y0, f);
        }
      }
      // Потолки помещений под проёмом или вне контура этажа — отдельные крышки: обводка по краю и торец плиты,
      // стены нижнего помещения не в счёт (иначе крышка — сплошное белое пятно)
      if (ceilings.length) {
        let caps: ClipMulti = [];
        try { caps = levelSection?.length ? polygonClipping.difference(polygonClipping.union(ceilings[0], ...ceilings.slice(1)), levelSection) : polygonClipping.union(ceilings[0], ...ceilings.slice(1)); } catch (err) { console.warn('[levels] край потолков не построен', err); }
        const f = this.level.floor, b = f - SLAB_THICKNESS;
        for (const poly of caps) for (const r of poly) for (let i = 0; i + 1 < r.length; i++) {
          const [x0, y0] = r[i], [x1, y1] = r[i + 1];
          edge.push(x0, y0, f, x1, y1, f, x0, y0, b, x1, y1, b);
          under.push(x0, y0, b, x1, y1, b, x1, y1, f, x0, y0, b, x1, y1, f, x0, y0, f);
        }
      }
      // Крышки помещений со своей высотой — на верху их стен, с обводкой
      const lidPos: number[] = [];
      for (const lid of this.level.lids ?? []) for (const poly of lid.polygon) {
        const rings = poly.map((r) => r.map(g.toLocal));
        const contour = rings[0].map(([x, y]) => new THREE.Vector2(x, y)), hs = rings.slice(1).map((r) => r.map(([x, y]) => new THREE.Vector2(x, y)));
        const pts = [...contour, ...hs.flat()];
        for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) lidPos.push(pts[i].x, pts[i].y, lid.z);
        for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; edge.push(a[0], a[1], lid.z, b[0], b[1], lid.z); }
      }
      if (lidPos.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(lidPos, 3));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, INDOOR_SLAB_MATERIAL);
        mesh.name = 'indoor-room-lids';
        mesh.frustumCulled = false;
        root.add(mesh);
      }
      if (under.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(under, 3));
        geo.computeVertexNormals();
        const mesh = decor(new THREE.Mesh(geo, INDOOR_SLAB_UNDERSIDE_MATERIAL));
        mesh.name = 'indoor-slab-underside';
        mesh.frustumCulled = false;
        root.add(mesh);
      }
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.Float32BufferAttribute(edge, 3));
      const el = new THREE.LineSegments(eg, INDOOR_VOID_EDGE);
      el.frustumCulled = false;
      root.add(el);
      // Нижние этажи видны целиком: отступ среза нужен только выбранному этажу, иначе между стенами щель.
      timed('этажи: планы нижних этажей', () => { for (const b of this.level!.below ?? []) this.drawPlan(root, g, b.items, b.doors ?? [], b.cut, true, shell(), b.voids); }, () => `${this.level!.below!.length} этажей`);
    }
    timed('этажи: план выбранного этажа', () => this.drawPlan(root, g, this.level!.items, this.previewDoors(this.level!.doors ?? []), top, false, shell()));
    this.drawLevelBoxes(root, g);
    this.drawShellOutline(root, g, top);
    this.drawOpenRoofs(root, g, top);
    timed('этажи: эскалаторы', () => this.drawEscalators(root, g));
    timed('этажи: слияние геометрии', () => this.rebuildGeometry(g));
    this.attachBelowOutlines();
    this.syncShellShown();
  }

  /**
   * На плане этажа оболочка здания — не indoor, а только опора для разметки: сама оболочка (стены, стекло, рёбра)
   * не рисуется, вместо неё — пунктирный абрис её сечения (drawShellOutline). Входы на контуре остаются.
   */
  private syncShellShown() {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g) return;
    const shown = !this.level;
    for (const o of [g.mesh, g.edges, g.glass]) if (o) o.visible = shown;
  }

  /**
   * Абрис оболочки на высоте этажа: сечение у пола, вытянутое до среза — пунктиром, без заливки, как коробки нижних
   * этажей. Рёбра с проверкой глубины: за indoor-стенами не видны.
   */
  private drawShellOutline(root: THREE.Group, g: MeshGroup, top: number,
    ctx?: { bottom: number; section: ClipMulti | undefined; items?: IndoorItem[] }) {
    const lv = this.level;
    if (!lv) return;
    // Сосед в окружении: свой пол и своё сечение (по следам частей), пунктир бледнее
    const bottom = ctx?.bottom ?? lv.floor;
    const sec = ctx ? ctx.section : this.sectionAt(g, bottom + SLAB_PROBE);
    if (top <= bottom) return;
    const lines: number[] = corridorFreeEdges(ctx ? ctx.items ?? [] : lv.items, g.toLocal, sec, bottom, top);
    for (const ring of sec?.flat() ?? []) {
      const base = cornersOnly((ring as Pt[]).slice(0, -1));
      if (base.length < 3) continue;
      // По самому контуру: за indoor-стенами на нём абрис не виден
      const pts = base;
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
        for (const z of [bottom, top]) lines.push(x0, y0, z, x1, y1, z);
        if (turnAt(base, i) >= UNDERGROUND_POST_TURN) lines.push(x0, y0, bottom, x0, y0, top);
      }
    }
    if (!lines.length) return;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const dashed = new THREE.LineSegments(lg, ctx ? PALE_OUTLINE_MATERIAL : UNDERGROUND_MATERIAL);
    dashed.computeLineDistances();
    dashed.name = 'level-shell-outline';
    dashed.renderOrder = 998;
    dashed.frustumCulled = false;
    dashed.raycast = () => {};
    root.add(dashed);
  }

  /**
   * Нижние этажи коробками: невидимые грани только пишут глубину (закрывают свои задние рёбра и то, что за ними),
   * рёбра — пунктиром с проверкой глубины, как подземная часть в режиме здания.
   */
  private drawLevelBoxes(root: THREE.Group, g: MeshGroup,
    ctx?: { boxes: NonNullable<IndoorLevel['boxes']>; floor: number; section?: (z: number) => ClipMulti | undefined;
      /** Без объединения контуров: каждая часть окружения — своя коробка (булевы операции на тысяче зданий не дождаться). */
      raw?: boolean;
      /** Только рёбра с проверкой глубины (режим здания: коробки окружения не закрывают само здание). */
      edgesOnly?: boolean }) {
    const pos: number[] = [], roofPos: number[] = [], lines: number[] = [], solid: number[] = [];
    // Сосед в окружении: его коробки, его пол и сечение по следам частей; пунктир бледнее
    const floorZ = ctx?.floor ?? this.level?.floor ?? Infinity;
    const section = ctx ? ctx.section ?? (() => undefined) : (z: number) => this.sectionAt(g, z);
    for (const b of ctx?.boxes ?? this.level?.boxes ?? []) {
      const windows:LocalWindow[]=(b.windows??[]).map(w=>({key:w.key,at:g.toLocal(w.at),z:w.z+w.size.breast,width:w.size.width,height:w.size.height,tags:w.tags,polygon:w.polygon?.map(g.toLocal),outline:windowOutline(w.tags,w.size.width,w.size.height)}));
      // Объединение контуров (запасной контур — из помещений, они перекрываются): стенки и рёбра — по нему
      const close = (r: LonLat[]) => (r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1] ? r : [...r, r[0]]) as [number, number][];
      let body: ClipMulti = b.polygons.map((p) => [close(p.outer), ...p.inners.map(close)]) as ClipMulti;
      // Нет ни контура indoor=level, ни помещений — по сечению оболочки на высоте этажа (локальные координаты → lon/lat)
      if (!body.length) body = (section(b.bottom + SLAB_PROBE) ?? []).map((p) => p.map((r) => (r as Pt[]).map((q) => g.fromLocal(q) as [number, number])));
      if (!body.length) continue;
      if (!ctx?.raw) try { body = polygonClipping.union(body, ...body.map((p) => [p] as ClipMulti)); } catch (err) { console.warn('[levels] коробка этажа не построена', err); }
      // Щели между помещениями и колонны — не дыры коробки: только внешние кольца
      if (!ctx?.raw) body = body.map((p) => [p[0]]);
      for (const ring of body.flat()) {
        const loc = (ring as LonLat[]).slice(0, -1).map(g.toLocal);
        const base = cornersOnly(loc);
        if (base.length < 3) continue;
        // Стены плана этого этажа на его контуре (видного сквозь проём) лежат в плоскости граней: их рёбра
        // пробивали бы грань. Грани — чуть снаружи контура, пунктир — ещё дальше (видимую грань не прячет)
        const faces = inflateRing(base, LEVEL_BOX_FACE_OUT), pts = base;
        for (let i = 0; i < base.length; i++) {
          const [x0, y0] = faces[i], [x1, y1] = faces[(i + 1) % faces.length];
          pos.push(...cutIndoorWindows([x0, y0, b.bottom, x1, y1, b.bottom, x1, y1, b.top, x0, y0, b.bottom, x1, y1, b.top, x0, y0, b.top],windows,[x0,y0],[x1,y1]));
          for(const w of windows){
            const cut=windowOnWall(w,[x0,y0],[x1,y1]);if(!cut)continue;
            const dx=x1-x0,dy=y1-y0,len=Math.hypot(dx,dy);if(len<1e-8)continue;
            const t=((cut.x-x0)*dx+(cut.y-y0)*dy)/(len*len);
            if(t<0||t>1||cut.z>=b.top||cut.z+cut.height<=b.bottom)continue;
            windowPane({p:[cut.x,cut.y],t:[dx/len,dy/len],n:[dy/len,-dx/len],z:cut.z,width:cut.width,height:cut.height,outline:cut.outline},[1,1],0,undefined,lines);
          }
          const [u0, v0] = pts[i], [u1, v1] = pts[(i + 1) % pts.length];
          // Верх под полом текущего этажа — низ его абриса (drawShellOutline): второй пунктир рядом не нужен
          for (const z of b.top >= floorZ - 1e-3 && !b.topEdges ? [b.bottom] : [b.bottom, b.top]) lines.push(u0, v0, z, u1, v1, z);
          if (turnAt(base, i) >= UNDERGROUND_POST_TURN) lines.push(u0, v0, b.bottom, u0, v0, b.top);
        }
      }
      // Columns outside the atrium are absent from the solid lower plan,
      // but their silhouettes must continue across intermediate storeys.
      for(const column of b.columns??[])for(const ring of [column.outer,...column.inners]){
        const pts=ring.map(g.toLocal);
        for(let i=0;i<pts.length;i++){
          const [ax,ay]=pts[i],[bx,by]=pts[(i+1)%pts.length];
          for(const z of [b.bottom,b.top])lines.push(ax,ay,z,bx,by,z);
          lines.push(ax,ay,b.bottom,ax,ay,b.top);
          pos.push(ax,ay,b.bottom,bx,by,b.bottom,bx,by,b.top,ax,ay,b.bottom,bx,by,b.top,ax,ay,b.top);
        }
      }
      // The box only has an exterior facade. Recover the opening depth from
      // its binding too: rear contour and the four edges through the wall.
      // Reveal surfaces write depth only, so they hide rear edges without
      // introducing white fill into the schematic lower-floor view.
      for(const w of windows){
        const p=w.polygon;if(!p||p.length!==4||w.z>=b.top||w.z+w.height<=b.bottom)continue;
        lines.push(...windowRevealEdges(w));pos.push(...windowReveals(w));
        const dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],len=Math.hypot(dx,dy);if(len<1e-8)continue;
        windowPane({p:[(p[2][0]+p[3][0])/2,(p[2][1]+p[3][1])/2],t:[dx/len,dy/len],n:[dy/len,-dx/len],z:w.z,width:w.width,height:w.height,outline:w.outline},[1,1],0,undefined,lines);
      }
      // Без перекрытия (комплекс без здания) края проёмов никто не обводит — сплошной линией по верху коробки
      if (b.topEdges) for (const poly of b.cover) for (const r of poly) {
        const loc = r.map(g.toLocal);
        for (let i = 0; i < loc.length; i++) { const [x0, y0] = loc[i], [x1, y1] = loc[(i + 1) % loc.length]; solid.push(x0, y0, b.top, x1, y1, b.top); }
      }
      // Крыша — с дырами по проёмам текущего этажа над этим: план под ними виден только сквозь них
      let roof = body;
      try { if (b.cover.length) roof = polygonClipping.difference(body, b.cover.map((p) => p.map(close)) as ClipMulti); } catch (err) { console.warn('[levels] крыша коробки этажа не построена', err); }
      for (const poly of roof) {
        const v2 = (r: [number, number][]) => r.slice(0, -1).map((q) => { const [x, y] = g.toLocal(q as LonLat); return new THREE.Vector2(x, y); });
        const c = v2(poly[0] as [number, number][]), hs = poly.slice(1).map((r) => v2(r as [number, number][]));
        if (c.length < 3) continue;
        const all = [...c, ...hs.flat()];
        for (const tri of THREE.ShapeUtils.triangulateShape(c, hs)) for (const i of tri) roofPos.push(all[i].x, all[i].y, b.top);
      }
    }
    if (!lines.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
    if (!ctx?.edgesOnly) for (const [gm, mat, name] of [[geo, LEVEL_BOX_OCCLUDER, 'level-boxes'], [rg, LEVEL_BOX_ROOF, 'level-box-roofs']] as const) {
      const faces = new THREE.Mesh(gm, mat);
      faces.name = name;
      faces.renderOrder = -50;
      faces.frustumCulled = false;
      faces.raycast = () => {};
      root.add(faces);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const dashed = new THREE.LineSegments(lg, ctx?.edgesOnly ? PALE_OUTLINE_MATERIAL : levelBoxEdgeMaterial(g.silhouetteEye, !!ctx));
    dashed.computeLineDistances();
    dashed.name = 'level-box-edges';
    if (solid.length) {
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(solid, 3));
      const se = new THREE.LineSegments(sg, INDOOR_VOID_EDGE);
      se.name = 'level-box-void-edges';
      se.frustumCulled = false;
      se.raycast = () => {};
      root.add(se);
    }
    dashed.renderOrder = 998;
    dashed.frustumCulled = false;
    dashed.raycast = () => {};
    root.add(dashed);
  }

  /** Эскалатор с горизонтальными ступенями, подступенками и закрытым корпусом. */
  pickEscalator(point: [number, number]): { key: string; t: number } | undefined {
    const ray = this.focusRay(point);
    if (!ray) return;
    let best: { key: string; t: number } | undefined;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
    const take = (key: string, p: THREE.Vector3) => {
      if (this.levelCut !== undefined && p.z > this.levelCut + 1e-3) return;
      const t = p.clone().sub(ray.origin).dot(ray.direction);
      if (t > 0 && (!best || t < best.t)) best = { key, t };
    };
    for (const [key, model] of this.escalatorObjects) model.traverse((o) => {
      if (o instanceof THREE.Mesh && !(o instanceof Line2) && o.material !== STAIRS_EARTH) {
        const pos = o.geometry.getAttribute('position');
        if (!pos) return;
        for (let i = 0; i + 2 < pos.count; i += 3) {
          a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
          if (ray.intersectTriangle(a, b, c, false, hit)) take(key, hit);
        }
      } else if (o instanceof Line2) {
        const start = o.geometry.getAttribute('instanceStart'), end = o.geometry.getAttribute('instanceEnd');
        if (!start || !end) return;
        for (let i = 0; i < start.count; i++) {
          a.fromBufferAttribute(start, i); b.fromBufferAttribute(end, i);
          if (ray.distanceSqToSegment(a, b, hit, c) < 0.12 ** 2) take(key, c);
        }
      }
    });
    if (!best) return;
    const limit = (best as { key: string; t: number }).t;
    let blocked = false;
    const check = (o: THREE.Object3D) => {
      if (blocked || !(o instanceof THREE.Mesh) || o instanceof Line2 || o.userData.escalatorMaterial) return;
      const pos = o.geometry.getAttribute('position');
      if (!pos) return;
      for (let i = 0; i + 2 < pos.count; i += 3) {
        a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
        if (!ray.intersectTriangle(a, b, c, false, hit)) continue;
        if (this.levelCut !== undefined && hit.z > this.levelCut + 1e-3) continue;
        if (hit.distanceTo(ray.origin) < limit - 0.02) { blocked = true; break; }
      }
    };
    this.indoorObj?.traverse(check);
    const opaque = this.groups.get(FOCUS_GROUP)?.mesh;
    if (opaque) check(opaque);
    return blocked ? undefined : best;
  }

  private drawEscalators(root: THREE.Group, g: MeshGroup, list = this.level?.escalators ?? [], own = true) {
    for (const item of list) {
      const pts = item.line.map(g.toLocal);
      if (pts.length < 2 || item.top <= item.bottom) continue;
      const cumulative = [0];
      for (let i = 1; i < pts.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      const length = cumulative.at(-1)!;
      if (length < 2) continue;
      const model = new THREE.Group();
      model.name = 'escalator';
      model.userData.key = item.key;
      root.add(model);
      if (own) this.escalatorObjects.set(item.key, model); // соседские — не выбираются
      if (item.stairs) { this.drawStairs(model, item, pts, length, g); continue; }
      const landing = escalatorLanding(length);
      const halfWidth = Math.max(0.35, Math.min(2.5, item.width / 2));
      const at = (distance: number) => {
        let i = 1;
        while (i < cumulative.length - 1 && cumulative[i] < distance) i++;
        const span = cumulative[i] - cumulative[i - 1] || 1;
        const t = Math.max(0, Math.min(1, (distance - cumulative[i - 1]) / span));
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const dx = (bx - ax) / span, dy = (by - ay) / span;
        const rise = Math.max(0, Math.min(1, (distance - landing) / (length - 2 * landing)));
        const z = item.bottom + (item.top - item.bottom) * (item.incline === 'down' ? 1 - rise : rise) + 0.05;
        return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t, nx: -dy, ny: dx, z };
      };
      const ascending = item.incline === 'up';
      const ramp = length - 2 * landing;
      const count = Math.max(1, Math.round(ramp / 0.42));
      const distances = [0, landing, ...Array.from({ length: count - 1 }, (_, i) => landing + ramp * (i + 1) / count), length - landing, length];
      const treads: number[] = [], risers: number[] = [], body: number[] = [], balustrades: number[] = [], nosing: number[] = [];
      const boxDepth = 0.7;
      const edge = (p: ReturnType<typeof at>, sign: number, z = p.z): [number, number, number] =>
        [p.x + sign * halfWidth * p.nx, p.y + sign * halfWidth * p.ny, z];
      const stepEdge = (p: ReturnType<typeof at>, sign: number, z: number): [number, number, number] =>
        [p.x + sign * (halfWidth - 0.1) * p.nx, p.y + sign * (halfWidth - 0.1) * p.ny, z];
      const quad = (out: number[], a: number[], b: number[], c: number[], d: number[]) =>
        out.push(...a, ...b, ...c, ...a, ...c, ...d);
      let previousTreadZ: number | undefined;
      for (let i = 1; i < distances.length; i++) {
        const a = at(distances[i - 1]), b = at(distances[i]);
        // На склоне проступь лежит на высоте верхнего конца отрезка.
        const z = i === 1 || i === distances.length - 1 ? a.z : ascending ? b.z : a.z;
        quad(treads, stepEdge(a, -1, z), stepEdge(b, -1, z), stepEdge(b, 1, z), stepEdge(a, 1, z));
        quad(body, edge(a, 1, a.z - boxDepth), edge(b, 1, b.z - boxDepth), edge(b, -1, b.z - boxDepth), edge(a, -1, a.z - boxDepth));
        for (const sign of [-1, 1]) {
          quad(body, edge(a, sign, a.z - boxDepth), edge(b, sign, b.z - boxDepth), edge(b, sign, z), edge(a, sign, z));
          quad(body, stepEdge(a, sign, z), stepEdge(b, sign, z), edge(b, sign, z), edge(a, sign, z));
        }
        if (previousTreadZ !== undefined && Math.abs(z - previousTreadZ) > 1e-4) {
          const low = Math.min(z, previousTreadZ), high = Math.max(z, previousTreadZ);
          quad(risers, stepEdge(a, -1, low), stepEdge(a, -1, high), stepEdge(a, 1, high), stepEdge(a, 1, low));
          // Ребро по краю ступени, как у лестницы
          nosing.push(...stepEdge(a, -1, high + 0.003), ...stepEdge(a, 1, high + 0.003));
        }
        previousTreadZ = z;
      }
      for (const d of [0, length]) {
        const p = at(d);
        quad(body, edge(p, -1, p.z - boxDepth), edge(p, 1, p.z - boxDepth), edge(p, 1), edge(p, -1));
      }
      // Срез плоскостью этажа: сплошной короб не должен быть полым — крышка там, где срез проходит внутри него
      const cut = this.levelCut;
      if (cut !== undefined) {
        const samples = Math.ceil(length / 0.05);
        for (let i = 0; i < samples; i++) {
          const a = at(length * i / samples), b = at(length * (i + 1) / samples), mid = (a.z + b.z) / 2;
          // Верх короба — проступь, а не наклонная линия: ступень стоит выше неё на свою высоту
          const middle = length * (i + 0.5) / samples, step = Math.max(1, distances.findIndex((d) => d >= middle));
          const first = at(distances[step - 1]), last = at(distances[step]);
          const tread = step === 1 || step === distances.length - 1 ? first.z : ascending ? last.z : first.z;
          if (tread < cut || mid - boxDepth > cut) continue;
          quad(body, edge(a, -1, cut - 0.002), edge(b, -1, cut - 0.002), edge(b, 1, cut - 0.002), edge(a, 1, cut - 0.002));
        }
      }
      // Поручень идёт горизонтально над площадками и огибает торцы стеклянных опор.
      const bend = Math.min(0.6, ramp / 4);
      const railZ = (d: number) => {
        const u = Math.max(0, Math.min(ramp, d - landing));
        const rise = u < bend ? u * u / (2 * bend * (ramp - bend))
          : u > ramp - bend ? 1 - (ramp - u) ** 2 / (2 * bend * (ramp - bend))
          : (u - bend / 2) / (ramp - bend);
        return item.bottom + (item.top - item.bottom) * (ascending ? rise : 1 - rise) + 0.95;
      };
      const railDistances = [...new Set([...distances,
        ...Array.from({ length: 9 }, (_, i) => landing + bend * i / 8),
        ...Array.from({ length: 9 }, (_, i) => length - landing - bend * i / 8)].filter(
          (d) => d >= landing && d <= length - landing).sort((a, b) => a - b))];
      const sideEdge = (p: ReturnType<typeof at>, sign: number, z: number): [number, number, number] =>
        [p.x + sign * (halfWidth - 0.02) * p.nx, p.y + sign * (halfWidth - 0.02) * p.ny, z];
      const canvas = this.map!.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const handrail = item.pale ? ESCALATOR_PALE_HANDRAIL : ESCALATOR_HANDRAIL;
      handrail.linewidth = 5 * dpr;
      handrail.resolution.set(canvas.width, canvas.height);
      ESCALATOR_SELECTED_HANDRAIL.linewidth = 5 * dpr;
      ESCALATOR_SELECTED_HANDRAIL.resolution.set(canvas.width, canvas.height);
      for (const sign of [-1, 1]) {
        const rail: number[] = [];
        const roundedEnd = (d: number, direction: number, reverse: boolean) => {
          const p = at(d);
          const low = p.z + 0.08, high = railZ(d) - 0.045;
          const mid = (low + high) / 2, halfHeight = (high - low) / 2;
          const radius = Math.min(0.6, landing * 0.8);
          const centre = sideEdge(p, sign, mid);
          let previous: [number, number, number] | undefined;
          for (let i = 0; i <= 12; i++) {
            const angle = Math.PI * (reverse ? 1 - i / 12 : i / 12);
            const curvedDistance = d + direction * radius * Math.sin(angle);
            const point = sideEdge(at(curvedDistance), sign, mid + halfHeight * Math.cos(angle));
            rail.push(...point);
            if (previous) balustrades.push(...centre, ...previous, ...point);
            previous = point;
          }
        };
        roundedEnd(landing, -1, true);
        for (let i = 0; i < railDistances.length; i++) {
          const d = railDistances[i], p = at(d), z = railZ(d);
          if (i) rail.push(...sideEdge(p, sign, z - 0.045));
          if (i) {
            const pd = railDistances[i - 1], prev = at(pd);
            quad(balustrades, sideEdge(prev, sign, prev.z + 0.08), sideEdge(p, sign, p.z + 0.08),
              sideEdge(p, sign, z - 0.045), sideEdge(prev, sign, railZ(pd) - 0.045));
          }
        }
        roundedEnd(length - landing, 1, false);
        const geometry = new LineGeometry();
        geometry.setPositions(rail);
        const line = new Line2(geometry, handrail);
        line.frustumCulled = false;
        line.userData.escalatorMaterial = handrail;
        model.add(line);
      }
      if (this.wireframe && !item.pale) {
        for (const sign of [-1, 1]) for (const material of [ESCALATOR_WIRE, ESCALATOR_WIRE_HIDDEN]) {
          material.clippingPlanes = MATERIAL.clippingPlanes;
          const points = [0, landing, length - landing, length].map((d) => {
            const p = at(d), w = sign * (halfWidth + ESCALATOR_WIRE_OFFSET);
            return [p.x + w * p.nx, p.y + w * p.ny, p.z - boxDepth - ESCALATOR_WIRE_OFFSET];
          });
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.slice(1).flatMap((b, i) => [...points[i], ...b]), 3));
          const line = new THREE.LineSegments(geometry, material);
          line.computeLineDistances();
          line.renderOrder = 998;
          line.frustumCulled = false;
          line.userData.silhouette = true; // свой пунктир: в общий пунктир каркаса не попадает
          model.add(line);
        }
      }
      const mesh = (positions: number[], material: THREE.Material) => {
        if (!positions.length) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.computeVertexNormals();
        const object = new THREE.Mesh(geo, material);
        object.frustumCulled = false;
        object.userData.escalatorMaterial = material;
        model.add(object);
      };
      if (nosing.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(nosing, 3));
        const lines = new THREE.LineSegments(geo, item.pale ? STAIRS_PALE_NOSING : STAIRS_NOSING);
        lines.frustumCulled = false;
        model.add(lines);
      }
      mesh(treads, item.pale ? ESCALATOR_PALE_BELT : ESCALATOR_BELT);
      mesh(risers, item.pale ? ESCALATOR_PALE_STEP : ESCALATOR_STEP);
      mesh(body, item.pale ? ESCALATOR_PALE_SIDE : ESCALATOR_SIDE);
      mesh(balustrades, item.pale ? ESCALATOR_PALE_BALUSTRADE : ESCALATOR_BALUSTRADE);
    }
  }

  /**
   * Лестница по прямой линии: ступени-полосы поперёк линии (обрезанные контуром площади, если он есть) на тонкой
   * наклонной плите, перила по обеим сторонам. Высота подступенька — подъём / число ступеней.
   */
  private drawStairs(model: THREE.Group, item: EscalatorItem, pts: [number, number][], length: number, g: MeshGroup) {
    const H = item.top - item.bottom, count = stairsCount(item), run = length / count;
    // Ось от нижнего конца к верхнему
    let [a, b] = [pts[0], pts[pts.length - 1]];
    if (item.incline === 'down') [a, b] = [b, a];
    const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length, nx = -uy, ny = ux;
    const half = Math.max(0.25, Math.min(5, item.width / 2));
    const outline = item.outline?.map(g.toLocal);
    const P = (d: number, w: number): [number, number] => [a[0] + ux * d + nx * w, a[1] + uy * d + ny * w];
    // Низ плиты: линия внутренних углов ступеней минус толщина (не ниже нижнего пола)
    const under = (x: number, y: number) => {
      const d = (x - a[0]) * ux + (y - a[1]) * uy;
      return Math.max(item.bottom, item.bottom + H * d / length - STAIRS_SLAB);
    };
    const tris: number[] = [], nosing: number[] = [];
    // Стороны: 0 — меньшее w (справа от подъёма), 1 — большее, 2 — середина. Левая по линии OSM — слева по её ходу
    const hr = item.handrails ?? { left: true, right: true, center: false };
    const up = item.incline !== 'down';
    const railOn = [up ? hr.right : hr.left, up ? hr.left : hr.right, hr.center];
    const rails: [number, number, number][][] = [[], [], []];
    for (let i = 0; i < count; i++) {
      const d0 = i * run, d1 = (i + 1) * run, z = item.bottom + H * (i + 1) / count;
      let rings: [number, number][][];
      if (outline) {
        // Полоса d0…d1 по оси: контур, отсечённый двумя полуплоскостями (устойчиво, без polygon-clipping)
        const along = (p: [number, number]) => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
        const clip = (ring: [number, number][], keep: (d: number) => number) => {
          const out: [number, number][] = [];
          for (let k = 0; k < ring.length; k++) {
            const p = ring[k], q = ring[(k + 1) % ring.length], fp = keep(along(p)), fq = keep(along(q));
            if (fp >= 0) out.push(p);
            if (fp * fq < 0) { const t = fp / (fp - fq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
          }
          return out;
        };
        rings = [clip(clip(outline, (d) => d - d0), (d) => d1 - d)];
      } else rings = [[P(d0, -half), P(d1, -half), P(d1, half), P(d0, half)]];
      let lo = Infinity, hi = -Infinity;
      for (const ring of rings) {
        if (ring.length < 3) continue;
        // Верх ступени
        for (const t of THREE.ShapeUtils.triangulateShape(ring.map(([x, y]) => new THREE.Vector2(x, y)), []))
          for (const k of t) tris.push(ring[k][0], ring[k][1], z);
        // Боковые грани до низа плиты, и низ
        for (let k = 0; k < ring.length; k++) {
          const [px, py] = ring[k], [qx, qy] = ring[(k + 1) % ring.length];
          const zp = under(px, py), zq = under(qx, qy);
          tris.push(px, py, zp, qx, qy, zq, qx, qy, z, px, py, zp, qx, qy, z, px, py, z);
          const w = (px - a[0]) * nx + (py - a[1]) * ny;
          lo = Math.min(lo, w); hi = Math.max(hi, w);
        }
        for (const t of THREE.ShapeUtils.triangulateShape(ring.map(([x, y]) => new THREE.Vector2(x, y)), []))
          for (const k of t) tris.push(ring[k][0], ring[k][1], under(ring[k][0], ring[k][1]));
      }
      if (lo > hi) continue;
      { const [x0, y0] = P(d0, lo), [x1, y1] = P(d0, hi); nosing.push(x0, y0, z + 0.003, x1, y1, z + 0.003); }
      // Перила: по краю полосы ступени, 0,9 м над ней
      const dm = (d0 + d1) / 2;
      for (const [side, w] of [[0, lo + 0.04], [1, hi - 0.04], [2, (lo + hi) / 2]] as const) {
        if (!railOn[side]) continue;
        const [x, y] = P(dm, w);
        if (!rails[side].length) { const [x0, y0] = P(d0 + 0.05, w); rails[side].push([x0, y0, z], [x0, y0, z + 0.9]); }
        rails[side].push([x, y, z + 0.9]);
        if (i === count - 1) { const [x1, y1] = P(d1 - 0.05, w); rails[side].push([x1, y1, z + 0.9], [x1, y1, z]); }
      }
    }
    if (tris.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(tris, 3));
      geo.computeVertexNormals();
      const material = item.pale ? STAIRS_PALE : STAIRS_MATERIAL;
      const mesh = new THREE.Mesh(geo, material);
      mesh.frustumCulled = false;
      mesh.userData.escalatorMaterial = material;
      mesh.renderOrder = STAIRS_ORDER;
      model.add(mesh);
    }
    // Смотрим с наземного этажа: подземная часть марша видна только сверху, через проём, — с боков её закрывает земля
    if (this.level && this.level.floor >= -0.01 && item.bottom < -0.01) {
      const ring = outline ?? [P(0, -half), P(length, -half), P(length, half), P(0, half)];
      const z0 = item.bottom - 0.3, z1 = Math.min(0, item.top) - 0.01, earth: number[] = [];
      // Только стороны вдоль наружной стены здания: внутри (атриум, соседний марш) земли нет
      const shell: [number, number][][] = g.items.flatMap((it) => it.feature.polygons.map((p) => p.outer.map(g.toLocal)));
      const nearShell = (x: number, y: number) => shell.some((r) => r.some((a, i) => {
        const b = r[(i + 1) % r.length], ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / l2)) : 0;
        return Math.hypot(x - a[0] - ux * t, y - a[1] - uy * t) < 1;
      }));
      for (let k = 0; k < ring.length; k++) {
        const [px, py] = ring[k], [qx, qy] = ring[(k + 1) % ring.length];
        if (!nearShell((px + qx) / 2, (py + qy) / 2)) continue;
        // Чуть наружу от марша, чтобы не спорить по глубине с его боками
        const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
        const out = (x: number, y: number): [number, number] => { const d = Math.hypot(x - cx, y - cy) || 1; return [x + (x - cx) / d * 0.03, y + (y - cy) / d * 0.03]; };
        const [ax, ay] = out(px, py), [bx, by] = out(qx, qy);
        earth.push(ax, ay, z0, bx, by, z0, bx, by, z1, ax, ay, z0, bx, by, z1, ax, ay, z1);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(earth, 3));
      const mesh = new THREE.Mesh(geo, STAIRS_EARTH);
      mesh.visible = earth.length > 0;
      mesh.frustumCulled = false;
      mesh.renderOrder = STAIRS_ORDER - 1;
      mesh.raycast = () => {};
      model.add(mesh);
    }
    if (nosing.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(nosing, 3));
      const lines = new THREE.LineSegments(geo, item.pale ? STAIRS_PALE_NOSING : STAIRS_NOSING);
      lines.frustumCulled = false;
      lines.renderOrder = STAIRS_ORDER;
      model.add(lines);
    }
    const canvas = this.map!.getCanvas(), dpr = canvas.width / Math.max(1, canvas.clientWidth);
    const rail = item.pale ? STAIRS_PALE_RAIL : STAIRS_RAIL;
    rail.linewidth = 3 * dpr; rail.resolution.set(canvas.width, canvas.height);
    ESCALATOR_SELECTED_HANDRAIL.linewidth = 5 * dpr;
    ESCALATOR_SELECTED_HANDRAIL.resolution.set(canvas.width, canvas.height);
    for (const r of rails) {
      if (r.length < 2) continue;
      const geometry = new LineGeometry();
      geometry.setPositions(r.flat());
      const line = new Line2(geometry, rail);
      line.frustumCulled = false;
      line.userData.escalatorMaterial = rail;
      line.renderOrder = STAIRS_ORDER;
      model.add(line);
    }
  }

  /**
   * План этажа: стены помещений и стены-линии с проёмами, полы по видам, крышки колонн; pale — бледный (этаж под вторым светом).
   * Стены и крышки не выше оболочки здания (shell): под скатом крыши стена срезается по скату.
   */
  /** Бледные планы нижних этажей (видны сквозь второй свет): готовая геометрия по ключу входных данных, последние сверху. */
  private palePlans = new Map<string, { group: THREE.Group; occluders: number[]; blockers: number[] }>();
  /** Торцы площадок бледных планов: по ключу плана и пустотам выбранного этажа. */
  private paleLedges = new Map<string, { meshes: THREE.Object3D[]; blockers: number[] }>();

  private drawPlan(root: THREE.Group, g: MeshGroup, items: IndoorItem[], doorList: LonLat[], top: number, pale: boolean, shell?: Shell, ownVoids?: LonLat[][][]) {
    if (!items.length) return;
    const all = this.level?.escalators ?? [];
    if (!pale) {
      this.drawPlanBody(root, g, items, doorList, top, false, shell, all, this.level?.voids);
      this.drawLedges(root, g, items, false, ownVoids);
      return;
    }
    // Нижний этаж при переключении верхних не меняется — его план берём из кеша. Эскалаторы — только задевающие этаж
    // (проём в стенах — до 2 м над ступенями, вырез в полу — где короб проходит сквозь пол): с остальными план тот же
    const floor = items[0].z;
    const escalators = (this.level?.cutEscalators ?? all).filter((e) => e.bottom - 0.7 <= top && e.top + 2.05 >= floor - 0.1);
    const doorModels = [...this.doors, ...(this.level?.below ?? []).flatMap((b) => b.doorModels ?? [])]
      .filter((d) => Math.abs(d.z - floor) < 0.1).map((d) => `${d.key}@${this.doorAt(d).join(',')}:${JSON.stringify(d.tags ?? {})}`);
    const key = [objId(g), shell ? objId(shell) : 0, top, +this.graphics.edges, +glassEnabled,
      items.map((it) => `${it.key}:${it.kind}:${it.z}:${objId(it.polygons)}:${+!!it.line}:${it.colour ?? ''}:${it.paint ?? ''}:${it.doorWidth ?? ''}:${+!!it.shaft}:${+!!it.noFloor}:${+!!it.cutOnly}:${+!!it.areaLedge}:${+!!it.linearWall}:${+!!it.railing}:${it.railingHeight??1.1}:${+!!it.counter}:${+!!it.glass}:${+!!it.fence}`).join(','),
      doorList.map((d) => d.join(',')).join(';'), doorModels.join(';'),
      JSON.stringify([this.level?.windows,(this.level?.below??[]).map(b=>b.windows),this.level?.doorCuts,...(this.level?.below??[]).map(b=>b.doorCuts),ownVoids,this.level?.items.map(it=>[it.key,it.noFloor]),g.items.filter(it=>this.openRoofInPlan(g,it)).map(it=>it.feature.key)]),
      escalators.map((e) => `${e.key}:${e.bottom}:${e.top}:${e.width}:${e.incline}:${e.noHole ? 1 : 0}:${objId(e.line)}`).join(',')].join('|');
    let plan = this.palePlans.get(key);
    if (plan) {
      this.palePlans.delete(key);
      for (const v of plan.occluders) this.indoorEdgeOccluders.push(v);
      this.indoorGlassBlockers = this.indoorGlassBlockers.concat(plan.blockers);
    } else {
      const group = new THREE.Group();
      group.userData.indoorBelow = true;
      const occ = this.indoorEdgeOccluders.length, blk = this.indoorGlassBlockers.length;
      this.drawPlanBody(group, g, items, doorList, top, true, shell, escalators, ownVoids);
      plan = { group, occluders: this.indoorEdgeOccluders.slice(occ), blockers: this.indoorGlassBlockers.slice(blk) };
    }
    this.palePlans.set(key, plan);
    // Этажей бывает десяток с лишним; больше — старые вон
    while (this.palePlans.size > PALE_PLAN_CACHE) {
      const [old, entry] = this.palePlans.entries().next().value!;
      this.palePlans.delete(old);
      disposePlanGroup(entry.group);
    }
    root.add(plan.group);
    // Торцы площадок зависят ещё и от пустот выбранного этажа
    const lowerWallsKey = (this.level?.below ?? []).map(b => `${b.cut}:${b.items.map(it => `${it.key}:${it.kind}:${it.z}:${objId(it.polygons)}:${+!!it.line}:${+!!it.cutOnly}`).join(',')}`).join(';');
    const ledgeKey = `${key}|${(ownVoids ?? []).map(objId).join(',')}|${(this.level?.voids ?? []).map(objId).join(',')}|${lowerWallsKey}`;
    let ledges = this.paleLedges.get(ledgeKey);
    if (ledges) {
      this.paleLedges.delete(ledgeKey);
      this.indoorGlassBlockers = this.indoorGlassBlockers.concat(ledges.blockers);
    } else {
      const group = new THREE.Group();
      const blk = this.indoorGlassBlockers.length;
      timed('этажи: торцы площадок', () => this.drawLedges(group, g, items, true, ownVoids));
      ledges = { meshes: [...group.children], blockers: this.indoorGlassBlockers.slice(blk) };
    }
    this.paleLedges.set(ledgeKey, ledges);
    while (this.paleLedges.size > PALE_PLAN_CACHE * 2) {
      const [old, entry] = this.paleLedges.entries().next().value!;
      this.paleLedges.delete(old);
      for (const m of entry.meshes) disposePlanGroup(m);
    }
    for (const m of ledges.meshes) root.add(m);
  }

  /** Нижняя грань свободного края площадки над пустотой (торец перекрытия). Зависит от пустот выбранного этажа — не кешируется. */
  private drawLedges(root: THREE.Group, g: MeshGroup, items: IndoorItem[], pale: boolean, ownVoids?: LonLat[][][]) {
    // Проверяем площадки после всех стен, включая стены помещений: дверь в стене не считается свободным краем.
    const ledgeWalls = new Map<string, PlanSeg[]>();
    const addLedgeWall = (a: Pt, b: Pt) => {
      const s: PlanSeg = [...a, ...b];
      for (const c of planCells(...s, 0)) (ledgeWalls.get(c) ?? ledgeWalls.set(c, []).get(c)!).push(s);
    };
    if (items.some((it) => it.kind === 'area' && it.areaLedge)) {
      const floor = items[0].z;
      for (const bi of g.items) {
        if (g.hidden.has(bi.feature.key) || strokeOnly(g, bi) || thinItem(bi)) continue;
        const h = computeHeights(bi.tags);
        if ((g.lift?.get(bi.feature.key) ?? h.min) > floor + 0.1 || h.wallTop <= floor + 0.1) continue;
        for (const p of g.renderFootprints?.get(bi.feature.key) ?? bi.feature.polygons) for (const r of [p.outer, ...p.inners]) {
          const ring = r.map(g.toLocal);
          for (let i = 0; i < ring.length; i++) addLedgeWall(ring[i], ring[(i + 1) % ring.length]);
        }
      }
      // Стена нижнего этажа, доходящая до пола площадки, уже закрывает торец плиты.
      // Учитываем её отрезки тем же способом, что стены текущего этажа: частичное
      // совпадение убирает только перекрытый участок, а не весь свободный край.
      const belowWalls = (this.level?.below ?? []).filter(b => b.cut >= floor - 1e-3)
        .flatMap(b => b.items.filter(it => it.z < floor - 1e-3 && !it.cutOnly));
      for (const it of [...items, ...belowWalls]) if (it.kind === 'room' || it.kind === 'wall' || it.kind === 'column') {
        for (const p of it.polygons) for (const r of it.line ? [p.outer] : [p.outer, ...p.inners]) {
          const ring = r.map(g.toLocal), n = it.line ? ring.length - 1 : ring.length;
          for (let i = 0; i < n; i++) addLedgeWall(ring[i], ring[(i + 1) % ring.length]);
        }
      }
    }
    // Пол самого нижнего этажа ни над чем не висит: торца плиты под ним не видно (подземный переход: полоса под −1)
    const bottomZ = Math.min(this.level!.floor, ...(this.level!.below ?? []).map((b) => b.items.reduce((m, i) => Math.min(m, i.z), Infinity)),
      ...(this.level!.boxes ?? []).map((b) => b.bottom));
    for (const it of items) {
      if (it.kind !== 'area' || !it.areaLedge || it.line || it.z <= bottomZ + 1e-3) continue;
      const floorVoids = ownVoids ?? (Math.abs(it.z - this.level!.floor) < 1e-3 ? this.level!.voids ?? []
        : (this.level!.voidCuts ?? []).filter((c) => c.zs.some((z) => Math.abs(z - it.z) < 1e-3)).flatMap((c) => c.polygon));
      // Самый нижний видимый этаж может не иметь собственного проёма. Его свободный край всё равно
      // виден из атриума сверху; соседний размеченный пол, в отличие от пустоты, исключает торец.
      const voids = pale ? [...floorVoids, ...(this.level!.voids ?? [])] : floorVoids;
      if (!voids.length) continue;
      const localVoids = voids.map(([outer, ...holes]) => ({ outer: outer.map(g.toLocal), inners: holes.map((r) => r.map(g.toLocal)) }));
      const adjacentFloors = items.filter((f) => !f.line && (f.kind === 'area' || f.kind === 'room' || f.kind === 'corridor'))
        .flatMap((f) => f.polygons.map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) })));
      const pos: number[] = [];
      for (const p of it.polygons) {
        const underside = areaLedgeTriangles({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) },
          localVoids, planFloorZ(it), (a, b) => {
            const near = new Set<PlanSeg>();
            for (const c of planCells(...a, ...b, WALL_MERGE_DIST)) for (const s of ledgeWalls.get(c) ?? []) near.add(s);
            return uncoveredSpans(...a, ...b, near);
          }, adjacentFloors);
        for (const v of underside) pos.push(v);
      }
      if (!pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, pale ? INDOOR_PALE_WALL : INDOOR_SLAB_MATERIAL);
      mesh.name = 'indoor-area-underside';
      mesh.userData.key = it.key;
      mesh.frustumCulled = false;
      root.add(mesh);
      this.indoorGlassBlockers = this.indoorGlassBlockers.concat(pos);
    }
  }

  private drawPlanBody(root: THREE.Group, g: MeshGroup, items: IndoorItem[], doorList: LonLat[], top: number, pale: boolean, shell: Shell | undefined, escalators: NonNullable<IndoorLevel['escalators']>, floorVoids?: LonLat[][][]) {
    const capPos: number[] = [], floorPos: number[] = [], floorCol: number[] = [], cutPos: number[] = [];
    const white = new THREE.Color(0xffffff);
    const fill = (outer: Pt[], holes: Pt[][], z: number | ((x: number, y: number) => number), colour?: number) => {
      const v2 = (r: Pt[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
      const contour = v2(outer), hs = holes.map(v2);
      if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
      for (const h of hs) if (!THREE.ShapeUtils.isClockWise(h)) h.reverse();
      const pts = [...contour, ...hs.flat()];
      const c = colour === undefined ? undefined : new THREE.Color(colour);
      // Сечение у соседа — серым, как его толстые линии (чёрное пополам с белым на экране почти белое)
      if (c && pale) { if (this.contextPlanning && colour === 0x000000) c.copy(CONTEXT_CAP_MATERIAL.color); else c.lerp(white, PALE_MIX); }
      const cut = colour === 0x000000 && !pale;
      for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) {
        if (cut) { cutPos.push(pts[i].x, pts[i].y, typeof z === 'number' ? z : z(pts[i].x, pts[i].y)); continue; }
        (c ? floorPos : capPos).push(pts[i].x, pts[i].y, typeof z === 'number' ? z : z(pts[i].x, pts[i].y));
        if (c) floorCol.push(c.r, c.g, c.b);
      }
    };
    const finish = () => {
      for (const [pos, col, mat] of [[capPos, undefined, this.contextPlanning ? CONTEXT_CAP_MATERIAL : pale ? INDOOR_PALE_WALL : INDOOR_CAP_MATERIAL], [floorPos, floorCol, pale ? INDOOR_PALE_FLOOR_MATERIAL : INDOOR_FLOOR_MATERIAL]] as const) {
        if (!pos.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        if (col) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        geo.computeVertexNormals();
        const tint = col && !pale && this.level
          ? rasterFloorMaterial(mat, () => this.underlays.floorImages(g.model, this.level?.floor ?? NaN)) : undefined;
        const mesh = new THREE.Mesh(geo, tint?.material ?? mat);
        if (tint) { mesh.onBeforeRender = tint.update; mesh.userData.rasterFloor = true; }
        mesh.frustumCulled = false;
        root.add(mesh);
      }
      if (cutPos.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(cutPos, 3));
        const mesh = new THREE.Mesh(geo, INDOOR_CUT_CAP_MATERIAL);
        mesh.name = 'indoor-cut-cap';
        mesh.frustumCulled = false;
        root.add(mesh);
      }
    };
    // Сначала этажи целиком, затем площадки, коридоры и помещения — каждый следующий чуть выше
    const order = PLAN_ORDER;
    const floorZ = planFloorZ;
    const floorLevel = items[0]?.z ?? 0;
    const floorPolygons = items.filter(it => !it.line && it.kind !== 'wall' && it.kind !== 'column' && !it.shaft && !it.noFloor)
      .flatMap(it => it.polygons.map(p => ({ it, p, outer: p.outer.map(g.toLocal), inners: p.inners.map(r => r.map(g.toLocal)), z: floorZ(it) })));
    const visibleFloors = partitionFloors(floorPolygons, 0.1);
    // Под моделью эскалатора, проходящей сквозь пол, — вырез (площадка не ложится на пол, короб уходит вниз)
    const shaftHoles = items.filter(it => it.shaft).flatMap(it => it.polygons.map(p =>
      [p.outer, ...p.inners].map(r => { const l = r.map(g.toLocal); return [...l, l[0]]; }) as ClipMulti[number]));
    // Бассейн — тоже вырез: пол (и свой, и площадок под ним) уходит чашей вниз
    const pools = items.filter(it => it.pool && !it.line);
    const poolHoles = pools.flatMap(it => it.polygons.map(p =>
      [p.outer, ...p.inners].map(r => { const l = r.map(g.toLocal); return [...l, l[0]]; }) as ClipMulti[number]));
    const voidFloorHoles = (floorVoids ?? []).map(poly => poly.map(r => {const points=r.map(g.toLocal);return [...points,points[0]];}));
    const ownEscalatorHoles = escalatorFloorHoles(drawnEscalatorOpenings(items, escalators.map(e => ({ ...e, line: e.line.map(g.toLocal), outline: e.outline?.map(g.toLocal) })), g.toLocal).auto, items[0]?.z ?? 0);
    const escalatorHoles = [...voidFloorHoles, ...ownEscalatorHoles, ...shaftHoles, ...poolHoles];
    // Вырезы — только у кусков пола рядом с ними (кусков сотни, polygon-clipping платит за каждый)
    const holeBox = (r: Pt[]) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
    const holeBoxes = escalatorHoles.map((h) => holeBox(h[0] as Pt[]));
    if (escalatorHoles.length) visibleFloors.forEach((pieces, i) => {
      visibleFloors[i] = pieces.flatMap(f => {
        const [x0, y0, x1, y1] = holeBox(f.outer);
        const near = escalatorHoles.filter((_, k) => { const q = holeBoxes[k]; return q[0] <= x1 && q[2] >= x0 && q[1] <= y1 && q[3] >= y0; });
        if (!near.length) return [f];
        return polygonClipping.difference([[...f.outer, f.outer[0]], ...f.inners.map(r => [...r, r[0]])] as ClipMulti[number], near)
          .map(p => ({ outer: p[0].slice(0, -1) as Pt[], inners: p.slice(1).map(r => r.slice(0, -1) as Pt[]), z: f.z }));
      });
    });
    const floorPieces = new Map(floorPolygons.map((entry,i) => [entry.p, visibleFloors[i]]));
    const lines: number[] = [];
    const walls: number[] = [];
    /** Стеклянные полотна дверей (material=glass). */
    const glassPanels: number[] = [];
    /** Цвета вершин стен: каждая сторона — цветом помещения, в которое смотрит. */
    const wallCols: number[] = [];
    /** Стены indoor на фасадных рёбрах оболочки (рисуются поверх фасада) и их цвета. */
    const facadeWalls: number[] = [], facadeWallCols: number[] = [];
    /** Фасадные рёбра оболочки, на которых стоит стена indoor (indoor=wall или сторона помещения): фасад ей уступает. */
    const indoorFacade: [number, number, number, number][] = [];
    const onIndoorFacade = (ax: number, ay: number, bx: number, by: number) => indoorFacade.some(([px, py, qx, qy]) => {
      const dx = qx - px, dy = qy - py, l = Math.hypot(dx, dy);
      if (l < 1e-6) return false;
      const off = (x: number, y: number) => Math.abs((x - px) * dy - (y - py) * dx) / l, at = (x: number, y: number) => ((x - px) * dx + (y - py) * dy) / l;
      return off(ax, ay) < 0.01 && off(bx, by) < 0.01 && Math.min(at(ax, ay), at(bx, by)) > -0.01 && Math.max(at(ax, ay), at(bx, by)) < l + 0.01;
    });
    /** Цветные грани помещений на фасаде (FACADE_TINT_MATERIAL). */
    const tintWalls: number[] = [], tintCols: number[] = [];
    // Полы с цветом назначения (локальные кольца, габарит; помещения раньше коридоров и площадок — меньшие сверху)
    const tinted = items.filter((it) => it.colour !== undefined && !it.line && !it.cutOnly).sort((a, b) => order.indexOf(b.kind) - order.indexOf(a.kind))
      .flatMap((it) => it.polygons.map((p) => {
        const outer = p.outer.map(g.toLocal), holes = p.inners.map((h) => h.map(g.toLocal));
        const box = outer.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
        return { outer, holes, box, colour: new THREE.Color(it.colour!) };
      }));
    // Сетка 8 м по рамкам цветных помещений: на вокзале их тысяча с лишним, а стен — тысячи кусков. Списки в ячейках
    // — в порядке tinted (приоритет вида), так что sideColour берёт то же помещение, что и полный перебор
    const TINT_CELL = 8, tintGrid = new Map<number, number[]>();
    const tintKey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
    tinted.forEach((t, k) => {
      for (let i = Math.floor(t.box[0] / TINT_CELL); i <= Math.floor(t.box[2] / TINT_CELL); i++)
        for (let j = Math.floor(t.box[1] / TINT_CELL); j <= Math.floor(t.box[3] / TINT_CELL); j++) {
          const c = tintKey(i, j); const l = tintGrid.get(c); if (l) l.push(k); else tintGrid.set(c, [k]);
        }
    });
    const tintNear = (x0: number, y0: number, x1: number, y1: number): number[] => {
      const i0 = Math.floor(Math.min(x0, x1) / TINT_CELL), i1 = Math.floor(Math.max(x0, x1) / TINT_CELL);
      const j0 = Math.floor(Math.min(y0, y1) / TINT_CELL), j1 = Math.floor(Math.max(y0, y1) / TINT_CELL);
      if (i0 === i1 && j0 === j1) return tintGrid.get(tintKey(i0, j0)) ?? [];
      const out = new Set<number>();
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (const k of tintGrid.get(tintKey(i, j)) ?? []) out.add(k);
      return [...out].sort((a, b) => a - b);
    };
    const WHITE_WALL = new THREE.Color(0xffffff);
    /** Доли отрезка a→b, где он пересекает стороны цветных помещений (там может смениться цвет стены). */
    const tintCrossings = (ax: number, ay: number, bx: number, by: number): number[] => {
      const out: number[] = [];
      const dx = bx - ax, dy = by - ay;
      for (const k of tintNear(ax, ay, bx, by)) {
        const t = tinted[k];
        if (Math.max(ax, bx) < t.box[0] || Math.min(ax, bx) > t.box[2] || Math.max(ay, by) < t.box[1] || Math.min(ay, by) > t.box[3]) continue;
        for (const r of [t.outer, ...t.holes]) for (let i = 0; i < r.length; i++) {
          const [cx, cy] = r[i], [ex, ey] = r[(i + 1) % r.length], fx = ex - cx, fy = ey - cy;
          const den = dx * fy - dy * fx;
          if (Math.abs(den) < 1e-12) continue;
          const u = ((cx - ax) * fy - (cy - ay) * fx) / den, v = ((cx - ax) * dy - (cy - ay) * dx) / den;
          if (u > 0 && u < 1 && v >= 0 && v <= 1) out.push(u);
        }
      }
      return out;
    };
    /** Цвет стены со стороны точки (x, y): пол помещения под ней, иначе белый. */
    const sideColour = (x: number, y: number): THREE.Color => {
      for (const k of tintNear(x, y, x, y)) {
        const t = tinted[k];
        if (x < t.box[0] || x > t.box[2] || y < t.box[1] || y > t.box[3]) continue;
        if (pointInLocalRing([x, y], t.outer) && !t.holes.some((h) => pointInLocalRing([x, y], h))) return t.colour;
      }
      return WHITE_WALL;
    };
    // Рёбра стен (опция «рёбра»): низ и вертикали в концах и на изломах — по направлениям стен в каждой точке
    const escalatorCuts = escalators.map(e => ({ ...e, line: e.line.map(g.toLocal), outline: e.outline?.map(g.toLocal) }));
    const openingMasks: number[] = [];
    /** Контур проёмов эскалаторов — добавляется после обрезки рёбер масками (иначе их срежет). */
    const openingEdges: number[] = [];
    const edges: number[] = [];
    const floorContactEdges: number[] = [];
    const cutTopLines: number[] = [];
    const continuingRooms = new Set(!pale ? items.filter(it => it.kind === 'room' && it.noFloor !== false && this.level?.below?.some(b => b.items.some(other => other.key === it.key && other.kind === 'room'))).map(it => it.key) : []);
    let omitFloorSeam = false;
    /** Внешние кольца помещений, проходящих сквозь пол этажа (с этажа ниже или без пола здесь), в локальных метрах. */
    const throughRooms = items.filter((it) => it.kind === 'room' && !it.line && (it.noFloor || continuingRooms.has(it.key)))
      .map((it) => it.polygons.map((p) => p.outer.map(g.toLocal)));
    let facadeFloorEdge = false;
    /** Ребро самого фасада: низ на полу рисуется всегда — и там, где у фасада нет помещения. */
    let facadeOwnFloorEdge = false;
    /** Кусок стены в просвете двери: только для отсечения рёбер — без цветной грани фасада. */
    let doorGap = false;
    let omitCutTop = false;
    const continuesAbove = (it: IndoorItem) => pale && !this.contextPlanning && !!this.level?.items.some(other => other.key === it.key && other.noFloor);
    let linearCutTop = true;
    const edgeSurfaces = new Map<string, number[][]>();
    let edgeOcclusionOnly = false;
    /** Конец стены в точке: направления сторон (dx, dy, длина, верх этой стороны) — у каждой своя высота. */
    const ends = new Map<string, { x: number; y: number; z0: number; z1: number; dirs: [number, number, number, number][] }>();
    const end = (x: number, y: number, z0: number, z1: number, dx: number, dy: number, length: number) => {
      const k = `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
      const e = ends.get(k) ?? { x, y, z0, z1, dirs: [] };
      e.z1 = Math.max(e.z1, z1);
      // Совпадающие стороны соседних полигонов дают одно направление, а не дополнительный излом.
      const same = e.dirs.find(([ex, ey]) => ex * dx + ey * dy > Math.cos(INDOOR_EDGE_TURN));
      if (same) same[3] = Math.max(same[3], z1); else e.dirs.push([dx, dy, length, z1]);
      ends.set(k, e);
    };
    /** Кусок стены; верх — z1a в начале, z1b в конце (под скатом крыши — наклонный). */
    /** jambA/jambB — у конца откос проёма: вертикаль только до перемычки (выше стена сплошная, без шва). */
    // Верх стены-линии с явной высотой (height ниже этажа): стена обычная, в цвет помещения, но ниже
    let wallCap = Infinity;
    /** Рёбра низких стен (стена-полигон с height ниже среза) и их верх. */
    const lowTaken: { s: PlanSeg; top: number; key: string }[] = [];
    let aboveLow = false, lowKey = '', aboveLowTint: THREE.Color | undefined;
    /** Свой цвет рисуемой стены или колонны (colour=*): вместо цвета помещений по сторонам. */
    let ownTint: THREE.Color | undefined;
    const paintOf = (it: IndoorItem) => it.paint && (it.kind === 'wall' || it.kind === 'column') ? parseColour(it.paint) : undefined;
    /** Цвет пространства у низкой стены: первое цветное помещение у любого её ребра (торец прилавка — между ним и помещением). */
    const lowTints = new Map<string, THREE.Color | undefined>();
    const lowTint = (key: string) => {
      if (lowTints.has(key)) return lowTints.get(key);
      const own = lowTaken.filter((l) => l.key === key);
      // Прилавок буквой П обнимает свою площадку: середина его рёбер — внутри неё
      const cx = own.reduce((m, l) => m + l.s[0] + l.s[2], 0) / (2 * own.length || 1), cy = own.reduce((m, l) => m + l.s[1] + l.s[3], 0) / (2 * own.length || 1);
      let found: THREE.Color | undefined = own.length ? sideColour(cx, cy) : undefined;
      if (found === WHITE_WALL) found = undefined;
      if (!found) for (const { s: [ax, ay, bx, by] } of own) {
        const l0 = Math.hypot(bx - ax, by - ay) || 1, mx = (ax + bx) / 2, my = (ay + by) / 2;
        for (const d of [WALL_SIDE_PROBE, -WALL_SIDE_PROBE]) {
          const c = sideColour(mx + (by - ay) / l0 * d, my - (bx - ax) / l0 * d);
          if (c !== WHITE_WALL) { found = c; break; }
        }
        if (found) break;
      }
      lowTints.set(key, found);
      return found;
    };
    const planWindows=this.planWindowsLocal(g,items[0].z);
    const renderedWindows = new Set<LocalWindow>();
    const windowFaces = new Set<string>();
    const slab = (ax: number, ay: number, bx: number, by: number, z0: number, z1a: number, z1b: number, ends = true, jambA = Infinity, jambB = Infinity) => {
      if (z1a > wallCap || z1b > wallCap) { z1a = Math.min(z1a, wallCap); z1b = Math.min(z1b, wallCap); if (Math.max(z1a, z1b) <= z0) return; }
      if (edgeOcclusionOnly) {
        this.indoorEdgeOccluders.push(...cutIndoorWindows([ax, ay, z0, bx, by, z0, bx, by, z1b, ax, ay, z0, bx, by, z1b, ax, ay, z1a],planWindows,[ax,ay],[bx,by]));
        if (facadeOwnFloorEdge && !doorGap) {
          // Стену здания рисует оболочка; изнутри фасад красится в цвет помещения своей гранью в той же плоскости
          const l0 = Math.hypot(bx - ax, by - ay) || 1, ux = (by - ay) / l0, uy = -(bx - ax) / l0;
          for (const side of [1, -1]) {
            // Кусок фасада может выходить за помещение (начинаться в толще стены за углом): цвет — по участкам между
            // пересечениями со сторонами помещений, а не одним по середине куска
            const ox = side * ux * WALL_SIDE_PROBE, oy = side * uy * WALL_SIDE_PROBE;
            const ts = [0, 1, ...tintCrossings(ax + ox, ay + oy, bx + ox, by + oy)].sort((x, y) => x - y);
            for (let i = 0; i < ts.length - 1; i++) {
              const t0 = ts[i], t1 = ts[i + 1];
              if (t1 - t0 < 1e-6) continue;
              const tm = (t0 + t1) / 2;
              const c = sideColour(ax + (bx - ax) * tm + ox, ay + (by - ay) * tm + oy);
              if (c === WHITE_WALL) continue;
              const px = ax + (bx - ax) * t0, py = ay + (by - ay) * t0, qx = ax + (bx - ax) * t1, qy = ay + (by - ay) * t1;
              const za = z1a + (z1b - z1a) * t0, zb = z1a + (z1b - z1a) * t1;
              const face = side > 0
                ? [px, py, z0, qx, qy, z0, qx, qy, zb, px, py, z0, qx, qy, zb, px, py, za]
                : [px, py, z0, qx, qy, zb, qx, qy, z0, px, py, z0, px, py, za, qx, qy, zb];
              const cutFace = cutIndoorWindows(face,planWindows,[px,py],[qx,qy]);
              for (const value of cutFace) tintWalls.push(value);
              for (let k = 0; k < cutFace.length/3; k++) tintCols.push(c.r, c.g, c.b);
            }
          }
        }
        // A facade can own the wall face, but the indoor wall still owns its
        // floor contact. Preserve that edge without recreating the face.
        if (facadeOwnFloorEdge ? Math.abs(z0 - floorLevel) < 1e-3
          : facadeFloorEdge && !omitFloorSeam && Math.abs(z0 - floorLevel) < 1e-3 && !uncovered(ax, ay, bx, by).length) {
          const z = z0;
          // Низ по фасаду уже нарисован самим фасадом — стене помещения остаются только участки вне фасада.
          const spans: [number, number][] = facadeOwnFloorEdge ? [[0, 1]] : uncovered(ax, ay, bx, by, facadeFloor.near(ax, ay, bx, by));
          for (const [t0, t1] of spans)
            floorContactEdges.push(ax + (bx - ax) * t0, ay + (by - ay) * t0, z, ax + (bx - ax) * t1, ay + (by - ay) * t1, z);
        }
        return;
      }
      // Две грани: лицевая смотрит вправо от a→b, обратная — влево; у каждой цвет помещения со своей стороны
      const faces = [
        [ax, ay, z0, bx, by, z0, bx, by, z1b, ax, ay, z0, bx, by, z1b, ax, ay, z1a],
        [ax, ay, z0, bx, by, z1b, bx, by, z0, ax, ay, z0, ax, ay, z1a, bx, by, z1b],
      ];
      const l0 = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / l0 * WALL_SIDE_PROBE, ny = -(bx - ax) / l0 * WALL_SIDE_PROBE;
      const masks = escalatorOpeningMasks(faces[0], escalatorCuts);
      for (const value of masks) openingMasks.push(value);
      // Длинная грань (сторона толстой стены вдоль нескольких помещений) — цвет по участкам между пересечениями
      // со сторонами помещений, а не один по середине: иначе кусок у угла комнаты берёт цвет соседа
      const ts = [...new Set([0, 1, ...tintCrossings(ax + nx, ay + ny, bx + nx, by + ny), ...tintCrossings(ax - nx, ay - ny, bx - nx, by - ny)])].sort((x, y) => x - y);
      for (let i = 0; i < ts.length - 1; i++) {
        const t0 = ts[i], t1 = ts[i + 1];
        if (t1 - t0 < 1e-6) continue;
        const px = ax + (bx - ax) * t0, py = ay + (by - ay) * t0, qx = ax + (bx - ax) * t1, qy = ay + (by - ay) * t1;
        const za = z1a + (z1b - z1a) * t0, zb = z1a + (z1b - z1a) * t1;
        const mx = (px + qx) / 2, my = (py + qy) / 2;
        // Над низкой стеной (прилавок) рядом с гранью — сама стена: цвет помещения ищем дальше, за её толщиной
        const probe = (sx: number, sy: number) => { if (!aboveLow) return sideColour(mx + sx, my + sy);
          if (aboveLowTint) return aboveLowTint;
          // …и вдоль: прилавок буквой П — над его торцом помещение лежит сбоку, не напротив
          const ux = (qx - px) / (Math.hypot(qx - px, qy - py) || 1), uy = (qy - py) / (Math.hypot(qx - px, qy - py) || 1);
          for (const k of [1, 4, 10, 20, 40]) for (const l of [0, 0.5, -0.5, 1, -1, 2, -2]) {
            const c = sideColour(mx + sx * k + ux * l, my + sy * k + uy * l); if (c !== WHITE_WALL) return c; }
          return WHITE_WALL; };
        const colours = ownTint ? [ownTint, ownTint] : [probe(nx, ny), probe(-nx, -ny)];
        const part = ts.length === 2 ? faces : [
          [px, py, z0, qx, qy, z0, qx, qy, zb, px, py, z0, qx, qy, zb, px, py, za],
          [px, py, z0, qx, qy, zb, qx, qy, z0, px, py, z0, px, py, za, qx, qy, zb],
        ];
        const front = !pale && indoorFacade.length > 0 && onIndoorFacade(px, py, qx, qy);
        for (let side = 0; side < 2; side++) {
          const face = cutIndoorWindows(masks.length ? trimCoplanarWalls(part[side], masks) : part[side],planWindows,[px,py],[qx,qy]);
          for (const value of face) (front ? facadeWalls : walls).push(value);
          const c = colours[side];
          for (let k = 0; k < face.length / 3; k++) (front ? facadeWallCols : wallCols).push(c.r, c.g, c.b);
        }
      }
      for (const w of planWindows) {
        // Solid openings own their two contour planes. Nearby room faces may
        // be angled or offset and must not generate another projected frame.
        if(w.polygon?.length===4)continue;
        const cut = windowOnWall(w,[ax,ay],[bx,by]); if (!cut || ('overlay' in cut && cut.overlay)) continue;
        const dx=bx-ax,dy=by-ay,len=Math.hypot(dx,dy); if(len<1e-8)continue;
        const t=((cut.x-ax)*dx+(cut.y-ay)*dy)/(len*len),half=cut.width/2/len;
        if(t+half<=0||t-half>=1||Math.abs((cut.x-ax)*dy-(cut.y-ay)*dx)/len>0.15)continue;
        if(cut.z>=Math.min(z1a,z1b)||cut.z+cut.height<=z0)continue;
        const signature = `${w.key}:${cut.x.toFixed(4)},${cut.y.toFixed(4)}`;
        if(windowFaces.has(signature))continue;
        windowFaces.add(signature);
        const lines:number[]=[],pane:number[]=[];
        windowPane({p:[cut.x,cut.y],t:[dx/len,dy/len],n:[dy/len,-dx/len],z:cut.z,width:cut.width,height:cut.height,outline:cut.outline},
          parsePanes(w.tags?.['window:panes']),0,pane,lines);
        if(this.graphics.edges) openingEdges.push(...lines);
        if(this.graphics.edges&&this.map&&!pale){
          const contour:number[]=[];
          windowPane({p:[cut.x,cut.y],t:[dx/len,dy/len],n:[dy/len,-dx/len],z:cut.z,width:cut.width,height:cut.height,outline:cut.outline},[1,1],0,undefined,contour);
          const geometry=new LineSegmentsGeometry();geometry.setPositions(contour);
          const canvas=this.map.getCanvas(),dpr=canvas.width/Math.max(1,canvas.clientWidth);
          const material=new LineMaterial({color:0x000000,linewidth:2*dpr,depthWrite:false});material.resolution.set(canvas.width,canvas.height);
          const stroke=new LineSegments2(geometry,material);stroke.name='indoor-window-contour';stroke.frustumCulled=false;stroke.renderOrder=999;
          if(w.polygon?.length===4){
            const p=w.polygon,center=new THREE.Vector2(...p[0]).add(new THREE.Vector2(...p[1])).add(new THREE.Vector2(...p[2])).add(new THREE.Vector2(...p[3])).multiplyScalar(.25);
            const normal=new THREE.Vector2(cut.x-center.x,cut.y-center.y).normalize();
            stroke.userData.windowFace={center,normal};stroke.position.set(normal.x*(HIGHLIGHT_LIFT+.001),normal.y*(HIGHLIGHT_LIFT+.001),0);this.windowContours.add(stroke);
          }
          root.add(stroke);
        }
        if(w.key&&!pale){
          const faces=this.windowPickSurfaces.get(w.key)??[];faces.push(...pane);this.windowPickSurfaces.set(w.key,faces);
          const outlines=this.doorOpeningEdges.get(w.key)??new Map<string,number[]>();outlines.set(signature,lines);this.doorOpeningEdges.set(w.key,outlines);
        }
        if(!renderedWindows.has(w)){
          renderedWindows.add(w);
          // Keep the plan aperture clear; pane triangles are only used for picking.
        }
      }
      // Use the same 2 px cut outline for linear walls and solid polygon faces.
      // У нижнего этажа верх среза — в плоскости пола выбранного: обводка просвечивала бы сквозь него
      if (!omitCutTop && (!pale || (this.contextPlanning && !this.contextLower))) cutTopLines.push(ax, ay, z1a, bx, by, z1b);
      if (!this.graphics.edges) return;
      if (masks.length) for (const value of escalatorOpeningOutline(faces[0], masks)) openingEdges.push(value);
      // Реальные грани после вырезания дверей: конец соседней стены внутри
      // сплошной грани не должен оставлять вертикальный шов.
      for (let x = Math.floor(Math.min(ax, bx) / 4); x <= Math.floor(Math.max(ax, bx) / 4); x++)
        for (let y = Math.floor(Math.min(ay, by) / 4); y <= Math.floor(Math.max(ay, by) / 4); y++) {
          const key = `${x},${y}`;
          (edgeSurfaces.get(key) ?? edgeSurfaces.set(key, []).get(key)!).push([ax, ay, bx, by, z0, z1a, z1b]);
        }
      const zEdge = z0;
      if (!omitFloorSeam) {
        const target=Math.abs(z0-floorLevel)<1e-3?floorContactEdges:edges;
        target.push(ax, ay, zEdge, bx, by, zEdge);
      }
      if (!ends) return; // перемычка над проёмом: вертикали дают откосы соседних кусков
      const l = Math.hypot(bx - ax, by - ay) || 1;
      end(ax, ay, z0, Math.min(z1a, jambA), (bx - ax) / l, (by - ay) / l, l);
      end(bx, by, z0, Math.min(z1b, jambB), (ax - bx) / l, (ay - by) / l, l);
    };
    // Resolve metadata and local coordinates once, rather than scanning every door for each wall/door pair.
    const metadata = (this.contextPlanning ? [] : [...this.doors, ...(this.level?.below ?? []).flatMap(b => b.doorModels ?? [])]).map(d => ({ key: d.key, at: g.toLocal(this.doorAt(d)), z: d.z, diameter: revolvingDoorDiameter(d.tags), width: tagWidth(d.tags), height: doorHeight(d.tags), glass: d.tags?.material === 'glass' }));
    /** Ширина двери: тег width, иначе самая узкая из помещений, на стене которых она стоит, иначе DOOR_WIDTH. */
    const narrowRings = items.filter(it => it.doorWidth).flatMap(it => it.polygons.flatMap(p => [p.outer, ...p.inners].map(r => ({ ring: r.map(g.toLocal), width: it.doorWidth! }))));
    const roomDoorWidth = (p: Pt) => {
      let width: number | undefined;
      for (const { ring, width: w } of narrowRings) for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) continue;
        const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len;
        if (t < -DOOR_SNAP || t > len + DOOR_SNAP || Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / len > DOOR_SNAP) continue;
        width = Math.min(width ?? Infinity, w);
      }
      return width;
    };
    const doors = doorList.map(at => {
      const p = g.toLocal(at);
      const door = metadata.find(d => Math.abs(d.z - items[0].z) < 0.1 && Math.hypot(d.at[0] - p[0], d.at[1] - p[1]) < 0.01);
      return { at: p, outline: true, key: pale ? undefined : door?.key, z: door?.z, diameter: door?.diameter, width: door?.width ?? roomDoorWidth(p), height: door?.height ?? DOOR_HEIGHT, glass: !!door?.glass };
    });
    // A room boundary behind a thick wall must not close the rear of its doorway.
    const backCuts = (this.contextPlanning ? [] : [{z:this.level?.floor,cuts:this.level?.doorCuts},...(this.level?.below??[]).map(b=>({z:b.items[0]?.z,cuts:b.doorCuts}))])
      .filter(b=>b.z!==undefined&&Math.abs(b.z-items[0].z)<0.01).flatMap(b=>b.cuts??[]);
    for(const cut of backCuts) doors.push({at:g.toLocal(cut.at),outline:false,key:undefined,z:items[0].z,diameter:undefined,width:cut.width,height:DOOR_HEIGHT,glass:false});
    const doorwayFootprints = backCuts.flatMap(c => c.polygon?.length ? [c.polygon.map(g.toLocal)] : []);
    const footprintGrid = new Map<string, Pt[][]>();
    for(const polygon of doorwayFootprints){
      const xs=polygon.map(p=>p[0]),ys=polygon.map(p=>p[1]);
      for(let x=Math.floor(Math.min(...xs)/4);x<=Math.floor(Math.max(...xs)/4);x++) for(let y=Math.floor(Math.min(...ys)/4);y<=Math.floor(Math.max(...ys)/4);y++){
        const key=`${x},${y}`;(footprintGrid.get(key)??footprintGrid.set(key,[]).get(key)!).push(polygon);
      }
    }
    // Сетка дверей 4 м: стене — только двери рядом (стен тысячи, дверей сотни)
    const doorReach = Math.max(DOOR_WIDTH, ...doors.map((d) => Math.max(d.width ?? 0, d.diameter ?? 0))) + DOOR_SNAP;
    const doorGrid = new Map<number, number[]>();
    const doorCell = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
    doors.forEach((d, k) => {
      const key = doorCell(Math.floor(d.at[0] / 4), Math.floor(d.at[1] / 4));
      (doorGrid.get(key) ?? doorGrid.set(key, []).get(key)!).push(k);
    });
    const doorsNear = (ax: number, ay: number, bx: number, by: number) => {
      const found: number[] = [];
      for (let i = Math.floor((Math.min(ax, bx) - doorReach) / 4); i <= Math.floor((Math.max(ax, bx) + doorReach) / 4); i++)
        for (let j = Math.floor((Math.min(ay, by) - doorReach) / 4); j <= Math.floor((Math.max(ay, by) + doorReach) / 4); j++)
          for (const k of doorGrid.get(doorCell(i, j)) ?? []) found.push(k);
      return found.sort((p, q) => p - q).map((k) => doors[k]);
    };
    // Дверь в проёме между стенами: её точка не лежит ни на одной стене, помещении или колонне плана
    const solidRings = items.filter((it) => !it.cutOnly && ['room', 'wall', 'column'].includes(it.kind))
      .flatMap((it) => it.polygons.flatMap((p) => [p.outer, ...p.inners].map((r) => ({ r: r.map(g.toLocal), open: !!it.line }))));
    const gapCache = new Map<object, boolean>();
    const inGap = (door: object, [px, py]: Pt) => {
      let v = gapCache.get(door);
      if (v === undefined) {
        v = !solidRings.some(({ r, open }) => r.some((a, i) => {
          if (open && i === r.length - 1) return false;
          const b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
          return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy) < 0.03;
        }));
        gapCache.set(door, v);
      }
      return v;
    };
    /** Стена с дверными проёмами (DOOR_WIDTH × DOOR_HEIGHT) там, где на ней стоит дверь. */
    // Дверь в прилавке или ограждении — без проёма: стена помещения на этом участке их заменена, рамку не рисуем
    const lowLines = items.filter((it) => it.railing && it.line).flatMap((it) => it.polygons.map((p) => p.outer.map(g.toLocal)));
    const onLowLine = ([x, y]: Pt) => lowLines.some((l) => l.some((a, i) => {
      const b = l[i + 1];
      if (!b) return false;
      const ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey), t = ((x - a[0]) * ex + (y - a[1]) * ey) / (len * len || 1);
      return len > 1e-6 && t >= 0 && t <= 1 && Math.abs((x - a[0]) * ey - (y - a[1]) * ex) / len < 0.05;
    }));
    /** Parts of an edge inside doorway footprints, except the front connector's own edge. */
    const doorwaySpans = (ax: number, ay: number, bx: number, by: number) => {
      const nearby = new Set<Pt[]>(), spans: [number, number][] = [];
      for (const key of planCells(ax, ay, bx, by, 0)) for (const polygon of footprintGrid.get(key) ?? []) nearby.add(polygon);
      for (const p of nearby) {
        const dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],l=Math.hypot(dx,dy);
        const onFront=l>1e-6&&Math.abs((ax-p[0][0])*dy-(ay-p[0][1])*dx)/l<0.002&&Math.abs((bx-p[0][0])*dy-(by-p[0][1])*dx)/l<0.002;
        if (onFront) continue;
        const span=wallDoorwaySpan([ax,ay],[bx,by],p);if(span)spans.push(span);
      }
      return spans.sort((a,b)=>a[0]-b[0]);
    };
    const wall = (ax: number, ay: number, bx: number, by: number, z0: number, z1a: number, z1b: number, footprintProcessed = false) => {
      const len = Math.hypot(bx - ax, by - ay);
      /** Проём: доли стены, верх (высота двери) и стеклянное ли полотно. */
      const gaps: [number, number, number, boolean][] = [];
      const namedGaps: { key?: string; lo: number; hi: number; lintel: number; jambLo: boolean; jambHi: boolean }[] = [];
      if (len > 1e-6) {
        const dx = (bx - ax) / len, dy = (by - ay) / len;
        for (const door of doorsNear(ax, ay, bx, by)) {
          if (onLowLine(door.at as Pt)) continue;
          const [px, py] = door.at;
          const distance = (px - ax) * dy - (py - ay) * dx;
          const t = (px - ax) * dx + (py - ay) * dy;
          const diameter = door.z !== undefined && Math.abs(door.z - z0) < 0.1 ? door.diameter : undefined;
          const halfWidth = doorOpeningHalfWidth(distance, diameter, door.width ?? DOOR_WIDTH, DOOR_SNAP);
          if (!halfWidth || t + halfWidth <= 0 || t - halfWidth >= len) continue;
          // Дверь в проёме между стенами (центр за концом стены, на стенах её нет): проём уже есть, торец — откос.
          // Иначе дверь шире проёма (1 м в проёме 0,9 м между колоннами) выгрызала бы по 5 см из граней
          if ((t < -1e-6 || t > len + 1e-6) && inGap(door, door.at as Pt)) continue;
          const lo = Math.max(0, t - halfWidth) / len, hi = Math.min(len, t + halfWidth) / len;
          const dz = 'height' in door && door.height ? door.height : DOOR_HEIGHT;
          gaps.push([lo, hi, z0 + dz, 'glass' in door && !!door.glass]);
          if (door.outline) namedGaps.push({ key: door.key, lo, hi, lintel: z0 + dz, jambLo: t - halfWidth >= -1e-6, jambHi: t + halfWidth <= len + 1e-6 });
        }
      }
      // The notch is open through the entire cut height. Only its front connector
      // carries a door lintel; an old room perimeter at the rear must disappear fully.
      if (linearCutTop && !footprintProcessed) {
        const spans = doorwaySpans(ax, ay, bx, by);
        if(spans.length){
          let from=0;
          const draw=(lo:number,hi:number)=>{if(hi-lo>1e-6)wall(ax+(bx-ax)*lo,ay+(by-ay)*lo,ax+(bx-ax)*hi,ay+(by-ay)*hi,z0,z1a+(z1b-z1a)*lo,z1a+(z1b-z1a)*hi,true);};
          for(const [lo,hi] of spans){draw(from,lo);from=Math.max(from,hi);}draw(from,1);return;
        }
      }
      if (!gaps.length) { slab(ax, ay, bx, by, z0, z1a, z1b); return; }
      gaps.sort((p, q) => p[0] - q[0]);
      const at = (t: number): [number, number] => [ax + (bx - ax) * t, ay + (by - ay) * t];
      const z1 = (t: number) => z1a + (z1b - z1a) * t;
      /** Верх проёма, к которому примыкает доля t (откос у его края). */
      const lintelAt = (t: number) => gaps.find(([lo, hi]) => Math.abs(lo - t) < 1e-6 || Math.abs(hi - t) < 1e-6)?.[2] ?? z0 + DOOR_HEIGHT;
      // Стеклянное полотно двери — панель в плоскости стены на высоту проёма
      for (const [lo, hi, top, glass] of gaps) {
        if (!glass || pale) continue;
        const [px, py] = at(lo), [qx, qy] = at(hi), zt = Math.min(top, z1(lo), z1(hi));
        if (zt > z0) glassPanels.push(px, py, z0, qx, qy, z0, qx, qy, zt, px, py, z0, qx, qy, zt, px, py, zt);
      }
      if (this.graphics.edges) {
        const previous = edgeOcclusionOnly;
        edgeOcclusionOnly = true;
        for (const [lo, hi, lintel] of gaps) {
        // Внутри проёма не должно быть рёбер исходных частей здания.
        // Отступ только от настоящих откосов, а не от стыков ways внутри двери.
        const a = lo + (lo > 1e-6 ? 0.005 / len : 0);
        const b = hi - (hi < 1 - 1e-6 ? 0.005 / len : 0);
        doorGap = true;
        if (b > a) slab(...at(a), ...at(b), z0, Math.min(lintel, z1(a)), Math.min(lintel, z1(b)), false);
        doorGap = false;
        }
        edgeOcclusionOnly = previous;
      }
      for (const { key, lo, hi, lintel } of namedGaps) {
        if (!key) continue;
        const [lx, ly] = at(lo), [hx, hy] = at(hi);
        const zl = Math.min(lintel, z1(lo)), zh = Math.min(lintel, z1(hi));
        if (zl <= z0 || zh <= z0) continue;
        // Без направления: тот же кусок стены от соседнего помещения идёт навстречу — иначе он записан дважды,
        // и его откосы при подсветке приняты за внутренние стыки
        const pair = [[lx, ly], [hx, hy]].map((p) => p.map((n) => Math.round(n * 100))).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
        const signature = [...pair.flat(), Math.round(z0 * 100)].join(',');
        const edges = [lx, ly, z0, hx, hy, z0, lx, ly, z0, lx, ly, zl,
          hx, hy, z0, hx, hy, zh, lx, ly, zl, hx, hy, zh];
        const bySegment = this.doorOpeningEdges.get(key) ?? new Map<string, number[]>();
        bySegment.set(signature, edges);
        this.doorOpeningEdges.set(key, bySegment);
      }
      let from = 0;
      const pieces: [number, number][] = [];
      for (const [lo, hi] of gaps) {
        if (lo > from) pieces.push([from, lo]);
        from = Math.max(from, hi);
      }
      if (from < 1) pieces.push([from, 1]);
      for (const [t0, t1] of pieces) slab(...at(t0), ...at(t1), z0, z1(t0), z1(t1), true, t0 > 0 ? lintelAt(t0) : Infinity, t1 < 1 ? lintelAt(t1) : Infinity);
      // Перемычки над проёмами (где проём выше стены под скатом — перемычки нет); слитые проёмы — по высшему
      let lo = gaps[0][0], hi = gaps[0][1], lintel = gaps[0][2];
      for (const [g0, g1, gl] of [...gaps.slice(1), [2, 2, 0, false] as [number, number, number, boolean]]) {
        if (g0 <= hi) { hi = Math.max(hi, g1); lintel = Math.max(lintel, gl); continue; }
        if (Math.max(z1(lo), z1(hi)) - lintel > 0.01) slab(...at(lo), ...at(hi), lintel, Math.max(lintel, z1(lo)), Math.max(lintel, z1(hi)), false);
        {
          const a=at(lo),b=at(hi),za=Math.min(lintel,z1(lo)),zb=Math.min(lintel,z1(hi));
          // Rear cut helpers must not create bold jambs on adjacent solid faces.
          // Only a real door in a linear wall owns the vertical opening outline.
          if(linearCutTop&&za>z0&&namedGaps.some(g=>g.jambLo&&Math.abs(g.lo-lo)<1e-6))cutTopLines.push(...a,z0,...a,za);
          if(linearCutTop&&zb>z0&&namedGaps.some(g=>g.jambHi&&Math.abs(g.hi-hi)<1e-6))cutTopLines.push(...b,z0,...b,zb);
          if(z1(lo)>lintel+0.01&&z1(hi)>lintel+0.01)cutTopLines.push(...a,lintel,...b,lintel);
        }
        [lo, hi, lintel] = [g0, g1, gl];
      }
    };
    // Уже стоящие стены: периметр объектов здания и стены-линии; стены помещений, совпадающие с ними, — пропускаем
    // Сетка 4 м: стена сравнивается только со стенами из соседних ячеек (иначе тысячи × тысячи сравнений)
    type Seg = PlanSeg;
    const cells = planCells;
    const segGrid = () => {
      const grid = new Map<string, Seg[]>();
      return {
        push(sg: Seg) { for (const c of cells(...sg, 0)) (grid.get(c) ?? grid.set(c, []).get(c)!).push(sg); },
        near(x0: number, y0: number, x1: number, y1: number): Set<Seg> {
          const out = new Set<Seg>();
          for (const c of cells(x0, y0, x1, y1, WALL_MERGE_DIST)) for (const sg of grid.get(c) ?? []) out.add(sg);
          return out;
        },
      };
    };
    const taken = segGrid();
    /** Фасадные рёбра, у которых низ на полу уже нарисован фасадом. */
    const facadeFloor = segGrid();
    // Общая граница двух непрозрачных частей рядом (перекрываются по высоте) — стык, а не фасад: стены там нет, стену помещения
    // (колонны) она не заменяет. Части друг над другом с тем же контуром (фасад поясами) — фасад: высоту этажа
    // закрывают вместе
    const edgeSig = (a: LonLat, b: LonLat) => [a, b].map((q) => `${q[0].toFixed(8)},${q[1].toFixed(8)}`).sort().join('|');
    const span = (bi: Item) => { const h = computeHeights(bi.tags); return [g.lift?.get(bi.feature.key) ?? h.min, h.wallTop] as const; };
    const partEdges = new Map<string, { lo: number; hi: number; facade: boolean; glass: boolean }[]>();
    for (const bi of g.items) {
      if (g.hidden.has(bi.feature.key)) continue;
      const [lo, hi] = span(bi);
      // Контур, тонкий объект и стекло стену помещения не заменяют; стыка с ними тоже нет: оболочка такой сосед
      // не режет — непрозрачная стена за стеклом остаётся, и стена помещения легла бы в её плоскость
      const facade = !strokeOnly(g, bi) && !thinItem(bi) && !(glassEnabled && bi.glassWalls);
      for (const p of g.renderFootprints?.get(bi.feature.key) ?? bi.feature.polygons) for (const r of [p.outer, ...p.inners]) for (let i = 0; i < r.length; i++) {
        const sig = edgeSig(r[i], r[(i + 1) % r.length]);
        (partEdges.get(sig) ?? partEdges.set(sig, []).get(sig)!).push({ lo, hi, facade, glass: glassEnabled && bi.glassWalls && !strokeOnly(g, bi) && !thinItem(bi) });
      }
    }
    const z0 = items[0].z;
    // These faces already come from the sloping building shell. A room or
    // indoor=wall on the same boundary must not erect another vertical wall
    // up to the neighbouring (higher) roof, nor invent a horizontal junction.
    // Наружный контур здания на уровне: точка вне всех частей, стоящих на этом полу.
    const standing = g.items.filter((bi) => !g.hidden.has(bi.feature.key) && span(bi)[0] <= z0 + 0.01 && span(bi)[1] > z0 + 0.01)
      .flatMap((bi) => (g.renderFootprints?.get(bi.feature.key) ?? bi.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((h) => h.map(g.toLocal)) })));
    const outside = (x: number, y: number) => !standing.some((p) => pointInLocalRing([x, y], p.outer) && !p.inners.some((h) => pointInLocalRing([x, y], h)));
    for (const bi of g.items) {
      if (!this.openRoofInPlan(g, bi) || span(bi)[0] > z0 + 0.01) continue;
      for (const p of g.renderFootprints?.get(bi.feature.key) ?? bi.feature.polygons) for (const r of [p.outer, ...p.inners]) {
        const rp = r.map(g.toLocal);
        for (let i = 0; i < r.length; i++) {
          const [ax, ay] = rp[i], [bx, by] = rp[(i + 1) % rp.length];
          taken.push([ax, ay, bx, by]);
          // Стену рисует скатная оболочка; низ на полу по наружному контуру — свой (relation/17948425).
          const l = Math.hypot(bx - ax, by - ay);
          if (l < 1e-6 || Math.abs(z0 - floorLevel) > 1e-3) continue;
          const nx = (by - ay) / l * WALL_SIDE_PROBE, ny = -(bx - ax) / l * WALL_SIDE_PROBE, mx = (ax + bx) / 2, my = (ay + by) / 2;
          if (outside(mx + nx, my + ny) === outside(mx - nx, my - ny)) continue;
          const z = z0;
          floorContactEdges.push(ax, ay, z, bx, by, z);
          facadeFloor.push([ax, ay, bx, by]);
        }
      }
    }
    /** Участки ребра a→b, не закрытые уже стоящими стенами (по умолчанию — taken), — стена ставится только на них. */
    const uncovered = (ax: number, ay: number, bx: number, by: number, segments?: Iterable<Seg>, mergeDist = WALL_MERGE_DIST) =>
      uncoveredSpans(ax, ay, bx, by, segments ?? taken.near(ax, ay, bx, by), mergeDist);
    /** Стена от пола z0 до среза, обрезанная оболочкой здания. */
    const shellWall = (ax: number, ay: number, bx: number, by: number, z0: number) => {
      for (const [t0, t1, za, zb] of shellPieces(shell, ax, ay, bx, by, z0, top))
        wall(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, z0, za, zb);
    };
    /** След здания у земли (для крышек нижнего этажа снаружи здания). */
    const paleOutside = pale && top > -0.01 && !this.contextPlanning ? this.sectionAt(g, 0.05) : undefined;
    const paleOutsideSegs = (paleOutside ?? []).flatMap((p) => p.flatMap((r) => (r as Pt[]).slice(0, -1).map((q, i): [number, number, number, number] => [q[0], q[1], r[i + 1][0], r[i + 1][1]])));
    const paleCapEdges: number[] = [];
    /** Крышка сечения (колонна, стена-полигон, короб): на срезе, а под скатом — по скату; целиком над крышей — нет крышки. */
    const cap = (outer: Pt[], holes: Pt[][], z0: number, black = false) => {
      // Нижний этаж срезан по полу выбранного: крышка легла бы в плоскость этого пола и мерцала с ним. Снаружи
      // здания (стены приямка лестницы подвала) пола над ними нет — там крышка нужна
      // План соседа: крышки сечения нужны везде (пола выбранного этажа над ним нет) — серым, бледнее чёрных
      if (pale && (!this.contextPlanning || this.contextLower)) {
        if (!paleOutside) return;
        // Крышка целиком внутри сечения здания (вершины внутри, граница сечения через её рамку не идёт) — разность
        // пуста, polygon-clipping не нужен: так почти у всех стен нижних этажей
        const [ox0, oy0, ox1, oy1] = holeBox(outer);
        const crossed = paleOutsideSegs.some(([ax, ay, bx, by]) => Math.max(ax, bx) >= ox0 && Math.min(ax, bx) <= ox1 && Math.max(ay, by) >= oy0 && Math.min(ay, by) <= oy1);
        if (!crossed && outer.every(([x, y]) => paleOutside.some((p) => pointInLocalRing([x, y], p[0] as Pt[]) && !p.slice(1).some((h) => pointInLocalRing([x, y], h as Pt[]))))) return;
        try {
          const own: ClipMulti = [[[...outer, outer[0]], ...holes.map((h) => [...h, h[0]])]] as unknown as ClipMulti;
          for (const piece of polygonClipping.difference(own, paleOutside)) {
            fill(piece[0].slice(0, -1) as Pt[], piece.slice(1).map((r) => r.slice(0, -1) as Pt[]), top);
            // Рёбра крышки: белая на белом иначе не читается
            for (const r of piece) for (let k = 0; k + 1 < r.length; k++) paleCapEdges.push(r[k][0], r[k][1], top + 0.002, r[k + 1][0], r[k + 1][1], top + 0.002);
          }
        } catch { /* без крышки */ }
        return;
      }
      // Стена-полигон с height ниже этажа: верх — белая крышка на своей высоте с рёбрами; чёрное — только сечение
      if (wallCap < top - 1e-3) {
        if (wallCap <= z0 + 1e-3) return;
        fill(outer, holes, wallCap, 0xffffff);
        for (const r of [outer, ...holes]) for (let k = 0; k < r.length; k++) { const q = r[(k + 1) % r.length]; lines.push(r[k][0], r[k][1], wallCap, q[0], q[1], wallCap); }
        return;
      }
      const colour = black && (!pale || (this.contextPlanning && !this.contextLower)) ? 0x000000 : undefined;
      if (!shell) { fill(outer, holes, top, colour); return; }
      // Высота кровли в точке — с запоминанием: соседние ячейки ниже делят углы (shell.at — самое дорогое в крышке)
      const zMemo = new Map<string, number>();
      const zOf = (x: number, y: number) => {
        const k = `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
        let z = zMemo.get(k);
        if (z === undefined) zMemo.set(k, z = Math.max(z0, Math.min(top, shell.at(x, y, z0, true) ?? top)));
        return z;
      };
      const zs = [outer, ...holes].flat().map(([x, y]) => zOf(x, y));
      if (zs.every((z) => z >= top - 1e-3)) fill(outer, holes, top, colour);
      // Под скатом — тоже сечение (стену режет кровля): та же чёрная заливка
      else if (zs.some((z) => z > z0 + 0.05)) {
        // Стена через стык частей с перепадом высот: по вершинам торец лёг бы клином через всю стену. Режем на
        // ячейки ~0,25 м; ячейка на стыке (скачок высоты) — ступенью по высоте в её середине, остальные — по скату
        // Разрез на ячейки — один раз на стену и оболочку: при следующей перестройке этажа (правка соседней стены)
        // куски берутся готовые, остаётся только залить их
        const memo = capCellsCache.get(shell) ?? capCellsCache.set(shell, new Map()).get(shell)!;
        const memoKey = `${z0},${top},${JSON.stringify(outer)},${JSON.stringify(holes)}`;
        const cached = memo.get(memoKey);
        if (cached) { for (const c of cached) fill(c.o, c.hs, c.z ?? zOf, colour); return; }
        const record: CapPiece[] = [];
        const fillRecord = (o: Pt[], hs: Pt[][], z: number | ((x: number, y: number) => number)) => { record.push({ o, hs, z: typeof z === 'number' ? z : undefined }); fill(o, hs, z, colour); };
        const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const step = Math.max(0.25, Math.max(x1 - x0, y1 - y0) / 80);
        const shape = [[[...outer, outer[0]], ...holes.map((h) => [...h, h[0]])]] as unknown as ClipMulti;
        // Ячейка целиком внутри стены — без polygon-clipping (сама ячейка), целиком снаружи — мимо; режем только
        // ячейки на границе: у большой стены-полигона (way/-90, ~3600 ячеек) clipping каждой занимал ~1,6 с на этаж
        const rings = [outer, ...holes];
        const segs = rings.flatMap((r) => r.map((p, i): [number, number, number, number] => { const q = r[(i + 1) % r.length]; return [p[0], p[1], q[0], q[1]]; }));
        const inShape = (px: number, py: number) => pointInLocalRing([px, py], outer) && !holes.some((h) => pointInLocalRing([px, py], h));
        try {
          for (let x = x0; x < x1; x += step) for (let y = y0; y < y1; y += step) {
            const cell: ClipMulti = [[[[x, y], [x + step, y], [x + step, y + step], [x, y + step], [x, y]]]];
            // Отрезок задевает ячейку: рамки пересекаются и углы ячейки не все по одну сторону его прямой (рамка
            // косого отрезка сама по себе задевает сотни ячеек — 5 из 18 тысяч резались зря)
            const crossed = segs.some(([ax, ay, bx, by]) => {
              if (Math.max(ax, bx) < x || Math.min(ax, bx) > x + step || Math.max(ay, by) < y || Math.min(ay, by) > y + step) return false;
              const dx = bx - ax, dy = by - ay, side = (px: number, py: number) => Math.sign(dx * (py - ay) - dy * (px - ax));
              const a = side(x, y), b = side(x + step, y), c = side(x + step, y + step), d = side(x, y + step);
              return !(a === b && b === c && c === d && a !== 0);
            });
            const pieces = crossed ? polygonClipping.intersection(shape, cell)
              : inShape(x + step / 2, y + step / 2) ? cell : [];
            for (const piece of pieces) {
              const o = piece[0].slice(0, -1) as Pt[], hs = piece.slice(1).map((r) => r.slice(0, -1) as Pt[]);
              const pz = o.map(([px, py]) => zOf(px, py));
              if (pz.every((z) => z >= top - 1e-3)) fillRecord(o, hs, top);
              else if (Math.max(...pz) - Math.min(...pz) > 0.3) {
                const cx = o.reduce((s2, q) => s2 + q[0], 0) / o.length, cy = o.reduce((s2, q) => s2 + q[1], 0) / o.length;
                fillRecord(o, hs, zOf(cx, cy));
              } else fillRecord(o, hs, zOf);
            }
          }
          if (memo.size > 20000) memo.clear();
          memo.set(memoKey, record);
        } catch { fill(outer, holes, zOf, colour); }
      }
    };
    /** Стена на участках ребра, ещё не занятых другими стенами (совпадающие грани мерцали бы). */
    /** solid — грань толстой стены или колонны: её закрывает только совпадающая стена, а не стена с другой стороны толщины. */
    const wallFree = (ax: number, ay: number, bx: number, by: number, z0: number, solid = false) => {
      if (this.graphics.edges) {
        // Даже если фасад уже заменил геометрию indoor-стены, его рёбра
        // внутри этой плоскости должны скрываться по контуру плана.
        edgeOcclusionOnly = true;
        facadeFloorEdge = true;
        shellWall(ax, ay, bx, by, z0);
        facadeFloorEdge = false;
        edgeOcclusionOnly = false;
      }
      const previousLinear: boolean = linearCutTop;
      linearCutTop = !solid;
      const merge = solid ? SOLID_MERGE_DIST : WALL_MERGE_DIST;
      // Низкая стена (стена-полигон с height, way/1577261259) не занимает ребро целиком: выше неё стена
      // помещения на том же ребре идёт от её верха до среза
      if (wallCap < Infinity) {
        for (const [t0, t1] of uncovered(ax, ay, bx, by, undefined, merge)) {
          const x0 = ax + (bx - ax) * t0, y0 = ay + (by - ay) * t0, x1 = ax + (bx - ax) * t1, y1 = ay + (by - ay) * t1;
          shellWall(x0, y0, x1, y1, z0);
          lowTaken.push({ s: [x0, y0, x1, y1], top: wallCap, key: lowKey });
        }
        linearCutTop = previousLinear;
        return;
      }
      for (const [t0, t1] of uncovered(ax, ay, bx, by, undefined, merge)) {
        const x0 = ax + (bx - ax) * t0, y0 = ay + (by - ay) * t0, x1 = ax + (bx - ax) * t1, y1 = ay + (by - ay) * t1;
        // Участки над низкими стенами — от их верха
        const lows = lowTaken.filter((l) => uncoveredSpans(x0, y0, x1, y1, [l.s], merge).reduce((m, [a2, b2]) => m + b2 - a2, 0) < 1 - 1e-6);
        if (lows.length) {
          for (const l of lows) for (const [c0, c1] of complementSpans(uncoveredSpans(x0, y0, x1, y1, [l.s], merge))) {
            if (c1 - c0 < 1e-6) continue;
            aboveLow = true; aboveLowTint = lowTint(l.key);
            shellWall(x0 + (x1 - x0) * c0, y0 + (y1 - y0) * c0, x0 + (x1 - x0) * c1, y0 + (y1 - y0) * c1, l.top);
            aboveLow = false; aboveLowTint = undefined;
          }
          for (const [u0, u1] of uncoveredSpans(x0, y0, x1, y1, lows.map((l) => l.s), merge))
            shellWall(x0 + (x1 - x0) * u0, y0 + (y1 - y0) * u0, x0 + (x1 - x0) * u1, y0 + (y1 - y0) * u1, z0);
        } else shellWall(x0, y0, x1, y1, z0);
        // A linear wall removed by a doorway draws nothing there: the solid jamb on the same edge must still appear.
        let from = 0;
        for (const [lo, hi] of linearCutTop ? doorwaySpans(x0, y0, x1, y1) : []) {
          if (lo > from) taken.push([x0 + (x1 - x0) * from, y0 + (y1 - y0) * from, x0 + (x1 - x0) * lo, y0 + (y1 - y0) * lo]);
          from = Math.max(from, hi);
        }
        if (from < 1) taken.push([x0 + (x1 - x0) * from, y0 + (y1 - y0) * from, x1, y1]);
      }
      linearCutTop = previousLinear;
    };
    // Стыки на фасаде (козырёк у стены): стены здания там нет — закрываем полосу стыка по ребру части
    // Сначала стены-линии (точная геометрия стен, без повторов между собой и с периметром), потом помещения
    // Помещения без пола на этом уровне (лестница, второй свет): низ стены-линии по их границе не рисуется.
    const voids = items.filter((it) => it.kind === 'room' && !it.line && (it.noFloor || continuingRooms.has(it.key)))
      .flatMap((it) => it.polygons.map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((h) => h.map(g.toLocal)) })));
    const inVoid = (x: number, y: number) => voids.some((p) => pointInLocalRing([x, y], p.outer) && !p.inners.some((h) => pointInLocalRing([x, y], h)));
    const bordersVoid = (ax: number, ay: number, bx: number, by: number) => {
      const l = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / l * WALL_SIDE_PROBE, ny = -(bx - ax) / l * WALL_SIDE_PROBE;
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      return inVoid(mx + nx, my + ny) || inVoid(mx - nx, my - ny);
    };
    for (const it of items) {
      if (!it.line) continue;
      if(it.railing){
        const positions:number[]=[],verticals:number[]=[],faces:number[]=[];
        // Срез этажа ниже может доходить до пола выбранного: стена заканчивается под перекрытием, а не на нём
        const railingTop=Math.min(it.z+(it.railingHeight??1.1),top,pale&&this.level?this.level.floor-SLAB_THICKNESS:Infinity);

        for(const p of it.polygons){
          const line=p.outer.map(g.toLocal);
          // Явный объект на контуре заменяет подразумеваемую стену помещения: участок занят
          for(let i=1;i<line.length;i++)taken.push([line[i-1][0],line[i-1][1],line[i][0],line[i][1]]);
          const ring=it.counter?this.counterFootprint(g,it,line,items):undefined;
          // Замкнутый прилавок: внешнее и внутреннее кольца без торцов на стыке начала и конца
          const keyhole=!!ring&&isClosedCounterRing(ring);
          const kn=keyhole?closedCounterSplit(ring!):0;
          const outerRing=keyhole?ring!.slice(0,kn):ring,innerRing=keyhole?ring!.slice(kn+1):undefined;
          const paths=keyhole?[[...outerRing!,outerRing![0]],[...innerRing!,innerRing![0]]]:[ring?[...ring,ring[0]]:line];
          if(ring){
            // Крышка — цвета помещения, в сторону которого отстроен прилавок
            const n=ring.length,probe:Pt=keyhole?[(outerRing![0][0]+outerRing![1][0]+innerRing![0][0]+innerRing!.at(-1)![0])/4,(outerRing![0][1]+outerRing![1][1]+innerRing![0][1]+innerRing!.at(-1)![1])/4]
              :[(ring[0][0]+ring[1][0]+ring[n-1][0]+ring[n-2][0])/4,(ring[0][1]+ring[1][1]+ring[n-1][1]+ring[n-2][1])/4];
            const room=items.filter(f=>!f.line&&!f.cutOnly&&['room','area','corridor'].includes(f.kind)).flatMap(f=>f.polygons.map(q=>({f,q,outer:q.outer.map(g.toLocal)})))
              .filter(({q,outer})=>pointInLocalRing(probe,outer)&&!q.inners.some(h=>pointInLocalRing(probe,h.map(g.toLocal))))
              .sort((u,v)=>Math.abs(THREE.ShapeUtils.area(u.outer.map(c=>new THREE.Vector2(...c))))-Math.abs(THREE.ShapeUtils.area(v.outer.map(c=>new THREE.Vector2(...c)))))[0]?.f;
            fill(outerRing!,innerRing?[innerRing]:[],railingTop,room?room.colour??INDOOR_COLOURS[room.kind]:undefined);
            // Дверь в прилавке — без проёма: откидная секция, два разреза поперёк по краям
            for(let i=1;i<line.length;i++){
              const [a,b]=[line[i-1],line[i]],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
              if(len<1e-6)continue;
              const ux=(b[0]-a[0])/len,uy=(b[1]-a[1])/len;
              for(const at of doorList){
                const [x,y]=g.toLocal(at),t=(x-a[0])*ux+(y-a[1])*uy;
                if(t<0||t>len||Math.abs((x-a[0])*uy-(y-a[1])*ux)>0.05)continue;
                for(const side of [-1,1]){
                  const q=Math.max(0,Math.min(len,t+side*DOOR_WIDTH/2)),cx=a[0]+ux*q,cy=a[1]+uy*q;
                  positions.push(cx,cy,railingTop,cx+uy*COUNTER_DEPTH,cy-ux*COUNTER_DEPTH,railingTop);
                  verticals.push(cx,cy,it.z,cx,cy,railingTop);
                }
              }
            }
          }
          for(const points of paths){
          const closed=points.length>2 && Math.hypot(points[0][0]-points.at(-1)![0],points[0][1]-points.at(-1)![1])<1e-6;
          // Торец в плоскости стены: ни грани, ни рёбер — иначе они видны сквозь стену с другой стороны
          const endOnWall=(i:number)=>!!ring&&!keyhole&&!tallGlass(it)&&(i===ring.length/2||i===ring.length)&&i<points.length&&this.counterEndOnWall(points[i-1],points[i],g,it,items);
          const wallEnds=new Set([ring?ring.length/2:-1,ring?ring.length:-1].filter(i=>i>0&&endOnWall(i)));
          for(let i=1;i<points.length;i++){
            const [a,b]=[points[i-1],points[i]];
            if(Math.hypot(b[0]-a[0],b[1]-a[1])<1e-6)continue;
            // Подрезанный торец лежит в плоскости стены: своей грани у него нет
            const quad=(p:Pt,q:Pt,z0:number,z1:number)=>faces.push(...p,z0,...q,z0,...q,z1,...p,z0,...q,z1,...p,z1);
            if(tallGlass(it)){
              // Стеклянная стена: дверь — проём с рамкой, над ней стекло
              const len=Math.hypot(b[0]-a[0],b[1]-a[1]),ux=(b[0]-a[0])/len,uy=(b[1]-a[1])/len;
              const at=(t:number):Pt=>[a[0]+ux*t,a[1]+uy*t];
              // Дверь: ширина и высота — по тегам width/height, стеклянное полотно — material=glass
              const gaps=doorList.map(c=>g.toLocal(c)).filter(([x,y])=>Math.abs((x-a[0])*uy-(y-a[1])*ux)<0.05)
                .map(([x,y])=>({t:(x-a[0])*ux+(y-a[1])*uy,meta:metadata.find(d=>Math.abs(d.z-it.z)<0.1&&Math.hypot(d.at[0]-x,d.at[1]-y)<0.01)}))
                .filter(({t})=>t>=0&&t<=len).sort((m,n)=>m.t-n.t);
              let from=0;
              for(const {t,meta} of gaps){
                const w=meta?.width??DOOR_WIDTH,lintel=Math.min(railingTop,it.z+(meta?.height??DOOR_HEIGHT));
                const lo=Math.max(from,t-w/2),hi=Math.min(len,t+w/2);
                if(lo>from)quad(at(from),at(lo),it.z,railingTop);
                quad(at(lo),at(hi),lintel,railingTop);
                if(meta?.glass)quad(at(lo),at(hi),it.z,lintel);
                positions.push(...at(lo),lintel,...at(hi),lintel);
                // Откос — только внутри стороны: дверь в вершине (стык сторон или путей) режет обе, откос на самой вершине был бы лишним ребром посреди проёма
                for(const e of [lo,hi])if(e>1e-6&&e<len-1e-6)positions.push(...at(e),it.z,...at(e),lintel);
                from=hi;
              }
              if(from<len)quad(at(from),b,it.z,railingTop);
            }else if(!it.counter&&!wallEnds.has(i)){
              // Ограждение: проходы (турникеты, калитки) — проёмами во всю высоту
              const len=Math.hypot(b[0]-a[0],b[1]-a[1]),ux=(b[0]-a[0])/len,uy=(b[1]-a[1])/len;
              const at=(t:number):Pt=>[a[0]+ux*t,a[1]+uy*t];
              const gaps=doorList.map(c=>g.toLocal(c)).filter(([x,y])=>Math.abs((x-a[0])*uy-(y-a[1])*ux)<0.05)
                .map(([x,y])=>({t:(x-a[0])*ux+(y-a[1])*uy,meta:metadata.find(d=>Math.abs(d.z-it.z)<0.1&&Math.hypot(d.at[0]-x,d.at[1]-y)<0.01)}))
                .filter(({t})=>t>=-0.01&&t<=len+0.01).sort((m,n)=>m.t-n.t);
              let from=0;
              for(const {t,meta} of gaps){
                const w=meta?.width??DOOR_WIDTH,lo=Math.max(from,t-w/2),hi=Math.min(len,t+w/2);
                if(lo>from){quad(at(from),at(lo),it.z,railingTop);positions.push(...at(from),railingTop,...at(lo),railingTop);if(it.fence)positions.push(...at(from),it.z,...at(lo),it.z);}
                for(const e of [lo,hi])if(e>1e-6&&e<len-1e-6)verticals.push(...at(e),it.z,...at(e),railingTop);
                from=Math.max(from,hi);
              }
              if(from<len){quad(at(from),b,it.z,railingTop);positions.push(...at(from),railingTop,...b,railingTop);if(it.fence)positions.push(...at(from),it.z,...b,it.z);}
            }else if(!wallEnds.has(i))
              quad(a,b,it.z,railingTop);
            if(!wallEnds.has(i)&&(it.counter||tallGlass(it)))positions.push(...a,railingTop,...b,railingTop);
          }
          const count=closed?points.length-1:points.length;
          for(let i=0;i<count;i++){
            const p=points[i],prev=points[(i-1+count)%count],next=points[(i+1)%count];
            const ux=p[0]-prev[0],uy=p[1]-prev[1],vx=next[0]-p[0],vy=next[1]-p[1];
            const len=Math.hypot(ux,uy)*Math.hypot(vx,vy);
            // Straight and gently curving runs have no vertical seams (30 degree threshold).
            if(closed&&(wallEnds.has(i===0?count:i)||wallEnds.has(i+1)))continue;
            // Вершина-дверь стеклянной стены — посреди проёма: вертикали там нет
            if(tallGlass(it)&&doorList.some(c=>{const q=g.toLocal(c);return Math.hypot(q[0]-p[0],q[1]-p[1])<0.05;}))continue;
            // Конец пути на стыке с другой стеклянной стеной, продолжающей его по прямой (угол меньше 30°), — не угол
            if(!closed&&(i===0||i===count-1)&&tallGlass(it)){
              const q=i===0?points[1]:points[count-2],ox=q[0]-p[0],oy=q[1]-p[1],ol=Math.hypot(ox,oy)||1;
              const straight=items.some(o=>o!==it&&tallGlass(o)&&o.polygons.some(pg=>{const r=pg.outer.map(g.toLocal);return r.some((v,k)=>{
                if(Math.hypot(v[0]-p[0],v[1]-p[1])>0.01)return false;
                return [r[k-1],r[k+1]].some(w=>{if(!w)return false;const wx=w[0]-p[0],wy=w[1]-p[1],wl=Math.hypot(wx,wy)||1;return (ox*wx+oy*wy)/(ol*wl)<-Math.cos(Math.PI/6);});
              });}));
              if(straight)continue;
            }
            if((!closed&&(i===0||i===count-1)) || (len>1e-12 && (ux*vx+uy*vy)/len<Math.cos(Math.PI/6)))
              verticals.push(...p,it.z,...p,railingTop);
          }
          }
        }
        if(faces.length){
          const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(faces,3));geometry.computeVertexNormals();
          const mesh=new THREE.Mesh(geometry,it.glass?INDOOR_GLASS_MATERIAL:pale?INDOOR_PALE_WALL:it.fence?INDOOR_FENCE_MATERIAL:INDOOR_SLAB_MATERIAL);
          mesh.name='indoor-railing';mesh.userData.key=it.key;mesh.frustumCulled=false;root.add(mesh);
        }
        for(const [edges,widthPx,name] of [[positions,2,'indoor-railing-edges'],[verticals,1,'indoor-railing-verticals']] as const){
          if(!edges.length)continue;
          const canvas=this.map?.getCanvas(),width=canvas?.width??1024,height=canvas?.height??768;
          const dpr=canvas?canvas.width/Math.max(1,canvas.clientWidth):1;
          const geometry=new LineSegmentsGeometry();geometry.setPositions(edges);
          const material=new LineMaterial({color:pale?0xb8b8b8:0x656d73,linewidth:widthPx*dpr});material.resolution.set(width,height);
          const line=new LineSegments2(geometry,material);line.name=name;line.frustumCulled=false;root.add(line);
        }
        continue;
      }
      omitCutTop = continuesAbove(it);
      wallCap = it.kind === 'wall' && it.railingHeight !== undefined && Number.isFinite(it.railingHeight) ? it.z + it.railingHeight : Infinity;
      for (const p of it.polygons) {
        const pts = p.outer.map(g.toLocal);
        // Замкнутая стена (короб, шахта, тонкая стена-контур) — с крышкой сечения, а не открытой коробкой.
        // Её противоположные грани ближе WALL_MERGE_DIST — сливаем только почти совпадающие, как у стен-полигонов
        const capRing = it.linearWall ? undefined : closedWallCap(pts);
        const closed = !!capRing;
        for (let i = 0; i + 1 < pts.length; i++) {
          omitFloorSeam = bordersVoid(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
          lowKey = it.key; ownTint = paintOf(it); wallFree(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], it.z, closed); ownTint = undefined;
        }
        omitFloorSeam = false;
        if (capRing) cap(capRing, [], it.z, it.kind === 'wall' || it.kind === 'column');
      }
      wallCap = Infinity;
    }
    // Solid faces own coincident room boundaries. A room doorway may suppress its
    // perimeter, but must not reserve the jamb and hide the solid face drawn later.
    for (const it of [...items].sort((a, b) => {
      const solid = (kind: IndoorKind) => kind === 'wall' || kind === 'column';
      return Number(solid(b.kind)) - Number(solid(a.kind)) || order.indexOf(a.kind) - order.indexOf(b.kind);
    })) {
      const solid = it.kind === 'wall' || it.kind === 'column';
      omitCutTop = continuesAbove(it);
      // A column has no separate slab on upper storeys, but its intersection with
      // the active floor is still a visible contact boundary. Atrium room walls stay seamless.
      omitFloorSeam = (it.kind !== 'column' && !!it.noFloor) || continuingRooms.has(it.key);
      wallCap = it.kind === 'wall' && it.railingHeight !== undefined && Number.isFinite(it.railingHeight) ? it.z + it.railingHeight : Infinity;
      const z = floorZ(it);
      for (const p of it.polygons) {
        if (it.line || it.cutOnly) continue; // нарисованы выше; только вырез — без стен
        // У колонны и стены-полигона — крышка сечения, у остальных — пол своего цвета
        if (solid) cap(p.outer.map(g.toLocal), p.inners.map((h) => h.map(g.toLocal)), it.z, it.kind === 'wall' || it.kind === 'column');
        else for (const piece of floorPieces.get(p) ?? []) fill(piece.outer, piece.inners, z, it.colour ?? INDOOR_COLOURS[it.kind]);
        for (const r of [p.outer, ...p.inners]) {
          const rp = r.map(g.toLocal);
          // Узкий внутренний контур помещения (стена, размеченная только дыркой, — её путь на других этажах):
          // объём стены с обеими гранями и крышкой. Толщина ~ 2·площадь/периметр
          let area = 0, perim = 0;
          for (let i = 0; i < rp.length; i++) {
            const [ax, ay] = rp[i], [bx, by] = rp[(i + 1) % rp.length];
            area += ax * by - bx * ay; perim += Math.hypot(bx - ax, by - ay);
          }
          const thin = it.kind === 'room' && r !== p.outer && perim > 0 && Math.abs(area) / perim < THIN_HOLE_WIDTH;
          if (thin) cap(rp, [], it.z, true);
          for (let i = 0; i < rp.length; i++) {
            const [ax, ay] = rp[i], [bx, by] = rp[(i + 1) % rp.length];
            if (solid) { lowKey = it.key; ownTint = paintOf(it); wallFree(ax, ay, bx, by, it.z, true); ownTint = undefined; }
            else if (it.kind === 'room') {
              // Стена помещения — там, где её ещё нет (периметр, indoor=wall с проёмами, соседнее помещение)
              wallFree(ax, ay, bx, by, it.z, thin);
            }
            // Шов по полу под низкой стеной (прилавком) закрыт ею — не просвечивает сквозь неё
            if (!solid && !omitFloorSeam && !it.noFloor) for (const [t0, t1] of lowTaken.length ? uncoveredSpans(ax, ay, bx, by, lowTaken.map((l) => l.s)) : [[0, 1] as [number, number]])
              lines.push(ax + (bx - ax) * t0, ay + (by - ay) * t0, z, ax + (bx - ax) * t1, ay + (by - ay) * t1, z);
          }
        }
      }
    }
    omitFloorSeam = false;
    omitCutTop = false;
    wallCap = Infinity;
    // Дверь в просвете между двумя колоннами: перемычка — объёмом на всю толщину.
    // Стена помещения даёт её только с одной стороны — без низа, крышки и обратной грани проём сквозной
    {
      // Только колонны: между стенами-полигонами (indoor=wall) проём даёт сама линейная стена, своей перемычкой
      const solids = items.filter((it) => !it.line && it.kind === 'column')
        .flatMap((it) => it.polygons.flatMap((p) => [p.outer, ...p.inners].map((r) => ({ z: it.z, ring: r.map(g.toLocal) }))));
      for (const door of doors) {
        const [px, py] = door.at;
        // Explicit polygon-wall notches are already modelled by their solid jambs
        // and front connector. Do not invent a volume/lintel across the rear.
        if (doorwayFootprints.some(p => [[p[0],p[1]],[p[2],p[3]]].some(([a,b]) => Math.hypot(px-(a[0]+b[0])/2,py-(a[1]+b[1])/2)<0.02))) continue;
        const z0 = door.z ?? items[0].z;
        let best: { P: Pt; Q: Pt; P2: Pt; Q2: Pt; d: number } | undefined;
        const near = solids.filter((sd) => Math.abs(sd.z - z0) < 0.1)
          .flatMap((sd, si) => sd.ring.map((v, i) => ({ v, si, ring: sd.ring, i })).filter(({ v }) => Math.hypot(v[0] - px, v[1] - py) < DOOR_WIDTH * 1.5));
        for (const a of near) for (const b of near) {
          if (a.si === b.si && a.i === b.i) continue;
          const [P, Q] = [a.v, b.v], len = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
          if (len < 0.3 || len > LINTEL_MAX_GAP) continue;
          const ux = (Q[0] - P[0]) / len, uy = (Q[1] - P[1]) / len;
          const t = (px - P[0]) * ux + (py - P[1]) * uy;
          if (t <= 0 || t >= len || Math.abs((px - P[0]) * uy - (py - P[1]) * ux) > 0.05) continue;
          // Откосы: соседние рёбра у концов просвета, поперёк него и в одну сторону
          for (const P2 of [a.ring[(a.i + 1) % a.ring.length], a.ring[(a.i - 1 + a.ring.length) % a.ring.length]])
            for (const Q2 of [b.ring[(b.i + 1) % b.ring.length], b.ring[(b.i - 1 + b.ring.length) % b.ring.length]]) {
              const pv = [P2[0] - P[0], P2[1] - P[1]], qv = [Q2[0] - Q[0], Q2[1] - Q[1]];
              const pl = Math.hypot(pv[0], pv[1]), ql = Math.hypot(qv[0], qv[1]);
              if (pl < 0.05 || ql < 0.05 || pl > LINTEL_MAX_DEPTH || ql > LINTEL_MAX_DEPTH) continue;
              if (Math.abs(pv[0] * ux + pv[1] * uy) / pl > 0.5 || Math.abs(qv[0] * ux + qv[1] * uy) / ql > 0.5) continue;
              const d = Math.hypot(pv[0] - qv[0], pv[1] - qv[1]);
              if (d < 0.1 && (!best || d < best.d)) best = { P, Q, P2, Q2, d };
            }
        }
        if (!best) continue;
        const { P, Q, P2, Q2 } = best;
        const lintel = z0 + DOOR_HEIGHT;
        const zTop = (x: number, y: number) => Math.max(z0, Math.min(top, shell?.at(x, y, z0) ?? top));
        const zq2 = zTop(...Q2), zp2 = zTop(...P2);
        if (Math.min(zq2, zp2) - lintel < 0.01) continue;
        // Обратная грань перемычки (лицевую дала стена помещения) и низ
        slab(P2[0], P2[1], Q2[0], Q2[1], lintel, zp2, zq2, false);
        const quad = [P, Q, Q2, P2];
        const c = WHITE_WALL;
        for (const [i, j, k] of [[0, 1, 2], [0, 2, 3], [0, 2, 1], [0, 3, 2]]) {
          for (const v of [quad[i], quad[j], quad[k]]) { walls.push(v[0], v[1], lintel); wallCols.push(c.r, c.g, c.b); }
        }
        if (this.graphics.edges) edges.push(P[0], P[1], lintel, Q[0], Q[1], lintel, P2[0], P2[1], lintel, Q2[0], Q2[1], lintel);
        cap(quad, [], z0);
        // Над проёмом перемычка продолжает грани стен: углы просвета — откосы только до неё
        for (const [x, y] of quad) {
          const e = ends.get(`${Math.round(x * 1000)},${Math.round(y * 1000)}`);
          if (e) e.z1 = Math.min(e.z1, lintel);
        }
      }
    }
    for(const w of planWindows){
      // Lower floors are an outline view: solid white reveals would stand
      // out against their otherwise hidden facade. Keep their edges only.
      const reveals=pale?[]:windowReveals(w);walls.push(...reveals);
      const revealEdges=windowRevealEdges(w);
      const rearEdges=windowRearEdges(w);
      const frontWindow=w.polygon?.length===4?{...w,polygon:[w.polygon[2],w.polygon[3],w.polygon[0],w.polygon[1]]}:w;
      const frontEdges=w.polygon?.length===4?windowRearEdges(frontWindow):[];
      if(this.graphics.edges)openingEdges.push(...revealEdges,...rearEdges,...frontEdges);
      if(w.key&&!pale&&frontEdges.length){
        const outlines=this.doorOpeningEdges.get(w.key)??new Map<string,number[]>();
        outlines.set('front',frontEdges);outlines.set('rear',rearEdges);this.doorOpeningEdges.set(w.key,outlines);
      }
      for(const [contourWindow,contourEdges] of [[w,rearEdges],[frontWindow,frontEdges]] as const){
      if(this.graphics.edges&&this.map&&!pale&&w.polygon?.length===4&&rearEdges.length){
        const p=contourWindow.polygon!,x=(p[2][0]+p[3][0])/2,y=(p[2][1]+p[3][1])/2;
        const signature=`${w.key}:${x.toFixed(4)},${y.toFixed(4)}`;
        if(!windowFaces.has(signature)){
          windowFaces.add(signature);
          const geometry=new LineSegmentsGeometry();geometry.setPositions(contourEdges);
          const canvas=this.map.getCanvas(),dpr=canvas.width/Math.max(1,canvas.clientWidth);
          const material=new LineMaterial({color:0x000000,linewidth:2*dpr,depthWrite:false});material.resolution.set(canvas.width,canvas.height);
          const stroke=new LineSegments2(geometry,material);stroke.name='indoor-window-contour';stroke.frustumCulled=false;stroke.renderOrder=999;
          const center=new THREE.Vector2(...p[0]).add(new THREE.Vector2(...p[1])).add(new THREE.Vector2(...p[2])).add(new THREE.Vector2(...p[3])).multiplyScalar(.25);
          const normal=new THREE.Vector2(x-center.x,y-center.y).normalize();
          stroke.userData.windowFace={center,normal};stroke.position.set(normal.x*(HIGHLIGHT_LIFT+.001),normal.y*(HIGHLIGHT_LIFT+.001),0);
          this.windowContours.add(stroke);root.add(stroke);
        }
      }
      }
      if(w.key&&!pale){const lines=this.doorOpeningEdges.get(w.key)??new Map<string,number[]>();lines.set('reveals',revealEdges);this.doorOpeningEdges.set(w.key,lines);}
      if(w.key&&!pale){
        const faces=this.windowPickSurfaces.get(w.key)??[];faces.push(...reveals);
        if(w.polygon?.length===4){
          const p=w.polygon,dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],len=Math.hypot(dx,dy);
          if(len>1e-8)windowPane({p:[(p[0][0]+p[1][0])/2,(p[0][1]+p[1][1])/2],t:[dx/len,dy/len],n:[dy/len,-dx/len],z:w.z,width:w.width,height:w.height,outline:w.outline},[1,1],0,faces,[]);
        }
        this.windowPickSurfaces.set(w.key,faces);
      }
      for(let i=0;i<reveals.length/3;i++)wallCols.push(WHITE_WALL.r,WHITE_WALL.g,WHITE_WALL.b);
    }
    if (glassPanels.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(glassPanels, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, INDOOR_GLASS_MATERIAL);
      mesh.name = 'indoor-glass-door';
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      root.add(mesh);
    }
    if (facadeWalls.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(facadeWalls, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(facadeWallCols, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, INDOOR_FACADE_WALL_MATERIAL);
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    if (!pale) this.indoorWallPositions = facadeWalls.length ? walls.concat(facadeWalls) : walls;
    if (this.graphics.edges) for (const value of [...walls, ...facadeWalls]) this.indoorEdgeOccluders.push(value);
    this.indoorGlassBlockers = this.indoorGlassBlockers.concat(walls, facadeWalls);
    if (walls.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(walls, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(wallCols, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, pale ? INDOOR_PALE_WALL : INDOOR_WALL_MATERIAL);
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    if (tintWalls.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(tintWalls, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(tintCols, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, pale ? FACADE_TINT_PALE : FACADE_TINT_MATERIAL);
      mesh.name = 'indoor-facade-tint';
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    // Вертикаль — в конце стены или где стены сходятся не по прямой (продолжение стены — без шва)
    const edgeCos = Math.cos(INDOOR_EDGE_TURN);
    const sideEdges: number[] = [], sideDirs: number[] = [];
    /** Нормаль стены или фасада, в которые упирается конец (x, y) стены, уходящей в сторону dir, — к этой стене. */
    const abutment = (x: number, y: number, dir: readonly number[]): [number, number] | undefined => {
      for (const [ax, ay, bx, by] of taken.near(x, y, x, y)) {
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        const dx = (bx - ax) / len, dy = (by - ay) / len;
        if (Math.abs(dx * dir[0] + dy * dir[1]) > edgeCos) continue; // вдоль своей стены — не упор
        const t = (x - ax) * dx + (y - ay) * dy;
        if (t < -0.02 || t > len + 0.02 || Math.abs((x - ax) * dy - (y - ay) * dx) > 0.02) continue;
        const nx = -dy, ny = dx, s = nx * dir[0] + ny * dir[1] >= 0 ? 1 : -1;
        return [nx * s, ny * s];
      }
    };
    for (const e of ends.values()) {
      const opposite = (a: [number, number, number, number], b: [number, number, number, number]) => {
        const dot = a[0] * b[0] + a[1] * b[1];
        // На коротких сегментах сантиметровая погрешность OSM даёт большой
        // угол. Сохраняем острые углы, но не рисуем шов при отклонении до 1 см.
        return dot < -edgeCos || (dot < -0.9 && Math.abs(a[0] * b[1] - a[1] * b[0]) * Math.min(a[2], b[2]) < 0.01);
      };
      // Вертикаль — только на высотах, где стороны в точке не продолжают одна другую: у низкой примыкающей стены
      // (её верх ниже) выше неё остаётся прямая — шва там нет (way/-778 у way/-90)
      // Верх точки (e.z1) могут опустить снаружи (откос проёма под перемычкой) — выше него вертикали нет
      const topOf = (d: [number, number, number, number]) => Math.min(d[3], e.z1);
      const tops = [...new Set(e.dirs.map(topOf))].filter((z) => z > e.z0 + 1e-3).sort((a, b) => a - b);
      let spans: [number, number][] = [];
      let lo = e.z0;
      for (const hi of tops) {
        const active = e.dirs.filter((d) => topOf(d) >= hi - 1e-3);
        const straight = active.length === 2 && opposite(active[0], active[1]);
        if (!straight) { const last = spans.at(-1); if (last && Math.abs(last[1] - lo) < 1e-6) last[1] = hi; else spans.push([lo, hi]); }
        lo = hi;
      }
      if (!spans.length) continue;
      if (e.dirs.length === 1) {
        for (let x = Math.floor((e.x - 0.02) / 4); x <= Math.floor((e.x + 0.02) / 4); x++)
          for (let y = Math.floor((e.y - 0.02) / 4); y <= Math.floor((e.y + 0.02) / 4); y++)
            for (const [ax, ay, bx, by, z0, za, zb] of edgeSurfaces.get(`${x},${y}`) ?? []) {
              const len = Math.hypot(bx - ax, by - ay);
              if (len < 1e-6) continue;
              const dx = (bx - ax) / len, dy = (by - ay) / len;
              const t = (e.x - ax) * dx + (e.y - ay) * dy;
              if (t < -0.02 || t > len + 0.02 || Math.abs((e.x - ax) * dy - (e.y - ay) * dx) > 0.02) continue;
              const dot = dx * e.dirs[0][0] + dy * e.dirs[0][1];
              if (Math.abs(dot) < edgeCos || (t <= 0.02 && dot > -edgeCos) || (t >= len - 0.02 && dot < edgeCos)) continue;
              // Перемычка закрывает только верх вертикали: откос ниже неё остаётся.
              const top = za + (zb - za) * Math.max(0, Math.min(1, t / len));
              spans = spans.flatMap(([lo, hi]): [number, number][] => {
                if (top <= lo || z0 >= hi) return [[lo, hi]];
                const rest: [number, number][] = [];
                if (z0 > lo) rest.push([lo, z0]);
                if (top < hi) rest.push([top, hi]);
                return rest;
              });
            }
        if (!spans.length) continue;
      }
      // Стена упирается в другую (или в периметр): вертикаль чуть внутрь своей стены — с обратной стороны той стены
      // её закрывает сама стена (рёбра — линии, без отсечения задних граней). Конец в Т-образном примыкании —
      // внутрь примыкающей стены (у сквозной пары направлений — противоположные)
      const odd = e.dirs.length === 1 ? e.dirs[0]
        : e.dirs.length === 3 ? e.dirs.find((d, i) => e.dirs.some((o, j) => j !== i && !opposite(d, o)) && !e.dirs.some((o, j) => j !== i && opposite(d, o))) : undefined;
      // Упирается в стену или фасад — ровно в стыке, а с обратной стороны той стены отсекается шейдером (side)
      const plane = odd && abutment(e.x, e.y, odd);
      for (const [lo, hi] of spans) if (hi - lo > 0.01) {
        if (plane) { sideEdges.push(e.x, e.y, lo, e.x, e.y, hi); sideDirs.push(plane[0], plane[1]); }
        else edges.push(e.x, e.y, lo, e.x, e.y, hi);
      }
    }
    if (edges.length || openingEdges.length) {
      const eg = new THREE.BufferGeometry();
      // У откоса проёма есть толстая линия: вертикаль конца стены на нём — лишняя
      const jambs = new Float32Array(cutTopLines.filter((_, i) => { const k = i - i % 6; return Math.abs(cutTopLines[k + 2] - cutTopLines[k + 5]) > 1e-3; }));
      const trimmed = dropCoveredSegments(trimIndoorBuildingEdges(new Float32Array(edges), openingMasks), jambs, 0.005);
      const all = new Float32Array(trimmed.length + openingEdges.length);
      all.set(trimmed); all.set(openingEdges, trimmed.length);
      eg.setAttribute('position', new THREE.BufferAttribute(all, 3));
      const es = new THREE.LineSegments(eg, pale ? INDOOR_PALE_LINE : EDGE_MATERIAL);
      es.frustumCulled = false;
      root.add(es);
    }
    if (sideEdges.length) {
      // Те же обрезки, что у остальных рёбер, — по отрезку: нормаль идёт за каждым получившимся куском
      const pos: number[] = [], side: number[] = [];
      const jambs = new Float32Array(cutTopLines.filter((_, i) => { const k = i - i % 6; return Math.abs(cutTopLines[k + 2] - cutTopLines[k + 5]) > 1e-3; }));
      for (let i = 0; i < sideEdges.length; i += 6) {
        const pieces = dropCoveredSegments(trimIndoorBuildingEdges(new Float32Array(sideEdges.slice(i, i + 6)), openingMasks), jambs, 0.005);
        const [nx, ny] = [sideDirs[i / 3], sideDirs[i / 3 + 1]];
        for (let k = 0; k < pieces.length; k += 3) { pos.push(pieces[k], pieces[k + 1], pieces[k + 2]); side.push(nx, ny, 0); }
      }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      sg.setAttribute('side', new THREE.Float32BufferAttribute(side, 3));
      const ss = new THREE.LineSegments(sg, pale ? INDOOR_PALE_LINE : EDGE_MATERIAL);
      ss.name = 'indoor-junction-edges';
      ss.frustumCulled = false;
      root.add(ss);
      // Только у выбранного этажа: пунктир без проверки глубины у нижних просвечивал бы сквозь пол
      if (this.wireframe && !pale) {
        // Глубина тут не поможет (ребро в плоскости стены упора) — сторону решает тот же side, наоборот
        const hidden = new THREE.LineSegments(sg, JUNCTION_HIDDEN_MATERIAL);
        hidden.computeLineDistances();
        hidden.name = 'indoor-junction-hidden';
        hidden.frustumCulled = false;
        hidden.renderOrder = 998;
        root.add(hidden);
      }
    }
    if(floorContactEdges.length){
      const positions=trimIndoorBuildingEdges(new Float32Array(floorContactEdges),openingMasks);
      let line: THREE.LineSegments | LineSegments2;
      if(this.map){
        const canvas=this.map.getCanvas(),dpr=canvas.width/Math.max(1,canvas.clientWidth);
        const geo=new LineSegmentsGeometry();geo.setPositions(positions);
        const material=new LineMaterial({color:pale?INDOOR_PALE_LINE.color.getHex():0x57534e,linewidth:dpr,depthWrite:false});
        material.resolution.set(canvas.width,canvas.height);
        material.onBeforeCompile=shader=>{shader.vertexShader=shader.vertexShader.replace('gl_Position = clip;', 'gl_Position = clip; gl_Position.z -= 2e-6 * gl_Position.w;');};
        line=new LineSegments2(geo,material);
      }else{
        const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(positions,3));
        line=new THREE.LineSegments(geo,pale?INDOOR_PALE_LINE:FLOOR_CONTACT_MATERIAL);
      }
      line.name='indoor-floor-contact';line.frustumCulled=false;line.renderOrder=999;
      root.add(line);
    }
    if (cutTopLines.length && this.map) {
      const positions = trimIndoorBuildingEdges(new Float32Array(cutTopLines), openingMasks);
      if (!pale) this.indoorStrokes = positions;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(positions);
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const material = new LineMaterial({ color: this.contextPlanning ? CONTEXT_CAP_MATERIAL.color.getHex() : pale ? INDOOR_PALE_LINE.color.getHex() : 0x000000, linewidth: 2 * dpr });
      material.resolution.set(canvas.width, canvas.height);
      const stroke = new LineSegments2(geometry, material);
      stroke.name = 'indoor-wall-cut-top';
      // После тонких линий в той же плоскости (пунктир абриса оболочки, стыки — 998): срез стены поверх них
      stroke.renderOrder = 999;
      stroke.frustumCulled = false;
      root.add(stroke);
    }
    for (const v of paleCapEdges) lines.push(v);
    // Рёбра по краю проёма в перекрытии под эскалатором
    { const z = (items[0]?.z ?? 0) + 0.005;
      for (const poly of ownEscalatorHoles) for (const r of poly) for (let i = 0; i + 1 < r.length; i++) lines.push(r[i][0], r[i][1], z, r[i + 1][0], r[i + 1][1], z); }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(trimIndoorBuildingEdges(new Float32Array(lines), openingMasks), 3));
    const seg = new THREE.LineSegments(lineGeo, pale ? INDOOR_PALE_LINE : INDOOR_LINE_MATERIAL);
    seg.frustumCulled = false;
    root.add(seg);
    finish();
    for (const it of pools) this.drawPool(root, g, it, pale);
  }

  /** Чаша бассейна: стенки по контуру (и вокруг островков) от пола вниз на глубину, дно и вода. */
  private drawPool(root: THREE.Group, g: MeshGroup, it: IndoorItem, pale: boolean) {
    const top = it.z, bottom = it.z - it.pool!, water = it.z - Math.min(POOL_WATER_DROP, it.pool! / 2);
    const tile: number[] = [], waterPos: number[] = [], rim: number[] = [];
    const flat = (outer: Pt[], holes: Pt[][], z: number, out: number[]) => {
      const v2 = (r: Pt[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
      const contour = v2(outer), hs = holes.map(v2);
      if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
      for (const h of hs) if (!THREE.ShapeUtils.isClockWise(h)) h.reverse();
      const pts = [...contour, ...hs.flat()];
      for (const tri of THREE.ShapeUtils.triangulateShape(contour, hs)) for (const i of tri) out.push(pts[i].x, pts[i].y, z);
    };
    for (const p of it.polygons) {
      const outer = p.outer.map(g.toLocal), holes = p.inners.map(r => r.map(g.toLocal));
      flat(outer, holes, bottom, tile);
      flat(outer, holes, water, waterPos);
      for (const r of [outer, ...holes]) for (let i = 0; i < r.length; i++) {
        const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length];
        tile.push(ax, ay, bottom, bx, by, bottom, bx, by, top, ax, ay, bottom, bx, by, top, ax, ay, top);
        rim.push(ax, ay, top, bx, by, top, ax, ay, bottom, bx, by, bottom);
        if (turnAt(r, i) >= CORNER_MIN_TURN) rim.push(ax, ay, bottom, ax, ay, top);
      }
    }
    const mesh = (pos: number[], mat: THREE.Material) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      return m;
    };
    root.add(mesh(tile, pale ? INDOOR_PALE_WALL : POOL_TILE_MATERIAL));
    const w = mesh(waterPos, POOL_WATER_MATERIAL);
    w.renderOrder = 1; // после дна и стенок: сквозь воду их видно
    root.add(w);
    if (!this.graphics.edges) return;
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(rim, 3));
    const es = new THREE.LineSegments(eg, pale ? INDOOR_PALE_LINE : EDGE_MATERIAL);
    es.frustumCulled = false;
    root.add(es);
  }

  /**
   * Здание режима одного здания при текущей камере: прямоугольник его 3D-габаритов на экране (px)
   * и центр основания — для подлёта. mainMatrix — проекция другой (пробной) камеры MapLibre.
   */
  focusFrame(mainMatrix?: ArrayLike<number>): { rect: [number, number, number, number]; center: LngLat } | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    const main = mainMatrix ? new THREE.Matrix4().fromArray(Array.from(mainMatrix)) : this.lastMain;
    if (!g || !this.map || !main) return;
    const box = groupBox(g);
    if (box.isEmpty()) return;
    const m = main.clone().multiply(g.model);
    const canvas = this.map.getCanvas();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const v = new THREE.Vector4(x, y, z, 1).applyMatrix4(m);
      if (v.w <= 0) continue; // точка за камерой
      const px = (v.x / v.w + 1) / 2 * canvas.clientWidth, py = (1 - v.y / v.w) / 2 * canvas.clientHeight;
      x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
    }
    if (!Number.isFinite(x0)) return;
    const c = box.getCenter(new THREE.Vector3());
    const merc = new MercatorCoordinate(g.origin.x + c.x * g.metersToMerc, g.origin.y - c.y * g.metersToMerc, 0);
    return { rect: [x0, y0, x1, y1], center: merc.toLngLat() };
  }

  /**
   * Ближайшая к точке экрана привязка режима одного здания в пределах radius px.
   * Вершины важнее середин рёбер, середины — центров: при близких расстояниях побеждает более важная.
   * Привязки выделенного объекта важнее остальных, невидимые (заслонённые геометрией) — наименее важны.
   */
  /** Привязки включены (S в режиме здания). Выключены — инструменты двигают свободно. */
  snapsEnabled = true;
  /** Ребро под курсором и с какого момента (для взвода продолжения). */
  private edgeHover?: { id: string; since: number };
  /** Рёбра со взведённой привязкой к продолжению → до какого момента. */
  private armedEdges = new Map<string, number>();
  /** Сетка 10 м под зданием в режиме здания (G); выключенная — и без привязки к ней. */
  gridVisible = true;
  private gridFrame?: THREE.Object3D;

  setGridVisible(on: boolean) {
    this.gridVisible = on;
    if (this.gridFrame) this.gridFrame.visible = on;
    this.map?.triggerRepaint();
  }
  /**
   * Откладывание от вершины: курсор задержан над вершиной (TRACK_ARM_MS) — она становится якорем,
   * курсор ловится на оси через неё (горизонтальные рёбра, их продолжения и перпендикуляры к ним).
   * point — виртуальная точка, отложенная по оси числом с клавиатуры: привязка к ней, как к вершине.
   */
  tracking?: { anchor: THREE.Vector3; key: string; dirs: THREE.Vector3[]; px?: [number, number]; axis?: number; dist?: number; point?: THREE.Vector3; pointPx?: [number, number] };
  /** Включать откладывание (только в инструментах). */
  trackingEnabled = false;
  /** Ось откладывания и по вертикали (вдоль бокового ребра) — инструменту, которому нужны высоты («Рассечь»). */
  trackVertical = false;
  /** Якорь только что взведён задержкой курсора — перерисовать маркеры. */
  onTrackArmed?: () => void;
  private vertexHover?: { id: string; since: number; timer: ReturnType<typeof setTimeout> };

  clearTracking() {
    this.tracking = undefined;
    if (this.vertexHover) clearTimeout(this.vertexHover.timer);
    this.vertexHover = undefined;
  }

  /** Отложить виртуальную точку по текущей оси: dist > 0 — в сторону курсора, < 0 — в обратную. */
  placeTracked(dist: number, axis: number, side: number): boolean {
    const t = this.tracking;
    const u = t?.dirs[axis];
    if (!t || !u) return false;
    t.point = t.anchor.clone().addScaledVector(u, dist * side);
    return true;
  }

  /** Выключенные типы привязок (всплывашка у кнопки привязок). */
  snapKindsOff = new Set<SnapKind>();
  /** Отметки полов этажей здания режима, м (привязка «Этажи»). */
  private floorMarks: number[] = [];
  setFloorMarks(marks: number[]) {
    if (marks.length === this.floorMarks.length && marks.every((z, i) => Math.abs(z - this.floorMarks[i]) < 1e-3)) return;
    this.floorMarks = marks;
    this.snaps = undefined;
  }
  /** Alt зажат — привязки временно выключены. */
  snapsSuspended = false;

  /**
   * opts.from — последняя точка инструмента: от неё ищем основание перпендикуляра на ребре.
   * opts.noEdge — без точки на ребре (вытягиванию нужны высоты, а не произвольные точки вертикальных рёбер).
   * opts.skip — какие точки (и рёбра с таким концом) не брать: например, едущие вершины и их стороны.
   */
  /** Рёбра привязок (контуры, части, на этаже — помещения, стены) для трассировки; массивы живут до сброса кеша. */
  traceEdges(): SnapEdge[][] {
    return [this.snaps?.edges ?? [], this.indoorSnaps?.edges ?? []];
  }

  /** Optional diagnostic observer; observes the actual candidates without another snap query. */
  debugSnap?: (data: unknown) => void;

  snapAt(point: [number, number], filter: (key: string) => boolean = () => true, radius = SNAP_RADIUS_PX,
    opts: SnapOpts = {}): SnapHit | undefined {
    const own = timed('привязки: поиск', () => this.findSnap(point, filter, radius, opts));
    // В наброске на карте — и привязки к геометрии карты (сцена наброска своей почти не имеет): ближайшая на экране
    const on = (this.sketching || this.contextGroups().length > 0) && this.snapsEnabled && !this.snapsSuspended;
    const d = (h: SnapHit) => Math.hypot(h.point[0] - point[0], h.point[1] - point[1]);
    // Фильтр инструмента — и для них (захват — только за свои); из нескольких — ближайшая на экране
    // Здания карты в 3D — их привязки (с высотой); плоские привязки контуров — только если 3D-зданий нет (низкий зум)
    const map3d = [...this.groups.keys()].some((k) => k !== FOCUS_GROUP);
    const cands = on ? [map3d ? this.mapGroupSnap(point, filter, radius, opts) : this.sketchSnap?.(point), this.extraSnap?.(point, radius, opts)].filter((h): h is SnapHit => !!h && filter(h.key)) : [];
    if (this.snapsEnabled && !this.snapsSuspended) { const b = this.contextBoxSnap(point, radius, opts); if (b) cands.push(b); }
    const lidar = this.cloudSnap(point, filter, radius, opts);
    if (lidar) cands.push(lidar);
    const result = [own, ...cands].filter((h): h is SnapHit => !!h && !opts.skip?.(h.local, h.key, h.kind)).sort((a, b) => d(a) - d(b))[0];
    this.debugSnap?.({ point, radius, opts, enabled: this.snapsEnabled, suspended: this.snapsSuspended, own, candidates: cands, result });
    return result;
  }

  /** Exact LiDAR coordinates, expressed in the same scene frame as the calling tool. */
  private cloudSnap(point: [number, number], filter: (key: string) => boolean, radius: number, opts: SnapOpts, frame?: MercatorCoordinate): SnapHit | undefined {
    if (!this.snapsEnabled || this.snapsSuspended || this.snapKindsOff.has('lidar') || !this.map || !this.lastMain || (!this.inZoomRange && !this.focused && !this.sketching)) return;
    const group = this.groups.get(FOCUS_GROUP);
    if (!group && !frame) return;
    const inverse = group?.model.clone().invert(), scale = frame?.meterInMercatorCoordinateUnits();
    const local = (hit: PickedCloudPoint) => frame
      ? new THREE.Vector3((hit.world.x - frame.x) / scale!, -(hit.world.y - frame.y) / scale!, hit.world.z / scale!)
      : hit.world.clone().applyMatrix4(inverse!);
    const canvas = this.map.getCanvas();
    const hit = pickPointClouds(this.lastDrawMain ?? this.lastMain, [canvas.clientWidth, canvas.clientHeight], point, Math.min(radius, LIDAR_SNAP_RADIUS_PX),
      hit => filter(hit.key) && !opts.skip?.(local(hit), hit.key, 'lidar'));
    if (!hit) return;
    const mercator = new MercatorCoordinate(hit.world.x, hit.world.y, hit.world.z);
    return {kind: 'lidar', key: hit.key, local: local(hit), lngLat: mercator.toLngLat(), altitude: mercator.toAltitude(), point: hit.point};
  }

  /** Привязки к коробкам этажей окружения (режим здания): углы и середины низа и верха, рёбра. */
  private contextBoxSnap(point: [number, number], radius: number, opts: SnapOpts = {}): SnapHit | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || this.level || !this.contextBoxObj || !this.contextBoxes.length) return;
    const off = this.snapKindsOff;
    let best: { kind: SnapKind; p: THREE.Vector3; px: [number, number]; d: number } | undefined;
    const offer = (kind: SnapKind, p: THREE.Vector3) => {
      if (off.has(kind)) return;
      const px = this.focusProject(p);
      if (!px) return;
      const d = Math.hypot(px[0] - point[0], px[1] - point[1]);
      if (d > radius) return;
      const score = d + SNAP_PRIORITY[kind] * 6;
      if (!best || score < best.d) best = { kind, p, px, d: score };
    };
    const ray = opts.noEdge || off.has('edge') ? undefined : this.focusRay(point);
    const q = new THREE.Vector3();
    for (const b of this.contextBoxes) for (const pg of b.polygons) {
      const r = pg.outer.map(g.toLocal);
      if (r.length > 1 && r[0][0] === r.at(-1)![0] && r[0][1] === r.at(-1)![1]) r.pop();
      for (let i = 0; i < r.length; i++) {
        const [x0, y0] = r[i], [x1, y1] = r[(i + 1) % r.length];
        for (const z of [b.bottom, b.top]) {
          const a = new THREE.Vector3(x0, y0, z), c = new THREE.Vector3(x1, y1, z);
          offer('vertex', a);
          offer('midpoint', new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, z));
          if (ray) { ray.distanceSqToSegment(a, c, undefined, q); offer('edge', q.clone()); }
        }
        if (ray) { ray.distanceSqToSegment(new THREE.Vector3(x0, y0, b.bottom), new THREE.Vector3(x0, y0, b.top), undefined, q); offer('edge', q.clone()); }
      }
    }
    const hit = best as { kind: SnapKind; p: THREE.Vector3; px: [number, number] } | undefined;
    if (!hit) return;
    const ll = this.focusToLngLat(hit.p.x, hit.p.y);
    if (!ll) return;
    return { kind: hit.kind, key: 'context-level', local: hit.p, lngLat: new LngLat(ll[0], ll[1]), altitude: this.focusAltitude(hit.p.z), point: hit.px };
  }

  /** Привязки зданий карты (по группе — один раз): точки и рёбра низа и верха стен. */
  private mapSnaps = new WeakMap<MeshGroup, ReturnType<typeof collectSnaps>>();

  /**
   * Привязка к зданиям карты в наброске (в 3D — с высотой: углы по верху стен, а не только контур на земле), в метрах
   * сцены наброска. Вершины важнее середин.
   */
  private mapGroupSnap(point: [number, number], filter: (key: string) => boolean, radius: number, opts: SnapOpts = {}, frame?: MercatorCoordinate): SnapHit | undefined {
    const f = this.groups.get(FOCUS_GROUP);
    if ((!f && !frame) || !this.map || !this.lastMain || !this.visible || !this.inZoomRange) return;
    const toFocus = f?.model.clone().invert();
    const canvas = this.map.getCanvas();
    const v = new THREE.Vector4();
    const near: { s: SnapPoint; g: MeshGroup; d: number; px: [number, number] }[] = [];
    const off = this.snapKindsOff;
    for (const [key, g] of this.groups) {
      if (key === FOCUS_GROUP || (!frame && !this.sketching && !this.contextGroups().includes(g))) continue;
      let snaps = this.mapSnaps.get(g);
      if (!snaps) { snaps = collectSnaps(g); this.mapSnaps.set(g, snaps); }
      const m = this.lastMain.clone().multiply(g.model);
      for (const s of snaps.points) {
        if (s.kind !== 'vertex' && s.kind !== 'midpoint') continue;
        if (off.has(s.kind) || !filter(s.key) || g.hidden.has(s.key)) continue;
        if (!this.sketching && this.levelCut !== undefined && s.p.z > this.levelCut + 1e-3) continue; // окружение выше среза этажа
        v.set(s.p.x, s.p.y, s.p.z, 1).applyMatrix4(m);
        if (v.w <= 0) continue;
        const px: [number, number] = [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
        const d = Math.hypot(px[0] - point[0], px[1] - point[1]);
        if (d <= radius) near.push({ s, g, d: d + SNAP_PRIORITY[s.kind] * 6, px });
      }
      if (!opts.noEdge && !off.has('edge')) {
        // Луч сцены наброска переводим в локальные метры здания карты.
        const ray = (f ? this.focusRay(point)?.clone().applyMatrix4(f.model) : this.worldRay(point))?.applyMatrix4(g.model.clone().invert());
        const a = new THREE.Vector4(), b = new THREE.Vector4(), p = new THREE.Vector3();
        if (ray) for (const e of snaps.edges) {
          if (!filter(e.key) || g.hidden.has(e.key)) continue;
          if (!this.sketching && this.levelCut !== undefined && Math.min(e.a.z, e.b.z) > this.levelCut + 1e-3) continue;
          // Дешёвый экранный отсев до поиска точки на 3D-отрезке.
          a.set(e.a.x, e.a.y, e.a.z, 1).applyMatrix4(m);
          b.set(e.b.x, e.b.y, e.b.z, 1).applyMatrix4(m);
          if (a.w <= 0 && b.w <= 0) continue;
          if (a.w > 0 && b.w > 0) {
            const ax = (a.x / a.w + 1) * canvas.clientWidth / 2;
            const ay = (1 - a.y / a.w) * canvas.clientHeight / 2;
            const bx = (b.x / b.w + 1) * canvas.clientWidth / 2;
            const by = (1 - b.y / b.w) * canvas.clientHeight / 2;
            if (point[0] < Math.min(ax, bx) - radius || point[0] > Math.max(ax, bx) + radius
                || point[1] < Math.min(ay, by) - radius || point[1] > Math.max(ay, by) + radius) continue;
          }
          ray.distanceSqToSegment(e.a, e.b, undefined, p);
          v.set(p.x, p.y, p.z, 1).applyMatrix4(m);
          if (v.w <= 0) continue;
          const px: [number, number] = [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
          const d = Math.hypot(px[0] - point[0], px[1] - point[1]);
          if (d <= radius) near.push({ s: {kind: 'edge', key: e.key, p: p.clone()}, g, d: d + SNAP_PRIORITY.edge * 6, px });
        }
      }
    }
    // Заслонённые (вершина контура за стеной и т. п.) — «дальше»: выигрывают, только если видимых рядом нет
    const world = (n: (typeof near)[number]) => n.s.p.clone().applyMatrix4(n.g.model);
    near.sort((a, b) => a.d - b.d);
    for (const n of near.slice(0, 6)) {
      const hit = this.pickHit(n.px);
      if (!hit) continue;
      const w = world(n), h = MercatorCoordinate.fromLngLat(hit.lngLat, hit.altitude);
      const s = MercatorCoordinate.fromLngLat(hit.lngLat).meterInMercatorCoordinateUnits();
      if (Math.hypot(w.x - h.x, w.y - h.y, w.z - h.z) / s > 0.6) n.d += SNAP_HIDDEN_PENALTY_PX;
    }
    const best = near.sort((a, b) => a.d - b.d)[0];
    if (!best) return;
    if (frame) {
      // Режим карты: метры вокруг frame (x — восток, y — север, z — высота)
      const w = world(best), m = frame.meterInMercatorCoordinateUnits();
      const local = new THREE.Vector3((w.x - frame.x) / m, -(w.y - frame.y) / m, w.z / m);
      const ll = new MercatorCoordinate(w.x, w.y, w.z).toLngLat();
      return { kind: best.s.kind, key: best.s.key, local, lngLat: ll, altitude: local.z, point: best.px };
    }
    const local = world(best).applyMatrix4(toFocus!);
    const ll = this.focusToLngLat(local.x, local.y);
    if (!ll) return;
    return { kind: best.s.kind, key: best.s.key, local, lngLat: new LngLat(ll[0], ll[1]), altitude: this.focusAltitude(local.z), point: best.px };
  }

  /** Привязки к объектам вне групп (ограждения) — в наброске и с окружением; подключает main.ts. */
  extraSnap?: (point: [number, number], radius: number, opts: SnapOpts) => SnapHit | undefined;

  /** Привязки к геометрии карты в наброске (подключает main.ts); undefined — без них. */
  sketchSnap?: (point: [number, number]) => SnapHit | undefined;

  private findSnap(point: [number, number], filter: (key: string) => boolean, radius: number, opts: SnapOpts): SnapHit | undefined {
    if (!this.snapsEnabled || this.snapsSuspended) return;
    const g = this.groups.get(FOCUS_GROUP);
    if (!this.focused || !g || !this.map || !this.lastMain) return;
    this.snaps ??= timed('привязки: сбор геометрии', () => collectSnaps(g, this.floorMarks, this.level?.floor));
    const m = this.lastMain.clone().multiply(g.model);
    const canvas = this.map.getCanvas();
    const v = new THREE.Vector4();
    /** virtual — построение пользователя (оси якоря, перпендикуляр из него): видно сквозь геометрию. */
    type Near = { s: SnapPoint; d: number; px: [number, number]; along?: THREE.Vector3; virtual?: boolean };
    let best: Near | undefined;
    const near: Near[] = [];
    const off = this.snapKindsOff;
    this.indoorSnaps ??= (() => {
      const points: SnapPoint[] = [], edges: SnapEdge[] = [];
      for (const item of indoorFloorSnapItems(this.level)) for (const polygon of item.polygons) for (const ring of [polygon.outer, ...polygon.inners]) {
        const pts = ring.map(at => { const [x, y] = g.toLocal(at); return new THREE.Vector3(x, y, item.z); });
        for (const p of pts) points.push({ key: item.key, kind: 'vertex', p });
        for (let i = 0; i < pts.length - (item.line ? 1 : 0); i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          if (a.distanceToSquared(b) < 1e-10) continue;
          edges.push({ key: item.key, a, b });
          points.push({ key: item.key, kind: 'midpoint', p: a.clone().add(b).multiplyScalar(0.5) });
        }
        // Ограждение (перила, забор с турникетами) — и верх: вершины, середины и рёбра на его высоте
        if (item.railing && item.line && this.level) {
          const zt = wallTopOf(item, this.levelCut ?? this.level.cut);
          const top = pts.map((q) => new THREE.Vector3(q.x, q.y, zt));
          for (const q of top) points.push({ key: item.key, kind: 'vertex', p: q });
          for (let i = 0; i + 1 < top.length; i++) {
            if (top[i].distanceToSquared(top[i + 1]) < 1e-10) continue;
            edges.push({ key: item.key, a: top[i], b: top[i + 1] });
            points.push({ key: item.key, kind: 'midpoint', p: top[i].clone().add(top[i + 1]).multiplyScalar(0.5) });
          }
        }
      }
      // Концы эскалаторов этажа — в плоскости плана, как ручки их вершин
      for (const e of this.level?.escalators ?? []) for (const at of [e.line[0], e.line[e.line.length - 1]]) {
        const [x, y] = g.toLocal(at);
        points.push({ key: e.key, kind: 'vertex', p: new THREE.Vector3(x, y, this.level!.floor) });
      }
      return { points, edges };
    })();
    const doorPoints: SnapPoint[] = this.level ? this.doors.flatMap(d => {
      const p = this.doorAnchor(d.key)!;
      const radius = (revolvingDoorDiameter(d.tags) ?? 0) / 2;
      return [{ kind: 'center' as SnapKind, key: d.key, p }, ...[0, 1, 2, 3].flatMap(i => radius ? [{ kind: 'vertex' as SnapKind, key: d.key,
        p: p.clone().add(new THREE.Vector3(Math.cos(i * Math.PI / 2) * radius, Math.sin(i * Math.PI / 2) * radius, 0)) }] : [])];
    }) : [];
    // Окна и входы на фасаде (режим здания): углы проёма, середины его сторон и центр — ключ узла
    const facadePoints: SnapPoint[] = this.level ? [] : (this.groups.get(FOCUS_GROUP)?.entrances ?? []).flatMap((e) => {
      const w = (e.width ?? (e.window ? WINDOW_WIDTH : ENTRANCE_WIDTH)) / 2, h = e.window?.height ?? ENTRANCE_HEIGHT, key = `node/${e.id}`;
      // Чуть перед фасадом: точка ровно на стене у края проёма считалась бы заслонённой (луч уходит в проём или в стену)
      const ox = e.p[0] + e.n[0] * 0.03, oy = e.p[1] + e.n[1] * 0.03;
      const at = (sx: number, z: number) => new THREE.Vector3(ox + e.t[0] * sx, oy + e.t[1] * sx, e.z + z);
      return [
        ...[[-w, 0], [w, 0], [w, h], [-w, h]].map(([sx, z]) => ({ key, kind: 'vertex' as SnapKind, p: at(sx, z) })),
        ...[[0, 0], [w, h / 2], [0, h], [-w, h / 2]].map(([sx, z]) => ({ key, kind: 'midpoint' as SnapKind, p: at(sx, z) })),
        { key, kind: 'center' as SnapKind, p: at(0, h / 2) },
      ];
    });
    // Свои точки инструмента (extra) — мимо фильтра объектов: инструмент сам решил, что они нужны
    const extra = new Set(opts.extra ?? []);
    // На плане этажа геометрия выше среза не нарисована — и привязок к ней нет
    const planCut = this.level ? (this.levelCut ?? this.level.cut) + 1e-3 : Infinity;
    for (const s of [...this.snaps.points, ...this.indoorSnaps.points, ...this.belowOutlinePoints, ...doorPoints, ...facadePoints, ...extra]) {
      if (off.has(s.kind) || (!extra.has(s) && (!filter(s.key) || ((s as SnapPoint).also !== undefined && !filter((s as SnapPoint).also!)))) || opts.skip?.(s.p, s.key, s.kind) || (!extra.has(s) && s.p.z > planCut)) continue;
      v.set(s.p.x, s.p.y, s.p.z, 1).applyMatrix4(m);
      if (v.w <= 0) continue;
      const px: [number, number] = [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
      const d = Math.hypot(px[0] - point[0], px[1] - point[1]);
      if (d > radius) continue;
      // Штраф за менее важный тип — вершина в 6 px «ближе» середины ребра; выделенный объект — ещё на 8 px
      near.push({ s, d: d + SNAP_PRIORITY[s.kind] * 6 - (this.selected.has(s.key) ? SNAP_SELECTED_BONUS_PX : 0), px });
    }
    // Рёбра: ближайшая к лучу курсора точка ребра и основание перпендикуляра из opts.from
    const ray = this.focusRay(point);
    const onSeg = new THREE.Vector3(), foot = new THREE.Vector3(), ab = new THREE.Vector3(), ext0 = new THREE.Vector3(), ext1 = new THREE.Vector3();
    const toPx = (p: THREE.Vector3): [number, number] | undefined => {
      v.set(p.x, p.y, p.z, 1).applyMatrix4(m);
      return v.w > 0 ? [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight] : undefined;
    };
    const bonus = (key: string) => (this.selected.has(key) ? SNAP_SELECTED_BONUS_PX : 0);
    // Продолжение ребра «взводится» задержкой курсора над ребром (EXTENSION_ARM_MS) и гаснет через EXTENSION_TTL_MS
    const now = performance.now();
    const edgeId = (e: { a: THREE.Vector3; b: THREE.Vector3 }) => `${e.a.x.toFixed(2)},${e.a.y.toFixed(2)},${e.a.z.toFixed(2)};${e.b.x.toFixed(2)},${e.b.y.toFixed(2)},${e.b.z.toFixed(2)}`;
    if (this.edgeHover && now - this.edgeHover.since >= EXTENSION_ARM_MS) this.armedEdges.set(this.edgeHover.id, now + EXTENSION_TTL_MS);
    for (const [id, until] of this.armedEdges) if (until < now) this.armedEdges.delete(id);
    let hovered: { id: string; d: number } | undefined;
    /** Взведённые рёбра: пересечения их продолжений — привязка «продолжение соседних сторон». */
    const armedList: { a: THREE.Vector3; b: THREE.Vector3; key: string }[] = [];
    // Без точки инструмента — перпендикуляр из взведённой вершины откладывания (опорная точка основанием на ребре)
    const anchor = !opts.from && this.trackingEnabled && !off.has('tracking') && this.tracking && !this.tracking.point ? this.tracking.anchor : undefined;
    const perpFrom = opts.from ?? anchor;
    if (ray) for (const e of [...this.snaps.edges, ...this.indoorSnaps.edges, ...(opts.extraEdges ?? []) as SnapEdge[]]) {
      if (!filter(e.key) || opts.skip?.(e.a, e.key, 'edge') || opts.skip?.(e.b, e.key, 'edge') || Math.min(e.a.z, e.b.z) > planCut) continue;
      if (perpFrom && !off.has('perpendicular')) {
        ab.subVectors(e.b, e.a);
        const l2 = ab.lengthSq();
        const t = l2 ? foot.subVectors(perpFrom, e.a).dot(ab) / l2 : -1;
        // Только внутри ребра и не в его концах (там — вершины); from не на самой прямой
        if (t > 0.01 && t < 0.99) {
          foot.copy(e.a).addScaledVector(ab, t);
          const px = foot.distanceTo(perpFrom) > 0.05 ? toPx(foot) : undefined;
          const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
          if (px && d <= radius) near.push({ s: { kind: 'perpendicular', key: e.key, p: foot.clone() }, d: d + SNAP_PRIORITY.perpendicular * 6 - (anchor ? SNAP_SELECTED_BONUS_PX + 1 : bonus(e.key)), px, ...(anchor ? { along: anchor.clone(), virtual: true } : {}) });
        }
      }
      if (opts.noEdge) continue;
      // Продолжение ребра за его концы (до EXTENSION_M): точка на прямой ребра вне самого ребра
      ab.subVectors(e.b, e.a);
      const len = ab.length();
      const id = edgeId(e);
      const armed = this.armedEdges.has(id);
      if (armed && len > 0.05 && !off.has('corner')) armedList.push(e);
      if (armed && len > 0.05 && !off.has('extension')) {
        const k = EXTENSION_M / len;
        ext0.copy(e.a).addScaledVector(ab, -k);
        ext1.copy(e.b).addScaledVector(ab, k);
        ray.distanceSqToSegment(ext0, ext1, undefined, onSeg);
        const t = foot.subVectors(onSeg, e.a).dot(ab) / (len * len);
        if (t < -0.02 || t > 1.02) {
          const px = toPx(onSeg);
          const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
          if (px && d <= Math.min(radius, EXTENSION_RADIUS_PX)) {
            near.push({ s: { kind: 'extension', key: e.key, p: onSeg.clone() }, d: d + SNAP_PRIORITY.extension * 6 - bonus(e.key), px,
              along: (t < 0 ? e.a : e.b).clone() });
            this.armedEdges.set(id, now + EXTENSION_TTL_MS); // пока пользуемся — не гаснет
          }
        }
      }
      ray.distanceSqToSegment(e.a, e.b, undefined, onSeg);
      const px = toPx(onSeg);
      const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
      if (px && d <= radius && !off.has('edge')) near.push({ s: { kind: 'edge', key: e.key, p: onSeg.clone() }, d: d + SNAP_PRIORITY.edge * 6 - bonus(e.key), px });
      if (px && d <= EXTENSION_HOVER_PX && (!hovered || d < hovered.d)) hovered = { id, d };
    }
    // Пересечение продолжений двух взведённых рёбер (в плоскости первого; z — по нему): точка вне хотя бы одного из них
    for (let i = 0; i < armedList.length; i++) for (let j = i + 1; j < armedList.length; j++) {
      const e = armedList[i], f = armedList[j];
      if (Math.abs(e.a.z - f.a.z) > 0.05 || Math.abs(e.b.z - e.a.z) > 0.05 || Math.abs(f.b.z - f.a.z) > 0.05) continue;
      const ux = e.b.x - e.a.x, uy = e.b.y - e.a.y, vx = f.b.x - f.a.x, vy = f.b.y - f.a.y;
      const den = ux * vy - uy * vx;
      if (Math.abs(den) < 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy) * 1e3) continue;
      const t = ((f.a.x - e.a.x) * vy - (f.a.y - e.a.y) * vx) / den, u = ((f.a.x - e.a.x) * uy - (f.a.y - e.a.y) * ux) / den;
      const inE = t > 0.02 && t < 0.98, inF = u > 0.02 && u < 0.98;
      if (inE && inF) continue;
      const p = new THREE.Vector3(e.a.x + ux * t, e.a.y + uy * t, e.a.z);
      if (Math.min(Math.abs(t), Math.abs(t - 1)) * Math.hypot(ux, uy) > EXTENSION_M && !inE) continue;
      if (Math.min(Math.abs(u), Math.abs(u - 1)) * Math.hypot(vx, vy) > EXTENSION_M && !inF) continue;
      const px = toPx(p);
      const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
      if (px && d <= radius) near.push({ s: { kind: 'corner', key: e.key, p }, d: d + SNAP_PRIORITY.corner * 6 - bonus(e.key), px });
    }
    if (!hovered) this.edgeHover = undefined;
    else if (this.edgeHover?.id !== hovered.id) this.edgeHover = { id: hovered.id, since: now };
    // Оси откладывания через якорь и отложенная по ним виртуальная точка
    const track = this.trackingEnabled && !off.has('tracking') ? this.tracking : undefined;
    if (track) {
      track.px = toPx(track.anchor);
      track.pointPx = track.point && toPx(track.point);
      if (track.point && filter(track.key)) {
        const px = track.pointPx;
        const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
        if (px && d <= radius) near.push({ s: { kind: 'tracked', key: track.key, p: track.point.clone() }, d: d + SNAP_PRIORITY.tracked * 6, px, along: track.anchor.clone() });
      }
      if (ray) track.dirs.forEach((u, i) => {
        ext0.copy(track.anchor).addScaledVector(u, -TRACK_M);
        ext1.copy(track.anchor).addScaledVector(u, TRACK_M);
        ray.distanceSqToSegment(ext0, ext1, undefined, onSeg);
        const dist = foot.subVectors(onSeg, track.anchor).dot(u);
        if (Math.abs(dist) < 0.02) return;
        const px = toPx(onSeg);
        const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
        // Ось — построение пользователя: на ребре выделенного объекта она совпадает с ним и не должна ему уступать
        // (у ребра бонус выделенного — без него ось проигрывала, и число на ней не набиралось)
        if (px && d <= Math.min(radius, TRACK_RADIUS_PX)) near.push({ s: { kind: 'tracking', key: track.key, p: onSeg.clone(), axis: i, dist }, d: d + SNAP_PRIORITY.tracking * 6 - SNAP_SELECTED_BONUS_PX, px, along: track.anchor.clone() });
      });
    }
    // Перпендикуляр из якоря на линию от from (по оси Shift или к курсору): основание — угол 90° у линии
    if (track && opts.from && ray && !off.has('perpendicular')) {
      const a = opts.from, b = track.anchor;
      let d = opts.dir?.clone().setZ(0);
      if (!d && Math.abs(ray.direction.z) > 1e-6) {
        const t = (a.z - ray.origin.z) / ray.direction.z;
        if (t > 0) d = ray.at(t, new THREE.Vector3()).sub(a).setZ(0);
      }
      if (d && d.lengthSq() > 1e-8) {
        d.normalize();
        const s = (b.x - a.x) * d.x + (b.y - a.y) * d.y;
        const c = new THREE.Vector3(a.x + d.x * s, a.y + d.y * s, a.z);
        // Не у самой from и не когда якорь на линии (основание совпало бы с ним)
        if (Math.abs(s) > 0.05 && Math.hypot(b.x - c.x, b.y - c.y) > 0.05) {
          const px = toPx(c);
          const dist = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
          if (px && dist <= radius) near.push({ s: { kind: 'perpendicular', key: track.key, p: c }, d: dist + SNAP_PRIORITY.perpendicular * 6, px, along: b.clone(), virtual: true });
        }
      }
    }
    // Узел сетки основания (земля, вдоль осей здания) под курсором
    const grid = !off.has('grid') && filter(GRID_SNAP_KEY) && !this.sketching && this.gridVisible ? this.gridSnap(point) : undefined; // в наброске сетки не видно
    if (grid) {
      v.set(grid.x, grid.y, 0, 1).applyMatrix4(m);
      if (v.w > 0) {
        const px: [number, number] = [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
        const d = Math.hypot(px[0] - point[0], px[1] - point[1]);
        if (d <= radius) near.push({ s: { kind: 'grid', key: GRID_SNAP_KEY, p: grid }, d: d + SNAP_PRIORITY.grid * 6, px });
      }
    }
    // Видимость проверяем только у кандидатов в радиусе (луч на каждый — недёшево): заслонённые — в конец
    for (const c of near.sort((a, b) => a.d - b.d)) {
      if (best && c.d >= best.d) continue;
      // Оси и отложенная точка — построения пользователя: видны сквозь геометрию
      if (!c.virtual && c.s.kind !== 'tracking' && c.s.kind !== 'tracked' && this.snapHidden(c.s.p, c.px)) c.d += SNAP_HIDDEN_PENALTY_PX;
      if (!best || c.d < best.d) best = c;
    }
    if (track) { track.axis = best?.s.kind === 'tracking' ? best.s.axis : undefined; track.dist = best?.s.dist; }
    this.armTracking(best?.s.kind === 'vertex' && this.trackingEnabled && !off.has('tracking') ? best.s : undefined);
    if (!best) return;
    const { s, px, along } = best;
    const merc = new MercatorCoordinate(g.origin.x + s.p.x * g.metersToMerc, g.origin.y - s.p.y * g.metersToMerc, 0);
    return { kind: s.kind, key: s.key, local: s.p.clone(), lngLat: merc.toLngLat(), altitude: s.p.z + g.elevation, point: px, along, label: s.label, dist: s.dist, filletRadius: s.filletRadius };
  }

  /** Задержка курсора над вершиной с горизонтальными рёбрами взводит её якорем откладывания. */
  private armTracking(s: SnapPoint | undefined) {
    const id = s && `${s.key}:${s.p.x.toFixed(3)},${s.p.y.toFixed(3)},${s.p.z.toFixed(3)}`;
    if (this.vertexHover?.id === id) return;
    if (this.vertexHover) clearTimeout(this.vertexHover.timer);
    this.vertexHover = undefined;
    if (!s || !id || (this.tracking && !this.tracking.point && this.tracking.anchor.distanceTo(s.p) < 1e-3)) return;
    const timer = setTimeout(() => {
      this.vertexHover = undefined;
      const dirs: THREE.Vector3[] = [];
      const add = (u: THREE.Vector3) => { if (!dirs.some((v) => v.clone().cross(u).length() < 0.02)) dirs.push(u); };
      for (const e of [...this.snaps?.edges ?? [], ...this.indoorSnaps?.edges ?? []]) {
        const other = e.a.distanceTo(s.p) < 1e-3 ? e.b : e.b.distanceTo(s.p) < 1e-3 ? e.a : undefined;
        if (!other) continue;
        if (Math.abs(e.a.z - e.b.z) > 1e-3) {
          if (this.trackVertical && Math.hypot(e.a.x - e.b.x, e.a.y - e.b.y) < 1e-3) add(new THREE.Vector3(0, 0, 1));
          continue;
        }
        const u = other.clone().sub(s.p).setZ(0).normalize();
        add(u);
        add(new THREE.Vector3(-u.y, u.x, 0));
      }
      if (!dirs.length) return;
      this.tracking = { anchor: s.p.clone(), key: s.key, dirs };
      this.onTrackArmed?.();
    }, TRACK_ARM_MS);
    this.vertexHover = { id, since: performance.now(), timer };
  }

  /** Ближайший к лучу через точку экрана узел сетки на земле (z = 0). */
  private gridSnap(point: [number, number]): THREE.Vector3 | undefined {
    const ray = this.focusRay(point);
    if (!ray || Math.abs(ray.direction.z) < 1e-6) return;
    const t = -ray.origin.z / ray.direction.z;
    if (t <= 0) return;
    const q = ray.at(t, new THREE.Vector3());
    const f = this.focusAxes;
    const o: Pt = f?.origin ?? [0, 0], x: Pt = f?.x ?? [1, 0], y: Pt = f?.y ?? [0, 1];
    const dx = q.x - o[0], dy = q.y - o[1];
    const u = Math.round((dx * x[0] + dy * x[1]) / GRID_STEP) * GRID_STEP, w = Math.round((dx * y[0] + dy * y[1]) / GRID_STEP) * GRID_STEP;
    return new THREE.Vector3(o[0] + x[0] * u + y[0] * w, o[1] + x[1] * u + y[1] * w, 0);
  }

  /** Точка привязки заслонена геометрией сцены (между ней и камерой есть грань). */
  private snapHidden(p: THREE.Vector3, px: [number, number]): boolean {
    const ray = this.focusRay(px), g = this.groups.get(FOCUS_GROUP);
    if (!ray || !g) return false;
    const toSnap = ray.origin.distanceTo(p);
    const limit = toSnap - Math.max(0.05, toSnap * 0.002);
    const cut = this.level ? (this.levelCut ?? this.level.cut) + 1e-3 : Infinity;
    for (const it of g.items) {
      if (g.hidden.has(it.feature.key) || strokeOnly(g,it) || it.box.min.z > cut || !ray.intersectsBox(it.box)) continue;
      if (occludedByTriangles(it.positions,ray,limit,cut)) return true;
      // Дно здания не входит в буфер стен и крыши.
      if (Math.abs(ray.direction.z) > 1e-6 && it.box.min.z <= cut) {
        const t = (it.box.min.z-ray.origin.z)/ray.direction.z;
        if (t>0 && t<limit) {
          const q=ray.at(t,new THREE.Vector3());
          if(it.feature.polygons.some(poly=>pointInLocalRing([q.x,q.y],poly.outer.map(g.toLocal)) && !poly.inners.some(r=>pointInLocalRing([q.x,q.y],r.map(g.toLocal))))) return true;
        }
      }
    }
    return false;
  }

  private occluderF32 = new Float32Array();
  private occluderSrc?: number[];
  private occluderLen = -1;

  /**
   * Точка сцены режима здания закрыта от камеры стенами этажа или оболочкой здания (значки и подписи плана:
   * закрытые не рисуются поверх стен).
   */
  focusPointHidden(p: THREE.Vector3): boolean {
    const px = this.focusProjector()?.(p);
    if (!px) return false;
    if (this.snapHidden(p, px)) return true;
    if (this.hiddenByOtherBuildings(p, px)) return true;
    const src = this.indoorEdgeOccluders;
    if (src !== this.occluderSrc || src.length !== this.occluderLen) {
      this.occluderF32 = new Float32Array(src); this.occluderSrc = src; this.occluderLen = src.length;
    }
    if (!this.occluderF32.length) return false;
    const ray = this.focusRay(px);
    if (!ray) return false;
    const d = ray.origin.distanceTo(p);
    // Значок на самой стене (вход, дверь) своей стеной не закрыт
    return occludedByTriangles(this.occluderF32, ray, d - 0.3);
  }

  /** Точка сцены здания p (на экране px) закрыта зданиями окружения (другие группы на карте). */
  private hiddenByOtherBuildings(p: THREE.Vector3, px: [number, number]): boolean {
    const f = this.groups.get(FOCUS_GROUP);
    if (!f || !this.map) return false;
    const canvas = this.map.getCanvas();
    const x = (px[0] / canvas.clientWidth) * 2 - 1, y = 1 - (px[1] / canvas.clientHeight) * 2;
    const world = p.clone().applyMatrix4(f.model);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
    for (const g of this.activeGroups()) {
      if (g === f) continue;
      const inv = g.camera.projectionMatrix.clone().invert();
      const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv), far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
      const ray = new THREE.Ray(near, far.sub(near).normalize());
      if (!ray.intersectsBox(groupBox(g))) continue;
      const d = ray.origin.distanceTo(world.clone().applyMatrix4(g.model.clone().invert())) - 0.5;
      for (const item of g.items) {
        if (g.hidden.has(item.feature.key) || strokeOnly(g, item) || !ray.intersectsBox(item.box)) continue;
        const pos = item.positions;
        for (let i = 0; i < pos.length; i += 9) {
          a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
          if (ray.intersectTriangle(a, b, c, false, hit) && hit.distanceTo(ray.origin) < d && !this.hiddenByCut(g, hit)) return true;
        }
      }
    }
    return false;
  }

  /**
   * Луч из камеры через точку экрана в метрах вокруг origin (x — восток, y — север, z — высота над уровнем моря),
   * для инструментов в режиме карты, где сцены здания нет.
   */
  mapRay(point: [number, number], origin: MercatorCoordinate): THREE.Ray | undefined {
    const r = this.worldRay(point);
    if (!r) return;
    const s = origin.meterInMercatorCoordinateUnits();
    const toLocal = (v: THREE.Vector3) => new THREE.Vector3((v.x - origin.x) / s, -(v.y - origin.y) / s, v.z / s);
    const near = toLocal(r.origin), far = toLocal(r.at(1, new THREE.Vector3()));
    return new THREE.Ray(near, far.sub(near).normalize());
  }

  /** Привязка к зданиям карты в режиме карты (сцены здания нет): local — в метрах вокруг frame, как mapRay. */
  mapModeSnap(point: [number, number], frame: MercatorCoordinate): SnapHit | undefined {
    if (!this.snapsEnabled || this.snapsSuspended) return;
    const candidates = [this.mapGroupSnap(point, () => true, SNAP_RADIUS_PX, {}, frame), this.cloudSnap(point, () => true, SNAP_RADIUS_PX, {}, frame)];
    return candidates.filter((h): h is SnapHit => !!h).sort((a, b) => Math.hypot(a.point[0] - point[0], a.point[1] - point[1]) - Math.hypot(b.point[0] - point[0], b.point[1] - point[1]))[0];
  }

  /** Луч из камеры в мировых координатах Меркатора (направление не нормировано). */
  private worldRay(point: [number, number]): THREE.Ray | undefined {
    if (!this.map || !this.lastMain) return;
    const canvas = this.map.getCanvas();
    const inv = this.lastMain.clone().invert();
    const x = (point[0] / canvas.clientWidth) * 2 - 1, y = 1 - (point[1] / canvas.clientHeight) * 2;
    const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv), far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
    return new THREE.Ray(near, far.sub(near));
  }

  /** Луч из камеры через точку экрана — в метрах сцены режима одного здания. */
  focusRay(point: [number, number]): THREE.Ray | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.map || !this.lastMain) return;
    const canvas = this.map.getCanvas();
    const inv = this.lastMain.clone().multiply(g.model).invert();
    const x = (point[0] / canvas.clientWidth) * 2 - 1, y = 1 - (point[1] / canvas.clientHeight) * 2;
    const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv), far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
    return new THREE.Ray(near, far.sub(near).normalize());
  }

  /** Точка сцены режима одного здания на экране (px); undefined — за камерой. */
  /** Проекция многих точек за кадр: матрица считается один раз (focusProject — для одной). */
  focusProjector(): ((p: THREE.Vector3) => [number, number] | undefined) | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.map || !this.lastMain) return;
    const m = this.lastMain.clone().multiply(g.model);
    const canvas = this.map.getCanvas();
    const w = canvas.clientWidth, h = canvas.clientHeight, v = new THREE.Vector4();
    return (p) => {
      v.set(p.x, p.y, p.z, 1).applyMatrix4(m);
      return v.w <= 0 ? undefined : [(v.x / v.w + 1) / 2 * w, (1 - v.y / v.w) / 2 * h];
    };
  }

  /** Проектор точек lon/lat + высота над землёй (м) в пиксели экрана по матрице последнего кадра. */
  geoProjector(): ((lngLat: LonLat, altitude: number) => [number, number] | undefined) | undefined {
    if (!this.map || !this.lastMain) return;
    const m = this.lastMain;
    const canvas = this.map.getCanvas();
    const w = canvas.clientWidth, h = canvas.clientHeight, v = new THREE.Vector4();
    return ([lng, lat], altitude) => {
      const c = MercatorCoordinate.fromLngLat({ lng, lat }, altitude);
      v.set(c.x, c.y, c.z, 1).applyMatrix4(m);
      return v.w <= 0 ? undefined : [(v.x / v.w + 1) / 2 * w, (1 - v.y / v.w) / 2 * h];
    };
  }

  focusProject(p: THREE.Vector3): [number, number] | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.map || !this.lastMain) return;
    const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(this.lastMain.clone().multiply(g.model));
    if (v.w <= 0) return;
    const canvas = this.map.getCanvas();
    return [(v.x / v.w + 1) / 2 * canvas.clientWidth, (1 - v.y / v.w) / 2 * canvas.clientHeight];
  }

  /**
   * Все пересечения луча из точки экрана с объектами сцены режима здания, по удалённости. У объекта нет
   * треугольников дна — нижнюю грань (плоскость низа внутри контура) добавляем как отдельное пересечение.
   * wall — стена (почти вертикальный треугольник).
   */
  /** Куски арок здания режима (по объектам). */
  private focusPassagePieces(): PassagePiece[] {
    const g = this.groups.get(FOCUS_GROUP);
    return g ? g.items.filter((it) => !g.hidden.has(it.feature.key)).flatMap((it) => it.passage?.ways ?? []) : [];
  }

  /**
   * Арка под курсором: луч упёрся в её стенку, потолок или основание (земля в проёме) — id пути.
   * На плане этажа — только если этаж проходит через арку.
   */
  pickPassage(point: [number, number], floor = 0): number | undefined {
    const pieces = this.focusPassagePieces().filter((p) => floor < p.z - 0.01);
    const ray = this.focusRay(point);
    if (!pieces.length || !ray) return;
    const inside = (x: number, y: number, ps: LocalPolygon[], tol: number) => ps.some((q) =>
      (pointInLocalRing([x, y], q.outer) || ringNear([x, y], q.outer, tol)) && !q.inners.some((h) => pointInLocalRing([x, y], h)));
    const hit = this.focusRayHits(point)[0];
    if (hit) for (const p of pieces) if (hit.local.z <= p.z + 0.05 && inside(hit.local.x, hit.local.y, p.opening, 0.15)) return p.id;
    if (Math.abs(ray.direction.z) < 1e-6) return;
    const t = (floor - ray.origin.z) / ray.direction.z;
    if (t <= 0 || (hit && hit.t < t - 0.01)) return;
    const q = ray.at(t, new THREE.Vector3());
    return pieces.find((p) => inside(q.x, q.y, p.opening, 0))?.id;
  }

  private passageHighlight?: THREE.Object3D;
  /** Подсветка выбранных арок: объём проёма — пунктиром, ось пути — сплошной линией (синим). */
  /** Ключи нарисованных на карте объектов, у которых среди узлов контура или входов есть эти узлы. */
  featuresWithNodes(ids: Set<number>): string[] {
    const out = new Set<string>();
    for (const [key, g] of this.groups) {
      if (key === FOCUS_GROUP) continue;
      for (const it of g.items) {
        const f = it.feature;
        if (f.entrances?.some((e) => ids.has(e.id)) || f.polygons.some((p) => [...(p.outerIds ?? []), ...(p.innerIds ?? []).flat()].some((id) => ids.has(id)))) out.add(f.key);
      }
    }
    return [...out];
  }

  setPassageSelection(ids: number[]) {
    if (this.passageHighlight) { this.passageHighlight.parent?.remove(this.passageHighlight); disposeTree(this.passageHighlight); this.passageHighlight = undefined; }
    for (const o of this.mapPassageHighlights) { o.parent?.remove(o); disposeTree(o); }
    this.mapPassageHighlights = [];
    const focusGroup = this.groups.get(FOCUS_GROUP);
    // На карте — в сцене каждой группы тайла, где у зданий есть куски этой арки (координаты — её локальные)
    if (!focusGroup && ids.length) {
      for (const [key, g] of this.groups) {
        if (key === FOCUS_GROUP) continue;
        const pieces = g.items.flatMap((it) => it.passage?.ways ?? []).filter((p) => ids.includes(p.id));
        if (!pieces.length) continue;
        const root = this.passageHighlightRoot(pieces);
        g.scene.add(root);
        this.mapPassageHighlights.push(root);
      }
      this.map?.triggerRepaint();
      return;
    }
    const pieces = this.focusPassagePieces().filter((p) => ids.includes(p.id));
    if (pieces.length) {
      const root = this.passageHighlightRoot(pieces);
      this.toolOverlay.add(root);
      this.passageHighlight = root;
    }
    this.map?.triggerRepaint();
  }
  private mapPassageHighlights: THREE.Object3D[] = [];

  /** Объём проёма арок — пунктиром, ось пути — толстой линией (синим), поверх всего. */
  private passageHighlightRoot(pieces: PassagePiece[]): THREE.Group {
    {
      const overlay = { depthTest: false, depthWrite: false, transparent: true };
      const dashed = new THREE.LineDashedMaterial({ color: 0x2563eb, dashSize: 0.4, gapSize: 0.25, ...overlay });
      const root = new THREE.Group();
      const seg: number[] = [];
      const axes = new Map<number, Pt[]>();
      for (const p of pieces) {
        axes.set(p.id, p.line);
        for (const q of p.opening) for (const r of [q.outer, ...q.inners]) r.forEach((a, i) => {
          const b = r[(i + 1) % r.length];
          seg.push(a[0], a[1], 0.02, b[0], b[1], 0.02, a[0], a[1], p.z, b[0], b[1], p.z, a[0], a[1], 0.02, a[0], a[1], p.z);
        });
      }
      const box = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)), dashed);
      box.computeLineDistances();
      box.renderOrder = 1003;
      root.add(box);
      // Ось пути — толстой яркой линией (пиксели экрана), поверх всего
      const canvas = this.map?.getCanvas();
      const thick = new LineMaterial({ color: 0x1d4ed8, linewidth: 4, ...overlay });
      if (canvas) thick.resolution.set(canvas.width, canvas.height);
      for (const line of axes.values()) {
        const geo = new LineGeometry();
        geo.setPositions(line.flatMap(([x, y]) => [x, y, 0.05]));
        const axis = new Line2(geo, thick);
        axis.frustumCulled = false;
        axis.renderOrder = 1004;
        root.add(axis);
        const pts = new THREE.Points(new THREE.BufferGeometry().setFromPoints(line.map(([x, y]) => new THREE.Vector3(x, y, 0.05))),
          new THREE.PointsMaterial({ color: 0x1d4ed8, size: 7, sizeAttenuation: false, ...overlay }));
        pts.renderOrder = 1004;
        root.add(pts);
      }
      return root;
    }
  }

  focusRayHits(point: [number, number], allowed: (key: string) => boolean = () => true): FocusHit[] {
    const g = this.groups.get(FOCUS_GROUP);
    const ray = this.focusRay(point);
    if (!g || !ray) return [];
    const out: FocusHit[] = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3(), n = new THREE.Vector3();
    for (const it of g.items) {
      const key = it.feature.key;
      if (g.hidden.has(key) || strokeOnly(g, it) || !allowed(key) || !ray.intersectsBox(it.box)) continue;
      const pos = it.positions;
      for (let i = 0; i < pos.length; i += 9) {
        a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
        if (!ray.intersectTriangle(a, b, c, false, p)) continue;
        if (this.level && p.z > (this.levelCut ?? this.level.cut) + 1e-3) continue; // выше среза этажа — не видно
        n.subVectors(c, b).cross(a.clone().sub(b));
        if (n.lengthSq() < 1e-10) continue;
        n.normalize();
        // Горизонтальный треугольник на высоте низа объекта с объёмом — его дно, а не крыша
        const bottom = Math.abs(n.z) >= 0.3 && Math.abs(p.z - it.box.min.z) < 1e-3 && it.box.max.z - it.box.min.z >= MIN_THICKNESS;
        out.push({ key, t: p.distanceTo(ray.origin), local: p.clone(), face: Math.abs(n.z) < 0.3 ? 'wall' : bottom ? 'bottom' : 'roof' });
      }
      // Дно: плоскость низа, точка внутри контура
      const z = it.box.min.z;
      if (Math.abs(ray.direction.z) > 1e-6) {
        const t = (z - ray.origin.z) / ray.direction.z;
        if (t > 0) {
          const q = ray.at(t, new THREE.Vector3());
          const inside = it.feature.polygons.some((poly) => pointInLocalRing([q.x, q.y], poly.outer.map(g.toLocal))
            && !poly.inners.some((r) => pointInLocalRing([q.x, q.y], r.map(g.toLocal))));
          if (inside && !(this.level && q.z > (this.levelCut ?? this.level.cut) + 1e-3)) out.push({ key, t, local: q, face: 'bottom' });
        }
      }
    }
    // Совпадающие грани (плоский контур на крыше соседа, отступ) — первым выделенный объект, затем плоский:
    // иначе инструмент берёт соседа, хотя выделен и виден новый контур
    const rank = (h: FocusHit) => (this.selected.has(h.key) ? 0 : thinItem(g.byKey.get(h.key)!) ? 1 : 2);
    // У плоского контура верх и низ совпадают — первым верх (тянуть вверх), низ — вторым (Shift: задняя грань)
    const faceRank = (h: FocusHit) => (h.face === 'roof' ? 0 : h.face === 'wall' ? 1 : 2);
    return out.sort((x, y) => (Math.abs(x.t - y.t) < TIE_DEPTH
      ? rank(x) - rank(y) || (x.key === y.key ? faceRank(x) - faceRank(y) : 0) || x.t - y.t : x.t - y.t));
  }

  /**
   * Попадания луча в плоские следы сцены режима здания (контур под частями — focusRayHits их не видит): верх следа
   * внутри контура. Для «Рассечь» — кольцо можно начать и в контуре здания.
   */
  focusFlatHits(point: [number, number]): FocusHit[] {
    const g = this.groups.get(FOCUS_GROUP);
    const ray = this.focusRay(point);
    if (!g || !ray || Math.abs(ray.direction.z) < 1e-6) return [];
    const out: FocusHit[] = [];
    for (const it of g.items) {
      if (g.hidden.has(it.feature.key) || !strokeOnly(g, it) || it.box.isEmpty()) continue;
      const t = (it.box.max.z - ray.origin.z) / ray.direction.z;
      if (!(t > 0)) continue;
      const q = ray.at(t, new THREE.Vector3());
      const inside = it.feature.polygons.some((poly) => pointInLocalRing([q.x, q.y], poly.outer.map(g.toLocal))
        && !poly.inners.some((r) => pointInLocalRing([q.x, q.y], r.map(g.toLocal))));
      if (inside) out.push({ key: it.feature.key, t, local: q, face: 'roof' });
    }
    return out;
  }

  /** Контуры объекта сцены режима здания в метрах (для работы с рёбрами). */
  indoorEditPolygons?: (key: string) => { outer: Pt[]; inners: Pt[][] }[] | undefined;
  indoorMovePreview?: (keys: string[], offset: THREE.Vector3 | undefined) => boolean;

  focusPolygons(key: string): { outer: Pt[]; inners: Pt[][] }[] | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    const it = g?.byKey.get(key);
    if (!g || !it) return this.indoorEditPolygons?.(key);
    return it.feature.polygons.map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) }));
  }

  /** Габариты объекта в сцене режима здания (метры). */
  /** Габариты всего здания режима здания (метры сцены). */
  focusBox(): THREE.Box3 | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    const box = g && groupBox(g);
    return box && !box.isEmpty() ? box : undefined;
  }

  focusItemBox(key: string): THREE.Box3 | undefined {
    return this.groups.get(FOCUS_GROUP)?.byKey.get(key)?.box;
  }

  /** Сменить плоские следы сцены режима здания (контур получил или потерял building:part); вернёт, чьи сменились — их перестроить. */
  setFocusFlat(flat: Iterable<string>): string[] {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g) return [];
    const next = new Set(flat);
    const changed = [...new Set([...g.flat, ...next])].filter((k) => g.flat.has(k) !== next.has(k));
    g.flat.clear();
    for (const k of next) g.flat.add(k);
    return changed;
  }

  /** Плоский след в сцене режима здания (контур под частями): высоты у него нет. */
  focusFlat(key: string): boolean {
    const g = this.groups.get(FOCUS_GROUP);
    const it = g?.byKey.get(key);
    return !!g && !!it && strokeOnly(g, it);
  }

  /** Временно перестроить объект сцены режима здания по другим тегам (превью инструмента «Вытянуть»). */
  previewFocusFeature(f: Feature3D) {
    this.previewFocusFeatures([f]);
  }

  /** Несколько объектов разом: геометрия здания пересобирается один раз, а не на каждый. */
  previewFocusFeatures(fs: Feature3D[]) {
    const g = this.groups.get(FOCUS_GROUP);
    const list = fs.filter((f) => g?.byKey.has(f.key));
    if (!g || !list.length) return;
    this.replaceItems(g, list);
    this.snaps = undefined;
    this.updateHiddenEdges();
  }

  /**
   * Верхние точки сгенерированной крыши объекта (конёк, вершина пирамиды или купола, верхнее ребро односкатной),
   * метры сцены режима здания; у крыши нулевой высоты непустой формы — те же места на уровне верха стен.
   * Пусто — крыша плоская.
   */
  focusRoofTop(key: string): THREE.Vector3[] {
    const g = this.groups.get(FOCUS_GROUP);
    const it = g?.byKey.get(key);
    if (!g || !it || it.box.isEmpty()) return [];
    let pos: ArrayLike<number> = it.positions;
    let from = it.wallVertices * 3;
    const wallTop = Math.min(computeHeights(it.tags).wallTop, it.box.max.z);
    let top = -Infinity;
    for (let i = from; i < pos.length; i += 3) top = Math.max(top, pos[i + 2]);
    // Крыша нулевой высоты непустой формы: где был бы конёк — по пробной крыше высотой 1 м (в сцену не идёт),
    // точки — на уровне верха стен: за них конёк вытягивают обратно
    let flatten = false;
    if (!(top > wallTop + 0.05)) {
      const prep = prepItem(g, it.feature);
      if (prep.heights.roofShape === 'flat') return [];
      pos = buildTriangles(prep.polys, { ...prep.heights, top: prep.heights.wallTop + 1, roofHeight: 1 }, prep.tags).roof;
      from = 0;
      top = -Infinity;
      for (let i = 0; i < pos.length; i += 3) top = Math.max(top, pos[i + 2]);
      if (!(top > prep.heights.wallTop + 0.05)) return [];
      flatten = true;
    }
    const out: THREE.Vector3[] = [];
    for (let i = from; i < pos.length; i += 3) {
      if (pos[i + 2] < top - 0.05) continue;
      const p = new THREE.Vector3(pos[i], pos[i + 1], flatten ? wallTop : pos[i + 2]);
      if (!out.some((q) => q.distanceToSquared(p) < 0.01)) out.push(p);
    }
    return out;
  }

  /**
   * Профиль над стеной a–b объекта (метры сцены): точки его геометрии выше верха стен, лежащие в вертикальной плоскости
   * стены (фронтон двускатной крыши, высокая сторона односкатной), — верхняя огибающая, от b к a. Пусто — над стеной
   * ничего нет (вальма уходит от стены).
   */
  focusWallProfile(key: string, a: Pt, b: Pt, wallTop: number): THREE.Vector3[] {
    const it = this.groups.get(FOCUS_GROUP)?.byKey.get(key);
    const ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey);
    if (!it || len < 1e-6) return [];
    const pos = it.positions;
    const pts: { s: number; z: number }[] = [];
    for (let i = 0; i < pos.length; i += 3) {
      const z = pos[i + 2];
      if (z <= wallTop + 0.05) continue;
      const dx = pos[i] - a[0], dy = pos[i + 1] - a[1];
      const s = (dx * ex + dy * ey) / (len * len);
      if (Math.abs(dx * ey - dy * ex) / len < 0.05 && s > -1e-3 && s < 1 + 1e-3) pts.push({ s, z });
    }
    // Верхняя огибающая (монотонная цепь): внутренние точки треугольников фронтона не нужны
    pts.sort((p, q) => p.s - q.s || p.z - q.z);
    const hull: { s: number; z: number }[] = [];
    for (const p of pts) {
      const last = hull[hull.length - 1];
      if (last && Math.abs(last.s - p.s) < 1e-6 && Math.abs(last.z - p.z) < 1e-6) continue; // та же точка соседних треугольников
      while (hull.length >= 2) {
        const o = hull[hull.length - 2], q = hull[hull.length - 1];
        if ((q.s - o.s) * (p.z - o.z) - (q.z - o.z) * (p.s - o.s) >= 0) hull.pop(); else break;
      }
      hull.push(p);
    }
    return hull.reverse().map(({ s, z }) => new THREE.Vector3(a[0] + s * ex, a[1] + s * ey, z));
  }

  /** Точки привязки объекта сцены режима здания (вершины, середины, центры) по текущей геометрии. */
  focusSnapPoints(key: string): NonNullable<SnapOpts['extra']> {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g) return [];
    this.snaps ??= collectSnaps(g, this.floorMarks, this.level?.floor);
    return this.snaps.points.filter((s) => s.key === key).map((s) => ({ kind: s.kind, key: s.key, p: s.p.clone(), label: s.label, filletRadius: s.filletRadius }));
  }

  /** Метры сцены режима → координаты. */
  /**
   * Стена или колонна плана этажа под курсором: луч против их вертикальных граней (от пола до среза) и крышек
   * сечения. t — расстояние вдоль луча (сравнить с полом помещения: что ближе, то и выбрано).
   */
  pickIndoorSolid(point: [number, number], rooms = false): { key: string; t: number; side?: { polygon: number; ring: number; edge: number } } | undefined {
    const g = this.groups.get(FOCUS_GROUP), lv = this.level;
    const ray = this.focusRay(point);
    if (!g || !lv || !ray) return;
    const top = this.levelCut ?? lv.cut;
    let best: { key: string; t: number; side?: { polygon: number; ring: number; edge: number } } | undefined;
    const take = (key: string, t: number, side?: { polygon: number; ring: number; edge: number }) => {
      if (t > 0 && (!best || t < best.t - 1e-4 || (Math.abs(t - best.t) < 1e-4 && !side))) best = { key, t, side };
    };
    const o = ray.origin, d = ray.direction;
    // Производную сторону можно выбрать только там, где действительно нарисована стена:
    // без наружного периметра, дверных проёмов и участков, отсечённых оболочкой крыши.
    let wallT = Infinity;
    if (rooms) {
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3();
      for (let i = 0; i < this.indoorWallPositions.length; i += 9) {
        a.fromArray(this.indoorWallPositions, i); b.fromArray(this.indoorWallPositions, i + 3); c.fromArray(this.indoorWallPositions, i + 6);
        if (ray.intersectTriangle(a, b, c, false, hit)) wallT = Math.min(wallT, hit.distanceTo(o));
      }
    }
    for (const it of lv.items) {
      if (it.kind !== 'wall' && it.kind !== 'column' && !(rooms && it.kind === 'room')) continue;
      for (const [polygon, p] of it.polygons.entries()) {
        for (const [ringIndex, ring] of (it.line ? [p.outer] : [p.outer, ...p.inners]).entries()) {
          const rp = ring.map(g.toLocal);
          const n = it.line ? rp.length - 1 : rp.length;
          for (let i = 0; i < n; i++) {
            const [ax, ay] = rp[i], [bx, by] = rp[(i + 1) % rp.length];
            // Вертикальная плоскость стены: нормаль (ny, -nx) к отрезку; толщины у стены нет — допуск по краям
            const ex = bx - ax, ey = by - ay, len = Math.hypot(ex, ey);
            if (len < 1e-6) continue;
            const nx = ey / len, ny = -ex / len;
            const den = d.x * nx + d.y * ny;
            if (Math.abs(den) < 1e-9) continue;
            const t = ((ax - o.x) * nx + (ay - o.y) * ny) / den;
            const hx = o.x + d.x * t, hy = o.y + d.y * t, hz = o.z + d.z * t;
            const u = ((hx - ax) * ex + (hy - ay) * ey) / (len * len);
            if (u < -0.02 || u > 1.02 || hz < it.z - 0.01 || hz > wallTopOf(it, top) + 0.01) continue;
            if (it.kind === 'room' && Math.abs(t - wallT) > 0.02) continue;
            take(it.key, t, it.kind === 'room' ? { polygon, ring: ringIndex, edge: i } : undefined);
          }
        }
        // Крышка сечения колонны и стены-полигона
        const capOuter = it.counter ? this.counterFootprint(g, it, p.outer.map(g.toLocal), lv.items) : it.line ? it.linearWall ? undefined : closedWallCap(p.outer.map(g.toLocal)) : p.outer.map(g.toLocal);
        if (it.kind !== 'room' && capOuter && Math.abs(d.z) > 1e-9) {
          const t = ((it.counter || !it.railing ? wallTopOf(it, top) : top) - o.z) / d.z;
          const q: Pt = [o.x + d.x * t, o.y + d.y * t];
          if (pointInLocalRing(q, capOuter) && (it.line || !p.inners.some((h) => pointInLocalRing(q, h.map(g.toLocal))))) take(it.key, t);
        }
      }
    }
    return best;
  }

  focusToLngLat(x: number, y: number): LonLat | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g) return;
    const ll = new MercatorCoordinate(g.origin.x + x * g.metersToMerc, g.origin.y - y * g.metersToMerc, 0).toLngLat();
    return [ll.lng, ll.lat];
  }

  /** Координаты → метры сцены режима. */
  focusToLocal(p: LonLat): Pt | undefined {
    return this.groups.get(FOCUS_GROUP)?.toLocal(p);
  }

  /**
   * Превью перемещения: вершины объектов сдвигаются прямо в слитой геометрии (без пересборки).
   * offset undefined — вернуть на место.
   */
  setMovePreview(keys: string[], offset: THREE.Vector3 | undefined) {
    if (this.indoorMovePreview?.(keys, offset)) return;
    const doors = keys.filter(key => this.doors.some(d => d.key === key));
    const wasMoving = doors.some(key => this.doorMoveOffsets.has(key));
    for (const key of doors) {
      if (offset) this.doorMoveOffsets.set(key, offset.clone());
      else this.doorMoveOffsets.delete(key);
    }
    if (doors.length) {
      // При движении меняем только трансформации моделей. Пересборка этажа,
      // CSG проёмов и рёбра нужны после записи геометрии, а не на каждом mousemove.
      for (const child of this.doorObj?.children ?? []) {
        if (!doors.includes(child.userData.doorKey) || !child.userData.doorBasePosition) continue;
        child.position.copy(child.userData.doorBasePosition).add(offset ?? new THREE.Vector3());
      }
      if (!wasMoving || !offset) this.applyIndoorSelection();
      for (const child of this.indoorSelObj?.children ?? []) {
        if (doors.includes(child.userData.doorKey)) child.position.copy(offset ?? new THREE.Vector3());
      }
      this.map?.triggerRepaint();
    }
    const buildings = keys.filter(key => !doors.includes(key));
    if (!buildings.length) return;
    this.setTransformPreview(buildings, offset && new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z));
  }

  /** Предпросмотр поворота keys на angle (радианы, против часовой) вокруг вертикали через pivot; undefined — сбросить. */
  setRotatePreview(keys: string[], pivot: THREE.Vector3 | undefined, angle: number) {
    this.setTransformPreview(keys, pivot && new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, 0)
      .multiply(new THREE.Matrix4().makeRotationZ(angle)).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, 0)));
  }

  /** Предпросмотр произвольного преобразования m (масштаб); undefined — сбросить. */
  setMatrixPreview(keys: string[], m: THREE.Matrix4 | undefined) {
    this.setTransformPreview(keys, m);
  }

  /** Предпросмотр преобразования m у объектов keys (перемещение, поворот); undefined — вернуть как было. */
  private setTransformPreview(keys: string[], m: THREE.Matrix4 | undefined) {
    const g = this.groups.get(FOCUS_GROUP);
    const attr = g?.mesh?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!g || !attr) return;
    const pos = attr.array as Float32Array;
    const e = (m ?? new THREE.Matrix4()).elements;
    const tx = (b: Float32Array, i: number, out: Float32Array, o: number) => {
      const x = b[i], y = b[i + 1], z = b[i + 2];
      out[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      out[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      out[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    };
    for (const k of keys) {
      const it = g.byKey.get(k);
      if (!it || g.hidden.has(k)) continue;
      const base = it.positions, o = it.start * 3;
      for (let i = 0; i < base.length; i += 3) tx(base, i, pos, o + i);
      // Стекло — в своём буфере, в общем его диапазоны нулевые
      const gattr = g.glass?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      let go = it.glassStart * 3;
      for (const [a, b] of glassRanges(it)) pos.fill(0, o + a * 3, o + b * 3);
      if (gattr && it.glassStart >= 0) {
        const gp = gattr.array as Float32Array;
        for (const src of glassParts(it)) for (let i = 0; i < src.length; i += 3, go += 3) tx(src, i, gp, go);
        gattr.needsUpdate = true;
      }
    }
    attr.needsUpdate = true;
    // Рёбра преобразуемых — отдельным объектом с той же матрицей; остальные остаются на месте
    if (m && !this.movingEdges && this.graphics.edges && g.mesh) {
      this.applyEdges(g, new Set(keys));
      this.movingEdges = edgeLines(keys.filter((k) => !g.hidden.has(k)).map((k) => g.byKey.get(k)).filter((it): it is Item => !!it), EDGE_MATERIAL);
      g.scene.add(this.movingEdges);
    } else if (!m && this.movingEdges) {
      this.movingEdges.parent?.remove(this.movingEdges);
      this.movingEdges.geometry.dispose();
      this.movingEdges = undefined;
      this.applyEdges(g);
    }
    for (const obj of [this.movingEdges, ...(this.selEdges.get(g) ?? [])]) {
      if (!obj) continue;
      obj.matrixAutoUpdate = false;
      obj.matrix.copy(m ?? new THREE.Matrix4());
      obj.matrixWorldNeedsUpdate = true;
    }
    this.map?.triggerRepaint();
  }

  /** Не рисуемые в режиме просмотра объекты (голые контуры отношений) — копятся по мере загрузки тайлов. */
  private readonly viewHidden = new Set<string>();

  hideInView(keys: string[]) {
    for (const k of keys) this.viewHidden.add(k);
  }

  /** После правки тегов объект мог перестать (или начать) быть голым контуром; геометрию пересоберёт updateFeature. */
  setViewHidden(key: string, hidden: boolean) {
    if (hidden) this.viewHidden.add(key); else this.viewHidden.delete(key);
    for (const [k, g] of this.groups) {
      if (k === FOCUS_GROUP || !g.byKey.has(key)) continue;
      if (hidden) g.hidden.add(key); else g.hidden.delete(key);
    }
  }

  /** Скрыть объекты режима здания (глазик в списке частей) — только показ, на данные не влияет. */
  /** shellKeep — из скрытых те, что остаются объёмом оболочки (срез плана над ними — по ним). */
  setFocusHidden(keys: Iterable<string>, shellKeep: Iterable<string> = []) {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g) return;
    g.hidden.clear();
    for (const k of keys) g.hidden.add(k);
    g.shellKeep.clear();
    for (const k of shellKeep) g.shellKeep.add(k);
    this.snaps = undefined;
    // Соприкасающиеся грани — без скрытых: части, у которых контакты поменялись, пересобираем
    if (g.contacts) {
      g.contacts = buildContacts(g, g.items.map((it) => it.feature));
      for (let i = 0; i < g.items.length; i++) {
        const it = g.items[i];
        if (contactKeys(g, it.feature) === it.contacts) continue;
        const item = buildItem(g, it.feature);
        if (it.edges) item.edges = itemEdges(item);
        g.items[i] = item;
        g.byKey.set(item.feature.key, item);
      }
    }
    this.rebuildGeometry(g);
    this.updateJunctions(g);
    this.updateHiddenEdges();
    this.map?.triggerRepaint();
  }

  /** Изоляция: пунктир по линиям стыка видимых частей со скрытыми. */
  private updateJunctions(g: MeshGroup) {
    const old = g.scene.getObjectByName('part-junctions') as THREE.LineSegments | undefined;
    if (old) { g.scene.remove(old); old.geometry.dispose(); }
    if (!g.hidden.size || !g.contacts) return;
    const lines = timed('здание: стыки частей', () => junctionLines(g.contacts!.solids, g.hidden));
    if (!lines.length) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    JUNCTION_MATERIAL.clippingPlanes = MATERIAL.clippingPlanes;
    const obj = new THREE.LineSegments(geom, JUNCTION_MATERIAL);
    obj.computeLineDistances();
    obj.name = 'part-junctions';
    obj.renderOrder = 997;
    obj.frustumCulled = false;
    obj.raycast = () => {};
    g.scene.add(obj);
  }

  private hovered?: string;

  /** Подсветка объема при наведении (как выделение). */
  setHover(key: string | undefined) {
    if (key === this.hovered) return;
    const prev = this.hovered;
    this.hovered = key;
    for (const g of this.sceneGroups()) {
      for (const k of [prev, key]) {
        const it = k ? g.byKey.get(k) : undefined;
        if (it) this.paintItem(g, it);
      }
      if (g.strokes || [prev, key].some((k) => k && g.byKey.has(k))) this.applyStrokes(g);
      if (g.entrances.length && [prev, key].some((k) => k && g.byKey.has(k))) this.applyEntrances(g);
    }
    this.updateHiddenEdges();
    this.map?.triggerRepaint();
  }

  /** Рёбра выделенного по группам: пунктир закрытых другими объектами и (в режиме контуров) синие видимые. */
  private selEdges = new Map<MeshGroup, (THREE.LineSegments | LineSegments2 | THREE.Mesh)[]>();
  private movingEdges?: THREE.LineSegments;

  private updateHiddenEdges() {
    return timed('здание: рёбра выделения', () => this.updateHiddenEdgesImpl());
  }

  private updateHiddenEdgesImpl() {
    for (const g of [...this.selEdges.keys()]) if (![...this.groups.values()].includes(g)) this.selEdges.delete(g);
    for (const g of this.groups.values()) this.updateSelEdges(g);
  }

  /**
   * Рёбра выделенного в группе. Скрытые — пунктиром: в режиме здания всегда (у выделенного, в режиме контуров —
   * и у наведённого), на карте — только в режиме контуров (там выделение видно по заливке, а пунктир на сложных
   * зданиях дорог). Видимые рёбра выделенного — синие, в режиме контуров.
   */
  private updateSelEdges(g: MeshGroup) {
    for (const o of this.selEdges.get(g) ?? []) {
      o.parent?.remove(o);
      o.geometry.dispose();
      if (o instanceof LineSegments2 || o.userData.silhouette) (o.material as THREE.Material).dispose();
    }
    this.selEdges.delete(g);
    // Сосед в окружении выделяется как часть здания (со скрытыми рёбрами)
    const inFocus = g === this.groups.get(FOCUS_GROUP) || this.contextGroups().includes(g);
    if (inFocus !== this.focused) return;
    // Сосед с планом: оболочка скрыта, но выделение — по ней (срезано по этажу)
    const planned = g !== this.groups.get(FOCUS_GROUP) ? new Set(this.contextIndoor.flatMap((p) => p.members)) : new Set<string>();
    const pick = (keys: Iterable<string>) => [...new Set(keys)].filter((k) => !g.hidden.has(k) || planned.has(k)).map((k) => g.byKey.get(k))
      .filter((it): it is Item => !!it && !strokeOnly(g, it));
    const selected = pick(this.selected);
    const dashed = inFocus && this.wireframe ? pick([...this.selected, ...(this.hovered ? [this.hovered] : [])]) : selected;
    const out: (THREE.LineSegments | LineSegments2 | THREE.Mesh)[] = [];
    if ((this.wireframe || inFocus) && dashed.length) {
      const hidden = edgeLines(dashed, inFocus ? HIDDEN_EDGE_MATERIAL : MAP_HIDDEN_EDGE_MATERIAL, false, 'skipGen');
      hidden.computeLineDistances();
      hidden.renderOrder = 999; // после зданий: глубина уже записана
      out.push(hidden);
      const back = silhouetteLines(dashed, inFocus ? HIDDEN_EDGE_MATERIAL : MAP_HIDDEN_EDGE_MATERIAL, g.silhouetteEye);
      if (back) { back.computeLineDistances(); back.renderOrder = 999; out.push(back); }
    }
    // Видимые рёбра выделенного — толстой синей обводкой: в режиме контуров и в обычном режиме здания
    if ((this.wireframe || inFocus) && selected.length && this.map) {
      // Толстые линии (полосы из треугольников) — их можно сдвинуть к камере: поверх серых рёбер на том же месте,
      // но за гранями, которые их закрывают
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const geo = new LineSegmentsGeometry();
      geo.setPositions(edgeLines(selected, EDGE_MATERIAL, false, 'skipGen').geometry.getAttribute('position').array as Float32Array);
      // Сгенерированные окна — не объекты: бледной тонкой обводкой поверх заливки выделения
      GEN_PANE_SELECTED_MATERIAL.clippingPlanes = MATERIAL.clippingPlanes;
      const gen = edgeLines(selected, GEN_PANE_SELECTED_MATERIAL, false, 'onlyGen');
      if (gen.geometry.getAttribute('position').count) { gen.renderOrder = 998; out.push(gen); } else gen.geometry.dispose();
      const mat = new LineMaterial({ color: SELECTED_EDGE_COLOUR, linewidth: (this.wireframe ? SELECTED_EDGE_WIDTH_PX : SELECTED_EDGE_WIDTH_SOLID_PX) * dpr, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
      mat.clippingPlanes = MATERIAL.clippingPlanes;
      mat.resolution.set(canvas.width, canvas.height);
      const lines = new LineSegments2(geo, mat);
      lines.frustumCulled = false;
      lines.renderOrder = 998; // после серых рёбер
      out.push(lines);
      const edge = silhouetteData(selected);
      if (edge) {
        const sg = new LineSegmentsGeometry();
        sg.setPositions(edge.lines);
        const perSegment = new Float32Array(edge.faces.length / 2);
        for (let i = 0; i < perSegment.length; i += 6) perSegment.set(edge.faces.subarray(i * 2, i * 2 + 6), i);
        const buffer = new THREE.InstancedInterleavedBuffer(perSegment, 6, 1);
        sg.setAttribute('faceA', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
        sg.setAttribute('faceB', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
        const smat = silhouetteThick(mat.clone(), g.silhouetteEye);
        smat.clippingPlanes = MATERIAL.clippingPlanes;
        smat.resolution.set(canvas.width, canvas.height);
        const thick = new LineSegments2(sg, smat);
        thick.frustumCulled = false;
        thick.renderOrder = 998;
        out.push(thick);
      }
    }
    // Заливка выделенного — только в режиме контуров (в обычном у граней своя)
    if (this.wireframe && selected.length) {
      const fill = new THREE.BufferGeometry();
      const pos = new Float32Array(selected.reduce((n, it) => n + it.positions.length, 0));
      let o = 0;
      for (const it of selected) { pos.set(it.positions, o); o += it.positions.length; }
      fill.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      SELECTED_FILL_MATERIAL.clippingPlanes = MATERIAL.clippingPlanes;
      const mesh = new THREE.Mesh(fill, SELECTED_FILL_MATERIAL);
      mesh.frustumCulled = false;
      mesh.renderOrder = 997;
      out.push(mesh);
    }
    if (!out.length) return;
    for (const o of out) g.scene.add(o);
    this.selEdges.set(g, out);
  }

  private snapLine?: THREE.Line;
  private underground?: THREE.LineSegments;
  private undergroundSpec?: { rings: LonLat[][]; depth: number }[];
  /** Отрезки пунктира подземной части (локальные метры здания режима) — для выбора кликом. */
  private undergroundSegs: [THREE.Vector3, THREE.Vector3][] = [];
  private undergroundSelected = false;

  /**
   * Контур подземной части здания в режиме здания: пунктир — кольца на глубине depth (м, < 0) и на земле,
   * вертикали в заметных углах. Виден только не закрытый зданием участок;
   * выбранный — синий и целиком, сквозь здание. undefined — убрать.
   */
  setUnderground(spec: { rings: LonLat[][]; depth: number }[] | undefined) {
    const same = (a?: typeof spec, b?: typeof spec) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));
    if (same(spec, this.undergroundSpec)) return;
    this.undergroundSpec = spec;
    if (!spec) this.undergroundSelected = false;
    if (this.underground) {
      this.underground.parent?.remove(this.underground);
      this.underground.geometry.dispose();
      this.underground = undefined;
    }
    this.undergroundSegs = [];
    this.attachUnderground();
    this.map?.triggerRepaint();
  }

  private undergroundHidden = false;
  /** Изоляция части: подземный контур к ней не относится. */
  setUndergroundHidden(on: boolean) {
    this.undergroundHidden = on;
    if (this.underground) this.underground.visible = !on;
    this.map?.triggerRepaint();
  }

  /** Выделить контур подземной части (подсветка сквозь здание). */
  selectUnderground(on: boolean) {
    if (this.undergroundSelected === on) return;
    this.undergroundSelected = on;
    if (this.underground) this.underground.material = on ? UNDERGROUND_SELECTED : UNDERGROUND_MATERIAL;
    this.map?.triggerRepaint();
  }

  /**
   * Клик по контуру подземной части: ближе UNDERGROUND_PICK_PX к видимому участку пунктира (не за гранью здания).
   */
  pickUnderground(point: PointLike): boolean {
    if (this.undergroundHidden) return false;
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.underground || !this.map) return false;
    const [px, py] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const m = g.camera.projectionMatrix;
    const scr = (v: THREE.Vector3) => { const q = v.clone().applyMatrix4(m); return [(q.x + 1) / 2 * w, (1 - q.y) / 2 * h, q.z] as const; };
    let best: { d: number; z: number } | undefined;
    for (const [a, b] of this.undergroundSegs) {
      const [ax, ay, az] = scr(a), [bx, by, bz] = scr(b);
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
      if (d <= UNDERGROUND_PICK_PX && (!best || d < best.d)) best = { d, z: az + t * (bz - az) };
    }
    if (!best) return false;
    // Здание перед пунктиром — клик по зданию
    const hit = this.pickHitImpl(point);
    if (!hit) return true;
    // Плоский след (контур под частями, голый контур подземного здания) не закрывает: заливки у него не видно
    const hitItem = g.byKey.get(hit.key);
    if (hitItem && (strokeOnly(g, hitItem) || thinItem(hitItem))) return true;
    const [lx, ly] = g.toLocal([hit.lngLat.lng, hit.lngLat.lat]);
    return best.z <= new THREE.Vector3(lx, ly, hit.altitude).applyMatrix4(m).z + 1e-4;
  }

  /** Пунктир подземной части — в сцену здания режима (её группа пересоздаётся). */
  private attachUnderground() {
    const g = this.groups.get(FOCUS_GROUP), spec = this.undergroundSpec;
    if (!g || !spec) return;
    if (!this.underground) {
      const segs: [THREE.Vector3, THREE.Vector3][] = [];
      for (const { rings, depth } of spec) for (const ring of rings) {
        const loc = cornersOnly(ring.map(g.toLocal));
        // Углы выпуклой оболочки — всегда с вертикалью (маленький выступ, угол здания); прореживаются только зубцы внутри
        const hull = hullIndices(loc);
        let last: Pt | undefined;
        for (let i = 0; i < loc.length; i++) {
          const [x0, y0] = loc[i], [x1, y1] = loc[(i + 1) % loc.length];
          // Кольца на глубине и на земле (контур подземного здания на земле сам не обведён)
          for (const z of [depth, 0]) segs.push([new THREE.Vector3(x0, y0, z), new THREE.Vector3(x1, y1, z)]);
          // Вертикали — только в заметных углах и не теснее UNDERGROUND_POST_GAP_M (зубцы контура — без частокола)
          if (turnAt(loc, i) < UNDERGROUND_POST_TURN || (!hull.has(i) && last && Math.hypot(x0 - last[0], y0 - last[1]) < UNDERGROUND_POST_GAP_M)) continue;
          segs.push([new THREE.Vector3(x0, y0, depth), new THREE.Vector3(x0, y0, 0)]);
          last = loc[i];
        }
      }
      this.undergroundSegs = segs;
      this.underground = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs.flat()), this.undergroundSelected ? UNDERGROUND_SELECTED : UNDERGROUND_MATERIAL);
      this.underground.visible = !this.undergroundHidden;
      this.underground.computeLineDistances();
      this.underground.frustumCulled = false;
      this.underground.renderOrder = 998;
      this.underground.raycast = () => {};
    }
    if (this.underground.parent !== g.scene) g.scene.add(this.underground);
  }

  /** Пунктир продолжения ребра: от конца ребра до точки привязки. undefined — убрать. */
  setSnapLine(line: [THREE.Vector3, THREE.Vector3] | undefined) {
    if (this.snapLine) {
      this.snapLine.parent?.remove(this.snapLine);
      this.snapLine.geometry.dispose();
      (this.snapLine.material as THREE.Material).dispose();
      this.snapLine = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    if (line && g) {
      this.snapLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(line),
        new THREE.LineDashedMaterial({ color: 0x7c3aed, dashSize: 0.4, gapSize: 0.25, depthTest: false, depthWrite: false, transparent: true }));
      this.snapLine.computeLineDistances();
      this.snapLine.renderOrder = 1000;
      g.scene.add(this.snapLine);
    }
    this.map?.triggerRepaint();
  }

  private moveGuide?: THREE.Object3D;

  /**
   * Направляющие инструмента перемещения: значок осей в точке захвата и линия до текущей точки
   * (цветом оси, если движение по оси). undefined — убрать.
   */
  /** Значок осей в точке захвата и пунктир к курсору; axes — свои оси вместо осей здания (например, по ребру); free — доступные оси. */
  setMoveGuide(guide: { from: THREE.Vector3; to?: THREE.Vector3; path?: THREE.Vector3[]; axis?: 0 | 1 | 2; locked?: 0 | 1 | 2; axes?: { x: Pt; y: Pt }; dashSize?: number; gapSize?: number; gizmoScale?: number; free?: readonly (0 | 1 | 2)[]; only?: readonly (0 | 1 | 2)[];
    /** Толщина линии, px (по умолчанию — тонкая линия WebGL). */
    widthPx?: number } | undefined) {
    const g = this.groups.get(FOCUS_GROUP);
    if (this.moveGuide) {
      this.moveGuide.parent?.remove(this.moveGuide);
      this.moveGuide.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.Line) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      this.moveGuide = undefined;
    }
    if (guide && g && this.focusAxes) {
      const root = new THREE.Group();
      const frame = { ...this.focusAxes, ...(guide.axes ?? {}), origin: [guide.from.x, guide.from.y] as Pt };
      // Значок на высоте точки захвата; gizmoScale — доля обычного размера (у вершины — меньше), но не мельче половины
      const gizmo = axesGizmo(frame, { px: TOOL_AXES_PX * Math.max(guide.gizmoScale ?? 1, 0.5), z: guide.from.z, locked: guide.locked, free: guide.free, only: guide.only });
      root.add(this.trackGizmo(gizmo));
      if (guide.to && guide.widthPx && this.map) {
        // Толстая пунктирная линия (Line2): тонкую на светлой крыше почти не видно
        const canvas = this.map.getCanvas();
        const dpr = canvas.width / Math.max(1, canvas.clientWidth);
        const geo = new LineGeometry();
        geo.setPositions([guide.from, ...(guide.path ?? []), guide.to].flatMap((p) => [p.x, p.y, p.z]));
        const mat = new LineMaterial({ color: guide.axis === undefined ? 0x1d4ed8 : AXIS_COLOURS[guide.axis], linewidth: guide.widthPx * dpr,
          dashed: true, dashSize: guide.dashSize ?? 0.5, gapSize: guide.gapSize ?? 0.3, depthTest: false, depthWrite: false, transparent: true });
        mat.resolution.set(canvas.width, canvas.height);
        const line = new Line2(geo, mat);
        line.computeLineDistances();
        line.renderOrder = 1002;
        line.frustumCulled = false;
        root.add(line);
      } else if (guide.to) {
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([guide.from, ...(guide.path ?? []), guide.to]),
          new THREE.LineDashedMaterial({ color: guide.axis === undefined ? 0x333333 : AXIS_COLOURS[guide.axis], dashSize: guide.dashSize ?? 0.5, gapSize: guide.gapSize ?? 0.3,
            depthTest: false, depthWrite: false, transparent: true }),
        );
        line.computeLineDistances();
        line.renderOrder = 1002;
        root.add(line);
      }
      g.scene.add(root);
      this.moveGuide = root;
    }
    this.map?.triggerRepaint();
  }

  private drawPreview?: THREE.Group;
  private shapeHighlight?: Line2;
  /** Сцена накладок инструментов (метры сцены режима здания): рисуется после всего, в том числе подложек. */
  private readonly toolOverlay = new THREE.Scene();
  private readonly toolCamera = new THREE.Camera();
  private protractor?: THREE.LineSegments;
  private rotateAxes?: THREE.Group;

  /**
   * Стрелки осей у центра поворота (оси растра у «Повернуть»): dirs — x, y, z (единичные), len — длина, м;
   * active — подсвеченная ось (курсор идёт вдоль неё), locked — зафиксированная. undefined — убрать.
   */
  setRotateAxes(p: { from: THREE.Vector3; dirs: THREE.Vector3[]; len: number; active?: number; locked?: number } | undefined) {
    if (this.rotateAxes) {
      this.rotateAxes.parent?.remove(this.rotateAxes);
      this.rotateAxes.traverse((o) => { if (o instanceof THREE.Line || o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      this.rotateAxes = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    if (p && g) {
      const root = new THREE.Group();
      p.dirs.forEach((d, i) => {
        const on = p.locked === i || (p.locked === undefined && p.active === i);
        const dim = !on && (p.locked !== undefined || p.active !== undefined);
        const end = p.from.clone().addScaledVector(d, p.len * (on ? 1.25 : 1));
        // Наконечник — две короткие черты к концу стрелки
        const side = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize();
        const back = end.clone().addScaledVector(d, -p.len * 0.18);
        const pts = [p.from, end, end, back.clone().addScaledVector(side, p.len * 0.08), end, back.clone().addScaledVector(side, -p.len * 0.08)];
        // Толстые линии (как оси у «Переместить»): тонкие теряются на картинке подложки
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pts.flatMap((q) => [q.x, q.y, q.z]));
        const canvas = this.map?.getCanvas();
        const dpr = canvas ? canvas.width / Math.max(1, canvas.clientWidth) : 1;
        const mat = new LineMaterial({ color: AXIS_COLOURS[i], linewidth: (on ? 4 : 2.5) * dpr, depthTest: false, depthWrite: false, transparent: true, opacity: dim ? 0.45 : 1 });
        if (canvas) mat.resolution.set(canvas.width, canvas.height);
        const line = new LineSegments2(geo, mat);
        line.frustumCulled = false;
        line.renderOrder = 1004;
        root.add(line);
        // Подсвеченная или зафиксированная ось — продолжение в обе стороны пунктиром
        if (on) {
          const guide = new THREE.Line(new THREE.BufferGeometry().setFromPoints([p.from.clone().addScaledVector(d, -p.len * 20), p.from.clone().addScaledVector(d, p.len * 20)]),
            new THREE.LineDashedMaterial({ color: AXIS_COLOURS[i], dashSize: p.len * 0.15, gapSize: p.len * 0.1, depthTest: false, depthWrite: false, transparent: true, opacity: 0.8 }));
          guide.computeLineDistances();
          guide.renderOrder = 1003;
          root.add(guide);
        }
      });
      this.toolOverlay.add(root);
      this.rotateAxes = root;
    }
    this.map?.triggerRepaint();
  }

  /**
   * Транспортир «Повернуть» (как в SketchUp): круг с делениями через 15° в плоскости поворота (u, v — её оси, r — радиус,
   * м). Цвет — ось здания (x, y, z), axis undefined — произвольная ось (по грани). undefined — убрать.
   */
  setProtractor(p: { center: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; r: number; axis?: 0 | 1 | 2 } | undefined) {
    if (this.protractor) {
      this.protractor.parent?.remove(this.protractor);
      this.protractor.geometry.dispose();
      (this.protractor.material as THREE.Material).dispose();
      this.protractor = undefined;
    }
    const g = this.groups.get(FOCUS_GROUP);
    if (p && g) {
      const at = (a: number, r: number) => p.center.clone().addScaledVector(p.u, Math.cos(a) * r).addScaledVector(p.v, Math.sin(a) * r);
      const pts: THREE.Vector3[] = [];
      const N = 72;
      for (let i = 0; i < N; i++) pts.push(at((i / N) * 2 * Math.PI, p.r), at(((i + 1) / N) * 2 * Math.PI, p.r));
      for (let i = 0; i < 24; i++) { const a = (i / 24) * 2 * Math.PI; pts.push(at(a, p.r * (i % 6 ? 0.88 : 0.75)), at(a, p.r)); }
      const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: p.axis === undefined ? 0x333333 : AXIS_COLOURS[p.axis], depthTest: false, depthWrite: false, transparent: true }));
      line.renderOrder = 1003;
      this.toolOverlay.add(line);
      this.protractor = line;
    }
    this.map?.triggerRepaint();
  }
  /** Начало сцены, размер земли и оси режима здания — с момента входа до выхода. */
  private focusLock?: { center: [number, number]; size: number; axes?: LocalFrame };

  /**
   * Контур в процессе рисования (метры сцены режима здания): сплошные стороны, пунктиром — замыкающая
   * (если closed) и полупрозрачная заливка, когда точек ≥ 3. Поверх геометрии.
   */
  private outline: Line2[] = [];
  private outlineFill?: THREE.Mesh;
  /**
   * Жирная обводка замкнутых контуров поверх всего — например, грань, от которой пойдёт отступ (с дворами);
   * widthPx 0 — без обводки; fill — полупрозрачная заливка грани (кольца в одной плоскости; кольцо внутри другого — дыра).
   */
  setOutline(rings: THREE.Vector3[][] | undefined, widthPx = 3, fill = false, closed = true) {
    const g = this.groups.get(FOCUS_GROUP);
    for (const l of this.outline) { l.parent?.remove(l); l.geometry.dispose(); l.material.dispose(); }
    this.outline = [];
    if (this.outlineFill) {
      this.outlineFill.parent?.remove(this.outlineFill);
      this.outlineFill.geometry.dispose();
      (this.outlineFill.material as THREE.Material).dispose();
      this.outlineFill = undefined;
    }
    if (rings && g && fill) {
      const geo = planarFill(rings);
      if (geo) {
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x1d4ed8, transparent: true, opacity: 0.22,
          depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
        mesh.renderOrder = 1003;
        mesh.frustumCulled = false;
        g.scene.add(mesh);
        this.outlineFill = mesh;
      }
    }
    if (rings && g && this.map && widthPx > 0) {
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      for (const points of rings) {
        if (points.length < 2) continue;
        const geo = new LineGeometry();
        geo.setPositions((closed ? [...points, points[0]] : points).flatMap((p) => [p.x, p.y, p.z]));
        const mat = new LineMaterial({ color: 0x2563eb, linewidth: widthPx * dpr, depthTest: false, depthWrite: false, transparent: true });
        mat.resolution.set(canvas.width, canvas.height);
        const line = new Line2(geo, mat);
        line.renderOrder = 1004;
        line.frustumCulled = false;
        g.scene.add(line);
        this.outline.push(line);
      }
    }
    this.map?.triggerRepaint();
  }

  private escalatorGuides: Line2[] = [];
  /** Осевые линии выделенного эскалатора: в плоскости этажа (сплошная) и от низа до верха (пунктир); undefined — убрать. */
  setEscalatorGuides(lines?: { pts: THREE.Vector3[]; dashed: boolean }[]) {
    for (const l of this.escalatorGuides) { l.parent?.remove(l); l.geometry.dispose(); l.material.dispose(); }
    this.escalatorGuides = [];
    const g = this.groups.get(FOCUS_GROUP);
    if (g && this.map) {
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      for (const { pts, dashed } of lines ?? []) {
        if (pts.length < 2) continue;
        const geo = new LineGeometry();
        geo.setPositions(pts.flatMap((p) => [p.x, p.y, p.z]));
        const mat = new LineMaterial({ color: 0x2563eb, linewidth: 2 * dpr, depthTest: false, depthWrite: false, transparent: true,
          dashed, dashSize: 0.4, gapSize: 0.25 });
        mat.resolution.set(canvas.width, canvas.height);
        const line = new Line2(geo, mat);
        if (dashed) line.computeLineDistances();
        line.renderOrder = 1004;
        line.frustumCulled = false;
        g.scene.add(line);
        this.escalatorGuides.push(line);
      }
    }
    this.map?.triggerRepaint();
  }

  private handles?: THREE.Group;
  /**
   * Маркеры вершин (инструмент «Форма»): квадраты поверх всей геометрии, active — захваченная или под курсором
   * (крупнее, другим цветом; может быть несколько — выбранные рамкой); roof — ручки крыши, eave — верха стен (своими цветами).
   * Заслонённые геометрией (в том числе стенами самого объекта) — полые и бледные. undefined — убрать.
   */
  setHandles(points: THREE.Vector3[] | undefined, active?: number | number[], roof?: { points: THREE.Vector3[]; active?: number },
    eave?: { points: THREE.Vector3[]; active?: number }, arc?: THREE.Vector3[], dim?: number[], invalid = false) {
    const g = this.groups.get(FOCUS_GROUP);
    if (this.handles) {
      this.handles.parent?.remove(this.handles);
      this.handles.traverse((o) => { if (o instanceof THREE.Points) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      this.handles = undefined;
    }
    if (points?.length && g && this.map) {
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const root = new THREE.Group();
      const layer = (pts: THREE.Vector3[], size: number, color: number, order: number, opacity = 1) => {
        if (!pts.length) return;
        const p = new THREE.Points(new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.PointsMaterial({ color, size: size * dpr, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, opacity }));
        p.renderOrder = order;
        p.frustumCulled = false;
        root.add(p);
      };
      const split = (pts: THREE.Vector3[]) => {
        const open: THREE.Vector3[] = [], hidden: THREE.Vector3[] = [];
        for (const p of pts) {
          const px = this.focusProject(p);
          (px && this.snapHidden(p, px) ? hidden : open).push(p);
        }
        return { open, hidden };
      };
      // Открытые — сплошной квадрат с белой окантовкой; заслонённые — полый (белая середина) и бледный
      const marks = (pts: THREE.Vector3[], size: number, color: number, order: number) => {
        const { open, hidden } = split(pts);
        layer(hidden, size + 3, color, order, 0.6);
        layer(hidden, size - 1, 0xffffff, order + 1, 0.9);
        layer(open, size + 3, 0xffffff, order);
        layer(open, size, color, order + 1);
      };
      const dimSet = new Set(dim ?? []);
      if (dimSet.size) {
        const dimPts = points.filter((_, i) => dimSet.has(i));
        const { open, hidden } = split(dimPts);
        // Промежуточные вершины дуг/филе: меньше и без белой обводки, чтобы не выглядели выбираемыми.
        layer(hidden, 4, 0x2563eb, 1003, 0.22);
        layer(open, 4, 0x2563eb, 1004, 0.35);
      }
      marks(dimSet.size ? points.filter((_, i) => !dimSet.has(i)) : points, 6, 0x2563eb, 1005);
      if (roof?.points.length) marks(roof.points, 8, 0x0d9488, 1005);
      if (eave?.points.length) marks(eave.points, 7, 0x7c3aed, 1005);
      const hot = [...(typeof active === 'number' ? [active] : active ?? []).filter((i) => !dimSet.has(i)).map((i) => points[i]),
        ...(roof?.active !== undefined ? [roof.points[roof.active]] : []),
        ...(eave?.active !== undefined ? [eave.points[eave.active]] : [])].filter(Boolean);
      if (hot.length) marks(hot, 9, 0xf97316, 1007);
      if (arc) {
        layer(arc, 5, invalid ? 0xdc2626 : 0x7c3aed, 1007, 0.55);
        layer(arc, 2, 0xffffff, 1008, 0.75);
      }
      g.scene.add(root);
      this.handles = root;
    }
    this.map?.triggerRepaint();
  }

  private contourHighlights: Line2[] = [];

  setContourHighlights(curves: { points: THREE.Vector3[]; invalid?: boolean }[]) {
    for (const line of this.contourHighlights) {
      line.parent?.remove(line);
      line.geometry.dispose();
      line.material.dispose();
    }
    this.contourHighlights = [];
    if (!this.map) return;
    const canvas = this.map.getCanvas(), dpr = canvas.width / Math.max(1, canvas.clientWidth);
    for (const { points, invalid } of curves) {
      if (points.length < 2) continue;
      const geometry = new LineGeometry();
      geometry.setPositions(points.flatMap(({ x, y, z }) => [x, y, z]));
      const material = new LineMaterial({ color: invalid ? 0xdc2626 : 0x7c3aed, linewidth: 3 * dpr,
        depthTest: false, depthWrite: false, transparent: true });
      material.resolution.set(canvas.width, canvas.height);
      const line = new Line2(geometry, material);
      line.renderOrder = 1004;
      line.frustumCulled = false;
      this.toolOverlay.add(line);
      this.contourHighlights.push(line);
    }
    this.map.triggerRepaint();
  }

  setShapeHighlight(points?: THREE.Vector3[], closed = false, invalid = false) {
    if (!this.shapeHighlight && !points?.length) return;
    if (this.shapeHighlight) {
      this.toolOverlay.remove(this.shapeHighlight);
      this.shapeHighlight.geometry.dispose();
      this.shapeHighlight.material.dispose();
      this.shapeHighlight = undefined;
    }
    if (points && points.length >= 2 && this.map) {
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const geometry = new LineGeometry();
      geometry.setPositions((closed ? [...points, points[0]] : points).flatMap(({ x, y, z }) => [x, y, z]));
      const material = new LineMaterial({ color: invalid ? 0xdc2626 : 0x7c3aed, linewidth: 3 * dpr, depthTest: false, depthWrite: false, transparent: true });
      material.resolution.set(canvas.width, canvas.height);
      const line = new Line2(geometry, material);
      line.renderOrder = 1004;
      line.frustumCulled = false;
      this.toolOverlay.add(line);
      this.shapeHighlight = line;
    }
    this.map?.triggerRepaint();
  }

  /**
   * Набросок контура; open — просто ломаная (без замыкания и заливки: стороны угла поворота). gain — участки, которые
   * добавятся (метры сцены, кольца: внешнее и дыры), — ярче заливки.
   */
  setDrawPreview(points: THREE.Vector3[] | undefined, closed = false, open = false, gain: [number, number][][][] = [], wall = false, vertices = false, invalid = false) {
    const g = this.groups.get(FOCUS_GROUP);
    if (this.drawPreview) {
      this.drawPreview.parent?.remove(this.drawPreview);
      this.drawPreview.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      this.drawPreview = undefined;
    }
    if (wall && points && points.length >= 3 && g && this.map) {
      // Проём двери в плоскости стены (вертикальный многоугольник): насыщенная заливка и жирная обводка
      const root = new THREE.Group();
      const overlay = { depthTest: false, depthWrite: false, transparent: true };
      const idx: number[] = [];
      for (let i = 1; i + 1 < points.length; i++) idx.push(0, i, i + 1);
      const geo = new THREE.BufferGeometry().setFromPoints(points);
      geo.setIndex(idx);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x2563eb, opacity: 0.5, side: THREE.DoubleSide, ...overlay }));
      fill.renderOrder = 1002;
      const canvas = this.map.getCanvas(), dpr = window.devicePixelRatio || 1;
      const lg = new LineGeometry();
      lg.setPositions([...points, points[0]].flatMap((p) => [p.x, p.y, p.z]));
      const lm = new LineMaterial({ color: 0x1d4ed8, linewidth: 3 * dpr, ...overlay });
      lm.resolution.set(canvas.width, canvas.height);
      const edge = new Line2(lg, lm);
      edge.renderOrder = 1003;
      root.add(fill, edge);
      this.toolOverlay.add(root);
      this.drawPreview = root;
    } else if (points && points.length >= 2 && g) {
      const root = new THREE.Group();
      const overlay = { depthTest: false, depthWrite: false, transparent: true };
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0x1d4ed8, ...overlay }));
      line.renderOrder = 1003;
      root.add(line);
      if (vertices && this.map) {
        const canvas = this.map.getCanvas();
        const dpr = canvas.width / Math.max(1, canvas.clientWidth);
        const marks = new THREE.Points(new THREE.BufferGeometry().setFromPoints(points),
          new THREE.PointsMaterial({ ...overlay, color: invalid ? 0xdc2626 : 0x7c3aed, opacity: 0.6, size: 5 * dpr, sizeAttenuation: false }));
        marks.renderOrder = 1004;
        root.add(marks);
      }
      if (points.length >= 3 && !open) {
        const close = new THREE.Line(new THREE.BufferGeometry().setFromPoints([points[points.length - 1], points[0]]),
          closed ? new THREE.LineBasicMaterial({ color: 0x1d4ed8, ...overlay })
            : new THREE.LineDashedMaterial({ color: 0x1d4ed8, dashSize: 0.4, gapSize: 0.3, ...overlay }));
        close.computeLineDistances();
        close.renderOrder = 1003;
        const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, p.y)));
        const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0x3b82f6, opacity: 0.25, side: THREE.DoubleSide, ...overlay }));
        fill.position.z = points[0].z;
        fill.renderOrder = 1002;
        root.add(close, fill);
      }
      for (const [outer, ...holes] of gain) {
        const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
        shape.holes = holes.map((h) => new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
        const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0xf97316, opacity: 0.75, side: THREE.DoubleSide, ...overlay }));
        fill.position.z = points[0].z;
        fill.renderOrder = 1003;
        const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(outer.map(([x, y]) => new THREE.Vector3(x, y, points[0].z))),
          new THREE.LineBasicMaterial({ color: 0xc2410c, ...overlay }));
        edge.renderOrder = 1004;
        root.add(fill, edge);
      }
      this.toolOverlay.add(root);
      this.drawPreview = root;
    }
    this.map?.triggerRepaint();
  }

  /** Экранная точка indoor-объекта с учётом высоты этажа и наклона камеры. */
  focusScreenPoint(at: LonLat, altitude: number): [number, number] | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!g || !this.map) return;
    const [x, y] = g.toLocal(at);
    const p = new THREE.Vector4(x, y, altitude, 1).applyMatrix4(g.camera.projectionMatrix);
    if (p.w <= 0 || p.z < -p.w || p.z > p.w) return;
    const canvas = this.map.getCanvas();
    return [(p.x / p.w + 1) / 2 * canvas.clientWidth, (1 - p.y / p.w) / 2 * canvas.clientHeight];
  }

  /** Convert a building-relative height to the absolute altitude used by map cameras. */
  focusAltitude(z = 0): number { return z + (this.groups.get(FOCUS_GROUP)?.elevation ?? 0); }

  /** Центр здания: координаты, абсолютная высота середины и положение на экране. */
  focusCenter(): { lngLat: LngLat; altitude: number; point: [number, number] } | undefined {
    const g = this.groups.get(FOCUS_GROUP);
    if (!this.focused || !g || !this.map) return;
    const box = groupBox(g);
    if (box.isEmpty()) return;
    const p = box.getCenter(new THREE.Vector3());
    const ndc = p.clone().applyMatrix4(g.camera.projectionMatrix);
    const canvas = this.map.getCanvas();
    const point: [number, number] = [(ndc.x + 1) / 2 * canvas.clientWidth, (1 - ndc.y) / 2 * canvas.clientHeight];
    const merc = new MercatorCoordinate(g.origin.x + p.x * g.metersToMerc, g.origin.y - p.y * g.metersToMerc, 0);
    return { lngLat: merc.toLngLat(), altitude: p.z + g.elevation, point };
  }

  /** Заменяет содержимое группы (или создаёт её) — синхронно. */
  setGroup(key: string, features: Feature3D[], center: LonLat): RenderedFeature[] {
    this.pending.delete(key);
    const g = new MeshGroup(center);
    g.contacts = buildContacts(g, features);
    timed(`${this.id}: треугольники (синхронно)`, () => { for (const f of features) if (shouldRender(f)) this.addItem(g, f); }, () => `${key}, ${features.length}`);
    this.install(key, g);
    return g.items.map(rendered);
  }

  /**
   * То же, но здания собираются порциями по кадрам, а группа подменяется целиком в конце —
   * старая остаётся на экране до готовности новой. undefined — сборку отменили.
   */
  async setGroupAsync(key: string, features: Feature3D[], center: LonLat): Promise<RenderedFeature[] | undefined> {
    const token = Symbol(key);
    this.pending.set(key, token);
    const g = new MeshGroup(center);
    const todo = features.filter(shouldRender);
    // Стыки — тоже порциями: тайл у горизонта то входит в кадр, то уходит, и сборку часто отменяют на середине;
    // и начало (остатки контуров) — не в вызывающем кадре: туда же попадают moveend и показ соседних тайлов
    // Бюджет кадра — общий для всех сборок (nextFrameSlot): при зуме собираются сразу несколько тайлов
    await nextFrameSlot();
    if (this.pending.get(key) !== token) return;
    const contacts = timed(`${this.id}: стыки тайла (начало)`, () => contactsBuilder(g, todo));
    for (let done = false; !done;) {
      const deadline = await nextFrameSlot();
      if (this.pending.get(key) !== token) return;
      done = timed(`${this.id}: стыки тайла (порция)`, () => contacts.step(deadline));
    }
    g.contacts = contacts.contacts;
    // Сначала — здания у центра экрана
    const c = this.map?.getCenter();
    if (c) {
      const [cx, cy] = g.toLocal([c.lng, c.lat]);
      const dist = new Map(todo.map((f) => { const [x, y] = g.toLocal(f.polygons[0].outer[0]); return [f, (x - cx) ** 2 + (y - cy) ** 2]; }));
      todo.sort((a, b) => dist.get(a)! - dist.get(b)!);
    }
    // Первый показ тайла — блоками: собранное уже на экране, не ждёт последнего здания тайла. Пересборку показанного
    // тайла — целиком в конце, как раньше: старая группа стоит до готовности новой
    const progressive = !this.groups.has(key);
    let shown = 0, shownAt = performance.now();
    let i = 0;
    while (i < todo.length) {
      const deadline = await nextFrameSlot();
      if (this.pending.get(key) !== token) return;
      timed(`${this.id}: треугольники (порция)`, () => {
        while (i < todo.length && performance.now() < deadline) this.addItem(g, todo[i++]);
      });
      // Следующий блок — когда собранное удвоилось: слияние пересобирает всю группу, и при частых показах на тайле
      // в тысячи зданий (z16) оно съедало кадры; с удвоением сумма слияний — не больше двух финальных
      if (progressive && i < todo.length && i >= Math.max(PROGRESSIVE_MIN, shown * 2) && performance.now() - shownAt > PROGRESSIVE_MS) {
        await nextFrameSlot();
        if (this.pending.get(key) !== token) return;
        shown = i;
        shownAt = performance.now();
        this.showPartial(key, g);
      }
    }
    if (this.pending.get(key) !== token) return;
    this.pending.delete(key);
    this.install(key, g);
    // Пока тайл собирался, пришли тайлы рельефа: здания, собранные без них (на 0 м), — на свою отметку
    this.rebuildGroundIn(key, g);
    return g.items.map(rendered);
  }

  /** Недособранный тайл на экран (без отмены его сборки): слить то, что уже построено. */
  private showPartial(key: string, g: MeshGroup) {
    const cur = this.groups.get(key);
    if (cur && cur !== g) return;
    for (const it of g.items) if (this.viewHidden.has(it.feature.key) || this.context?.has(it.feature.key)) g.hidden.add(it.feature.key);
    if (!cur) g.applyLighting(this.graphics);
    // Без теней до конца сборки: здания подложки на этом месте ещё не скрыты (их прячут по готовому тайлу), а затенение
    // земли ложится на карту вместе с ними — весь квартал заливало чёрным; теневые объёмы внутри них — тоже
    g.partial = true;
    timed(`${this.id}: слияние геометрии (блок)`, () => this.rebuildGeometry(g), () => `${key}, ${g.items.length} зданий`);
    this.groups.set(key, g);
    this.map?.triggerRepaint();
  }

  private install(key: string, g: MeshGroup) {
    g.partial = false;
    this.removeGroup(key);
    if (key !== FOCUS_GROUP) for (const it of g.items) if (this.viewHidden.has(it.feature.key) || this.context?.has(it.feature.key)) g.hidden.add(it.feature.key);
    g.applyLighting(this.graphics);
    timed(`${this.id}: слияние геометрии`, () => this.rebuildGeometry(g), () => `${key}, ${g.items.length} зданий`);
    this.groups.set(key, g);
    this.map?.triggerRepaint();
  }

  /** Пересобирает одно здание группы (после правки тегов). Выделение сохраняется. */
  /** Заменить здания тайла (и сцены режима здания) новыми данными: слитая геометрия пересобирается один раз. */
  updateFeatures(groupKey: string, fs: Feature3D[]): RenderedFeature[] {
    const g = this.groups.get(groupKey);
    const focus = this.groups.get(FOCUS_GROUP);
    const inFocus = focus ? fs.filter((f) => focus.byKey.has(f.key)) : [];
    if (inFocus.length) { this.replaceItems(focus!, inFocus); this.snaps = undefined; this.updateHiddenEdges(); }
    const own = g ? fs.filter((f) => g.byKey.has(f.key)) : [];
    if (!own.length) return [];
    this.replaceItems(g!, own);
    return own.map((f) => rendered(g!.byKey.get(f.key)!));
  }

  /**
   * Точечно поменять здания тайла без пересборки всего тайла: upsert — заменить или добавить, remove — убрать.
   * Слитая геометрия пересобирается один раз (это быстро: треугольники остальных зданий уже посчитаны).
   */
  patchGroup(groupKey: string, upsert: Feature3D[], remove: string[]): RenderedFeature[] {
    const g = this.groups.get(groupKey);
    if (!g) return [];
    for (const k of remove) {
      const it = g.byKey.get(k);
      if (!it) continue;
      g.items.splice(g.items.indexOf(it), 1);
      g.byKey.delete(k);
    }
    this.refreshContacts(g, upsert, new Set([...upsert.map((f) => f.key), ...remove]));
    for (const f of upsert) {
      const old = g.byKey.get(f.key);
      if (!old) { this.addItem(g, f); continue; }
      const item = timed('здание: треугольники', () => buildItem(g, f), () => describeFeature(f));
      if (this.graphics.edges) item.edges = itemEdges(item);
      g.items[g.items.indexOf(old)] = item;
      g.byKey.set(f.key, item);
    }
    if (this.viewHidden.size || this.context) for (const it of g.items) if (this.viewHidden.has(it.feature.key) || this.context?.has(it.feature.key)) g.hidden.add(it.feature.key); else g.hidden.delete(it.feature.key);
    this.rebuildGeometry(g);
    this.map?.triggerRepaint();
    return upsert.map((f) => g.byKey.get(f.key)).filter((it): it is Item => !!it).map(rendered);
  }

  /**
   * Пересобирает здания, подходящие под условие (например, когда догрузился straight skeleton).
   * Треугольники считаются порциями по кадрам, геометрия группы пересобирается один раз в конце.
   */
  /** Рельеф: пересобрать здания, у которых отметка основания уже не та, с которой они собраны. */
  rebuildGround() {
    for (const [key, g] of [...this.groups]) this.rebuildGroundIn(key, g);
  }

  private rebuildGroundIn(key: string, g: MeshGroup) {
    if (this.groups.get(key) !== g) return;
    if (g.focusScene) {
      g.setElevation(g.items.length ? groundFor(g.items[0].feature) : ground.at(g.fromLocal([0, 0])));
      if (this.lastMain) g.camera.projectionMatrix.copy(this.lastMain).multiply(g.model);
      this.map?.triggerRepaint();
      return;
    }
    const stale = g.items.filter((it) => Math.abs((it.lift ?? 0) - (groundFor(it.feature) || 0)) > 0.01).map((it) => it.feature);
    if (stale.length) this.replaceItems(g, stale, true);
    else if (g.mesh) this.updateGroundAO(g, g.mesh.geometry);
  }

  async rebuildWhere(pred: (f: Feature3D) => boolean, onRebuilt: (r: RenderedFeature) => void = () => {}) {
    for (const [key, g] of [...this.groups]) {
      const todo = g.items.map((it) => it.feature).filter(pred);
      const done: Feature3D[] = [];
      while (done.length < todo.length) {
        const deadline = await nextFrameSlot();
        while (done.length < todo.length && performance.now() < deadline) done.push(todo[done.length]);
        if (this.groups.get(key) !== g) break; // группу убрали или заменили, пока ждали кадр
      }
      if (this.groups.get(key) !== g || !done.length) continue;
      this.replaceItems(g, done, true);
      for (const f of done) onRebuilt(rendered(g.byKey.get(f.key)!));
    }
  }

  /**
   * Пересобирает здания, ждавшие скелет (вызывать, когда воркер досчитал). Слитая геометрия тайла
   * пересобирается, только если хоть одно здание действительно получило крышу.
   */
  rebuildPending(onRebuilt: (r: RenderedFeature) => void = () => {}) {
    for (const g of this.groups.values()) {
      const done: Feature3D[] = [];
      for (let i = 0; i < g.items.length; i++) {
        const old = g.items[i];
        if (!old.pending) continue;
        const item = buildItem(g, old.feature);
        if (item.pending) continue; // скелет ещё считается — геометрия та же
        g.items[i] = item;
        g.byKey.set(item.feature.key, item);
        done.push(item.feature);
      }
      if (!done.length) continue;
      timed(`${this.id}: слияние геометрии (крыши)`, () => this.rebuildGeometry(g), () => `${g.items.length} зданий, новых крыш ${done.length}`);
      for (const f of done) onRebuilt(rendered(g.byKey.get(f.key)!));
    }
    this.map?.triggerRepaint();
  }

  private overlay: { scene: THREE.Scene; obj: THREE.Object3D }[] = [];

  /**
   * Подсветка поверх всего (без проверки глубины): контур объекта и полупрозрачная заливка на уровне его верха.
   * Нужна, чтобы показать объект, закрытый другими (например, плоский контур под частями).
   */
  /** at: 'top' — залитый след по верху; 'base' — только контур на уровне основания. */
  setOverlay(keys: string | string[] | undefined, at: 'top' | 'base' = 'top') {
    for (const { scene, obj } of this.overlay) {
      scene.remove(obj);
      obj.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
    }
    this.overlay = [];
    for (const key of keys === undefined ? [] : typeof keys === 'string' ? [keys] : keys) {
      const g = this.activeGroups().find((x) => x.byKey.has(key));
      const it = g?.byKey.get(key);
      if (!g || !it) continue;
      const z = it.box.isEmpty() ? 0 : at === 'base' ? it.box.min.z + 0.05 : it.box.max.z + 0.05;
      const obj = new THREE.Group();
      const lines: number[] = [];
      const fill: number[] = [];
      for (const p of it.feature.polygons) {
        const outer = p.outer.map(g.toLocal), holes = p.inners.map((r) => r.map(g.toLocal));
        for (const ring of [outer, ...holes]) {
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length];
            lines.push(a[0], a[1], z, b[0], b[1], z);
          }
        }
        const v2 = (r: Pt[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
        const flat = [...outer, ...holes.flat()];
        for (const t of THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2))) for (const i of t) fill.push(flat[i][0], flat[i][1], z);
      }
      const overlayMat = { depthTest: false, depthWrite: false, transparent: true };
      const lineGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
      const fillGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(fill, 3));
      const fillMesh = new THREE.Mesh(fillGeo, new THREE.MeshBasicMaterial({ color: OVERLAY_COLOUR, opacity: 0.55, side: THREE.DoubleSide, ...overlayMat }));
      const lineMesh = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: OVERLAY_COLOUR, ...overlayMat }));
      fillMesh.renderOrder = lineMesh.renderOrder = 1000;
      if (at === 'top') obj.add(fillMesh, lineMesh);
      else { fillGeo.dispose(); (fillMesh.material as THREE.Material).dispose(); obj.add(lineMesh); }
      g.scene.add(obj);
      this.overlay.push({ scene: g.scene, obj });
    }
    this.map?.triggerRepaint();
  }

  /** Нарисован ли объект в какой-либо группе. */
  hasFeature(key: string): boolean {
    for (const g of this.groups.values()) if (g.byKey.has(key)) return true;
    return false;
  }

  hasGroup(key: string): boolean {
    return this.groups.has(key);
  }

  /** Группы тайлов (без сцены режима одного здания — ею управляет setFocus). */
  groupKeys(): string[] {
    return [...this.groups.keys()].filter((k) => k !== FOCUS_GROUP);
  }

  /** Тайлы, собранные целиком (без недособранных блоками): под ними можно прятать здания подложки. */
  completeGroupKeys(): string[] {
    return [...this.groups].filter(([k, g]) => k !== FOCUS_GROUP && !g.partial).map(([k]) => k);
  }

  removeGroup(key: string) {
    this.pending.delete(key);
    const g = this.groups.get(key);
    if (!g) return;
    g.disposeMesh();
    this.groups.delete(key);
    this.map?.triggerRepaint();
  }

  clear() {
    this.lastTriangles = 0;
    for (const key of [...this.groups.keys(), ...this.pending.keys()]) this.removeGroup(key);
    for (const key of [...this.trees.keys()]) this.setTrees(key, undefined);
  }

  /** Деревья тайла (undefined — убрать). */
  /** Выбранные входы (id узлов) — синим; основной — последний (за его точку вход переносят). */
  private entrancesSelected: number[] = [];
  private get entranceSelected(): number | undefined { return this.entrancesSelected[this.entrancesSelected.length - 1]; }
  /** Перетаскиваемый вход: место на стене в метрах сцены режима здания. */
  private entrancePreview?: { id: number; place: Omit<EntrancePlace, 'id'> };

  setEntranceSelection(ids: number | number[] | undefined) {
    const next = ids === undefined ? [] : Array.isArray(ids) ? ids : [ids];
    if (next.length === this.entrancesSelected.length && next.every((x, i) => x === this.entrancesSelected[i])) return;
    this.entrancesSelected = next;
    for (const g of this.groups.values()) if (g.entrances.length) this.applyEntrances(g);
    this.map?.triggerRepaint();
  }

  /** Вход или окно под курсором в панели частей — подсвечен, как выбранный (без ручек и точки узла). */
  private entranceHovered: number | undefined;
  setEntranceHover(id: number | undefined) {
    if (id === this.entranceHovered) return;
    this.entranceHovered = id;
    const g = this.groups.get(FOCUS_GROUP);
    if (g) { this.applyEntrances(g); this.map?.triggerRepaint(); }
  }

  /** Новый вход на карте (инструмент «Вход», вставка копии): дверь в точке at на стене здания key — до клика. */
  private mapEntrancePreview?: { id: number; key: string; at: LonLat; tags: Record<string, string> };
  previewMapEntrance(p: { id: number; key: string; at: LonLat; tags: Record<string, string> } | undefined) {
    const prev = this.mapEntrancePreview;
    if (!p && !prev) return;
    if (p && prev && p.key === prev.key && p.at[0] === prev.at[0] && p.at[1] === prev.at[1] && p.tags === prev.tags) return;
    this.mapEntrancePreview = p;
    const keys = new Set([p?.key, prev?.key]);
    for (const g of this.groups.values()) if (g.items.some((it) => keys.has(it.feature.key))) this.applyEntrances(g);
    this.map?.triggerRepaint();
  }

  previewEntrance(p: { id: number; place: Omit<EntrancePlace, 'id'> } | undefined) {
    this.entrancePreview = p;
    const g = this.groups.get(FOCUS_GROUP);
    if (g) this.applyEntrances(g);
    if(this.level?.windows?.some(w=>this.indoorSelected.includes(w.key))){this.applyLevel();this.applyDoors();this.applyIndoorSelection();}
    this.map?.triggerRepaint();
  }

  /** Входы (и окна, если они включены) сцены режима здания — места на фасаде. */
  focusOpenings(): EntrancePlace[] {
    return this.groups.get(FOCUS_GROUP)?.entrances ?? [];
  }

  private planWindowPlace(id:number): EntrancePlace|undefined {
    const w=this.level?.windows?.find(w=>Number(w.key.split('/')[1])===id),g=this.groups.get(FOCUS_GROUP);if(!w||!g)return;
    if(this.entrancePreview?.id===id)return {id,...this.entrancePreview.place};
    const p=g.toLocal(w.at);
    let t:Pt=[1,0],distance=Infinity;
    const rings=w.polygon?[w.polygon.slice(0,2)]:this.level!.items.flatMap(it=>it.polygons.flatMap(p=>[p.outer,...p.inners]));
    for(const ring of rings){const r=ring.map(g.toLocal);for(let i=0;i<r.length-1;i++){
      const a=r[i],b=r[i+1],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(!len)continue;
      const s=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(len*len))),d=Math.hypot(p[0]-a[0]-s*dx,p[1]-a[1]-s*dy);
      if(d<distance){distance=d;t=[dx/len,dy/len];}
    }}
    return {id,p,t,n:[t[1],-t[0]],z:w.z+w.size.breast,width:w.size.width,window:{floor:w.z,height:w.size.height,outline:windowOutline(w.tags,w.size.width,w.size.height)}};
  }

  /** Вход на месте в сцене режима здания: id узла → где стоит. */
  focusEntrance(id: number): EntrancePlace | undefined {
    return this.planWindowPlace(id) ?? this.groups.get(FOCUS_GROUP)?.entrances.find((e) => e.id === id);
  }

  /**
   * Подписи входов на экране по матрице последнего кадра: точка над дверью, теги, смотрит ли фасад на камеру и
   * точка перед дверью (at, z — для проверки заслонения).
   * Только входы с keep(tags) и в нарисованных группах (в режиме здания — его сцена).
   */
  entranceScreenPoints(keep: (tags: Record<string, string>) => boolean): { id: number; tags: Record<string, string>; x: number; y: number; at: LonLat; z: number; facing: boolean; dist: number }[] {
    if (!this.map || !this.lastMain) return [];
    const canvas = this.map.getCanvas(), w = canvas.clientWidth, h = canvas.clientHeight;
    const out: { id: number; tags: Record<string, string>; x: number; y: number; at: LonLat; z: number; facing: boolean; dist: number }[] = [];
    const seen = new Set<number>(), v = new THREE.Vector4();
    for (const g of this.activeGroups()) {
      if (!g.entrances.length) continue;
      const m = this.lastMain.clone().multiply(g.model), eye = g.silhouetteEye.value;
      for (const e of g.entrances) {
        if (e.window || seen.has(e.id)) continue;
        const tags = g.entranceTags.get(e.id);
        if (!tags || !keep(tags)) continue;
        const z = e.z + (e.height ?? ENTRANCE_HEIGHT) + 0.3;
        v.set(e.p[0], e.p[1], z, 1).applyMatrix4(m);
        if (v.w <= 0) continue;
        const x = (v.x / v.w + 1) / 2 * w, y = (1 - v.y / v.w) / 2 * h;
        if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
        seen.add(e.id);
        const facing = (eye.x - e.p[0]) * e.n[0] + (eye.y - e.p[1]) * e.n[1] > 0;
        out.push({ id: e.id, tags, x, y, at: g.fromLocal([e.p[0] + e.n[0] * 0.3, e.p[1] + e.n[1] * 0.3]), z: e.z + 1, facing,
          // От камеры до подписи, м (в локальных метрах группы)
          dist: Math.hypot(eye.x - e.p[0], eye.y - e.p[1], eye.z - z) });
      }
    }
    return out;
  }

  /** Курсор у точки выбранного входа (узел у основания стены) — за неё вход переносят. */
  pickEntrancePoint(point: [number, number]): boolean {
    const e = this.entranceSelected === undefined ? undefined : this.focusEntrance(this.entranceSelected);
    // У окна точка переноса — в середине проёма (низ занят ручкой подоконника)
    const px = e && this.focusProject(new THREE.Vector3(e.p[0], e.p[1], e.z + (e.window ? e.window.height / 2 : 0.04)));
    return !!px && Math.hypot(px[0] - point[0], px[1] - point[1]) <= DOOR_PICK_PX;
  }

  /** Ручка выбранного окна под курсором: какая. */
  pickWindowHandle(point: [number, number]): WindowHandle | undefined {
    const plan=this.indoorSelected.length===1?this.level?.windows?.find(w=>w.key===this.indoorSelected[0]):undefined;
    const e = plan ? this.focusEntrance(Number(plan.key.split('/')[1])) : this.entrancesSelected.length === 1 ? this.focusEntrance(this.entrancesSelected[0]) : undefined;
    if (!e) return;
    let best: WindowHandle | undefined, bestD = WINDOW_HANDLE_PX;
    for (const [k, v] of windowHandlePoints(e)) {
      const px = this.focusProject(v);
      const d = px ? Math.hypot(px[0] - point[0], px[1] - point[1]) : Infinity;
      if (d <= bestD) { best = k; bestD = d; }
    }
    return best;
  }

  /** Вход под курсором: в режиме здания — в его сцене, на карте — в тайлах (только двери, не окна). id узла. */
  pickEntrance(point: [number, number], slopPx = 0): number | undefined {
    if (!this.inZoomRange) return;
    const id = this.pickEntranceExact(point);
    return id ?? (slopPx > 0 && !this.focused ? this.pickEntranceNear(point, slopPx) : undefined);
  }

  /**
   * На таче палец толще двери: вход, середина проёма которого на экране ближе slopPx к точке тапа, на видимой
   * стене (обращённой к камере) и не за другим зданием.
   */
  private pickEntranceNear(point: [number, number], slopPx: number): number | undefined {
    if (!this.map || !this.lastMain) return;
    const canvas = this.map.getCanvas(), w = canvas.clientWidth, h = canvas.clientHeight;
    const world = this.worldRay(point);
    if (!world) return;
    const v = new THREE.Vector4();
    let best: { id: number; px: number; d: number } | undefined;
    for (const g of this.activeGroups()) {
      if (!g.entrances.length) continue;
      const m = this.lastMain.clone().multiply(g.model), eye = g.silhouetteEye.value;
      for (const e of g.entrances) {
        if (e.window || (eye.x - e.p[0]) * e.n[0] + (eye.y - e.p[1]) * e.n[1] <= 0) continue;
        v.set(e.p[0], e.p[1], e.z + (e.height ?? ENTRANCE_HEIGHT) / 2, 1).applyMatrix4(m);
        if (v.w <= 0) continue;
        const px = Math.hypot((v.x / v.w + 1) / 2 * w - point[0], (1 - v.y / v.w) / 2 * h - point[1]);
        if (px > slopPx || (best && px >= best.px)) continue;
        const at = new THREE.Vector3(e.p[0], e.p[1], e.z + (e.height ?? ENTRANCE_HEIGHT) / 2).applyMatrix4(g.model);
        best = { id: e.id, px, d: at.distanceTo(world.origin) };
      }
    }
    if (!best) return;
    // Вход за другим зданием не берём: попадание луча тапа в объём заметно ближе входа
    const b = this.pickHitImpl(point);
    if (b) {
      const c = MercatorCoordinate.fromLngLat(b.lngLat, b.altitude);
      if (new THREE.Vector3(c.x, c.y, c.z).distanceTo(world.origin) + 3 * c.meterInMercatorCoordinateUnits() < best.d) return;
    }
    return best.id;
  }

  private pickEntranceExact(point: [number, number]): number | undefined {
    if (this.focused) {
      const g = this.groups.get(FOCUS_GROUP), ray = this.focusRay(point);
      return g && ray ? this.pickEntranceIn(g, ray)?.id : undefined;
    }
    const world = this.worldRay(point);
    if (!world) return;
    let best: { id: number; d: number } | undefined;
    for (const g of this.activeGroups()) {
      if (!g.entrances.length) continue;
      const hit = this.pickEntranceIn(g, world.clone().applyMatrix4(g.model.clone().invert()), true);
      if (!hit) continue;
      const d = hit.at.applyMatrix4(g.model).distanceTo(world.origin);
      if (!best || d < best.d) best = { id: hit.id, d };
    }
    if (!best) return;
    // Дверь за другим зданием не выбирается: попадание в объём заметно ближе двери
    const b = this.pickHitImpl(point);
    if (b) {
      const c = MercatorCoordinate.fromLngLat(b.lngLat, b.altitude);
      if (new THREE.Vector3(c.x, c.y, c.z).distanceTo(world.origin) + 1.5 * c.meterInMercatorCoordinateUnits() < best.d) return;
    }
    return best.id;
  }

  private pickEntranceIn(g: MeshGroup, ray: THREE.Ray, doorsOnly = false): { id: number; at: THREE.Vector3 } | undefined {
    let best: number | undefined, bestT = Infinity, bestAt: THREE.Vector3 | undefined;
    const hit = new THREE.Vector3();
    for (const e of g.entrances) {
      if (doorsOnly && e.window) continue;
      // Ниша — коробка от фасада вглубь стены: попадание в проём, пол, боковины или заднюю стенку; без ниш — плоский прямоугольник
      // Координаты: u — вдоль стены, d — вглубь (от фасада), v — вверх от порога; с запасом, чтобы попасть было проще
      const o = ray.origin, dir = ray.direction;
      const lo = new THREE.Vector3(o.x - e.p[0], o.y - e.p[1], o.z - e.z);
      const local = new THREE.Ray(
        new THREE.Vector3(lo.x * e.t[0] + lo.y * e.t[1], -(lo.x * e.n[0] + lo.y * e.n[1]), lo.z),
        new THREE.Vector3(dir.x * e.t[0] + dir.y * e.t[1], -(dir.x * e.n[0] + dir.y * e.n[1]), dir.z));
      const w = (e.width ?? ENTRANCE_WIDTH) / 2 + 0.15, depth = e.window ? WINDOW_DEPTH : Math.max(0, -ENTRANCE_OFFSET);
      const box = e.groundMarker
        ? new THREE.Box3(new THREE.Vector3(-OPEN_ENTRANCE_HALF, -OPEN_ENTRANCE_HALF, 0), new THREE.Vector3(OPEN_ENTRANCE_HALF, OPEN_ENTRANCE_HALF, 0.06))
        : new THREE.Box3(new THREE.Vector3(-w, -0.05, -0.15), new THREE.Vector3(w, depth + 0.05, (e.window?.height ?? e.height ?? ENTRANCE_HEIGHT) + 0.15));
      if (!local.intersectBox(box, hit)) continue;
      const t = hit.distanceTo(local.origin);
      if (t < bestT) { best = e.id; bestT = t; bestAt = ray.at(t / ray.direction.length(), new THREE.Vector3()); }
    }
    return best === undefined ? undefined : { id: best, at: bestAt! };
  }

  /** Входы группы: у вершин контуров с entrance=* (по текущей геометрии — вершина едет, вход за ней). */
  /** Отметки пола этажей здания в фокусе (из indoor-данных и правок): по ним — высота входа с level. */
  private entranceFloors = new Map<number, number>();
  setEntranceFloors(floors: Map<number, number>) {
    if (floors.size === this.entranceFloors.size && [...floors].every(([n, z]) => Math.abs((this.entranceFloors.get(n) ?? NaN) - z) < 1e-6)) return;
    this.entranceFloors = floors;
    const g = this.groups.get(FOCUS_GROUP);
    if (g) { this.applyEntrances(g); this.map?.triggerRepaint(); }
  }

  /** Окна по тегам видимых объектов группы (узлы контура с window=*, кроме входов): место — подоконник на стене. */
  private windowPlaces(g: MeshGroup, entrances: Map<number, Record<string, string>>): EntrancePlace[] {
    const out = new Map<number, EntrancePlace>();
    for (const it of g.items) {
      if (g.hidden.has(it.feature.key) || !it.feature.windows?.length) continue;
      const wins = new Map(it.feature.windows.filter((w) => isWallWindow(w.tags) && !entrances.has(w.id)).map((w) => [w.id, w.tags]));
      if (!wins.size) continue;
      const h = computeHeights(it.tags);
      for(const w of it.feature.windows)if(w.at&&!out.has(w.id)&&wins.has(w.id)){
        const {breast,height,width,z}=placedWindow(w.tags,it.feature);if(z>=h.wallTop-1e-3||z+height<=h.min+1e-3)continue;
        for(const p of it.feature.polygons){const place=facadeWindowPlace([p.outer,...p.inners].map(r=>r.map(g.toLocal)),g.toLocal(w.at),z);
          if(place){out.set(w.id,{id:w.id,...place,width,window:{height,outline:windowOutline(w.tags,width,height),floor:z-breast}});break;}}
      }
      for (const p of it.feature.polygons) {
        const rings = [p.outer, ...p.inners].map((r) => r.map(g.toLocal));
        [p.outerIds, ...(p.innerIds ?? [])].forEach((ids, r) => ids?.forEach((id, i) => {
          const w = wins.get(id);
          if (!w || out.has(id)) return;
          const { breast, height, width, z } = placedWindow(w,it.feature);
          if (z >= h.wallTop - 1e-3 || z + height <= h.min + 1e-3) return;
          const place = entrancePlace(rings, r, i, z);
          if (place) out.set(id, { id, ...place, width, window: { height, outline: windowOutline(w, width, height), floor: z - breast } });
        }));
      }
    }
    return [...out.values()];
  }

  private applyEntrances(g: MeshGroup) {
    g.disposeEntrances();
    const tags = new Map<number, Record<string, string>>();
    for (const it of g.items) for (const e of it.feature.entrances ?? []) tags.set(e.id, e.tags);
    const mp = this.mapEntrancePreview, mpItem = mp && g.items.find((it) => it.feature.key === mp.key);
    if (mp && mpItem) tags.set(mp.id, mp.tags);
    g.entrances = [];
    g.entranceTags = tags;
    // Окна по тегам (ниши рисует сам объём) — в режиме здания выбираются и правятся как входы
    const windowPlaces = g.focusScene && (windowsEnabled || g.items.some(it=>it.feature.windows?.some(w=>w.id<0||!!w.at))) ? this.windowPlaces(g, tags) : [];
    if (!tags.size && !windowPlaces.length) return;
    // Режим здания: вход со скрытого объекта (контур скрыт по умолчанию; глазик, изоляция) — только на стене
    // видимого, иначе при изоляции части висели бы входы чужих стен. На карте скрыт голый контур — его входы нужны
    const shown = g === this.groups.get(FOCUS_GROUP)
      ? g.items.filter((it) => !g.hidden.has(it.feature.key)).flatMap((it) => it.feature.polygons.flatMap((p) => [p.outer, ...p.inners].map((r) => ({ ring: r.map(g.toLocal), min: g.lift?.get(it.feature.key) ?? computeHeights(it.tags).min, top: computeHeights(it.tags).top + (g.lift?.get(it.feature.key) ?? computeHeights(it.tags).min) - computeHeights(it.tags).min }))))
      : undefined;
    // Вход у земли и под нависающим объёмом: видимая стена над той же линией плана — его стена
    // …и по высоте: дверь этажа ниже изолированной части — не на её стене
    const partsHidden = shown && g.items.some((it) => it.feature.kind === 'part' && g.hidden.has(it.feature.key));
    const onShownWall = (q: Pt, z: number) => shown!.some(({ ring, min, top }) => z >= min - 0.3 && z < top && ring.some((a, i) => distToSegment(q, a, ring[(i + 1) % ring.length]) <= ENTRANCE_ON_WALL));
    // Узел в нескольких объектах (контур и часть, соседние части) — на самой низкой видимой стене
    // Дверь плана (indoor=door без entrance) на общей вершине двух частей — между ними, внутри здания: не фасад
    const partsAt = new Map<number, number>();
    for (const it of g.items) {
      if (it.feature.kind !== 'part' || strokeOnly(g, it)) continue;
      const ids = new Set(it.feature.polygons.flatMap((p) => [p.outerIds, ...(p.innerIds ?? [])].flatMap((r) => r ?? [])));
      for (const id of ids) if (tags.has(id)) partsAt.set(id, (partsAt.get(id) ?? 0) + 1);
    }
    for (const [id, n] of partsAt) if (n >= 2 && !entranceOf(tags.get(id))) tags.delete(id);
    const best = new Map<number, { place: EntrancePlace; rank: number }>();
    // На карте вход красится вместе с выделенным зданием; в режиме здания выбирают сам вход
    const lit = new Set<number>();
    const onMap = g !== this.groups.get(FOCUS_GROUP);
    for (const it of g.items) {
      if (onMap && (this.selected.has(it.feature.key) || this.hovered === it.feature.key)) {
        for (const p of it.feature.polygons) for (const ids of [p.outerIds, ...(p.innerIds ?? [])]) ids?.forEach((id) => { if (tags.has(id)) lit.add(id); });
      }
      // При выключенной дефолтной высоте у плоского объекта нет фасада для входа.
      if (!raiseDefault && computeHeights(it.tags).source === 'default') continue;
      const offstage = !!shown && g.hidden.has(it.feature.key);
      // Низ — по тегам, не по габаритам: пока часть пересобирается (крыша из воркера), box бывает пустым,
      // и вход перескакивал на соседнюю часть выше (на крышу нижней)
      const min = g.lift?.get(it.feature.key) ?? computeHeights(it.tags).min;
      // Вход — у земли: решает самый низкий низ. Контур под частями (только обводка, а в режиме здания — плоский
      // скрытый след) ниже части-кровли, на которой узел тоже есть, — вход по нему; видимому объёму он уступает лишь
      // на той же высоте
      // Рельеф: вход — на отметке основания здания (как и его стены)
      const gz = onMap && !g.focusScene ? groundFor(it.feature) : 0;
      const rank = min + (strokeOnly(g, it) || g.hidden.has(it.feature.key) || thinItem(it) ? 1e-3 : 0);
      for (const p of it.feature.polygons) {
        const rings = [p.outer, ...p.inners].map((r) => r.map(g.toLocal));
        [p.outerIds, ...(p.innerIds ?? [])].forEach((ids, r) => ids?.forEach((id, i) => {
          if (!tags.has(id) || (best.get(id)?.rank ?? Infinity) <= rank) return;
          // Вход — у земли в своей точке: стена нависающей части над ней — не повод поднимать дверь. Выше — только
          // дверь indoor=door с level этажа (вход с галереи, наружной лестницы)
          const door = tags.get(id)!, lv = parseFloat((door.level ?? '').split(';')[0]);
          const floorZ = !onMap && Number.isFinite(lv) && lv !== 0 ? this.entranceFloors.get(lv) : undefined;
          const place = entrancePlace(rings, r, i, floorZ ?? entranceZ(door, it.tags));
          // Дверь этажа вне высоты своего видимого объекта (вход подвала на контуре части выше) при скрытых частях
          // (изоляция) — тоже только на видимой стене на её высоте; без скрытых частей её этаж виден — дверь на месте
          // Так же и вход у земли под поднятой видимой частью (узел её контура над входом нижней): при изоляции его нет
          const h = computeHeights(it.tags), z = place?.z ?? floorZ;
          const outside = !!partsHidden && z !== undefined && (z < min - 0.3 || z >= min + h.top - h.min);
          if (place && (!(offstage || outside) || (door.door === 'no' && !partsHidden) || onShownWall(place.p, place.z))) { const dh = fittedDoorHeight(tags.get(id), it.tags, skillionWallTopAt(rings[0], h, it.tags, place.p)); best.set(id, { place: { id, ...place, z: place.z + gz, width: tagWidth(tags.get(id)), height: dh, wings: doorWings(tags.get(id)), colour: tags.get(id)!.colour, canopy: canopyHeight(tags.get(id), it.tags, dh) }, rank }); }
        }));
      }
      // Вход на стене, но не узел контура (дверь indoor-стены на фасаде): на ближайшей стороне, по своей точке
      for (const e of [...(it.feature.entrances ?? []), ...(mp && it === mpItem ? [{ id: mp.id, at: mp.at, tags: mp.tags }] : [])]) {
        if (!e.at || (best.get(e.id)?.rank ?? Infinity) <= rank) continue;
        const q = g.toLocal(e.at);
        let near: { p: Pt; t: Pt; rings: Pt[][]; d: number } | undefined;
        for (const p of it.feature.polygons) {
          const rings = [p.outer, ...p.inners].map((r) => r.map(g.toLocal));
          for (const r of rings) r.forEach((a, i) => {
            const b = r[(i + 1) % r.length], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
            if (l2 < 1e-8) return;
            const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / l2));
            const d = Math.hypot(q[0] - a[0] - t * ex, q[1] - a[1] - t * ey);
            if (!near || d < near.d) near = { p: [a[0] + t * ex, a[1] + t * ey], t: [ex / Math.sqrt(l2), ey / Math.sqrt(l2)], rings, d };
          });
        }
        if (!near) continue;
        let nrm: Pt = [near.t[1], -near.t[0]];
        const probe: Pt = [near.p[0] + nrm[0] * 0.2, near.p[1] + nrm[1] * 0.2];
        if (pointInLocalRing(probe, near.rings[0]) && !near.rings.slice(1).some((h) => pointInLocalRing(probe, h))) nrm = [-nrm[0], -nrm[1]];
        // Дверь indoor-стены — всегда на полу своего этажа, и нулевого (пол на цоколе выше земли)
        const lv = parseFloat((e.tags.level ?? '').split(';')[0]);
        const floorZ = !onMap && Number.isFinite(lv) ? this.entranceFloors.get(lv) : undefined;
        const place = { p: near.p, t: near.t, n: nrm, z: floorZ ?? entranceZ(e.tags, it.tags) };
        const h = computeHeights(it.tags), outside = !!partsHidden && (place.z < min - 0.3 || place.z >= min + h.top - h.min);
        if (!(offstage || outside) || onShownWall(place.p, place.z)) { const dh = fittedDoorHeight(e.tags, it.tags, skillionWallTopAt(near.rings[0], h, it.tags, place.p)); best.set(e.id, { place: { id: e.id, ...place, z: place.z + gz, width: tagWidth(e.tags), height: dh, wings: doorWings(e.tags), colour: e.tags.colour, canopy: canopyHeight(e.tags, it.tags, dh) }, rank }); }
      }
    }
    for (const w of windowPlaces) if (!best.has(w.id)) best.set(w.id, { place: w, rank: Infinity });
    const preview = this.entrancePreview;
    if (preview && g === this.groups.get(FOCUS_GROUP)) best.set(preview.id, { place: { id: preview.id, ...preview.place }, rank: -Infinity });
    if (!best.size) return;
    const root = new THREE.Group();
    const shadeRoot = new THREE.Group();
    const plain: number[] = [], selected: number[] = [], lines: number[] = [], lowerDoors: number[] = [];
    const markers: number[] = [], selectedMarkers: number[] = [];
    /** Входы со своим цветом (colour=*) — по цвету отдельным мешем. */
    const painted = new Map<string, number[]>();
    const level = g === this.groups.get(FOCUS_GROUP) ? this.level : undefined;
    // Проём рисует план, только если у входа стоит indoor-стена (стена или сторона помещения этажа); на одном
    // абрисе оболочки (indoor-стен нет) вход — прямоугольником, как в режиме здания
    const planSegs = level ? level.items.filter((it) => it.kind === 'wall' || it.kind === 'room' || it.kind === 'corridor')
      .flatMap((it) => it.polygons.flatMap((p) => [p.outer, ...(it.line ? [] : p.inners)].map((r) => r.map(g.toLocal)))) : [];
    const planWallAt = (q: Pt) => planSegs.some((r) => r.some((a, i) => (i + 1 < r.length || r.length > 2) && distToSegment(q, a, r[(i + 1) % r.length]) <= ENTRANCE_ON_WALL + 0.3));
    const onPlan = (e: EntrancePlace) => !!level && e.z >= level.floor - 1e-3 && planWallAt(e.p);
    for (const { place: e } of best.values()) {
      if (!e.window && tags.get(e.id)?.door === 'no' && !onPlan(e) && !g.items.some(it => {
        if (strokeOnly(g, it) || g.hidden.has(it.feature.key) || roofOnlyPart(it.tags)) return false;
        const z = e.z - (onMap && !g.focusScene ? groundFor(it.feature) : 0);
        if (z < it.box.min.z - 0.05 || z >= it.box.max.z) return false;
        return it.feature.polygons.some(p => [p.outer, ...p.inners].some(ring => {
          const points = ring.map(g.toLocal);
          return points.some((a, i) => distToSegment(e.p, a, points[(i + 1) % points.length]) <= ENTRANCE_ON_WALL);
        }));
      })) {
        e.groundMarker = true;
        g.entrances.push(e);
        const active = this.entrancesSelected.includes(e.id) || lit.has(e.id) || e.id === this.entranceHovered;
        const out = active ? selectedMarkers : markers;
        const [x, y] = e.p, d = OPEN_ENTRANCE_HALF, z = e.z + 0.02;
        const corner = (u: number, v: number): Pt => [x + u * e.t[0] + v * e.n[0], y + u * e.t[1] + v * e.n[1]];
        const a = corner(-d, -d), b = corner(d, -d), c = corner(d, d), dCorner = corner(-d, d);
        out.push(...a, z, ...b, z, ...c, z, ...a, z, ...c, z, ...dCorner, z);
        const halfWidth = (e.width ?? ENTRANCE_WIDTH) / 2;
        const left = corner(-halfWidth, 0), right = corner(halfWidth, 0);
        const top = e.z + (e.height ?? ENTRANCE_HEIGHT);
        lines.push(...left, e.z, ...left, top, ...left, top, ...right, top, ...right, top, ...right, e.z);
        continue;
      }
      g.entrances.push(e);
      // План этажа рисует проём и маркер двери сам; вход ниже выбранного этажа — на сплошном фасаде, нужен прямоугольник
      if (onPlan(e)) continue;
      if (e.window) {
        // Окно: нишу рисует объём; выбранное — подсветка проёма чуть перед фасадом
        if (!this.entrancesSelected.includes(e.id) && e.id !== this.entranceHovered) continue;
        const w = (e.width ?? WINDOW_WIDTH) / 2, ox = e.p[0] + e.n[0] * 0.03, oy = e.p[1] + e.n[1] * 0.03;
        const o = e.window.outline;
        if (o) {
          const at = (q: Pt) => [ox + e.t[0] * q[0], oy + e.t[1] * q[0], e.z + q[1]];
          for (let k = 1; k + 1 < o.length; k++) selected.push(...at(o[0]), ...at(o[k]), ...at(o[k + 1]));
          o.forEach((q, k) => lines.push(...at(q), ...at(o[(k + 1) % o.length])));
          continue;
        }
        const a = [ox - e.t[0] * w, oy - e.t[1] * w], b = [ox + e.t[0] * w, oy + e.t[1] * w], z0 = e.z, z1 = e.z + e.window.height;
        selected.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
        lines.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z0, b[0], b[1], z1, b[0], b[1], z1, a[0], a[1], z1, a[0], a[1], z1, a[0], a[1], z0);
        continue;
      }
      if (level && e.z < level.floor - 1e-3) {
        // Lower floors are depth-only boxes: a recessed door rectangle would be
        // hidden by their uncut face. Draw its outline on the facade instead.
        const w=(e.width??ENTRANCE_WIDTH)/2, z0=e.z, z1=e.z+(e.height??ENTRANCE_HEIGHT);
        const ox=e.p[0]+e.n[0]*.03, oy=e.p[1]+e.n[1]*.03;
        const a=[ox-e.t[0]*w,oy-e.t[1]*w], b=[ox+e.t[0]*w,oy+e.t[1]*w];
        lowerDoors.push(a[0],a[1],z0,a[0],a[1],z1,a[0],a[1],z1,b[0],b[1],z1,b[0],b[1],z1,b[0],b[1],z0);
        continue;
      }
      const lift = this.entrancesSelected.includes(e.id) || lit.has(e.id) || e.id === this.entranceHovered || e.id === mp?.id;
      // Монохром — двери белые, как и всё здание
      const tint = !lift && e.colour && !this.monochrome ? '#' + parseColour(e.colour).getHexString() : undefined;
      const out = lift ? selected : tint ? painted.get(tint) ?? painted.set(tint, []).get(tint)! : plain;
      // Предпросмотр нового входа — чуть перед стеной: ниши под него в стене ещё нет, в её глубине он был бы не виден
      const off = e.id === mp?.id ? 0.05 : ENTRANCE_OFFSET;
      const w = (e.width ?? ENTRANCE_WIDTH) / 2, ox = e.p[0] + e.n[0] * off, oy = e.p[1] + e.n[1] * off;
      const a = [ox - e.t[0] * w, oy - e.t[1] * w], b = [ox + e.t[0] * w, oy + e.t[1] * w];
      const z0 = e.z, z1 = e.z + (e.height ?? ENTRANCE_HEIGHT);
      out.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
      lines.push(a[0], a[1], z0, a[0], a[1], z1, a[0], a[1], z1, b[0], b[1], z1, b[0], b[1], z1, b[0], b[1], z0);
      // Створки: линии стыка между ними (door:wings, двустворчатые ворота)
      for (let k = 1; k < (e.wings ?? 1); k++) {
        const f = k / (e.wings ?? 1), x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
        lines.push(x, y, z0, x, y, z1);
      }
    }
    // Козырьки (covered=yes): плита над дверью наружу от стены; не рисуем, если вход уже накрыт отдельной крышей
    // (building=roof / building:part=roof над точкой перед дверью) — иначе два козырька один в другом
    const roofs = g.items.filter((it) => it.tags.building === 'roof' || it.tags['building:part'] === 'roof')
      .flatMap((it) => it.feature.polygons.map((p) => p.outer.map(g.toLocal)));
    const canopy: number[] = [], canopySel: number[] = [];
    for (const e of g.entrances) {
      if (e.canopy === undefined || e.window || e.groundMarker) continue;
      const probe: Pt = [e.p[0] + e.n[0] * CANOPY_DEPTH / 2, e.p[1] + e.n[1] * CANOPY_DEPTH / 2];
      if (roofs.some((r) => pointInLocalRing(probe, r))) continue;
      const extra = entranceOf(g.entranceTags.get(e.id)) === 'staircase' ? CANOPY_EXTRA_WIDTH_STAIRCASE : CANOPY_EXTRA_WIDTH;
      const w = ((e.width ?? ENTRANCE_WIDTH) + extra) / 2, z0 = e.z + e.canopy, z1 = z0 + CANOPY_THICKNESS;
      const c = (s: number, d: number): Pt => [e.p[0] + e.t[0] * s * w + e.n[0] * d, e.p[1] + e.t[1] * s * w + e.n[1] * d];
      const q = [c(-1, 0), c(1, 0), c(1, CANOPY_DEPTH), c(-1, CANOPY_DEPTH)];
      const lift = this.entrancesSelected.includes(e.id) || lit.has(e.id) || e.id === this.entranceHovered;
      const buf = lift ? canopySel : canopy;
      const quad = (a: number[], b: number[], cc: number[], d: number[]) => buf.push(...a, ...b, ...cc, ...a, ...cc, ...d);
      const v = (i: number, z: number) => [q[i][0], q[i][1], z];
      quad(v(0, z1), v(1, z1), v(2, z1), v(3, z1));
      quad(v(3, z0), v(2, z0), v(1, z0), v(0, z0));
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; quad(v(i, z0), v(j, z0), v(j, z1), v(i, z1)); }
      // Рёбра — той же линией, что обводка входа: 4 сверху, 4 снизу, 4 вертикальных
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; lines.push(...v(i, z0), ...v(j, z0), ...v(i, z1), ...v(j, z1), ...v(i, z0), ...v(i, z1)); }
    }
    for (const [pos, mat] of [[canopy, CANOPY_MATERIAL], [canopySel, CANOPY_SELECTED_MATERIAL]] as const) {
      if (!pos.length) continue;
      mat.clippingPlanes = MATERIAL.clippingPlanes;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geom.computeVertexNormals();
      const mesh = new THREE.Mesh(geom, mat);
      mesh.frustumCulled = false;
      root.add(mesh);
    }
    for (const [pos, mat] of [[plain, ENTRANCE_MATERIAL], [selected, ENTRANCE_SELECTED_MATERIAL], [markers, OPEN_ENTRANCE_MARKER], [selectedMarkers, OPEN_ENTRANCE_SELECTED], ...[...painted].map(([c, pos]) => [pos, entranceTintMaterial(c)] as const)] as const) {
      if (!pos.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 1;
      mesh.frustumCulled = false;
      root.add(mesh);
      if (mat instanceof THREE.MeshLambertMaterial) {
        geom.computeVertexNormals();
        this.bindSunShadow(mesh, g);
        const shade = entranceShade(mat);
        const shaded = new THREE.Mesh(geom, shade);
        shaded.renderOrder = mesh.renderOrder;
        shaded.frustumCulled = false;
        this.bindSunShadow(shaded, g);
        shadeRoot.add(shaded);
      }
    }
    // Выбранный — точка узла на контуре у основания (за неё вход и переносят), как у дверей на плане этажа
    for (const sel of g.entrances.filter((e) => this.entrancesSelected.includes(e.id) && !onPlan(e))) {
      const dot = new THREE.Mesh(DOOR_GEO, DOOR_MATERIAL);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 8, 24), DOOR_SELECTED_MATERIAL);
      const dz = sel.window ? sel.window.height / 2 : 0;
      dot.position.set(sel.p[0], sel.p[1], sel.z + dz + 0.04);
      ring.position.set(sel.p[0], sel.p[1], sel.z + dz + 0.08);
      // Окно: кольцо в плоскости стены (лицом наружу), не на полу
      if (sel.window) { ring.lookAt(sel.p[0] + sel.n[0], sel.p[1] + sel.n[1], sel.z + dz + 0.08); dot.position.set(sel.p[0] + sel.n[0] * 0.05, sel.p[1] + sel.n[1] * 0.05, sel.z + dz); ring.position.set(sel.p[0] + sel.n[0] * 0.05, sel.p[1] + sel.n[1] * 0.05, sel.z + dz); }
      for (const o of [dot, ring]) { o.userData.entrancePoint = true; o.renderOrder = 5; o.frustumCulled = false; root.add(o); }
    }
    // Одно выбранное окно — ручки: по бокам (ширина), снизу (подоконник) и сверху (высота)
    const win = this.entrancesSelected.length === 1 && g === this.groups.get(FOCUS_GROUP) ? g.entrances.find((e) => e.id === this.entrancesSelected[0] && !e.groundMarker && !onPlan(e)) : undefined;
    if (win) for (const [, v] of windowHandlePoints(win)) {
      const h = this.fixedWindowHandle(new THREE.Mesh(WINDOW_HANDLE_GEO, WINDOW_HANDLE_MATERIAL));
      h.position.copy(v);
      h.renderOrder = 6;
      h.frustumCulled = false;
      root.add(h);
    }
    if(lowerDoors.length){
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(lowerDoors,3));
      const line=new THREE.LineSegments(geometry,UNDERGROUND_MATERIAL);
      line.name='lower-floor-entrances';line.computeLineDistances();line.renderOrder=2;line.frustumCulled=false;root.add(line);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const ls = new THREE.LineSegments(lg, ENTRANCE_LINE_MATERIAL);
    ls.renderOrder = 2;
    ls.frustumCulled = false;
    root.add(ls);
    // После граней зданий: в режиме контуров они пишут только глубину — обводки входов за стенами прячутся
    root.renderOrder = 1;
    g.entranceObj = root;
    if (shadeRoot.children.length) {
      shadeRoot.renderOrder = root.renderOrder;
      g.entranceShade = shadeRoot;
    }
    g.scene.add(root);
  }

  setTrees(key: string, trees: TreeGroup | undefined) {
    const old = this.trees.get(key);
    if (old === trees) return;
    old?.dispose();
    if (trees) { trees.applyLighting(this.graphics.hemisphere); trees.select(this.selectedTreeKeys); trees.ghost(this.ghostTrees); this.trees.set(key, trees); } else this.trees.delete(key);
    this.map?.triggerRepaint();
  }

  /** Подпись набора, из которого собраны деревья тайла (undefined — деревьев тайла нет). */
  treeSignature(key: string): string | undefined {
    return this.trees.get(key)?.signature;
  }

  treeKeys(): string[] {
    return [...this.trees.keys()];
  }

  /** Ряды и леса (ключи), деревья которых полупрозрачные — пока их правит «Форма». */
  setTreeGhost(keys: string[]) {
    if (keys.length === this.ghostTrees.size && keys.every((k) => this.ghostTrees.has(k))) return;
    this.ghostTrees = new Set(keys);
    for (const group of this.trees.values()) group.ghost(this.ghostTrees);
    this.map?.triggerRepaint();
  }

  setTreeSelection(keys: string[] | undefined) {
    const next = new Set(keys ?? []);
    if (next.size === this.selectedTreeKeys.size && [...next].every((k) => this.selectedTreeKeys.has(k))) return;
    this.selectedTreeKeys = next;
    for (const group of this.trees.values()) group.select(next);
    this.map?.triggerRepaint();
  }

  pickTree(point: PointLike): string | undefined {
    return this.pickTreeHit(point)?.key;
  }

  /** Дерево под точкой экрана: ключ (узла, ряда или леса) и глубина попадания (как у depthAt — для сравнения со зданием). */
  pickTreeHit(point: PointLike): { key: string; depth: number } | undefined {
    if (!this.visible || this.focused || !this.treesVisible || !this.map || !this.lastMain) return undefined;
    const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    let best: { key: string; depth: number } | undefined;
    for (const group of this.trees.values()) {
      const projection = this.lastMain.clone().multiply(group.model);
      const hit = group.pick(x, y, canvas.clientWidth, canvas.clientHeight, projection);
      if (!hit) continue;
      const clip = hit.point.clone().applyMatrix4(projection);
      if (!best || clip.z < best.depth) best = { key: hit.key, depth: clip.z };
    }
    return best;
  }

  /** Глубина точки (долгота, широта, высота над землёй, м) в той же мере, что pickTreeHit. */
  depthAt(lngLat: { lng: number; lat: number }, altitude: number): number | undefined {
    if (!this.lastMain) return;
    const c = MercatorCoordinate.fromLngLat(lngLat, altitude);
    return new THREE.Vector3(c.x, c.y, c.z).applyMatrix4(this.lastMain).z;
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) for (const g of this.groups.values()) if (g.stale) this.rebuildGeometry(g);
    this.map?.triggerRepaint();
  }

  /** Возвращает ключ ближайшего здания под точкой экрана (CSS px). */
  pick(point: PointLike): string | undefined {
    return this.pickHit(point)?.key;
  }

  /** Ближайшее здание под точкой экрана и 3D-точка попадания (lng/lat + высота в метрах). */
  pickHit(point: PointLike, inside?: LonLat): { key: string; lngLat: LngLat; altitude: number; local: THREE.Vector3 } | undefined {
    return timed(`${this.id}: выбор под курсором`, () => this.pickHitImpl(point, inside));
  }

  /** Все объекты под курсором — от ближнего к дальнему (Alt+клик перебирает их). */
  pickAll(point: PointLike): string[] {
    if (!this.visible || !this.map) return [];
    const [px, py] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    const x = (px / canvas.clientWidth) * 2 - 1;
    const y = 1 - (py / canvas.clientHeight) * 2;
    const depth = new Map<string, { d: number; dist: number; area: number }>();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hitPoint = new THREE.Vector3();
    for (const g of this.activeGroups()) {
      const m = g.camera.projectionMatrix;
      const inv = m.clone().invert();
      const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv);
      const far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
      const ray = new THREE.Ray(near, far.sub(near).normalize());
      if (!ray.intersectsBox(groupBox(g))) continue;
      for (const item of g.items) {
        const key = item.feature.key;
        if (g.hidden.has(key) || !ray.intersectsBox(item.box)) continue;
        const pos = item.positions;
        for (let i = 0; i < pos.length; i += 9) {
          a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
          if (!ray.intersectTriangle(a, b, c, false, hitPoint)) continue;
          if (this.hiddenByCut(g, hitPoint)) continue;
          const dist = hitPoint.distanceTo(ray.origin);
          const d = hitPoint.applyMatrix4(m).z;
          if (!(d >= (depth.get(key)?.d ?? Infinity))) depth.set(key, { d, dist, area: itemArea(g, item) });
        }
      }
    }
    // Наложенные в одной плоскости (плоские следы друг на друге) — от меньшего по площади к большему
    return [...depth.entries()].sort(([, p], [, q]) => (Math.abs(p.dist - q.dist) < TIE_DEPTH ? p.area - q.area || p.d - q.d : p.d - q.d)).map(([k]) => k);
  }

  /** Точка здания режима выше среза этажа: там геометрия отсечена и не видна — не попадание. */
  private hiddenByCut(g: MeshGroup, p: THREE.Vector3): boolean {
    return !!this.level && g === this.groups.get(FOCUS_GROUP) && p.z > (this.levelCut ?? this.level.cut) + 1e-3;
  }

  /** inside — точка на земле: здания и части, в контуре которых она лежит, пропускаются (луч к POI внутри здания). */
  private pickHitImpl(point: PointLike, inside?: LonLat): { key: string; lngLat: LngLat; altitude: number; local: THREE.Vector3 } | undefined {
    if (!this.visible || !this.map) return;
    const [px, py] = Array.isArray(point) ? point : [point.x, point.y];
    const canvas = this.map.getCanvas();
    const x = (px / canvas.clientWidth) * 2 - 1;
    const y = 1 - (py / canvas.clientHeight) * 2;
    let best: { key: string; depth: number; g: MeshGroup; p: THREE.Vector3 } | undefined;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hitPoint = new THREE.Vector3();
    for (const g of this.activeGroups()) {
      const m = g.camera.projectionMatrix;
      const inv = m.clone().invert();
      const near = new THREE.Vector3(x, y, -1).applyMatrix4(inv);
      const far = new THREE.Vector3(x, y, 1).applyMatrix4(inv);
      const ray = new THREE.Ray(near, far.sub(near).normalize());
      // Плоские следы (контур под частями) в меш не входят — их габариты проверяем отдельно: клик внутри следа выделяет его
      if (!ray.intersectsBox(groupBox(g)) && !g.items.some((it) => strokeOnly(g, it) && !g.hidden.has(it.feature.key) && ray.intersectsBox(it.box))) continue;
      // Сначала габариты зданий, треугольники — только у задетых
      let groupBest: { item: Item; dist: number; p: THREE.Vector3 } | undefined;
      for (const item of g.items) {
        if (g.hidden.has(item.feature.key) || !ray.intersectsBox(item.box)) continue;
        if (inside && item.feature.polygons.some((q) => pointInRing(inside, q.outer) && !q.inners.some((r) => pointInRing(inside, r)))) continue;
        const pos = item.positions;
        for (let i = 0; i < pos.length; i += 9) {
          a.fromArray(pos, i); b.fromArray(pos, i + 3); c.fromArray(pos, i + 6);
          if (!ray.intersectTriangle(a, b, c, false, hitPoint)) continue;
          if (this.hiddenByCut(g, hitPoint)) continue;
          const dist = hitPoint.distanceTo(ray.origin);
          // В одной плоскости с уже найденным (наложенные плоские следы) — меньший по площади
          const tie = groupBest && Math.abs(dist - groupBest.dist) < TIE_DEPTH;
          if (!groupBest || (tie ? groupBest.item !== item && itemArea(g, item) < itemArea(g, groupBest.item) : dist < groupBest.dist)) groupBest = { item, dist, p: hitPoint.clone() };
        }
      }
      if (!groupBest) continue;
      // Группы в разных локальных системах — сравниваем по глубине в clip space
      const depth = groupBest.p.clone().applyMatrix4(m).z;
      if (!best || depth < best.depth) best = { key: groupBest.item.feature.key, depth, g, p: groupBest.p };
    }
    if (!best) return;
    const { g, p } = best;
    const merc = new MercatorCoordinate(g.origin.x + p.x * g.metersToMerc, g.origin.y - p.y * g.metersToMerc, 0);
    return { key: best.key, lngLat: merc.toLngLat(), altitude: p.z + g.elevation, local: p };
  }

  /** Подсветить объект или несколько (группу type=building). */
  select(keys: string | string[] | undefined) {
    const prev = this.selected;
    this.selected = new Set(keys === undefined ? [] : typeof keys === 'string' ? [keys] : keys);
    for (const g of this.groups.values()) {
      for (const k of new Set([...prev, ...this.selected])) {
        const item = k ? g.byKey.get(k) : undefined;
        if (item) this.paintItem(g, item);
      }
      if (g.strokes || [...prev, ...this.selected].some((k) => g.byKey.has(k))) this.applyStrokes(g);
      if (g.entrances.length && [...prev, ...this.selected].some((k) => g.byKey.has(k))) this.applyEntrances(g);
    }
    this.updateHiddenEdges();
    this.map?.triggerRepaint();
  }

  /** Вход/выход из режима здания: пересобрать окна соседей (они там скрыты, пока флаг снят). */
  private syncFocusWindows(on: boolean) {
    if (on === focusSceneOn) return;
    focusSceneOn = on;
    if (focusOnlyWindows && (windowsAuto || windowsEnabled)) void this.rebuildWhere((f) => Number(f.tags['building:levels']) > 0 || !!f.windows?.length);
  }

  /** Параметры генерации окон (временная панель подбора). */
  setWindowTuning(t: Partial<typeof windowTuning>) {
    Object.assign(windowTuning, t);
    if (windowsAuto) void this.rebuildWhere((f) => Number(f.tags['building:levels']) > 0);
  }

  setGraphics(o: GraphicsOptions) {
    if (!o.windowsNeighbours !== focusOnlyWindows) {
      focusOnlyWindows = !o.windowsNeighbours;
      if (focusSceneOn) void this.rebuildWhere((f) => Number(f.tags['building:levels']) > 0 || !!f.windows?.length);
    }
    const glassChanged = glassEnabled === !!o.noGlass;
    glassEnabled = !o.noGlass;
    // Высота по умолчанию: пересобрать здания без высоты и этажей (только их — порциями по кадрам)
    const raise = o.defaultHeight !== false;
    if (raise !== raiseDefault) {
      raiseDefault = raise;
      void this.rebuildWhere((f) => computeHeights(f.tags).source === 'default');
    }
    if (!!o.windowsAuto !== windowsAuto) {
      windowsAuto = !!o.windowsAuto;
      void this.rebuildWhere((f) => Number(f.tags['building:levels']) > 0);
    }
    if (!!o.windows !== windowsEnabled) {
      windowsEnabled = !!o.windows;
      void this.rebuildWhere((f) => !!f.windows?.length);
    }
    this.userEdges = o.edges;
    this.graphics = { ...o, edges: o.edges || this.wireframe };
    GROUND_AO_ENABLED.value = o.groundAO;
    setContrastLight(!!o.contrastLight);
    // Стекло — отдельный меш: при переключении пересобираем слитую геометрию
    if (glassChanged) for (const g of this.groups.values()) if (g.mesh) this.rebuildGeometry(g);
    for (const g of this.groups.values()) {
      g.applyLighting(o);
      this.paintGroup(g);
      this.applyEdges(g);
    }
    setTreesSeasonal(!!o.seasons);
    for (const t of this.trees.values()) { t.applyLighting(o.hemisphere); t.recolour(); }
    this.applyLevel(); // рёбра внутренних стен
    this.map?.triggerRepaint();
  }

  setMonochrome(on: boolean) {
    this.monochrome = on;
    ESCALATOR_BELT.color.setHex(on ? 0xffffff : 0xb0b6ba);
    ESCALATOR_SIDE.color.setHex(0xffffff);
    ESCALATOR_STEP.color.setHex(on ? 0xffffff : 0x9da5aa);
    ESCALATOR_BALUSTRADE.color.setHex(on ? 0xffffff : 0xb9d3dc);
    ESCALATOR_HANDRAIL.color.setHex(on ? 0x57534e : 0x656d73);
    ESCALATOR_PALE_BELT.color.setHex(on ? 0xffffff : 0xd8dbdd);
    ESCALATOR_PALE_STEP.color.setHex(on ? 0xffffff : 0xced2d4);
    ESCALATOR_PALE_BALUSTRADE.color.setHex(on ? 0xffffff : 0xdce9ed);
    setTreesMonochrome(on);
    for (const t of this.trees.values()) t.recolour();
    for (const g of this.groups.values()) { this.paintGroup(g); if (g.entrances.length) this.applyEntrances(g); }
    this.map?.triggerRepaint();
  }

  private addItem(g: MeshGroup, f: Feature3D) {
    const item = timed('здание: треугольники', () => buildItem(g, f), () => describeFeature(f));
    this.shapeSigs.set(item, shapeSig(f));
    // Контуры включены — считаем рёбра здесь, в порционной сборке, а не разом при слиянии
    if (this.graphics.edges) item.edges = timed('здание: рёбра', () => itemEdges(item));
    g.byKey.set(f.key, item);
    g.items.push(item);
  }

  /** Из чего собрана часть (shapeSig) — перечитанный тайл с той же частью не пересобирает её. */
  private shapeSigs = new WeakMap<Item, string>();

  private replaceItems(g: MeshGroup, features: Feature3D[], force = false) {
    // Та же часть из перечитанного тайла (новый объект, то же содержимое) — без пересборки: иначе пропадают
    // кеши по частям (оболочка здания в режиме этажей — секунды на сотнях частей)
    features = features.filter((f) => {
      const old = g.byKey.get(f.key);
      if (force || !old || old.pending || this.shapeSigs.get(old) !== shapeSig(f)) return true;
      old.feature = f;
      return false;
    });
    if (!features.length) { this.rebuildGeometry(g); this.map?.triggerRepaint(); return; }
    const refreshColumnSections = !!this.level && g === this.groups.get(FOCUS_GROUP) && features.some(f =>
      f.tags['building:part'] === 'column' || g.byKey.get(f.key)?.tags['building:part'] === 'column');
    const changed = new Set(features.filter((f) => g.byKey.has(f.key)).map((f) => f.key));
    this.refreshContacts(g, features, changed);
    // Новые версии объектов этого прохода: части собираются по очереди, а двери соседей нужны уже новые
    pendingFeatures.set(g, new Map(features.map((f) => [f.key, f])));
    try { for (const f of features) {
      const old = g.byKey.get(f.key);
      if (!old) continue;
      const item = timed('здание: треугольники', () => buildItem(g, f), () => describeFeature(f));
      // Треугольники те же (пересборка всех частей ради стеклянных) — остаётся прежний объект с его кешами
      if (sameItemGeometry(old, item)) { old.feature = f; old.tags = item.tags; this.shapeSigs.set(old, shapeSig(f)); continue; }
      this.shapeSigs.set(item, shapeSig(f));
      g.items[g.items.indexOf(old)] = item;
      g.byKey.set(f.key, item);
    } } finally { pendingFeatures.delete(g); }
    this.rebuildGeometry(g);
    // Column caps belong to the floor overlay, separate from the updated building mesh.
    if (refreshColumnSections) { this.applyLevel(); this.applyIndoorSelection(); }
    this.map?.triggerRepaint();
  }

  /**
   * Пересчитать индекс соприкасающихся граней с новыми версиями объектов и пересобрать соседей,
   * у которых контакты поменялись (часть сдвинули с крыши, поставили на крышу, удалили).
   */
  private refreshContacts(g: MeshGroup, fresh: Feature3D[], changed: Set<string>) {
    if (!g.contacts) return;
    const byKey = new Map(g.items.map((it) => [it.feature.key, it.feature]));
    for (const k of changed) byKey.delete(k);
    for (const f of fresh) byKey.set(f.key, f);
    g.contacts = buildContacts(g, byKey.values());
    for (let i = 0; i < g.items.length; i++) {
      const it = g.items[i];
      if (changed.has(it.feature.key)) continue;
      if (contactKeys(g, it.feature) === it.contacts && !it.contacts.split('|', 1)[0].split(',').some((k) => changed.has(k))) continue;
      const item = buildItem(g, it.feature);
      if (it.edges) item.edges = itemEdges(item);
      g.items[i] = item;
      g.byKey.set(item.feature.key, item);
    }
  }

  /** Сливает здания группы в одну геометрию. */
  private doorCutSources = new WeakMap<Item, { positions: Float32Array; wallVertices: number; cut: Float32Array }>();
  /** A few recent floor configurations per part; edits replace the source array and invalidate the cache. */
  private doorCuts = new WeakMap<Item, { source: Float32Array; wallVertices: number; entries: Map<string, { positions: Float32Array; wallVertices: number }> }>();

  /** Внутри части есть план выбранного этажа (проверка по одной точке). */
  private planCovers(it: Item): boolean {
    if (!it.feature.polygons.length) return true;
    const at = pointOnSurface(it.feature.polygons[0]);
    return !!this.level?.items.some((f) => !f.line && !f.cutOnly && f.kind !== 'wall' && f.kind !== 'column'
      && f.polygons.some((q) => pointInRing(at, q.outer) && !q.inners.some((r) => pointInRing(at, r))));
  }

  /**
   * Плоские крыши частей внутри высоты этажа шейдер снимает, чтобы не накрывать план (SHELL_FLOOR). Где плана нет
   * (навес, переход рядом со зданием), крыша нужна: она рисуется отдельно, мимо этого шейдера.
   */
  private drawOpenRoofs(root: THREE.Object3D, g: MeshGroup, top: number) {
    const out: number[] = [], colours: number[] = [], floor = this.level!.floor;
    for (const it of g.items) {
      // Цвет — как у крыши части (ступени серые, а не белая плита)
      const c = this.monochrome ? it.monoRoof : it.roof;
      const h = computeHeights(it.tags);
      // Часть выше среза (ступени у цоколя: верх 0,71 м при срезе 0,7) — её грани ниже среза тоже нужны
      if (g.hidden.has(it.feature.key) || strokeOnly(g, it) || h.top <= floor + 0.05 || h.min >= top || (this.planCovers(it) && !planDetail(g, it, h))) continue;
      const end = it.positions.length / 3 - it.floorVertices, p = it.positions;
      for (let i = it.wallVertices * 3; i + 8 < end * 3; i += 9) {
        if (p[i + 2] > floor + FLOOR_OBJECT_HEIGHT && p[i + 2] < top + 0.05
          && Math.abs(p[i + 2] - p[i + 5]) < 1e-4 && Math.abs(p[i + 5] - p[i + 8]) < 1e-4) {
          out.push(...p.subarray(i, i + 9));
          for (let k = 0; k < 3; k++) colours.push(c.r, c.g, c.b);
        }
      }
    }
    if (!out.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
    geometry.computeVertexNormals();
    OPEN_ROOF_MATERIAL.clippingPlanes = INDOOR_SLAB_MATERIAL.clippingPlanes;
    const mesh = new THREE.Mesh(geometry, OPEN_ROOF_MATERIAL);
    mesh.name = 'indoor-open-roofs';
    mesh.frustumCulled = false;
    root.add(mesh);
  }

  private openRoofInPlan(g: MeshGroup, it: Item): boolean {
    if (!this.level || g !== this.groups.get(FOCUS_GROUP) || g.hidden.has(it.feature.key) || strokeOnly(g, it)) return false;
    const h = computeHeights(it.tags);
    // Только над планом: крыльцо и ступени снаружи (building:part=steps — их проступи и есть крыша) остаются
    return h.roofShape !== 'flat' && h.roofHeight > 0 && h.top > this.level.floor
      && h.top < (this.cutZ() ?? this.level.cut) && this.planCovers(it);
  }

  private rebuildGeometry(g: MeshGroup) {
    this.dropGhost(g);
    // Новая геометрия грузится в GPU первым кадром — пусть он будет сейчас, а не в начале следующего жеста
    this.map?.triggerRepaint();
    // Сцена режима здания поменялась (вставка, пересборка крыш) — привязки собираются заново
    if (g === this.groups.get(FOCUS_GROUP)) this.snaps = undefined;
    // Скрытый слой на карте не рисуется — не сливаем геометрию зря, соберём при показе
    if (!this.visible && !this.focused) { g.stale = true; return; }
    g.stale = false;
    // Keep the last complete shadow while the replacement geometry is sent to the worker.
    g.disposeMesh(!g.focusScene && !g.partial);
    for (const it of g.items) {
      const source = this.doorCutSources.get(it);
      if (source && it.positions === source.cut) {
        it.positions = source.positions;
        it.wallVertices = source.wallVertices;
        it.edges = undefined;
      }
      this.doorCutSources.delete(it);
    }
    this.applyShell(g);
    // План нарисован до оболочки (крыши ещё считались) — периметр и плита по следам; теперь — по сечению
    if (this.level && g === this.groups.get(FOCUS_GROUP) && this.indoorObj && !this.planBySection && g.shellOf) { this.applyLevel(); return; }
    if (this.level && g === this.groups.get(FOCUS_GROUP)) {
      const levels = [{ windows:this.level.windows??[], items: this.level.items, doors: this.previewDoors(this.level.doors ?? []), cuts:this.level.doorCuts??[], z: this.level.floor, cut: this.level.cut },
        ...(this.level.below ?? []).map(b => ({ windows:b.windows??[], items: b.items, doors: b.doors ?? [], cuts:b.doorCuts??[], z: b.items[0]?.z ?? b.doorModels?.[0]?.z, cut: b.cut }))];
      const knownDoors = [...this.doors, ...(this.level.below ?? []).flatMap(b => b.doorModels ?? [])];
      const doors: {x:number;y:number;z:number;diameter?:number;width?:number;height?:number;outline?:Pt[]}[] = levels.flatMap(l => l.z === undefined ? [] : l.doors.map(at => {
        const [x, y] = g.toLocal(at); const door = knownDoors.find(d => Math.abs(d.z - l.z!) < 0.1 && Math.hypot(...g.toLocal(this.doorAt(d)).map((v, i) => v - [x, y][i])) < 0.01);
        return { x, y, z: l.z!, diameter: revolvingDoorDiameter(door?.tags), width:tagWidth(door?.tags??{}), height: doorHeight(door?.tags) };
      }).concat(l.cuts.map(c=>{const [x,y]=g.toLocal(c.at);return {x,y,z:l.z!,diameter:undefined,width:c.width,height:DOOR_HEIGHT};}))
        // Стеклянная стена во всю высоту у фасада — сквозь неё видно: стена оболочки за ней вырезается на высоту этажа
        .concat(l.z === undefined ? [] : l.items.filter(tallGlass).flatMap(it => it.polygons.flatMap(p => {
          const r = p.outer.map(g.toLocal);
          return r.slice(1).map((b, i) => { const a = r[i]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, z: l.z!, diameter: undefined, width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: Math.max(LEVEL_HEIGHT, l.cut - l.z!) + 0.2 }; });
        }))));
      for(const l of levels) for(const w of l.windows){
        const at=g.toLocal(w.at),outline=windowOutline(w.tags,w.size.width,w.size.height);
        doors.push({x:at[0],y:at[1],z:w.z+w.size.breast,width:w.size.width,height:w.size.height,outline});
        if(w.polygon){
          const rear=w.polygon.slice(2,4).map(g.toLocal);
          doors.push({x:(rear[0][0]+rear[1][0])/2,y:(rear[0][1]+rear[1][1])/2,z:w.z+w.size.breast,width:w.size.width,height:w.size.height,outline});
        }
      }
      const escalators = (this.level.escalators ?? []).map(e => ({ ...e, line: e.line.map(g.toLocal), outline: e.outline?.map(g.toLocal) }));
      const escalatorSignature = JSON.stringify(escalators);
      for (const it of g.items) {
        if (g.hidden.has(it.feature.key) || strokeOnly(g, it) || !it.wallVertices) continue;
        // Кеш части зависит только от проёмов, которые могут пересечь её объём.
        // Сдвиг одной двери не должен инвалидировать все остальные части здания.
        const nearbyDoors = doors.filter(d => {
          const pad = (d.diameter ?? d.width ?? DOOR_WIDTH) / 2 + DOOR_SNAP;
          return d.x + pad >= it.box.min.x && d.x - pad <= it.box.max.x
            && d.y + pad >= it.box.min.y && d.y - pad <= it.box.max.y
            && d.z < it.box.max.z && d.z + (d.height ?? DOOR_HEIGHT) > it.box.min.z;
        });
        if (!nearbyDoors.length && !escalators.length) continue;
        const doorSignature = nearbyDoors.map(d => [d.x, d.y, d.z, d.diameter ?? '', d.width ?? '', d.height ?? '',JSON.stringify(d.outline??[])].join(',')).join(';') + escalatorSignature;
        const source = { positions: it.positions, wallVertices: it.wallVertices };
        let cache = this.doorCuts.get(it);
        if (!cache || cache.source !== source.positions || cache.wallVertices !== source.wallVertices) {
          cache = { source: source.positions, wallVertices: source.wallVertices, entries: new Map() };
          this.doorCuts.set(it, cache);
        }
        let result = cache.entries.get(doorSignature);
        if (!result) {
          const walls = cutEscalatorOpenings(cutDoorOpenings(source.positions.subarray(0, source.wallVertices * 3), nearbyDoors, DOOR_WIDTH, DOOR_HEIGHT, DOOR_SNAP), escalators);
          if (walls.length === source.wallVertices * 3 && walls.every((v, i) => v === source.positions[i])) result = source;
          else {
            const cut = new Float32Array(walls.length + source.positions.length - source.wallVertices * 3);
            cut.set(walls); cut.set(source.positions.subarray(source.wallVertices * 3), walls.length);
            result = { positions: cut, wallVertices: walls.length / 3 };
          }
          if (cache.entries.size >= 3) cache.entries.delete(cache.entries.keys().next().value!);
          cache.entries.set(doorSignature, result);
        }
        if (result.positions === source.positions) continue;
        this.doorCutSources.set(it, { ...source, cut: result.positions });
        it.positions = result.positions; it.wallVertices = result.wallVertices;
        it.edges = undefined;
      }
    }
    let total = 0;
    for (const it of g.items) { it.start = total; total += it.positions.length / 3; }
    this.hideCoveredWalls(g);
    const positions = new Float32Array(total * 3);
    // Скрытые остаются нулями — вырожденные треугольники не видны. Контуры под частями в просмотре — тоже:
    // их рисует обводка, а выбор кликом идёт по треугольникам здания (pickHit), так что выделить можно
    for (const it of g.items) {
      if (g.hidden.has(it.feature.key) || strokeOnly(g, it)) continue;
      positions.set(it.positions, it.start * 3);
      if (it.coveredRoofWalls?.src === it.positions) for (const v of it.coveredRoofWalls.hidden) {
        positions.fill(0, (it.start + v) * 3, (it.start + v + 3) * 3);
      }
      if (this.openRoofInPlan(g, it)) positions.fill(0, (it.start + it.wallVertices) * 3,
        (it.start + it.positions.length / 3 - it.floorVertices) * 3);
      // Стеклянные диапазоны — в отдельный буфер, в общем остаются нулями
      for (const [a, b] of glassRanges(it)) positions.fill(0, (it.start + a) * 3, (it.start + b) * 3);
    }
    // The floor plan supplies the floor here. Flat parts and structural slabs
    // at the same elevation otherwise fight with its coloured room surfaces.
    // Only change the render buffer: source geometry remains available for picking
    // and is restored automatically when leaving the floor plan.
    if (this.level && g === this.groups.get(FOCUS_GROUP)) {
      const floor = this.level.floor;
      // Плоская крыша части, кончающейся на этом этаже (переход под этажом), где плана нет, остаётся: заменить её нечем
      const roofs = g.items.filter((it) => !g.hidden.has(it.feature.key) && !strokeOnly(g, it)
        && Math.abs(computeHeights(it.tags).top - floor) < 0.1 && !this.planCovers(it)).map((it) => ({ at: it.start * 3, kept: positions.slice(it.start * 3, (it.start + it.positions.length / 3) * 3) }));
      for (let i = 0; i + 8 < positions.length; i += 9) {
        const z = positions[i + 2];
        if (Math.abs(z - floor) < 0.1 && Math.abs(positions[i + 5] - z) < 1e-5
          && Math.abs(positions[i + 8] - z) < 1e-5) positions.fill(0, i, i + 9);
      }
      for (const r of roofs) positions.set(r.kept, r.at);
    }
    timed('геометрия: пустоты', () => this.cutVoids(g, positions));
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(total * 3), 3));
    // Стёкла сгенерированных окон — с рамкой своего здания: дальше PANE_FAR_M от камеры их не рисуем
    const paneBox = new Float32Array(total * 4);
    for (const it of g.items) {
      const gen = it.genPaneVertices ?? 0;
      if (!gen) continue;
      const from = it.start + it.positions.length / 3 - (it.paneVertices ?? 0);
      fillPaneBox(paneBox, from, from + gen, it.box);
    }
    geom.setAttribute('paneBox', new THREE.BufferAttribute(paneBox, 4));
    this.updateGroundAO(g, geom);
    geom.computeVertexNormals(); // без индексов — нормаль на треугольник
    // Плоские контуры — своей группой отрисовки (подряд идущие — одним диапазоном)
    let run: { start: number; thin: boolean } | undefined;
    for (const it of g.items) {
      const thin = thinItem(it), n = it.positions.length / 3;
      if (!n) continue;
      if (run && run.thin === thin) continue;
      if (run) geom.addGroup(run.start, it.start - run.start, run.thin ? 1 : 0);
      run = { start: it.start, thin };
    }
    if (run) geom.addGroup(run.start, total - run.start, run.thin ? 1 : 0);
    g.mesh = new THREE.Mesh(geom, [MATERIAL, THIN_MATERIAL]);
    g.mesh.frustumCulled = false; // своя матрица проекции — штатный culling не годится
    paneEyeHook(g.mesh, g.silhouetteEye);
    this.bindSunShadow(g.mesh, g);
    g.scene.add(g.mesh);
    timed('геометрия: стекло', () => this.rebuildGlass(g));
    buildPassageRails(g);
    this.applyEntrances(g);
    this.paintGroup(g);
    timed('геометрия: рёбра', () => this.applyEdges(g));
    if (g === this.groups.get(FOCUS_GROUP)) { this.attachUnderground(); this.syncShellShown(); if (this.contextBoxes.length) this.applyContextBoxes(); }
    this.applyStrokes(g);
  }

  /** Стекло пересобирается отдельно: набор непрозрачных indoor-стен меняется при выборе этажа. */
  private rebuildGlass(g: MeshGroup) {
    if (g.glass) {
      g.scene.remove(g.glass);
      g.glass.geometry.dispose();
      g.glass = undefined;
    }
    this.hideCoveredWalls(g);
    const indoor = g === this.groups.get(FOCUS_GROUP) && this.level ? this.indoorGlassBlockers : [];
    let glassTotal = 0;
    for (const it of g.items) {
      it.glassStart = -1;
      it.glassPlanTrim = undefined;
      if (g.hidden.has(it.feature.key) || strokeOnly(g, it)) continue;
      if (indoor.length && glassEnabled && it.glassWalls && it.wallVertices) {
        const walls = it.glassTrim?.src === it.positions ? it.glassTrim.walls : it.positions.subarray(0, it.wallVertices * 3);
        it.glassPlanTrim = { src: it.positions, walls: new Float32Array(trimCoplanarWalls(walls, indoor)) };
      }
      it.glassStart = glassTotal;
      for (const src of glassParts(it)) glassTotal += src.length / 3;
    }
    if (glassTotal) {
      const gp = new Float32Array(glassTotal * 3);
      for (const it of g.items) {
        if (g.hidden.has(it.feature.key) || strokeOnly(g, it)) continue;
        let o = it.glassStart;
        for (const src of glassParts(it)) { gp.set(src, o * 3); o += src.length / 3; }
      }
      this.cutVoids(g, gp);
      const gg = new THREE.BufferGeometry();
      gg.setAttribute('position', new THREE.BufferAttribute(gp, 3));
      gg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(glassTotal * 3), 3));
      gg.computeVertexNormals();
      g.glass = new THREE.Mesh(gg, GLASS_MATERIAL);
      g.glass.frustumCulled = false;
      g.glass.renderOrder = 1; // после непрозрачного
      g.scene.add(g.glass);
    }
  }

  /**
   * Режим этажей: здание рисуется оболочкой — грани частей, спрятанные внутри соседних частей (общие стены,
   * крыша подиума внутри башни), вырезаны, чтобы на срезе этажа не торчали стенки «кубиков». Вне этажей —
   * исходные треугольники (правка частей работает с ними).
   */
  private applyShell(g: MeshGroup) {
    const on = !!this.level && g === this.groups.get(FOCUS_GROUP);
    if (!on) {
      if (!g.shellOf) return;
      for (const it of g.items) {
        if (!it.full) continue;
        it.positions = it.full.positions;
        it.wallVertices = it.full.wallVertices;
        it.full = undefined;
        if (it.edges) it.edges = itemEdges(it);
      }
      g.shellOf = undefined;
      g.shellCache = undefined;
      g.lift = undefined;
      return;
    }
    const bases = g.items.map((it) => it.full?.positions ?? it.positions);
    // Скрытые, голые контуры и стекло меняют, что чем закрыто
    // На срезе этажа стекло соседа закрывает стену, как непрозрачная: граница частей внутри здания
    // (стена высокой части за стеклянной пристройкой) иначе прошла бы поперёк помещений
    const glassShell = glassEnabled && !this.level;
    const hidden = `${[...g.hidden].sort().join(',')}|${[...g.shellKeep].sort().join(',')}|${[...g.flat].sort().join(',')}|${glassShell}|${g.items.filter(it => this.openRoofInPlan(g, it)).map(it => it.feature.key).join(',')}`;
    if (g.shellOf && g.shellOf.hidden === hidden && g.shellOf.bases.length === bases.length && g.shellOf.bases.every((b, i) => b === bases[i])) return;
    // Крыши ещё считаются в воркере — оболочку посчитаем, когда придёт последняя (иначе пересчёт на каждую порцию)
    if (g.items.some((it) => it.pending && !g.hidden.has(it.feature.key))) return;
    // Кеш по частям: крыши приходят из воркера по одной — пересчитываются только изменившаяся часть и её соседи
    if (g.shellCache?.sig !== hidden) {
      const caches = g.shellCaches ??= new Map();
      g.shellCache = caches.get(hidden) ?? { sig: hidden, lifted: new Map(), solids: new Map(), trimmed: new Map() };
      caches.delete(hidden);
      caches.set(hidden, g.shellCache);
      while (caches.size > SHELL_CACHES) caches.delete(caches.keys().next().value!);
    }
    const cache = g.shellCache!;
    let done = 0, incomplete = false;
    timed('этажи: оболочка здания', () => {
      // Висящие части (забытый min_height) — без столба от земли до низа охватывающей части
      const feats = g.items.filter((it) => !g.hidden.has(it.feature.key)).map((it) => it.feature);
      const fl = cache.floating;
      if (!fl || fl.feats.length !== feats.length || fl.feats.some((f, i) => f !== feats[i])) {
        const floating = timed('этажи: оболочка: висящие части', () => floatingParts(feats));
        cache.floating = { feats, lift: new Map([...floating].map(([k, f]) => [k, f.lift])) };
      }
      g.lift = cache.floating!.lift;
      const base = new Map<Item, { positions: Float32Array; wallVertices: number }>();
      for (const it of g.items) {
        it.full ??= { positions: it.positions, wallVertices: it.wallVertices };
        const full = it.full;
        const lift = g.lift.get(it.feature.key);
        if (lift === undefined) { base.set(it, full); continue; }
        const hit = cache.lifted.get(it);
        if (hit && hit.src === full.positions && hit.lift === lift) { base.set(it, hit.out); continue; }
        const end = full.positions.length / 3 - it.floorVertices;
        const walls = clipAbove(full.positions, 0, full.wallVertices, lift), roof = clipAbove(full.positions, full.wallVertices, end, lift);
        const slabs = full.positions.slice(end * 3);
        // Плиты под низом — вырожденными: число вершин плит (floorVertices) не меняется
        for (let i = 0; i + 8 < slabs.length; i += 9) if (slabs[i + 2] < lift - 1e-3) slabs.fill(0, i, i + 9);
        const pos = new Float32Array(walls.length + roof.length + slabs.length);
        pos.set(walls, 0);
        pos.set(roof, walls.length);
        pos.set(slabs, walls.length + roof.length);
        const out = { positions: pos, wallVertices: walls.length / 3 };
        cache.lifted.set(it, { src: full.positions, lift, out });
        base.set(it, out);
      }
      const solids = new Map<Item, PreparedSolid>();
      const tSolids = performance.now();
      for (const it of g.items) {
        const full = base.get(it)!;
        if (!shellSolid(g, it, full.positions)) continue;
        const hit = cache.solids.get(it);
        if (hit && hit.base === full.positions) { solids.set(it, hit.solid); continue; }
        const h = computeHeights(it.tags);
        const end = full.positions.length / 3 - it.floorVertices;
        const solid = prepareSolid({
          polys: (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) })),
          min: g.lift.get(it.feature.key) ?? h.min,
          // Неподдерживаемая крыша — стены до самого верха
          wallTop: it.roofApproximated ? h.top : h.wallTop,
          roof: full.positions.subarray(full.wallVertices * 3, end * 3),
          glassWalls: glassShell && it.glassWalls,
          glassRoof: glassShell && it.glassRoof,
          under: it.passage && { z: it.passage.z, polys: it.passage.lower },
        });
        cache.solids.set(it, { base: full.positions, solid });
        solids.set(it, solid);
        cache.solidsGen = (cache.solidsGen ?? 0) + 1;
      }
      // Набор объёмов мог и сократиться (часть заменили) — тоже другое поколение
      if (cache.solidsCount !== solids.size) cache.solidsGen = (cache.solidsGen ?? 0) + 1;
      cache.solidsCount = solids.size;
      const gen = cache.solidsGen ?? 0;
      const depsMemo = cache.deps ??= new WeakMap();
      recordMs('этажи: оболочка: объёмы частей', performance.now() - tSolids, `${solids.size}`);
      let tTrim = 0, tEdges = 0, tDeps = 0;
      // Бюджет — на обрезку граней: остальное выше кешируется по частям и в следующих порциях почти бесплатно
      const deadline = performance.now() + SHELL_BUDGET_MS;
      // Кандидаты в соседи — один раз: openRoofInPlan на каждую пару (сотни частей собора) — десятки секунд
      const neighbours = [...solids].filter(([o]) => !this.openRoofInPlan(g, o));
      for (const it of g.items) {
        const full = base.get(it)!;
        if (g.hidden.has(it.feature.key) || strokeOnly(g, it)) {
          it.positions = full.positions;
          it.wallVertices = full.wallVertices;
          if (it.edges) it.edges = itemEdges(it);
          continue;
        }
        // Соседи — объёмы, чей прямоугольник в плане задевает часть
        const boxes = cache.boxes ??= new WeakMap();
        const b = boxes.get(full.positions) ?? boxes.set(full.positions, positionsBox(full.positions)).get(full.positions)!;
        const t0 = performance.now();
        const memo = depsMemo.get(it);
        const deps = memo && memo.base === full.positions && memo.gen === gen ? memo.deps
          : neighbours.filter(([o, sd]) => o !== it && sd.box[0] <= b[2] + 0.1 && sd.box[2] >= b[0] - 0.1 && sd.box[1] <= b[3] + 0.1 && sd.box[3] >= b[1] - 0.1).map(([, sd]) => sd);
        if (deps !== memo?.deps) depsMemo.set(it, { base: full.positions, gen, deps });
        tDeps += performance.now() - t0;
        const hit = cache.trimmed.get(it);
        if (hit && hit.base === full.positions && (hit.deps === deps || (hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])))) {
          if (it.positions !== hit.positions) {
            it.positions = hit.positions;
            it.wallVertices = hit.wallVertices;
            if (it.edges) it.edges = itemEdges(it);
          }
          continue;
        }
        if (!deps.length) {
          it.positions = full.positions;
          it.wallVertices = full.wallVertices;
        } else if (trimWorkersAvailable()) {
          // В воркер: пока считается — исходные грани; результат ляжет в кеш, и оболочка соберётся заново
          incomplete = true;
          this.queueTrim(g, cache, it, full, deps);
          if (it.positions === full.positions) continue;
          it.positions = full.positions;
          it.wallVertices = full.wallVertices;
          if (it.edges) it.edges = itemEdges(it);
          continue;
        } else if (done > 0 && performance.now() > deadline) {
          // Время порции вышло — пока как есть, досчитает продолжение (continueShell); рёбра — только если сменились грани
          incomplete = true;
          if (it.positions === full.positions) continue;
          it.positions = full.positions;
          it.wallVertices = full.wallVertices;
        } else {
          const t1 = performance.now();
          // Часть — целиком: прерванная на середине не кешируется, и крупная (дольше порции) не досчиталась бы никогда
          const r = composeTrim(full, it.floorVertices, trimSync(this.trimJob(g, it, full, []), deps));
          it.positions = r.positions;
          it.wallVertices = r.wallVertices;
          done++;
          tTrim += performance.now() - t1;
        }
        cache.trimmed.set(it, { base: full.positions, deps, positions: it.positions, wallVertices: it.wallVertices });
        const t2 = performance.now();
        if (it.edges) it.edges = itemEdges(it);
        tEdges += performance.now() - t2;
      }
      recordMs('этажи: оболочка: соседи', tDeps);
      recordMs('этажи: оболочка: обрезка граней', tTrim);
      recordMs('этажи: оболочка: рёбра', tEdges);
      // Заменённые части (пришла крыша, правка) — из кеша вон
      const live = new Set(g.items);
      for (const m of [cache.lifted, cache.solids, cache.trimmed] as Map<Item, unknown>[]) for (const k of m.keys()) if (!live.has(k)) m.delete(k);
    }, () => `${g.items.length} объектов, пересчитано ${done}${incomplete ? ', остальное — в фоне' : ''}`);
    // Не досчитано — оболочку не запоминаем: следующий вызов продолжит с кеша по частям
    if (incomplete) { this.continueShell(g); return; }
    g.shellOf = { bases: g.items.map((it) => it.full!.positions), hidden };
  }

  /** Задание обрезки части: её грани, след в метрах сцены и соседи. */
  private trimJob(g: MeshGroup, it: Item, full: { positions: Float32Array; wallVertices: number }, deps: PreparedSolid[]): TrimJob {
    const polys = (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) }));
    return { positions: full.positions, wallVertices: full.wallVertices, floorVertices: it.floorVertices, polys,
      glassWalls: glassEnabled && !!it.glassWalls, glassRoof: glassEnabled && !!it.glassRoof, thin: thinItem(it), deps };
  }

  /** Части в воркерах обрезки: не отправлять ту же (с теми же гранями и соседями) повторно. */
  private trimQueued = new WeakMap<Item, { base: Float32Array; deps: PreparedSolid[] }>();
  private trimPending = 0;

  private queueTrim(g: MeshGroup, cache: NonNullable<MeshGroup['shellCache']>, it: Item, full: { positions: Float32Array; wallVertices: number }, deps: PreparedSolid[]) {
    const q = this.trimQueued.get(it);
    if (q && q.base === full.positions && q.deps === deps) return;
    this.trimQueued.set(it, { base: full.positions, deps });
    this.trimPending++;
    const done = () => {
      if (this.trimQueued.get(it)?.deps === deps) this.trimQueued.delete(it);
      if (--this.trimPending === 0 && this.shellContinuing === g) requestAnimationFrame(() => this.continueShell(g, true));
    };
    trimInWorker(this.trimJob(g, it, full, deps)).then((r) => {
      // Часть могли заменить, пока считалось: applyShell сверяет грани и соседей записи, устаревшая не подойдёт
      const t = composeTrim(full, it.floorVertices, r);
      cache.trimmed.set(it, { base: full.positions, deps, positions: t.positions, wallVertices: t.wallVertices });
    }, (err) => console.warn('[levels] обрезка граней в воркере', it.feature.key, err)).finally(done);
  }

  /**
   * Досчитать оболочку и один раз пересобрать геометрию, когда готова: с воркерами — когда придут все результаты
   * (resume), без них — порциями по SHELL_BUDGET_MS за кадр.
   */
  private shellContinuing?: MeshGroup;
  private continueShell(g: MeshGroup, resume = false) {
    if (resume) { if (this.shellContinuing !== g) return; this.shellContinuing = undefined; }
    if (this.shellContinuing === g) return;
    // Ждём воркеры: продолжим по последнему результату (queueTrim)
    if (this.trimPending > 0 && !resume) { this.shellContinuing = g; return; }
    this.shellContinuing = g;
    const step = () => {
      // Вышли из этажей или из режима здания — продолжать нечего (applyShell сам вернёт исходные грани)
      if (!this.level || g !== this.groups.get(FOCUS_GROUP)) { this.shellContinuing = undefined; return; }
      this.shellContinuing = undefined;
      this.applyShell(g);
      if (this.shellContinuing === g) return; // ещё не всё — applyShell запланировал следующую порцию
      if (g.shellOf) timed('этажи: оболочка готова, слияние', () => this.rebuildGeometry(g));
      this.map?.triggerRepaint();
    };
    this.shellContinuing = g;
    requestAnimationFrame(() => { if (this.shellContinuing === g) step(); });
  }

  /**
   * Стеклянные стены, совпадающие с непрозрачной соседней частью того же слоя (стеклянная пристройка к стене),
   * — вырезаются (glassTrim): две грани в одной плоскости дают рябь. Общая стена двух стеклянных частей остаётся
   * у одной из них (с меньшим ключом). Полностью закрытые непрозрачные фронтоны стеклянных крыш
   * тоже исключаются из отрисовки. Кровельные объёмы проверяем и в режиме этажей: applyShell их не учитывает.
   */
  private hideCoveredWalls(g: MeshGroup) {
    const targets = g.items.filter((it) => glassEnabled && (it.glassWalls || it.glassRoof) && it.wallVertices && !g.hidden.has(it.feature.key) && !strokeOnly(g, it));
    for (const it of g.items) if (!targets.includes(it)) { it.glassTrim = undefined; it.coveredRoofWalls = undefined; }
    if (!targets.length) return;
    let others: { it: Item; box: [number, number, number, number]; solid?: PreparedSolid }[] | undefined;
    for (const it of targets) {
      others ??= g.items.filter((o) => shellSolid(g, o) || (isRoofPart(o.tags) && !thinItem(o)
        && !g.hidden.has(o.feature.key) && !strokeOnly(g, o))).map((o) => ({ it: o, box: positionsBox(o.positions) }));
      const b = positionsBox(it.positions.subarray(0, it.wallVertices * 3));
      const key = it.feature.key;
      const near = others.filter((o) => (!(glassEnabled && o.it.glassWalls) || (it.glassWalls && o.it.feature.key < key)) && o.it !== it && o.box[0] <= b[2] + 0.1 && o.box[2] >= b[0] - 0.1 && o.box[1] <= b[3] + 0.1 && o.box[3] >= b[1] - 0.1);
      const refs = near.map((o) => o.it.positions);
      const cached = it.glassWalls ? it.glassTrim : it.coveredRoofWalls;
      if (cached?.src === it.positions && cached.deps.length === refs.length && cached.deps.every((p, i) => p === refs[i])) continue;
      const deps = near.map((o) => {
        if (!o.solid) {
          const h = computeHeights(o.it.tags);
          const n = o.it.positions.length / 3;
          o.solid = prepareSolid({
            polys: (g.renderFootprints.get(o.it.feature.key) ?? o.it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) })),
            min: g.lift?.get(o.it.feature.key) ?? h.min, wallTop: o.it.roofApproximated ? h.top : h.wallTop,
            roof: o.it.positions.subarray(o.it.wallVertices * 3, (n - o.it.floorVertices) * 3),
            glassWalls: glassEnabled && o.it.glassWalls, glassRoof: glassEnabled && o.it.glassRoof,
            under: o.it.passage && { z: o.it.passage.z, polys: o.it.passage.lower },
          });
        }
        return o.solid;
      });
      if (!it.glassWalls) {
        // A glass roof also exposes opaque gables coincident with an adjacent
        // facade. Omit completely buried triangles from the render buffer;
        // keep the original part intact for picking and geometry editing.
        const hidden: number[] = [];
        if (deps.length) {
          const polys = (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map(p => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map(r => r.map(g.toLocal)) }));
          for (let v = 0; v < it.wallVertices; v += 3) {
            if (!trimTriangles(it.positions, v, v + 3, polys, false, deps).length) hidden.push(v);
          }
        }
        it.glassTrim = undefined;
        it.coveredRoofWalls = { src: it.positions, deps: refs, hidden };
        continue;
      }
      it.coveredRoofWalls = undefined;
      let walls = it.positions.subarray(0, it.wallVertices * 3);
      if (deps.length) {
        const polys = (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) }));
        walls = new Float32Array(trimTriangles(it.positions, 0, it.wallVertices, polys, true, deps));
      }
      it.glassTrim = { src: it.positions, walls, deps: refs };
    }
  }

  /**
   * Второй свет: горизонтальные грани частей здания на высоте пола этажа (крыши нижних частей, перекрытия,
   * плиты стеклянных частей), попавшие в пустоту, — вырожденными: сквозь пустоту видно этажи ниже.
   */
  private cutVoids(g: MeshGroup, pos: Float32Array) {
    const lv = this.level;
    if (!lv?.voidCuts?.length || !lv.below?.length || g !== this.groups.get(FOCUS_GROUP)) return;
    for (const cut of lv.voidCuts) this.cutVoid(g, pos, cut.polygon, cut.zs);
  }

  private cutVoid(g: MeshGroup, pos: Float32Array, polygon: LonLat[][][], zs: number[]) {
    const rings = polygon.map((poly) => poly.map((r) => r.map(g.toLocal)));
    const inside = (x: number, y: number) => rings.some(([outer, ...holes]) => pointInLocalRing([x, y], outer) && !holes.some((h) => pointInLocalRing([x, y], h)));
    const near = (z: number) => zs.some((h) => Math.abs(z - h) <= VOID_FACE_DZ);
    // Габарит пустоты: треугольники в стороне от неё — без точных проверок
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const poly of rings) for (const [x, y] of poly[0] ?? []) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    for (let i = 0; i + 8 < pos.length; i += 9) {
      const z0 = pos[i + 2], z1 = pos[i + 5], z2 = pos[i + 8];
      if (Math.abs(z0 - z1) > 1e-3 || Math.abs(z0 - z2) > 1e-3 || !near(z0)) continue;
      if (Math.max(pos[i], pos[i + 3], pos[i + 6]) < x0 || Math.min(pos[i], pos[i + 3], pos[i + 6]) > x1
        || Math.max(pos[i + 1], pos[i + 4], pos[i + 7]) < y0 || Math.min(pos[i + 1], pos[i + 4], pos[i + 7]) > y1) continue;
      // Любое пересечение с пустотой (центр длинного узкого треугольника бывает снаружи): снаружи пустоты
      // место грани закрывает плита перекрытия этажа
      const t: Pt[] = [[pos[i], pos[i + 1]], [pos[i + 3], pos[i + 4]], [pos[i + 6], pos[i + 7]]];
      const probes: Pt[] = [...t, [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3],
        ...t.map((p, k): Pt => [(p[0] + t[(k + 1) % 3][0]) / 2, (p[1] + t[(k + 1) % 3][1]) / 2])];
      const hit = probes.some(([x, y]) => inside(x, y))
        || rings.some((poly) => poly.some((r) => r.some((q) => pointInLocalRing(q, t))))
        || rings.some((poly) => poly.some((r) => r.some((q, k) => t.some((p, m) => segmentsCross(q, r[(k + 1) % r.length], p, t[(m + 1) % 3])))));
      if (hit) pos.fill(0, i, i + 9);
    }
  }

  /** Обводка контуров под частями: серая, у выделенного — цветом выделения. */
  private applyStrokes(g: MeshGroup) {
    g.disposeStrokes();
    const lines: number[] = [], colors: number[] = [];
    const focusGroup = g === this.groups.get(FOCUS_GROUP);
    // Выделенный плоский след в режиме здания: тонкую линию трудно разглядеть — толще и с заливкой
    const fat: number[] = [], fill: number[] = [];
    for (const it of g.items) {
      // Голый контур отношения в просмотре не рисуется объёмом — только тонкой обводкой
      const bare = !focusGroup && this.viewHidden.has(it.feature.key);
      if (!bare && (!(strokeOnly(g, it) || thinItem(it)) || g.hidden.has(it.feature.key))) continue;
      // Оболочка этажей: плоский объект целиком внутри соседних частей (навес в объёме подиума) — без обводки
      if (!strokeOnly(g, it) && it.full?.positions.length && !it.positions.length) continue;
      const c = this.selected.has(it.feature.key) || this.hovered === it.feature.key ? STROKE_SELECTED : STROKE_COLOUR;
      const z = bare || it.box.isEmpty() ? g.footprint : it.box.max.z;
      const selected = focusGroup && strokeOnly(g, it) && this.selected.has(it.feature.key);
      const itemLines: number[] = [];
      for (const p of it.feature.polygons) {
        // Части определяют видимые дворы. После отдельной правки части исходный
        // inner контура здания может отличаться: не рисуем его как «старое ребро»
        // на земле. При выборе самого контура показываем всю исходную геометрию.
        const rings = it.feature.hasParts && !this.selected.has(it.feature.key) ? [p.outer] : [p.outer, ...p.inners];
        for (const ring of rings) {
          const pts = ring.map(g.toLocal);
          for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            (selected ? fat : itemLines).push(a[0], a[1], z, b[0], b[1], z);
          }
        }
        if (selected) fill.push(...bottomTriangles([{ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) }], z));
      }
      // Плоские кровли имеют отдельную обводку (включая inner): она тоже может быть
      // внутренним швом, если отверстие заполнено верхней гранью соседней части.
      const filtered = this.graphics.partSeams && (!focusGroup || !!this.level) && !bare
        ? dropCoveredFlatEdges(it, g.items.filter(other => other !== it && !g.hidden.has(other.feature.key) && !strokeOnly(g, other)), new Float32Array(itemLines))
        : itemLines;
      for (let i = 0; i < filtered.length; i += 6) {
        lines.push(filtered[i], filtered[i + 1], filtered[i + 2], filtered[i + 3], filtered[i + 4], filtered[i + 5]);
        colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
    if (fat.length) {
      const canvas = this.map!.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      const geo = new LineSegmentsGeometry();
      geo.setPositions(fat);
      const mat = new LineMaterial({ color: STROKE_SELECTED.getHex(), linewidth: SELECTED_STROKE_PX * dpr });
      mat.resolution.set(canvas.width, canvas.height);
      const line = new LineSegments2(geo, mat);
      line.frustumCulled = false;
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.Float32BufferAttribute(fill, 3));
      const mesh = new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ color: STROKE_SELECTED, transparent: true, opacity: SELECTED_FILL_OPACITY,
        side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
      mesh.frustumCulled = false;
      // Закрытая объёмами часть — пунктиром сквозь них, как скрытые рёбра выделенной части
      const hg = new THREE.BufferGeometry();
      hg.setAttribute('position', new THREE.Float32BufferAttribute(fat, 3));
      const hidden = new THREE.LineSegments(hg, HIDDEN_EDGE_MATERIAL.clone());
      hidden.computeLineDistances();
      hidden.frustumCulled = false;
      hidden.renderOrder = 999; // после зданий: глубина уже записана
      g.strokeSelected = [line, mesh, hidden];
      g.scene.add(line, mesh, hidden);
    }
    if (!lines.length) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.strokes = new THREE.LineSegments(geom, STROKE_MATERIAL);
    g.strokes.frustumCulled = false;
    g.scene.add(g.strokes);
  }

  /**
   * Контуры рёбер: считаются по зданиям и кешируются на них (EdgesGeometry на весь тайл — ~150 мс,
   * а тайл пересобирается при каждой порции крыш), при слиянии только склеиваются.
   */
  private applyEdges(g: MeshGroup, exclude?: Set<string>) {
    g.disposeEdges();
    this.applyIssueEdges(g);
    // Пересборка тайла: рёбра выделенного — по новым треугольникам (в режиме здания ими ведают его правки)
    if (g !== this.groups.get(FOCUS_GROUP)) this.updateSelEdges(g);
    if (!this.graphics.edges || !g.mesh) return;
    const edgeItems = g.items.filter((it) => !exclude?.has(it.feature.key) && !g.hidden.has(it.feature.key) && !strokeOnly(g, it));
    // In building edit mode, coplanar boundaries identify separately editable parts.
    const hidePartSeams = !!this.graphics.partSeams && (g !== this.groups.get(FOCUS_GROUP) || !!this.level);
    g.edges = edgeLines(edgeItems, EDGE_MATERIAL, hidePartSeams);
    paneEyeHook(g.edges, g.silhouetteEye);
    if (this.level && g === this.groups.get(FOCUS_GROUP)) g.edges.visible = false;
    const silhouettes = silhouetteLines(edgeItems, EDGE_MATERIAL, g.silhouetteEye, hidePartSeams);
    if (silhouettes) g.edges.add(silhouettes);
    if (this.level && g === this.groups.get(FOCUS_GROUP)) {
      const positions = g.edges.geometry.getAttribute('position').array as Float32Array;
      const corners: Pt[]=[];
      // Classify corners on the merged exterior, not on each part: a corner
      // of two adjoining boxes can be a straight facade seam in the building.
      const section=this.sectionAt(g,this.level.floor+0.1);
      const rings=section?.flatMap(p=>p.map(r=>r.slice(0,-1) as Pt[])) ?? [];
      for(const ring of rings)for(let i=0;i<ring.length;i++){
        const a=ring[(i+ring.length-1)%ring.length],b=ring[i],c=ring[(i+1)%ring.length];
        const ux=b[0]-a[0],uy=b[1]-a[1],vx=c[0]-b[0],vy=c[1]-b[1];
        if(Math.abs(ux*vy-uy*vx)>Math.hypot(ux,uy)*Math.hypot(vx,vy)*Math.sin(5*Math.PI/180))corners.push(b);
      }
      // Откос проёма в фасаде — и ребро оболочки, и толстая линия плана: оставляем только толстую
      const trimmed = dropCoveredSegments(trimIndoorBuildingEdges(positions, this.indoorEdgeOccluders, corners), this.indoorStrokes);
      g.edges.geometry.setAttribute('position', new THREE.BufferAttribute(trimmed, 3));
      g.edges.geometry.deleteAttribute('paneBox');
    }
    g.scene.add(g.edges);
    if (this.wireframe && g === this.groups.get(FOCUS_GROUP)) {
      const positions=wireframeEdges([g.edges,...(this.indoorObj?[this.indoorObj]:[])],this.level?.floor);
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
      const material=new THREE.LineDashedMaterial({color:0x555555,dashSize:.25,gapSize:.15,depthFunc:THREE.GreaterDepth,depthWrite:false,clippingPlanes:MATERIAL.clippingPlanes});
      const hidden=new THREE.LineSegments(geometry,material);hidden.computeLineDistances();hidden.renderOrder=998;hidden.frustumCulled=false;
      const shown=g.edges.children[0] as THREE.LineSegments|undefined;
      if(shown){const back=new THREE.LineSegments(shown.geometry,silhouetteMaterial(material,g.silhouetteEye));back.computeLineDistances();back.renderOrder=998;back.frustumCulled=false;back.userData.silhouette=true;hidden.add(back);}
      g.wireHidden=hidden;g.scene.add(hidden);
    }
  }

  private issueLevels = new Map<string, 'error' | 'warning'>();
  /** Области проблем (непокрытый частями участок контура) — заливкой на земле. */
  private issueAreas: IssueArea[] = [];
  private issuePosts: IssuePosts[] = [];
  private issueFills = new WeakMap<MeshGroup, THREE.Mesh[]>();
  private issueEdges = new WeakMap<MeshGroup, LineSegments2[]>();

  /** Подсветить рёбрами объёмы с проблемами проверки (пусто — снять). */
  setIssueHighlight(levels: Map<string, 'error' | 'warning'>, areas: IssueArea[] = [], posts: IssuePosts[] = []) {
    this.issueLevels = levels;
    this.issueAreas = areas;
    this.issuePosts = posts;
    for (const g of this.sceneGroups()) this.applyIssueEdges(g);
    this.map?.triggerRepaint();
  }

  private linkedLines: LineSegments2[] = [];

  /**
   * Рёбра объектов сцены режима здания, которые текущая правка тянет за собой (соседи с общими узлами),
   * по их текущей (в т. ч. предварительной) геометрии; сквозь другие объекты — бледнее. Пусто — снять.
   */
  setLinked(keys: string[]) {
    for (const l of this.linkedLines) { l.geometry.dispose(); l.material.dispose(); l.parent?.remove(l); }
    this.linkedLines = [];
    const g = this.groups.get(FOCUS_GROUP);
    const items = g ? keys.map((k) => g.byKey.get(k)).filter((it): it is Item => !!it && !g.hidden.has(it.feature.key) && !!it.positions.length) : [];
    if (g && this.map && items.length) {
      const canvas = this.map.getCanvas();
      const dpr = canvas.width / Math.max(1, canvas.clientWidth);
      for (const it of items) it.edges ??= itemEdges(it);
      const pos = new Float32Array(items.reduce((n, it) => n + it.edges!.length, 0));
      let o = 0;
      for (const it of items) { pos.set(it.edges!, o); o += it.edges!.length; }
      for (const xray of [false, true]) {
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pos);
        const mat = new LineMaterial({ color: LINKED_COLOUR, linewidth: (xray ? ISSUE_XRAY_WIDTH_PX : ISSUE_WIDTH_PX) * dpr,
          transparent: xray, opacity: xray ? 0.35 : 1, depthTest: !xray, depthWrite: false });
        mat.resolution.set(canvas.width, canvas.height);
        const line = new LineSegments2(geo, mat);
        line.frustumCulled = false;
        line.renderOrder = 14 + (xray ? 1 : 0);
        g.scene.add(line);
        this.linkedLines.push(line);
      }
    }
    this.map?.triggerRepaint();
  }

  private fixLines: LineSegments2[] = [];
  private fixFrame = 0;

  /**
   * Превью автоисправления: каркас объекта сцены режима здания по исправленным тегам, по кругу перетекающий
   * из текущего вида в исправленный (min_height — объём отрывается от земли). Рёбра одной топологии
   * (меняются только высоты) — плавный морфинг, иначе — смена прозрачности. Без отличий в геометрии
   * и без аргумента — снять.
   */
  setFixPreview(f: Feature3D | undefined) {
    cancelAnimationFrame(this.fixFrame);
    for (const l of this.fixLines) { l.geometry.dispose(); l.material.dispose(); l.parent?.remove(l); }
    this.fixLines = [];
    const g = this.groups.get(FOCUS_GROUP);
    const cur = f && g?.byKey.get(f.key);
    if (!f || !g || !cur || !this.map || g.hidden.has(f.key) || !cur.positions.length) return void this.map?.triggerRepaint();
    const from = (cur.edges ??= itemEdges(cur));
    let to: Float32Array;
    try { to = itemEdges(buildItem(g, f)); } catch { return; }
    if (to.length === from.length && to.every((v, i) => Math.abs(v - from[i]) < 1e-3)) return;
    const canvas = this.map.getCanvas();
    const dpr = canvas.width / Math.max(1, canvas.clientWidth);
    const make = (pos: Float32Array, xray: boolean) => {
      const geo = new LineSegmentsGeometry();
      geo.setPositions(pos);
      const mat = new LineMaterial({ color: FIX_COLOUR, linewidth: (xray ? ISSUE_XRAY_WIDTH_PX : ISSUE_WIDTH_PX) * dpr,
        transparent: true, opacity: xray ? 0.45 : 1, depthTest: !xray, depthWrite: false });
      mat.resolution.set(canvas.width, canvas.height);
      const line = new LineSegments2(geo, mat);
      line.frustumCulled = false;
      line.renderOrder = 16 + (xray ? 1 : 0);
      g.scene.add(line);
      this.fixLines.push(line);
      return line;
    };
    // Морфинг: одна пара линий с перемешиваемыми вершинами; иначе — старый и новый каркас попеременно
    const matched = matchSegments(from, to);
    const src = matched?.[0] ?? from, dst = matched?.[1] ?? to;
    const mixed = matched ? new Float32Array(src) : undefined;
    const pairs = mixed ? [[make(mixed, false), make(mixed, true)]] : [[make(from, false), make(from, true)], [make(to, false), make(to, true)]];
    const period = FIX_HOLD_FROM + FIX_MORPH + FIX_HOLD_TO;
    const start = performance.now();
    const tick = (now: number) => {
      const t = (now - start) % period;
      const k = Math.min(1, Math.max(0, (t - FIX_HOLD_FROM) / FIX_MORPH));
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease-in-out
      if (mixed) {
        for (let i = 0; i < mixed.length; i++) mixed[i] = src[i] + (dst[i] - src[i]) * e;
        for (const l of pairs[0]) {
          const attr = l.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute;
          (attr.data.array as Float32Array).set(mixed);
          attr.data.needsUpdate = true;
          l.geometry.computeBoundingSphere();
        }
      } else {
        pairs.forEach((pair, n) => pair.forEach((l, x) => { l.material.opacity = (n ? e : 1 - e) * (x ? 0.45 : 1); }));
      }
      this.map?.triggerRepaint();
      this.fixFrame = requestAnimationFrame(tick);
    };
    this.fixFrame = requestAnimationFrame(tick);
  }

  private applyIssueEdges(g: MeshGroup) {
    for (const l of this.issueEdges.get(g) ?? []) { l.geometry.dispose(); l.material.dispose(); g.scene.remove(l); }
    this.issueEdges.delete(g);
    for (const m of this.issueFills.get(g) ?? []) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); g.scene.remove(m); }
    this.issueFills.delete(g);
    if ((!this.issueLevels.size && !this.issuePosts.length) || !this.map) return;
    const fills: THREE.Mesh[] = [];
    for (const a of this.issueAreas) {
      if (!g.byKey.has(a.key)) continue;
      const pos: number[] = [];
      const z = g.footprint + 0.05;
      for (const p of a.polygons) {
        const outer = p.outer.map((c) => new THREE.Vector2(...g.toLocal(c))), holes = p.inners.map((r) => r.map((c) => new THREE.Vector2(...g.toLocal(c))));
        const pts = [outer, ...holes].flat();
        for (const t of THREE.ShapeUtils.triangulateShape(outer, holes)) for (const i of t) pos.push(pts[i].x, pts[i].y, z);
      }
      if (!pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: ISSUE_COLOUR[a.level], transparent: true, opacity: 0.35,
        side: THREE.DoubleSide, depthWrite: false }));
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      g.scene.add(mesh);
      fills.push(mesh);
    }
    if (fills.length) this.issueFills.set(g, fills);
    const canvas = this.map.getCanvas();
    const dpr = canvas.width / Math.max(1, canvas.clientWidth);
    const out: LineSegments2[] = [];
    for (const level of ['warning', 'error'] as const) {
      // Объём — по рёбрам; скрытый или плоский контур (под частями, голый контур отношения) — по кольцам на земле
      const items = g.items.filter((it) => this.issueLevels.get(it.feature.key) === level);
      const segs = items.map((it) => (strokeOnly(g, it) || g.hidden.has(it.feature.key) || !it.positions.length ? ringSegments(g, it, g.footprint) : (it.edges ??= itemEdges(it))));
      // Вершины дрожания — вертикалями стены в них (рёбра, которые объём из-за них дал бы и которые мы скрываем)
      for (const post of this.issuePosts) {
        const it = g.byKey.get(post.key);
        if (post.level !== level || !it) continue;
        const h = computeHeights(it.tags), lo = g.lift?.get(it.feature.key) ?? h.min, hi = lo + h.wallTop - h.min;
        const v: number[] = [];
        for (const c of post.points) { const [x, y] = g.toLocal(c); v.push(x, y, lo, x, y, hi); }
        segs.push(new Float32Array(v));
      }
      if (!segs.some((e) => e.length)) continue;
      const pos = new Float32Array(segs.reduce((n, e) => n + e.length, 0));
      let o = 0;
      for (const e of segs) { pos.set(e, o); o += e.length; }
      const make = (width: number, xray: boolean) => {
        const geo = new LineSegmentsGeometry();
        geo.setPositions(pos);
        const mat = new LineMaterial({ color: ISSUE_COLOUR[level], linewidth: width * dpr, transparent: xray, opacity: xray ? 0.35 : 1,
          depthTest: !xray, depthWrite: false });
        mat.resolution.set(canvas.width, canvas.height);
        const line = new LineSegments2(geo, mat);
        line.frustumCulled = false;
        line.renderOrder = (level === 'error' ? 11 : 10) + (xray ? 2 : 0);
        return line;
      };
      const lines = make(ISSUE_WIDTH_PX, false), xray = make(ISSUE_XRAY_WIDTH_PX, true);
      g.scene.add(lines, xray);
      out.push(lines, xray);
    }
    this.issueEdges.set(g, out);
  }

  private updateGroundAO(g: MeshGroup, geom: THREE.BufferGeometry) {
    const positions = geom.getAttribute('position').array;
    const attr = geom.getAttribute('groundAO');
    const values = attr?.array ?? new Float32Array(positions.length / 3 * 2);
    const focusHeight = g.focusScene ? g.items.reduce((height, it) =>
      strokeOnly(g, it) ? height : Math.max(height, facadeWallHeight(it.feature)), 0) : undefined;
    const terrain = ground.on && !g.focusScene;
    for (const it of g.items) {
      const foot = it.lift ?? 0;
      const roofHeight = Math.max(0, it.top - foot);
      const facadeHeight = (focusHeight ?? it.feature.renderFacadeHeight) || facadeWallHeight(it.feature) || roofHeight;
      const roofFade = Math.max(0.5, roofHeight), facadeFade = Math.max(0.5, facadeHeight);
      const roofDepth = (1 - AO_MIN) * Math.min(1, roofHeight / AO_FULL_DEPTH_HEIGHT);
      const facadeDepth = (1 - AO_MIN) * Math.min(1, facadeHeight / AO_FULL_DEPTH_HEIGHT);
      const end = it.start + it.positions.length / 3;
      const wallEnd = it.start + it.wallVertices;
      const paneStart = end - (it.paneVertices ?? 0);
      for (let v = it.start; v < end; v++) {
        const facade = v < wallEnd || v >= paneStart;
        const base = facade && terrain ? g.groundAt(positions[v * 3], positions[v * 3 + 1]) : foot;
        values[v * 2] = (positions[v * 3 + 2] - base) / (facade ? facadeFade : roofFade);
        values[v * 2 + 1] = facade ? facadeDepth : roofDepth;
      }
    }
    if (attr) attr.needsUpdate = true;
    else geom.setAttribute('groundAO', new THREE.BufferAttribute(values, 2));
  }

  private paintGroup(g: MeshGroup) {
    for (const it of g.items) this.writeColors(g, it);
    const attr = g.mesh?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (attr) attr.needsUpdate = true;
    const glass = g.glass?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (glass) glass.needsUpdate = true;
  }

  private paintItem(g: MeshGroup, it: Item) {
    this.writeColors(g, it);
    const glassAttr = g.glass?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (glassAttr && glassRanges(it).length) glassAttr.needsUpdate = true;
    const attr = g.mesh?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr) return;
    // Диапазоны копятся до загрузки в GPU (three сам очищает их после неё):
    // при смене выделения старое и новое здание часто лежат в одной группе.
    attr.addUpdateRange(it.start * 3, it.positions.length);
    attr.needsUpdate = true;
  }

  /** Цвет стен, кровли, окон и выделения. */
  private writeColors(g: MeshGroup, it: Item) {
    const attr = g.mesh?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr) return;
    const colors = attr.array as Float32Array;
    const selected = this.selected.has(it.feature.key) || this.hovered === it.feature.key;
    const n = it.positions.length / 3;
    for (let v = 0; v < n; v++) {
      // Монохром — только цвета из тегов (monoWall/monoRoof); окна и плиты пола — свои цвета по умолчанию
      const wallC = this.monochrome ? it.monoWall : it.wall, roofC = this.monochrome ? it.monoRoof : it.roof;
      const base = selected ? HIGHLIGHT : v >= n - (it.paneVertices ?? 0) ? (this.graphics.windowFill === false ? wallC : WINDOW_PANE) : v < it.wallVertices ? wallC : v >= n - it.floorVertices ? FLOOR_SLAB : roofC;
      const o = (it.start + v) * 3;
      colors[o] = base.r;
      colors[o + 1] = base.g;
      colors[o + 2] = base.b;
    }
    // Стекло: свой цвет в обоих режимах (и без цветов), без затемнения у земли
    const glassAttr = g.glass?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!glassAttr || it.glassStart < 0) return;
    const gc = glassAttr.array as Float32Array;
    let o = it.glassStart * 3;
    glassRanges(it).forEach(([a], i) => {
      const src = glassParts(it)[i];
      const tint = glassWallRange(it, a) ? it.glassWallColour : it.glassRoofColour;
      // Цвет стекла из тегов в монохроме — светлое стекло; стекло по умолчанию — как есть
      const c = selected ? HIGHLIGHT : tint ? (this.monochrome ? GLASS_MONO : tint) : GLASS;
      for (let v = 0; v < src.length; v += 3, o += 3) { gc[o] = c.r; gc[o + 1] = c.g; gc[o + 2] = c.b; }
    });
  }
}

/** Рёбра нескольких объектов одним LineSegments. */
/** Обводки сгенерированных окон в рёбрах объекта: [начало, конец) во floats (за телом, перед окнами по тегам). */
function genPaneRange(it: Item): [number, number] {
  const e = it.edges!, all = it.paneLines?.length ?? 0, gen = it.genPaneLineFloats ?? 0;
  return [e.length - all, e.length - all + gen];
}

function edgeLines(items: Item[], material: THREE.LineBasicMaterial, seams = false, panes?: 'skipGen' | 'onlyGen'): THREE.LineSegments {
  for (const it of items) it.edges ??= itemEdges(it);
  const parts = panes ? items.map((it) => {
    const [a, b] = genPaneRange(it), e = it.edges!;
    if (panes === 'onlyGen') return e.subarray(a, b);
    if (a === b) return e;
    const out = new Float32Array(e.length - (b - a));
    out.set(e.subarray(0, a)); out.set(e.subarray(b), a);
    return out;
  }) : undefined;
  // Обычные рёбра: обводки сгенерированных окон — в конец, с отметкой pane (вдали их не рисуем)
  let gens: Float32Array[] = [];
  let body = parts;
  if (!body) {
    gens = items.map((it) => { const [a, b] = genPaneRange(it); return it.edges!.subarray(a, b); });
    const bare = items.map((it) => {
      const [a, b] = genPaneRange(it), e = it.edges!;
      if (a === b) return it;
      const out = new Float32Array(e.length - (b - a));
      out.set(e.subarray(0, a)); out.set(e.subarray(b), a);
      return { ...it, edges: out };
    });
    body = seams ? timed('рёбра: стыки частей', () => dropPartSeams(bare as (Item & { edges: Float32Array })[], EDGE_ANGLE, PLANAR_ROOF_EDGE_ANGLE), () => `${items.length} объектов`) : bare.map((it) => it.edges!);
  }
  const bodyLen = body.reduce((n, e) => n + e.length, 0);
  const lines = new Float32Array(bodyLen + gens.reduce((n, e) => n + e.length, 0));
  let o = 0;
  for (const e of [...body, ...gens]) { lines.set(e, o); o += e.length; }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(lines, 3));
  if (lines.length > bodyLen) {
    const paneBox = new Float32Array(lines.length / 3 * 4);
    let v = bodyLen / 3;
    items.forEach((it, i) => { const n = gens[i].length / 3; fillPaneBox(paneBox, v, v + n, it.box); v += n; });
    geom.setAttribute('paneBox', new THREE.BufferAttribute(paneBox, 4));
  }
  const out = new THREE.LineSegments(geom, material);
  out.frustumCulled = false;
  return out;
}

/**
 * Рёбра здания: изломы круче EDGE_ANGLE и границы. Стык стен с крышей — всегда: у шпилей и крутых
 * пирамид угол между стеной и скатом меньше порога, и без этого граница стен пропадает.
 */
/** Крыши с кривыми поверхностями (купол, луковица, бочка): их грани — аппроксимация, изломы не рисуем. */
const CURVED_ROOFS = new Set(['dome', 'onion', 'round', 'cone', 'conical', 'spherical', 'apse_gabled']);
const PLANAR_ROOF_EDGE_ANGLE = 6;
const WALL_ROOF_EDGE_ANGLE = 1;

/**
 * Пары рёбер «до» и «после» для морфинга превью исправления: порядок рёбер в двух сборках разный, поэтому
 * сопоставляем по плану — концы с теми же x, y (меняются только высоты), внутри одной проекции — по высоте
 * по порядку, концы ребра — снизу вверх. Не сопоставилось (изменилась форма) — undefined.
 */
function matchSegments(a: Float32Array, b: Float32Array): [Float32Array, Float32Array] | undefined {
  if (a.length !== b.length) return undefined;
  const group = (arr: Float32Array) => {
    const m = new Map<string, number[][]>();
    for (let i = 0; i < arr.length; i += 6) {
      let p = [arr[i], arr[i + 1], arr[i + 2]], q = [arr[i + 3], arr[i + 4], arr[i + 5]];
      const pk = `${p[0].toFixed(2)},${p[1].toFixed(2)}`, qk = `${q[0].toFixed(2)},${q[1].toFixed(2)}`;
      // Концы по порядку: в плане, а у вертикального ребра — снизу вверх
      if (pk > qk || (pk === qk && p[2] > q[2])) [p, q] = [q, p];
      const k = pk < qk ? pk + ';' + qk : qk + ';' + pk;
      (m.get(k) ?? m.set(k, []).get(k)!).push([...p, ...q]);
    }
    for (const list of m.values()) list.sort((x, y) => x[2] + x[5] - y[2] - y[5]);
    return m;
  };
  const ga = group(a), gb = group(b);
  const outA = new Float32Array(a.length), outB = new Float32Array(b.length);
  let o = 0;
  for (const [k, la] of ga) {
    const lb = gb.get(k);
    if (!lb || lb.length !== la.length) return undefined;
    for (let i = 0; i < la.length; i++) { outA.set(la[i], o); outB.set(lb[i], o); o += 6; }
  }
  return [outA, outB];
}

const silhouetteCache = new WeakMap<Float32Array, { wallVertices: number; roofEnd: number; edges: SilhouetteEdges }>();
/** Края гладких поверхностей объектов; нет таких — undefined. */
function silhouetteData(items: Item[], seams = false): SilhouetteEdges | undefined {
  let parts = items.map((it) => {
    const roofEnd = CURVED_ROOFS.has(it.tags['roof:shape'] ?? 'flat') ? it.positions.length / 3 - it.floorVertices : it.wallVertices;
    const hit = silhouetteCache.get(it.positions);
    if (hit?.wallVertices === it.wallVertices && hit.roofEnd === roofEnd) return hit.edges;
    const edges = silhouetteEdges(it.positions, it.wallVertices, EDGE_ANGLE, roofEnd);
    silhouetteCache.set(it.positions, { wallVertices: it.wallVertices, roofEnd, edges });
    return edges;
  });
  if (seams) {
    const filtered = dropPartSeams(items.map((it, i) => ({ ...it, edges: parts[i].lines })), EDGE_ANGLE, PLANAR_ROOF_EDGE_ANGLE);
    parts = parts.map((part, i) => {
      const lines = filtered[i], faces = new Float32Array(lines.length * 2);
      // Фильтр сохраняет порядок, но может разделить отрезок: нормали обеих граней
      // для каждого оставшегося фрагмента берём у исходного ребра.
      let source = 0;
      for (let s = 0; s < lines.length; s += 6) {
        for (; source < part.lines.length; source += 6) {
          const p = part.lines, dx = p[source + 3] - p[source], dy = p[source + 4] - p[source + 1], dz = p[source + 5] - p[source + 2];
          const len2 = dx * dx + dy * dy + dz * dz;
          const matches = (o: number) => {
            const x = lines[o] - p[source], y = lines[o + 1] - p[source + 1], z = lines[o + 2] - p[source + 2];
            const t = len2 ? (x * dx + y * dy + z * dz) / len2 : 0;
            return t >= -.001 && t <= 1.001 && Math.hypot(x - t * dx, y - t * dy, z - t * dz) < .02;
          };
          if (matches(s) && matches(s + 3)) break;
        }
        faces.set(part.faces.subarray(source * 2, source * 2 + 12), s * 2);
      }
      return { lines, faces };
    });
  }
  const count = parts.reduce((n, e) => n + e.lines.length, 0);
  if (!count) return undefined;
  const lines = new Float32Array(count), faces = new Float32Array(count * 2);
  let l = 0, f = 0;
  for (const e of parts) { lines.set(e.lines, l); faces.set(e.faces, f); l += e.lines.length; f += e.faces.length; }
  return { lines, faces };
}

/** Края гладких поверхностей объектов одним LineSegments с копией материала source. */
function silhouetteLines(items: Item[], source: THREE.LineBasicMaterial, eye: { value: THREE.Vector3 }, seams = false): THREE.LineSegments | undefined {
  const edges = silhouetteData(items, seams);
  if (!edges) return undefined;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(edges.lines, 3));
  const interleaved = new THREE.InterleavedBuffer(edges.faces, 6);
  geom.setAttribute('faceA', new THREE.InterleavedBufferAttribute(interleaved, 3, 0));
  geom.setAttribute('faceB', new THREE.InterleavedBufferAttribute(interleaved, 3, 3));
  const out = new THREE.LineSegments(geom, silhouetteMaterial(source, eye));
  out.frustumCulled = false;
  out.userData.silhouette = true;
  return out;
}

/** Buffers are immutable here; moving previews modify only the merged mesh. */
const edgeCache = new WeakMap<Float32Array, { wallVertices: number; roofShape: string; edges: Float32Array }>();
function itemEdges(it: Item): Float32Array {
  const roofShape = it.tags['roof:shape'] ?? 'flat';
  const hit = edgeCache.get(it.positions);
  if (hit && hit.wallVertices === it.wallVertices && hit.roofShape === roofShape) return hit.edges;
  // Стёкла окон (хвост вершин) — без рёбер: на тысячах окон сборка рёбер — секунды, а тёмный прямоугольник виден и так
  const panes = it.paneVertices ?? 0;
  const body = computeItemEdges(panes ? { ...it, positions: it.positions.subarray(0, it.positions.length - panes * 3) } : it);
  // Стыки с фундаментом — до стёкол: обводки стёкол идут последними (genPaneRange считает от конца)
  let edges = it.seam ? concatLines(body, it.seam) : body;
  if (it.paneLines?.length) edges = concatLines(edges, it.paneLines);
  edgeCache.set(it.positions, { wallVertices: it.wallVertices, roofShape, edges });
  return edges;
}

/**
 * v.toFixed(2) из кеша: ключи вершин рёбер строятся из координат Float32Array, а они в здании и тайле
 * повторяются — toFixed на каждую было заметной долей сборки рёбер. Строки те же, что у toFixed.
 */
const fixedCache = new Map<number, string>();
function fixed2(v: number): string {
  let s = fixedCache.get(v);
  if (s === undefined) {
    if (fixedCache.size > 200000) fixedCache.clear();
    fixedCache.set(v, s = v.toFixed(2));
  }
  return s;
}

const concatLines = (a: Float32Array, b: Float32Array) => { const out = new Float32Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };

function computeItemEdges(it: Item): Float32Array {
  if (it.wallVertices * 3 >= it.positions.length) return edgePass(it.positions, [EDGE_ANGLE]).full[0];
  // Один проход по всей сетке: рёбра при обычном угле, острые стыки (стена/крыша) и — снимком на границе
  // стен — отдельно стены: их верхний край — граница (одна грань), он есть при любом угле
  const pass = edgePass(it.positions, [EDGE_ANGLE, WALL_ROOF_EDGE_ANGLE], it.wallVertices);
  const [all, sharp] = pass.full;
  const walls = pass.prefix![0];
  // У плоских скатов скрываем лишь почти плоские стыки, сохраняя изломы мансарды. У кривых
  // (купол, луковица, бочка) не добавляем рёбра аппроксимации.
  const roof = !CURVED_ROOFS.has(it.tags['roof:shape'] ?? 'flat')
    ? edgePass(it.positions.subarray(it.wallVertices * 3), [PLANAR_ROOF_EDGE_ANGLE]).full[0] : new Float32Array();
  const key = (a: Float32Array, i: number) => {
    const p = `${fixed2(a[i])},${fixed2(a[i + 1])},${fixed2(a[i + 2])}`;
    const q = `${fixed2(a[i + 3])},${fixed2(a[i + 4])},${fixed2(a[i + 5])}`;
    return p < q ? p + q : q + p;
  };
  // Стык стены с крышей и изломы скатов — только где грани не в одной плоскости: у вальмы и полувальмы
  // на неправильном контуре скат бывает вертикальным и продолжает стену — там ребра нет
  const creases = new Set<string>();
  for (let i = 0; i < sharp.length; i += 6) creases.add(key(sharp, i));
  const seen = new Set<string>();
  for (let i = 0; i < all.length; i += 6) seen.add(key(all, i));
  const extra: number[] = [];
  for (const src of [walls, roof]) {
    for (let i = 0; i < src.length; i += 6) {
      const k = key(src, i);
      if (seen.has(k) || !creases.has(k)) continue;
      seen.add(k);
      for (let j = 0; j < 6; j++) extra.push(src[i + j]);
    }
  }
  const out = new Float32Array(all.length + extra.length);
  out.set(all);
  out.set(extra, all.length);
  return dropFlatSeams(out, it.positions);
}

/**
 * Убрать отрезки внутри плоскости: фронтон и стена под ним, вертикальный скат вальмы и стена — одна плоскость,
 * но их вершины не совпадают (Т-стык), и EdgesGeometry считает стык краем. Отрезок отбрасываем, если все
 * треугольники, на сторонах которых он лежит, параллельны (и их больше одного). Заодно — нулевые отрезки.
 */
function dropFlatSeams(segs: Float32Array, positions: Float32Array): Float32Array {
  const tris = positions.length / 9;
  const P = positions;
  const vkey = (arr: ArrayLike<number>, o: number) => `${fixed2(arr[o])},${fixed2(arr[o + 1])},${fixed2(arr[o + 2])}`;
  const ekey = (k1: string, k2: string) => (k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1);
  // Точные стыки проверяем по нормалям тоже: стена и фронтон могут иметь
  // противоположный порядок вершин, и EdgesGeometry оставляет плоский стык.
  const shared = new Map<string, number[]>();
  // Ключ вершины — один раз на вершину, а не на каждую сторону каждого треугольника
  const vk: string[] = new Array(P.length / 3);
  for (let v = 0; v < vk.length; v++) vk[v] = vkey(P, v * 3);
  const normals = new Float32Array(tris * 3);
  const triangleBounds = new Float64Array(tris * 6);
  // Вырожденные треугольники (у фронтонов над карнизом — нулевой высоты) не в счёт: нормаль у них случайная
  const degenerate = new Uint8Array(tris);
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    for (let k = 0; k < 3; k++) {
      triangleBounds[t * 6 + k] = Math.min(P[o + k], P[o + 3 + k], P[o + 6 + k]);
      triangleBounds[t * 6 + 3 + k] = Math.max(P[o + k], P[o + 3 + k], P[o + 6 + k]);
    }
    const ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2];
    const vx = P[o + 6] - P[o], vy = P[o + 7] - P[o + 1], vz = P[o + 8] - P[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    // Относительный порог: «щепки» с высотой в миллиметры (подъём фронтона на 1 мм) — тоже вырожденные
    // Но не узкая длинная полоса (косяк двери в 4 см на всю высоту стены): её высота — сантиметры, она — часть стены
    const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz);
    if (l < 1e-3 * longest && l / Math.sqrt(longest) < 0.005) { degenerate[t] = 1; continue; }
    normals[t * 3] = nx / l; normals[t * 3 + 1] = ny / l; normals[t * 3 + 2] = nz / l;
    for (let k = 0; k < 3; k++) {
      const key = ekey(vk[t * 3 + k], vk[t * 3 + (k + 1) % 3]);
      const list = shared.get(key) ?? [];
      list.push(t);
      shared.set(key, list);
    }
  }
  // Стык двух вертикальных стен — плоский при том же угле, что у обычных рёбер (EDGE_ANGLE): иначе
  // излом контура в пару градусов (дверь — вершина контура) даёт ребро, где проём разрезал стену
  const coplanar = (t: number, u: number) => {
    const dot = Math.abs(normals[t * 3] * normals[u * 3] + normals[t * 3 + 1] * normals[u * 3 + 1] + normals[t * 3 + 2] * normals[u * 3 + 2]);
    const walls = Math.abs(normals[t * 3 + 2]) < 1e-3 && Math.abs(normals[u * 3 + 2]) < 1e-3;
    return dot >= (walls ? WALL_FLAT_COS : FLAT_COS);
  };
  const EPS = 0.02;
  // Триангулятор может снова склеить коллинеарные стороны. Разделяем
  // кандидаты на рёбра в Т-узлах: на одной части может быть излом,
  // а на продолжении — две почти совпадающие плоскости.
  const split: number[] = [];
  const vertices = new Map<string, number>();
  for (let o = 0; o < P.length; o += 3) vertices.set(vk[o / 3], o);
  // Вершины по x: каждому отрезку — только попадающие в его габарит по x (двоичный поиск), а не все
  const byX = [...vertices.values()].sort((a, b) => P[a] - P[b]);
  const firstX = (x: number) => {
    let lo = 0, hi = byX.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (P[byX[mid]] < x) lo = mid + 1; else hi = mid; }
    return lo;
  };
  for (let i = 0; i < segs.length; i += 6) {
    const p = [segs[i], segs[i + 1], segs[i + 2]];
    const d = [segs[i + 3] - p[0], segs[i + 4] - p[1], segs[i + 5] - p[2]];
    const len = Math.hypot(...d);
    if (len < EPS) continue;
    const cuts = [0, 1];
    const low = p.map((v, k) => Math.min(v, v + d[k]) - 0.001);
    const high = p.map((v, k) => Math.max(v, v + d[k]) + 0.001);
    for (let n = firstX(low[0]); n < byX.length && P[byX[n]] <= high[0]; n++) {
      const o = byX[n];
      if (P[o] < low[0] || P[o] > high[0] || P[o + 1] < low[1] || P[o + 1] > high[1] || P[o + 2] < low[2] || P[o + 2] > high[2]) continue;
      const t = d.reduce((s, v, k) => s + v * (P[o + k] - p[k]), 0) / (len * len);
      if (t * len < EPS || (1 - t) * len < EPS) continue;
      if (Math.hypot(...d.map((v, k) => P[o + k] - p[k] - t * v)) < 0.001) cuts.push(t);
    }
    cuts.sort((a, b) => a - b);
    for (let k = 1; k < cuts.length; k++) {
      if ((cuts[k] - cuts[k - 1]) * len < EPS) continue;
      for (const t of [cuts[k - 1], cuts[k]]) for (let j = 0; j < 3; j++) split.push(p[j] + t * d[j]);
    }
  }
  segs = new Float32Array(split);
  const keep: number[] = [];
  const near = flatSeamGrid(triangleBounds, degenerate, tris, segs.length / 6, 4 * EPS);
  for (let i = 0; i < segs.length; i += 6) {
    const px = segs[i], py = segs[i + 1], pz = segs[i + 2];
    let dx = segs[i + 3] - px, dy = segs[i + 4] - py, dz = segs[i + 5] - pz;
    const len = Math.hypot(dx, dy, dz);
    if (len < EPS) continue;
    const exact = shared.get(ekey(vkey(segs, i), vkey(segs, i + 3)));
    if (exact && exact.length >= 2) {
      const first = exact[0];
      const flat = exact.every((t) => coplanar(t, first));
      if (!flat) for (let j = 0; j < 6; j++) keep.push(segs[i + j]);
      continue;
    }
    dx /= len; dy /= len; dz /= len;
    // Расстояние точки до прямой отрезка и её положение вдоль него
    const off = (o: number) => {
      const ex = P[o] - px, ey = P[o + 1] - py, ez = P[o + 2] - pz;
      return Math.hypot(ey * dz - ez * dy, ez * dx - ex * dz, ex * dy - ey * dx);
    };
    const along = (o: number) => (P[o] - px) * dx + (P[o + 1] - py) * dy + (P[o + 2] - pz) * dz;
    const tm = len / 2;
    let first = -1, flat = true, count = 0;
    const mx = px + dx * tm, my = py + dy * tm, mz = pz + dz * tm;
    // Кандидаты по возрастанию номера — тот же порядок, что при полном переборе (first — первый подходящий)
    const cands = near?.(mx, my);
    const total = cands ? cands.length : tris;
    for (let n = 0; n < total && flat; n++) {
      const t = cands ? cands[n] : n;
      if (degenerate[t]) continue;
      const b = t * 6, margin = 2 * EPS;
      if (mx < triangleBounds[b] - margin || mx > triangleBounds[b + 3] + margin
        || my < triangleBounds[b + 1] - margin || my > triangleBounds[b + 4] + margin
        || mz < triangleBounds[b + 2] - margin || mz > triangleBounds[b + 5] + margin) continue;
      for (let k = 0; k < 3; k++) {
        const oa = t * 9 + k * 3, ob = t * 9 + ((k + 1) % 3) * 3;
        if (off(oa) > EPS || off(ob) > EPS) continue;
        const ta = along(oa), tb = along(ob);
        if (tm < Math.min(ta, tb) - EPS || tm > Math.max(ta, tb) + EPS) continue;
        count++;
        if (first < 0) first = t;
        else if (!coplanar(t, first)) flat = false;
        break;
      }
    }
    if (!(flat && count > 1)) for (let j = 0; j < 6; j++) keep.push(segs[i + j]);
  }
  return new Float32Array(keep);
}
const FLAT_COS = Math.cos(THREE.MathUtils.degToRad(1));
const WALL_FLAT_COS = Math.cos(THREE.MathUtils.degToRad(EDGE_ANGLE));


/**
 * Сетка треугольников по xy для поиска тех, на сторонах которых может лежать середина отрезка: у больших
 * зданий (сотни треугольников и отрезков) полный перебор — квадратичный. Списки клеток идут по возрастанию
 * номера треугольника. undefined — сетка не окупится, перебираем всё.
 */
function flatSeamGrid(bounds: Float64Array, degenerate: Uint8Array, tris: number, segs: number, margin: number):
  ((x: number, y: number) => number[]) | undefined {
  if (tris * segs < 5000) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let t = 0; t < tris; t++) {
    if (degenerate[t]) continue;
    x0 = Math.min(x0, bounds[t * 6]); y0 = Math.min(y0, bounds[t * 6 + 1]);
    x1 = Math.max(x1, bounds[t * 6 + 3]); y1 = Math.max(y1, bounds[t * 6 + 4]);
  }
  if (!(x1 >= x0)) return;
  const N = 16;
  const cx = Math.max((x1 - x0) / N, 1e-6), cy = Math.max((y1 - y0) / N, 1e-6);
  const cell = (v: number, o: number, c: number) => Math.min(N - 1, Math.max(0, Math.floor((v - o) / c)));
  const cells: number[][] = Array.from({ length: N * N }, () => []);
  for (let t = 0; t < tris; t++) {
    if (degenerate[t]) continue;
    const b = t * 6;
    const i0 = cell(bounds[b] - margin, x0, cx), i1 = cell(bounds[b + 3] + margin, x0, cx);
    const j0 = cell(bounds[b + 1] - margin, y0, cy), j1 = cell(bounds[b + 4] + margin, y0, cy);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells[j * N + i].push(t);
  }
  return (x, y) => cells[cell(y, y0, cy) * N + cell(x, x0, cx)];
}

/** Габариты всей группы — чтобы не перебирать здания тайлов, мимо которых луч проходит. */
/** Теневые объёмы одного здания (кэш по его треугольникам): объёмы, теневые стороны с высотой, оболочка в плане. */
interface ItemVolumes { sun: string; caps: Float32Array; sides: Float32Array; away: Float32Array; tops: Float32Array; hull: Float32Array }
const itemVolumeCache = new WeakMap<Float32Array, ItemVolumes>();
function itemVolumes(g: MeshGroup, it: Item, n: number, sun: string): ItemVolumes {
  const p = it.positions.subarray(0, n * 3);
  const footprint = it.feature.polygons.flatMap((q) => [q.outer, ...q.inners]).map((r) => r.map((ll) => g.toLocal(ll)));
  const hull = new Float32Array(HULL_POINTS * 2);
  const h2 = hull2d(p, p.length / 3), m = h2.n;
  for (let j = 0; j < HULL_POINTS; j++) {
    const q = m ? Math.min(m - 1, Math.floor(j * m / Math.min(m, HULL_POINTS))) : 0;
    hull[j * 2] = m ? h2.e[q * 5] : p[0]; hull[j * 2 + 1] = m ? h2.e[q * 5 + 1] : p[1];
  }
  let top = -Infinity, cx = 0, cy = 0;
  for (let i = 0; i < p.length; i += 3) { top = Math.max(top, p[i + 2]); cx += p[i]; cy += p[i + 1]; }
  const k = 3 / p.length, base = ground.on ? ground.at(g.fromLocal([cx * k, cy * k])) : 0, h = Math.max(top - base, 0.1);
  const glass = glassRanges(it);
  const isBack = new Uint8Array(p.length / 9);
  const away: number[] = [], tops: number[] = [], lit: number[] = [];
  // У замкнутой части объёмы строятся по солнечным граням, а карта по теневым.
  // Если луч проходит через стекло, в обоих проходах нужны все непрозрачные грани.
  if (!glass.length) for (const t of awayFromSun(p, footprint)) isBack[t] = 1;
  for (let v = 0; v < n; v += 3) {
    if (glass.some(([a, b]) => v >= a && v < b)) continue;
    const at = v * 3;
    if (glass.length || isBack[v / 3]) {
      for (let j = 0; j < 9; j++) away.push(p[at + j]);
      tops.push(h, h, h);
    }
    if (glass.length || !isBack[v / 3]) for (let j = 0; j < 9; j++) lit.push(p[at + j]);
  }
  const built = lit.length ? buildVolumes(lit, [[0, lit.length / 3]]) : { caps: new Float32Array(0), sides: new Float32Array(0) };
  return { sun, caps: built.caps, sides: built.sides, away: new Float32Array(away), tops: new Float32Array(tops), hull };
}

const FOCUS_GROUP = '@focus';
/** Первый показ тайла блоками: не меньше стольких новых зданий и не чаще, мс. */
const PROGRESSIVE_MIN = 20, PROGRESSIVE_MS = 150;
/** Пересечение луча с объектом сцены режима здания. */
export interface FocusHit { key: string; t: number; local: THREE.Vector3; face: 'wall' | 'roof' | 'bottom' }

/** Отрезки ab и cd пересекаются (собственно, не касанием). */
/** Точка не дальше tol от стороны кольца (локальные метры). */
function ringNear([x, y]: Pt, ring: Pt[], tol: number): boolean {
  if (tol <= 0) return false;
  return ring.some((a, i) => distToSegment([x, y], a, ring[(i + 1) % ring.length]) <= tol);
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function pointInLocalRing([x, y]: Pt, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Оболочка здания для плана этажа: indoor-стены и крышки не выходят наружу сквозь скаты крыш. */
interface Shell {
  /** Низ крыши над (x, y) для пола z0 — по частям, стоящим не выше пола; undefined — над точкой нет оболочки. */
  at(x: number, y: number, z0: number, aboveFloor?: boolean): number | undefined;
  /** Доли (0…1) отрезка a→b, где крыша над ним ломается или обрывается: рёбра скатов и контуры частей. */
  breaks(ax: number, ay: number, bx: number, by: number): number[];
}

const SHELL_CELL = 4;
/** Часть начинается не выше пола этажа (с этим допуском, м) — её крыша накрывает этаж. */
const SHELL_LEVEL_TOL = 0.5;
/** Точка ближе этого (м) к контуру части — считается под её крышей. */
const SHELL_EDGE_TOL = 0.05;

function buildShell(g: MeshGroup): Shell {
  type Part = { min: number; top: number; flat: boolean; polys: { outer: Pt[]; inners: Pt[][] }[]; box: [number, number, number, number] };
  const parts: Part[] = [];
  /** Треугольники скатов (x, y, z × 3) и номер части; сетка — номера треугольников и отрезки контуров/рёбер. */
  const tris: number[] = [], triPart: number[] = [];
  // Ключи клеток — числа: строки на каждый запрос at() (десятки тысяч на план) заметно дороже
  const partGrid = new Map<number, number[]>();
  const triGrid = new Map<number, number[]>(), segGrid = new Map<number, number[][]>();
  const cellKey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
  const cellAt = (x: number, y: number) => cellKey(Math.floor(x / SHELL_CELL), Math.floor(y / SHELL_CELL));
  const cellsOf = (x0: number, y0: number, x1: number, y1: number) => {
    const out: number[] = [];
    for (let i = Math.floor(Math.min(x0, x1) / SHELL_CELL); i <= Math.floor(Math.max(x0, x1) / SHELL_CELL); i++)
      for (let j = Math.floor(Math.min(y0, y1) / SHELL_CELL); j <= Math.floor(Math.max(y0, y1) / SHELL_CELL); j++) out.push(cellKey(i, j));
    return out;
  };
  const addSeg = (x0: number, y0: number, x1: number, y1: number) => {
    const sg = [x0, y0, x1, y1];
    for (const c of cellsOf(x0, y0, x1, y1)) (segGrid.get(c) ?? segGrid.set(c, []).get(c)!).push(sg);
  };
  // Скрытая на плане часть-гибрид (shellKeep) — всё равно объём оболочки: срез над ней — по ней
  const off = (k: string) => g.hidden.has(k) && !g.shellKeep.has(k);
  const hasParts = g.items.some((it) => it.feature.kind === 'part' && !off(it.feature.key));
  for (const it of g.items) {
    if (off(it.feature.key) || g.flat.has(it.feature.key)) continue;
    if (hasParts && it.feature.kind === 'building' && it.feature.hasParts) continue;
    const h = computeHeights(it.tags);
    const polys = (g.renderFootprints.get(it.feature.key) ?? it.feature.polygons).map((p) => ({ outer: p.outer.map(g.toLocal), inners: p.inners.map((r) => r.map(g.toLocal)) }));
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of polys) for (const [x, y] of p.outer) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
    if (!(box[0] <= box[2])) continue;
    const flat = h.roofShape === 'flat' || h.roofHeight <= 0;
    const idx = parts.push({ min: g.lift?.get(it.feature.key) ?? h.min, top: flat ? h.wallTop : h.top, flat, polys, box }) - 1;
    for (const cell of cellsOf(box[0] - SHELL_EDGE_TOL, box[1] - SHELL_EDGE_TOL, box[2] + SHELL_EDGE_TOL, box[3] + SHELL_EDGE_TOL))
      (partGrid.get(cell) ?? partGrid.set(cell, []).get(cell)!).push(idx);
    for (const p of polys) for (const r of [p.outer, ...p.inners]) for (let i = 0; i < r.length; i++) addSeg(...r[i], ...r[(i + 1) % r.length]);
    if (flat) continue;
    // Скаты — треугольники крыши (между стенами и перекрытиями); вертикальные (торцы) не в счёт.
    // Исходные, а не оболочка: скат под соседней частью — тоже крыша над этим местом
    const pos = it.full?.positions ?? it.positions;
    for (let o = (it.full?.wallVertices ?? it.wallVertices) * 3; o + 9 <= pos.length - it.floorVertices * 3; o += 9) {
      const [x0, y0, x1, y1, x2, y2] = [pos[o], pos[o + 1], pos[o + 3], pos[o + 4], pos[o + 6], pos[o + 7]];
      if (Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) < 1e-6) continue;
      const t = tris.length / 9;
      for (let k = 0; k < 9; k++) tris.push(pos[o + k]);
      triPart.push(idx);
      for (const c of cellsOf(Math.min(x0, x1, x2), Math.min(y0, y1, y2), Math.max(x0, x1, x2), Math.max(y0, y1, y2))) (triGrid.get(c) ?? triGrid.set(c, []).get(c)!).push(t);
      addSeg(x0, y0, x1, y1); addSeg(x1, y1, x2, y2); addSeg(x2, y2, x0, y0);
    }
  }
  // Внутри части или на её контуре (стена по границе двух частей — под крышей более высокой)
  const inside = (p: Part, x: number, y: number) => {
    const e = SHELL_EDGE_TOL;
    if (x < p.box[0] - e || x > p.box[2] + e || y < p.box[1] - e || y > p.box[3] + e) return false;
    const q: Pt = [x, y];
    for (const poly of p.polys) if (pointInLocalRing(q, poly.outer) && !poly.inners.some((r) => pointInLocalRing(q, r))) return true;
    for (const poly of p.polys) for (const r of [poly.outer, ...poly.inners]) {
      for (let i = 0; i < r.length; i++) {
        const a = r[i], b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
        const ex = x - a[0] - dx * t, ey = y - a[1] - dy * t;
        if (ex * ex + ey * ey < e * e) return true;
      }
    }
    return false;
  };
  return {
    at(x, y, z0, aboveFloor = false) {
      // Скат над точкой по каждой части: накрывающий треугольник (наивысший), иначе ближайший —
      // для точек на самом контуре части
      const roof = new Map<number, { score: number; z: number }>();
      const cell = cellAt(x, y);
      for (const t of triGrid.get(cell) ?? []) {
        const o = t * 9;
        const x0 = tris[o], y0 = tris[o + 1], z0t = tris[o + 2], x1 = tris[o + 3], y1 = tris[o + 4], z1t = tris[o + 5], x2 = tris[o + 6], y2 = tris[o + 7], z2t = tris[o + 8];
        const d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        const l0 = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / d, l1 = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / d, l2 = 1 - l0 - l1;
        const score = Math.min(0, l0, l1, l2);
        if (score < -0.05) continue;
        const z = l0 * z0t + l1 * z1t + l2 * z2t, p = triPart[t], cur = roof.get(p);
        if (!cur || score > cur.score + 1e-9 || (score >= cur.score - 1e-9 && z > cur.z)) roof.set(p, { score, z });
      }
      let best: number | undefined;
      const here = (partGrid.get(cell) ?? []).filter((i) => inside(parts[i], x, y));
      const zOf = (i: number) => parts[i].flat ? parts[i].top : roof.get(i)?.z ?? parts[i].top;
      for (const i of here) {
        if (parts[i].min > z0 + SHELL_LEVEL_TOL) continue;
        if (aboveFloor && parts[i].flat && zOf(i) <= z0 + .05) continue;
        best = best === undefined ? zOf(i) : Math.max(best, zOf(i));
      }
      // Оболочка — объединение объёмов: части, которые стоят на накрывающей или перекрывают её по высоте
      // (крыша крыла на стенах-постаментах, большой объём вокруг низкой части), продолжают столб над точкой
      for (let changed = best !== undefined; changed;) {
        changed = false;
        for (const i of here) {
          const z = zOf(i);
          if (parts[i].min <= best! + 0.05 && z > best! + 1e-6) { best = z; changed = true; }
        }
      }
      return best;
    },
    breaks(ax, ay, bx, by) {
      const out: number[] = [];
      const seen = new Set<number[]>();
      const dx = bx - ax, dy = by - ay;
      for (const c of cellsOf(ax, ay, bx, by)) for (const sg of segGrid.get(c) ?? []) {
        if (seen.has(sg)) continue;
        seen.add(sg);
        const [px, py, qx, qy] = sg, ex = qx - px, ey = qy - py;
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((px - ax) * ey - (py - ay) * ex) / den, u = ((px - ax) * dy - (py - ay) * dx) / den;
        if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) out.push(t);
      }
      return out.sort((p, q) => p - q);
    },
  };
}

/** Отрезок стены на плане (x0, y0, x1, y1), локальные метры. */
type PlanSeg = [number, number, number, number];
/** Клетки сетки 4 м, которые задевает прямоугольник отрезка (с отступом pad). */
function planCells(x0: number, y0: number, x1: number, y1: number, pad: number): string[] {
  const out: string[] = [];
  for (let i = Math.floor((Math.min(x0, x1) - pad) / 4); i <= Math.floor((Math.max(x0, x1) + pad) / 4); i++)
    for (let j = Math.floor((Math.min(y0, y1) - pad) / 4); j <= Math.floor((Math.max(y0, y1) + pad) / 4); j++) out.push(`${i},${j}`);
  return out;
}

/** Участки ребра a→b (доли 0…1), не закрытые уже стоящими стенами, — стена ставится только на них. */
/** mergeDist — насколько далеко может стоять стена, закрывающая ребро. */
/** Дополнение участков [0,1] к списку отсортированных непересекающихся участков. */
function complementSpans(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = []; let from = 0;
  for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) { if (a > from) out.push([from, a]); from = Math.max(from, b); }
  if (from < 1) out.push([from, 1]);
  return out;
}
function uncoveredSpans(ax: number, ay: number, bx: number, by: number, segments: Iterable<PlanSeg>, mergeDist = WALL_MERGE_DIST): [number, number][] {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1e-6) return [];
  const dx = (bx - ax) / len, dy = (by - ay) / len;
  const cover: [number, number][] = [];
  for (const [px, py, qx, qy] of segments) {
    const l = Math.hypot(qx - px, qy - py);
    if (l < 1e-6 || Math.abs(((qx - px) * dx + (qy - py) * dy) / l) < WALL_MERGE_COS) continue;
    // Оба конца отрезка — близко к прямой ребра, или (длинный отрезок при коротком ребре) оба конца ребра — к прямой отрезка
    const ux = (qx - px) / l, uy = (qy - py) / l;
    if ((Math.abs((px - ax) * dy - (py - ay) * dx) > mergeDist || Math.abs((qx - ax) * dy - (qy - ay) * dx) > mergeDist) && (Math.abs((ax - px) * uy - (ay - py) * ux) > mergeDist || Math.abs((bx - px) * uy - (by - py) * ux) > mergeDist)) continue;
    const t0 = ((px - ax) * dx + (py - ay) * dy) / len, t1 = ((qx - ax) * dx + (qy - ay) * dy) / len;
    const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(1, Math.max(t0, t1));
    if ((hi - lo) * len > 1e-6) cover.push([lo, hi]);
  }
  // Короткий исходный сегмент — тоже стена. Порог 5 см относится
  // только к остаточным щелям после вычитания перекрывающих стен.
  if (!cover.length) return [[0, 1]];
  cover.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  // A short remainder is still a real wall face. Discarding it leaves a
  // vertical hole where an offset neighbour covers only part of the edge.
  const minGap = 1e-6 / len;
  let at = 0;
  for (const [lo, hi] of cover) {
    if (lo - at > minGap) out.push([at, lo]);
    at = Math.max(at, hi);
  }
  if (1 - at > minGap) out.push([at, 1]);
  return out;
}

/** Сколько высоты этажа (м) на ребре может быть без стены здания, чтобы оно всё же считалось фасадом. */
const FACADE_GAP = 0.5;

/** Порядок слоёв пола плана: этаж целиком, площадки, коридоры, помещения — каждый следующий чуть выше. */
const PLAN_ORDER: IndoorKind[] = ['level', 'area', 'corridor', 'room', 'column', 'wall'];
/** Пол — на отметке этажа; наложения видов разведены partitionFloors, а не высотой. */
const planFloorZ = (it: IndoorItem) => it.z;

/**
 * «Додуманная» геометрия — только для вида (потолок нижнего этажа, торцы перекрытий): её нет в данных,
 * поэтому к ней нет привязки, выбора и наведения. Такие объекты не попадают в привязки (snaps, indoorSnaps),
 * окклюдеры рёбер и блокеры стекла; raycast у них пустой.
 */
export function decor<T extends THREE.Object3D>(o: T): T {
  o.userData.decor = true;
  o.raycast = () => {};
  return o;
}

const coverGrids = new WeakMap<Float32Array, { eps: number; grid: Map<string, number[]> }>();
/** Отрезки edges, целиком лежащие на каком-нибудь отрезке covers (с точностью eps, м), — выброшены. */
export function dropCoveredSegments(edges: Float32Array, covers: Float32Array, eps = 0.02): Float32Array {
  if (!covers.length) return edges;
  const onSeg = (px: number, py: number, pz: number, c: number) => {
    const ax = covers[c], ay = covers[c + 1], az = covers[c + 2], dx = covers[c + 3] - ax, dy = covers[c + 4] - ay, dz = covers[c + 5] - az;
    const l2 = dx * dx + dy * dy + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2)) : 0;
    return Math.hypot(ax + t * dx - px, ay + t * dy - py, az + t * dz - pz) <= eps;
  };
  // Сетка 4 м по плану: отрезок сравнивается только с покрытиями своей ячейки. Строится один раз на массив
  // покрытий — рёбра стыков режутся по одному тем же массивом (в relation/13437919 — тысячи раз)
  let cached = coverGrids.get(covers);
  if (!cached || cached.eps !== eps) {
    const grid = new Map<string, number[]>();
    for (let c = 0; c + 5 < covers.length; c += 6)
      for (const k of planCells(covers[c], covers[c + 1], covers[c + 3], covers[c + 4], eps)) (grid.get(k) ?? grid.set(k, []).get(k)!).push(c);
    coverGrids.set(covers, cached = { eps, grid });
  }
  const grid = cached.grid;
  const out: number[] = [];
  for (let i = 0; i + 5 < edges.length; i += 6) {
    let covered = false;
    for (const c of grid.get(planCells(edges[i], edges[i + 1], edges[i], edges[i + 1], 0)[0]) ?? []) {
      covered = onSeg(edges[i], edges[i + 1], edges[i + 2], c) && onSeg(edges[i + 3], edges[i + 4], edges[i + 5], c);
      if (covered) break;
    }
    if (!covered) for (let k = 0; k < 6; k++) out.push(edges[i + k]);
  }
  return new Float32Array(out);
}

/** Положение камеры в координатах модели по матрице модель→клип: точка, где x, y и w клипа равны нулю. */
function cameraEye(m: THREE.Matrix4, out: THREE.Vector3): THREE.Vector3 {
  const e = m.elements; // по столбцам: строка r, столбец c — e[c * 4 + r]
  const row = (r: number) => [e[r], e[4 + r], e[8 + r], e[12 + r]];
  const [x, y, w] = [row(0), row(1), row(3)];
  const a = new THREE.Matrix3().set(x[0], x[1], x[2], y[0], y[1], y[2], w[0], w[1], w[2]);
  if (Math.abs(a.determinant()) < 1e-20) return out;
  return out.set(-x[3], -y[3], -w[3]).applyMatrix3(a.invert());
}

/** Номер объекта для ключей кешей (по идентичности). */
const objIds = new WeakMap<object, number>();
let nextObjId = 0;
function objId(o: object): number {
  let id = objIds.get(o);
  if (id === undefined) objIds.set(o, id = ++nextObjId);
  return id;
}

/** Освободить геометрию плана этажа (материалы бледных планов общие). */
function disposePlanGroup(group: THREE.Object3D) {
  group.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
}

/** Новая сборка части совпадает со старой: те же треугольники, стекло и соседи. */
function sameItemGeometry(old: Item, item: Item): boolean {
  if (old.pending || item.pending || old.contacts !== item.contacts || old.floorVertices !== item.floorVertices
    || old.glassWalls !== item.glassWalls || old.glassRoof !== item.glassRoof
    || !old.wall.equals(item.wall) || !old.roof.equals(item.roof)) return false;
  const src = old.full ?? old;
  if (src.wallVertices !== item.wallVertices) return false;
  // Арка: высота и куски проезда (подсветка, привязка) — не только треугольники
  if (JSON.stringify(old.passage?.ways.map((w) => [w.id, w.z, w.width, w.line]) ?? null) !== JSON.stringify(item.passage?.ways.map((w) => [w.id, w.z, w.width, w.line]) ?? null)) return false;
  const a = src.positions, b = item.positions;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Есть ли новый узел в правках сессии (подключает main.ts): отменённый вход — не дверь соседа. */
let nodeExists: ((id: number) => boolean) | undefined;
export function setNodeExists(fn: (id: number) => boolean) { nodeExists = fn; }

/**
 * Двери группы для ниш (один раз на проход сборки, а не на каждый объект: на карте в группе тысячи зданий —
 * пересчёт на каждый объект подвешивал выход из режима здания на секунды): сколько частей у узла и какие двери живы.
 */
const doorIndexCache = new Map<MeshGroup, { between: (id: number) => boolean; alive: Set<number> }>();
function doorIndex(g: MeshGroup): { between: (id: number) => boolean; alive: Set<number> } {
  const hit = doorIndexCache.get(g);
  if (hit) return hit;
  const fresh = pendingFeatures.get(g), cur = (it: Item) => fresh?.get(it.feature.key) ?? it.feature;
  // Узел → число частей (не контуров под частями), в кольцах которых он есть
  const parts = new Map<number, number>();
  for (const it of g.items) {
    const f = cur(it);
    if (f.kind !== 'part' || strokeOnly(g, it)) continue;
    const ids = new Set(f.polygons.flatMap((p) => [p.outerIds, ...(p.innerIds ?? [])].flatMap((r) => r ?? [])));
    for (const id of ids) parts.set(id, (parts.get(id) ?? 0) + 1);
  }
  const between = (id: number) => (parts.get(id) ?? 0) >= 2;
  // Дверь плана между двумя частями — не фасад; новый узел (id < 0) — дверь, только пока он есть в правках
  const alive = new Set<number>();
  for (const it of g.items) for (const e of cur(it).entrances ?? []) {
    if ((e.id > 0 || (nodeExists?.(e.id) ?? true)) && (entranceOf(e.tags) || !between(e.id))) alive.add(e.id);
  }
  const out = { between, alive };
  doorIndexCache.set(g, out);
  // Проход сборки синхронный: после него — заново (правки, другие части)
  queueMicrotask(() => doorIndexCache.delete(g));
  return out;
}

/** Объекты, пересобираемые сейчас (replaceItems): их новые версии для дверей соседей. */
const pendingFeatures = new WeakMap<MeshGroup, Map<string, Feature3D>>();

/** Подпись версии объекта для рендера: геометрия, теги и роль в здании. */
function shapeSig(f: Feature3D): string {
  // Входы тоже: по ним в стене режутся ниши (ширина — по типу входа)
  // И арки: правка оси пути (в том числе превью «Формы») меняет вырез в объёме
  return JSON.stringify([f.kind, f.hasParts, f.renderFacadeHeight, f.tags, f.polygons, f.entrances, f.windows, passagesFor(f)]);
}

/** Оболочка группы для планов этажей: та же, пока не менялись треугольники, скрытые и висящие части. */
function planShell(g: MeshGroup): Shell {
  const bases = g.items.map((it) => it.full?.positions ?? it.positions);
  const sig = `${[...g.hidden].sort().join(',')}|${[...g.flat].sort().join(',')}|${[...g.lift ?? []].map(([k, v]) => `${k}:${v}`).join(',')}`;
  const hit = g.planShell;
  if (hit && hit.sig === sig && hit.bases.length === bases.length && hit.bases.every((b, i) => b === bases[i])) return hit.shell;
  const shell = buildShell(g);
  g.planShell = { bases, sig, shell };
  return shell;
}

/** Кусок крышки под скатом: кольца и высота (undefined — по скату в каждой вершине). */
type CapPiece = { o: Pt[]; hs: Pt[][]; z?: number };
/** Крышки стен под скатом, разрезанные на ячейки: по оболочке и стене — при перестройке этажа не режем заново. */
const capCellsCache = new WeakMap<Shell, Map<string, CapPiece[]>>();

/** Куски стен под оболочкой: те же стены считаются и для каждого видимого сквозь второй свет этажа, и при каждом переключении. */
const shellPiecesCache = new WeakMap<Shell, Map<string, [number, number, number, number][]>>();

/** Стена a→b от пола z0 до top под оболочкой: куски [t0, t1, верх в t0, верх в t1]; где крыша ниже пола — стены нет. */
function shellPieces(shell: Shell | undefined, ax: number, ay: number, bx: number, by: number, z0: number, top: number): [number, number, number, number][] {
  const len = Math.hypot(bx - ax, by - ay);
  if (!shell || len < 1e-6) return [[0, 1, top, top]];
  const memo = shellPiecesCache.get(shell) ?? shellPiecesCache.set(shell, new Map()).get(shell)!;
  const key = `${ax},${ay},${bx},${by},${z0},${top}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const pieces = shellPiecesImpl(shell, ax, ay, bx, by, z0, top, len);
  if (memo.size > 200000) memo.clear();
  memo.set(key, pieces);
  return pieces;
}

function shellPiecesImpl(shell: Shell, ax: number, ay: number, bx: number, by: number, z0: number, top: number, len: number): [number, number, number, number][] {
  const ts = [0, ...shell.breaks(ax, ay, bx, by), 1].filter((t, i, a) => i === 0 || t - a[i - 1] > 1e-9);
  const h = (t: number) => shell.at(ax + (bx - ax) * t, ay + (by - ay) * t, z0, true) ?? top;
  const pieces: [number, number, number, number][] = [];
  const push = (t0: number, t1: number, za: number, zb: number) => {
    const last = pieces[pieces.length - 1];
    // Продолжение без излома — тем же куском (необрезанная стена остаётся одной)
    if (last && Math.abs(last[1] - t0) < 1e-9 && Math.abs(last[3] - za) < 1e-6
      && Math.abs((last[3] - last[2]) / (last[1] - last[0]) - (zb - za) / (t1 - t0)) * len < 1e-4) { last[1] = t1; last[3] = zb; return; }
    pieces.push([t0, t1, za, zb]);
  };
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i], t1 = ts[i + 1];
    // Крыша над промежутком между изломами — линейна: берём её у концов изнутри (скачок на контуре части — снаружи)
    // Отступ — больше допуска контура части (SHELL_EDGE_TOL): иначе конец стены, упёртый в соседнюю высокую часть,
    // брал её высоту, и верх стены шёл клином от неё до следующего излома
    const e = Math.min(2 * SHELL_EDGE_TOL / len, (t1 - t0) / 4);
    const h0 = h(t0 + e), h1 = h(t1 - e);
    const k = (h1 - h0) / (t1 - t0 - 2 * e);
    let hA = h0 - k * e, hB = h1 + k * e;
    // A height jump between flat parts is a step, not an inclined roof.
    // Extrapolating across it can put the wall below its floor and open a slit.
    const hm=h((t0+t1)/2);
    if(Math.abs(h0-h1)>.05&&(Math.abs(hm-h0)<1e-6||Math.abs(hm-h1)<1e-6))hA=hB=hm;
    // Плоская кровля нижней части на уровне пола или ниже (терраса, балкон на ней): стена стоит на крыше, а не под
    // скатом — во всю высоту этажа
    if (Math.max(hA, hB) <= z0 + 0.05 && Math.abs(hA - hB) < 0.05) hA = hB = top;
    const cuts = [t0, t1];
    for (const lvl of [top, z0]) if ((hA - lvl) * (hB - lvl) < 0) cuts.push(t0 + ((t1 - t0) * (lvl - hA)) / (hB - hA));
    cuts.sort((p, q) => p - q);
    const zAt = (t: number) => Math.max(z0, Math.min(top, hA + ((hB - hA) * (t - t0)) / (t1 - t0)));
    for (let j = 0; j + 1 < cuts.length; j++) {
      const u0 = cuts[j], u1 = cuts[j + 1];
      if (u1 - u0 < 1e-9 || zAt((u0 + u1) / 2) <= z0 + 0.05) continue;
      push(u0, u1, zAt(u0), zAt(u1));
    }
  }
  return pieces;
}

export type SnapKind = 'lidar' | 'level' | 'vertex' | 'midpoint' | 'center' | 'shape' | 'grid' | 'perpendicular' | 'edge' | 'extension' | 'corner' | 'tracking' | 'tracked' | 'intersection';
/** Ключ привязки к узлу сетки основания: фильтр snapAt пропускает его, если инструменту нужна и сетка. */
export const GRID_SNAP_KEY = '@grid';
/** axis, dist — у оси откладывания: номер оси якоря и расстояние от него со знаком. */
interface SnapPoint { filletRadius?: number; kind: SnapKind; key: string; p: THREE.Vector3; label?: string; axis?: number; dist?: number; /** Второй объект пересечения: точка — только если проходят оба. */ also?: string }
/**
 * Нарисованные вырезы под эскалаторы: внутренние кольца полов этажа, в которых лежит середина эскалатора.
 * Такие эскалаторы автовырез не получают (он — запасной), а кольцо прорезает плиту.
 */
function drawnEscalatorOpenings<E extends { line: Pt[] }>(items: IndoorItem[], escalators: E[], toLocal: (p: LonLat) => Pt): { auto: E[]; rings: Pt[][] } {
  const inners = items.filter(it => !it.line && ['level', 'area', 'corridor', 'room'].includes(it.kind))
    .flatMap(it => it.polygons.flatMap(p => p.inners.map(r => r.map(toLocal))));
  const rings = new Set<Pt[]>();
  const auto = escalators.filter(e => {
    const a = e.line[0], b = e.line[e.line.length - 1], m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const r = inners.find(r => pointInLocalRing(m, r));
    if (r) rings.add(r);
    return !r;
  });
  return { auto, rings: [...rings] };
}
export interface SnapEdge { key: string; a: THREE.Vector3; b: THREE.Vector3 }
/** Привязка под курсором: тип, объект, точка (в метрах сцены режима и географически) и положение на экране. */
/** along — у продолжения ребра: конец ребра, от которого идёт продолжение (для пунктира). */
/**
 * Параметры поиска привязки: from — последняя точка инструмента (перпендикуляры); noEdge — без точек на рёбрах;
 * skip — какие точки (и рёбра с таким концом) не брать; extra — свои точки инструмента (например, середины сторон
 * до правки), наравне с точками сцены.
 */
export interface SnapOpts {
  from?: THREE.Vector3; noEdge?: boolean;
  /** Направление линии от from (ось, зафиксированная Shift); без него — от from к курсору. */
  dir?: THREE.Vector3;
  skip?: (p: THREE.Vector3, key: string, kind: SnapKind) => boolean;
  extra?: { kind: SnapKind; key: string; p: THREE.Vector3; label?: string; filletRadius?: number }[];
  /** Свои рёбра инструмента (контур, который ведут): «на ребре», перпендикуляр, продолжения. */
  extraEdges?: { a: THREE.Vector3; b: THREE.Vector3; key: string }[];
}
/** filletRadius — радиус распознанного филе у привязки к центру его окружности. */
export interface SnapHit { filletRadius?: number; kind: SnapKind; key: string; local: THREE.Vector3; lngLat: LngLat; altitude: number; point: [number, number]; along?: THREE.Vector3; label?: string; /** У оси откладывания — расстояние от якоря со знаком. */ dist?: number }
const SNAP_RADIUS_PX = 12;
/** Длина стрелок осей в начале координат здания, м — одна клетка сетки. */
const AXES_PX = 56;
/** Длина стрелок осей у точки захвата инструментов, м. */
const TOOL_AXES_PX = 72;
/** Начало координат здания — бледнее значка инструмента. */
const FAINT_AXES_OPACITY = 0.7;
/** Привязки выделенного объекта «ближе» на столько px. */
const SNAP_SELECTED_BONUS_PX = 8;
/** Заслонённые привязки «дальше» на столько px — выигрывают, только если видимых рядом нет. */
const SNAP_HIDDEN_PENALTY_PX = 100;
/** Точка на ребре — последней: курсор у ребра почти всегда, она не должна перебивать вершины и середины. */
const SNAP_PRIORITY: Record<SnapKind, number> = { lidar: 0, vertex: 0, midpoint: 1, perpendicular: 1, shape: 1, grid: 2, center: 2, extension: 4, corner: 1, edge: 3, tracked: 0, tracking: 2, level: 1, intersection: 0.5 };
/** Как далеко за конец ребра тянется его продолжение, м. */
const EXTENSION_M = 30;
/** Продолжение ловит курсор ближе обычного (px): иначе срабатывает почти везде вокруг здания. */
const EXTENSION_RADIUS_PX = 6;
/** Сколько держать курсор над ребром, чтобы включить привязку к его продолжению, мс. */
const EXTENSION_ARM_MS = 1000;
/** Через сколько после последнего использования привязка к продолжению ребра гаснет, мс. */
const EXTENSION_TTL_MS = 4000;
/** Курсор «над ребром» — ближе этого к нему на экране, px. */
const EXTENSION_HOVER_PX = 6;
/** Сколько держать курсор над вершиной, чтобы откладывать от неё по осям, мс. */
const TRACK_ARM_MS = 1000;
/** Длина осей откладывания в обе стороны от якоря, м. */
const TRACK_M = 100;
/** Ось откладывания ловит курсор ближе этого, px. */
const TRACK_RADIUS_PX = 8;
/** Шаг сетки основания режима здания, м. */
const GRID_STEP = 10;

/**
 * Точки привязки здания: вершины контуров внизу и на верху стен, вершины крыши выше стен, середины рёбер (нижних, верхних
 * и вертикальных) и центры габаритов объектов. Крыши пока не учитываются, кроме конька в центре.
 */
/** floors — отметки полов этажей: точки на вертикальных рёбрах и серединах сторон стен на этих высотах. */
/** Current floor geometry plus columns from a lower plan that physically continue through this floor. */
export function indoorFloorSnapItems(level: IndoorLevel | undefined): IndoorItem[] {
  if (!level) return [];
  const items = [...level.items, ...level.outlines ?? []];
  const have = new Set(items.map(it => it.key));
  for (const below of level.below ?? []) for (const it of below.items) {
    if (it.kind !== 'column' || it.cutOnly || have.has(it.key) || it.z >= level.floor - 1e-3
      || wallTopOf(it, below.cut) <= level.floor + 1e-3) continue;
    items.push({ ...it, z: level.floor }); have.add(it.key);
  }
  return items;
}

function collectSnaps(g: MeshGroup, floors: number[] = [], planFloor?: number): { points: SnapPoint[]; edges: SnapEdge[] } {
  const out: SnapPoint[] = [];
  const edges: SnapEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (key: string, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    // Повтор ребра у того же объекта — одно (в любом направлении). Общие рёбра соседних частей — у каждой свои:
    // инструмент может исключить свой объект (перемещение), и общее ребро не должно пропасть вместе с ним
    const p = `${ax.toFixed(2)}:${ay.toFixed(2)}:${az.toFixed(2)}`, q = `${bx.toFixed(2)}:${by.toFixed(2)}:${bz.toFixed(2)}`;
    const id = `e:${key}:${p < q ? p + q : q + p}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ key, a: new THREE.Vector3(ax, ay, az), b: new THREE.Vector3(bx, by, bz) });
  };
  const add = (kind: SnapKind, key: string, x: number, y: number, z: number, label?: string, filletRadius?: number) => {
    // Повтор точки у того же объекта — одна; общие вершины соседних частей — у каждой своя (см. addEdge)
    const id = `${kind}:${key}:${x.toFixed(2)}:${y.toFixed(2)}:${z.toFixed(2)}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ kind, key, p: new THREE.Vector3(x, y, z), label, filletRadius });
  };
  for (const it of g.items) {
    if (it.box.isEmpty() || g.hidden.has(it.feature.key)) continue;
    const key = it.feature.key;
    const z0 = it.box.min.z;
    const heights = computeHeights(it.tags);
    // Flat open roofs get a slab in prepItem; its top is above the tagged elevation.
    const z1 = roofOnlyPart(it.tags) && heights.roofShape === 'flat'
      ? it.box.max.z
      : Math.max(z0, Math.min(heights.wallTop, it.box.max.z));
    const levels = z1 - z0 > 0.05 ? [z0, z1] : [z0]; // у плоских следов — один уровень
    // A tall column intersects every occupied floor, not only its base and top.
    // Give the active floor real vertex/midpoint/edge snaps, independent of the optional “levels” snap kind.
    if (planFloor !== undefined && (it.tags['building:part'] === 'column' || it.tags.indoor === 'column')
      && planFloor > z0 + 1e-3 && planFloor < z1 - 1e-3) levels.push(planFloor);
    for (const p of it.feature.polygons) {
      for (const ring of [p.outer, ...p.inners]) {
        const pts = ring.map(g.toLocal);
        // Тот же разбор, что в Arc/Fillet: центры окружностей распознанных
        // дуг и скруглений доступны всем инструментам на обеих крышках.
        const circle = detectCircle(pts);
        const centers = circle ? [{ center: circle.center, filletRadius: undefined }] : detectRingArcs(pts).flatMap(({ start, chain, sagitta, fillet }) => {
          const fit = fitArcCircle(chain);
          if (!fit) return [];
          const recognized = fillet && filletCornerFromArc(pts[(start - 1 + pts.length) % pts.length], chain,
            pts[(start + chain.length) % pts.length], sagitta);
          return [{ center: fit.center, filletRadius: recognized ? fit.radius : undefined }];
        });
        for (const { center: [x, y], filletRadius } of centers) for (const z of levels) add('center', key, x, y, z, undefined, filletRadius);
        for (let i = 0; i < pts.length; i++) {
          const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
          for (const z of levels) {
            add('vertex', key, ax, ay, z);
            add('midpoint', key, (ax + bx) / 2, (ay + by) / 2, z);
            addEdge(key, ax, ay, z, bx, by, z);
          }
          if (levels.length > 1) { add('midpoint', key, ax, ay, (z0 + z1) / 2); addEdge(key, ax, ay, z0, ax, ay, z1); } // вертикальное ребро
          for (const z of floors) if (z > z0 + 0.05 && z < z1 - 0.05) { add('level', key, ax, ay, z); add('level', key, (ax + bx) / 2, (ay + by) / 2, z); }
        }
      }
      // Центр фигуры: прямоугольник, правильный многоугольник, окружность — внизу и вверху стен
      const shape = shapeOf(p.outer.map(g.toLocal));
      if (shape) for (const z of levels) add('shape', key, shape.c[0], shape.c[1], z, shape.label);
    }
    // Вершины, которых нет в контуре: сгенерированная крыша (конёк, вершина пирамиды и т. п.)
    const pos = it.positions;
    for (let i = it.wallVertices * 3; i < pos.length; i += 3) {
      if (pos[i + 2] > z1 + 0.05) add('vertex', key, pos[i], pos[i + 1], pos[i + 2]);
    }
    const c = it.box.getCenter(new THREE.Vector3());
    add('center', key, c.x, c.y, c.z);
  }
  // Пересечения рёбер разных частей без общей вершины
  for (const x of edgeIntersections(edges)) out.push({ kind: 'intersection', key: x.keys[0], also: x.keys[1], p: new THREE.Vector3(x.p.x, x.p.y, x.p.z) });
  return { points: out, edges };
}

/** Отступ начала координат от угла bbox наружу по x и y, м. */
const ORIGIN_OFFSET = 5;
const AXIS_DIM_COLOUR = 0x9ca3af;
/** Длина направляющей зафиксированной оси в каждую сторону, м. */
const LOCK_GUIDE_M = 300;
/** Насколько видны оси начала координат сквозь модель (доля обычной непрозрачности). */
const OCCLUDED_AXES_OPACITY = 0.2;
const AXIS_COLOURS = [0xd43a3a, 0x3fa34d, 0x3a52b4]; // x, y, z — как в 3D-редакторах

/**
 * Обозначение начала координат: оси x/y/z стрелками в положительную сторону, отрицательные — тонкой линией.
 * Значок инструмента рисуется поверх геометрии (без проверки глубины), чтобы не терялся за стенами;
 * occluded (начало координат на сетке) — модель его закрывает, а сквозь неё он лишь слегка просвечивает.
 */
/**
 * Треугольники плоской грани из колец (метры сцены): плоскость — по первому кольцу (метод Ньюэлла), кольцо внутри
 * другого — дыра в нём. undefined — колец нет или они вырождены.
 */
function planarFill(rings: THREE.Vector3[][]): THREE.BufferGeometry | undefined {
  const first = rings.find((r) => r.length >= 3);
  if (!first) return;
  const n = new THREE.Vector3();
  first.forEach((p, i) => {
    const q = first[(i + 1) % first.length];
    n.x += (p.y - q.y) * (p.z + q.z); n.y += (p.z - q.z) * (p.x + q.x); n.z += (p.x - q.x) * (p.y + q.y);
  });
  if (n.lengthSq() < 1e-12) return;
  n.normalize();
  const u = new THREE.Vector3().crossVectors(Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0), n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const flat = rings.filter((r) => r.length >= 3).map((r) => ({ pts3: r, pts: r.map((p) => new THREE.Vector2(p.dot(u), p.dot(v))) }));
  const inside = (q: THREE.Vector2, r: THREE.Vector2[]) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i].y > q.y) !== (r[j].y > q.y) && q.x < ((r[j].x - r[i].x) * (q.y - r[i].y)) / (r[j].y - r[i].y) + r[i].x) c = !c;
    }
    return c;
  };
  const positions: number[] = [];
  flat.forEach((ring, i) => {
    if (flat.some((o, j) => j !== i && inside(ring.pts[0], o.pts))) return; // дыра — уйдёт в свой внешний контур
    const holes = flat.filter((o, j) => j !== i && inside(o.pts[0], ring.pts));
    const all = [ring, ...holes];
    const verts = all.flatMap((r) => r.pts3);
    for (const t of THREE.ShapeUtils.triangulateShape(ring.pts, holes.map((h) => h.pts))) {
      for (const k of t) positions.push(verts[k].x, verts[k].y, verts[k].z);
    }
  });
  if (!positions.length) return;
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
}

/**
 * Стрелки осей постоянного экранного размера: геометрия единичной длины в дочерней группе, которую каждый кадр
 * масштабирует scaleGizmos (длина стрелки — px пикселей при любом приближении). Направляющая зафиксированной оси —
 * в метрах, не масштабируется. faint — бледнее (начало координат здания не спорит со значком инструмента).
 */
function axesGizmo(frame: LocalFrame, opts: { px: number; z?: number; locked?: number; occluded?: boolean; free?: readonly number[]; faint?: boolean; /** Рисовать только эти оси (окно — две оси плоскости стены). */ only?: readonly number[] }): THREE.Object3D {
  const { locked, occluded = false, free } = opts;
  const len = 1, r = len * 0.012, head = len * 0.12;
  const root = new THREE.Group();
  // Базис: x, y — оси здания на земле, z — вверх
  root.matrixAutoUpdate = false;
  root.matrix.makeBasis(
    new THREE.Vector3(frame.x[0], frame.x[1], 0), new THREE.Vector3(frame.y[0], frame.y[1], 0), new THREE.Vector3(0, 0, 1),
  ).setPosition(frame.origin[0], frame.origin[1], opts.z ?? 0);
  const arrows = new THREE.Group();
  root.add(arrows);
  root.userData.gizmo = { px: opts.px, origin: new THREE.Vector3(frame.origin[0], frame.origin[1], opts.z ?? 0), arrows };
  const fade = opts.faint ? FAINT_AXES_OPACITY : 1;
  const dirs = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const up = new THREE.Vector3(0, 1, 0); // цилиндр и конус в three.js вытянуты по y
  dirs.forEach((d, i) => {
    if (opts.only && !opts.only.includes(i)) return;
    // Ось зафиксирована — остальные серые и бледные; free — по каким осям вообще можно двигать (остальные серые)
    const dim = locked !== undefined ? locked !== i : !!free && !free.includes(i);
    const colour = dim ? AXIS_DIM_COLOUR : AXIS_COLOURS[i];
    const mat = new THREE.MeshBasicMaterial({ color: colour, depthTest: false, depthWrite: false, transparent: true, opacity: (dim ? 0.45 : 1) * fade });
    const q = new THREE.Quaternion().setFromUnitVectors(up, d);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len - head, 8), mat);
    shaft.quaternion.copy(q);
    shaft.position.copy(d).multiplyScalar((len - head) / 2);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(head * 0.35, head, 12), mat);
    tip.quaternion.copy(q);
    tip.position.copy(d).multiplyScalar(len - head / 2);
    const neg = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), d.clone().multiplyScalar(-len * 0.6)]),
      new THREE.LineBasicMaterial({ color: colour, depthTest: false, depthWrite: false, transparent: true, opacity: (dim ? 0.25 : 0.5) * fade }),
    );
    // Зафиксированная ось — длинная направляющая в обе стороны
    if (locked === i) {
      const guide = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([d.clone().multiplyScalar(-LOCK_GUIDE_M), d.clone().multiplyScalar(LOCK_GUIDE_M)]),
        new THREE.LineBasicMaterial({ color: colour, depthTest: false, depthWrite: false, transparent: true, opacity: 0.6 }),
      );
      guide.renderOrder = 1001;
      root.add(guide);
    }
    for (const o of [shaft, tip, neg]) {
      o.renderOrder = 1001;
      arrows.add(o);
      if (!occluded) continue;
      // Видимая часть — с проверкой глубины; закрытая моделью — бледной копией поверх
      // (материал у стержня и наконечника общий — копия со своими параметрами)
      const mat = o.material as THREE.Material;
      const ghostMat = mat.clone();
      Object.assign(ghostMat, { depthTest: false, opacity: mat.opacity * OCCLUDED_AXES_OPACITY });
      const ghost = o.clone() as typeof o;
      (ghost as THREE.Mesh).material = ghostMat;
      ghost.renderOrder = 1002;
      arrows.add(ghost);
      mat.depthTest = true;
    }
  });
  return root;
}
const GRID_COLOUR = 0xc9c6bf;

function groupBox(g: MeshGroup): THREE.Box3 {
  if (!g.mesh) return new THREE.Box3();
  const geom = g.mesh.geometry;
  if (!geom.boundingBox) geom.computeBoundingBox();
  return geom.boundingBox!;
}

const rendered = (it: Item): RenderedFeature => ({ feature: it.feature, roofApproximated: it.roofApproximated });

/** Теги Simple 3D, задающие объём: с ними подземный объект рисуем (автор явно задал его форму). */
const S3D_TAGS = ['height', 'min_height', 'building:levels', 'building:min_level', 'roof:shape', 'roof:height', 'roof:levels'];

/**
 * Рисуем ли здание (контур с частями — да, но плоским следом, см. buildItem): подземное (location=underground) без тегов
 * Simple 3D — тоже нет: иначе парковки и переходы под площадями торчат над землёй дефолтной коробкой.
 */
function shouldRender(f: Feature3D): boolean {
  return !isHiddenUnderground(f);
}

/** Подземное здание, которое не рисуем объёмом (на карте — пунктирный контур на поверхности). */
export function isHiddenUnderground(f: Feature3D): boolean {
  return f.tags.location === 'underground' && !S3D_TAGS.some((t) => f.tags[t] !== undefined);
}

/** Для лога медленных зданий: ключ, форма крыши, число вершин и полигонов. */
function describeFeature(f: Feature3D): string {
  const vertices = f.polygons.reduce((n, p) => n + p.outer.length + p.inners.reduce((m, r) => m + r.length, 0), 0);
  const holes = f.polygons.reduce((n, p) => n + p.inners.length, 0);
  return `${f.key}, roof:shape=${f.tags['roof:shape'] ?? 'flat'}, вершин ${vertices}, полигонов ${f.polygons.length}, дыр ${holes}`;
}

/** Стекло: голубовато-бирюзовое, полупрозрачное; без цветов — светлее. */
const GLASS = new THREE.Color('#7fc4cc');
const GLASS_MONO = new THREE.Color('#bfe3e6');
/** Явный цвет стекла (#51): при прозрачности 0.45 чистый цвет тонет в фоне — немного разбавляем голубым стеклом. */
function glassTint(tag: string | undefined): THREE.Color | undefined {
  if (!tag) return undefined;
  return parseColour(tag).clone().lerp(GLASS, 0.25);
}
// Отодвинуто дальше сплошных граней (MATERIAL: 1/1): стекло в одной плоскости со сплошной стеной под ней не мерцает
const RAIL_MATERIAL = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const BALLAST_RGB = [0.55, 0.52, 0.48], RAIL_RGB = [0.33, 0.34, 0.37];
/** Колея: половина расстояния между рельсами, м (1520 мм; узкоколейка — 750). */
const railHalfGauge = (rail: string) => (rail === 'narrow_gauge' ? 0.375 : rail === 'miniature' ? 0.2 : 0.76);

/**
 * Рельсы под арками с railway=*: балластная призма и две нитки по оси пути, на низу объекта. Путь — один раз,
 * хотя арка режет несколько частей.
 */
function buildPassageRails(g: MeshGroup) {
  const pos: number[] = [], col: number[] = [];
  const seen = new Set<number>();
  const quad = (rgb: number[], a: number[], b: number[], c: number[], d: number[]) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) col.push(...rgb);
  };
  for (const it of g.items) {
    if (g.hidden.has(it.feature.key)) continue;
    for (const p of it.passage?.ways ?? []) {
      if (!p.rail || seen.has(p.id)) continue;
      seen.add(p.id);
      const z0 = p.min ?? 0, top = z0 + 0.12, rh = 0.15, gauge = railHalfGauge(p.rail);
      const half = Math.min(Math.max(gauge + 0.9, 1), ((p.width ?? 4) - 0.4) / 2);
      for (let i = 0; i + 1 < p.line.length; i++) {
        const [ax, ay] = p.line[i], [bx, by] = p.line[i + 1], l = Math.hypot(bx - ax, by - ay);
        if (l < 1e-3) continue;
        const nx = -(by - ay) / l, ny = (bx - ax) / l;
        const at = (o: number, t: 0 | 1, z: number) => [t ? bx + nx * o : ax + nx * o, t ? by + ny * o : ay + ny * o, z];
        // Балласт: верх и откосы
        quad(BALLAST_RGB, at(half, 0, top), at(-half, 0, top), at(-half, 1, top), at(half, 1, top));
        quad(BALLAST_RGB, at(half, 0, top), at(half, 1, top), at(half + 0.2, 1, z0 + 0.01), at(half + 0.2, 0, z0 + 0.01));
        quad(BALLAST_RGB, at(-half, 0, top), at(-half, 1, top), at(-half - 0.2, 1, z0 + 0.01), at(-half - 0.2, 0, z0 + 0.01));
        for (const off of [gauge, -gauge]) {
          const o1 = off + 0.04, o2 = off - 0.04;
          quad(RAIL_RGB, at(o1, 0, top + rh), at(o1, 1, top + rh), at(o2, 1, top + rh), at(o2, 0, top + rh));
          quad(RAIL_RGB, at(o1, 0, top), at(o1, 1, top), at(o1, 1, top + rh), at(o1, 0, top + rh));
          quad(RAIL_RGB, at(o2, 0, top), at(o2, 1, top), at(o2, 1, top + rh), at(o2, 0, top + rh));
        }
      }
    }
  }
  if (!pos.length) return;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  geom.computeVertexNormals();
  g.rails = new THREE.Mesh(geom, RAIL_MATERIAL);
  g.rails.frustumCulled = false;
  g.scene.add(g.rails);
}

const GLASS_MATERIAL = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.45, depthWrite: false,
  side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });

/** Цвет перекрытий (срезов этажей) внутри здания. */
const FLOOR_SLAB = new THREE.Color(0xffffff);
/** Стекло окна в нише: тёмное, с холодным оттенком; на монохромной карте — серое. */
const WINDOW_PANE = new THREE.Color(0x9ca4ab);

/** Отступ плиты от низа и верха стен, м: у самого края плита совпала бы с дном или крышей. */
const SLAB_MARGIN = 0.3;

/**
 * Высоты полов этажей здания (та же раскладка, что у планов этажей) — задаёт main; undefined — здание без
 * раскладки (одиночное), тогда плиты считаются по тегам самой части.
 */
/** Высота пола и пустоты второго света в перекрытии на ней (lon/lat). */
export interface SlabLevel { z: number; holes: LonLat[][][] }
let levelGridFor: (f: Feature3D) => SlabLevel[] | undefined = () => undefined;
export function setLevelGrid(fn: (f: Feature3D) => SlabLevel[] | undefined) { levelGridFor = fn; }

/** Плиты перекрытий между этажами: по раскладке этажей здания, иначе по building:levels (с min_level); без этажности — нет. */
function slabLevels(h: Heights, tags: Record<string, string>, grid?: SlabLevel[]): SlabLevel[] {
  if (grid?.length) return grid.filter(({ z }) => z > h.min + SLAB_MARGIN && z < h.wallTop - SLAB_MARGIN);
  const span = h.wallTop - h.min;
  const levels = Number(tags['building:levels']), minLevel = Number(tags['building:min_level'] ?? 0) || 0;
  // Этажность не указана — перекрытий не выдумываем; указана с ошибкой (building:levels не больше
  // building:min_level) — тоже не угадываем
  if (tags['building:levels'] === undefined || !Number.isFinite(levels) || levels - minLevel < 1) return [];
  const count = Math.round(levels - minLevel);
  if (count < 2 || span / count < 1.5) return [];
  return Array.from({ length: count - 1 }, (_, i) => ({ z: h.min + span * (i + 1) / count, holes: [] }));
}

function floorSlabs(g: MeshGroup, polys: LocalPolygon[], levels: SlabLevel[], key: string, box: THREE.Box2): number[] {
  const out: number[] = [];
  for (const { z, holes } of levels) {
    // Крыша нижней части уже закрывает эту плоскость. Оставляем плиту за пределами крыши.
    let slab = subtractFaces(polys, slabRoofContacts(g, key, z, box)) ?? polys;
    if (holes.length && slab.length) {
      const ring = (p: LonLat[][]) => p.map((r) => { const pts = r.map(g.toLocal); return [...pts, pts[0]]; });
      try {
        slab = fromClip(polygonClipping.difference(toClip(slab), ...holes.map(ring)));
      } catch { /* вырожденная геометрия — оставляем плиту без выреза */ }
    }
    out.push(...bottomTriangles(slab, z));
  }
  return out;
}

const isGlass = (v: string | undefined) => !!v && v.split(';')[0].trim().toLowerCase() === 'glass';

/** Выключатель стекла в настройках графики (одна сцена на страницу — достаточно модульного флага). */
let glassEnabled = true;

/** Диапазоны вершин здания, рисуемые стеклом: [от, до). */
/** Вершины стеклянного буфера части по порядку: стены (подрезанные соседями, если посчитано) и крыша. */
function glassParts(it: Item): Float32Array[] {
  return glassRanges(it).map(([a, b]) => glassWallRange(it, a) && it.glassPlanTrim?.src === it.positions ? it.glassPlanTrim.walls
    : glassWallRange(it, a) && it.glassTrim?.src === it.positions ? it.glassTrim.walls : it.positions.subarray(a * 3, b * 3));
}

/** Диапазон стекла с начала a — стены (а не крыша): у части без стен (building:part=roof) крыша тоже начинается с 0 (#91). */
function glassWallRange(it: Item, a: number): boolean {
  return a === 0 && it.glassWalls && it.wallVertices > 0;
}

function glassRanges(it: Item): [number, number][] {
  const n = it.positions.length / 3, out: [number, number][] = [];
  if (!glassEnabled) return out;
  if (it.glassWalls && it.wallVertices) out.push([0, it.wallVertices]);
  if (it.glassRoof && n - it.floorVertices > it.wallVertices) out.push([it.wallVertices, n - it.floorVertices]);
  return out;
}

/**
 * Бюджет расчёта оболочки здания в режиме этажей, мс — страховка: дальше грани остаются как есть. Храм из ~450 частей
 * (relation/3224486) считается около 1.5 с, 600 мс ему не хватало.
 */
/** Сколько вариантов оболочки (этажей) держать посчитанными. */
const SHELL_CACHES = 6;
/** Порция обрезки граней оболочки за кадр, мс: остальное досчитывается в следующих кадрах (continueShell). */
const SHELL_BUDGET_MS = 40;

/** Объект закрывает собой грани соседей в оболочке: объём с высотой (не навес building:part=roof, не плоский след). */
/** Прямоугольник треугольников в плане: [x0, y0, x1, y1]. */
/** Грани части после обрезки: стены, крыша и плиты (их число вершин не меняется — убранное вырожденными). */
function composeTrim(full: { positions: Float32Array }, floorVertices: number, r: TrimResult): { positions: Float32Array; wallVertices: number } {
  const end = full.positions.length / 3 - floorVertices;
  let floors: ArrayLike<number> = full.positions.subarray(end * 3);
  if (r.cut.length <= floors.length) { const f = new Float32Array(floors.length); f.set(r.cut); floors = f; }
  const pos = new Float32Array(r.walls.length + r.roof.length + floorVertices * 3);
  pos.set(r.walls, 0);
  pos.set(r.roof, r.walls.length);
  pos.set(floors, r.walls.length + r.roof.length);
  return { positions: pos, wallVertices: r.walls.length / 3 };
}

function positionsBox(pos: ArrayLike<number>): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < pos.length; i += 3) {
    if (pos[i] < b[0]) b[0] = pos[i];
    if (pos[i] > b[2]) b[2] = pos[i];
    if (pos[i + 1] < b[1]) b[1] = pos[i + 1];
    if (pos[i + 1] > b[3]) b[3] = pos[i + 1];
  }
  return b;
}

/** positions — по каким граням судить (оболочка — по исходным: обрезанная целиком часть всё равно объём для соседей). */
function shellSolid(g: MeshGroup, it: Item, positions = it.positions): boolean {
  return (!g.hidden.has(it.feature.key) || g.shellKeep.has(it.feature.key)) && !strokeOnly(g, it) && !thinItem(it) && !isRoofPart(it.tags) && positions.length > 0;
}

function isRoofPart(tags: Record<string, string>): boolean {
  return tags['building:part'] === 'roof' || tags.building === 'roof';
}

function roofPartWallMaterial(tags: Record<string, string>): string | undefined {
  return tags['building:material'] ?? tags.material ?? (isRoofPart(tags) ? tags['roof:material'] : undefined);
}

function roofPartBottomless(tags: Record<string, string>): boolean {
  return isRoofPart(tags) && (tags.wall === 'no' || isGlass(roofPartWallMaterial(tags)) || isGlass(tags['roof:material']));
}

/** Контур под частями (и голый контур в режиме здания): только обводка — заливку всё равно закрывают части. */
/** Подсвечиваемая область проблемы проверки. */
export interface IssueArea { key: string; level: 'error' | 'warning'; polygons: Polygon[] }
/** Точки проблемы на контуре объекта key — подсвечиваются вертикальными рёбрами стены в них (дрожание контура). */
export interface IssuePosts { key: string; level: 'error' | 'warning'; points: LonLat[] }

/** Рёбра колец контура объекта на высоте z (пары точек). */
function ringSegments(g: MeshGroup, it: Item, z: number): Float32Array {
  const out: number[] = [];
  for (const p of it.feature.polygons) for (const ring of [p.outer, ...p.inners]) {
    const pts = ring.map(g.toLocal);
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; out.push(a[0], a[1], z, b[0], b[1], z); }
  }
  return new Float32Array(out);
}

/** Площадь объекта в плане, м² (кеш по объекту): при наложении в одной плоскости первым выбирается меньший. */
/**
 * Мелкая тонкая часть (поясок, карниз колонны: тоньше метра, до 4 м²) — деталь, а не крышка над планом: её верх
 * на плане этажа рисуется и над помещением.
 */
function planDetail(g: MeshGroup, it: Item, h: ReturnType<typeof computeHeights>): boolean {
  return h.top - h.min < 1 && itemArea(g, it) < 4;
}
const areaCache = new WeakMap<Item, number>();
function itemArea(g: MeshGroup, it: Item): number {
  let a = areaCache.get(it);
  if (a !== undefined) return a;
  const ring = (r: [number, number][]) => {
    let s = 0;
    const pts = r.map(g.toLocal);
    for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; s += x1 * y2 - x2 * y1; }
    return Math.abs(s) / 2;
  };
  a = it.feature.polygons.reduce((n, p) => n + ring(p.outer) - p.inners.reduce((m, r) => m + ring(r), 0), 0);
  areaCache.set(it, a);
  return a;
}
function strokeOnly(g: MeshGroup, it: Item): boolean {
  return it.feature.hasParts || g.flat.has(it.feature.key);
}
/** Вход на стене: точка у основания (м сцены), направление стены t и наружная нормаль n (единичные), низ z. */
export interface EntrancePlace { id: number; groundMarker?: boolean; p: Pt; t: Pt; n: Pt; z: number; width?: number; /** Высота проёма входа (height), м. */ height?: number; /** Створки входа (door:wings). */ wings?: number; /** Цвет полотна (colour=*). */ colour?: string; /** Низ козырька над входом (covered=yes) от порога, м. */ canopy?: number; /** Окно по тегам (window=*): z — подоконник, высота проёма. */ window?: { height: number; outline?: Pt[]; /** Пол этажа окна, м сцены (подоконник — от него). */ floor?: number } }

/**
 * Контур проёма окна по window:shape и window:top:shape (выпуклый, против часовой): вдоль стены от середины и вверх
 * от подоконника, м; прямоугольник (rectangle, square, неизвестное) — undefined.
 */
export function windowOutline(w: Record<string, string>, width: number, height: number): Pt[] | undefined {
  const shape = (w['window:shape'] ?? '').trim().toLowerCase(), top = (w['window:top:shape'] ?? '').trim().toLowerCase();
  const hw = width / 2, N = 24;
  if (['circle', 'round', 'oval', 'ellipse'].includes(shape)) {
    const out: Pt[] = [];
    for (let k = 0; k < N; k++) { const a = -Math.PI / 2 + (k / N) * Math.PI * 2; out.push([Math.cos(a) * hw, height / 2 + Math.sin(a) * height / 2]); }
    return out;
  }
  const arch = ['semicircle', 'dome', 'round', 'arch'].includes(top) || ['semicircle', 'dome'].includes(shape);
  const pointed = top === 'pointed' || shape === 'pointed';
  if (!arch && !pointed) return;
  // Верх: полукруг радиуса hw или стрельчатая арка (две дуги радиуса width из противоположных пят); низ — прямоугольник
  const rise = Math.min(height, pointed ? width * Math.sqrt(3) / 2 : hw);
  const spring = height - rise, out: Pt[] = [[-hw, 0], [hw, 0]];
  for (let k = 0; k <= N; k++) {
    const u = k / N; // от правой пяты к левой
    if (pointed) {
      // Правая дуга (центр у левой пяты) до вершины, затем левая (центр у правой)
      const half = u <= 0.5, f = half ? u * 2 : (u - 0.5) * 2;
      const ang = half ? f * Math.PI / 3 : Math.PI - Math.PI / 3 + f * Math.PI / 3;
      const cx = half ? -hw : hw, x = cx + Math.cos(ang) * width, y = Math.sin(ang) * width;
      out.push([x, spring + y * (rise / (width * Math.sqrt(3) / 2))]);
    } else {
      const ang = u * Math.PI;
      out.push([Math.cos(ang) * hw, spring + Math.sin(ang) * rise]);
    }
  }
  return out;
}

export type WindowHandle = 'left' | 'right' | 'bottom' | 'top';
/** Захват ручки окна — не дальше стольких пикселей. */
const WINDOW_HANDLE_PX = 9;
const WINDOW_HANDLE_GEO = new THREE.SphereGeometry(0.09, 12, 8);
const WINDOW_HANDLE_MATERIAL = new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false, depthWrite: false });
/** Ручки окна: середины боков, низа (подоконник) и верха — чуть перед фасадом. */
export function windowHandlePoints(e: EntrancePlace): [WindowHandle, THREE.Vector3][] {
  const w = (e.width ?? (e.window ? WINDOW_WIDTH : ENTRANCE_WIDTH)) / 2, h = e.window?.height ?? e.height ?? ENTRANCE_HEIGHT;
  const ox = e.p[0] + e.n[0] * 0.05, oy = e.p[1] + e.n[1] * 0.05;
  const at = (s: number, z: number) => new THREE.Vector3(ox + e.t[0] * s, oy + e.t[1] * s, e.z + z);
  // У входа низ — порог (за его точку вход переносят), ручки там нет
  return [['left', at(-w, h / 2)], ['right', at(w, h / 2)], ...(e.window ? [['bottom', at(0, 0)] as [WindowHandle, THREE.Vector3]] : []), ['top', at(0, h)]];
}

/** Размеры окна по тегам узла: подоконник от пола, высота и ширина проёма, м (window:* или от высоты этажа). */
let windowLevelsFor: (f:Feature3D)=>Map<number,{floor:number;height:number}>|undefined=()=>undefined;
export function setWindowLevels(fn:typeof windowLevelsFor){windowLevelsFor=fn;}
export function placedWindow(w:Record<string,string>,f:Feature3D){
  const n=Number((w.level??'0').split(';')[0]),level=windowLevelsFor(f)?.get(n);
  const size=windowSize(w,level?{height:String(level.height),'building:levels':'1'}:f.tags);
  return {...size,z:(level?.floor??entranceZ(w,f.tags))+size.breast};
}

export function windowSize(w: Record<string, string>, tags: Record<string, string>): { breast: number; height: number; width: number } {
  const { levelH } = levelGrid(tags);
  const m = (k: string, d: number, zero = false) => { const v = parseFloat(w[k] ?? ''); return Number.isFinite(v) && (v > 0 || (zero && v === 0)) ? v : d; };
  // Подоконник 0 — окно от пола (французское, проём колокольни): это значение, а не «не задано»
  return { breast: m('window:breast', WINDOW_BREAST * levelH, true), height: m('window:height', m('height', WINDOW_HEIGHT * levelH)), width: m('window:width', m('width', WINDOW_WIDTH)) };
}

/**
 * Место входа у вершины i кольца r (кольца в метрах сцены, 0 — внешнее): стена — по соседним вершинам
 * (на углу — средняя), наружу — туда, где нет самого объекта.
 */
/**
 * Высота входа, м: у земли; вход с level≠0 — на отметке этого этажа. building:levels считают от земли,
 * вместе с пропущенными building:min_level, — этажи объекта поровну по высоте его стен от земли; без этажности — по 3 м.
 */
/** Козырёк над входом (covered=yes): вынос от стены, толщина, запас по ширине (на обе стороны вместе; у подъезда entrance=staircase — шире), м. */
const CANOPY_DEPTH = 1, CANOPY_THICKNESS = 0.2, CANOPY_EXTRA_WIDTH = 0.5, CANOPY_EXTRA_WIDTH_STAIRCASE = 1, CANOPY_HEIGHT = 2.5;
/**
 * Низ козырька от порога: 2,5 м, но не выше двери + 0,3 м (высокие ворота — над ними, низкая дверь — козырёк ниже)
 * и не выше этажа без 0,2 м (не на окнах второго); не ниже верха двери. Без covered=yes — нет козырька.
 */
export function canopyHeight(door: Record<string, string> | undefined, partTags: Record<string, string>, doorH: number): number | undefined {
  // indoor=yes — вход уже внутри (терминал, галерея): накрыт зданием, козырёк не нужен
  if (door?.covered?.trim().toLowerCase() !== 'yes' || door.tunnel || door.indoor === 'yes') return undefined;
  const { levelH } = levelGrid(partTags);
  return Math.max(doorH + 0.05, Math.min(CANOPY_HEIGHT, doorH + 0.3, levelH - 0.2));
}

export function entranceZ(door: Record<string, string>, tags: Record<string, string>): number {
  const level = parseFloat((door.level ?? '').split(';')[0]);
  if (!Number.isFinite(level) || level === 0) return 0;
  const { base, levelH, minLevel } = levelGrid(tags);
  return base + (level - minLevel) * levelH;
}

/**
 * Этажи объекта по высоте: часть с building:min_level и min_height (верхний ярус) — её этажи от min_level делят
 * её стены от min_height до верха; иначе building:levels — от земли, вместе с пропущенными min_level; без этажности — по 3 м.
 */
export function levelGrid(tags: Record<string, string>): { base: number; levelH: number; minLevel: number } {
  const levels = Number(tags['building:levels']), minLevel = Number(tags['building:min_level']) || 0;
  const h = computeHeights(tags);
  if (minLevel > 0 && levels > minLevel && h.min > 0) return { base: h.min, levelH: (h.wallTop - h.min) / (levels - minLevel), minLevel };
  return { base: 0, levelH: levels > 0 ? h.wallTop / levels : LEVEL_HEIGHT, minLevel: 0 };
}

/** Placement for a window attached to a facade by position rather than vertex id. */
export function facadeWindowPlace(rings:Pt[][],at:Pt,z:number):Omit<EntrancePlace,'id'>|undefined{
 let best:{r:number;i:number;p:Pt;d:number}|undefined;
 rings.forEach((ring,r)=>ring.forEach((a,i)=>{
  const b=ring[(i+1)%ring.length],dx=b[0]-a[0],dy=b[1]-a[1],l2=dx*dx+dy*dy;if(l2<1e-12)return;
  const t=Math.max(0,Math.min(1,((at[0]-a[0])*dx+(at[1]-a[1])*dy)/l2)),p:Pt=[a[0]+t*dx,a[1]+t*dy],d=Math.hypot(p[0]-at[0],p[1]-at[1]);
  if(d<.15&&(!best||d<best.d))best={r,i,p,d};
 }));
 if(!best)return;const {r,i,p}=best;
 const copy=rings.map(ring=>[...ring]);copy[r].splice(i+1,0,p);
 return entrancePlace(copy,r,i+1,z);
}

export function entrancePlace(rings: Pt[][], r: number, i: number, z: number): Omit<EntrancePlace, 'id'> | undefined {
  const ring = rings[r], n = ring.length;
  if (n < 3) return;
  const p = ring[i];
  let a: Pt | undefined, b: Pt | undefined;
  for (let k = 1; k < n && !a; k++) { const q = ring[(i - k + n) % n]; if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) a = q; }
  for (let k = 1; k < n && !b; k++) { const q = ring[(i + k) % n]; if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) b = q; }
  if (!a || !b) return;
  const unit = (x: number, y: number): Pt | undefined => { const l = Math.hypot(x, y); return l > 1e-9 ? [x / l, y / l] : undefined; };
  const u1 = unit(p[0] - a[0], p[1] - a[1]), u2 = unit(b[0] - p[0], b[1] - p[1]);
  if (!u1 || !u2) return;
  const t = unit(u1[0] + u2[0], u1[1] + u2[1]) ?? u2;
  let nrm: Pt = [t[1], -t[0]];
  const probe: Pt = [p[0] + nrm[0] * 0.2, p[1] + nrm[1] * 0.2];
  const inside = pointInLocalRing(probe, rings[0]) && !rings.slice(1).some((h) => pointInLocalRing(probe, h));
  if (inside) nrm = [-nrm[0], -nrm[1]];
  return { p, t, n: nrm, z };
}

/** Объект нулевой толщины (нарисованная часть до выдавливания): рёбер у него нет — обводим контур. */
function thinItem(it: Item): boolean {
  return !it.box.isEmpty() && it.box.max.z - it.box.min.z < 1e-3;
}
const STROKE_COLOUR = new THREE.Color(0x8a8a8a);
const STROKE_SELECTED = new THREE.Color('#2f7cff');
/** Обводка выделенного плоского следа в режиме здания, px, и непрозрачность его заливки. */
const SELECTED_STROKE_PX = 2, SELECTED_FILL_OPACITY = 0.18;
const STROKE_MATERIAL = new THREE.LineBasicMaterial({ vertexColors: true });
/**
 * Обводка лежит в плоскости своей заливки, а заливку плоских объектов THIN_MATERIAL сдвигает к камере — без
 * такого же сдвига она закрыла бы свою обводку. У линий polygonOffset нет: сдвигаем глубину в шейдере.
 */
STROKE_MATERIAL.onBeforeCompile = (shader) => {
  shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  gl_Position.z -= STROKE_DEPTH_BIAS * gl_Position.w;')
    .replace('void main() {', 'const float STROKE_DEPTH_BIAS = 2e-5;\nvoid main() {');
};

/** Высота плоского следа на земле, м: на отметке земли, как в режиме здания (подложка карты не пишет глубину). */
const FOOTPRINT_HEIGHT = 0;
/** Тоньше этого объект считаем нулевой высоты (плоский след); тонкие плиты (8 см, relation/17247078) — объёмом. */
const MIN_THICKNESS = 0.01;
/** Пересечения ближе этого друг к другу по лучу — одна поверхность (совпадающие грани разных объектов), м. */
const TIE_DEPTH = 0.02;

/** Поднимать здания без высоты и этажей на высоту по умолчанию (настройка «Поднимать здания с дефолтной высотой»). */
let raiseDefault = true;
/** Ниши окон (window=* на контуре) — флаг графики windows. */
let windowsEnabled = false;
/** Сгенерированные окна на фасадах без разметки — флаг графики windowsAuto. */
let windowsAuto = false;
/** В режиме здания окна только у него, без соседей — флаг графики windowsNeighbours (снят). */
let focusOnlyWindows = true;
/** Открыт режим здания (сцена FOCUS_GROUP). */
let focusSceneOn = false;
/** Окно по умолчанию (как в OSM2World): ширина, м; высота и подоконник — доли высоты этажа; глубина ниши, м. */
const WINDOW_WIDTH = 1, WINDOW_HEIGHT = 0.5, WINDOW_BREAST = 0.3, WINDOW_DEPTH = 0.15;
/** Сгенерированное окно — накладное стекло на таком расстоянии перед стеной, м (3 см тонули в стене при приближении — точности глубины не хватало). */
const PANE_OFFSET = 0.1;
/** Вход соседней части (часто — на нависающем контуре над отступившей стеной): окна не ставятся в пределах стольких м от его плоскости. */
const NEIGHBOUR_DOOR_REACH = 3;

/** Унаследованные частью теги (цвета, форма крыши, материалы контура/отношения) — задаёт main. */
let inheritFor: (f: Feature3D) => Record<string, string> | undefined = () => undefined;
/** Отметка основания объекта над уровнем моря (рельеф); 0 — рельеф выключен. */
let groundFor: (f: Feature3D) => number = () => 0;
/** Нижняя отметка рельефа под объектом: до неё от основания — фундамент. */
let footFor: (f: Feature3D) => number = () => 0;
export function setGround(fn: (f: Feature3D) => number, foot: (f: Feature3D) => number = fn) { groundFor = fn; footFor = foot; }

/**
 * Фундамент на склоне: стенки по кольцам контура от dz ниже основания до него (z — от основания, локальные метры),
 * гранями наружу от объёма (у дыр — в дыру).
 */
function foundationWalls(polys: LocalPolygon[], dz: number): number[] {
  const out: number[] = [];
  for (const p of polys) [p.outer, ...p.inners].forEach((ring, r) => {
    let area = 0;
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
    // Нормаль (b − a) × z — вправо от ребра: наружу у внешнего кольца против часовой, у дыры — по часовой
    const rightOut = (area > 0) === (r === 0);
    for (let i = 0; i < ring.length; i++) {
      let a = ring[i], b = ring[(i + 1) % ring.length];
      if (!rightOut) [a, b] = [b, a];
      out.push(a[0], a[1], -dz, b[0], b[1], -dz, b[0], b[1], 0, a[0], a[1], -dz, b[0], b[1], 0, a[0], a[1], 0);
    }
  });
  return out;
}
export function groundOf(f: Feature3D) { return groundFor(f); }
export function setInheritance(fn: (f: Feature3D) => Record<string, string> | undefined) { inheritFor = fn; }

/** Арка (tunnel=building_passage) у объекта: ось проезда, ширина и высота, м. */
export interface PassageCut { id: number; line: LonLat[]; width: number; height?: number; /** railway=* под аркой — рисуем рельсы. */ rail?: string }
/** Кусок арки в объекте: путь id, его ось и проём в этом объекте (локальные метры), верх z. */
export interface PassagePiece { id: number; line: Pt[]; opening: LocalPolygon[]; z: number; min?: number; width?: number; rail?: string }
/** Арки, задевающие объект, — задаёт main. */
let passagesFor: (f: Feature3D) => PassageCut[] = () => [];
export function setPassages(fn: (f: Feature3D) => PassageCut[]) { passagesFor = fn; }
/** Ось арки продлевается за концы: путь кончается на контуре, полоса должна пройти стену насквозь, м. */
const PASSAGE_OVERSHOOT = 1;
/** Арка ниже этого под верхом стен не вырезается (объём над ней — тоньше перекрытия), м. */
const PASSAGE_MIN_ABOVE = 0.3;

/** Полоса проезда в локальных метрах: прямоугольники отрезков оси, объединённые. */
export function passageStrip(line: Pt[], width: number): ClipMulti {
  const w = width / 2, rects: ClipMulti[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1], len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-3) continue;
    const tx = (bx - ax) / len, ty = (by - ay) / len, nx = -ty * w, ny = tx * w;
    const a0 = i === 0 ? PASSAGE_OVERSHOOT : 0, b0 = i + 2 === line.length ? PASSAGE_OVERSHOOT : 0;
    const A: Pt = [ax - tx * a0, ay - ty * a0], B: Pt = [bx + tx * b0, by + ty * b0];
    rects.push([[[[A[0] + nx, A[1] + ny], [B[0] + nx, B[1] + ny], [B[0] - nx, B[1] - ny], [A[0] - nx, A[1] - ny], [A[0] + nx, A[1] + ny]]]]);
  }
  // Изломы оси: с внешней стороны поворота между прямоугольниками соседних отрезков — клин-выемка. Закрываем
  // его стыком «под углом» (до пересечения сторон), у острого поворота — срезом
  const normal = (i: number): Pt | undefined => {
    const [ax, ay] = line[i], [bx, by] = line[i + 1], len = Math.hypot(bx - ax, by - ay);
    return len < 1e-3 ? undefined : [-(by - ay) / len * w, (bx - ax) / len * w];
  };
  for (let i = 1; i + 1 < line.length; i++) {
    const n1 = normal(i - 1), n2 = normal(i);
    if (!n1 || !n2) continue;
    const [px, py] = line[i];
    for (const sgn of [1, -1]) {
      const a1: Pt = [px + sgn * n1[0], py + sgn * n1[1]], a2: Pt = [px + sgn * n2[0], py + sgn * n2[1]];
      const bx = sgn * (n1[0] + n2[0]), by = sgn * (n1[1] + n2[1]), b2 = bx * bx + by * by;
      const k = b2 > 1e-9 ? 2 * w * w / b2 : 0;
      const ring: Pt[] = k > 0 && k * Math.sqrt(b2) <= 2 * w ? [[px, py], a1, [px + bx * k, py + by * k], a2] : [[px, py], a1, a2];
      rects.push([[[...ring, ring[0]]]]);
    }
  }
  return rects.length ? polygonClipping.union(rects[0], ...rects.slice(1)) : [];
}

/** Без вершин на прямой (стыки кусков полосы, вершины оси): вертикальных рёбер у них быть не должно. */
function dropCollinear(ps: LocalPolygon[]): LocalPolygon[] {
  const ring = (r: Pt[]) => {
    let out = r;
    for (let changed = true; changed && out.length > 3;) {
      changed = false;
      for (let i = 0; i < out.length && out.length > 3; i++) {
        const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
        if (distToSegment(b, a, c) < 0.02) { out = out.filter((_, k) => k !== i); changed = true; break; }
      }
    }
    return out;
  };
  return ps.map((p) => ({ outer: ring(p.outer), inners: p.inners.map(ring) }));
}

/**
 * Объём под аркой: ниже её верха — только стены контура без полосы проезда (стороны проезда — её стены),
 * над полосой — потолок арки. undefined — арки нет или она не задевает объект по высоте.
 */
function passageSplit(g: MeshGroup, f: Feature3D, polys: LocalPolygon[], h: Heights, tags: Record<string, string>): { lower: LocalPolygon[]; ceiling: LocalPolygon[]; ceilings: { polys: LocalPolygon[]; z: number }[]; z: number; ways: PassagePiece[] } | undefined {
  // Часть над землёй (min_height) режется, только если в неё заходит maxheight арки; без maxheight арка —
  // в первом этаже стоящих на земле частей, поднятым частям её не дублируем
  const raised = h.min > 0.5;
  const cuts = passagesFor(f).filter((c) => !raised || (c.height !== undefined && c.height > h.min + 1));
  if (!cuts.length) return;
  // Без maxheight — до верха первого этажа (по building:levels), но не выше PASSAGE_HEIGHT
  const levels = Number.parseFloat(tags['building:levels'] ?? '');
  const first = h.min + Math.min(PASSAGE_HEIGHT, levels >= 1 ? (h.wallTop - h.min) / levels : PASSAGE_HEIGHT);
  // Арка выше объекта (габарит железной дороги под невысоким зданием) — до верха его стен, под перекрытием
  // Своя высота у каждой арки; z — наибольшая (под ней — объём проезда для этажей)
  const top = h.wallTop - PASSAGE_MIN_ABOVE;
  const zOf = (c: PassageCut) => Math.min(c.height ?? first, top);
  const z = Math.max(...cuts.map(zOf));
  if (z < h.min + 1) return;
  try {
    const body = toClip(polys);
    const ways: PassagePiece[] = [], strips: ClipMulti[] = [], stripZ: number[] = [];
    for (const c of cuts) {
      const cz = zOf(c);
      if (cz < h.min + 1) continue;
      const line = c.line.map(g.toLocal), m = passageStrip(line, c.width);
      const opening = m.length ? polygonClipping.intersection(body, m) : [];
      if (!opening.length) continue;
      strips.push(m); stripZ.push(cz);
      ways.push({ id: c.id, line, opening: dropCollinear(fromClip(opening)), z: cz, min: h.min, width: c.width, rail: c.rail });
    }
    if (!strips.length) return;
    const strip = polygonClipping.union(strips[0], ...strips.slice(1));
    const ceiling = polygonClipping.intersection(body, strip);
    if (!ceiling.length) return;
    // Потолки по высотам: где проезды разной высоты перекрываются — выше
    const ceilings: { polys: LocalPolygon[]; z: number }[] = [];
    let taken: ClipMulti = [];
    for (const cz of [...new Set(stripZ)].sort((a, b) => b - a)) {
      const ms = strips.filter((_, i) => stripZ[i] === cz);
      let part = polygonClipping.intersection(body, polygonClipping.union(ms[0], ...ms.slice(1)));
      if (taken.length) part = polygonClipping.difference(part, taken);
      if (part.length) ceilings.push({ polys: dropCollinear(fromClip(part)), z: cz });
      taken = taken.length ? polygonClipping.union(taken, ...ms) : polygonClipping.union(ms[0], ...ms.slice(1));
    }
    return { lower: dropCollinear(fromClip(polygonClipping.difference(body, strip))), ceiling: dropCollinear(fromClip(ceiling)), ceilings, z, ways };
  } catch (err) { console.warn('[passage]', f.key, err); return; }
}

/**
 * Стены объекта с аркой: в стенах контура — проёмы там, где проём арки выходит на сторону контура (от низа до z),
 * стороны проёма внутри объекта — стенки проезда, сверху — потолок арки.
 */
function passageWalls(walls: number[], polys: LocalPolygon[], passage: { ceilings: { polys: LocalPolygon[]; z: number }[] }, min: number): number[] {
  const sides = polys.flatMap((p) => [p.outer, ...p.inners]).flatMap((r) => r.map((a, i) => [a, r[(i + 1) % r.length]] as [Pt, Pt]));
  // Сторона проёма на фасаде может проходить через узел контура (конец пути арки — вершина контура): концы и
  // середина — каждая на какой-нибудь стороне контура, не обязательно одной
  const near = (p: Pt) => sides.some(([a, b]) => distToSegment(p, a, b) < 0.03);
  const onOutline = (p: Pt, q: Pt) => near(p) && near(q) && near([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  const doors: { x: number; y: number; z: number; width: number; height: number }[] = [];
  const inner: number[] = [];
  const caps: number[] = [];
  for (const c of passage.ceilings) {
  const h = c.z - min, ceiling = c.polys;
  for (const q of ceiling) for (const r of [q.outer, ...q.inners]) r.forEach((p, i) => {
    const n = r[(i + 1) % r.length], len = Math.hypot(n[0] - p[0], n[1] - p[1]);
    if (len < 1e-3) return;
    if (onOutline(p, n)) doors.push({ x: (p[0] + n[0]) / 2, y: (p[1] + n[1]) / 2, z: min, width: len, height: h });
    else {
      // Лицом в проезд (освещение — по нормали): правая сторона p→n должна смотреть внутрь проёма
      const mx = (p[0] + n[0]) / 2 + (n[1] - p[1]) / len * 0.05, my = (p[1] + n[1]) / 2 - (n[0] - p[0]) / len * 0.05;
      const into = ceiling.some((c) => pointInLocalRing([mx, my], c.outer) && !c.inners.some((h) => pointInLocalRing([mx, my], h)));
      const [a, b] = into ? [p, n] : [n, p];
      inner.push(a[0], a[1], min, b[0], b[1], min, b[0], b[1], c.z, a[0], a[1], min, b[0], b[1], c.z, a[0], a[1], c.z);
    }
  });
  caps.push(...bottomTriangles(ceiling, c.z));
  }
  // Без вырожденных треугольников разрезки: их непарные стороны рисовались линиями поперёк проёма
  const cut = doors.length ? dropSlivers(cutDoorOpenings(Float32Array.from(walls), doors, 1, 2.2, 0.05)) : walls;
  return [...cut, ...inner, ...caps];
}

function renderTags(f: Feature3D): Record<string, string> {
  const inherited = inheritFor(f);
  const tags = inherited && Object.keys(inherited).length ? { ...inherited, ...f.tags } : f.tags;
  return f.renderRoofHeight === undefined ? tags : { ...tags, height: String(f.renderRoofHeight) };
}

export function facadeWallHeight(f: Feature3D): number {
  const tags = renderTags(f);
  if (roofOnlyPart(tags)) return 0;
  const h = computeHeights(tags);
  return h.wallTop > h.min && !(h.source === 'default' && (!raiseDefault || f.kind === 'part')) ? h.wallTop : 0;
}

/** Теги для рисования, контур в локальных метрах и высоты объекта (с поправкой на плоский след). */
function prepItem(g: MeshGroup, f: Feature3D) {
  const tags = renderTags(f);
  // Сантиметровая «гармошка» вершин на прямой стене (валидатор: «Зубцы на контуре») давала вертикальные рёбра на
  // плоском фасаде — объём строится по контуру без неё
  const polys = (g.renderFootprints.get(f.key) ?? f.polygons).map((p) => ({ outer: dropJitter(p.outer.map(g.toLocal)), inners: p.inners.map((r) => dropJitter(r.map(g.toLocal))) }));
  let heights = computeHeights(tags);
  // Контур под частями и здания нулевой высоты — плоский след на земле: видно и можно выделить;
  // без высоты и этажей — тоже, если высоту по умолчанию выключили в настройках; части — всегда, в обоих режимах
  const flat = f.hasParts || g.flat.has(f.key);
  const roofSlab = !flat && roofOnlyPart(tags) && heights.roofShape === 'flat';
  const unraised = heights.source === 'default' && (!raiseDefault || f.kind === 'part');
  if (roofSlab) {
    // Без заданной толщины расчётная отметка остаётся низом плиты.
    if (heights.top === heights.min) {
      const top = heights.min + 0.1;
      heights = { ...heights, wallTop: top, top };
    }
  } else if (flat || unraised || heights.top - heights.min < MIN_THICKNESS) {
    const min = flat ? 0 : heights.min;
    heights = { ...heights, min, wallTop: min + g.footprint, top: min + g.footprint, roofShape: 'flat', roofHeight: 0 };
  }
  return { tags, polys, heights, flat, roofSlab };
}

/** Совпадающие по высоте грани ближе этого — одна плоскость (крыша нижней части под дном верхней), м. */
const CONTACT_DZ = 0.05;

interface ContactFace { key: string; z: number; polys: LocalPolygon[]; box: THREE.Box2; glass?: boolean }
/** Плоские верхи и дна объектов группы по высоте (ключ — высота шагом CONTACT_DZ). */
interface Contacts { tops: Map<number, ContactFace[]>; bottoms: Map<number, ContactFace[]>;
  /** Объёмы группы (низ z, верх top): глухие стены к соседям — без сгенерированных окон. */
  solids: (ContactFace & { top: number })[];
  /** Входы всех частей группы (точка, высота низа, ширина): сгенерированные окна обходят и входы соседних частей. */
  doors: { key: string; id?: number; p: Pt; z: number; width?: number }[] }

function hasBottom(prep: ReturnType<typeof prepItem>): boolean {
  const { tags, heights, flat, roofSlab } = prep;
  if (roofSlab) return true;
  return !flat && !roofPartBottomless(tags) && heights.min > 0.01 && heights.top - heights.min >= MIN_THICKNESS;
}
function hasFlatTop(prep: ReturnType<typeof prepItem>): boolean {
  return !prep.flat && prep.heights.roofShape === 'flat';
}

/** Индекс плоских верхов и дон группы: по нему разбираются соприкасающиеся грани соседних частей. */
function buildContacts(g: MeshGroup, features: Iterable<Feature3D>): Contacts {
  const b = contactsBuilder(g, [...features]);
  b.step(Infinity);
  return b.contacts;
}

/** То же порциями: step(deadline) считает до срока (performance.now()), true — всё посчитано. */
function contactsBuilder(g: MeshGroup, features: Feature3D[]): { contacts: Contacts; step: (deadline: number) => boolean } {
  g.renderFootprints = outlineRemainders(features.filter(f => !g.hidden.has(f.key)));
  const c: Contacts = { tops: new Map(), bottoms: new Map(), solids: [], doors: [] };
  const add = (m: Map<number, ContactFace[]>, face: ContactFace) => {
    const k = Math.round(face.z / CONTACT_DZ);
    (m.get(k) ?? m.set(k, []).get(k)!).push(face);
  };
  let i = 0;
  const step = (deadline: number) => {
    while (i < features.length && performance.now() < deadline) addFeature(features[i++]);
    return i >= features.length;
  };
  const addFeature = (f: Feature3D) => {
    // Входы — и у нерисуемых: контур под частями сам не рисуется, а дверь на его узле стоит на стене части
    // (узел на её линии, но не её вершина) — без этого окна первого этажа ложились поверх дверей
    if (f.entrances?.length) {
      const at = new Map<number, LonLat>();
      for (const p of f.polygons) [p.outer, ...p.inners].forEach((r, k) => ([p.outerIds, ...(p.innerIds ?? [])][k] ?? []).forEach((id, i) => { if (r[i]) at.set(id, r[i]); }));
      for (const e of f.entrances) {
        const kind = facadeEntranceOf(e.tags);
        const ll = e.at ?? at.get(e.id);
        if (!kind || kind === 'no' || !ll) continue;
        c.doors.push({ key: f.key, id: e.id, p: g.toLocal(ll), z: entranceZ(e.tags, f.tags), width: tagWidth(e.tags) });
      }
    }
    // Скрытые (глазик, изоляция) не стоят на крышах: иначе под ними у соседа вместо крыши — плита перекрытия
    if (!shouldRender(f)) return;
    const prep = prepItem(g, f);
    // Скрытые (изоляция) — только как объёмы для окон: окна части остаются лишь на внешней оболочке здания
    if (g.hidden.has(f.key)) {
      if (prep.flat) return;
      const box = new THREE.Box2();
      for (const p of prep.polys) for (const [x, y] of p.outer) box.expandByPoint(new THREE.Vector2(x, y));
      c.solids.push({ key: f.key, z: prep.heights.min, top: prep.heights.top, polys: prep.polys, box });
      return;
    }
    const top = hasFlatTop(prep), bottom = hasBottom(prep);
    const box = new THREE.Box2();
    for (const p of prep.polys) for (const [x, y] of p.outer) box.expandByPoint(new THREE.Vector2(x, y));
    if (!prep.flat) c.solids.push({ key: f.key, z: prep.heights.min, top: prep.heights.top, polys: prep.polys, box });
    if (!top && !bottom) return;
    if (top) add(c.tops, { key: f.key, z: prep.heights.wallTop, polys: prep.polys, box, glass: isGlass(prep.tags['roof:material']) });
    if (bottom) add(c.bottoms, { key: f.key, z: prep.heights.min, polys: prep.polys, box });
  };
  return { contacts: c, step };
}

/**
 * Линии стыка видимых объёмов со скрытыми (призмы: низ z, верх top, контур polys):
 * - на стенах видимой — вертикали там, где её стену пересекает контур скрытой, и горизонтали на низе/верхе скрытой
 *   вдоль участков стены внутри скрытой;
 * - на верхе/низе видимой — контур скрытой внутри видимой, если скрытая проходит через эту высоту.
 * Скаты крыш не учитываются (верх — плоскость top).
 */
function junctionLines(solids: Contacts['solids'], hidden: Set<string>): number[] {
  const out: number[] = [];
  type Solid = Contacts['solids'][number];
  const rings = (s: Solid) => s.polys.flatMap((q) => [q.outer, ...q.inners]);
  const inside = (p: Pt, s: Solid) => s.polys.some((q) => pointInLocalRing(p, q.outer) && !q.inners.some((h) => pointInLocalRing(p, h)));
  /**
   * Кольца ra, разрезанные контуром b: участки по порядку обхода и признак «внутри b или вплотную к нему»
   * (контуры примкнувших частей совпадают неточно — пробы по обе стороны на JUNCTION_TOUCH). lift — сдвиг наружу.
   */
  const runs = (ra: Pt[][], b: Solid, lift: number) => ra.map((r) => {
    let area = 0;
    for (let k = 0; k < r.length; k++) { const u = r[k], v = r[(k + 1) % r.length]; area += u[0] * v[1] - v[0] * u[1]; }
    const sgn = area > 0 ? 1 : -1;
    const rb = rings(b);
    const pieces: { p: Pt; q: Pt; in: boolean }[] = [];
    for (let i = 0; i < r.length; i++) {
      const p = r[i], q = r[(i + 1) % r.length];
      const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
      if (l < 1e-6) continue;
      // Наружу из внешнего кольца (у дыр — внутрь стены: редкий случай)
      const o: Pt = [dy / l * lift * sgn, -dx / l * lift * sgn];
      const ts = [0, 1];
      for (const h of rb) for (let j = 0; j < h.length; j++) {
        const u = h[j], v = h[(j + 1) % h.length];
        const ex = v[0] - u[0], ey = v[1] - u[1], den = dx * ey - dy * ex;
        if (Math.abs(den) > 1e-12) {
          const t = ((u[0] - p[0]) * ey - (u[1] - p[1]) * ex) / den, w = ((u[0] - p[0]) * dy - (u[1] - p[1]) * dx) / den;
          if (t > 0 && t < 1 && w >= 0 && w <= 1) ts.push(t);
        }
        // Вершина b у отрезка — излом стыка
        const t = ((u[0] - p[0]) * dx + (u[1] - p[1]) * dy) / (l * l);
        if (t > 0 && t < 1 && Math.abs((u[0] - p[0]) * dy - (u[1] - p[1]) * dx) / l <= JUNCTION_TOUCH) ts.push(t);
      }
      ts.sort((x, y) => x - y);
      const nx = -dy / l * JUNCTION_TOUCH, ny = dx / l * JUNCTION_TOUCH;
      for (let k = 0; k + 1 < ts.length; k++) {
        if ((ts[k + 1] - ts[k]) * l < 0.05) continue;
        const m = (ts[k] + ts[k + 1]) / 2, c: Pt = [p[0] + dx * m, p[1] + dy * m];
        const isIn = inside(c, b) || inside([c[0] + nx, c[1] + ny], b) || inside([c[0] - nx, c[1] - ny], b);
        pieces.push({ p: [p[0] + dx * ts[k] + o[0], p[1] + dy * ts[k] + o[1]], q: [p[0] + dx * ts[k + 1] + o[0], p[1] + dy * ts[k + 1] + o[1]], in: isIn });
      }
    }
    return pieces;
  });
  const line = (p: Pt, q: Pt, z0: number, z1: number) => out.push(p[0], p[1], z0, q[0], q[1], z1);
  for (const a of solids) {
    if (hidden.has(a.key)) continue;
    for (const b of solids) {
      if (!hidden.has(b.key) || !a.box.intersectsBox(b.box)) continue;
      const lo = Math.max(a.z, b.z), hi = Math.min(a.top, b.top);
      if (hi - lo < 0.05) continue;
      // Стены видимой: горизонтали на низе/верхе скрытой вдоль участков стыка, вертикали — на краях этих участков
      for (const pieces of runs(rings(a), b, JUNCTION_LIFT)) pieces.forEach((pc, k) => {
        if (pc.in) {
          if (b.z > a.z + 0.05) line(pc.p, pc.q, b.z, b.z);
          if (b.top < a.top - 0.05) line(pc.p, pc.q, b.top, b.top);
        }
        const next = pieces[(k + 1) % pieces.length];
        if (pieces.length > 1 && next.in !== pc.in) line(pc.q, pc.q, lo, hi);
      });
      // Верх и низ видимой: контур скрытой внутри видимой, если скрытая проходит через эту высоту
      for (const [z, dz] of [[a.top, JUNCTION_LIFT], [a.z, -JUNCTION_LIFT]]) {
        if (!(z > b.z + 0.05 && z < b.top - 0.05)) continue;
        for (const pieces of runs(rings(b), a, 0)) for (const pc of pieces) {
          const c: Pt = [(pc.p[0] + pc.q[0]) / 2, (pc.p[1] + pc.q[1]) / 2];
          if (inside(c, a)) line(pc.p, pc.q, z + dz, z + dz);
        }
      }
    }
  }
  return out;
}

/** Грани другого объекта на высоте z, пересекающие рамку box (кроме самого объекта). */
function contactFaces(m: Map<number, ContactFace[]>, key: string, z: number, box: THREE.Box2): ContactFace[] {
  const k = Math.round(z / CONTACT_DZ), out: ContactFace[] = [];
  for (let i = k - 1; i <= k + 1; i++) {
    for (const face of m.get(i) ?? []) {
      if (face.key !== key && Math.abs(face.z - z) < CONTACT_DZ && face.box.intersectsBox(box)) out.push(face);
    }
  }
  return out;
}

const toClip = (polys: LocalPolygon[]): ClipMulti => polys.map((p) => [p.outer, ...p.inners].map((r) => [...r, r[0]] as [number, number][]));

const fromClip = (m: ClipMulti): LocalPolygon[] =>
  m.map(([outer, ...inners]) => ({ outer: outer.slice(0, -1) as Pt[], inners: inners.map((r) => r.slice(0, -1) as Pt[]) }));

/** Контур без участков, закрытых гранями faces; undefined — вычитать нечего. */
function subtractFaces(polys: LocalPolygon[], faces: ContactFace[]): LocalPolygon[] | undefined {
  if (!faces.length) return;
  try {
    return fromClip(polygonClipping.difference(toClip(polys), ...faces.map((f) => toClip(f.polys))));
  } catch {
    return; // вырожденная геометрия — оставляем грань как есть
  }
}

/** Участки контура, закрытые гранями faces (объединением); undefined — не получилось или нечего. */
function coveredBy(polys: LocalPolygon[], faces: ContactFace[]): LocalPolygon[] | undefined {
  if (!faces.length) return;
  try {
    const cover = polygonClipping.union(toClip(faces[0].polys), ...faces.slice(1).map((f) => toClip(f.polys)));
    return fromClip(polygonClipping.intersection(toClip(polys), cover));
  } catch {
    return;
  }
}

function slabRoofContacts(g: MeshGroup, key: string, z: number, box: THREE.Box2): ContactFace[] {
  return g.contacts ? contactFaces(g.contacts.tops, key, z, box).filter((face) => !face.glass) : [];
}

function glassSlabLevels(f: Feature3D, prep: ReturnType<typeof prepItem>): SlabLevel[] {
  const { tags, heights, flat } = prep;
  return !flat && !isRoofPart(tags) && isGlass(roofPartWallMaterial(tags)) ? slabLevels(heights, tags, levelGridFor(f)) : [];
}

/** Ключи объектов, чьи грани соприкасаются с этим (по рамкам): поменялись — объект надо пересобрать. */
function contactKeys(g: MeshGroup, f: Feature3D): string {
  if (!g.contacts) return '';
  const prep = prepItem(g, f);
  const box = new THREE.Box2();
  for (const p of prep.polys) for (const [x, y] of p.outer) box.expandByPoint(new THREE.Vector2(x, y));
  const keys: string[] = [];
  if (hasFlatTop(prep)) keys.push(...contactFaces(g.contacts.bottoms, f.key, prep.heights.wallTop, box).map((x) => x.key));
  if (hasBottom(prep)) keys.push(...contactFaces(g.contacts.tops, f.key, prep.heights.min, box).map((x) => x.key));
  for (const { z } of glassSlabLevels(f, prep)) keys.push(...slabRoofContacts(g, f.key, z, box).map((face) => face.key));
  return [...new Set(keys)].sort().join(',') + '|' + JSON.stringify(g.renderFootprints.get(f.key) ?? null);
}

function buildItem(g: MeshGroup, f: Feature3D): Item {
  const prep = timed('здание: подготовка', () => prepItem(g, f));
  const { tags, polys, heights, flat, roofSlab } = prep;
  const box2 = new THREE.Box2();
  for (const p of polys) for (const [x, y] of p.outer) box2.expandByPoint(new THREE.Vector2(x, y));
  // Арка: объём — от её верха, ниже — стены без полосы проезда и потолок арки
  const passage = !flat && !isRoofPart(tags) ? passageSplit(g, f, polys, heights, tags) : undefined;
  const tri = timed('здание: стены и крыша', () => buildTriangles(polys, heights, tags));
  // Стены — целиком (без шва по фасаду на высоте арки): в них только проём, внутри — стенки проезда и потолок
  if (passage && !tri.pending) tri.walls = passageWalls(tri.walls, polys, passage, heights.min);
  // Плоская крыша, на которой стоят другие части: закрытый ими участок — уже не крыша, а перекрытие между
  // частями (видно сквозь стекло) — рисуем его плитой перекрытия, остальное — крышей
  let joint: number[] = [];
  if (g.contacts && hasFlatTop(prep) && tri.roof.length) {
    timed('здание: перекрытие под частями', () => {
      const faces = contactFaces(g.contacts!.bottoms, f.key, heights.wallTop, box2);
      const rest = subtractFaces(polys, faces), covered = rest && coveredBy(polys, faces);
      if (rest && covered) { tri.roof = bottomTriangles(rest, heights.wallTop); joint = bottomTriangles(covered, heights.wallTop); }
    });
  }
  // Часть-кровля сохраняет короткую боковую стенку и дно. wall=no убирает стенку;
  // прозрачная кровля остаётся без дна. Явные height/min_height задают толщину.
  const roofOnly = !flat && isRoofPart(tags) && tri.roof.length > 0;
  if (roofOnly && tags.wall === 'no' && !roofSlab) tri.walls = [];
  // Явная высота ската задаёт объём кровли: сохраняем фронтоны и дно от отметки карниза.
  // Для навесов без заданной высоты ската сохраняем открытые скаты (issue #49).
  const hasRoofVolume = heights.roofHeight > 0
    && (tags['roof:height'] !== undefined || tags['roof:levels'] !== undefined);
  const shell = roofOnly && tags['building:part'] === 'roof' && tags.wall !== 'yes'
    && heights.roofShape !== 'flat' && !hasRoofVolume && !tri.pending;
  const thickness = heights.wallTop - heights.min;
  if (shell) tri.walls = thickness > 0.01 ? roofShell(tri.roof, thickness) : [];
  // Дно — у объектов с объёмом над землёй (видно снизу); на земле его не видно — треугольники не тратим. Цвет — как у стен.
  // Участки, лежащие на плоских крышах других частей, вырезаем: совпадающие грани мерцают, а дно стеклянной части
  // просвечивает поверх крыши. Крышу оставляем — она и есть перекрытие между частями (видна сквозь стекло)
  if (!shell && hasBottom(prep)) {
    timed('здание: дно', () => {
      const base = passage?.lower ?? polys;
      const rest = g.contacts && subtractFaces(base, contactFaces(g.contacts.tops, f.key, heights.min, box2));
      tri.walls.push(...bottomTriangles(rest ?? base, heights.min));
    });
  }
  const doorPlaces: RecessPlace[] = [];
  // Ниши входов (выключаются флагом localStorage entranceNiches=0)
  // Входы других объектов здания на линии стены этой части (вход — узел контура под частями, а часть его вершиной
  // не берёт): ниша и обход окнами — здесь, иначе дверь оказывалась внутри сплошной стены
  // Список контактов собирается реже правок: дверь, которой уже нет ни у одного объекта (отменили), — не дверь
  const { between, alive } = doorIndex(g);
  // Чужие двери — только в рамке здания (с допуском strict-проверки): иначе каждое здание сверяло все двери тайла
  // со всеми своими рёбрами — это была самая дорогая часть сборки тайла
  const near = box2.clone().expandByScalar(0.1), dp = new THREE.Vector2();
  const foreignDoors = (g.contacts?.doors ?? []).filter((d) => d.key !== f.key && near.containsPoint(dp.set(d.p[0], d.p[1]))
    && (d.id === undefined || alive.has(d.id)));
  if (entranceNiches && !shell && !roofOnly && !flat && !tri.pending && (f.entrances?.length || foreignDoors.length)) {
    timed('здание: ниши входов', () => {
      // Дверь плана (indoor=door без entrance) на общей вершине двух частей — между ними, не фасад: ниши нет (как и двери)
      const doors = new Map((f.entrances ?? []).filter((e) => facadeEntranceOf(e.tags) && facadeEntranceOf(e.tags) !== 'no'
        && (entranceOf(e.tags) || !between(e.id))).map((e) => [e.id, e.tags]));
      const places: RecessPlace[] = [];
      // Ниша — на своей высоте (не на низе части): часть выше двери (узел на её контуре над входом) её не получает,
      // а у частей, через которые проходит проём (цоколь и часть над ним), CSG вырежет каждой её долю
      const crosses = (z: number) => z < heights.wallTop - 1e-3 && z + ENTRANCE_HEIGHT > heights.min + 1e-3;
      const allRings = f.polygons.map((p) => [p.outer, ...p.inners].map((r) => r.map(g.toLocal)));
      const onRing = new Set<number>();
      f.polygons.forEach((p, k) => {
        const rings = allRings[k];
        [p.outerIds, ...(p.innerIds ?? [])].forEach((ids, r) => ids?.forEach((id, i) => {
          const door = doors.get(id);
          if (!door) return;
          onRing.add(id);
          const z = entranceZ(door, tags);
          if (!crosses(z)) return;
          const place = entrancePlace(rings, r, i, z);
          if (place) places.push({ ...place, width: tagWidth(door), height: fittedDoorHeight(door, tags, skillionWallTopAt(rings[0], heights, tags, place.p)) });
        }));
      });
      // Дверь indoor-стены на фасаде (не вершина контура) — на ближайшей стене, как прямоугольник входа
      type Probe = { q: Pt; z: number; width?: number; height?: number; strict?: boolean };
      const probes: Probe[] = [];
      for (const e of f.entrances ?? []) {
        const door = doors.get(e.id);
        if (!door || !e.at || onRing.has(e.id)) continue;
        const q = g.toLocal(e.at);
        probes.push({ q, z: entranceZ(door, tags), width: tagWidth(door), height: fittedDoorHeight(door, tags, allRings[0] && skillionWallTopAt(allRings[0][0], heights, tags, q)) });
      }
      // Чужие — только точно на линии стены (не дверь соседней части рядом)
      for (const d of foreignDoors) probes.push({ q: d.p, z: d.z, width: d.width, strict: true });
      const seen = new Set(places.map((x) => `${x.p[0].toFixed(2)},${x.p[1].toFixed(2)}`));
      for (const pr of probes) {
        const q = pr.q;
        let near: { p: Pt; t: Pt; rings: Pt[][]; d: number } | undefined;
        for (const rings of allRings) for (const r of rings) r.forEach((a, i) => {
          const b = r[(i + 1) % r.length], ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
          if (l2 < 1e-8) return;
          const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / l2));
          const d = Math.hypot(q[0] - a[0] - t * ex, q[1] - a[1] - t * ey);
          if (!near || d < near.d) near = { p: [a[0] + t * ex, a[1] + t * ey], t: [ex / Math.sqrt(l2), ey / Math.sqrt(l2)], rings, d };
        });
        if (!near || near.d > (pr.strict ? 0.05 : ENTRANCE_ON_WALL)) continue;
        const key = `${near.p[0].toFixed(2)},${near.p[1].toFixed(2)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let n: Pt = [near.t[1], -near.t[0]];
        const probe: Pt = [near.p[0] + n[0] * 0.2, near.p[1] + n[1] * 0.2];
        if (pointInLocalRing(probe, near.rings[0]) && !near.rings.slice(1).some((h) => pointInLocalRing(probe, h))) n = [-n[0], -n[1]];
        if (crosses(pr.z)) places.push({ p: near.p, t: near.t, n, z: pr.z, width: pr.width, height: pr.height });
      }
      doorPlaces.push(...places);
      // Односкатная: стены выше низкой стороны — ниша по высоте двери, не по низу ската
      const cut = recessEntrances(tri.walls, places, { width: ENTRANCE_WIDTH, height: ENTRANCE_HEIGHT, min: heights.min, top: heights.roofShape === 'skillion' ? heights.top : heights.wallTop });
      if (cut) tri.walls = cut;
      // Проём уходит выше плоского верха части (цоколь под стеклянной частью): верх и плита перекрытия над нишей
      // перегородили бы её срезом на стыке — вырезаем прямоугольник ниши из них
      const through = places.filter((e) => e.z + ENTRANCE_HEIGHT > heights.wallTop + 1e-3);
      if (through.length && hasFlatTop(prep) && tri.roof.length) {
        const rects: LocalPolygon[] = through.map((e) => {
          const w = (e.width ?? ENTRANCE_WIDTH) / 2;
          const at = (sx: number, d: number): Pt => [e.p[0] + e.t[0] * sx - e.n[0] * d, e.p[1] + e.t[1] * sx - e.n[1] * d];
          return { outer: [at(-w, -0.05), at(w, -0.05), at(w, RECESS_DEPTH), at(-w, RECESS_DEPTH)], inners: [] };
        });
        const minus = (ps: LocalPolygon[]) => { try { return fromClip(polygonClipping.difference(toClip(ps), ...rects.map((r) => toClip([r])))); } catch { return undefined; } };
        const faces = g.contacts ? contactFaces(g.contacts.bottoms, f.key, heights.wallTop, box2) : [];
        const base = minus(polys);
        if (base) {
          const rest = faces.length ? subtractFaces(base, faces) : base, covered = faces.length ? coveredBy(base, faces) : undefined;
          if (rest) tri.roof = bottomTriangles(rest, heights.wallTop);
          joint = covered ? bottomTriangles(covered, heights.wallTop) : faces.length ? joint : [];
        }
      }
    });
  }
  // Окна по тегам (флаг графики): ниша на своём этаже, подоконник и размеры — window:* или от высоты этажа
  const panes: number[] = [], paneLines: number[] = [];
  const tagged = f.windows?.some((w) => isWallWindow(w.tags));
  // Сгенерированные окна (флаг графики): у части с этажами и без размеченных окон, кроме глухих стен к соседям
  const winHere = !focusOnlyWindows || !focusSceneOn || g.focusScene;
  if (windowsAuto && winHere && !tagged && !shell && !roofOnly && !flat && !tri.pending && wantsGeneratedWindows(tags) && !isGlass(roofPartWallMaterial(tags))) {
    timed('здание: сгенерированные окна', () => {
      // Размеры окон из тегов части (window:width/height/breast, м); без этажности — один ярус на всю стену
      const own = partWindowSize(tags);
      const tagLevels = Number(tags['building:levels']) - (Number(tags['building:min_level']) || 0);
      const levels = tagLevels >= 1 ? tagLevels : own ? 1 : estimatedPartLevels(tags, heights.wallTop - heights.min, LEVEL_HEIGHT);
      if (!(levels >= 1)) return;
      const levelH = (heights.wallTop - heights.min) / levels;
      const winW = own?.width ?? windowTuning.width;
      const winH = own?.height !== undefined ? own.height / levelH : windowTuning.height;
      // Высота задана, подоконник нет: обычный, если окно влезает под потолок яруса, иначе — по середине яруса
      const winB = own?.breast !== undefined ? own.breast / levelH
        : own?.height !== undefined && windowTuning.breast + winH > 0.98 ? Math.max(0, (1 - winH) / 2) : windowTuning.breast;
      // Широкие окна — шаг не меньше ширины с простенком
      const solids = g.contacts?.solids.filter((s) => s.key !== f.key && s.box.intersectsBox(box2)) ?? [];
      const blocked = (p: Pt, z: number) => solids.some((s) => z >= s.z && z <= s.top && s.polys.some((q) =>
        pointInLocalRing(p, q.outer) && !q.inners.some((h) => pointInLocalRing(p, h))));
      const places = generateWindows(polys.map((q) => [q.outer, ...q.inners]), { min: heights.min, top: heights.wallTop, levels,
        width: winW, step: Math.max(windowTuning.step, winW + 1), corner: own?.width ? Math.min(windowTuning.corner, 0.3) : windowTuning.corner, alignDoors: windowTuning.alignDoors, even: !!own?.width, height: winH, breast: winB, doors: [...doorPlaces, ...foreignDoors.map((d) => ({ p: d.p, t: [1, 0] as Pt, n: [0, 1] as Pt, z: d.z, width: d.width, reach: NEIGHBOUR_DOOR_REACH }))],
        doorWidth: ENTRANCE_WIDTH, doorHeight: ENTRANCE_HEIGHT, blocked,
        // Проём арки: окно, задевающее его по высоте, не ставим (полоса арки — с запасом окна в ширину)
        hole: passage && ((p, t, z0, z1) => passage.ways.some((w) => z0 < w.z && z1 > (w.min ?? heights.min) && w.opening.some((q) =>
          [0, -1, 1].some((k) => pointInLocalRing([p[0] + t[0] * k * winW / 2, p[1] + t[1] * k * winW / 2], q.outer))))) || undefined });
      // Без вырезания ниш (на сотнях фасадов это секунды): стекло — прямоугольником чуть перед стеной
      // Форма и переплёт — по тегам части (window:shape, window:top:shape, window:panes)
      const grid = parsePanes(tags['window:panes']);
      for (const w of places) {
        const width = w.width ?? winW, height = w.height ?? 1;
        windowPane({ ...w, width, height, outline: windowOutline(tags, width, height) }, grid, PANE_OFFSET, panes, paneLines);
      }
    });
  }
  const genPanes = panes.length, genLines = paneLines.length;
  if ((windowsEnabled || f.windows?.some(w=>w.id<0||!!w.at)) && winHere && !shell && !roofOnly && !flat && !tri.pending && f.windows?.length) {
    timed('здание: ниши окон', () => {
      // Фильтр и здесь: в кеше тайлов признаки, собранные до правил (window=yes на входе — дверь со стеклом)
      const wins = new Map(f.windows!.filter((w) => isWallWindow(w.tags)).map((w) => [w.id, w.tags]));
      const { levelH } = levelGrid(tags);
      const places: RecessPlace[] = [];
      f.polygons.forEach((p) => {
        const rings = [p.outer, ...p.inners].map((r) => r.map(g.toLocal));
        [p.outerIds, ...(p.innerIds ?? [])].forEach((ids, r) => ids?.forEach((id, i) => {
          const w = wins.get(id);
          if (!w) return;
          const { height, width, z } = placedWindow(w,f);
          if (z >= heights.wallTop - 1e-3 || z + height <= heights.min + 1e-3) return;
          const place = entrancePlace(rings, r, i, z);
          if (place) {
            const outline = windowOutline(w, width, height), open = w['window:material'] === 'no';
            places.push({ ...place, width, height, outline, open });
            // Обводка и переплёт — на стекле в глубине ниши
            if (!open) windowPane({ ...place, width, height, outline }, parsePanes(w['window:panes']), -WINDOW_DEPTH, undefined, paneLines);
          }
        }));
      });
      for(const w of f.windows??[])if(w.at&&isWallWindow(w.tags)){
        const {height,width,z}=placedWindow(w.tags,f);if(z>=heights.wallTop-1e-3||z+height<=heights.min+1e-3)continue;
        for(const p of f.polygons){const place=facadeWindowPlace([p.outer,...p.inners].map(r=>r.map(g.toLocal)),g.toLocal(w.at),z);if(!place)continue;
          const outline=windowOutline(w.tags,width,height),open=w.tags['window:material']==='no';places.push({...place,width,height,outline,open});
          if(!open)windowPane({...place,width,height,outline},parsePanes(w.tags['window:panes']),-WINDOW_DEPTH,undefined,paneLines);break;
        }
      }
      const cut = recessEntrances(tri.walls, places, { width: WINDOW_WIDTH, height: WINDOW_HEIGHT * levelH, min: heights.min, top: heights.wallTop, depth: WINDOW_DEPTH, panes });
      if (cut) tri.walls = cut;
    });
  }
  // Стеклянный фасад: внутри видны перекрытия — плиты на границах этажей (непрозрачные, после крыши)
  const glassWalls = isGlass(roofPartWallMaterial(tags));
  const levels = glassSlabLevels(f, prep);
  const slabs = levels.length ? timed('здание: перекрытия за стеклом', () => floorSlabs(g, polys, levels, f.key, box2)) : [];
  const floors = [...joint, ...slabs, ...panes];
  // Рельеф (эксперимент): объект — на отметку основания здания; ниже неё под зданием рельефа нет, фундамент строится, только если main задаст нижнюю отметку ниже основания
  const lift = g.focusScene ? 0 : groundFor(f);
  const foot = lift ? lift - footFor(f) : 0;
  let seam: Float32Array | undefined;
  if (foot > 0.05 && !flat && heights.min < 0.01 && !roofOnly) {
    tri.walls = [...foundationWalls(polys, foot), ...tri.walls];
    const lines: number[] = [];
    for (const p of polys) for (const ring of [p.outer, ...p.inners]) ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; lines.push(a[0], a[1], lift, b[0], b[1], lift); });
    seam = new Float32Array(lines);
  }
  const positions = new Float32Array(tri.walls.length + tri.roof.length + floors.length);
  positions.set(tri.walls, 0);
  positions.set(tri.roof, tri.walls.length);
  positions.set(floors, tri.walls.length + tri.roof.length);
  const wall = tags['building:colour'] ?? tags.colour ?? DEFAULT_WALL;
  // У части-кровли без этажей стен нет — плоская крыша не берёт их цвет
  const ownRoof = (tags['roof:shape'] && tags['roof:shape'] !== 'flat') || roofOnlyPart(tags);
  const roof = tags['roof:colour'] ?? (ownRoof ? DEFAULT_ROOF : wall);
  // Монохром перекрашивает только цвета из тегов; цвета по умолчанию остаются
  const monoWall = tags['building:colour'] ?? tags.colour ? '#ffffff' : DEFAULT_WALL;
  const monoRoof = tags['roof:colour'] ? '#ffffff' : ownRoof ? DEFAULT_ROOF : monoWall;
  if (lift) for (let i = 2; i < positions.length; i += 3) positions[i] += lift;
  if (lift) for (let i = 2; i < paneLines.length; i += 3) paneLines[i] += lift;
  const box = new THREE.Box3();
  if (positions.length) box.setFromArray(positions);
  return {
    lift,
    seam,
    contacts: contactKeys(g, f),
    feature: f,
    passage: passage && !tri.pending ? { z: passage.z + lift, lower: passage.lower, ways: passage.ways } : undefined,
    tags,
    roofApproximated: tri.roofApproximated,
    pending: !!tri.pending,
    positions,
    wallVertices: tri.walls.length / 3,
    floorVertices: floors.length / 3,
    paneVertices: panes.length / 3,
    genPaneVertices: genPanes / 3,
    paneLines: paneLines.length ? new Float32Array(paneLines) : undefined,
    genPaneLineFloats: genLines,
    wall: parseColour(wall),
    roof: parseColour(roof),
    monoWall: parseColour(monoWall),
    monoRoof: parseColour(monoRoof),
    top: heights.top + lift,
    box,
    start: 0,
    // material на здании — устаревший вариант building:material: только фасад
    glassWalls,
    glassRoof: isGlass(tags['roof:material']),
    glassWallColour: glassTint(tags['building:colour'] ?? tags.colour),
    glassRoofColour: glassTint(tags['roof:colour'] ?? ((tags['roof:shape'] && tags['roof:shape'] !== 'flat') || roofOnlyPart(tags) ? undefined : tags['building:colour'] ?? tags.colour)),
    glassStart: 0,
  };
}

/** Разобранные цвета: одинаковых значений тегов мало, а зданий — тысячи. */
const colourCache = new Map<string, THREE.Color>();
const unknownColours = new Set<string>();

/**
 * Цвет из тега; в OSM бывает несколько через ';' — берём первый. Вершинные цвета — в линейном пространстве.
 * Опечатки в тегах (lightgre, rgey) — частое дело: исправляем их (normalizeColour), чтобы three.js
 * не писал предупреждение в консоль на каждое здание, и сообщаем о каждом значении один раз.
 */
export function parseColour(colour: string): THREE.Color {
  const value = colour.split(';')[0].trim();
  let color = colourCache.get(value);
  if (!color) {
    color = new THREE.Color(DEFAULT_WALL);
    const fixed = normalizeColour(value);
    if (fixed) {
      color.setStyle(fixed);
      if (fixed !== value && !unknownColours.has(value)) {
        unknownColours.add(value);
        console.debug(`Цвет в теге «${value}» понят как «${fixed}»`);
      }
    } else if (!unknownColours.has(value)) {
      unknownColours.add(value);
      console.debug(`Неизвестный цвет в теге: «${value}» — рисуем цветом по умолчанию`);
    }
    colourCache.set(value, color);
  }
  return color;
}

function isCssColour(value: string): boolean {
  return typeof CSS === 'undefined' ? /^#[0-9a-f]{3,8}$/i.test(value) : CSS.supports('color', value);
}

/**
 * Привести значение тега к цвету CSS: как есть; hex без '#'; без регистра, пробелов и знаков
 * (light grey, orange'pink → lightgrey, orangepink); составное «a-b» — первый известный цвет;
 * опечатки — ближайшее имя CSS (lihgtgrey, peachpuf), обрубки — по началу имени (pin → pink).
 */
function normalizeColour(value: string): string | undefined {
  if (isCssColour(value)) return value;
  if (/^[0-9a-f]{6}$|^[0-9a-f]{3}$/i.test(value)) return `#${value}`;
  const lower = value.toLowerCase();
  const joined = lower.replace(/[^a-z]/g, '');
  if (!joined) return;
  if (joined in THREE.Color.NAMES) return joined;
  for (const part of lower.split(/[^a-z]+/)) if (part.length > 2 && part in THREE.Color.NAMES) return part;
  return closestColourName(joined);
}

function closestColourName(word: string): string | undefined {
  const names = Object.keys(THREE.Color.NAMES);
  if (word.length >= 3) {
    const prefixed = names.filter((n) => n.startsWith(word)).sort((a, b) => a.length - b.length)[0];
    if (prefixed) return prefixed;
  }
  // Допуск: 1 правка для коротких слов, 2 — для длинных
  const limit = word.length <= 5 ? 1 : 2;
  let best: string | undefined, bestDist = limit + 1;
  for (const n of names) {
    if (Math.abs(n.length - word.length) > limit) continue;
    const d = editDistance(word, n);
    if (d < bestDist) { bestDist = d; best = n; }
  }
  return best;
}

/** Расстояние Дамерау–Левенштейна (перестановка соседних букв — одна правка). */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Рельсы пути: ось (куски в здании), сдвинутая на половину колеи в обе стороны (срез углов по биссектрисе). */
function trackRails(g: MeshGroup, it: IndoorItem, lift = 0.015): THREE.Vector3[][] {
  const out: THREE.Vector3[][] = [];
  for (const p of it.polygons) {
    const pts = p.outer.map((q) => g.toLocal(q));
    if (pts.length < 2) continue;
    const half = (it.gauge ?? 1.435) / 2;
    for (const side of [-1, 1]) out.push(pts.map(([x, y], i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const n1 = i > 0 ? normal(pts[i - 1], pts[i]) : normal(pts[i], b), n2 = i + 1 < pts.length ? normal(pts[i], pts[i + 1]) : normal(a, pts[i]);
      const mx = n1[0] + n2[0], my = n1[1] + n2[1], l = Math.hypot(mx, my) || 1, cos = Math.max(0.3, (mx * n1[0] + my * n1[1]) / l);
      const k = side * half / cos / l;
      return new THREE.Vector3(x + mx * k, y + my * k, it.z + lift);
    }));
  }
  return out;
}

/**
 * Коридор по умолчанию без стен, но у подземного перехода нет и оболочки — абриса стен на плане не было бы вовсе.
 * Края коридора, к которым снаружи не примыкает другое помещение, площадка, стена или оболочка, — пунктирной стеной
 * (как абрис оболочки): ориентир, где переход кончается.
 */
const CORRIDOR_EDGE_PROBE = 0.4;
export function corridorFreeEdges(items: IndoorItem[], toLocal: (p: LonLat) => Pt, sec: ClipMulti | undefined, bottom: number, top: number): number[] {
  const corridors = items.filter((it) => it.kind === 'corridor' && !it.line && !it.cutOnly && it.polygons.length);
  if (!corridors.length) return [];
  const floors = items.filter((it) => !it.line && !it.cutOnly && (it.kind === 'room' || it.kind === 'area' || it.kind === 'corridor' || it.kind === 'level'))
    .flatMap((it) => it.polygons.map((p) => ({ key: it.key, outer: p.outer.map(toLocal), inners: p.inners.map((r) => r.map(toLocal)) })));
  const walls = items.filter((it) => it.kind === 'wall' || it.kind === 'column').flatMap((it) => it.polygons.map((p) => p.outer.map(toLocal)));
  const shell = (sec ?? []).map((p) => p.map((r) => (r as Pt[]).slice(0, -1)));
  const inPoly = (q: Pt, outer: Pt[], inners: Pt[][]) => pointInRing(q, outer as LonLat[]) && !inners.some((r) => pointInRing(q, r as LonLat[]));
  const nearLine = (q: Pt, line: Pt[], d: number) => line.some((a, i) => {
    const b = line[i + 1] ?? (line.length > 2 ? line[0] : undefined);
    if (!b) return false;
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
    return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy) < d;
  });
  const lines: number[] = [];
  for (const c of corridors) for (const p of c.polygons) for (const r of [p.outer, ...p.inners]) {
    const pts = r.map(toLocal);
    const area = pts.reduce((s, a, i) => { const b = pts[(i + 1) % pts.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.05) continue;
      // Наружу от коридора: для внешнего кольца против часовой — вправо от направления обхода (у дыр — наоборот)
      const s = (area > 0 ? 1 : -1) * (r === p.outer ? 1 : -1);
      const nx = s * (b[1] - a[1]) / len, ny = -s * (b[0] - a[0]) / len;
      // Край свободен, если свободны его середина и четверти: примыкание частью — стена только там, где нет соседа
      const free = (t: number) => {
        const m: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const out: Pt = [m[0] + nx * CORRIDOR_EDGE_PROBE, m[1] + ny * CORRIDOR_EDGE_PROBE];
        if (floors.some((f) => f.key !== c.key && inPoly(out, f.outer, f.inners))) return false;
        if (walls.some((w) => nearLine(m, w, CORRIDOR_EDGE_PROBE))) return false;
        return !shell.some((poly) => poly.some((ring) => nearLine(m, ring, CORRIDOR_EDGE_PROBE)));
      };
      if (![0.25, 0.5, 0.75].every(free)) continue;
      for (const z of [bottom, top]) lines.push(a[0], a[1], z, b[0], b[1], z);
      lines.push(a[0], a[1], bottom, a[0], a[1], top, b[0], b[1], bottom, b[0], b[1], top);
    }
  }
  return lines;
}
