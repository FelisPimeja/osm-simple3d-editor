import { CLOUD_APPEARANCE_VERTEX, CLOUD_APPEARANCE_POSITION, CLOUD_APPEARANCE_FRAGMENT, CLOUD_DEPTH_FRAGMENT } from './cloud-appearance';
import * as THREE from 'three';

export interface AdaptivePointSize {
  mode: 'adaptive';
  /** Physical diameter of each point footprint, in scene metres. */
  diameter: number;
  /** CSS-pixel limits, independent of display pixel ratio. Defaults: 2 and 16. */
  /** Limit footprints using the density of displayed points in screen space. */
  screenDensity?: boolean;
  minPixels?: number;
  maxPixels?: number;
}

/** Project a metre-sized sphere using the actual local-to-clip matrix, including camera pitch.
 * The greatest singular value of the screen-space derivative gives a circular footprint.
 * This works with the editor's baked camera matrix; Three's ordinary sizeAttenuation does not.
 */
const ADAPTIVE_SIZE = `
  gl_PointSize = size * cloudManualRatio;
  if (cloudAdaptive > 0.5) {
    float w = max(gl_Position.w, 0.000001);
    vec2 ndc = gl_Position.xy / w;
    vec3 jw = vec3(projectionMatrix[0].w, projectionMatrix[1].w, projectionMatrix[2].w);
    vec3 jx = (vec3(projectionMatrix[0].x, projectionMatrix[1].x, projectionMatrix[2].x) - ndc.x * jw) * (cloudViewport.x * 0.5 / w);
    vec3 jy = (vec3(projectionMatrix[0].y, projectionMatrix[1].y, projectionMatrix[2].y) - ndc.y * jw) * (cloudViewport.y * 0.5 / w);
    float a = dot(jx, jx), b = dot(jx, jy), c = dot(jy, jy);
    float pixelsPerMetre = sqrt(max(0.0, 0.5 * (a + c + sqrt((a - c) * (a - c) + 4.0 * b * b))));
    gl_PointSize = clamp(cloudDiameter * pixelsPerMetre, cloudMinPixels * cloudPixelRatio, cloudMaxPixels * cloudPixelRatio);
  }
  if (cloudAdaptive > 0.5 && cloudScreenDensity > 0.5) {
    vec2 uv = gl_Position.xy / max(gl_Position.w, 0.000001) * 0.5 + 0.5;
    float densitySize = texture2D(cloudDensity, clamp(uv, 0.0, 1.0)).r * cloudPixelRatio;
    gl_PointSize = max(cloudMinPixels * cloudPixelRatio, min(gl_PointSize, densitySize));
  }
  gl_PointSize = min(gl_PointSize, cloudHardwareMax);
`;

export function cloudPointMaterial() {
  const material = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, color: 0xffcc66, toneMapped: false });
  const uniforms = {
    cloudHeightMode: { value: 0 }, cloudHeightRange: { value: new THREE.Vector2(0, 1) },
    cloudDepthPass: { value: 0 }, cloudEdlEnabled: { value: 0 }, cloudEdlPerspective: { value: 1 },
    cloudEdlRadius: { value: 2 }, cloudEdlDepth: { value: null as THREE.Texture | null },
    cloudScreenDensity: { value: 0 }, cloudDensity: { value: null as THREE.DataTexture | null },
    cloudAdaptive: { value: 0 }, cloudDiameter: { value: 0.3 },
    cloudViewport: { value: new THREE.Vector2(1, 1) }, cloudPixelRatio: { value: 1 }, cloudManualRatio: { value: 1 },
    cloudMinPixels: { value: 2 }, cloudMaxPixels: { value: 16 }, cloudHardwareMax: { value: 64 },
  };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = CLOUD_APPEARANCE_VERTEX + `uniform sampler2D cloudDensity;\nuniform float cloudScreenDensity;\nuniform float cloudAdaptive, cloudDiameter, cloudPixelRatio, cloudManualRatio, cloudMinPixels, cloudMaxPixels, cloudHardwareMax;\nuniform vec2 cloudViewport;\n` + shader.vertexShader.replace('gl_PointSize = size;', CLOUD_APPEARANCE_POSITION + ADAPTIVE_SIZE);
    shader.fragmentShader = CLOUD_APPEARANCE_FRAGMENT + 'uniform float cloudAdaptive;\n' + shader.fragmentShader.replace('void main() {', `void main() {
      if (cloudAdaptive > 0.5 && dot(gl_PointCoord - 0.5, gl_PointCoord - 0.5) > 0.25) discard;
      ${CLOUD_DEPTH_FRAGMENT}
    `).replace('#include <color_fragment>', '#include <color_fragment>\nif (cloudHeightMode > 0.5) diffuseColor.rgb = cloudViridis(cloudHeight);\ndiffuseColor.rgb *= cloudEdlShade();');
  };
  material.customProgramCacheKey = () => 'plugin-cloud-appearance-v3';
  return { material, uniforms };
}

/** CPU equivalent for numeric verification and diagnostics, in physical viewport pixels. */
export function projectedPointDiameter(matrix: THREE.Matrix4, at: THREE.Vector3, viewport: THREE.Vector2, diameter: number): number {
  const p = new THREE.Vector4(at.x, at.y, at.z, 1).applyMatrix4(matrix), m = matrix.elements;
  const x = [0, 4, 8].map(i => (m[i] - p.x / p.w * m[i + 3]) * viewport.x / (2 * p.w));
  const y = [0, 4, 8].map(i => (m[i + 1] - p.y / p.w * m[i + 3]) * viewport.y / (2 * p.w));
  const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  const a = dot(x, x), b = dot(x, y), c = dot(y, y);
  return diameter * Math.sqrt((a + c + Math.sqrt((a - c) ** 2 + 4 * b * b)) / 2);
}
