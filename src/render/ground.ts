/**
 * Отметка земли для слоёв сцены (рельеф, эксперимент): main подставляет выборку DEM, пока рельеф включён.
 * rev растёт при каждой смене отметок (пришёл тайл DEM, рельеф включили или выключили) — слои по ней пересобираются.
 */
export const ground = {
  on: false,
  rev: 0,
  at: (_p: [number, number]): number => 0,
  /** Тайлы DEM в рамке Меркатора (см. Dem.tilesIn) — для расчётов в воркерах; epoch — смена источника высот. */
  tilesIn: (_x0: number, _y0: number, _x1: number, _y1: number): { key: string; data: Float32Array }[] => [],
  epoch: 0,
  /**
   * Тайлы DEM в рамке Меркатора: сколько ещё не пришло (недостающие запрашиваются) и ключ пришедших — сборка по
   * рельефу ждёт свои тайлы и пересобирается только при смене их, а не любого тайла на экране (см. Dem.coverage).
   */
  coverage: (_x0: number, _y0: number, _x1: number, _y1: number): { pending: number; key: string } => ({ pending: 0, key: '' }),
};

/** Источник тайлов DEM для воркеров (main — из Dem). */
export function setGroundTiles(tilesIn: typeof ground.tilesIn, epoch: number) {
  ground.tilesIn = tilesIn;
  ground.epoch = epoch;
}

export function setGroundSampler(at: ((p: [number, number]) => number) | undefined, rev: number) {
  ground.on = !!at;
  ground.at = at ?? (() => 0);
  ground.rev = rev;
}
