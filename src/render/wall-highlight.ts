type Pt=[number,number];
/** Shared miter offsets keep the raised selection faces joined at wall corners. */
export function wallHighlightOffsets(points:Pt[],closed:boolean,lift:number):Pt[]{
 const normal=(a:Pt,b:Pt):Pt=>{const dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy);return l?[-dy/l,dx/l]:[0,0];};
 return points.map((p,i)=>{
  const prev=i?points[i-1]:closed?points.at(-1)!:p,next=i+1<points.length?points[i+1]:closed?points[0]:p;
  let a=normal(prev,p),b=normal(p,next);
  if(!a[0]&&!a[1])a=b;if(!b[0]&&!b[1])b=a;
  const d=1+a[0]*b[0]+a[1]*b[1];
  if(d<1e-6)return [b[0]*lift,b[1]*lift];
  const x=(a[0]+b[0])*lift/d,y=(a[1]+b[1])*lift/d;
  const scale=Math.min(1,10*lift/(Math.hypot(x,y)||1));return [x*scale,y*scale];
 });
}
