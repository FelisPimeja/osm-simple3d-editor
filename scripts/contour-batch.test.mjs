import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeContourRewrites } from '../src/edit/contour-batch.ts';

const rewrite = (ids, fresh) => ({ ids, fresh: new Set(fresh) });
test('adjacent fillets merge even when both replace the other fillet anchor', () => {
  const base = [1,2,3,4,5,6,7,8];
  const changes = [rewrite([1,2,-1,-2,5,6,7,8],[-1,-2]), rewrite([1,2,3,4,-3,-4,7,8],[-3,-4])];
  assert.deepEqual(mergeContourRewrites(base,changes),[1,2,-1,-2,-3,-4,7,8]);
  assert.deepEqual(mergeContourRewrites(base,changes.reverse()),[1,2,-1,-2,-3,-4,7,8]);
});
test('replacements across the cyclic seam and reversed neighbors retain every section', () => {
  const result = mergeContourRewrites([1,2,3,4,5,6,7,8], [
    rewrite([3,4,5,6,-1,-2,2],[-1,-2]),
    rewrite([1,2,3,-3,-4,6,7,8],[-3,-4]),
  ]);
  assert.deepEqual(result,[2,3,-3,-4,6,-1,-2]);
});
test('overlapping selection is rejected, including a whole ring and one of its arcs', () => {
  assert.equal(mergeContourRewrites([1,2,3,4], [rewrite([1,-1,4],[-1]),rewrite([1,2,-2,4],[-2])]),undefined);
  assert.equal(mergeContourRewrites([1,2,3], [rewrite([-1,-2,-3],[-1,-2,-3]),rewrite([1,-4,3],[-4])]),undefined);
});
test('tagged nodes moved onto new curves retain their place within the replacement', () => {
  assert.deepEqual(mergeContourRewrites([1,2,3,4,5], [rewrite([1,-1,3,-2,5],[-1,3,-2])]), [1,-1,3,-2,5]);
});
