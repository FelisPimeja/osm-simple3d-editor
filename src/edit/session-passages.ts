import { isPassageTags, passageWidth, type PassageWay } from '../osm/roads';
import type { Tagged } from './session';

/** Passage candidates introduced or moved by edits, before the tile data reloads. */
export class SessionPassages {
  private readonly paths = new Map<string, PassageWay>();

  values(): PassageWay[] { return [...this.paths.values()]; }

  /** Return both previous and current axes for rebuilding all affected buildings. */
  update(keys: string[], get: (key: string) => Tagged | undefined, loaded: PassageWay[]): PassageWay[] {
    const changed = new Set(keys);
    const affected = [...loaded, ...this.paths.values()].filter(p => changed.has(`way/${p.id}`));
    // Session replacement and undoing a creation must not leave candidate ghosts.
    for (const key of this.paths.keys()) if (!get(key)) this.paths.delete(key);
    for (const key of keys) {
      if (!key.startsWith('way/')) continue;
      const entity = get(key);
      const poly = entity?.polygons?.[0];
      const line = entity?.line ?? (poly?.outerIds ? { ids: poly.outerIds, coords: poly.outer } : undefined);
      if (!entity || !isPassageTags(entity.tags) || !line || line.coords.length < 2 || line.ids.length !== line.coords.length) {
        this.paths.delete(key);
        continue;
      }
      const p = { id: Number(key.slice(4)), tags: { ...entity.tags }, nodes: line.ids.slice(), coords: line.coords.map(c => [...c] as [number, number]) };
      this.paths.set(key, p);
      affected.push(p);
    }
    return affected;
  }
}

/** Bounds of both axes, including the opening width and a small wall margin. */
export function passageEditBounds(paths: PassageWay[]): [number, number, number, number] | undefined {
  if (!paths.length) return;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of paths) for (const [x, y] of p.coords) {
    const half = passageWidth(p.tags) / 2 + 1;
    const dx = Math.max(1e-4, half / (111320 * Math.max(.01, Math.cos(y * Math.PI / 180))));
    const dy = Math.max(1e-4, half / 110540);
    w = Math.min(w, x - dx); s = Math.min(s, y - dy);
    e = Math.max(e, x + dx); n = Math.max(n, y + dy);
  }
  return Number.isFinite(w) ? [w, s, e, n] : undefined;
}
