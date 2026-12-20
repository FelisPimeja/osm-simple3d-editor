import * as THREE from 'three';
import { SUN } from './ground-shade';

const SIZE = 2048;
const DEPTH_M = 1024;

export const roadShadow = {
  roadShadowEnabled: { value: 0 },
  roadShadowDepth: { value: null as THREE.DepthTexture | null },
  roadShadowOwners: { value: null as THREE.Texture | null },
  roadShadowMatrix: { value: new THREE.Matrix4() },
  roadShadowBias: { value: 0.04 / DEPTH_M },
  roadShadowWorldHeight: { value: new THREE.Vector3() },
};

export const roadShadowVertex = `
uniform mat4 roadShadowMatrix;
attribute vec3 parapetReceiver;
varying vec3 parapetReceiverData;
varying vec3 parapetReceiverPosition;
varying vec3 roadShadowPosition;
varying vec2 roadShadowWallFacing;
`;

export const roadShadowFragment = `
uniform float roadShadowEnabled;
uniform sampler2D roadShadowDepth;
uniform sampler2D roadShadowOwners;
uniform float roadShadowBias;
uniform vec3 roadShadowWorldHeight;
varying vec3 roadShadowPosition;
varying vec2 roadShadowWallFacing;
float roadShadowSample(vec3 p, vec2 uv, vec2 slope) {
  // An oblique face can extrapolate far behind the actual shaded point.
  // Require the caster to be in front of both depths.
  float receiverDepth = p.z + min(0.0, dot(slope, uv - p.xy));
  float casterDepth = texture2D(roadShadowDepth, uv).r;
  float coverage = step(casterDepth + roadShadowBias, receiverDepth);
  // Own parapet faces are evaluated from their geometry on the deck below.
  if (coverage > 0.0 && parapetReceiverData.x > 0.0) {
    vec3 id = floor(texture2D(roadShadowOwners, uv).rgb * 255.0 + 0.5);
    float owner = dot(id, vec3(1.0, 256.0, 65536.0));
    if (abs(owner - parapetReceiverData.x) < 0.5) return 0.0;
  }
  // Filter taps outside the receiver can hit the deck below it.
  // That deck cannot block the upward ray toward the sun.
  float heightAboveReceiver = dot(roadShadowWorldHeight, vec3(uv - p.xy, casterDepth - p.z));
  return coverage * smoothstep(0.0, 0.03, heightAboveReceiver);
}
float roadShade() {
  if (roadShadowEnabled < 0.5) return 0.0;
  float exactParapet = ownParapetShade();
  vec3 p = roadShadowPosition;
  // Compare both depths at the same light-space position. At wide extents a
  // texel covers enough of an inclined face for its depth change to exceed
  // the fixed bias, producing a repeating self-shadow pattern.
  vec3 plane = cross(dFdx(p), dFdy(p));
  // Some road faces are drawn double-sided. Classify the visible side using
  // rasterizer winding, including when a wall is viewed from behind.
  float facing = gl_FrontFacing ? roadShadowWallFacing.x : -roadShadowWallFacing.x;
  // Lambert lighting already shades walls facing away from the sun.
  // Near grazing incidence the wall gets little direct light, while a light
  // texel can span a long strip of the wall. Attenuate the sampled shadow
  // there so that its quantized edge cannot produce high-contrast bands.
  float directLight = mix(1.0, smoothstep(0.04, 0.45, facing), roadShadowWallFacing.y);
  if (any(lessThanEqual(p, vec3(0.0))) || any(greaterThanEqual(p, vec3(1.0)))) return exactParapet;
  // A face parallel to the light has no unique receiver depth at the texel center.
  if (abs(plane.z) <= 0.00001 * length(plane)) return exactParapet;
  // Filter the comparison results. Filtering raw depths mixes unrelated
  // surfaces at silhouettes, especially along thin parapets.
  const float texel = 1.0 / ${SIZE}.0;
  vec2 grid = p.xy * ${SIZE}.0 - 0.5;
  vec2 uv = (floor(grid) + 0.5) * texel;
  vec2 weight = fract(grid);
  vec2 slope = -plane.xy / plane.z;
  float bottom = mix(roadShadowSample(p, uv, slope),
    roadShadowSample(p, uv + vec2(texel, 0.0), slope), weight.x);
  float top = mix(roadShadowSample(p, uv + vec2(0.0, texel), slope),
    roadShadowSample(p, uv + vec2(texel), slope), weight.x);
  return max(exactParapet, mix(bottom, top, weight.y) * directLight);
}
`;

/** One world-aligned depth map for road-to-road shadows, independent of view bearing and pitch. */
export class RoadShadowMap {
  private target?: THREE.WebGLRenderTarget;
  private readonly camera = new THREE.Camera();
  private readonly material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec3 shadowOwner;
      varying vec3 owner;
      void main() {
        owner = shadowOwner;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `varying vec3 owner; void main() { gl_FragColor = vec4(owner, 1.0); }`,
  });
  private mesh?: THREE.Mesh;
  private key = '';

  setGeometry(positions?: Float32Array, owners?: Uint8Array) {
    this.mesh?.geometry.dispose();
    this.mesh = undefined;
    this.key = '';
    if (!positions?.length || !owners) return;
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('shadowOwner', new THREE.BufferAttribute(owners, 3, true));
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  update(renderer: THREE.WebGLRenderer, x: number, y: number, span: number) {
    roadShadow.roadShadowEnabled.value = 0;
    if (!this.mesh) return;
    const r = Math.max(64, 64 * 2 ** (Math.ceil(2 * Math.log2(span / 64)) / 2));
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
      const inverse = matrix.clone().invert().elements;
      roadShadow.roadShadowWorldHeight.value.set(inverse[2], inverse[6], inverse[10]).multiplyScalar(2);
      const target = this.target ??= new THREE.WebGLRenderTarget(SIZE, SIZE, {
        depthTexture: new THREE.DepthTexture(SIZE, SIZE, THREE.UnsignedIntType),
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      });
      const gl = renderer.getContext(), range = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
      renderer.resetState();
      renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      renderer.setRenderTarget(target);
      gl.depthRange(0, 1);
      renderer.clear(true, true, false);
      renderer.render(this.mesh, this.camera);
      renderer.setRenderTarget(null);
      gl.depthRange(range[0], range[1]);
      renderer.resetState();
    }
    roadShadow.roadShadowMatrix.value.copy(this.camera.projectionMatrix);
    roadShadow.roadShadowDepth.value = this.target!.depthTexture!;
    roadShadow.roadShadowOwners.value = this.target!.texture;
    roadShadow.roadShadowEnabled.value = 1;
  }

  dispose() {
    this.setGeometry();
    this.target?.dispose();
    this.target = undefined;
    this.material.dispose();
  }
}
