import type { ExpressionSpecification, FilterSpecification, Map as MlMap } from 'maplibre-gl';
import { convertFilter, expression } from '@maplibre/maplibre-gl-style-spec';

type LonLat = [number, number];

/** Исходные фильтры POI-слоёв подложки: id → фильтр. */
const original = new WeakMap<MlMap, Map<string, unknown>>();
const lastKey = new WeakMap<MlMap, string>();

/**
 * Значки и подписи POI подложки внутри здания скрыть (rings — его контуры), undefined — вернуть. На плане этажа
 * помещения подписаны своими значками; POI тайлов (OpenFreeMap и т. п.) с теми же магазинами ложились поверх дублем.
 */
export function clipBasemapPois(map: MlMap, rings: LonLat[][] | undefined) {
  const key = rings ? JSON.stringify(rings) : '';
  if ((lastKey.get(map) ?? '') === key) return;
  lastKey.set(map, key);
  let saved = original.get(map);
  if (!saved) {
    saved = new Map();
    for (const l of map.getStyle().layers) if (l.type === 'symbol' && 'source-layer' in l && l['source-layer'] === 'poi') saved.set(l.id, l.filter);
    original.set(map, saved);
  }
  const outside: ExpressionSpecification | undefined = rings?.length
    ? ['!', ['within', { type: 'MultiPolygon', coordinates: rings.map((r) => [closed(r)]) }]] as unknown as ExpressionSpecification : undefined;
  for (const [id, filter] of saved) {
    if (!map.getLayer(id)) continue;
    const f = filter as FilterSpecification | undefined;
    if (!outside) { map.setFilter(id, f ?? null); continue; }
    const base = f === undefined ? undefined : expression.isExpressionFilter(f) ? f : convertFilter(f);
    map.setFilter(id, base === undefined ? outside : ['all', base, outside] as ExpressionSpecification);
  }
}

const closed = (r: LonLat[]): LonLat[] => (r.length && (r[0][0] !== r.at(-1)![0] || r[0][1] !== r.at(-1)![1]) ? [...r, r[0]] : r);
