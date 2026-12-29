import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import * as THREE from 'three';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
try {
  const { createPointCloud, drawPointClouds } = await vite.ssrLoadModule('/src/render/plugin-clouds.ts');
  test('cloud shares building projection; XYZ offsets move east, north, up and resources are disposed', () => {
    let repaints = 0, bounds, frames = [];
    const cloud = createPointCloud(() => repaints++, b => { bounds = b; });
    const renderer = { resetState() {}, render(scene, camera) { frames.push({ matrix: camera.projectionMatrix.clone(), points: scene.children[0] }); } };
    Object.assign(renderer, viewport());
    const main = new THREE.Matrix4().makeScale(2, 3, 4);
    cloud.setData({ origin: [-5.12, 55.54, 20], positions: new Float32Array([0, 0, 0, 10, 10, 10]) });
    drawPointClouds(renderer, main);
    const first = frames.at(-1), origin = new THREE.Vector3().applyMatrix4(first.matrix);
    const geometry = first.points.geometry, material = first.points.material;
    let freedGeometry = 0, freedMaterial = 0;
    geometry.addEventListener('dispose', () => freedGeometry++); material.addEventListener('dispose', () => freedMaterial++);
    cloud.setOffset([1, 2, 3]); drawPointClouds(renderer, main);
    const shifted = new THREE.Vector3().applyMatrix4(frames.at(-1).matrix);
    assert.ok(shifted.x > origin.x); assert.ok(shifted.y < origin.y); assert.ok(shifted.z > origin.z);
    cloud.fit(); assert.ok(bounds[0] < bounds[2] && bounds[1] < bounds[3]);
    cloud.setVisible(false); frames = []; drawPointClouds(renderer, main); assert.equal(frames.length, 0);
    cloud.dispose(); cloud.dispose(); assert.equal(freedGeometry, 1); assert.equal(freedMaterial, 1);
    drawPointClouds(renderer, main); assert.equal(frames.length, 0); assert.ok(repaints > 0);
  });
  test('replacement releases old buffers; invalid buffers leave the current cloud intact', () => {
    const cloud = createPointCloud(() => {}, () => {}); let old, frees = 0;
    const renderer = { resetState() {}, render(scene) { old = scene.children[0].geometry; } };
    Object.assign(renderer, viewport());
    cloud.setData({ origin: [0, 0, 0], positions: new Float32Array([0, 0, 0]) });
    drawPointClouds(renderer, new THREE.Matrix4()); old.addEventListener('dispose', () => frees++);
    assert.throws(() => cloud.setData({ origin: [0, 0, 0], positions: new Float32Array([NaN, 0, 0]) }), /Non-finite/);
    assert.equal(frees, 0);
    cloud.setData({ origin: [0, 0, 0], positions: new Float32Array([1, 2, 3]) }); assert.equal(frees, 1);
    cloud.clear(); cloud.dispose();
  });
  test('incremental chunks share state and release resources on eviction', () => {
    let bounds, frames = [], freed = 0;
    const cloud = createPointCloud(() => {}, b => { bounds = b; });
    const renderer = { ...viewport(), render(scene) { frames.push(scene.children[0]); } };
    const data = lng => ({ origin: [lng, 0, 0], positions: new Float32Array([0, 0, 0]) });
    cloud.setChunk('a', data(0)); cloud.setChunk('b', data(1));
    drawPointClouds(renderer, new THREE.Matrix4()); assert.equal(frames.length, 2);
    frames[0].geometry.addEventListener('dispose', () => freed++);
    cloud.setChunkVisible('a', false); frames = []; drawPointClouds(renderer, new THREE.Matrix4()); assert.equal(frames.length, 1);
    cloud.setVisible(false); cloud.setVisible(true); frames = []; drawPointClouds(renderer, new THREE.Matrix4()); assert.equal(frames.length, 1);
    cloud.removeChunk('a'); assert.equal(freed, 1); cloud.removeChunk('a'); assert.equal(freed, 1);
    cloud.fit([-2, -1, 2, 1]); assert.deepEqual(bounds, [-2, -1, 2, 1]);
    assert.throws(() => cloud.fit([2, 0, 1, 0]), /Invalid/);
    cloud.setData(data(2)); frames = []; drawPointClouds(renderer, new THREE.Matrix4()); assert.equal(frames.length, 1);
    cloud.dispose(); frames = []; drawPointClouds(renderer, new THREE.Matrix4()); assert.equal(frames.length, 0);
  });
  test('clipping follows offsets, replacement and future chunks, and restores original point data', () => {
    const cloud = createPointCloud(() => {}, () => {}), frames = [];
    const renderer = { ...viewport(), render(scene) { frames.push(scene.children[0].geometry); } };
    const polygon = { outer: [[-.0001,-.0001],[.0001,-.0001],[.0001,.0001],[-.0001,.0001]], inners: [] };
    cloud.setClip({ polygons: [polygon], buffer: 2 });
    const positions = new Float32Array([0,0,0, 100,0,0]);
    cloud.setChunk('a',{origin:[0,0,0],positions});
    drawPointClouds(renderer,new THREE.Matrix4());
    assert.deepEqual([...frames.at(-1).index.array],[0]);
    assert.equal(frames.at(-1).getAttribute('position').array, positions);
    cloud.setOffset([-100,0,0]);
    assert.deepEqual([...frames.at(-1).index.array],[1]);
    cloud.setChunk('b',{origin:[0,0,0],positions}); frames.length=0;
    drawPointClouds(renderer,new THREE.Matrix4());
    assert.equal(frames.length,2);
    for (const g of frames) assert.deepEqual([...g.index.array],[1]);
    assert.throws(()=>cloud.setClip({polygons:[polygon],buffer:-1}),/Invalid/);
    cloud.setClip(); for (const g of frames) assert.equal(g.index,null);
    cloud.dispose();
  });
  test('class filters intersect clipping and persist across new blocks, replacements and clear', () => {
    const cloud=createPointCloud(()=>{},()=>{}),frames=[];
    const renderer={...viewport(),render(scene){frames.push(scene.children[0].geometry)}};
    const positions=new Float32Array([0,0,0, 5,0,0, 100,0,0]),classifications=new Uint8Array([2,6,6]);
    const data={origin:[0,0,0],positions,classifications};
    try {
      cloud.setHiddenClasses([6]);cloud.setChunk('a',data);
      drawPointClouds(renderer,new THREE.Matrix4());assert.deepEqual([...frames.at(-1).index.array],[0]);
      assert.equal(frames.at(-1).getAttribute('position').array,positions);
      cloud.setClip({polygons:[{outer:[[-.0001,-.0001],[.0001,-.0001],[.0001,.0001],[-.0001,.0001]],inners:[]}],buffer:2});
      cloud.setHiddenClasses([]);assert.deepEqual([...frames.at(-1).index.array],[0,1]);
      cloud.setHiddenClasses([2]);assert.deepEqual([...frames.at(-1).index.array],[1]);
      cloud.setChunk('b',data);frames.length=0;drawPointClouds(renderer,new THREE.Matrix4());
      assert.equal(frames.length,2);for(const g of frames)assert.deepEqual([...g.index.array],[1]);
      cloud.setOffset([-100,0,0]);for(const g of frames)assert.deepEqual([...g.index.array],[2]);
      cloud.clear();cloud.setData(data);frames.length=0;drawPointClouds(renderer,new THREE.Matrix4());assert.deepEqual([...frames.at(-1).index.array],[2]);
      cloud.setClip();assert.deepEqual([...frames.at(-1).index.array],[1,2]);
      cloud.setHiddenClasses([2,6]);assert.deepEqual([...frames.at(-1).index.array],[]);
      cloud.setHiddenClasses([]);assert.equal(frames.at(-1).index,null);
      assert.throws(()=>cloud.setHiddenClasses([256]),/Invalid/);assert.throws(()=>cloud.setHiddenClasses([-1]),/Invalid/);
      assert.throws(()=>cloud.setData({...data,classifications:new Uint8Array(2)}),/Invalid point classifications/);
      assert.equal(frames.at(-1).getAttribute('position').array,positions);
      cloud.setHiddenClasses([0]);cloud.setData({origin:[0,0,0],positions});frames.length=0;drawPointClouds(renderer,new THREE.Matrix4());assert.deepEqual([...frames.at(-1).index.array],[]);
    }finally{cloud.dispose()}
  });
  test('adaptive density samples only displayed indices, updates after class filters and leaves manual sizing alone',()=>{
    const cloud=createPointCloud(()=>{},()=>{});let material;
    const renderer={...viewport(),render(scene){material=scene.children[0].material}};
    const positions=new Float32Array(3000),classifications=new Uint8Array(1000).fill(6);
    try{
      cloud.setData({origin:[0,0,0],positions,classifications});cloud.setPointSize({mode:'adaptive',diameter:1,minPixels:1,maxPixels:6});
      drawPointClouds(renderer,new THREE.Matrix4());
      const shader={uniforms:{},vertexShader:'gl_PointSize = size;',fragmentShader:'void main() {'};material.onBeforeCompile(shader);
      assert.equal(shader.uniforms.cloudScreenDensity.value,1);
      const dense=Array.from(shader.uniforms.cloudDensity.value.image.data);assert.ok(dense.some(v=>v<6));
      cloud.setHiddenClasses([6]);drawPointClouds(renderer,new THREE.Matrix4());assert.ok(shader.uniforms.cloudDensity.value.image.data.every(v=>v===6));
      cloud.setPointSize(3);assert.equal(shader.uniforms.cloudAdaptive.value,0);assert.equal(shader.uniforms.cloudScreenDensity.value,0);assert.equal(material.size,3);
      cloud.setPointSize({mode:'adaptive',diameter:1,screenDensity:false});assert.equal(shader.uniforms.cloudScreenDensity.value,0);
    }finally{cloud.dispose()}
  });
} finally { await vite.close(); }

function viewport() {
  const gl = { drawingBufferWidth: 800, drawingBufferHeight: 600, ALIASED_POINT_SIZE_RANGE: 0x846D, getParameter: () => [1, 64] };
  return { domElement: { clientWidth: 800 }, getContext: () => gl, getPixelRatio: () => 1 };
}
