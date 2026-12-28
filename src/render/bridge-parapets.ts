export type ParapetPoint = [number, number, number];
export interface ParapetCover { ring: number[][]; heightAt(x: number, y: number): number; heightTolerance?: number }
/** Части ограждения вне соседних полотен на той же отметке. Край соседнего
 * полотна не считается внутренностью: внешние совпадающие ограждения сохраняются. */
export function exposedParapet(a: ParapetPoint, b: ParapetPoint, covers: ParapetCover[]): [ParapetPoint, ParapetPoint][] {
  const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2],cuts:[number,number][]=[];
  for(const {ring,heightAt,heightTolerance = .15} of covers){
    let area=0;
    for(let i=0;i<ring.length;i++){const p=ring[i],q=ring[(i+1)%ring.length];area+=p[0]*q[1]-q[0]*p[1];}
    if(Math.abs(area)<1e-10)continue;
    const sign=Math.sign(area);let lo=0,hi=1;
    for(let i=0;i<ring.length;i++){
      const p=ring[i],q=ring[(i+1)%ring.length],ex=q[0]-p[0],ey=q[1]-p[1];
      const v=sign*(ex*(a[1]-p[1])-ey*(a[0]-p[0]))-Math.hypot(ex,ey)*1e-5;
      const slope=sign*(ex*dy-ey*dx);
      if(Math.abs(slope)<1e-12){if(v<0){hi=-1;break;}}
      else if(slope>0)lo=Math.max(lo,-v/slope);else hi=Math.min(hi,-v/slope);
    }
    if(hi<=lo)continue;
    // Интерполируем разницу отметок на участке внутри ленты.
    const delta=(t:number)=>a[2]+dz*t-heightAt(a[0]+dx*t,a[1]+dy*t);
    const z0=delta(lo),z1=delta(hi),s=(z1-z0)/(hi-lo);
    if(Math.abs(s)<1e-10){if(Math.abs(z0)>heightTolerance)continue;}
    else{const t0=lo+(-heightTolerance-z0)/s,t1=lo+(heightTolerance-z0)/s;lo=Math.max(lo,Math.min(t0,t1));hi=Math.min(hi,Math.max(t0,t1));}
    if(hi>lo)cuts.push([lo,hi]);
  }
  cuts.sort((x,y)=>x[0]-y[0]);
  const out:[ParapetPoint,ParapetPoint][]=[],at=(t:number):ParapetPoint=>[a[0]+dx*t,a[1]+dy*t,a[2]+dz*t];
  const emit=(lo:number,hi:number)=>{if((hi-lo)*Math.hypot(dx,dy)>1e-4)out.push([at(lo),at(hi)]);};
  let t=0;for(const [lo,hi]of cuts){emit(t,lo);t=Math.max(t,hi);}emit(t,1);
  return out;
}
