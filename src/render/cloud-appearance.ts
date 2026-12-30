import * as THREE from 'three';

export interface PointCloudAppearance {
  colorMode: 'classification' | 'height';
  /** Scene elevation in metres, including the layer's vertical offset. Omitted: automatic per-layer range. */
  heightRange?: [number, number];
  edl?: boolean;
}
export function checkedAppearance(value: PointCloudAppearance): PointCloudAppearance {
  if (!value || !['classification', 'height'].includes(value.colorMode) || value.edl !== undefined && typeof value.edl !== 'boolean'
    || value.heightRange && (value.heightRange.length !== 2 || !value.heightRange.every(Number.isFinite) || value.heightRange[0] >= value.heightRange[1])) throw Error('Invalid point-cloud appearance');
  return {colorMode: value.colorMode, heightRange: value.heightRange ? [...value.heightRange] : undefined, edl: value.edl ?? false};
}
export interface HeightBlock { geometry: THREE.BufferGeometry; originZ: number; offsetZ: number }
/** Bounded stratified sample across displayed points; ignore the extreme 2% at either end. */
export function cloudHeightRange(blocks: HeightBlock[]): [number, number] | undefined {
  const counts = blocks.map(b => b.geometry.index?.count ?? b.geometry.getAttribute('position')?.count ?? 0);
  const total = counts.reduce((a, b) => a + b, 0), samples: number[] = [];
  if (!total) return;
  const budget = Math.min(8192, total);
  let block = 0, start = 0;
  for (let i = 0; i < budget; i++) {
    const slot = Math.min(total - 1, Math.floor((i + 0.5) * total / budget));
    while (block < counts.length - 1 && slot >= start + counts[block]) start += counts[block++];
    const b = blocks[block], index = b.geometry.index, id = index ? index.getX(slot - start) : slot - start;
    samples.push(b.geometry.getAttribute('position').getZ(id) + b.originZ + b.offsetZ);
  }
  samples.sort((a, b) => a - b);
  const min = samples[Math.floor((samples.length - 1) * 0.02)], max = samples[Math.ceil((samples.length - 1) * 0.98)];
  return min < max ? [min, max] : [min - 0.5, max + 0.5];
}
/** Viridis control colours, interpolated in sRGB and then converted to linear scene colour. */
export const VIRIDIS = [[68,1,84],[71,44,122],[59,82,139],[44,113,142],[33,145,140],[39,173,129],[94,201,98],[170,220,50],[253,231,37]] as const;
export const CLOUD_APPEARANCE_VERTEX = `
uniform vec2 cloudHeightRange;
uniform float cloudEdlPerspective;
varying float cloudHeight, cloudLogDepth;
`;
export const CLOUD_APPEARANCE_POSITION = `
cloudHeight = (position.z - cloudHeightRange.x) / max(cloudHeightRange.y - cloudHeightRange.x, 0.000001);
float cloudDistance = cloudEdlPerspective > 0.5 ? gl_Position.w : 0.5 + 0.5 * gl_Position.z / gl_Position.w;
cloudLogDepth = log2(max(cloudDistance, 0.000001));
`;
export const CLOUD_APPEARANCE_FRAGMENT = `
#include <packing>
uniform float cloudHeightMode, cloudDepthPass, cloudEdlEnabled, cloudEdlRadius;
uniform sampler2D cloudEdlDepth;
uniform vec2 cloudViewport;
varying float cloudHeight, cloudLogDepth;
vec3 cloudViridis(float height) {
  float x = clamp(height, 0.0, 1.0) * 8.0;
  vec3 c = vec3(0.0);
  ${VIRIDIS.slice(0, -1).map((rgb, i) => `${i ? 'else ' : ''}if (x <= ${i + 1}.0) c = mix(vec3(${rgb.map(c => (c / 255).toFixed(8)).join(',')}), vec3(${VIRIDIS[i + 1].map(c => (c / 255).toFixed(8)).join(',')}), x - ${i}.0);`).join('\n')}
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float cloudEdlShade() {
  if (cloudEdlEnabled < 0.5) return 1.0;
  vec2 uv = gl_FragCoord.xy / cloudViewport;
  float response = 0.0;
  float valid = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7853981634;
    vec2 sampleUv = uv + vec2(cos(a), sin(a)) * cloudEdlRadius / cloudViewport;
    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) continue;
    vec4 depth = texture2D(cloudEdlDepth, sampleUv);
    if (dot(depth, vec4(1.0)) == 0.0) continue;
    float neighbour = unpackRGBAToDepth(depth) * 128.0 - 64.0;
    response += max(0.0, cloudLogDepth - neighbour);
    valid += 1.0;
  }
  return max(0.25, exp(-60.0 * response / max(1.0, valid)));
}
`;
export const CLOUD_DEPTH_FRAGMENT = `
if (cloudDepthPass > 0.5) {
  gl_FragColor = packDepthToRGBA(clamp((cloudLogDepth + 64.0) / 128.0, 0.000001, 0.999999));
  return;
}
`;
