import * as THREE from 'three';
import { SUN } from './ground-shade';
import { isDeckSurfaceFace, isParapetFace, type RoadPart } from './road-geometry';

const DATA_WIDTH = 1024;
const MAX_DATA_TEXELS = 1024 * 1024;
const sx = SUN.x / SUN.z, sy = SUN.y / SUN.z;

function project(p: Float32Array, i: number): number[] {
  return [p[i] - sx * p[i + 2], p[i + 1] - sy * p[i + 2], p[i + 2], 0];
}

function projectedTriangle(p: Float32Array, i: number) {
  const a = project(p, i), b = project(p, i + 3), c = project(p, i + 6);
  return {
    a, b, c,
    minX: Math.min(a[0], b[0], c[0]), maxX: Math.max(a[0], b[0], c[0]),
    minY: Math.min(a[1], b[1], c[1]), maxY: Math.max(a[1], b[1], c[1]),
  };
}

/** For each deck triangle, pack the projected parapet faces of its own way
 * that can overlap it. The fragment shader tests the actual triangles. */
export function buildParapetShadows(part: RoadPart, maxTextureSize: number) {
  const receivers = new Float32Array(part.ways.length * 9);
  const casters = new Map<number, ReturnType<typeof projectedTriangle>[]>();
  part.ways.forEach((way, t) => {
    if (way < 0 || !isParapetFace(part.colors, t)) return;
    const face = projectedTriangle(part.positions, t * 9);
    const list = casters.get(way);
    if (list) list.push(face); else casters.set(way, [face]);
  });
  const data: number[] = [];
  const width = Math.min(DATA_WIDTH, maxTextureSize);
  if (!width || !casters.size) return { receivers };
  const maxFaces = Math.floor(Math.min(MAX_DATA_TEXELS, width * maxTextureSize) / 3);
  let overflow = false;
  part.ways.forEach((way, t) => {
    const faces = casters.get(way);
    if (overflow || !faces || !isDeckSurfaceFace(part.colors, t)) return;
    const deck = projectedTriangle(part.positions, t * 9);
    const start = data.length / 12;
    for (const f of faces) {
      if (f.maxX < deck.minX || f.minX > deck.maxX || f.maxY < deck.minY || f.minY > deck.maxY) continue;
      if (data.length / 12 >= maxFaces) { overflow = true; return; }
      data.push(...f.a, ...f.b, ...f.c);
    }
    const count = data.length / 12 - start;
    for (let i = t * 9; i < t * 9 + 9; i += 3) receivers.set([way + 1, start, count], i);
  });
  if (overflow || !data.length) return { receivers: new Float32Array(receivers.length) };
  const height = Math.ceil(data.length / (4 * width));
  const pixels = new Float32Array(width * height * 4);
  pixels.set(data);
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return { receivers, texture };
}

export const parapetShadowFragment = `
uniform highp sampler2D parapetShadowTriangles;
varying vec3 parapetReceiverData;
varying vec3 parapetReceiverPosition;

vec3 parapetVertex(int i, int width) {
  return texelFetch(parapetShadowTriangles, ivec2(i % width, i / width), 0).xyz;
}

float parapetCross(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }

float ownParapetShade() {
  int count = int(parapetReceiverData.z + 0.5);
  if (count == 0) return 0.0;
  int width = textureSize(parapetShadowTriangles, 0).x;
  int start = 3 * int(parapetReceiverData.y + 0.5);
  vec3 p = parapetReceiverPosition;
  vec2 q = p.xy - p.z * vec2(${sx.toFixed(9)}, ${sy.toFixed(9)});
  for (int i = 0; i < count; ++i) {
    vec3 a = parapetVertex(start + 3 * i, width);
    vec3 b = parapetVertex(start + 3 * i + 1, width) - a;
    vec3 c = parapetVertex(start + 3 * i + 2, width) - a;
    float det = parapetCross(b.xy, c.xy);
    if (abs(det) < 0.000001) continue;
    vec2 d = q - a.xy;
    float u = parapetCross(d, c.xy) / det;
    float v = parapetCross(b.xy, d) / det;
    if (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && a.z + u * b.z + v * c.z > p.z + 0.005) return 1.0;
  }
  return 0.0;
}
`;
