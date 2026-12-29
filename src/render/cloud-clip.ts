import { MercatorCoordinate } from 'maplibre-gl';

export interface PointCloudClip {
  /** Geographic polygons, each with an outer ring and optional holes. */
  polygons: { outer: [number, number][]; inners: [number, number][][] }[];
  buffer: number;
}

/** Test displayed point centres against a horizontal metre buffer, including concavities and holes. */
export function cloudClipIndex(positions: Float32Array, origin: [number, number, number], offset: [number, number, number], clip: PointCloudClip): Uint32Array {
  const c = MercatorCoordinate.fromLngLat([origin[0], origin[1]]), scale = c.meterInMercatorCoordinateUnits();
  const polygons = clip.polygons.map(p => {
    const rings = [p.outer, ...p.inners].map(r => r.map(ll => {
      const q = MercatorCoordinate.fromLngLat(ll);
      return [(q.x-c.x)/scale-offset[0], (c.y-q.y)/scale-offset[1]] as [number,number];
    }));
    const xs = rings[0].map(p=>p[0]), ys = rings[0].map(p=>p[1]);
    return { rings, minX: Math.min(...xs)-clip.buffer, maxX: Math.max(...xs)+clip.buffer, minY: Math.min(...ys)-clip.buffer, maxY: Math.max(...ys)+clip.buffer };
  });
  const inside = (x:number,y:number,ring:[number,number][]) => {
    let hit = false;
    for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
      const a=ring[i], b=ring[j];
      if ((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) hit=!hit;
    }
    return hit;
  };
  const limit = clip.buffer*clip.buffer;
  const near = (x:number,y:number,rings:[number,number][][]) => rings.some(r=>r.some((a,i)=>{
    const b=r[(i+1)%r.length],dx=b[0]-a[0],dy=b[1]-a[1],l=dx*dx+dy*dy;
    const t=l?Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/l)):0;
    return (x-a[0]-t*dx)**2+(y-a[1]-t*dy)**2 <= limit+1e-8;
  }));
  const indices = new Uint32Array(positions.length/3); let count=0;
  for(let i=0;i<positions.length;i+=3) {
    const x=positions[i],y=positions[i+1];
    if(polygons.some(p=>x>=p.minX && x<=p.maxX && y>=p.minY && y<=p.maxY &&
      ((inside(x,y,p.rings[0]) && !p.rings.slice(1).some(r=>inside(x,y,r))) || near(x,y,p.rings)))) indices[count++]=i/3;
  }
  return indices.slice(0,count);
}
