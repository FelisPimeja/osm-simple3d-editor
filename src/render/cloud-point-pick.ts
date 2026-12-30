import * as THREE from 'three';

/** Small screen-space target, independent of the displayed point footprint and device pixel ratio. */
export const LIDAR_SNAP_RADIUS_PX = 3;
type Node = { box: THREE.Box3; start: number; end: number; left?: Node; right?: Node };
type Index = { positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; visible: THREE.BufferAttribute | null; ids: Uint32Array; root: Node };
const indices = new WeakMap<THREE.BufferGeometry, Index>();

/** Lazy spatial index of displayed indices only; camera and offset changes reuse it. */
function indexFor(geometry: THREE.BufferGeometry): Index {
  const positions = geometry.getAttribute('position'), visible = geometry.index;
  const cached = indices.get(geometry);
  if (cached?.positions === positions && cached.visible === visible) return cached;
  const ids = Uint32Array.from({ length: visible?.count ?? positions.count }, (_, i) => visible ? visible.getX(i) : i);
  const p = new THREE.Vector3();
  const build = (start: number, end: number): Node => {
    const box = new THREE.Box3();
    for (let i = start; i < end; i++) box.expandByPoint(p.fromBufferAttribute(positions, ids[i]));
    const node: Node = {box, start, end};
    if (end - start <= 128) return node;
    const size = box.getSize(new THREE.Vector3()), axis = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2;
    const value = (id: number) => positions.getComponent(id, axis);
    const middle = (box.min.getComponent(axis) + box.max.getComponent(axis)) / 2;
    let a = start, b = end - 1;
    while (a <= b) { if (value(ids[a]) < middle) a++; else { const id = ids[a]; ids[a] = ids[b]; ids[b--] = id; } }
    if (a > start && a < end) { node.left = build(start, a); node.right = build(a, end); }
    return node;
  };
  const result = {positions, visible, ids, root: build(0, ids.length)};
  indices.set(geometry, result);
  return result;
}

export type CloudPointPick = { index: number; point: [number, number]; distance: number; depth: number };
/** Pick exact source points with a narrow sub-frustum; avoid scanning the whole cloud on mouse moves. */
export function pickCloudPoint(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, viewport: [number, number], cursor: [number, number], radius: number,
  accept: (index: number, point: [number, number]) => boolean = () => true): CloudPointPick | undefined {
  const [width, height] = viewport;
  if (!(radius > 0 && width > 0 && height > 0) || !geometry.getAttribute('position')) return;
  const crop = new THREE.Matrix4().set(width / (2 * radius), 0, 0, (width / 2 - cursor[0]) / radius,
    0, height / (2 * radius), 0, (cursor[1] - height / 2) / radius, 0, 0, 1, 0, 0, 0, 0, 1);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(crop.multiply(matrix));
  if (geometry.boundingBox && !frustum.intersectsBox(geometry.boundingBox)) return;
  const {root, positions, ids} = indexFor(geometry), p = new THREE.Vector4();
  let best: CloudPointPick | undefined;
  const visit = (node: Node) => {
    if (node.box.isEmpty() || !frustum.intersectsBox(node.box)) return;
    if (node.left && node.right) { visit(node.left); visit(node.right); return; }
    for (let slot = node.start; slot < node.end; slot++) {
      const index = ids[slot];
      p.set(positions.getX(index), positions.getY(index), positions.getZ(index), 1).applyMatrix4(matrix);
      if (p.w <= 0 || Math.abs(p.z) > p.w || Math.abs(p.x) > p.w || Math.abs(p.y) > p.w) continue;
      const point: [number, number] = [(p.x / p.w + 1) * width / 2, (1 - p.y / p.w) * height / 2];
      const distance = Math.hypot(point[0] - cursor[0], point[1] - cursor[1]), depth = p.z / p.w;
      if (distance > radius || best && (distance > best.distance + 1e-6 || Math.abs(distance - best.distance) <= 1e-6 && depth >= best.depth)) continue;
      if (accept(index, point)) best = {index, point, distance, depth};
    }
  };
  visit(root);
  return best;
}
