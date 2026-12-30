import { checkedAppearance, cloudHeightRange, type PointCloudAppearance } from './cloud-appearance';
import { cloudEdlDepth, disposeCloudEdl } from './cloud-edl';
import { pickCloudPoint } from './cloud-point-pick';
import { screenDensityDiameters, DENSITY_GRID, type DensitySample } from './cloud-screen-density';
import { cloudClipIndex, type PointCloudClip } from './cloud-clip';
import * as THREE from 'three';
import { MercatorCoordinate } from 'maplibre-gl';
import { cloudPointMaterial, type AdaptivePointSize } from './cloud-point-size';

/** Local coordinates in metres: east, north, up. Origin altitude uses the scene's height datum. */
export interface PointCloudData {
  origin: [number, number, number];
  positions: Float32Array;
  /** Optional normalized sRGB bytes, three per point. */
  colors?: Uint8Array;
  /** Optional LAS classification byte per point; missing classes are treated as 0. */
  classifications?: Uint8Array;
}
export interface PointCloudOverlay {
  setData(data: PointCloudData): void;
  /** Incremental blocks share offsets, visibility, sizing and an aggregate two-million-point limit. */
  setChunk(id: string, data: PointCloudData): void;
  removeChunk(id: string): void;
  setChunkVisible(id: string, on: boolean): void;
  setOffset(offset: [number, number, number]): void;
  setPointSize(size: number | AdaptivePointSize): void;
  setAppearance(appearance: PointCloudAppearance): void;
  /** Effective range shared by all displayed blocks, including the vertical offset. */
  getHeightRange(): [number, number] | undefined;
  setVisible(on: boolean): void;
  /** Visible, nonempty geometry after block, category and footprint filters; independent of viewport. */
  hasVisibleData(): boolean;
  setClip(clip?: PointCloudClip): void;
  setHiddenClasses(classes: readonly number[]): void;
  clear(): void;
  /** Move the map to the cloud's horizontal extent. */
  fit(bounds?: [number, number, number, number]): void;
}
type Display = { appearance: PointCloudAppearance; range?: [number, number]; dirty: boolean };
type Entry = { display: Display; id: string; uniforms: ReturnType<typeof cloudPointMaterial>['uniforms']; points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>; origin?: PointCloudData['origin']; offset: [number, number, number] };
const entries = new Set<Entry>();
let nextEntry = 0;
let densityRevision = 0, densityKey = "", densityTexture: THREE.DataTexture | undefined;
const camera = new THREE.Camera();
const scene = new THREE.Scene();

function createPointCloudChunk(display: Display, onRepaint: () => void, fit: (bounds: [number, number, number, number]) => void): Omit<PointCloudOverlay, 'setChunk' | 'removeChunk' | 'setChunkVisible' | 'setAppearance' | 'getHeightRange'> & { dispose(): void } {
  const repaint = (heightChanged = true) => { if (heightChanged) display.dirty = true; densityRevision++; onRepaint(); };
  const { material, uniforms } = cloudPointMaterial();
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  const entry: Entry = { display, id: `lidar/${++nextEntry}`, points, uniforms, offset: [0, 0, 0] };
  entries.add(entry);
  let disposed = false, clip: PointCloudClip | undefined, classifications: Uint8Array | undefined;
  let hiddenClasses = new Set<number>();
  const applyClip = () => {
    if (!entry.origin) return;
    const positions = points.geometry.getAttribute('position').array as Float32Array;
    let index = clip ? cloudClipIndex(positions, entry.origin, entry.offset, clip) : undefined;
    if (hiddenClasses.size) {
      const visible: number[] = [];
      if (index) { for (const i of index) if (!hiddenClasses.has(classifications?.[i] ?? 0)) visible.push(i); }
      else { for (let i = 0; i < positions.length / 3; i++) if (!hiddenClasses.has(classifications?.[i] ?? 0)) visible.push(i); }
      index = new Uint32Array(visible);
    }
    points.geometry.setIndex(index ? new THREE.BufferAttribute(index, 1) : null);
  };
  const clear = () => { points.geometry.dispose(); points.geometry = new THREE.BufferGeometry(); entry.origin = undefined; classifications = undefined; repaint(); };
  return {
    setData(data) {
      if (disposed) return;
      if (data.positions.length % 3 || !data.positions.length || data.positions.length > 6_000_000
        || data.origin.length !== 3 || !data.origin.every(Number.isFinite) || Math.abs(data.origin[0]) > 180 || Math.abs(data.origin[1]) > 85
        || data.colors && data.colors.length !== data.positions.length) throw new Error('Invalid point cloud (maximum 2 million points)');
      if (data.classifications && (!(data.classifications instanceof Uint8Array) || data.classifications.length !== data.positions.length / 3)) throw new Error('Invalid point classifications');
      if (!data.positions.every(Number.isFinite)) throw new Error('Non-finite point coordinates');
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      if (data.colors) {
        // Three expects linear vertex colours. Keep the public representation as conventional sRGB bytes.
        const colors = new Float32Array(data.colors.length), color = new THREE.Color();
        for (let i = 0; i < colors.length; i += 3) {
          color.setRGB(data.colors[i] / 255, data.colors[i + 1] / 255, data.colors[i + 2] / 255, THREE.SRGBColorSpace);
          color.toArray(colors, i);
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      }
      geometry.computeBoundingBox();
      points.geometry.dispose(); points.geometry = geometry;
      material.vertexColors = !!data.colors; material.color.set(data.colors ? 0xffffff : 0xffcc66); material.needsUpdate = true;
      entry.origin = [...data.origin]; classifications = data.classifications; applyClip(); repaint();
    },
    setOffset(offset) { if (!disposed && offset.length === 3 && offset.every(Number.isFinite)) { entry.offset = [...offset]; applyClip(); repaint(); } },
    setPointSize(size) {
      if (disposed) return;
      if (typeof size === 'number') {
        if (!Number.isFinite(size)) return;
        material.size = Math.min(20, Math.max(1, size)); uniforms.cloudAdaptive.value = 0; uniforms.cloudScreenDensity.value = 0;
      } else {
        const min = size.minPixels ?? 2, max = size.maxPixels ?? 16;
        if (size.mode !== 'adaptive' || !Number.isFinite(size.diameter) || size.diameter <= 0
          || !Number.isFinite(min) || !Number.isFinite(max) || min < 1 || max < min || max > 64) throw new Error('Invalid adaptive point size');
        uniforms.cloudAdaptive.value = 1; uniforms.cloudScreenDensity.value = size.screenDensity !== false ? 1 : 0; uniforms.cloudDiameter.value = size.diameter;
        uniforms.cloudMinPixels.value = min; uniforms.cloudMaxPixels.value = max;
      }
      repaint(false);
    },
    setClip(value) { if (disposed) return; clip = value; applyClip(); repaint(); },
    setHiddenClasses(value) { if (disposed) return; hiddenClasses = new Set(value); applyClip(); repaint(); },
    setVisible(on) { if (!disposed) { points.visible = on; repaint(); } },
    hasVisibleData() { return !disposed && points.visible && !!entry.origin && (points.geometry.index?.count ?? points.geometry.getAttribute('position')?.count ?? 0) > 0; },
    clear() { if (!disposed) clear(); },
    fit() {
      if (disposed || !entry.origin || !points.geometry.boundingBox) return;
      const { min, max } = points.geometry.boundingBox, c = MercatorCoordinate.fromLngLat([entry.origin[0], entry.origin[1]]), s = c.meterInMercatorCoordinateUnits();
      const a = new MercatorCoordinate(c.x + (min.x + entry.offset[0]) * s, c.y - (min.y + entry.offset[1]) * s).toLngLat();
      const b = new MercatorCoordinate(c.x + (max.x + entry.offset[0]) * s, c.y - (max.y + entry.offset[1]) * s).toLngLat();
      fit([a.lng, a.lat, b.lng, b.lat]);
    },
    dispose() { if (disposed) return; disposed = true; entries.delete(entry); if (!entries.size) { densityTexture?.dispose(); densityTexture = undefined; densityKey = ""; } points.geometry.dispose(); material.dispose(); releaseUnusedEdl(); repaint(); },
  };
}

function releaseUnusedEdl() {
  if (![...entries].some(entry => entry.display.appearance.edl)) disposeCloudEdl();
}
function displayRange(display: Display): [number, number] | undefined {
  if (display.appearance.heightRange) return display.appearance.heightRange;
  if (display.dirty) {
    display.range = cloudHeightRange([...entries].filter(e => e.display === display && e.origin && e.points.visible)
      .map(e => ({geometry: e.points.geometry, originZ: e.origin![2], offsetZ: e.offset[2]})));
    display.dirty = false;
  }
  return display.range;
}

/** Shared cloud transform for rendering and exact-point snapping. */
function cloudModel(entry: Entry): THREE.Matrix4 {
  const origin = entry.origin!, offset = entry.offset;
  const c = MercatorCoordinate.fromLngLat([origin[0], origin[1]], origin[2]), s = c.meterInMercatorCoordinateUnits();
  return new THREE.Matrix4().makeTranslation(c.x + offset[0] * s, c.y - offset[1] * s, c.z + offset[2] * s).scale(new THREE.Vector3(s, -s, s));
}

export type PickedCloudPoint = { key: string; world: THREE.Vector3; point: [number, number] };
/** Uses only currently displayed blocks, including category/footprint indices and manual XYZ offsets. */
export function pickPointClouds(main: THREE.Matrix4, viewport: [number, number], cursor: [number, number], radius: number,
  accept: (hit: PickedCloudPoint) => boolean = () => true): PickedCloudPoint | undefined {
  let best: (PickedCloudPoint & {distance: number; depth: number}) | undefined;
  for (const entry of entries) {
    if (!entry.origin || !entry.points.visible) continue;
    const geometry = entry.points.geometry, positions = geometry.getAttribute('position'), model = cloudModel(entry);
    const hit = (index: number, point: [number, number]): PickedCloudPoint => ({key: entry.id, point, world: new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(model)});
    const pick = pickCloudPoint(geometry, main.clone().multiply(model), viewport, cursor, radius, (index, point) => accept(hit(index, point)));
    if (pick && (!best || pick.distance < best.distance - 1e-6 || Math.abs(pick.distance - best.distance) <= 1e-6 && pick.depth < best.depth)) best = {...hit(pick.index, pick.point), distance: pick.distance, depth: pick.depth};
  }
  return best;
}

/** Called in the building pass: shares its depth transform, including the focused-building mode. */
export function drawPointClouds(renderer: THREE.WebGLRenderer, main: THREE.Matrix4): void {
  if (!entries.size) return;
  const gl = renderer.getContext(), canvas = renderer.domElement;
  const ratio = canvas.clientWidth > 0 ? gl.drawingBufferWidth / canvas.clientWidth : renderer.getPixelRatio();
  const maxSize = pointSizeLimit(gl);
  const frames = [...entries].flatMap(entry => {
    if (!entry.origin || !entry.points.visible) return [];
    return [{ entry, matrix: main.clone().multiply(cloudModel(entry)) }];
  });
  if (frames.some(f => f.entry.uniforms.cloudScreenDensity.value > 0)) {
    const key = `${densityRevision},${canvas.clientWidth},${gl.drawingBufferHeight},${ratio},${main.elements.join(',')}`;
    if (key !== densityKey) {
      const samples: DensitySample[] = [], total = frames.reduce((sum, {entry}) => sum + (entry.points.geometry.index?.count ?? entry.points.geometry.getAttribute('position').count), 0);
      const p = new THREE.Vector4();
      for (const {entry, matrix} of frames) {
        const geometry = entry.points.geometry, positions = geometry.getAttribute('position'), index = geometry.index;
        const count = index?.count ?? positions.count, quota = Math.min(count, Math.max(1, Math.floor(8192 * count / Math.max(1, total))));
        for (let i = 0; i < quota; i++) {
          const slot = Math.floor((i + 0.5) * count / quota), id = index ? index.getX(slot) : slot;
          p.set(positions.getX(id), positions.getY(id), positions.getZ(id), 1).applyMatrix4(matrix);
          if (p.w <= 0 || Math.abs(p.z) > p.w) continue;
          samples.push({x: p.x / p.w * 0.5 + 0.5, y: p.y / p.w * 0.5 + 0.5, weight: count / quota});
        }
      }
      const data = screenDensityDiameters(samples, gl.drawingBufferWidth / ratio, gl.drawingBufferHeight / ratio);
      if (!densityTexture) {
        densityTexture = new THREE.DataTexture(data, DENSITY_GRID, DENSITY_GRID, THREE.RedFormat, THREE.FloatType);
        densityTexture.minFilter = densityTexture.magFilter = THREE.NearestFilter;
      } else densityTexture.image.data = data;
      densityTexture.needsUpdate = true; densityKey = key;
    }
  }
  const perspective = main.elements[3] !== 0 || main.elements[7] !== 0 || main.elements[11] !== 0;
  for (const {entry} of frames) {
    const {uniforms} = entry, range = (entry.display.appearance.colorMode === 'height' ? displayRange(entry.display) : undefined) ?? [0, 1], origin = entry.origin![2] + entry.offset[2];
    uniforms.cloudViewport.value.set(gl.drawingBufferWidth, gl.drawingBufferHeight);
    uniforms.cloudPixelRatio.value = ratio; uniforms.cloudManualRatio.value = ratio / renderer.getPixelRatio();
    uniforms.cloudHardwareMax.value = maxSize; uniforms.cloudDensity.value = densityTexture ?? null;
    uniforms.cloudHeightMode.value = Number(entry.display.appearance.colorMode === 'height');
    uniforms.cloudHeightRange.value.set(range[0] - origin, range[1] - origin);
    uniforms.cloudEdlPerspective.value = Number(perspective);
    uniforms.cloudEdlRadius.value = 2 * ratio;
  }
  const draw = (frame: typeof frames[number]) => {
    camera.projectionMatrix.copy(frame.matrix);
    scene.add(frame.entry.points);
    try { renderer.render(scene, camera); } finally { scene.remove(frame.entry.points); }
  };
  for (const display of new Set(frames.map(f => f.entry.display))) {
    const group = frames.filter(f => f.entry.display === display);
    let depth: THREE.Texture | undefined;
    if (display.appearance.edl) {
      try {
        for (const f of group) {
          f.entry.uniforms.cloudDepthPass.value = 1;
          f.entry.uniforms.cloudEdlEnabled.value = 0;
          f.entry.uniforms.cloudEdlDepth.value = null;
        }
        depth = cloudEdlDepth(renderer, gl.drawingBufferWidth, gl.drawingBufferHeight, () => group.forEach(draw));
      } finally { for (const f of group) f.entry.uniforms.cloudDepthPass.value = 0; }
    }
    for (const f of group) {
      f.entry.uniforms.cloudEdlEnabled.value = Number(!!depth);
      f.entry.uniforms.cloudEdlDepth.value = depth ?? null;
      draw(f);
    }
  }
}

const pointLimits = new WeakMap<WebGLRenderingContext | WebGL2RenderingContext, number>();
function pointSizeLimit(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  let limit = pointLimits.get(gl);
  if (limit === undefined) { limit = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]; pointLimits.set(gl, limit); }
  return limit;
}

/** One owner per source; evicting a block releases its CPU/GPU geometry and material immediately. */
export function createPointCloud(repaint: () => void, fit: (bounds: [number, number, number, number]) => void): PointCloudOverlay & { dispose(): void } {
  type Block = { cloud: ReturnType<typeof createPointCloudChunk>; count: number; visible: boolean; bounds?: [number, number, number, number] };
  const blocks = new Map<string, Block>();
  const display: Display = {appearance: {colorMode: 'classification', edl: false}, dirty: true};
  let count = 0, visible = true, disposed = false, offset: [number, number, number] = [0, 0, 0], size: number | AdaptivePointSize = 2;
  let clip: PointCloudClip | undefined;
  let hiddenClasses: number[] = [];
  const make = () => { const block: Block = { cloud: createPointCloudChunk(display, repaint, b => { block.bounds = b; }), count: 0, visible: true }; block.cloud.setClip(clip); block.cloud.setHiddenClasses(hiddenClasses); block.cloud.setOffset(offset); block.cloud.setPointSize(size); block.cloud.setVisible(visible); return block; };
  const remove = (id: string) => { const block = blocks.get(id); if (!block) return; count -= block.count; block.cloud.dispose(); blocks.delete(id); };
  blocks.set('__local', make());
  const setChunk = (id: string, data: PointCloudData) => {
    if (disposed) return;
    if (!id || id.length > 200) throw new Error('Invalid point-cloud block id');
    const old = blocks.get(id), next = data.positions.length / 3;
    if (count - (old?.count ?? 0) + next > 2_000_000 || (!old && [...blocks.values()].filter(b => b.count > 0).length >= 256)) throw new Error('Point-cloud resource limit exceeded');
    const block = old ?? make();
    try { block.cloud.setData(data); } catch (error) { if (!old) block.cloud.dispose(); throw error; }
    count += next - block.count; block.count = next; blocks.set(id, block);
  };
  return {
    setClip(value) {
      if (disposed) return;
      if (value && (!Number.isFinite(value.buffer) || value.buffer < 0 || value.buffer > 1000 || !value.polygons.length || value.polygons.some(p => [p.outer, ...p.inners].some(r => r.length < 3 || r.some(ll => ll.length !== 2 || !ll.every(Number.isFinite) || Math.abs(ll[0]) > 180 || Math.abs(ll[1]) > 85))))) throw new Error('Invalid point-cloud clip');
      clip = value ? structuredClone(value) : undefined;
      for (const b of blocks.values()) b.cloud.setClip(clip);
    },
    setHiddenClasses(value) {
      if (disposed) return;
      if (value.some(v => !Number.isInteger(v) || v < 0 || v > 255)) throw new Error('Invalid hidden point classes');
      hiddenClasses = [...new Set(value)];
      for (const b of blocks.values()) b.cloud.setHiddenClasses(hiddenClasses);
    },
    setAppearance(value) { if (disposed) return; display.appearance = checkedAppearance(value); releaseUnusedEdl(); repaint(); },
    getHeightRange() { const range = disposed ? undefined : displayRange(display); return range ? [...range] : undefined; },
    hasVisibleData() { return !disposed && visible && [...blocks.values()].some(b => b.visible && b.cloud.hasVisibleData()); },
    setChunk, removeChunk: remove,
    setChunkVisible(id, on) { const b = blocks.get(id); if (b) { b.visible = on; b.cloud.setVisible(visible && on); } },
    setData(data) {
      if (disposed) return;
      const block = make();
      try { block.cloud.setData(data); } catch (error) { block.cloud.dispose(); throw error; }
      for (const id of [...blocks.keys()]) remove(id);
      block.count = count = data.positions.length / 3; blocks.set('__local', block);
    },
    setOffset(value) { if (disposed || value.length !== 3 || !value.every(Number.isFinite)) return; offset = [...value]; for (const b of blocks.values()) b.cloud.setOffset(offset); },
    setPointSize(value) { if (disposed) return; for (const b of blocks.values()) b.cloud.setPointSize(value); size = typeof value === 'number' ? value : { ...value }; },
    setVisible(on) { visible = on; for (const b of blocks.values()) b.cloud.setVisible(on && b.visible); },
    clear() { if (disposed) return; for (const id of [...blocks.keys()]) remove(id); blocks.set('__local', make()); },
    fit(bounds) {
      if (disposed) return;
      if (bounds) { if (!bounds.every(Number.isFinite) || bounds[0] > bounds[2] || bounds[1] > bounds[3]) throw new Error('Invalid point-cloud bounds'); fit(bounds); return; }
      for (const b of blocks.values()) b.cloud.fit();
      const all = [...blocks.values()].flatMap(b => b.bounds ? [b.bounds] : []);
      if (all.length) fit([Math.min(...all.map(b => b[0])), Math.min(...all.map(b => b[1])), Math.max(...all.map(b => b[2])), Math.max(...all.map(b => b[3]))]);
    },
    dispose() { if (disposed) return; disposed = true; for (const id of [...blocks.keys()]) remove(id); },
  };
}
