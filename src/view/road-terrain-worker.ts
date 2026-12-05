/// <reference lib="webworker" />
/** Воркер выравнивания тайлов рельефа по дорогам: в главном потоке тайл стоил сотни мс — камера дёргалась. */
import { encodeTerrarium, levelled, setLevelData } from './road-terrain-level';

type Msg = { type: 'set'; c: Float64Array; tris: Float64Array } | { type: 'tile'; id: number; h: Float32Array; z: number; x: number; y: number };

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type === 'set') { setLevelData(m.c, m.tris); return; }
  try {
    const t0 = performance.now();
    const out = levelled(m.h, m.z, m.x, m.y);
    const t1 = performance.now();
    const data = await (await encodeTerrarium(out)).arrayBuffer();
    (self as DedicatedWorkerGlobalScope).postMessage({ id: m.id, data, patched: out !== m.h, ms: [Math.round(t1 - t0), Math.round(performance.now() - t1), m.z] }, [data]);
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id: m.id, error: String(err) });
  }
};
