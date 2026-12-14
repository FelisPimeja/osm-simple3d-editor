import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
import * as THREE from 'three';
let server,UnderlayMeshes,rasterFloorMaterial;
before(async()=>{server=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({UnderlayMeshes}=await server.ssrLoadModule('/src/render/underlay-meshes.ts'));({rasterFloorMaterial}=await server.ssrLoadModule('/src/render/raster-floor.ts'));});
after(async()=>server.close());
function fixture(elevation=0,tilt=0){
 const underlays=new UnderlayMeshes(()=>{}),texture=new THREE.Texture();
 const u={id:'a',center:[37,55],elevation,tilt,rotation:.7,spin:0,width:10,height:6,scale:2,mirror:true,opacity:.8,visible:true};
 const mesh=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({map:texture}));
 const e={u,mesh,model:new THREE.Matrix4(),outline:new THREE.Group()};
 underlays.entries.set(u.id,e);underlays.setFloor(0);return {underlays,e};
}
test('floor match is inclusive at ±10 cm, excluding vertical and distant rasters',()=>{
 for(const z of [-.1,0,.1]){const {underlays,e}=fixture(z);assert.equal(underlays.floorImages(e.model,0).length,1);assert.equal(e.mesh.position.z,-.03);assert.equal(e.mesh.material.depthTest,true);}
 for(const [z,tilt] of [[.101,0],[-.101,0],[0,Math.PI/2]]){const {underlays,e}=fixture(z,tilt);assert.equal(underlays.floorImages(e.model,0).length,0);}
});
test('image footprint respects rotation, scale and mirror without changing saved elevation',()=>{
 const {underlays,e}=fixture(.08);e.mesh.updateMatrix();
 const image=underlays.floorImages(e.model,0)[0];
 const point=new THREE.Vector3(.5,-.5,0).applyMatrix4(e.mesh.matrix).applyMatrix4(image.matrix);
 assert.ok(point.distanceTo(new THREE.Vector3(.5,-.5,0))<1e-8);
 assert.equal(e.u.elevation,.08);
 e.u.visible=false;assert.equal(underlays.floorImages(e.model,0).length,0);
 e.u.visible=true;underlays.setFloor(undefined);assert.equal(underlays.floorImages(e.model,0).length,0);
});
test('floor shader blends within UV bounds and keeps depth and opaque base material',()=>{
 let images=[{texture:new THREE.Texture(),matrix:new THREE.Matrix4(),opacity:.8}];
 const base=new THREE.MeshBasicMaterial({vertexColors:true});
 const {material,update}=rasterFloorMaterial(base,()=>images);
 const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <colorspace_fragment>'};
 material.onBeforeCompile(shader);
 assert.match(shader.fragmentShader,/greaterThanEqual/);assert.match(shader.fragmentShader,/lessThanEqual/);
 assert.match(shader.fragmentShader,/mix\(rfResult, rfBase, 0.10\)/);
 assert.equal(shader.uniforms.rfOpacity0.value,.8);assert.equal(material.depthTest,true);assert.equal(material.depthWrite,true);assert.equal(material.transparent,false);
 images[0].opacity=.4;update();assert.equal(shader.uniforms.rfOpacity0.value,.4);
 const key=material.customProgramCacheKey();images=[];update();assert.notEqual(material.customProgramCacheKey(),key);
 assert.equal(base.onBeforeCompile,THREE.Material.prototype.onBeforeCompile);
});
test('selection tint uses 25% opacity only within the raster footprint and retains depth testing',()=>{
 const images=[{texture:new THREE.Texture(),matrix:new THREE.Matrix4(),opacity:.5}];
 const base=new THREE.MeshBasicMaterial({transparent:true,opacity:1,depthWrite:false});
 const {material}=rasterFloorMaterial(base,()=>images,true);
 const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <colorspace_fragment>'};
 material.onBeforeCompile(shader);
 assert.match(shader.fragmentShader,/gl_FragColor.a \*= mix\(1.0, 0.25, rfCoverage\)/);
 assert.doesNotMatch(shader.fragmentShader,/gl_FragColor.rgb = mix/);
 assert.equal(material.depthTest,true);assert.equal(material.depthWrite,false);
 assert.equal(base.opacity,1);
});

test('cached shader variants retain raster uniforms across floor rebuild transitions',()=>{
 let images=[];
 const {material,update}=rasterFloorMaterial(new THREE.MeshBasicMaterial(),()=>images);
 const compile=()=>{const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <colorspace_fragment>'};material.onBeforeCompile(shader);return shader;};
 const empty=compile();
 const texture=new THREE.Texture(), matrix=new THREE.Matrix4().makeTranslation(3,4,0);
 images=[{texture,matrix,opacity:.5}];update();
 const filled=compile();
 // The renderer retains the latest uniform table when it reuses an older program.
 images=[];update();const emptyAgain=compile();
 images=[{texture,matrix,opacity:.75}];update();
 for(const shader of [empty,filled,emptyAgain]){
  assert.equal(shader.uniforms.rfMap0.value,texture);
  assert.equal(shader.uniforms.rfMatrix0.value,matrix);
  assert.equal(shader.uniforms.rfOpacity0.value,.75);
  assert.equal(shader.uniforms.rfMap0,filled.uniforms.rfMap0);
 }
});
