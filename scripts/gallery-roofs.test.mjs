import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,galleryRoofHeights;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({galleryRoofHeights}=await vite.ssrLoadModule('/src/render/gallery-roofs.ts'));});
after(async()=>{await vite?.close();});
const ll=([x,y])=>[37+x/100000,55+y/111320];
const ring=points=>points.map(ll);
const roof=(tags={},inners=[])=>({key:'way/1',id:1,type:'way',version:1,kind:'part',hasParts:false,tags:{'building:part':'roof',layer:'1',...tags},polygons:[{outer:ring([[-10,-10],[10,-10],[10,10],[-10,10]]),inners}]});
const road=(tags={},coords=[[-20,0],[20,0]])=>({id:2,nodes:[3,4],coords:ring(coords),tags:{bridge:'yes',highway:'footway',layer:'1',level:'1',...tags}});
test('same layer roof rises above level=1 gallery without modifying tags',()=>{
  const f=roof(),w=road(),before=JSON.stringify([f,w]);
  assert.equal(galleryRoofHeights([f],[w]).get(f.key),5.6);
  assert.equal(JSON.stringify([f,w]),before);
});
test('building=roof also rises, with clearance measured below pitched roof',()=>{
  const f=roof({'building:part':undefined,building:'roof','roof:shape':'gabled'});
  assert.equal(galleryRoofHeights([f],[road()]).get(f.key),8.6);
});
test('any explicit roof height or floor tag is authoritative',()=>{
  for(const key of ['height','min_height','building:levels','building:min_level','roof:height','roof:levels']){
    const f=roof({[key]:'0'});assert.equal(galleryRoofHeights([f],[road()]).size,0,key);
  }
});
test('different layer, non-overlap and actual roof hole do not lift the roof',()=>{
  assert.equal(galleryRoofHeights([roof({layer:'0'})],[road()]).size,0);
  assert.equal(galleryRoofHeights([roof()],[road({},[[-20,20],[20,20]])]).size,0);
  const hole=ring([[-8,-8],[8,-8],[8,8],[-8,8]]);
  assert.equal(galleryRoofHeights([roof({},[hole])],[road({},[[-5,0],[5,0]])]).size,0);
});
test('removing the gallery restores the default roof height',()=>{
  const f=roof();assert.ok(galleryRoofHeights([f],[road()]).has(f.key));
  assert.equal(galleryRoofHeights([f],[]).size,0);
});
test('render-only roof height moves geometry while source height tags stay absent',async()=>{
  globalThis.window={};
  const {BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts');
  const f=roof(),height=galleryRoofHeights([f],[road()]).get(f.key);
  const layer=new BuildingsLayer('test');
  layer.setFocus([{...f,renderRoofHeight:height}]);
  const item=layer.groups.get('@focus').items[0];
  assert.ok(Math.abs(item.box.min.z-5.6)<.001);assert.ok(Math.abs(item.box.max.z-5.7)<.001);
  assert.equal(item.feature.tags.height,undefined);
  layer.setFocus([f]);
  assert.ok(Math.abs(layer.groups.get('@focus').items[0].box.max.z-3.1)<.001);
  layer.clear();delete globalThis.window;
});

test('higher-layer roof with unknown height clears a gallery fixed to its floor', () => {
  const f = roof({ layer: '2' });
  assert.equal(galleryRoofHeights([f], [road()]).get(f.key), 5.6);
  assert.equal(galleryRoofHeights([f], [road({ level: undefined })]).size, 0);
});
