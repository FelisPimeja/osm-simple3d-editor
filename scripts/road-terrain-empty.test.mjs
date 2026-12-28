import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { MercatorCoordinate } from 'maplibre-gl';

test('terrain sampling skips empty cells and keeps north/south bounds ordered', async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  try {
    const { terrainGrid } = await vite.ssrLoadModule('/src/render/roads-layer.ts');
    const { ground } = await vite.ssrLoadModule('/src/render/ground.ts');
    ground.on = true; let samples = 0;
    ground.at = () => { samples++; return 7; };
    const origin = MercatorCoordinate.fromLngLat([-5.12, 55.54]), scale = origin.meterInMercatorCoordinateUnits();
    assert.equal(terrainGrid([], [], origin.x, origin.y, scale), undefined);
    assert.equal(terrainGrid([{ coords: [] }], [], origin.x, origin.y, scale), undefined);
    assert.equal(samples, 0);
    const grid = terrainGrid([{ coords: [[-5.12, 55.54], [-5.119, 55.542]] }], [], origin.x, origin.y, scale);
    assert.ok(grid.nx > 0 && grid.ny > 0); assert.ok(samples > 0);
    assert.ok(grid.h.every(h => h === 7));
    const north = MercatorCoordinate.fromLngLat([-5.119, 55.542]);
    const northY = (origin.y - north.y) / scale;
    assert.ok(grid.y0 < 0 && grid.y0 + (grid.ny - 1) * grid.step > northY, 'The sampled grid covers both ends of a road longer than the padding');
  } finally { await vite.close(); }
});
