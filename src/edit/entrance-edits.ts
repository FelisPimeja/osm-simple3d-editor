import type {Feature3D,Entrance} from '../osm/model';

/** Убирает проёмы вне выбранной даты из геометрии, сохраняя исходные теги узлов. */
export function visibleOpenings(feature: Feature3D, visible: (opening: Entrance) => boolean): Feature3D {
  const entrances = feature.entrances?.filter(visible);
  const windows = feature.windows?.filter(visible);
  if (entrances?.length === feature.entrances?.length && windows?.length === feature.windows?.length) return feature;
  return { ...feature, entrances, windows };
}
/** Как facadeEntranceOf в osm/model (модуль без импортов — его грузят тесты в node): въезд на парковку и indoor=door на стене — тоже вход. */
const entranceOf=(t?:Record<string,string>)=>t?.entrance??(t?.amenity==='parking_entrance'?'garage':t?.indoor==='door'?'yes':undefined);
/** Как isWallWindow в osm/model: окно в стене — window=*, кроме no и skylight, и не вход (window=yes на входе — дверь со стеклом). */
const isWallWindow=(t?:Record<string,string>)=>!!t?.window&&t.window!=='no'&&t.window!=='skylight'&&!entranceOf(t);
/** Session objects need not carry entrance metadata; retain the loaded node tags. */
export function withEntranceTags(f:Feature3D, nodeTags:Map<number,Record<string,string>>, data:Map<number,Record<string,string>>, fallback:Entrance[]=f.entrances??[],extraWindows:Entrance[]=[]):Feature3D {
 const onFacade=(at:[number,number],tolerance=.15)=>f.polygons.some(p=>[p.outer,...p.inners].some(r=>r.some((a,i)=>{
  const b=r[(i+1)%r.length],kx=111320*Math.cos(at[1]*Math.PI/180),ky=111320;
  const ax=(a[0]-at[0])*kx,ay=(a[1]-at[1])*ky,dx=(b[0]-a[0])*kx,dy=(b[1]-a[1])*ky;
  const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(ax+t*dx,ay+t*dy)<tolerance;
 })));
 const source=new Map(fallback.map(e=>[e.id,e.tags]));
 const out=new Map<number,Record<string,string>>();
 for(const p of f.polygons)for(const id of [...p.outerIds??[],...(p.innerIds??[]).flat()]){
  const tags=nodeTags.get(id)??data.get(id)??(id<0?undefined:source.get(id));
  if(tags&&entranceOf(tags))out.set(id,tags);
 }
 // Входы на стене (не узлы контура) — по точке; теги — с правками
 // Новый узел (id < 0), которого в сессии уже нет (вход отменили), — не вход: иначе его ниша оставалась бы в стене
 const wall=fallback.filter(e=>e.at&&!out.has(e.id)).flatMap(e=>{const tags=nodeTags.get(e.id)??data.get(e.id)??(e.id<0?undefined:e.tags);return tags&&entranceOf(tags)?[{...e,tags}]:[];});
 // Окна по тегам (window=* на узлах контура) — тоже с правками сессии: форма, размеры, снятые и новые окна
 const winSource=new Map((f.windows??[]).map(e=>[e.id,e.tags]));
 const wins=new Map<number,Record<string,string>>();
 for(const p of f.polygons)for(const id of [...p.outerIds??[],...(p.innerIds??[]).flat()]){
  const tags=nodeTags.get(id)??winSource.get(id);
  if(tags&&isWallWindow(tags))wins.set(id,tags);
 }
 const candidates=new Map((f.windows??[]).filter(w=>w.at).map(w=>[w.id,{...w,tags:nodeTags.get(w.id)??w.tags}]));
 for(const w of extraWindows)candidates.set(w.id,{...w,tags:nodeTags.get(w.id)??w.tags});
 const located=[...candidates.values()].filter(w=>w.at&&isWallWindow(w.tags)&&!wins.has(w.id)&&onFacade(w.at));
 const wasW=f.windows??[];
 const sameW=wasW.length===wins.size+located.length&&wasW.every(e=>wins.get(e.id)===e.tags||located.some(w=>w.id===e.id&&w.tags===e.tags&&w.at===e.at));
 const was=f.entrances??[];
 const sameE=was.length===out.size+wall.length&&was.every(e=>e.at?wall.some(w=>w.id===e.id&&w.tags===e.tags):out.get(e.id)===e.tags);
 if(sameE&&sameW)return f;
 const all=[...[...out].map(([id,tags])=>({id,tags})),...wall];
 const windows=[...[...wins].map(([id,tags])=>({id,tags})),...located];
 return {...f,entrances:all.length?all:undefined,windows:windows.length?windows:undefined};
}
