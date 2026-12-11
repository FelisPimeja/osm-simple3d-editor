import { tr } from '../i18n';
import pc from 'polygon-clipping';
import { parseLevels, type IndoorFeature, type IndoorKind, type LonLat } from '../osm/model';
import type { ObjectEdit } from './session';
type Pt = [number,number];
export type WallPolygon = Pt[][];
export const solidWall = (f: IndoorFeature) => f.kind === 'wall' && f.tags.barrier !== 'fence' && !f.point && f.polygons.length > 0 && f.polygons.every(p=>p.outer.length>=3) && (!f.line || (f.tags.area === 'yes' && f.polygons.every(p => !!p.outerIds && p.outerIds.length >= 4 && p.outerIds[0] === p.outerIds.at(-1))));
const cross=(a:Pt,b:Pt)=>a[0]*b[1]-a[1]*b[0];
const sub=(a:Pt,b:Pt):Pt=>[a[0]-b[0],a[1]-b[1]];
const plus=(a:Pt,b:Pt,t=1):Pt=>[a[0]+b[0]*t,a[1]+b[1]*t];
const dot=(a:Pt,b:Pt)=>a[0]*b[0]+a[1]*b[1];
export function wallLocalPolygons(f: IndoorFeature,local:(p:LonLat)=>Pt):WallPolygon[] {
 return f.polygons.map(p=>[p.outer,...p.inners].map(r=>{
  const q=r.map(local);if (q.length>1&&Math.hypot(...sub(q[0],q.at(-1)!))<1e-6) q.pop();return [...q,q[0]];
 }));
}
const insideRing=(p:Pt,r:Pt[])=>{
 let yes=false;
 for(let i=0,j=r.length-1;i<r.length;j=i++){
  const a=r[i],b=r[j];
  if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) yes=!yes;
 }return yes;
};
const inside=(p:Pt,polys:WallPolygon[])=>polys.some(poly=>insideRing(p,poly[0])&&!poly.slice(1).some(r=>insideRing(p,r)));
/** Насколько вырез выходит наружу за лицевую грань, м: неровности грани (узлы фасада в стороне на мм–см). */
const SLIVER_REACH=0.08;
/** Излом лицевой грани в пределах проёма, который ещё считается прямой гранью, м. */
const FACE_BEND=0.06;
/** Почти прямой угол грани (синус поворота): такая вершина не делит грань — фасад длиной в десятки метров
 * с узлом в паре сантиметров от прямой (до 2°). */
const FACE_STRAIGHT=0.035;
/** Куски стены меньше этого после выреза — обрезки неровной грани, м². */
const MIN_PIECE_AREA=0.02;
const ringArea=(r:Pt[])=>{let a=0;for(let i=0;i+1<r.length;i++)a+=cross(r[i],r[i+1]);return Math.abs(a/2);};
/** The jambs follow the normal of the clicked face, including tapered walls. */
/**
 * Notch for a door on a solid wall face. door — the door's own point when it is not exactly on the face (a facade
 * node a few centimetres off a slightly bent face): the opening is centred on it and the door does not move.
 * The front corners are the wall's own corners at the jambs, so the connector shares them.
 */
export function cutSolidWall(polys:WallPolygon[],at:Pt,face:[Pt,Pt],width:number,door?:Pt) {
 if(!Number.isFinite(width)||width<=0) throw new Error(tr('Ширина двери должна быть положительным числом.'));
 const v=sub(face[1],face[0]),length=Math.hypot(...v);
 if(length<1e-6) throw new Error(tr('Грань стены имеет нулевую длину.'));
 const tangent:Pt=[v[0]/length,v[1]/length];
 const t=dot(sub(at,face[0]),tangent);
 if(t<width/2+0.005||t>length-width/2-0.005){
  // A rounded wall may have many short faces. Accept a cut across gentle bends
  // only when the actual front boundary covers its entire width near this plane.
  const lo=t-width/2-.005,hi=t+width/2+.005,spans:[number,number][]=[];
  for(const poly of polys)for(const ring of poly)for(let i=0;i+1<ring.length;i++){
   const a=sub(ring[i],face[0]),b=sub(ring[i+1],face[0]),d=sub(b,a),len=Math.hypot(...d);
   if(!len||Math.abs(dot(d,tangent))/len<Math.cos(Math.PI/12))continue;
   const x=dot(a,tangent),y=dot(b,tangent);if(Math.abs(y-x)<1e-8)continue;
   const left=Math.max(lo,Math.min(x,y)),right=Math.min(hi,Math.max(x,y));if(right<=left)continue;
   const depth=(s:number)=>cross(plus(a,d,(s-x)/(y-x)),tangent);
   if(Math.max(Math.abs(depth(left)),Math.abs(depth(right)))>FACE_BEND)continue;
   spans.push([left,right]);
  }
  let covered=lo;for(const [a,b] of spans.sort((a,b)=>a[0]-b[0])){if(a>covered+1e-6)break;covered=Math.max(covered,b);}
  if(covered<hi-1e-6)throw new Error(tr('Для проёма не хватает места на выбранной грани стены.'));
 }
 // Match the centimetre-tolerant straight face recovered from rounded OSM nodes.
 polys=polys.map(poly=>poly.map(r=>r.map(p=>{
  const along=dot(sub(p,face[0]),tangent),distance=Math.abs(cross(sub(p,face[0]),tangent));
  return along>=-1e-6&&along<=length+1e-6&&distance<0.01?plus(face[0],tangent,along):p;
 })));
 const onFace=plus(face[0],tangent,t);
 const center=door&&Math.hypot(...sub(door,onFace))<=FACE_BEND?door:onFace;
 const a=plus(center,tangent,-width/2),b=plus(center,tangent,width/2);
 let normal:Pt=[-tangent[1],tangent[0]];
 const probe=(n:Pt)=>[0.005,0.03,FACE_BEND+0.02].some(d=>inside(plus(onFace,n,d),polys));
 if(!probe(normal)) normal=[-normal[0],-normal[1]];
 if(!probe(normal)) throw new Error(tr('Дверь не находится на грани полигональной стены.'));
 /** Through the wall along the normal from just outside the front: where the ray leaves the wall, from p. */
 // По объединению: у соприкасающихся стен (примыкание у края широкого проёма) общая граница — не выход из стены,
 // иначе задняя кромка выреза шла наискось и за дверью оставался клин
 const solid=pc.union(polys);
 const reach=(p:Pt)=>{
  const from=plus(p,normal,-SLIVER_REACH),hits:number[]=[];
  for(const poly of solid) for(const r of poly) for(let i=0;i+1<r.length;i++){
   const d=sub(r[i+1],r[i]),den=cross(normal,d);
   if(Math.abs(den)<1e-9) continue;
   const t=cross(sub(r[i],from),d)/den,u=cross(sub(r[i],from),normal)/den;
   if(t>1e-4&&u>=-1e-7&&u<=1+1e-7) hits.push(t);
  }
  // A ray through a vertex crosses both of its edges: one crossing
  hits.sort((x,y)=>x-y);
  const uniq=hits.filter((h,i)=>i===0||h-hits[i-1]>1e-6);
  const exit=inside(from,solid)?uniq[0]:uniq[1];
  if(exit===undefined||exit-SLIVER_REACH<=0.001) throw new Error(tr('Не удалось найти противоположную грань стены.'));
  return exit-SLIVER_REACH;
 };
 const da=reach(a),db=reach(b),backA=plus(a,normal,da),backB=plus(b,normal,db);
 // Extend through the boundary to avoid slivers: a millimetre at the back, a few centimetres at the front, where
 // the face is often not quite straight (a facade node a few millimetres off the wall face left a triangle behind).
 const cutter=[[plus(a,normal,-SLIVER_REACH),plus(b,normal,-SLIVER_REACH),plus(b,normal,db+0.001),plus(a,normal,da+0.001),plus(a,normal,-SLIVER_REACH)]];
 const pieces=pc.difference(polys,cutter).filter(poly=>ringArea(poly[0])>=MIN_PIECE_AREA);
 if(!pieces.length) throw new Error(tr('Проём удаляет стену целиком — уменьшите ширину двери.'));
 // Front corners: the wall corner on each jamb line next to the front (the face may run a few cm off the line)
 const corner=(p:Pt):Pt=>{
  let best:Pt|undefined,bd=Infinity;
  for(const poly of pieces) for(const r of poly) for(const q of r as Pt[]){
   const off=sub(q,p),across=Math.abs(dot(off,tangent)),depth=dot(off,normal);
   if(across<0.002&&depth>=-SLIVER_REACH-0.001&&depth<=FACE_BEND+0.02&&Math.abs(depth)<bd){bd=Math.abs(depth);best=q;}
  }
  return best??p;
 };
 const fa=corner(a),fb=corner(b);
 const gap=[fa,fb,backB,backA,fa];
 return {pieces,gap,front:[fa,center,fb] as [Pt,Pt,Pt],normal};
}

export interface SolidDoorBinding { connector:IndoorFeature; walls:IndoorFeature[]; gap:Pt[]; face:[Pt,Pt]; jambLines:IndoorFeature[] }
/** Unglued wall ends count as jambs when they touch the connector's end and stand this close to the door, m. */
const JAMB_SNAP=0.1,JAMB_REACH=1;
/** Боковина проёма почти поперёк перемычки (косинус угла): задний угол, прилипший к узлу помещения в паре см, клонит её на ~1–2°. */
const JAMB_SQUARE=0.05;
/** Recover the connection using shared OSM nodes, without private tags or session-only metadata. */
/** Индексы объектов этажа (один раз на массив): дверей сотни, объектов тысячи — без них перебор на каждую дверь. */
const doorIndexes=new WeakMap<IndoorFeature[],{byNode:Map<number,IndoorFeature[]>;solid:IndoorFeature[]}>();
export function doorIndex(all:IndoorFeature[]){
 let x=doorIndexes.get(all);
 if(!x){
  const byNode=new Map<number,IndoorFeature[]>();
  for(const f of all) if(f.kind==='wall'&&f.line&&!solidWall(f)&&f.polygons.length===1)
   for(const id of new Set(f.polygons[0].outerIds??[])) (byNode.get(id)??byNode.set(id,[]).get(id)!).push(f);
  doorIndexes.set(all,x={byNode,solid:all.filter(solidWall)});
 }
 return x;
}
export function findSolidDoorBinding(all:IndoorFeature[],door:IndoorFeature,local:(p:LonLat)=>Pt):SolidDoorBinding|undefined {
 if(!door.point) return;
 const id=Number(door.key.split('/')[1]),doorAt=local(door.point);
 const index=doorIndex(all);
 const connectors=(index.byNode.get(id)??[]).filter(f=>f.levels.some(l=>door.levels.includes(l)));
 for(const connector of connectors){
  if(connector.polygons.length!==1) continue;
  const p=connector.polygons[0],ids=p.outerIds;
  if(!ids||ids.length<3||ids.indexOf(id)<=0||ids.indexOf(id)>=ids.length-1) continue;
  const a=local(p.outer[0]),b=local(p.outer.at(-1)!),v=sub(b,a),len=Math.hypot(...v);
  if(len<0.01) continue;
  const tangent:Pt=[v[0]/len,v[1]/len];
  // Cutting across a gentle bend changes the line joining the two front
  // corners. The jambs still follow the original face normal, not this chord.
  const squareTolerance=Math.min(Math.sin(Math.PI/12),JAMB_SQUARE+2*FACE_BEND/len);
  const sides=(node:number,at:Pt)=>index.solid.filter(f=>f.levels.some(l=>door.levels.includes(l))).flatMap(f=>f.polygons.flatMap(poly=>[poly.outer,...poly.inners].flatMap((ring,ri)=>{
   const rids=ri?poly.innerIds?.[ri-1]:poly.outerIds;if(!rids) return [];
   const count=f.line?ring.length-1:ring.length;
   const out:{f:IndoorFeature;front:Pt;back:Pt;direction:Pt;length:number}[]=[];
   for(let i=0;i<count;i++){
    const front=local(ring[i]);
    if(rids[i]!==node&&(Math.hypot(...sub(front,at))>JAMB_SNAP||Math.hypot(...sub(front,doorAt))>JAMB_REACH)) continue;
    for(const j of [(i+count-1)%count,(i+1)%count]){
     const back=local(ring[j]),d=sub(back,front),length=Math.hypot(...d);
     if(length>0.005&&Math.abs(dot(d,tangent))/length<squareTolerance) out.push({f,front,back,direction:[d[0]/length,d[1]/length],length});
    }
   }
   return out;
  })));
  for(const sa of sides(ids[0],a).sort((x,y)=>x.length-y.length)){
   const sb=sides(ids.at(-1)!,b).find(s=>dot(s.direction,sa.direction)>0.995);
   if(!sb) continue;
   // Separate ways redrawing a jamb would be left standing when the jamb moves or the opening closes.
   const onJamb=(f:IndoorFeature,s:{front:Pt;back:Pt})=>{
    const q=f.polygons[0]?.outer.map(local);
    return q?.length===2&&q.every(p=>[s.front,s.back].some(e=>Math.hypot(...sub(p,e))<0.01))&&Math.hypot(...sub(q[0],q[1]))>0.005;
   };
   const jambLines=all.filter(f=>f!==connector&&f.kind==='wall'&&f.line&&f.polygons.length===1&&f.levels.every(l=>door.levels.includes(l))&&(onJamb(f,sa)||onJamb(f,sb)));
   return {connector,walls:[...new Map([sa.f,sb.f].map(f=>[f.key,f])).values()],gap:[sa.front,sb.front,sb.back,sa.back,sa.front],face:[sa.front,sb.front],jambLines};
  }
 }
}
/** Restore all window gaps together: each connected group of walls is unioned only once.
 * Door gaps are left intact; this changes render geometry only. */
export function restoreWindowWalls(all:IndoorFeature[],bindings:SolidDoorBinding[],local:(p:LonLat)=>Pt,world:(p:Pt)=>LonLat):IndoorFeature[]{
 const groups:{walls:Map<string,IndoorFeature>;gaps:WallPolygon[]}[]=[];
 const removed=new Set<string>();
 for(const b of bindings){
  removed.add(b.connector.key);for(const j of b.jambLines)removed.add(j.key);
  const touching=groups.filter(g=>b.walls.some(w=>g.walls.has(w.key)));
  const group=touching[0]??{walls:new Map<string,IndoorFeature>(),gaps:[]};
  if(!touching.length)groups.push(group);
  for(const other of touching.slice(1)){
   for(const [k,w] of other.walls)group.walls.set(k,w);
   group.gaps.push(...other.gaps);groups.splice(groups.indexOf(other),1);
  }
  for(const w of b.walls)group.walls.set(w.key,w);
  group.gaps.push([b.gap]);
 }
 const replacements=new Map<string,IndoorFeature>();
 for(const g of groups){
  const walls=[...g.walls.values()],keeper=walls[0];
  const restored=pc.union(walls.flatMap(w=>wallLocalPolygons(w,local)),...g.gaps.map(gap=>[gap]));
  replacements.set(keeper.key,{...keeper,polygons:restored.map(p=>({outer:p[0].slice(0,-1).map(world),inners:p.slice(1).map(r=>r.slice(0,-1).map(world))}))});
  for(const w of walls.slice(1))removed.add(w.key);
 }
 return all.filter(f=>!removed.has(f.key)).map(f=>replacements.get(f.key)??f);
}

export function restoreSolidDoor(binding:SolidDoorBinding,local:(p:LonLat)=>Pt):WallPolygon[] {
 const polys=binding.walls.flatMap(f=>wallLocalPolygons(f,local));
 return pc.union(polys,[binding.gap]);
}

/** Дверь ближе этого к грани полигональной стены, м, — на грани (с запасом на изломы фасада, см. FACE_BEND). */
export const DOOR_ON_FACE=0.07;
export function nearestSolidFace(polys:WallPolygon[],at:Pt,maxDistance=0.4):{face:[Pt,Pt];at:Pt;distance:number}|undefined {
 let best:{face:[Pt,Pt];at:Pt;distance:number}|undefined;
 for(const poly of polys) for(const raw of poly){
  let ring=raw.slice(0,-1);
  for(let again=true;again&&ring.length>3;){again=false;for(let i=0;i<ring.length;i++){
   const a=ring[(i+ring.length-1)%ring.length],b=ring[i],c=ring[(i+1)%ring.length],d=sub(c,a),l=Math.hypot(...d);
   const u=sub(b,a),w=sub(c,b),lu=Math.hypot(...u),lw=Math.hypot(...w);
   const straight=lu>1e-8&&lw>1e-8&&Math.abs(cross(u,w))/(lu*lw)<FACE_STRAIGHT&&dot(u,w)>0;
   const off=l>1e-8?Math.abs(cross(sub(b,a),d))/l:Infinity;
   if(off<0.01||straight&&off<FACE_BEND){ring=ring.filter((_,j)=>j!==i);again=true;break;}
  }}
  for(let i=0;i<ring.length;i++){
   const a=ring[i],b=ring[(i+1)%ring.length],d=sub(b,a),l2=dot(d,d);
   if(l2<1e-10)continue;
   const t=Math.max(0,Math.min(1,dot(sub(at,a),d)/l2)),p=plus(a,d,t),distance=Math.hypot(...sub(at,p));
   if(distance<=maxDistance&&(!best||distance<best.distance))best={face:[a,b],at:p,distance};
  }
 }
 return best;
}

export function normalizeSolidDoorEdits(edits:ObjectEdit[]):ObjectEdit[]{
  const out=new Map<string,ObjectEdit>();
  for(const e of edits){
    const prev=out.get(e.key);
    if(prev?.create){
      if(e.delete){out.delete(e.key);continue;}
      out.set(e.key,{key:e.key,create:{...prev.create,...(e.tags?{tags:e.tags}:{}),...(e.polygons?{polygons:e.polygons}:{}),...(e.line?{line:e.line}:{}),...(e.members?{relMembers:e.members}:{})}});
    }else out.set(e.key,{...prev,...e});
  }
  return [...out.values()];
}
export function projectedOpeningIndoor(all:IndoorFeature[],edits:ObjectEdit[]):IndoorFeature[]{
  const state=new Map(all.map(f=>[f.key,f]));
  for(const e of normalizeSolidDoorEdits(edits)){
    if(e.delete){state.delete(e.key);continue;}
    const old=state.get(e.key),data=e.create??e;
    const tags=data.tags??old?.tags??{};
    if(!tags.indoor&&!tags.door&&!tags.entrance&&!tags.window){state.delete(e.key);continue;}
    const line=data.line,polygons=line?[{outer:line.coords,outerIds:line.ids,inners:[]}]:data.polygons??old?.polygons??[];
    const point=e.key.startsWith('node/')?polygons[0]?.outer[0]??old?.point:undefined;
    state.set(e.key,{key:e.key,tags,kind:point?'poi':(tags.indoor as IndoorKind)??old?.kind??'wall',line:!!line||old?.line,polygons,point,levels:(()=>{const levels=[...new Set([...parseLevels(tags.level),...parseLevels(tags.repeat_on)])];return levels.length?levels:[0];})()});
  }
  return [...state.values()];
}

/**
 * Убрать «шипы»: вершины, где контур разворачивается назад вдоль той же линии (нулевая ширина) — остаются после
 * объединения помещения с проёмом, когда стороны совпадают с точностью до миллиметров.
 */
export function dropSpikes(polys:WallPolygon[]):WallPolygon[]{
 return polys.map(poly=>poly.map(raw=>{
  let r=raw.slice(0,-1);
  for(let again=true;again&&r.length>3;){again=false;for(let i=0;i<r.length;i++){
   const a=r[(i+r.length-1)%r.length],b=r[i],c=r[(i+1)%r.length],u=sub(b,a),w=sub(c,b),lu=Math.hypot(...u),lw=Math.hypot(...w);
   if(lu<1e-6||lw<1e-6||dot(u,w)<0&&Math.abs(cross(u,w))/(lu*lw)<0.02){r=r.filter((_,j)=>j!==i);again=true;break;}
  }}
  return [...r,r[0]];
 }));
}
/** Задняя сторона помещения в стольких метрах от тыла проёма — та же линия (узлы OSM округлены, стороны изломаны). */
const ROOM_BACK_SNAP=0.005;
/** Extend only the room behind the opening; its front edge shares the actual door node. */
export function roomDoorway(polys:WallPolygon[],gap:Pt[],door:Pt):WallPolygon[]|undefined {
 const back:Pt=[(gap[2][0]+gap[3][0])/2,(gap[2][1]+gap[3][1])/2];
 const direction=sub(back,door),length=Math.hypot(...direction);if(length<1e-6)return;
 const probe=plus(back,direction,0.01/length);
 if(!inside(probe,polys)||inside(door,polys))return;
 // Snap the room's almost coincident rear boundary before the boolean union.
 // Otherwise independently rounded coordinates leave two disconnected polygons.
 const a=gap[3],v=sub(gap[2],a),l2=dot(v,v),l=Math.sqrt(l2);
 if(l<1e-6)return;
 const aligned=polys.map(poly=>poly.map(r=>r.map(p=>{
  const distance=cross(v,sub(p,a))/l;
  if(Math.abs(distance)>ROOM_BACK_SNAP)return p;
  return plus(a,v,dot(sub(p,a),v)/l2);
 })));
 const merged=dropSpikes(pc.union(aligned,[gap]) as WallPolygon[]);
 if(merged.length!==polys.length||!pc.difference(merged,aligned).length)return;
 // polygon-clipping removes collinear vertices. Reinsert the door into the front edge.
 for(const poly of merged)for(const ring of poly)for(let i=0;i+1<ring.length;i++){
  const a=ring[i],b=ring[i+1],v=sub(b,a),l2=dot(v,v),t=l2?dot(sub(door,a),v)/l2:-1;
  if(t>1e-6&&t<1-1e-6&&Math.abs(cross(sub(door,a),v))/Math.sqrt(l2)<FACE_BEND){ring.splice(i+1,0,door);break;}
 }
 return merged;
}
