import { wallDoorwaySpan, cutDoorOpenings } from './door-openings';
import type { LonLat } from '../osm/model';
type Pt = [number, number];

export interface IndoorWindow {
  key: string;
  at: LonLat;
  tags: Record<string, string>;
  z: number;
  size: { width: number; height: number; breast: number };
  /** Full depth of a solid-wall opening, recovered from its connector. */
  polygon?: LonLat[];
}
export interface LocalWindow {
  key?: string; tags?: Record<string,string>; at: Pt; z: number; width: number; height: number; polygon?: Pt[]; outline?: Pt[];
}
/** Project an opening through a thick wall, including the rear room boundary. */
export function windowOnWall(w: LocalWindow, a: Pt, b: Pt) {
  const dx = b[0]-a[0], dy = b[1]-a[1], length = Math.hypot(dx,dy);
  if (length < 1e-8) return;
  if (w.polygon) {
    const span = wallDoorwaySpan(a,b,w.polygon);
    const front=w.polygon[1].map((v,i)=>v-w.polygon![0][i]);
    const frontLength=Math.hypot(...front);
    if (!frontLength || Math.abs((front[0]*dx+front[1]*dy)/frontLength/length)<0.9) return;
    if (!span) {
      // Room perimeters can sit a few centimetres behind a solid wall face.
      // Apply the wall snap tolerance to its colour overlay as well as the wall.
      const nx=-front[1]/frontLength,ny=front[0]/frontLength;
      const depth=(p:Pt)=>(p[0]-w.polygon![0][0])*nx+(p[1]-w.polygon![0][1])*ny;
      const depths=w.polygon.map(depth),low=Math.min(...depths)-.15,high=Math.max(...depths)+.15;
      if(Math.max(depth(a),depth(b))<low||Math.min(depth(a),depth(b))>high)return;
      const along=((w.at[0]-a[0])*dx+(w.at[1]-a[1])*dy)/length;
      if(along+w.width/2<=0||along-w.width/2>=length)return;
    }
    const t=((w.at[0]-a[0])*dx+(w.at[1]-a[1])*dy)/(length*length);
    return { x:a[0]+dx*t, y:a[1]+dy*t, z:w.z, width:w.width, height:w.height, outline:w.outline, overlay:!span };
  }
  return { x:w.at[0], y:w.at[1], z:w.z, width:w.width, height:w.height, outline:w.outline };
}
export function cutIndoorWindows(face: number[], windows: LocalWindow[], a: Pt, b: Pt): number[] {
  if (!windows.length) return face;
  const cuts=windows.flatMap(w => { const cut=windowOnWall(w,a,b); return cut ? [cut] : []; });
  return cuts.length ? Array.from(cutDoorOpenings(new Float32Array(face),cuts)) : face;
}

/** Sill, lintel and jamb surfaces joining both faces of a thick window opening. */
export function windowReveals(w: LocalWindow): number[] {
  const p=w.polygon;if(!p || p.length<4)return [];
  const dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],len=Math.hypot(dx,dy);if(!len)return [];
  const front:Pt=[(p[0][0]+p[1][0])/2,(p[0][1]+p[1][1])/2];
  const back:Pt=[(p[2][0]+p[3][0])/2,(p[2][1]+p[3][1])/2];
  const contour=w.outline??[[-w.width/2,0],[w.width/2,0],[w.width/2,w.height],[-w.width/2,w.height]];
  const at=(center:Pt,q:Pt)=>[center[0]+dx/len*q[0],center[1]+dy/len*q[0],w.z+q[1]];
  const out:number[]=[];
  contour.forEach((q,i)=>{const r=contour[(i+1)%contour.length],a=at(front,q),b=at(front,r),c=at(back,r),d=at(back,q);out.push(...a,...b,...c,...a,...c,...d);});
  return out;
}

/** Edges running through the wall depth at every corner of the opening outline. */
export function windowRevealEdges(w: LocalWindow): number[] {
  const p=w.polygon;if(!p||p.length<4)return [];
  const dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],len=Math.hypot(dx,dy);if(!len)return [];
  const contour=w.outline??[[-w.width/2,0],[w.width/2,0],[w.width/2,w.height],[-w.width/2,w.height]];
  const front:Pt=[(p[0][0]+p[1][0])/2,(p[0][1]+p[1][1])/2],back:Pt=[(p[2][0]+p[3][0])/2,(p[2][1]+p[3][1])/2];
  return contour.flatMap(([x,z])=>[front[0]+dx/len*x,front[1]+dy/len*x,w.z+z,back[0]+dx/len*x,back[1]+dy/len*x,w.z+z]);
}

/** Rear aperture contour remains valid even when the room perimeter is offset or segmented. */
export function windowRearEdges(w: LocalWindow): number[] {
  const p=w.polygon;if(!p||p.length<4)return [];
  const dx=p[2][0]-p[3][0],dy=p[2][1]-p[3][1],len=Math.hypot(dx,dy);if(!len)return [];
  const center:Pt=[(p[2][0]+p[3][0])/2,(p[2][1]+p[3][1])/2];
  const contour=w.outline??[[-w.width/2,0],[w.width/2,0],[w.width/2,w.height],[-w.width/2,w.height]];
  const at=([x,z]:Pt)=>[center[0]+dx/len*x,center[1]+dy/len*x,w.z+z];
  return contour.flatMap((q,i)=>[...at(q),...at(contour[(i+1)%contour.length])]);
}
