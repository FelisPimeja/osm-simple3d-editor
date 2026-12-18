import polygonClipping, { type MultiPolygon } from 'polygon-clipping';
import type { IndoorFeature, LonLat } from '../osm/model';
/** Closed walls tagged area=yes have a filled cap and are polygonal for union purposes. */
export const isClosedIndoorWall = (f: IndoorFeature) => f.kind === 'wall' && !!f.line && f.polygons.length === 1
  && f.tags.area === 'yes' && f.tags.barrier !== 'fence'
  && !!f.polygons[0].outerIds && f.polygons[0].outerIds.length >= 4
  && f.polygons[0].outerIds[0] === f.polygons[0].outerIds.at(-1);
export const isIndoorUnionPolygon = (f: IndoorFeature) => (!f.line || isClosedIndoorWall(f)) && !f.point && !f.escalator && !f.escalatorArea && !f.key.endsWith('#poi')
  && ['room', 'area', 'corridor', 'level', 'wall'].includes(f.kind);
export function indoorUnionSignature(f: IndoorFeature): string {
  const keys = ['indoor', 'room', 'level', 'repeat_on', ...(f.kind === 'wall' ? ['height', 'min_height', 'min_level', 'area', 'barrier', 'fence_type'] : [])];
  return JSON.stringify(keys.map(k => f.tags[k] ?? ''));
}

/** Preserve a line wall's closed node list in the edit session and upload payload. */
export function indoorUnionGeometry(keep: IndoorFeature, ring: {p: LonLat; id: number}[]) {
  const nodes = keep.line ? [...ring, ring[0]] : ring;
  const outer = nodes.map(q => q.p), outerIds = nodes.map(q => q.id);
  return { polygons: [{ outer, outerIds, inners: [], innerIds: [] }],
    ...(keep.line ? { line: { ids: outerIds, coords: outer } } : {}) };
}

/** Keep the largest original way as the outer member; move its tags onto a new relation. */
export function indoorUnionHoleEdits(keep: IndoorFeature, tags: Record<string,string>, rings: {p: LonLat; id: number}[][], nextId: () => number) {
  const polygons = [{ outer: rings[0].map(n=>n.p), outerIds: rings[0].map(n=>n.id),
    inners: rings.slice(1).map(r=>r.map(n=>n.p)), innerIds: rings.slice(1).map(r=>r.map(n=>n.id)) }];
  const members = [{type:'way' as const,ref:Number(keep.key.split('/')[1]),role:'outer'}];
  const closed = (r: typeof rings[number]) => ({ids:[...r.map(n=>n.id),r[0].id],coords:[...r.map(n=>n.p),r[0].p]});
  const edits: import('./session').ObjectEdit[] = [{key:keep.key,tags:{},polygons:[],line:closed(rings[0])}];
  for (const r of rings.slice(1)) {
    const id=nextId(),key=`way/${id}`;
    edits.push({key,create:{key,version:0,tags:{},line:closed(r)}});
    members.push({type:'way',ref:id,role:'inner'});
  }
  const key=`relation/${nextId()}`;
  const relationTags={...tags,type:'multipolygon'};
  edits.push({key,create:{key,version:0,tags:relationTags,polygons,relMembers:members}});
  return {key,edits,feature:{...keep,key,line:false,polygons,tags:relationTags}};
}

/** Floor Split edits occupied polygons, including closed line walls, rather than the void below them. */
export const isIndoorCutPolygon = (f: IndoorFeature) => isIndoorUnionPolygon(f) && f.kind !== 'level';


/** Each selected object may already contain detached parts. All selected inputs
 * must connect through at least one shared side; untouched parts stay attached
 * to their original object's identity in this connectivity graph. */
export function connectedIndoorUnion(inputs: MultiPolygon[]): boolean {
  if(!inputs.length)return false;
  const normalized=inputs.map(p=>polygonClipping.union(p));
  const seen=new Set([0]);
  for(let changed=true;changed;){
    changed=false;
    for(let i=0;i<normalized.length;i++)if(!seen.has(i)){
      for(const j of seen)if(polygonClipping.union(normalized[i],normalized[j]).length<normalized[i].length+normalized[j].length){seen.add(i);changed=true;break;}
    }
  }
  return seen.size===inputs.length;
}

/** Serialize every remaining component and its holes into a single relation.
 * A retained way remains the first outer member, preserving its OSM history. */
export function indoorUnionMultiEdits(keep:IndoorFeature,tags:Record<string,string>,parts:{p:LonLat;id:number}[][][],nextId:()=>number){
  const edits:import('./session').ObjectEdit[]=[],members:{type:'way';ref:number;role:string}[]=[];
  const reuse=keep.key.startsWith('way/');
  const polygons=parts.map((rings,pi)=>{
    rings.forEach((r,ri)=>{
      const retained=reuse&&pi===0&&ri===0,key=retained?keep.key:`way/${nextId()}`;
      const line={ids:[...r.map(n=>n.id),r[0].id],coords:[...r.map(n=>n.p),r[0].p]};
      edits.push(retained?{key,tags:{},polygons:[],line}:{key,create:{key,version:0,tags:{},line}});
      members.push({type:'way',ref:Number(key.split('/')[1]),role:ri?'inner':'outer'});
    });
    return {outer:rings[0].map(n=>n.p),outerIds:rings[0].map(n=>n.id),inners:rings.slice(1).map(r=>r.map(n=>n.p)),innerIds:rings.slice(1).map(r=>r.map(n=>n.id))};
  });
  const key=`relation/${nextId()}`,relationTags={...tags,type:'multipolygon'};
  edits.push({key,create:{key,version:0,tags:relationTags,polygons,relMembers:members}});
  return {key,edits,feature:{...keep,key,line:false,polygons,tags:relationTags}};
}

/** Node shared boundaries before clipping: a lon/lat round trip must not turn
 * one common side into two almost coincident segments. Only numerical noise
 * (one micrometre in scene coordinates) is reconciled, never real gaps. */
export function prepareIndoorUnion(inputs: MultiPolygon[], tolerance = 1e-6): MultiPolygon[] {
  type Pt=[number,number];
  const vertices:Pt[]=[];
  const canonical=(p:Pt):Pt=>{
    const found=vertices.find(q=>Math.hypot(q[0]-p[0],q[1]-p[1])<=tolerance);
    if(found)return found;
    const q:Pt=[...p];vertices.push(q);return q;
  };
  const shapes=inputs.map(shape=>shape.map(poly=>poly.map(ring=>ring.map(p=>canonical(p as Pt)))));
  return shapes.map(shape=>shape.map(poly=>poly.map(ring=>{
    const out:Pt[]=[];
    for(let i=0;i+1<ring.length;i++){
      const a=ring[i],b=ring[i+1],dx=b[0]-a[0],dy=b[1]-a[1],l2=dx*dx+dy*dy;
      if(l2<1e-20)continue;
      const middle=vertices.flatMap(p=>{
        if(p===a||p===b)return [];
        const t=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l2;
        return t>0&&t<1&&Math.abs((p[0]-a[0])*dy-(p[1]-a[1])*dx)/Math.sqrt(l2)<=tolerance?[{p,t}]:[];
      }).sort((a,b)=>a.t-b.t);
      out.push(a,...middle.map(q=>q.p));
    }
    if(out.length)out.push(out[0]);
    return out;
  })));
}
