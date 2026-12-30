import * as THREE from 'three';

/** A single reusable RGBA8/depth target per renderer, shared sequentially by all EDL layers. */
const targets = new Map<THREE.WebGLRenderer, THREE.WebGLRenderTarget>();
export function disposeCloudEdlRenderer(renderer: THREE.WebGLRenderer): void {
  targets.get(renderer)?.dispose();
  targets.delete(renderer);
}
export function disposeCloudEdl(): void {
  for (const target of targets.values()) target.dispose();
  targets.clear();
}
/** Render packed log-depth only, leaving the map framebuffer, viewport and clear colour intact. */
export function cloudEdlDepth(renderer: THREE.WebGLRenderer, width: number, height: number, draw: () => void): THREE.Texture {
  let target = targets.get(renderer);
  if (!target) {
    target = new THREE.WebGLRenderTarget(width, height, {minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, stencilBuffer: false});
    target.texture.colorSpace = THREE.NoColorSpace;
    targets.set(renderer, target);
  }
  if (target.width !== width || target.height !== height) target.setSize(width, height);
  const previous = renderer.getRenderTarget(), color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
  try {
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0, 0);
    renderer.clear(true, true, false);
    draw();
  } finally {
    renderer.setRenderTarget(previous);
    renderer.setClearColor(color, alpha);
    renderer.autoClear = autoClear;
  }
  return target.texture;
}
