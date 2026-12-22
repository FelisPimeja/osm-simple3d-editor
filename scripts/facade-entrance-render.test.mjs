import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';import {createServer} from 'vite';
let v,BuildingsLayer,parseBuildings;
before(async()=>{globalThis.window={};v=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({BuildingsLayer}=await v.ssrLoadModule('/src/render/buildings-layer.ts'));({parseBuildings}=await v.ssrLoadModule('/src/osm/model.ts'));});
after(async()=>{await v.close();delete globalThis.window;});
for(const defaults of [false,true])test(`facade entrances follow default building height (defaults=${defaults})`,()=>{
 const layer=new BuildingsLayer('test');
 layer.setGraphics({defaultHeight:defaults,edges:false});
 const make=(id,tags)=>({key:`way/${id}`,id,type:'way',version:1,kind:'building',hasParts:false,tags:{building:'yes',...tags},
  polygons:[{outer:[[37,55],[37.0001,55],[37.0001,55.0001],[37,55.0001]],outerIds:[1,2,3,4],inners:[]}],entrances:[{id:2,tags:{entrance:'yes'}}]});
 layer.setGroup('flat',[make(1,{})],[37,55]);
 layer.setGroup('height',[make(2,{height:'9'})],[37,55]);
 layer.setGroup('levels',[make(3,{'building:levels':'2'})],[37,55]);
 assert.equal(layer.groups.get('flat').entrances.length,defaults?1:0);
 if(!defaults)assert.equal(layer.groups.get('flat').entranceObj,undefined);
 assert.equal(layer.groups.get('height').entrances.length,1);
 assert.equal(layer.groups.get('levels').entrances.length,1);
});
test('facade entrance stays visible on the map while floor mode uses the door opening',()=>{
 const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
 const f={key:'way/1',id:1,type:'way',version:1,kind:'building',hasParts:false,tags:{building:'yes',height:'9'},
  polygons:[{outer:[[0,0],[5,0],[10,0],[10,10],[0,10]].map(ll),outerIds:[1,2,3,4,5],inners:[]}],entrances:[{id:2,tags:{entrance:'yes'}}]};
 const layer=new BuildingsLayer('test');layer.setGroup('tile',[f],[37,55]);
 const map=layer.groups.get('tile');
 assert.equal(map.entrances.length,1);
 const fills=map.entranceObj.children.filter(o=>o.isMesh),line=map.entranceObj.children.find(o=>o.isLineSegments);
 assert.ok(fills.length);assert.ok(line.geometry.getAttribute('position').count>0);
 for(const fill of fills){assert.equal(fill.material.depthWrite,false);assert.equal(fill.material.depthTest,true);assert.ok(line.renderOrder>fill.renderOrder);}
 // С 5beacb8: без indoor-стены у входа план проём не рисует — вход остаётся прямоугольником; со стеной — проём плана
 layer.setFocus([f]);layer.setLevel({floor:0,cut:3,items:[],doors:[]});
 assert.equal(layer.groups.get('@focus').entranceObj.children.filter(o=>o.isMesh).length,1);
 const wall={key:'way/9',kind:'wall',line:true,z:0,polygons:[{outer:[ll([0,0]),ll([10,0])],inners:[]}]};
 layer.setLevel({floor:0,cut:3,items:[wall],doors:[]});
 assert.equal(layer.groups.get('@focus').entranceObj?.children.filter(o=>o.isMesh).length??0,0);
 layer.setFocus(undefined);
 assert.equal(fills[0].material.clippingPlanes,null);
 assert.equal(line.material.clippingPlanes,null);
});

test('plain and coloured facade doors use facade lighting and have a stencil shadow pass', () => {
 const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
 const f={key:'way/1',id:1,type:'way',version:1,kind:'building',hasParts:false,tags:{building:'yes',height:'9'},
  polygons:[{outer:[[0,0],[5,0],[10,0],[10,10],[5,10],[0,10]].map(ll),outerIds:[1,2,3,4,5,6],inners:[]}],
  entrances:[{id:2,tags:{entrance:'yes'}},{id:5,tags:{entrance:'yes',colour:'#884422'}}]};
 const layer=new BuildingsLayer('test');
 layer.setGroup('map',[f],[37,55]);
 const group=layer.groups.get('map');
 const fills=group.entranceObj.children.filter(o=>o.isMesh);
 const shaded=group.entranceShade.children;
 assert.equal(fills.length,2);
 assert.deepEqual(fills.map(o=>o.material.color.getHexString()),['ffffff','884422']);
 for(const [i,fill] of fills.entries()){
  assert.ok(fill.material.isMeshLambertMaterial);
  assert.equal(fill.geometry.getAttribute('normal').count,fill.geometry.getAttribute('position').count);
  assert.equal(shaded[i].geometry,fill.geometry);
  assert.equal(shaded[i].material.color.getHexString(),fill.material.color.getHexString());
  assert.equal(shaded[i].material.stencilWrite,true);
  const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <aomap_fragment>\n#include <colorspace_fragment>'};
  fill.material.onBeforeCompile(shader);
  assert.ok(shader.uniforms.sunMatrix);
  assert.match(shader.fragmentShader,/sunShadeMul \* \(1\.0 - 0\.10 \* facadeShade\)/);
 }
});

test('off-contour copied windows cut facade geometry in map and building modes',async()=>{
 const THREE=await import('three');
 const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
 const f={key:'way/1',id:1,type:'way',version:1,kind:'building',hasParts:false,tags:{building:'yes',height:'12','building:levels':'4'},
  polygons:[{outer:[[0,0],[10,0],[10,10],[0,10]].map(ll),outerIds:[1,2,3,4],inners:[]}],
  windows:[{id:-10,at:ll([5,0]),tags:{window:'yes',level:'2','window:width':'2','window:height':'1','window:breast':'1'}}]};
 for(const focus of [false,true]){
  const layer=new BuildingsLayer('test');layer.setGraphics({windows:false,edges:true});
  if(focus)layer.setFocus([f]);else layer.setGroup('tile',[f],[37,55]);
  const g=layer.groups.get(focus?'@focus':'tile'),item=g.items[0],at=g.toLocal(ll([5,0]));
  const blocked=z=>{const ray=new THREE.Ray(new THREE.Vector3(at[0],at[1]-1,z),new THREE.Vector3(0,1,0)),p=item.positions;for(let i=0;i<item.wallVertices*3;i+=9){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromArray(p,i),new THREE.Vector3().fromArray(p,i+3),new THREE.Vector3().fromArray(p,i+6),false,hit)&&Math.abs(hit.y-at[1])<.05)return true;}return false;};
  assert.equal(blocked(7.5),false,`aperture cut, focus=${focus}`);
  assert.equal(blocked(6.5),true,'wall below sill stays solid');assert.equal(blocked(8.5),true,'lintel stays solid');
  if(focus){const place=g.entrances.find(e=>e.id===-10);assert.ok(place?.window,'copied window remains selectable in building mode');}
 }
});

test('uploaded separate window nodes reload as facade openings without contour membership',async()=>{
 const THREE=await import('three');
 const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
 const coords=[[0,0],[10,0],[10,10],[0,10],[5,0],[5,2]];
 const elements=coords.map((p,i)=>{const [lon,lat]=ll(p);return {type:'node',id:i+1,version:1,lon,lat,...(i>=4?{tags:{window:'yes',level:'2','window:width':'2','window:height':'1','window:breast':'1'}}:{})};});
 elements.push({type:'way',id:10,version:1,nodes:[1,2,3,4,1],tags:{building:'yes',height:'12','building:levels':'4'}});
 const {features}=parseBuildings(elements),f=features[0];
 assert.deepEqual(f.windows.map(w=>w.id),[5]);
 assert.deepEqual(f.windows[0].at,ll([5,0]));
 assert.ok(!f.polygons[0].outerIds.includes(5));
 const layer=new BuildingsLayer('uploaded');layer.setGraphics({windows:false,windowsNeighbours:true});layer.setGroup('map',features,[37,55]);
 const g=layer.groups.get('map'),item=g.items[0],at=g.toLocal(ll([5,0]));
 const ray=new THREE.Ray(new THREE.Vector3(at[0],at[1]-1,7.5),new THREE.Vector3(0,1,0));
 let blocked=false;
 for(let i=0;i<item.wallVertices*3;i+=9){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromArray(item.positions,i),new THREE.Vector3().fromArray(item.positions,i+3),new THREE.Vector3().fromArray(item.positions,i+6),false,hit)&&Math.abs(hit.y-at[1])<.05)blocked=true;}
 assert.equal(blocked,false,'loaded window cuts the map facade');
 layer.setFocus(features);assert.ok(layer.groups.get('@focus').entrances.some(e=>e.id===5));
});
