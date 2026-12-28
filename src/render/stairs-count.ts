/** Shared indoor/outdoor stair count: explicit count, otherwise a ~17 cm rise. */
export const stairsCount = (e: { steps?: number; top: number; bottom: number }) =>
  e.steps ?? Math.max(1, Math.round((e.top - e.bottom) / 0.17));
