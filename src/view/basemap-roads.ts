import type { FilterSpecification, Map as MlMap } from 'maplibre-gl';
import { convertFilter, expression } from '@maplibre/maplibre-gl-style-spec';
import { ROAD_SYMBOL_KEY } from './road-label-visibility';

const symbolFilters = new WeakMap<MlMap, Map<string, { original: FilterSpecification | undefined; key: string }>>();

/** Hide vector road geometry and ground-level symbols replaced by elevated road models. */
export function syncBasemapRoadLayers(map: MlMap, active: boolean, roads: boolean, bridges: boolean, tunnels: boolean, allowed?: string[]) {
  let saved = symbolFilters.get(map);
  if (!saved) {
    saved = new Map();
    symbolFilters.set(map, saved);
  }
  const hidden = [...(active && bridges ? ['bridge'] : []), ...(active && tunnels ? ['tunnel'] : [])];
  const gate = active && (bridges || tunnels) && allowed !== undefined;
  const key = hidden.join(',') + (gate ? JSON.stringify(allowed) : '');
  for (const layer of map.getStyle().layers) {
    if (!('source-layer' in layer)) continue;
    const sourceLayer = layer['source-layer'];
    if (layer.type === 'line' && sourceLayer === 'transportation') {
      const kind = layer.id.split('_')[0];
      const ours = kind === 'road' ? roads : kind === 'bridge' ? bridges : kind === 'tunnel' ? tunnels : false;
      const visibility = active && ours ? 'none' : 'visible';
      if ((map.getLayoutProperty(layer.id, 'visibility') ?? 'visible') !== visibility) {
        map.setLayoutProperty(layer.id, 'visibility', visibility);
      }
    }
    if (layer.type !== 'symbol' || (sourceLayer !== 'transportation' && sourceLayer !== 'transportation_name')) continue;
    let state = saved.get(layer.id);
    if (!state) {
      state = { original: layer.filter, key: '' };
      saved.set(layer.id, state);
    }
    if (state.key === key) continue;
    const base = state.original === undefined ? undefined
      : expression.isExpressionFilter(state.original) ? state.original : convertFilter(state.original);
    const outside: FilterSpecification = ['!', ['in', ['get', 'brunnel'], ['literal', hidden]]];
    let filter: FilterSpecification | null = state.original ?? null;
    if (hidden.length) filter = base === undefined ? outside : ['all', base, outside] as FilterSpecification;
    if (gate) {
      const checked: FilterSpecification = ['any', ['!=', ['geometry-type'], 'LineString'],
        ['in', ['get', ROAD_SYMBOL_KEY], ['literal', allowed]]];
      filter = filter === null ? checked : ['all', filter, checked] as FilterSpecification;
    }
    state.key = key;
    map.setFilter(layer.id, filter);
  }
}
