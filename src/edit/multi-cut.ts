import type {CutPoint} from './split-tool';
type Pt = [number, number];
/** Portions of a finite polyline inside an outer boundary. Courtyards are clipped by the split itself. */
export function polygonCutPaths(outer: Pt[], path: Pt[], poly = 0): {a: CutPoint; b: CutPoint; bends: Pt[]}[] {
  const inside = ([x,y]: Pt) => {
    let yes = false;
    for (let i=0,j=outer.length-1;i<outer.length;j=i++) {
      const a=outer[i],b=outer[j];
      if ((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) yes=!yes;
    }
    return yes;
  };
  const result: {a: CutPoint; b: CutPoint; bends: Pt[]}[] = [];
  let start: CutPoint | undefined, bends: Pt[] = [];
  for (let s=0;s+1<path.length;s++) {
    const a=path[s],b=path[s+1],dx=b[0]-a[0],dy=b[1]-a[1];
    const hits: {t:number; c:CutPoint}[] = [];
    for (let i=0;i<outer.length;i++) {
      const u=outer[i],v=outer[(i+1)%outer.length],ex=v[0]-u[0],ey=v[1]-u[1];
      const den=dx*ey-dy*ex;
      if (Math.abs(den)<1e-12) continue;
      const t=((u[0]-a[0])*ey-(u[1]-a[1])*ex)/den;
      const q=((u[0]-a[0])*dy-(u[1]-a[1])*dx)/den;
      if(t< -1e-8||t>1+1e-8||q< -1e-8||q>1+1e-8)continue;
      const vertex=q<1e-8?i:q>1-1e-8?(i+1)%outer.length:undefined;
      const p:Pt=vertex===undefined?[a[0]+t*dx,a[1]+t*dy]:outer[vertex];
      hits.push({t:Math.max(0,Math.min(1,t)),c:{poly,ring:0,edge:i,p,vertex}});
    }
    hits.sort((x,y)=>x.t-y.t);
    const unique=hits.filter((h,i)=>!i||h.t-hits[i-1].t>1e-8);
    const stops=[{t:0,c:unique.find(h=>h.t<1e-8)?.c},...unique.filter(h=>h.t>1e-8&&h.t<1-1e-8),{t:1,c:unique.find(h=>h.t>1-1e-8)?.c}];
    for(let i=0;i+1<stops.length;i++) {
      const lo=stops[i],hi=stops[i+1],t=(lo.t+hi.t)/2;
      if(!inside([a[0]+t*dx,a[1]+t*dy])){start=undefined;bends=[];continue;}
      if(!start&&lo.c){start=lo.c;bends=[];}
      if(start&&hi.c){
        if(Math.hypot(start.p[0]-hi.c.p[0],start.p[1]-hi.c.p[1])>.05||bends.length)result.push({a:start,b:hi.c,bends});
        start=undefined;bends=[];
      } else if(start&&hi.t===1)bends.push(b);
    }
  }
  return result;
}
