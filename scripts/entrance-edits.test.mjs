import assert from 'node:assert/strict';import{test}from'node:test';import{withEntranceTags}from'../src/edit/entrance-edits.ts';
const f={key:'relation/17948500',polygons:[{outer:[[0,0],[1,0],[1,1]],outerIds:[1,2,3],inners:[]}]};
const tags={entrance:'main'},fallback=[{id:2,tags}];
test('restored session geometry retains loaded entrances before the shared registry is ready',()=>{
 const result=withEntranceTags(f,new Map(),new Map(),fallback);
 assert.deepEqual(result.entrances,fallback);assert.equal(f.entrances,undefined);
});
test('node edits override or remove an entrance without resurrecting loaded tags',()=>{
 assert.equal(withEntranceTags(f,new Map([[2,{door:'yes'}]]),new Map(),fallback).entrances,undefined);
 const edited={entrance:'service'};
 assert.equal(withEntranceTags(f,new Map([[2,edited]]),new Map([[2,tags]]),fallback).entrances[0].tags,edited);
});
test('window node edits reach the feature windows (shape, removal, new window)',()=>{
 const win={window:'yes'},w={...f,windows:[{id:3,tags:win}]};
 const shaped={window:'yes','window:shape':'circle'};
 assert.equal(withEntranceTags(w,new Map([[3,shaped]]),new Map(),[]).windows[0].tags,shaped);
 assert.equal(withEntranceTags(w,new Map([[3,{}]]),new Map(),[]).windows,undefined);
 assert.deepEqual(withEntranceTags(f,new Map([[1,win]]),new Map(),[]).windows,[{id:1,tags:win}]);
 assert.equal(withEntranceTags(w,new Map(),new Map(),[]),w);
});
test('copied window nodes attach by facade position without becoming contour vertices',()=>{
 const at=[.5,0],tags={window:'yes',level:'2'},window={id:-10,tags,at};
 const result=withEntranceTags(f,new Map([[-10,tags]]),new Map(),[],[window]);
 assert.deepEqual(result.windows,[window]);assert.deepEqual(result.polygons,f.polygons);
 assert.equal(withEntranceTags(f,new Map([[-10,tags]]),new Map(),[],[{...window,at:[.5,.1]}]).windows,undefined);
 assert.equal(withEntranceTags(f,new Map(),new Map(),[],[]).windows,undefined);
});

test('loaded off-contour windows survive unrelated edits and accept tag removal',()=>{
 const tags={window:'yes',level:'2'},window={id:100,tags,at:[.5,0]},loaded={...f,windows:[window]};
 assert.equal(withEntranceTags(loaded,new Map([[88,{name:'other'}]]),new Map()),loaded);
 const changed={...tags,'window:width':'2'};
 assert.equal(withEntranceTags(loaded,new Map([[100,changed]]),new Map()).windows[0].tags,changed);
 assert.equal(withEntranceTags(loaded,new Map([[100,{}]]),new Map()).windows,undefined);
});

test('indoor snapshots restore loose facade windows on every floor with stale building metadata',()=>{
 const at=[.5,0];
 const extra=Array.from({length:5},(_,level)=>({id:100+level,at,tags:{window:'yes',level:String(level)}}));
 const stale={...f,windows:[extra[1],extra[4]]};
 const result=withEntranceTags(stale,new Map(),new Map(),[],extra);
 assert.deepEqual(result.windows.map(w=>w.tags.level).sort(),['0','1','2','3','4']);
 const removed=withEntranceTags(stale,new Map([[102,{}]]),new Map(),[],extra);
 assert.equal(removed.windows.some(w=>w.id===102),false);
});
