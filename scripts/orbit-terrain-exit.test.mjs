import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createServer} from 'vite';

let vite, CursorOrbit, MercatorTransform, LngLat;
before(async () => {
  vite = await createServer({configFile:false, server:{middlewareMode:true, ws:false, watch:null}, appType:'custom'});
  ({CursorOrbit} = await vite.ssrLoadModule('/src/view/orbit.ts'));
  ({MercatorTransform} = await vite.ssrLoadModule('/node_modules/maplibre-gl/src/geo/projection/mercator_transform.ts'));
  ({LngLat} = await vite.ssrLoadModule('/node_modules/maplibre-gl/src/geo/lng_lat.ts'));
});
after(async () => { await vite?.close(); });

for (const ground of [0, 305, 1800, -50]) for (const pitch of [0, 60, 80]) {
  test(`leaving building at terrain ${ground}m and pitch ${pitch} preserves the camera`, () => {
    const transform = new MercatorTransform({minZoom:0, maxZoom:24, minPitch:0, maxPitch:175});
    transform.resize(1000,800);
    transform.setCenter(new LngLat(14.5,46));
    transform.setZoom(18);
    transform.setPitch(pitch);
    transform.setBearing(35);
    transform.setElevation(ground + 12);
    const eye = transform.getCameraLngLat(), altitude = transform.getCameraAltitude();
    const terrain = ground === 0 ? undefined : {
      getCoverageIndex: () => null,
      getElevationForLngLat: () => ground,
    };
    let clamped = false;
    const map = {
      _camera:{transform}, terrain,
      getPitch: () => transform.pitch,
      setMaxPitch: p => transform.setMaxPitch(p),
      setCenterClampedToGround: on => { clamped = on; },
      jumpTo: options => {
        assert.equal(clamped,false,'rebase before restoring terrain clamping');
        transform.setCenter(options.center);
        transform.setZoom(options.zoom);
        transform.setElevation(options.elevation);
      },
    };
    const orbit = Object.create(CursorOrbit.prototype);
    orbit.map = map;
    orbit.underground = true;
    orbit.setUnderground(false);
    assert.equal(clamped,true);
    assert.ok(Math.abs(transform.elevation-ground)<1e-6);
    assert.ok(Math.abs(transform.getCameraAltitude()-altitude)<0.01,'camera altitude preserved');
    const nextEye = transform.getCameraLngLat();
    const drift = Math.hypot((nextEye.lng-eye.lng)*Math.cos(eye.lat*Math.PI/180),nextEye.lat-eye.lat)*111320;
    assert.ok(drift<0.01,`camera horizontal position preserved (${drift}m)`);
    assert.equal(transform.pitch,pitch);
    assert.equal(transform.bearing,35);
  });
}
