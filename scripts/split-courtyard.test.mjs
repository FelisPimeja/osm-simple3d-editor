import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {before,after,test} from 'node:test';
import {createServer,transformWithOxc} from 'vite';
import pc from 'polygon-clipping';
let vite,code,topology;
before(async()=>{
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 topology=await vite.ssrLoadModule('/src/edit/topology.ts');
 const main=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
 const section=(start,end)=>main.slice(main.indexOf(start),main.indexOf(end,main.indexOf(start)));
 code=(await transformWithOxc([
 section('function segDist2(', '/** Почему объект'),
 section('function copyTags(', '/**\n * Рассечь объём'),
 section('function splitFeatureIn(', '/**\n * «Рассечь» кольцом'),
 section('function splitMultipolygon(', 'type FreshNode ='),
 section('function splitRoot(', '/**'),
 ].join('\n'),'split.ts')).code;
});
after(async()=>vite.close());
for(const [y,bent,rounded,reverse] of [[5,false,false,false],[2,false,false,false],[3,false,false,false],[5,true,false,false],[5,false,true,true]]) test(`split courtyard y=${y}, bent=${bent}, rounded=${rounded}, reversed=${reverse}`,()=>{
 const outer=[[0,0],[10,0],[10,10],[0,10]], hole=[[3,3],[3,7],[7,7],[7,3]], other=[[1,8],[2,8],[2,9],[1,9]];
 if(rounded) hole.splice(0,hole.length,[3,4],[3.3,3.3],[4,3],[6,3],[6.7,3.3],[7,4],[7,7],[3,7]);
 if(reverse) hole.reverse();
 const holeIds=hole.map((_,i)=>20+i);
 const poly={outer,inners:[hole,other],outerIds:[1,2,3,4],innerIds:[holeIds,[9,10,11,12]]};
 const ways=[{id:100,role:'outer',nodes:[1,2,3,4,1]},{id:101,role:'inner',nodes:[...holeIds,holeIds[0]]},{id:102,role:'inner',nodes:[9,10,11,12,9]}];
 const members=ways.map(w=>({type:'way',ref:w.id,role:w.role}));
 const f={key:'relation/50',type:'relation',id:50,kind:'part',tags:{type:'multipolygon','building:part':'yes',height:'4'},polygons:[poly],ways};
 const group={key:'relation/60',relMembers:[{type:'relation',ref:50,role:'part'}]};
 const tracked=new Map([[f.key,{relMembers:members}]]);let edits;
 const ctx={polygonClipping:pc,nextNewId:-1,focus:group,entity:k=>k===f.key?f:group,isSolo:()=>false,isOutlineIn:()=>false,
 tr:s=>s,overpassLayer:{focusToLocal:p=>p,focusToLngLat:(x,y)=>[x,y]},
 session:{get:k=>tracked.get(k),has:k=>tracked.has(k),lineEntities:()=>[],track:x=>tracked.set(x.key,x),editMany:e=>{edits=e;}},
 ...topology, freshInserts:x=>x, topologyEdits:()=>[],liveFeatures:()=>[],groupMembersEdit:(g,members)=>({key:g.key,members}),
 select(){},setStatus(){},};
 vm.runInNewContext(code,ctx);
 const error=ctx.splitFeatureIn(f.key,{poly:0,ring:0,edge:3,p:[0,y]},{poly:0,ring:0,edge:1,p:[10,y]},bent?[[5,4]]:[],undefined);
 assert.equal(error,undefined);
 const kept=edits.find(e=>e.key===f.key), created=edits.find(e=>e.create?.type==='relation').create;
 const polygons=[kept.polygons[0],created.polygons[0]];
 const face=p=>[p.outer,...p.inners];
 assert.deepEqual(pc.xor(face(poly),...polygons.map(face)),[]);
 assert.deepEqual(pc.intersection(...polygons.map(face)),[]);
 assert.equal(polygons.reduce((n,p)=>n+p.inners.length,0),y===2?2:1);
 const lines=new Map(ways.map(w=>[w.id,w.nodes]));
 for(const e of edits){if(e.line)lines.set(Number(e.key.split('/')[1]),e.line.ids);if(e.create?.line)lines.set(Number(e.key.split('/')[1]),e.create.line.ids);}
 const edgeKey=(a,b)=>[a,b].sort((a,b)=>a-b).join(',');
 for(const [p,ms] of [[polygons[0],kept.members],[polygons[1],created.relMembers]]){
  const expected=[p.outerIds,...p.innerIds].flatMap((ids,r)=>ids.map((id,i)=>`${r?'inner':'outer'}:${edgeKey(id,ids[(i+1)%ids.length])}`)).sort();
  const actual=ms.flatMap(m=>lines.get(m.ref).slice(1).map((id,i)=>`${m.role}:${edgeKey(lines.get(m.ref)[i],id)}`)).sort();
  assert.equal(JSON.stringify(actual),JSON.stringify(expected));
 }
 assert.equal(f.polygons[0],poly,'source geometry not mutated');
});
