import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
import pc from 'polygon-clipping';
import {readFileSync} from 'node:fs';
let vite,finiteCutPieces;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({finiteCutPieces}=await vite.ssrLoadModule('/src/edit/finite-cut.ts'));});
after(async()=>await vite.close());
const face=[[[0,0],[10,0],[10,10],[0,10],[0,8],[8,8],[8,2],[0,2],[0,0]]];
const side=[[[5,-100],[100,-100],[100,100],[5,100],[5,-100]]];
const split=()=>[...pc.intersection(face,side),...pc.difference(face,side)];
test('short cut through one arm does not cut the distant arm of the same room',()=>{
 const pieces=finiteCutPieces(split(),[[5,-1],[5,3]],face);
 assert.equal(split().length,3);assert.equal(pieces.length,2);
 assert.deepEqual(pc.xor(face,...pieces),[]);
 assert.deepEqual(pc.intersection(pieces[0],pieces[1]),[]);
});
test('end inside the room extends only to the first wall',()=>{
 assert.equal(finiteCutPieces(split(),[[5,-1],[5,1]],face).length,2);
});
test('long drawn cut may intentionally split both arms',()=>{
 assert.equal(finiteCutPieces(split(),[[5,-1],[5,11]],face).length,3);
});
test('unreached polygon is rejoined rather than split',()=>{
 assert.equal(finiteCutPieces(split(),[[5,-3],[5,-1]],face).length,1);
});
test('polygon wall split persists separate selectable geometry, including closed line walls',async()=>{
 const {isIndoorCutPolygon,indoorUnionGeometry}=await vite.ssrLoadModule('/src/edit/indoor-union.ts');
 const {EditSession}=await vite.ssrLoadModule('/src/edit/session.ts');
 const outer=[[0,0],[10,0],[10,1],[0,1]];
 const half=[[[5,-10],[20,-10],[20,10],[5,10],[5,-10]]];
 for(const line of [false,true]){
  const wall={key:'way/1572319834',kind:'wall',line,tags:{indoor:'wall',level:'0',area:'yes'},levels:[0],
   polygons:[{outer:line?[...outer,outer[0]]:outer,outerIds:line?[1,2,3,4,1]:[1,2,3,4],inners:[]}]};
  assert.equal(isIndoorCutPolygon(wall),true);
  assert.equal(isIndoorCutPolygon({...wall,line:true,polygons:[{...wall.polygons[0],outerIds:[1,2,3,4]}]}),false);
  const pieces=finiteCutPieces([...pc.intersection([outer],half),...pc.difference([outer],half)],[[5,-1],[5,2]],[outer]);
  assert.equal(pieces.length,2);
  const session=new EditSession([],()=>{});
  session.track({key:wall.key,version:1,tags:wall.tags,...(line?{line:{ids:wall.polygons[0].outerIds,coords:wall.polygons[0].outer}}:{polygons:wall.polygons})});
  const rings=pieces.map(p=>p[0].slice(0,-1).map((q,i)=>({id:-i-1,p:q})));
  session.editMany([{key:wall.key,...indoorUnionGeometry(wall,rings[0])},
   {key:'way/-99',create:{key:'way/-99',version:0,tags:wall.tags,...indoorUnionGeometry({...wall,line:false},rings[1])}}]);
  const kept=session.get(wall.key),created=session.get('way/-99');
  assert.deepEqual(pc.intersection([kept.polygons[0].outer],[created.polygons[0].outer]),[]);
  assert.deepEqual(pc.xor([outer],[kept.polygons[0].outer],[created.polygons[0].outer]),[]);
  if(line) assert.deepEqual(kept.line.coords,kept.polygons[0].outer);
  session.undo();
  assert.equal(session.get('way/-99'),undefined);
 }
});

const sameInnerRing=JSON.parse(readFileSync(new URL('./fixtures/split-same-inner-ring.json',import.meta.url)));
const area=r=>Math.abs(r.slice(0,-1).reduce((s,p,i)=>s+p[0]*r[i+1][1]-r[i+1][0]*p[1],0))/2;
const polyArea=p=>area(p[0])-p.slice(1).reduce((s,r)=>s+area(r),0);
test('recorded relation/-518: a cut from one hole edge to another keeps the neighbouring cell separate',()=>{
 const {local:face,plane,path}=sameInnerRing;
 const raw=[...pc.intersection(face,plane),...pc.difference(face,plane)];
 const pieces=finiteCutPieces(raw,path,face);
 assert.equal(pieces.length,2);
 assert.deepEqual(pc.xor(face,...pieces),[]);
 assert.deepEqual(pc.intersection(...pieces),[]);
 assert.ok(pieces.every(p=>polyArea(p)>.05));
 assert.ok(Math.min(...pieces.map(polyArea))<5);
 const reversed=finiteCutPieces(raw,[...path].reverse(),face);
 assert.equal(reversed.length,2);
 assert.deepEqual(pieces.map(polyArea).sort((a,b)=>a-b).map(a=>a.toFixed(7)),reversed.map(polyArea).sort((a,b)=>a-b).map(a=>a.toFixed(7)));
});
test('hole-to-hole pocket preserves other holes and does not cut a distant arm',()=>{
 const face=[[[0,0],[20,0],[20,20],[0,20],[0,0]],[[6,6],[6,14],[14,14],[14,6],[6,6]],[[2,2],[4,2],[4,4],[2,4],[2,2]]];
 const path=[[6,7],[5,7],[5,13],[6,13]];
 const plane=[[[5,-100],[100,-100],[100,100],[5,100],[5,-100]]];
 const raw=[...pc.intersection(face,plane),...pc.difference(face,plane)];
 for(const rings of [face,[face[0],...face.slice(1).map(r=>[...r].reverse())]]){
  const pieces=finiteCutPieces(raw,path,rings);
  assert.equal(pieces.length,2);
  assert.deepEqual(pc.xor(face,...pieces),[]);
  assert.deepEqual(pc.intersection(...pieces),[]);
  assert.equal(Math.min(...pieces.map(polyArea)),6);
 }
});
test('a line through the hole interior alone does not create a cell',()=>{
 const face=[[[0,0],[10,0],[10,10],[0,10],[0,0]],[[3,3],[3,7],[7,7],[7,3],[3,3]]];
 const plane=[[[5,-100],[100,-100],[100,100],[5,100],[5,-100]]];
 const raw=[...pc.intersection(face,plane),...pc.difference(face,plane)];
 const pieces=finiteCutPieces(raw,[[5,3],[5,7]],face);
 assert.equal(pieces.length,1);
 assert.deepEqual(pc.xor(face,...pieces),[]);
});

test('bent cut returning to a concave outer boundary keeps its pocket',()=>{
 const face=[[[0,0],[12,0],[12,12],[8,12],[8,10],[3,10],[3,12],[0,12],[0,0]]];
 const path=[[3,10],[3,3],[9,3],[9,10],[8,10]];
 for(const line of [path,[...path].reverse()]){
  const pieces=finiteCutPieces([face],line,face);
  assert.equal(pieces.length,2);
 }
});
