import type { OsmElement, OsmMember } from './api';

/**
 * Каркас OSM (отладка): все точки, линии и отношения ответа /map как есть, без разбора на здания и дороги.
 * Хранится в тайле рядом с разобранными объектами — только при локальном запуске (DEV).
 */
export interface WireNode { id: number; lon: number; lat: number; tags?: Record<string, string> }
export interface WireWay { id: number; version: number; nodes: number[]; tags?: Record<string, string> }
export interface WireRelation { id: number; version: number; members: OsmMember[]; tags?: Record<string, string> }
export interface Wire { nodes: WireNode[]; ways: WireWay[]; relations: WireRelation[] }

export function toWire(elements: OsmElement[]): Wire {
  const w: Wire = { nodes: [], ways: [], relations: [] };
  for (const el of elements) {
    if (el.type === 'node') w.nodes.push({ id: el.id, lon: el.lon, lat: el.lat, ...(el.tags && { tags: el.tags }) });
    else if (el.type === 'way') w.ways.push({ id: el.id, version: el.version, nodes: el.nodes, ...(el.tags && { tags: el.tags }) });
    else w.relations.push({ id: el.id, version: el.version, members: el.members, ...(el.tags && { tags: el.tags }) });
  }
  return w;
}
