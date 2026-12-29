/** Bounded screen-space density estimate. Samples represent weighted source points. */
export const DENSITY_GRID = 32;
export interface DensitySample { x: number; y: number; weight: number }
export function screenDensityDiameters(samples: readonly DensitySample[], width: number, height: number): Float32Array {
  const counts = new Float64Array(DENSITY_GRID ** 2), result = new Float32Array(counts.length);
  for (const { x, y, weight } of samples) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(weight) || weight <= 0 || x < 0 || y < 0 || x >= 1 || y >= 1) continue;
    counts[Math.floor(y * DENSITY_GRID) * DENSITY_GRID + Math.floor(x * DENSITY_GRID)] += weight;
  }
  const cellArea = Math.max(1, width * height / counts.length);
  for (let y = 0; y < DENSITY_GRID; y++) for (let x = 0; x < DENSITY_GRID; x++) {
    let sum = 0, area = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (x + dx < 0 || x + dx >= DENSITY_GRID || y + dy < 0 || y + dy >= DENSITY_GRID) continue;
      const weight = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
      sum += counts[(y + dy) * DENSITY_GRID + x + dx] * weight; area += cellArea * weight;
    }
    // About one pixel of footprint area per point spacing, with a small overlap.
    result[y * DENSITY_GRID + x] = sum ? Math.max(1, Math.min(6, 1.15 * Math.sqrt(area / sum))) : 6;
  }
  return result;
}
