import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {createServer} from 'vite';
let vite,exposedParapet,buildRoadMesh,finishRoadMesh;
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});({exposedParapet}=await vite.ssrLoadModule('/src/render/bridge-parapets.ts'));({buildRoadMesh,finishRoadMesh}=await vite.ssrLoadModule('/src/render/road-geometry.ts'));});
after(async()=>{await vite?.close();});

test('opposing decks with staggered samples merge without transverse slab steps', () => {
  const tags = { highway: 'motorway', bridge: 'yes', layer: '2', level: '4', lanes: '2', oneway: 'yes' };
  const mesh = finishRoadMesh(buildRoadMesh([
    { id: 1, nodes: [1, 2, 3], coords: [[-80, 0], [0, 0], [80, 0]], tags },
    { id: 2, nodes: [4, 5, 6, 7], coords: [[80, 7], [23, 9], [-31, 16], [-80, 24]], tags },
  ], p => p));
  let median = 0;
  for (let i = 0; i < mesh.edges.length; i += 6) {
    const [ax, ay, az, bx, by, bz] = mesh.edges.slice(i, i + 6);
    if (Math.abs(ax) < 70 && Math.min(ay, by) > 2 && Math.max(ay, by) < 12
      && Math.min(az, bz) >= 11.99 && Math.abs(az - bz) > 0.7) {
      assert.ok(Math.hypot(ax - bx, ay - by) > 0.01,
        `internal vertical parapet seam at ${ax}, ${ay}`);
    }
    if (Math.abs(az - 12) < 0.01 && Math.abs(bz - 12) < 0.01
      && Math.abs(ax) < 70 && Math.abs(bx) < 70) {
      assert.ok(Math.abs(ax - bx) > 0.01 || Math.abs(ay - by) < 0.5,
        `transverse deck step at ${ax}: ${ay}..${by}`);
    }
    if (az > 12.7 && bz > 12.7 && Math.min(ay, by) > 2 && Math.max(ay, by) < 12) median++;
  }
  assert.ok(median > 0, 'inner barriers must continue into the common median');
});

test('partially covered slab ends close only their exposed cross section', () => {
  const tags = { highway: 'residential', bridge: 'yes', layer: '1', level: '1' };
  const { solid } = buildRoadMesh([
    { id: 1, nodes: [1, 2], coords: [[-20, 0], [0, 0]], tags: { ...tags, width: '8' } },
    { id: 2, nodes: [3, 4], coords: [[0, 2], [20, 2]], tags: { ...tags, width: '4' } },
  ], p => p);
  let exposed = false;
  for (let i = 0; i < solid.positions.length; i += 9) {
    if (solid.colors[i] !== Math.fround(0xcf / 255)) continue;
    const p = Array.from(solid.positions.slice(i, i + 9));
    if (![p[0], p[3], p[6]].every(x => Math.abs(x) < 1e-5)
      || Math.abs(Math.max(p[2], p[5], p[8]) - 3) > 1e-5
      || Math.abs(Math.min(p[2], p[5], p[8]) - 1.8) > 1e-5) continue;
    assert.ok(Math.max(p[1], p[4], p[7]) < 0.01, 'covered end must not leave an internal wall');
    exposed ||= Math.min(p[1], p[4], p[7]) < -3.99;
  }
  assert.ok(exposed, 'visible slab end must be closed down to the underside');
});
const cover=(z=3)=>({ring:[[-2,-2],[2,-2],[2,2],[-2,2]],heightAt:()=>z});
test('cuts only the crossing width out of a parapet',()=>{
 const parts=exposedParapet([-10,1,3],[10,1,3],[cover()]);
 assert.equal(parts.length,2);assert.ok(Math.abs(parts[0][1][0]+2)<.001);assert.ok(Math.abs(parts[1][0][0]-2)<.001);
});
test('grade-separated crossing and coincident exterior boundary retain parapets',()=>{
 assert.equal(exposedParapet([-10,1,3],[10,1,3],[cover(6)])[0][1][0],10);
 assert.equal(exposedParapet([-10,2,3],[10,2,3],[cover()])[0][1][0],10);
});
for (const layer of ['1', '2']) {
  test(`connected decks on layers 1 and ${layer} retain outer parapets and open all approaches`,()=>{
   const a={id:1,nodes:[1,5,2],coords:[[-10,0],[0,0],[10,0]],tags:{highway:'footway',bridge:'yes',layer:'1',level:'1',width:'4'}};
   const b={id:2,nodes:[3,5,4],coords:[[0,-10],[0,0],[0,10]],tags:{...a.tags,layer}};
   const mesh=buildRoadMesh([a,b],p=>p,[],false);
   let outer=0;
   for(let t=0;t<mesh.solid.positions.length;t+=9){
    const p=Array.from(mesh.solid.positions.slice(t,t+9));
    if(Math.max(p[2],p[5],p[8])<3.99)continue;
    const x=(p[0]+p[3]+p[6])/3,y=(p[1]+p[4]+p[7])/3;
    assert.ok(!(Math.abs(x)<1.99&&Math.abs(y)<1.99),`internal parapet ${x}, ${y}`);
    outer++;
   }
   assert.ok(outer>0);
    const {edges} = finishRoadMesh(mesh);
    for (let i = 0; i < edges.length; i += 6) {
      const x = (edges[i] + edges[i + 3]) / 2;
      const y = (edges[i + 1] + edges[i + 4]) / 2;
      const z = (edges[i + 2] + edges[i + 5]) / 2;
      const atDeckHeight = Math.abs(z - 3) < 0.01;
      const crossesDeck = Math.abs(x) < 1.99 && Math.abs(y) < 1.99;
      assert.ok(!(atDeckHeight && crossesDeck), `internal deck outline ${x}, ${y}`);
    }
  });
}

test('rail bridge widens its outer shoulders while preserving mapped spacing and explicit width', () => {
  const track = (id, y, width) => ({
    id, nodes: [id * 2, id * 2 + 1], coords: [[-25, y], [25, y]],
    tags: { railway: 'rail', bridge: 'yes', layer: '1', ...(width ? { width } : {}) },
  });
  const parapetY = (ways) => {
    const { solid } = buildRoadMesh(ways, p => p);
    const ys = new Set();
    solid.ways.forEach((_, t) => {
      const i = t * 9;
      if (solid.colors[i] !== Math.fround(0xe4 / 255)) return;
      for (let j = 1; j < 9; j += 3) ys.add(Number(solid.positions[i + j].toFixed(2)));
    });
    return [...ys].sort((a, b) => a - b);
  };
  assert.deepEqual(parapetY([track(1, 0)]), [-3.45, -3.3, 3.3, 3.45]);
  assert.deepEqual(parapetY([track(1, 0), track(2, 4)]), [-3.45, -3.3, 7.3, 7.45]);
  assert.deepEqual(parapetY([track(1, 0, '5')]), [-2.5, -2.35, 2.35, 2.5]);
});

for (const highway of ['residential', 'footway']) {
  test(`${highway} bridge parapets have 15 cm thickness, top faces and end caps`, () => {
    const { solid } = buildRoadMesh([{
      id: 1, nodes: [1, 2], coords: [[-25, 0], [25, 0]],
      tags: { highway, bridge: 'yes', layer: '1', level: '1', width: '4' },
    }], p => p);
    const ys = new Set();
    let top = false, cap = false, inner = false;
    for (let t = 0; t < solid.ways.length; t++) {
      const i = t * 9;
      if (solid.colors[i] !== Math.fround(0xe4 / 255)) continue;
      const x = [solid.positions[i], solid.positions[i + 3], solid.positions[i + 6]];
      const y = [solid.positions[i + 1], solid.positions[i + 4], solid.positions[i + 7]];
      const z = [solid.positions[i + 2], solid.positions[i + 5], solid.positions[i + 8]];
      for (const value of y) ys.add(Number(value.toFixed(2)));
      const thickness = Math.max(...y) - Math.min(...y);
      top ||= z.every(value => Math.abs(value - 4) < 1e-5) && Math.abs(thickness - 0.15) < 1e-5;
      cap ||= x.every(value => Math.abs(value - 25) < 1e-5) && Math.abs(thickness - 0.15) < 1e-5;
      inner ||= y.every(value => Math.abs(value - 1.85) < 1e-5) && Math.max(...z) - Math.min(...z) > 0.9;
    }
    assert.deepEqual([...ys].sort((a, b) => a - b), [-2, -1.85, 1.85, 2]);
    assert.ok(top && cap && inner);
  });
}

test('continuous parapets have no vertical outlines at intermediate mesh segments', () => {
  const mesh = finishRoadMesh(buildRoadMesh([{
    id: 1, nodes: [1, 2, 3], coords: [[-25, 0], [0, 0], [25, 0]],
    tags: { highway: 'residential', bridge: 'yes', layer: '1', level: '1', width: '4' },
  }], p => p));
  let endEdges = 0, topEdges = 0;
  for (let i = 0; i < mesh.edges.length; i += 6) {
    const [ax, ay, az, bx, by, bz] = mesh.edges.slice(i, i + 6);
    if (Math.min(az, bz) < 2.99) continue;
    const vertical = Math.hypot(ax - bx, ay - by) < 1e-5 && Math.abs(az - bz) > 0.9;
    if (vertical) {
      assert.ok(Math.abs(Math.abs(ax) - 25) < 1e-5, `internal parapet seam at x=${ax}`);
      endEdges++;
    }
    if (Math.abs(az - 4) < 1e-5 && Math.abs(bz - 4) < 1e-5 && Math.abs(ax - bx) > 1) topEdges++;
  }
  assert.ok(endEdges >= 4);
  assert.ok(topEdges > 0);
});
