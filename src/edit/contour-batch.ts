/** Merge replacements made against the same original cyclic ring. Adjacent replacements may
 * remove each other's anchors; insertions still belong at those anchors' original positions. */
export function mergeContourRewrites(base: number[], rewrites: { ids: number[]; fresh: ReadonlySet<number> }[]): number[] | undefined {
  const original = new Set(base), removed = new Set<number>(), slots = new Map<number, number[]>();
  for (const rewrite of rewrites) {
    const kept = new Set(rewrite.ids.filter(id => original.has(id) && !rewrite.fresh.has(id)));
    for (const id of base) if (!kept.has(id)) {
      if (removed.has(id)) return; // Two operations replace the same original node.
      removed.add(id);
    }
    if (!kept.size) {
      if (rewrites.length !== 1) return;
      return rewrite.ids;
    }
    let anchor = [...rewrite.ids].reverse().find(id => kept.has(id))!;
    for (const id of rewrite.ids) {
      if (kept.has(id)) anchor = id;
      else {
        if (!rewrite.fresh.has(id)) return;
        let block = slots.get(anchor);
        if (!block) slots.set(anchor, block = []);
        block.push(id);
      }
    }
  }
  return base.flatMap(id => [...(removed.has(id) ? [] : [id]), ...(slots.get(id) ?? [])]);
}
