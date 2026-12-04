import type { IPath, PolyOps } from './road-partition';

/**
 * PolyOps на clipper2-wasm (оригинальный Clipper2, C++ → wasm). Объекты wasm живут в памяти модуля и сами не
 * освобождаются: каждый вызов создаёт входы, берёт результат копией в JS (view()) и удаляет всё, что создал, —
 * без этого память модуля росла с каждой ячейкой разбивки.
 */
interface WasmPath { view(): BigInt64Array; delete(): void }
interface WasmPaths { push_back(p: WasmPath): void; size(): number; get(i: number): WasmPath; delete(): void }
export interface Clipper2Wasm {
  Paths64: { new(): WasmPaths };
  MakePath64(xy: number[]): WasmPath;
  FillRule: { NonZero: unknown };
  Union64(s: WasmPaths, c: WasmPaths, fr: unknown): WasmPaths;
  Intersect64(s: WasmPaths, c: WasmPaths, fr: unknown): WasmPaths;
  Difference64(s: WasmPaths, c: WasmPaths, fr: unknown): WasmPaths;
  SimplifyPaths64(ps: WasmPaths, eps: number, closed: boolean): WasmPaths;
}

export function wasmPolyOps(C: Clipper2Wasm): PolyOps {
  /** Пути в память модуля (Paths64 копирует добавленный путь — сам путь удаляем сразу). */
  const toW = (ps: IPath[]): WasmPaths => {
    const out = new C.Paths64();
    for (const p of ps) {
      const xy = new Array<number>(p.length * 2);
      for (let i = 0; i < p.length; i++) { xy[2 * i] = p[i].x; xy[2 * i + 1] = p[i].y; }
      const w = C.MakePath64(xy);
      out.push_back(w);
      w.delete();
    }
    return out;
  };
  /** Результат в JS и удалить его (сборка clipper2z: в точке x, y, z). */
  const fromW = (ps: WasmPaths): IPath[] => {
    const out: IPath[] = [];
    for (let i = 0, n = ps.size(); i < n; i++) {
      const w = ps.get(i), v = w.view(), p: IPath = new Array(v.length / 3);
      for (let j = 0; j < p.length; j++) p[j] = { x: Number(v[3 * j]), y: Number(v[3 * j + 1]) };
      w.delete();
      out.push(p);
    }
    ps.delete();
    return out;
  };
  const op = (f: (s: WasmPaths, c: WasmPaths) => WasmPaths) => (s: IPath[], c: IPath[] = []) => {
    const ws = toW(s), wc = toW(c);
    try { return fromW(f(ws, wc)); } finally { ws.delete(); wc.delete(); }
  };
  return {
    union: op((s, c) => C.Union64(s, c, C.FillRule.NonZero)),
    intersect: op((s, c) => C.Intersect64(s, c, C.FillRule.NonZero)),
    difference: op((s, c) => C.Difference64(s, c, C.FillRule.NonZero)),
    simplify: (ps, eps) => { const w = toW(ps); try { return fromW(C.SimplifyPaths64(w, eps, true)); } finally { w.delete(); } },
  };
}
