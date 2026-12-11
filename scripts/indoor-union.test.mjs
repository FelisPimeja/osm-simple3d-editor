import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isIndoorUnionPolygon,indoorUnionSignature} from '../src/edit/indoor-union.ts';
const wall={key:'way/1',kind:'wall',tags:{indoor:'wall',level:'0'},polygons:[],levels:[0]};
test('polygon walls are eligible, linear walls and POIs are not',()=>{
 assert.equal(isIndoorUnionPolygon(wall),true);
 assert.equal(isIndoorUnionPolygon({...wall,line:true}),false);
 assert.equal(isIndoorUnionPolygon({...wall,point:[0,0]}),false);
 assert.equal(isIndoorUnionPolygon({...wall,kind:'room',tags:{indoor:'room',level:'0'}}),true);
});
test('walls with different heights or levels cannot silently lose volume tags',()=>{
 const sig=indoorUnionSignature(wall);
 assert.equal(indoorUnionSignature(structuredClone(wall)),sig);
 for(const tags of [{height:'3'},{min_height:'1'},{min_level:'1'},{level:'1'},{indoor:'room'}])
  assert.notEqual(indoorUnionSignature({...wall,tags:{...wall.tags,...tags}}),sig);
});
test('closed line walls may merge but open line walls remain ineligible',async()=>{
 const {indoorUnionGeometry}=await import('../src/edit/indoor-union.ts');
 const ring=[{id:1,p:[0,0]},{id:2,p:[1,0]},{id:3,p:[1,1]}];
 const closed={...wall,tags:{...wall.tags,area:'yes'},line:true,polygons:[{outer:[...ring.map(q=>q.p),ring[0].p],outerIds:[1,2,3,1],inners:[]}]};
 assert.equal(isIndoorUnionPolygon(closed),true);
 const result=indoorUnionGeometry(closed,ring);
 assert.deepEqual(result.line.ids,[1,2,3,1]);
 assert.deepEqual(result.polygons[0].outerIds,result.line.ids);
 assert.equal(isIndoorUnionPolygon({...closed,polygons:[{...closed.polygons[0],outerIds:[1,2,3,4]}]}),false);
 assert.equal(indoorUnionGeometry({...wall,line:false},ring).line,undefined);
});
test('union with a hole reuses the original outer way and creates untagged inner members',async()=>{
 const {indoorUnionHoleEdits}=await import('../src/edit/indoor-union.ts');
 const ring=(ids,coords)=>ids.map((id,i)=>({id,p:coords[i]}));
 const outer=ring([1,2,3,4],[[0,0],[10,0],[10,10],[0,10]]);
 const inner=ring([5,6,7,8],[[2,2],[8,2],[8,8],[2,8]]);
 let id=-100;
 const result=indoorUnionHoleEdits({...wall,key:'way/1572204863'},wall.tags,[outer,inner],()=>id--);
 assert.equal(result.feature.tags.type,'multipolygon');
 assert.equal(result.feature.line,false);
 assert.deepEqual(result.feature.polygons[0].innerIds,[[5,6,7,8]]);
 const kept=result.edits[0];
 assert.deepEqual(kept.tags,{});
 assert.deepEqual(kept.line.ids,[1,2,3,4,1]);
 const relation=result.edits.at(-1).create;
 assert.deepEqual(relation.relMembers,[{type:'way',ref:1572204863,role:'outer'},{type:'way',ref:-100,role:'inner'}]);
 assert.deepEqual(result.edits[1].create.tags,{});
 assert.deepEqual(result.edits[1].create.line.ids,[5,6,7,8,5]);
});

test('a bridge may join selected walls while preserving detached components of a multipolygon',async()=>{
 const {connectedIndoorUnion}=await import('../src/edit/indoor-union.ts');
 const rect=(x,y,w=1,h=1)=>[[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]]];
 const wall=[rect(0,0),rect(10,0),rect(20,0),rect(30,0)],other=[rect(2,0)],bridge=[rect(1,0)];
 assert.equal(connectedIndoorUnion([wall,other,bridge]),true);
 assert.equal(connectedIndoorUnion([wall,other]),false);
 assert.equal(connectedIndoorUnion([wall,other,[rect(1,2)]]),false);
 assert.equal(connectedIndoorUnion([[rect(0,0)],[rect(1,1)]]),false,'corner-only contact does not join objects');
});
test('multipart union preserves all outer/inner rings and retains the original way history',async()=>{
 const {indoorUnionMultiEdits}=await import('../src/edit/indoor-union.ts');
 let node=0,next=-10;
 const ring=points=>points.map(p=>({p,id:++node}));
 const parts=[[
  ring([[0,0],[3,0],[3,3],[0,3]]),ring([[1,1],[1,2],[2,2],[2,1]])
 ],[ring([[10,0],[11,0],[11,1],[10,1]])],[ring([[20,0],[21,0],[21,1],[20,1]])],[ring([[30,0],[31,0],[31,1],[30,1]])]];
 const keep={...wall,key:'way/123',tags:{...wall.tags,area:'yes'}};
 const made=indoorUnionMultiEdits(keep,keep.tags,parts,()=>next--);
 assert.equal(made.feature.polygons.length,4);assert.equal(made.feature.polygons[0].inners.length,1);
 const relation=made.edits.at(-1).create;
 assert.equal(relation.relMembers.filter(m=>m.role==='outer').length,4);assert.equal(relation.relMembers.filter(m=>m.role==='inner').length,1);
 assert.deepEqual(relation.relMembers[0],{type:'way',ref:123,role:'outer'});
 assert.equal(made.edits[0].key,'way/123');assert.equal(made.edits[0].create,undefined);assert.deepEqual(made.edits[0].tags,{});
 assert.deepEqual(made.edits[0].line.ids,[...parts[0][0].map(n=>n.id),parts[0][0][0].id]);
 assert.equal(relation.tags.indoor,'wall');assert.equal(relation.tags.type,'multipolygon');
 assert.deepEqual(relation.polygons,made.feature.polygons);
});
test('multipart union of relations creates member ways rather than treating a relation as a way',async()=>{
 const {indoorUnionMultiEdits}=await import('../src/edit/indoor-union.ts');let next=-1;
 const ring=[{p:[0,0],id:1},{p:[1,0],id:2},{p:[0,1],id:3}];
 const made=indoorUnionMultiEdits({...wall,key:'relation/50'},wall.tags,[[ring],[ring.map(n=>({...n,p:[n.p[0]+5,n.p[1]]}))]],()=>next--);
 assert.ok(made.edits.slice(0,-1).every(e=>e.create&&e.key.startsWith('way/')));
 assert.ok(made.edits.at(-1).create.relMembers.every(m=>m.ref<0));
});

test('recorded free-area round trip preserves shared wall boundaries and detached parts',async()=>{
 const {readFile}=await import('node:fs/promises');const {default:pc}=await import('polygon-clipping');
 const {prepareIndoorUnion,connectedIndoorUnion}=await import('../src/edit/indoor-union.ts');
 const {inputs}=JSON.parse(await readFile(new URL('./fixtures/merge-wall-roundtrip.json',import.meta.url),'utf8'));
 assert.equal(connectedIndoorUnion(inputs),false,'recorded numerical discrepancy reproduces the rejection');
 const before=JSON.stringify(inputs),prepared=prepareIndoorUnion(inputs);
 assert.equal(connectedIndoorUnion(prepared),true);assert.equal(pc.union(...prepared).length,4,'merge bridge while retaining three detached parts');
 assert.equal(JSON.stringify(inputs),before,'source data unchanged');
});
test('boundary preparation keeps real gaps and point-only contacts disconnected',async()=>{
 const {prepareIndoorUnion,connectedIndoorUnion}=await import('../src/edit/indoor-union.ts');
 const rect=x=>[[[[x,0],[x+1,0],[x+1,1],[x,1],[x,0]]]];
 assert.equal(connectedIndoorUnion(prepareIndoorUnion([rect(0),rect(1.0001)])),false);
 assert.equal(connectedIndoorUnion(prepareIndoorUnion([rect(0),rect(1)])),true);
});
