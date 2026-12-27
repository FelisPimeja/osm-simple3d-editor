import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { createServer, transformWithOxc } from 'vite';
import { mergeContourRewrites } from '../src/edit/contour-batch.ts';
let vite, code, arc, fillet, validate, model;
before(async () => {
  vite = await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
  arc = await vite.ssrLoadModule('/src/edit/shape-arc.ts');
  fillet = await vite.ssrLoadModule('/src/edit/shape-fillet.ts');
  validate = await vite.ssrLoadModule('/src/edit/validate.ts');
  model = await vite.ssrLoadModule('/src/osm/model.ts');
  const src = readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
  const start = src.indexOf('function shapeArcPlan(');
  const end = src.indexOf('function previewShapeArcPlan(',start);
  code = (await transformWithOxc(src.slice(start,end),'contour-plan.ts')).code;
});
after(async () => vite.close());

function context(ring, holes = []) {
  const polygons = [{outer:ring,outerIds:ring.map((_,i)=>i+1),inners:holes,innerIds:holes.map((h,j)=>h.map((_,i)=>100+j*100+i))}];
  const f = {key:'way/1',type:'way',polygons,tags:{building:'yes'}};
  const ctx = { THREE, nextNewId:-100, shapeTool:{glue:false}, mergeContourRewrites, tr:s=>s,
    shapeRing:edge=>{const p=f.polygons[edge.poly];return {f,ring:edge.ring?p.inners[edge.ring-1]:p.outer,ids:edge.ring?p.innerIds[edge.ring-1]:p.outerIds}},
    overpassLayer:{focusToLocal:p=>p,focusToLngLat:(x,y)=>[x,y]},liveFeatures:()=>[f],
    session:{get:()=>undefined,lineEntities:()=>[]},sessionNodeTags:new Map(),dataEntrances:new Map(),
    replaceArcChain:arc.replaceArcChain,arcRingsTouch:arc.arcRingsTouch,selfIntersects:validate.selfIntersects,pointInRing:model.pointInRing,
    ringArea:r=>Math.abs(r.reduce((sum,p,i)=>{const q=r[(i+1)%r.length];return sum+p[0]*q[1]-q[0]*p[1]},0)/2),
    sideShared:()=>false,
  };
  vm.createContext(ctx);vm.runInContext(code,ctx);
  return {ctx,f};
}
function filletJob(ring, chain, radius, count=5) {
  const i = ring.indexOf(chain[0]), n=ring.length;
  const prev = ring[(i-1+n)%n], next = ring[(i+chain.length)%n];
  const sagitta=arc.detectArc(chain), fit=fillet.filletCornerFromArc(prev,chain,next,sagitta);
  assert.ok(fit);
  return {edge:{key:'way/1',poly:0,ring:0,i:(i-1+n)%n,chain:[prev,...chain,next]},
    points:fillet.filletPolyline(prev,fit.base[1],next,radius,count),fillet:{}};
}
function rounded() {
  const corners=[[[0,20],[0,0],[20,0]],[[0,0],[20,0],[20,20]],[[20,0],[20,20],[0,20]],[[20,20],[0,20],[0,0]]];
  const chains=corners.map(c=>fillet.filletPolyline(...c,3,3).slice(1,-1));
  return {ring:chains.flat(),chains};
}
test('all four adjacent fillets, including the cyclic seam, produce one combined ring with unique IDs', () => {
  const {ring,chains}=rounded(), {ctx,f}=context(ring), before=structuredClone(f);
  const jobs=chains.map(c=>filletJob(ring,c,2));
  const plan=ctx.shapeContourBatchPlan(jobs);
  assert.notEqual(typeof plan,'string',plan);
  assert.equal(plan.items.length,1);
  const rewrite=plan.items[0].rewrites[0];
  assert.equal(rewrite.coords.length,28);
  assert.equal(new Set(rewrite.ids).size,28);
  assert.equal(validate.selfIntersects(rewrite.coords),false);
  const arcs=arc.detectRingArcs(rewrite.coords);
  assert.equal(arcs.length,4);
  for(const a of arcs) assert.ok(Math.abs(arc.fitArcCircle(a.chain).radius-2)<1e-6);
  assert.deepEqual(f,before);
  assert.equal(ctx.nextNewId,-100,'planning must not allocate IDs');
});
test('combined invalid geometry is rejected even though individual replacements are built independently', () => {
  const {ring,chains}=rounded(), {ctx}=context(ring);
  const plan=ctx.shapeContourBatchPlan(chains.map(c=>filletJob(ring,c,12)));
  assert.equal(typeof plan,'string');
});
test('shared selection cannot cross an inner ring', () => {
  const a=arc.arcPolyline([0,0],[20,0],1,3), b=arc.arcPolyline([20,20],[0,20],1,3);
  const ring=[...a,...b], {ctx}=context(ring, [[[8,3],[8,7],[12,7],[12,3]]]);
  const job=(chain,sagitta)=>({edge:{key:'way/1',poly:0,ring:0,i:ring.indexOf(chain[0]),chain},points:arc.arcPolyline(chain[0],chain.at(-1),sagitta,5)});
  const valid=ctx.shapeContourBatchPlan([job(a,1),job(b,1)]);
  assert.notEqual(typeof valid,'string',valid);
  const invalid=ctx.shapeContourBatchPlan([job(a,5),job(b,1)]);
  assert.equal(typeof invalid,'string');
});
