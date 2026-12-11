import { parseLevels, type IndoorFeature, type IndoorKind, type LonLat, type MemberWay, type Polygon } from '../osm/model';
import type { ObjectEdit } from './session';

type Node = { p: LonLat; id: number };
/** Build a new area from complete geometry, with fresh member ways and target-floor nodes. */
export function createIndoorArea(polys: Polygon[], sourceTags: Record<string, string>, nodeFor: (p: LonLat) => Node,
  nextId: () => number, thread: (ring: Node[]) => Node[] = r => r, forceRelation = false): { feature: IndoorFeature; edits: ObjectEdit[] } | undefined {
  if (!polys.length) return;
  const ring = (coords: LonLat[]) => {
    const nodes = coords.map(nodeFor).filter((q, i, a) => i === 0 || q.id !== a[i - 1].id);
    if (nodes.length > 1 && nodes[0].id === nodes.at(-1)!.id) nodes.pop();
    return nodes.length >= 3 && new Set(nodes.map(q => q.id)).size >= 3 ? thread(nodes) : undefined;
  };
  const prepared = [];
  for (const p of polys) {
    const outer = ring(p.outer), inners = p.inners.map(ring);
    // Never silently lose an island or a hole if snapping collapses a ring.
    if (!outer || inners.some(r => !r)) return;
    prepared.push({ outer, inners: inners as Node[][] });
  }
  const tags = { ...sourceTags };
  delete tags.type;
  const kind = (['room', 'corridor', 'area', 'level', 'wall', 'column'].includes(tags.indoor) ? tags.indoor : 'area') as IndoorKind;
  const relation = forceRelation || prepared.length > 1 || prepared.some(p => p.inners.length);
  if (kind === 'wall' && !relation) tags.area ??= 'yes';
  const polygons = prepared.map(p => ({ outer: p.outer.map(q => q.p), outerIds: p.outer.map(q => q.id),
    inners: p.inners.map(r => r.map(q => q.p)), innerIds: p.inners.map(r => r.map(q => q.id)) }));
  const id = nextId(), key = `${relation ? 'relation' : 'way'}/${id}`;
  const edits: ObjectEdit[] = [];
  if (relation) {
    const ways: MemberWay[] = [];
    for (const p of prepared) for (const [r, role] of [[p.outer, 'outer'] as const, ...p.inners.map(r => [r, 'inner'] as const)]) {
      const ref = nextId(), memberKey = `way/${ref}`;
      const line = { ids: [...r.map(q => q.id), r[0].id], coords: [...r.map(q => q.p), r[0].p] };
      edits.push({ key: memberKey, create: { key: memberKey, version: 0, tags: {}, line } });
      ways.push({ id: ref, role, nodes: line.ids });
    }
    tags.type = 'multipolygon';
    edits.push({ key, create: { key, type: 'relation', id, version: 0, tags, polygons, ways,
      relMembers: ways.map(w => ({ type: 'way' as const, ref: w.id, role: w.role })) } as ObjectEdit['create'] });
  } else edits.push({ key, create: { key, version: 0, tags, polygons } });
  return { feature: { key, kind, tags, polygons, levels: parseLevels(tags.level) }, edits };
}

/** Compare all boundaries, allowing ring rotation, reversed winding and reordered parts. */
export function sameIndoorShape(a: IndoorFeature, b: IndoorFeature): boolean {
  const near = (p: LonLat, q: LonLat) => Math.abs(p[0] - q[0]) < 5e-7 && Math.abs(p[1] - q[1]) < 5e-7;
  if (a.point || b.point) return !!a.point && !!b.point && near(a.point, b.point);
  if (!!a.line !== !!b.line) return false;
  const ring = (a: LonLat[], b: LonLat[]) => a.length === b.length && a.length > 0 && b.some((q, start) => near(a[0], q)
    && ([1, -1].some(dir => a.every((p, i) => near(p, b[(start + dir * i + b.length) % b.length])))));
  const match = <T>(a: T[], b: T[], same: (x: T, y: T) => boolean) => {
    if (a.length !== b.length) return false;
    const remaining = [...b];
    for (const x of a) { const i = remaining.findIndex(y => same(x, y)); if (i < 0) return false; remaining.splice(i, 1); }
    return true;
  };
  return match(a.polygons, b.polygons, (p, q) => ring(p.outer, q.outer) && match(p.inners, q.inners, ring));
}
