import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const handler = source.match(/function deleteSelected\(\) \{[\s\S]*?\n\}/)[0]
  .replace('(k: string): string | undefined', '(k)')
  .replace('const edits: Parameters<typeof session.editMany>[0]', 'const edits')
  .replace('new Map<string, Tagged>()', 'new Map()')
  .replaceAll('focus!', 'focus').replaceAll('groupOf(k)!', 'groupOf(k)');
function dispatch(selection, features, groups, parents = []) {
  let edits, status;
  const context = {
    selection, focus: undefined,
    entity: (key) => features.find((f) => f.key === key),
    groupOf: (key) => groups.find((g) => g.key === key || g.members.includes(key)),
    session: { editMany: (value) => { edits = JSON.parse(JSON.stringify(value)); }, parentsOf: () => parents },
    tr: (message) => message, setStatus: (message) => { status = message; },
    isSolo: () => false, select: () => {},
  };
  runInNewContext(handler + '\ndeleteSelected();', context);
  return { edits, status };
}
const root = { key: 'relation/-2750', tags: { type: 'building' }, relMembers: [
  { type: 'way', ref: -1, role: 'outline' }, { type: 'way', ref: -2, role: 'part' },
  { type: 'relation', ref: -3, role: 'part' },
] };
const parts = [{ key: 'way/-1', tags: {} }, { key: 'way/-2', tags: {} }, { key: 'relation/-3', tags: { type: 'multipolygon' } }];
const group = { key: root.key, members: parts.map((p) => p.key) };
test('deleting a building container includes its outline and parts in one edit, without duplicates', () => {
  const { edits } = dispatch([root.key, parts[0].key], [root, ...parts], [group]);
  assert.deepEqual(edits, [root, ...parts].map(({ key }) => ({ key, delete: true })));
});
test('a part alone still requires building mode', () => {
  assert.equal(dispatch([parts[0].key], [root, ...parts], [group]).edits, undefined);
});
test('unrelated relation types remain protected', () => {
  assert.equal(dispatch(['relation/9'], [{ key: 'relation/9', tags: { type: 'route' } }], []).edits, undefined);
});
test('deleting a building removes its references from surviving parent relations', () => {
  const parent = { key: 'relation/10', relMembers: [{ type: 'relation', ref: -2750, role: '' }, { type: 'way', ref: 50, role: '' }] };
  const { edits } = dispatch([root.key], [root, ...parts], [group], [parent]);
  assert.deepEqual(edits.at(-1), { key: parent.key, members: [{ type: 'way', ref: 50, role: '' }] });
});
