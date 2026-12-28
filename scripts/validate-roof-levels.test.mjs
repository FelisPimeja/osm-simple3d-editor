import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let vite, validateTags;
before(async () => {
  globalThis.localStorage = { getItem: () => 'en' };
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ validateTags } = await vite.ssrLoadModule('/src/edit/validate.ts'));
});
after(async () => { await vite.close(); delete globalThis.localStorage; });

const issues = (shape, levels = '1') => validateTags('way/134676870', {
  building: 'yes', 'building:levels': '2', 'roof:levels': levels,
  ...(shape === undefined ? {} : { 'roof:shape': shape }),
});
const flatWarning = (list) => list.filter(i => i.text.includes('roof:shape=flat'));

test('many requests detail without a false flat warning or destructive fix', () => {
  const result = issues('many');
  assert.equal(flatWarning(result).length, 0);
  assert.equal(result.filter(i => i.code === 'roof').length, 0);
  assert.ok(result.some(i => i.code === 'roof-detail' && !i.fix));
});
test('rendering fallbacks, unspecified and pitched shapes do not imply flat roofs', () => {
  for (const shape of ['mixed', 'mix', 'multi', 'gabled', 'pitched', 'unknown', undefined]) {
    assert.equal(flatWarning(issues(shape)).length, 0, String(shape));
  }
});
test('explicit flat roofs with positive roof levels still warn, including normalized spelling', () => {
  for (const shape of ['flat', ' Flat ']) assert.equal(flatWarning(issues(shape)).length, 1);
});
test('flat roofs with zero roof levels do not warn about roof levels', () => {
  assert.equal(flatWarning(issues('flat', '0')).length, 0);
});

 test('many on a detailed building is quiet, while parts still request refinement', () => {
  const tags = { building: 'yes', 'roof:shape': 'many' };
  assert.ok(!validateTags('way/1', tags, true).some(i => i.code === 'roof-detail'));
  assert.ok(validateTags('way/1', { ...tags, 'building:part': 'yes' }, true).some(i => i.code === 'roof-detail' && !i.fix));
});

test('building:levels:underground must be a non-negative integer', () => {
  const errors = (value) => validateTags('way/1', { building: 'yes', 'building:levels:underground': value }, false)
    .filter((i) => i.code === 'number');
  assert.equal(errors('2').length, 0);
  assert.equal(errors('0').length, 0);
  assert.equal(errors('-2').length, 1);
  assert.equal(errors('1.5').length, 1);
  assert.equal(errors('two').length, 1);
});

test('underground buildings and parts warn about positive above-ground levels without an automatic fix', () => {
  for (const kind of [{ building: 'train_station' }, { 'building:part': 'yes' }]) {
    for (const levels of ['1', '2', '0.5']) {
      const result = validateTags('way/1514595625', { ...kind, location: 'underground', 'building:levels': levels,
        'building:levels:underground': '1' }).filter(i => i.code === 'underground-levels');
      assert.equal(result.length, 1);
      assert.equal(result[0].level, 'warning');
      assert.equal(result[0].key, 'way/1514595625');
      assert.equal(result[0].fix, undefined);
    }
  }
});
test('underground levels warning excludes absent, zero, invalid and above-ground cases', () => {
  for (const location of [undefined, 'overground', 'underground']) {
    for (const levels of [undefined, '0', '-1', 'invalid', 'Infinity', ...(location === 'underground' ? [] : ['1'])]) {
      const tags = { building: 'yes', 'building:levels:underground': '1',
        ...(location === undefined ? {} : { location }), ...(levels === undefined ? {} : { 'building:levels': levels }) };
      assert.equal(validateTags('way/1', tags).filter(i => i.code === 'underground-levels').length, 0);
    }
  }
});

test('open roofs may have equal top and base, but inverted extents and enclosed parts still fail', () => {
  const issues = tags => validateTags('way/1', { 'building:part': 'roof', 'roof:shape': 'flat', ...tags });
  // Match codes rather than localized prose.
  const dimensional = list => list.filter(i => i.code === 'heights' || i.code === 'levels');
  assert.equal(dimensional(issues({'building:levels':'2','building:min_level':'2'})).length, 0);
  assert.equal(dimensional(issues({height:'6',min_height:'6'})).length, 0);
  assert.equal(dimensional(issues({height:'6','building:levels':'2'})).length, 0);
  assert.ok(dimensional(issues({'building:levels':'2','building:min_level':'3'})).length);
  assert.ok(dimensional(issues({height:'6',min_height:'7'})).length);
  assert.ok(dimensional(issues({wall:'yes','building:levels':'2','building:min_level':'2'})).length);
});
