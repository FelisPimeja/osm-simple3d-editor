import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, buildRoadMesh;
before(async()=>{
  vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
  ({buildRoadMesh}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));
});
after(async()=>{await vite?.close();});
const way=(id,coords,tags={})=>({id,coords,nodes:coords.map((_,i)=>id*100+i),tags:{highway:'footway',bridge:'yes',layer:'1',...tags}});
const bridge=()=>way(1,[[-60,0],[-20,0],[20,0],[60,0]]);
const rect=(x0,y0,x1,y1)=>[[x0,y0],[x1,y0],[x1,y1],[x0,y1]];
const obstacle=(extra={})=>({rings:[rect(-25,-5,25,5)],min:8,top:9,roof:true,layer:2,...extra});
function profile(obstacles=[],ways=[bridge()]) {
  const mesh=buildRoadMesh(ways,p=>p,obstacles,false,undefined,[],0,true);
  const lines=mesh.debug.lines, points=[];
  for(let i=0;i<lines.length;i+=10)if(lines[i+6]===0)points.push([lines[i],lines[i+2]],[lines[i+3],lines[i+5]]);
  return points;
}
const middle=ps=>ps.filter(([x])=>Math.abs(x)<20).map(p=>p[1]);
test('bridge passes below a higher-layer roof with pedestrian headroom',()=>{
  const zs=middle(profile([obstacle()]));
  assert.ok(zs.length);assert.ok(Math.max(...zs)<=5.5+.01,JSON.stringify(zs));
});
test('a lower-layer building forces the bridge above its top',()=>{
  const zs=middle(profile([obstacle({roof:false,min:0,top:8,layer:0})]));
  assert.ok(Math.max(...zs)>=10,JSON.stringify(zs));
});
test('a lower-layer roof is crossed above and never treated as the bridge body',()=>{
  const zs=middle(profile([obstacle({min:3,top:3,layer:0})]));
  assert.ok(Math.max(...zs)>=5,JSON.stringify(zs));
});
test('higher-layer solid building uses underside rather than rooftop',()=>{
  const zs=middle(profile([obstacle({roof:false,min:7,top:25,layer:3})]));
  assert.ok(Math.max(...zs)<=4.5+.01,JSON.stringify(zs));
});
test('roof hole does not limit a bridge wholly within it',()=>{
  const roof=obstacle({rings:[rect(-100,-100,100,100)],holes:[rect(-80,-10,80,10)],min:3,top:3});
  assert.deepEqual(profile([roof]),profile());
});
test('same layer and legacy buildings retain bridge-body heuristics',()=>{
  for(const layer of [undefined,1]){
    const zs=middle(profile([obstacle({rings:[rect(-100,-5,100,5)],roof:false,min:0,top:8,layer})]));
    assert.ok(Math.max(...zs)<=8.01,JSON.stringify(zs));
  }
});
test('road crossings cannot raise a bridge back through an overhead roof',()=>{
  const road=way(2,[[0,-30],[0,30]],{highway:'residential',bridge:'no',layer:'0'});
  const zs=middle(profile([obstacle()], [bridge(),road]));
  assert.ok(Math.max(...zs)<=5.5+.01,JSON.stringify(zs));
});
test('roof with no layer is overhead rather than bridge-body support',()=>{
  const zs=middle(profile([obstacle({layer:undefined})]));
  assert.ok(Math.max(...zs)<=5.5+.01,JSON.stringify(zs));
});
test('roof on the same layer remains a canopy, not a supporting building',()=>{
  const zs=middle(profile([obstacle({layer:1})]));
  assert.ok(Math.max(...zs)<=5.5+.01,JSON.stringify(zs));
});

test('Miami gallery paths with different level tags meet at node/12327469500',async()=>{
  const {readFile}=await import('node:fs/promises');
  const ways=JSON.parse(await readFile(new URL('./fixtures/gallery-junction-roads.json',import.meta.url),'utf8'));
  const origin=ways[0].coords.at(-1),local=p=>[(p[0]-origin[0])*100000,(p[1]-origin[1])*111000];
  const heights=(mesh)=>{
    const result=new Map();
    const lines=mesh.debug.lines;
    for(let i=0;i<lines.length;i+=10)for(const o of [0,3]){
      if(Math.hypot(lines[i+o],lines[i+o+1])<.001)result.set(ways[lines[i+6]].id,lines[i+o+2]);
    }
    return result;
  };
  for(const ground of [false,true])for(const canopy of [[],[obstacle({rings:[rect(-100,-10,0,10).map(([x,y])=>[origin[0]+x/100000,origin[1]+y/111000])],min:3,top:3})]]){
    const h=heights(buildRoadMesh(ways,local,canopy,ground,undefined,[],0,true));
    assert.equal(h.size,2);assert.equal(h.get(1090881197),h.get(1090881199));
  }
});
test('shared nodes connect different layers, while a point elevator keeps separate heights',()=>{
  for(const elevator of [false,true]) {
    const a=way(1,[[-20,0],[0,0]],{layer:'1',level:'1',railway:'tram'});
    const b=way(2,[[0,0],[20,0]],{layer:'2',level:'2',railway:'tram'});
    a.nodes=[1,123];b.nodes=[123,2];
    if(elevator){a.elevators=[123];b.elevators=[123];}
    const lines=buildRoadMesh([a,b],p=>p,[],false,undefined,[],0,true).debug.lines;
    const zs=[];
    for(let i=0;i<lines.length;i+=10)for(const o of [0,3])if(Math.hypot(lines[i+o],lines[i+o+1])<.001)zs.push(lines[i+o+2]);
    assert.ok(zs.length>=2);
    if(elevator)assert.equal(new Set(zs).size,2);else assert.equal(new Set(zs).size,1);
  }
});
test('coincident coordinates with separate node ids do not join different levels',()=>{
  const a=way(1,[[-20,0],[0,0]],{layer:'1',level:'1',railway:'tram'}),b=way(2,[[0,0],[20,0]],{layer:'2',level:'2',railway:'tram'});
  const lines=buildRoadMesh([a,b],p=>p,[],false,undefined,[],0,true).debug.lines;
  const zs=[];
  for(let i=0;i<lines.length;i+=10)for(const o of [0,3])if(Math.hypot(lines[i+o],lines[i+o+1])<.001)zs.push(lines[i+o+2]);
  assert.ok(zs.length>=2);assert.equal(new Set(zs).size,2);
});

test('inclined approach has retaining walls to ground, while explicit bridge keeps its deck',()=>{
  const ramp=way(1,[[-20,0],[0,0]],{bridge:'no',layer:'0',incline:'up'});
  const bridge=way(2,[[0,0],[30,0]],{layer:'1'});
  const ground=way(3,[[-40,0],[-20,0]],{bridge:'no',layer:'0'});
  ramp.nodes=[2,3];bridge.nodes=[3,4];ground.nodes=[1,2];
  // Roof at 3 m leaves a low deck: a 1.2 m bridge slab would extend underground.
  const roof=obstacle({rings:[rect(-1,-5,31,5)],min:3,top:3});
  for(const explicit of [false,true]){
    const ways=[{...ramp,tags:{...ramp.tags,bridge:explicit?'yes':'no'}},bridge,ground];
    const below=obstacle({rings:[rect(0,-5,10,5)],roof:false,min:0,top:1,layer:0});
    const mesh=buildRoadMesh(ways,p=>p,[roof,below],false,undefined,[],0,true);
    const byWay=wi=>{
      const zs=[];
      for(let t=0;t<mesh.solid.ways.length;t++)if(mesh.solid.ways[t]===wi)for(let k=2;k<9;k+=3)zs.push(mesh.solid.positions[t*9+k]);
      return zs;
    };
    const rampZ=byWay(0),bridgeZ=byWay(1);
    assert.ok(rampZ.length);assert.ok(bridgeZ.length);
    if(explicit)assert.ok(Math.min(...rampZ)<-.1);else{
      assert.ok(Math.min(...rampZ)>=-1e-5,`ramp bottom ${Math.min(...rampZ)}`);
      assert.ok(Math.max(...rampZ)>.05,'ramp still rises above ground');
      assert.ok(rampZ.some(z=>Math.abs(z)<1e-5),'retaining wall reaches ground');
    }
    assert.ok(Math.min(...bridgeZ)<-.1,'real bridge slab is retained');
  }
});

test('explicit level=1 bridge retains its second-floor deck under a roof with unknown height',()=>{
  const w=way(991015029,[[-30,0],[0,0],[30,0]],{level:'1',layer:'1'});
  const roof=obstacle({rings:[rect(-40,-5,40,5)],min:3,top:3,heightKnown:false});
  const mesh=buildRoadMesh([w],p=>p,[roof],false,undefined,[],0,true);
  const lines=mesh.debug.lines;
  for(let i=0;i<lines.length;i+=10){assert.equal(lines[i+2],3);assert.equal(lines[i+5],3);}
  const zs=Array.from(mesh.solid.positions).filter((_,i)=>i%3===2);
  assert.ok(Math.min(...zs)>=-1e-5,'no underground slab');
  assert.ok(zs.some(z=>Math.abs(z-1.8)<.001),'bridge deck remains 1.2m thick');
  assert.ok(zs.some(z=>Math.abs(z-4)<.001),'parapets above deck');
});

test('explicit second-floor bridge is never lowered by incompatible overhead building bounds',()=>{
  const w=way(1090881199,[[-30,0],[0,0],[30,0]],{level:'1',layer:'1'});
  for(const roof of [false,true])for(const heightKnown of [false,true]){
    const o=obstacle({rings:[rect(-40,-5,40,5)],min:0,top:6,layer:3,roof,heightKnown});
    const mesh=buildRoadMesh([w],p=>p,[o],false,undefined,[],0,true);
    for(let i=0;i<mesh.debug.lines.length;i+=10){
      assert.ok(mesh.debug.lines[i+2]>=3-1e-5);
      assert.ok(mesh.debug.lines[i+5]>=3-1e-5);
    }
  }
});

test('ordinary footway with level=1 is elevated without bridge, layer or indoor',()=>{
  const w={id:1092365264,nodes:[1,2,3],coords:[[-20,0],[0,0],[20,0]],tags:{highway:'footway',level:'1',surface:'concrete'}};
  const mesh=buildRoadMesh([w],p=>p,[],false,undefined,[],0,true);
  assert.ok(mesh.solid.positions.length);
  for(let i=0;i<mesh.debug.lines.length;i+=10){assert.equal(mesh.debug.lines[i+2],3);assert.equal(mesh.debug.lines[i+5],3);}
});
