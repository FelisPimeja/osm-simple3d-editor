/// <reference lib="webworker" />
/** Воркер расчётов indoor без здания для карты: отнесение к зданиям и связные комплексы — сотни мс на догрузке тайлов. */
import { computeDetached, orphanComplexesOf } from './indoor-compute';
import type { Feature3D, IndoorFeature } from '../osm/model';

type Msg =
  | { id: number; op: 'detached'; fs: IndoorFeature[]; buildings: Feature3D[]; groupKeys: Map<string, string> }
  | { id: number; op: 'complexes'; fs: IndoorFeature[] };

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  const t = performance.now();
  try {
    if (m.op === 'detached') {
      const out = [...computeDetached(m.fs, m.buildings, m.groupKeys)];
      self.postMessage({ id: m.id, out, ms: performance.now() - t });
    } else {
      // Индексы в присланном массиве: объекты на стороне главного потока — те же, что у него (не копии)
      const index = new Map(m.fs.map((f, i) => [f, i]));
      const out = orphanComplexesOf(m.fs).map((c) => ({ key: c.key, box: c.box, idx: c.features.map((f) => index.get(f)!) }));
      self.postMessage({ id: m.id, out, ms: performance.now() - t });
    }
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err) });
  }
};
