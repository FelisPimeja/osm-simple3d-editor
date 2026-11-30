import { trimCoplanarWalls } from './shell-trim';

/** Half of the drum/wall intersection chord; ordinary doors still snap to the wall. */
export function doorOpeningHalfWidth(distance: number, diameter: number | undefined, width = 1, snap = 0.15): number {
  if (diameter !== undefined) {
    const radius = diameter / 2;
    return Math.abs(distance) < radius ? Math.sqrt(radius * radius - distance * distance) : 0;
  }
  return Math.abs(distance) <= snap ? width / 2 : 0;
}

/** Вырезать проёмы из вертикальных треугольников оболочки, сохранив скаты и перекрытия. */
/**
 * outline — фигурный проём (окно: круг, арка): выпуклый контур в координатах проёма — вдоль стены от его середины и
 * вверх от низа, м; без него проём прямоугольный.
 */
export function cutDoorOpenings(positions: Float32Array, doors: { x: number; y: number; z: number; width?: number; diameter?: number; height?: number; outline?: [number, number][] }[], width = 1, height = 2.2, snap = 0.15): Float32Array {
  if (!doors.length) return positions;
  if (!doors.some((d) => d.outline && d.outline.length >= 3)) return cutRectOpenings(positions, doors, width, height, snap);
  const holes: number[] = [];
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const vs = [0, 3, 6].map(j => [positions[i+j], positions[i+j+1], positions[i+j+2]]);
    const [a,b,c] = vs;
    const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
    const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
    const nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx, n = Math.hypot(nx,ny);
    if (n < 1e-8 || Math.abs(nz) > n*1e-6) continue;
    const dx = -ny/n, dy = nx/n;
    const ts = vs.map(p => (p[0]-a[0])*dx+(p[1]-a[1])*dy);
    for (const d of doors) {
      const distance = ((d.x-a[0])*nx+(d.y-a[1])*ny)/n;
      const halfWidth = doorOpeningHalfWidth(distance, d.diameter, d.width ?? width, snap);
      const h = d.height ?? height;
      if (!halfWidth || d.z >= Math.max(...vs.map(p=>p[2])) || d.z+h <= Math.min(...vs.map(p=>p[2]))) continue;
      const t = (d.x-a[0])*dx+(d.y-a[1])*dy;
      if (t+halfWidth <= Math.min(...ts) || t-halfWidth >= Math.max(...ts)) continue;
      if (d.outline && d.outline.length >= 3) {
        // Выпуклый контур — веером из первой вершины
        const o = d.outline, at = (k: number) => [a[0]+dx*(t+o[k][0]), a[1]+dy*(t+o[k][0]), d.z+o[k][1]];
        for (let k = 1; k + 1 < o.length; k++) holes.push(...at(0), ...at(k), ...at(k+1));
        continue;
      }
      const x = a[0]+dx*(t-halfWidth), y = a[1]+dy*(t-halfWidth), X=x+dx*halfWidth*2, Y=y+dy*halfWidth*2, z=d.z, Z=z+h;
      holes.push(x,y,z,X,Y,z,X,Y,Z,x,y,z,X,Y,Z,x,y,Z);
    }
  }
  return holes.length ? new Float32Array(trimCoplanarWalls(positions, holes)) : positions;
}

/** Segment interval inside a convex doorway footprint, independent of the door's distance to the room wall. */
export function wallDoorwaySpan(a: [number,number], b: [number,number], polygon: [number,number][]): [number,number] | undefined {
  if(polygon.length<3)return;
  const cross=(x:[number,number],y:[number,number])=>x[0]*y[1]-x[1]*y[0];
  let area=0;
  for(let i=0;i<polygon.length;i++){const p=polygon[i],q=polygon[(i+1)%polygon.length];area+=cross(p,q);}
  if(Math.abs(area)<1e-10)return;
  const sign=Math.sign(area);let lo=0,hi=1;
  for(let i=0;i<polygon.length;i++){
    const p=polygon[i],q=polygon[(i+1)%polygon.length],edge:[number,number]=[q[0]-p[0],q[1]-p[1]];
    if(Math.hypot(...edge)<1e-9)continue;
    // Independently rounded OSM boundaries can be almost parallel and a fraction
    // of a millimetre outside the recovered back edge. Snap both signed distances,
    // not only exactly parallel segments, before clipping.
    const tolerance=0.002*Math.hypot(...edge);
    const snap=(value:number)=>Math.abs(value)<=tolerance?0:value;
    const value=snap(sign*cross(edge,[a[0]-p[0],a[1]-p[1]]));
    const end=snap(sign*cross(edge,[b[0]-p[0],b[1]-p[1]])),slope=end-value;
    if(Math.abs(slope)<1e-10){if(value<0)return;continue;}
    const t=-value/slope;
    if(slope>0)lo=Math.max(lo,t);else hi=Math.min(hi,t);
    if(hi-lo<1e-7)return;
  }
  return hi>lo?[Math.max(0,lo),Math.min(1,hi)]:undefined;
}

type P2 = [number, number];

/** Выпуклый многоугольник, отсечённый полуплоскостью k·(axis) ≥ v·k (axis 0 — вдоль стены, 1 — z; k = ±1). */
function clipHalf(poly: P2[], axis: 0 | 1, v: number, k: 1 | -1): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = (p[axis] - v) * k, dq = (q[axis] - v) * k;
    if (dp >= 0) out.push(p);
    if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

const area2 = (p: P2[]) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(a) / 2; };

/**
 * Выпуклый многоугольник минус прямоугольник [s0,s1]×[z0,z1] — до четырёх выпуклых кусков: слева, справа,
 * под и над проёмом (в его полосе).
 */
function minusRect(poly: P2[], s0: number, s1: number, z0: number, z1: number): P2[][] {
  const left = clipHalf(poly, 0, s0, -1), right = clipHalf(poly, 0, s1, 1);
  const mid = clipHalf(clipHalf(poly, 0, s0, 1), 0, s1, -1);
  const below = clipHalf(mid, 1, z0, -1), above = clipHalf(mid, 1, z1, 1);
  return [left, right, below, above].filter((p) => p.length >= 3 && area2(p) > 1e-6);
}

/**
 * Прямоугольные проёмы без булевых операций: вертикальный треугольник стены в своей плоскости (s вдоль стены, z)
 * отсекается прямоугольником проёма полуплоскостями. Раньше — polygon-clipping на каждый задетый треугольник,
 * это была самая дорогая часть сборки зданий с входами.
 */
function cutRectOpenings(positions: Float32Array, doors: { x: number; y: number; z: number; width?: number; diameter?: number; height?: number }[], width: number, height: number, snap: number): Float32Array {
  const out: number[] = [];
  let changed = false;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const a = [positions[i], positions[i + 1], positions[i + 2]];
    const b = [positions[i + 3], positions[i + 4], positions[i + 5]], c = [positions[i + 6], positions[i + 7], positions[i + 8]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n = Math.hypot(nx, ny);
    const keep = () => { for (let k = 0; k < 9; k++) out.push(positions[i + k]); };
    if (n < 1e-8 || Math.abs(nz) > n * 1e-6) { keep(); continue; }
    const dx = -ny / n, dy = nx / n;
    const tri: P2[] = [a, b, c].map((p) => [(p[0] - a[0]) * dx + (p[1] - a[1]) * dy, p[2]]);
    const tMin = Math.min(tri[0][0], tri[1][0], tri[2][0]), tMax = Math.max(tri[0][0], tri[1][0], tri[2][0]);
    const zMin = Math.min(a[2], b[2], c[2]), zMax = Math.max(a[2], b[2], c[2]);
    let pieces: P2[][] = [tri];
    let hit = false;
    for (const d of doors) {
      const distance = ((d.x - a[0]) * nx + (d.y - a[1]) * ny) / n;
      const half = doorOpeningHalfWidth(distance, d.diameter, d.width ?? width, snap);
      const h = d.height ?? height;
      if (!half || d.z >= zMax || d.z + h <= zMin) continue;
      const t = (d.x - a[0]) * dx + (d.y - a[1]) * dy;
      if (t + half <= tMin || t - half >= tMax) continue;
      hit = true;
      pieces = pieces.flatMap((p) => minusRect(p, t - half, t + half, d.z, d.z + h));
    }
    if (!hit) { keep(); continue; }
    changed = true;
    // Ориентация кусков — как у исходной грани
    const flip = (tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) - (tri[2][0] - tri[0][0]) * (tri[1][1] - tri[0][1]) < 0;
    const at = (p: P2) => [a[0] + dx * p[0], a[1] + dy * p[0], p[1]];
    for (const p of pieces) {
      const ccw = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]) < 0 ? !flip : flip;
      for (let k = 1; k + 1 < p.length; k++) {
        if (ccw) out.push(...at(p[0]), ...at(p[k + 1]), ...at(p[k]));
        else out.push(...at(p[0]), ...at(p[k]), ...at(p[k + 1]));
      }
    }
  }
  return changed ? new Float32Array(out) : positions;
}
