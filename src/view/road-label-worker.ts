/// <reference lib="webworker" />
import { prepareRoadTile } from './road-tile-labels';

self.onmessage = ({ data: { id, data, key, z, x, y } }: MessageEvent<{ id: number; data: ArrayBuffer; key: string; z: number; x: number; y: number }>) => {
  try {
    const result = prepareRoadTile(data, key, z, x, y);
    self.postMessage({ id, ...result }, { transfer: [result.data] });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
