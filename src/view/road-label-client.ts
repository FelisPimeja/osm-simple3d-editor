import type { RoadSymbol } from './road-label-visibility';

interface PreparedTile { data: ArrayBuffer; symbols: RoadSymbol[] }

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, { resolve(data: PreparedTile): void; reject(error: Error): void }>();

/** Tile parsing stays off the main thread while roads and buildings load. */
export function prepareRoadLabels(data: ArrayBuffer, key: string, z: number, x: number, y: number): Promise<PreparedTile> {
  if (!worker) {
    worker = new Worker(new URL('./road-label-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: message }: MessageEvent<{ id: number; data?: ArrayBuffer; symbols?: RoadSymbol[]; error?: string }>) => {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.data && message.symbols) request.resolve({ data: message.data, symbols: message.symbols });
      else request.reject(new Error(message.error ?? 'Road label worker returned no tile'));
    };
    const fail = () => {
      worker?.terminate();
      worker = undefined;
      for (const request of pending.values()) request.reject(new Error('Road label worker failed'));
      pending.clear();
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // Keep the original buffer available as a fallback if the worker fails.
    try { worker!.postMessage({ id, data, key, z, x, y }); }
    catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}
