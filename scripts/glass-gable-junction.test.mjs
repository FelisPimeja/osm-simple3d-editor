import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,BuildingsLayer;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});
const features=JSON.parse(readFileSync(new URL('./fixtures/glass-gable-junction.json',import.meta.url)));
function junction(g){
 const roof=g.byKey.get('way/1591596241'),other=g.byKey.get('way/1591596252');
 const [a,b]=roof.feature.polygons[0].outer.slice(1,3).map(g.toLocal);
 const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy),shared=[];
 for(let v=0;v<roof.wallVertices;v+=3){
  const p=Array.from(roof.positions.slice(v*3,(v+3)*3));
  if([0,3,6].every(k=>Math.abs((p[k]-a[0])*dy-(p[k+1]-a[1])*dx)/length<.01)&&Math.max(p[2],p[5],p[8])>7.01)shared.push(v);
 }
 return {roof,other,shared};
}
const rendered=(g,it,v)=>Array.from(g.mesh.geometry.attributes.position.array.slice((it.start+v)*3,(it.start+v+3)*3));
for(const mode of ['map','focus'])test(`glass roof gable does not overlap way/1591596252 (${mode})`,()=>{
 const layer=new BuildingsLayer('test');
 try {
  if(mode==='map')layer.setGroup('tile',features,features[0].polygons[0].outer[0]);else layer.setFocus(features);
  const g=layer.groups.get(mode==='map'?'tile':'@focus'),{roof,other,shared}=junction(g);
  assert.ok(shared.length>=2,'actual gable triangles reproduce the shared facade');
  assert.equal(roof.glassWalls,false);assert.equal(roof.glassRoof,true);
  for(const v of shared)assert.ok(rendered(g,roof,v).every(x=>x===0),'redundant gable is omitted from the opaque render buffer');
  assert.ok(roof.positions.some(z=>z===8.5),'editable source geometry is retained');
  assert.ok(rendered(g,other,0).some(x=>x!==0),'the opaque neighbour remains visible through the roof');
  const outer=[];for(let v=0;v<roof.wallVertices;v+=3)if(!shared.includes(v))outer.push(...rendered(g,roof,v));
  assert.ok(outer.some(x=>x!==0),'exterior gable remains visible');
  const original=roof.positions;
  g.hidden.add(other.feature.key);layer.rebuildGeometry(g);
  for(const v of shared)assert.deepEqual(rendered(g,roof,v),Array.from(original.slice(v*3,(v+3)*3)),'hiding the neighbour restores the exposed gable');
  g.hidden.delete(other.feature.key);layer.rebuildGeometry(g);
  for(const v of shared)assert.ok(rendered(g,roof,v).every(x=>x===0));
  assert.equal(roof.positions,original);
 } finally {layer.clear();}
});

test('an opaque gable behind a glass neighbour stays visible',()=>{
 const layer=new BuildingsLayer('test');
 try {
  layer.setFocus(features.map(f=>f.id===1591596252?{...f,tags:{...f.tags,'building:material':'glass'}}:f));
  const g=layer.groups.get('@focus'),{roof,shared}=junction(g);
  for(const v of shared)assert.deepEqual(rendered(g,roof,v),Array.from(roof.positions.slice(v*3,(v+3)*3)));
 } finally {layer.clear();}
});
