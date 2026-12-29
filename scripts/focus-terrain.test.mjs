import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import * as THREE from 'three';
import { createServer } from 'vite';
let vite, BuildingsLayer, setGround, setGroundSampler;
before(async () => {
  globalThis.window = {};
  vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  ({ BuildingsLayer, setGround } = await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
  ({ setGroundSampler } = await vite.ssrLoadModule('/src/render/ground.ts'));
});
after(async () => { setGround(() => 0); setGroundSampler(undefined, 0); await vite.close(); delete globalThis.window; });
const feature = { key: 'way/1', type: 'way', id: 1, version: 1, kind: 'building', hasParts: false,
  tags: { building: 'yes', height: '12' }, polygons: [{ outer: [[14.5,46],[14.5001,46],[14.5001,46.0001],[14.5,46.0001]], inners: [] }] };
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, `${a} != ${b}`);

test('focus preserves map-space building elevation while floors, grid and tools stay building-relative', () => {
  setGround(() => 305); setGroundSampler(() => 305, 1);
  const layer = new BuildingsLayer('test', 15);
  layer.setGroup('map', [feature], [14.5,46]);
  const mapGroup = layer.groups.get('map');
  layer.setFocus([feature]);
  const focus = [...layer.groups.values()].find(g => g.focusScene);
  const mapPositions = mapGroup.items[0].positions, focusedPositions = focus.items[0].positions;
  assert.equal(mapPositions.length, focusedPositions.length);
  for (let i=0; i<mapPositions.length; i+=3) {
    const a = new THREE.Vector3().fromArray(mapPositions,i).applyMatrix4(mapGroup.model);
    const b = new THREE.Vector3().fromArray(focusedPositions,i).applyMatrix4(focus.model);
    assert.ok(a.distanceTo(b) < 1e-10);
  }
  near(focus.items[0].box.min.z, 0); near(focus.items[0].box.max.z, 12);
  near(layer.focusAltitude(3), 308);
  const camera = new THREE.OrthographicCamera(-30,30,30,-30,1,100);
  camera.position.set(0,0,50); camera.lookAt(0,0,0); camera.updateMatrixWorld();
  layer.map = { getZoom: () => 18, getCanvas: () => ({clientWidth:600,clientHeight:600}), triggerRepaint() {} };
  layer.lastMain = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(focus.model.clone().invert());
  focus.camera.projectionMatrix.copy(layer.lastMain).multiply(focus.model);
  const p = new THREE.Vector3(1,2,3), pixel = layer.focusProject(p);
  const ray = layer.focusRay(pixel);
  near(ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,0,1),-3),new THREE.Vector3()).distanceTo(p),0);
  const center = layer.focusCenter(); near(center.altitude,311);
  const roof = focus.items[0].box.getCenter(new THREE.Vector3()); roof.z = 12;
  const hit = layer.pickHit(layer.focusProject(roof));
  assert.ok(hit); near(hit.altitude,317); near(hit.local.z,12);
});

test('late DEM updates and toggling terrain move the full focused scene without changing geometry or local floor heights', () => {
  let elevation = 0; setGround(() => elevation); setGroundSampler(() => elevation,2);
  const layer = new BuildingsLayer('test', 15); layer.setFocus([feature]);
  const focus = [...layer.groups.values()].find(g => g.focusScene), positions = focus.items[0].positions;
  for (const z of [320, 321.5, 0, 320]) {
    elevation = z; layer.rebuildGround();
    near(layer.focusAltitude(3),z+3);
    near(focus.model.elements[14]/focus.metersToMerc,z);
    assert.equal(focus.items[0].positions,positions);
    near(focus.items[0].box.max.z,12);
  }
  layer.setFocus(undefined); near(layer.focusAltitude(),0);
});
