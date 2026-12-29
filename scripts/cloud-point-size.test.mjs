import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import * as THREE from 'three';

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
try {
  const { projectedPointDiameter } = await vite.ssrLoadModule('/src/render/cloud-point-size.ts');
  const {screenDensityDiameters,DENSITY_GRID}=await vite.ssrLoadModule('/src/render/cloud-screen-density.ts');
  const matrix = (eye, target = new THREE.Vector3()) => {
    const camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.1, 1000);
    camera.position.copy(eye); camera.lookAt(target); camera.updateMatrixWorld();
    return camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
  };
  test('physical footprints grow with approach and viewport resolution', () => {
    const point = new THREE.Vector3(), viewport = new THREE.Vector2(800, 600), diameter = 0.2;
    const near = projectedPointDiameter(matrix(new THREE.Vector3(0, 0, 10)), point, viewport, diameter);
    const expected = 600 / (2 * Math.tan(25 * Math.PI / 180)) * diameter / 10;
    assert.ok(Math.abs(near - expected) < 1e-10);
    const far = projectedPointDiameter(matrix(new THREE.Vector3(0, 0, 20)), point, viewport, diameter);
    assert.ok(Math.abs(near / far - 2) < 1e-10);
    const retina = projectedPointDiameter(matrix(new THREE.Vector3(0, 0, 10)), point, viewport.clone().multiplyScalar(2), diameter);
    assert.ok(Math.abs(retina / 2 - near) < 1e-10);
  });
  test('pitched cameras give near points larger footprints than distant points', () => {
    const view = matrix(new THREE.Vector3(0, -10, 10)), viewport = new THREE.Vector2(800, 600);
    const near = projectedPointDiameter(view, new THREE.Vector3(0, -3, 0), viewport, 0.2);
    const far = projectedPointDiameter(view, new THREE.Vector3(0, 3, 0), viewport, 0.2);
    assert.ok(near > far * 1.25);
    assert.ok(Number.isFinite(near) && Number.isFinite(far));
  });
  test('screen density shrinks crowded footprints and stays within the CSS pixel cap',()=>{
    const samples=weight=>Array.from({length:DENSITY_GRID**2},(_,i)=>({x:(i%DENSITY_GRID+.5)/DENSITY_GRID,y:(Math.floor(i/DENSITY_GRID)+.5)/DENSITY_GRID,weight}));
    const sparse=screenDensityDiameters(samples(1),800,600),dense=screenDensityDiameters(samples(100),800,600);
    assert.ok(dense.every((v,i)=>v<sparse[i]));assert.ok(dense.every(v=>v>=1&&v<=6));
    assert.ok(screenDensityDiameters([],800,600).every(v=>v===6));
    assert.deepEqual(screenDensityDiameters([{x:-1,y:0,weight:10000},{x:NaN,y:0,weight:2}],800,600),screenDensityDiameters([],800,600));
    const small=screenDensityDiameters(samples(100),400,300);assert.ok(small[500]<dense[500]);
  });
} finally { await vite.close(); }
