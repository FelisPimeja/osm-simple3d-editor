import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';

const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const handler = source.match(/function deleteIndoorSelection\(\) \{[\s\S]*?\n\}/)[0];
function dispatch(indoorSelection, selectedRoomWalls) {
  const calls = [];
  const ctx = {indoorSelection, selectedRoomWalls, uploading:false, deletingIndoorWalls:false,
    canDeleteIndoorSelection:()=>true, isOpening:f=>!!f.opening, isDeletableSpace:f=>!!f.space,
    withPairs:f=>f};
  for (const name of ['deletePassages','deleteDoors','deleteIndoorSpaces','deleteIndoorWalls']) ctx[name]=()=>calls.push(name);
  runInNewContext(handler+'\ndeleteIndoorSelection();',ctx);
  return calls;
}
test('a selected room side reaches wall deletion with no whole objects selected',()=>{
  assert.deepEqual(dispatch([],[{key:'way/-3344',polygon:0,ring:0,edge:0}]),['deleteIndoorWalls']);
});
test('whole passages, openings and spaces retain their own deletion handlers',()=>{
  assert.deepEqual(dispatch([{passage:true}],[]),['deletePassages']);
  assert.deepEqual(dispatch([{opening:true}],[]),['deleteDoors']);
  assert.deepEqual(dispatch([{space:true}],[]),['deleteIndoorSpaces']);
});
test('mixed passage and room side selection reaches wall deletion',()=>{
  assert.deepEqual(dispatch([{passage:true}],[{key:'room'}]),['deleteIndoorWalls']);
});
