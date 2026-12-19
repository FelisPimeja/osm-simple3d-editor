import * as THREE from 'three';
import { SUN } from './ground-shade';

const SIZE = 2048;
const DEPTH_M = 1024;

export const roadShadow = {
  roadShadowEnabled: { value: 0 },
  roadShadowDepth: { value: null as THREE.DepthTexture | null },
  roadShadowMatrix: { value: new THREE.Matrix4() },
  roadShadowBias: { value: 0.04 / DEPTH_M },
};

export const roadShadowVertex = `
uniform mat4 roadShadowMatrix;
varying vec3 roadShadowPosition;
`;

export const roadShadowFragment = `
uniform float roadShadowEnabled;
uniform sampler2D roadShadowDepth;
uniform float roadShadowBias;
varying vec3 roadShadowPosition;
float roadShade() {
  if (roadShadowEnabled < 0.5) return 0.0;
  vec3 p = roadShadowPosition;
  if (any(lessThanEqual(p, vec3(0.0))) || any(greaterThanEqual(p, vec3(1.0)))) return 0.0;
  return step(texture2D(roadShadowDepth, p.xy).r + roadShadowBias, p.z);
}
`;

/** One world-aligned depth map for road-to-road shadows, independent of view bearing and pitch. */
export class RoadShadowMap {
  private target?: THREE.WebGLRenderTarget;
  private readonly camera = new THREE.Camera();
  private readonly material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  private mesh?: THREE.Mesh;
  private key = '';

  setGeometry(positions?: Float32Array) {
    this.mesh?.geometry.dispose();
    this.mesh = undefined;
    this.key = '';
    if (!positions?.length) return;
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  update(renderer: THREE.WebGLRenderer, x: number, y: number, span: number) {
    roadShadow.roadShadowEnabled.value = 0;
    if (!this.mesh) return;
    const r = Math.max(128, 128 * 2 ** Math.ceil(Math.log2(span / 128)));
    const step = r / 4;
    x = Math.round(x / step) * step;
    y = Math.round(y / step) * step;
    const key = `${x}/${y}/${r}`;
    if (key !== this.key) {
      this.key = key;
      const center = new THREE.Vector3(x, y, 0), eye = center.clone().addScaledVector(SUN, DEPTH_M / 2);
      const view = new THREE.Matrix4().lookAt(eye, center, new THREE.Vector3(0, 0, 1)).setPosition(eye).invert();
      const matrix = this.camera.projectionMatrix.makeOrthographic(-r, r, r, -r, 0, DEPTH_M).multiply(view);
      // Snap the light-space XY origin to the texel grid so small pans share the same samples.
      const anchor = new THREE.Vector3().applyMatrix4(matrix), texel = 2 / SIZE;
      matrix.premultiply(new THREE.Matrix4().makeTranslation(
        Math.round(anchor.x / texel) * texel - anchor.x, Math.round(anchor.y / texel) * texel - anchor.y, 0,
      ));
      const target = this.target ??= new THREE.WebGLRenderTarget(SIZE, SIZE, {
        depthTexture: new THREE.DepthTexture(SIZE, SIZE, THREE.UnsignedIntType),
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      });
      const gl = renderer.getContext(), range = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
      renderer.resetState();
      renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      renderer.setRenderTarget(target);
      gl.depthRange(0, 1);
      renderer.clear(false, true, false);
      renderer.render(this.mesh, this.camera);
      renderer.setRenderTarget(null);
      gl.depthRange(range[0], range[1]);
      renderer.resetState();
    }
    roadShadow.roadShadowMatrix.value.copy(this.camera.projectionMatrix);
    roadShadow.roadShadowDepth.value = this.target!.depthTexture!;
    roadShadow.roadShadowEnabled.value = 1;
  }

  dispose() {
    this.setGeometry();
    this.target?.dispose();
    this.target = undefined;
    this.material.dispose();
  }
}
