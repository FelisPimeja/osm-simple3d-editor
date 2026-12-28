import * as THREE from 'three';
import { MercatorCoordinate } from 'maplibre-gl';
import { cloudPointMaterial, type AdaptivePointSize } from './cloud-point-size';

/** Local coordinates in metres: east, north, up. Origin altitude uses the scene's height datum. */
export interface PointCloudData {
  origin: [number, number, number];
  positions: Float32Array;
  /** Optional normalized sRGB bytes, three per point. */
  colors?: Uint8Array;
}
export interface PointCloudOverlay {
  setData(data: PointCloudData): void;
  setOffset(offset: [number, number, number]): void;
  setPointSize(size: number | AdaptivePointSize): void;
  setVisible(on: boolean): void;
  clear(): void;
  /** Move the map to the cloud's horizontal extent. */
  fit(): void;
}
type Entry = { uniforms: ReturnType<typeof cloudPointMaterial>['uniforms']; points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>; origin?: PointCloudData['origin']; offset: [number, number, number] };
const entries = new Set<Entry>();
const camera = new THREE.Camera();
const scene = new THREE.Scene();

export function createPointCloud(repaint: () => void, fit: (bounds: [number, number, number, number]) => void): PointCloudOverlay & { dispose(): void } {
  const { material, uniforms } = cloudPointMaterial();
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  const entry: Entry = { points, uniforms, offset: [0, 0, 0] };
  entries.add(entry);
  let disposed = false;
  const clear = () => { points.geometry.dispose(); points.geometry = new THREE.BufferGeometry(); entry.origin = undefined; repaint(); };
  return {
    setData(data) {
      if (disposed) return;
      if (data.positions.length % 3 || !data.positions.length || data.positions.length > 6_000_000
        || data.origin.length !== 3 || !data.origin.every(Number.isFinite) || Math.abs(data.origin[0]) > 180 || Math.abs(data.origin[1]) > 85
        || data.colors && data.colors.length !== data.positions.length) throw new Error('Invalid point cloud (maximum 2 million points)');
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
      entry.origin = [...data.origin]; repaint();
    },
    setOffset(offset) { if (!disposed && offset.length === 3 && offset.every(Number.isFinite)) { entry.offset = [...offset]; repaint(); } },
    setPointSize(size) {
      if (disposed) return;
      if (typeof size === 'number') {
        if (!Number.isFinite(size)) return;
        material.size = Math.min(20, Math.max(1, size)); uniforms.cloudAdaptive.value = 0;
      } else {
        const min = size.minPixels ?? 2, max = size.maxPixels ?? 16;
        if (size.mode !== 'adaptive' || !Number.isFinite(size.diameter) || size.diameter <= 0
          || !Number.isFinite(min) || !Number.isFinite(max) || min < 1 || max < min || max > 64) throw new Error('Invalid adaptive point size');
        uniforms.cloudAdaptive.value = 1; uniforms.cloudDiameter.value = size.diameter;
        uniforms.cloudMinPixels.value = min; uniforms.cloudMaxPixels.value = max;
      }
      repaint();
    },
    setVisible(on) { if (!disposed) { points.visible = on; repaint(); } },
    clear() { if (!disposed) clear(); },
    fit() {
      if (disposed || !entry.origin || !points.geometry.boundingBox) return;
      const { min, max } = points.geometry.boundingBox, c = MercatorCoordinate.fromLngLat([entry.origin[0], entry.origin[1]]), s = c.meterInMercatorCoordinateUnits();
      const a = new MercatorCoordinate(c.x + (min.x + entry.offset[0]) * s, c.y - (min.y + entry.offset[1]) * s).toLngLat();
      const b = new MercatorCoordinate(c.x + (max.x + entry.offset[0]) * s, c.y - (max.y + entry.offset[1]) * s).toLngLat();
      fit([a.lng, a.lat, b.lng, b.lat]);
    },
    dispose() { if (disposed) return; disposed = true; entries.delete(entry); points.geometry.dispose(); material.dispose(); repaint(); },
  };
}

/** Called in the building pass: shares its depth transform, including the focused-building mode. */
export function drawPointClouds(renderer: THREE.WebGLRenderer, main: THREE.Matrix4): void {
  if (!entries.size) return;
  const gl = renderer.getContext(), canvas = renderer.domElement;
  const ratio = canvas.clientWidth > 0 ? gl.drawingBufferWidth / canvas.clientWidth : renderer.getPixelRatio();
  const maxSize = pointSizeLimit(gl);
  for (const { points, origin, offset, uniforms } of entries) {
    if (!origin || !points.visible) continue;
    uniforms.cloudViewport.value.set(gl.drawingBufferWidth, gl.drawingBufferHeight);
    uniforms.cloudPixelRatio.value = ratio; uniforms.cloudManualRatio.value = ratio / renderer.getPixelRatio();
    uniforms.cloudHardwareMax.value = maxSize;
    const c = MercatorCoordinate.fromLngLat([origin[0], origin[1]], origin[2]), s = c.meterInMercatorCoordinateUnits();
    const model = new THREE.Matrix4().makeTranslation(c.x + offset[0] * s, c.y - offset[1] * s, c.z + offset[2] * s)
      .scale(new THREE.Vector3(s, -s, s));
    camera.projectionMatrix.copy(main).multiply(model);
    scene.add(points);
    try { renderer.render(scene, camera); } finally { scene.remove(points); }
  }
}

const pointLimits = new WeakMap<WebGLRenderingContext | WebGL2RenderingContext, number>();
function pointSizeLimit(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  let limit = pointLimits.get(gl);
  if (limit === undefined) { limit = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]; pointLimits.set(gl, limit); }
  return limit;
}
