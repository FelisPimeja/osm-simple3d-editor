import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';
let vite, cutIndoorWindows, windowReveals, windowRevealEdges, windowRearEdges, BuildingsLayer, parseBuildings, cutSolidWall, findSolidDoorBinding, restoreSolidDoor;
before(async()=>{
 globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({cutIndoorWindows,windowReveals,windowRevealEdges,windowRearEdges}=await vite.ssrLoadModule('/src/render/indoor-windows.ts'));
 ({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
 ({parseBuildings}=await vite.ssrLoadModule('/src/osm/model.ts'));
 ({cutSolidWall,findSolidDoorBinding,restoreSolidDoor}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts'));
});
after(async()=>{await vite.close();delete globalThis.window;});
const face=y=>[0,y,0,10,y,0,10,y,3,0,y,0,10,y,3,0,y,3];
const area=a=>{let sum=0;for(let i=0;i<a.length;i+=9)sum+=Math.abs((a[i+3]-a[i])*(a[i+8]-a[i+2])-(a[i+6]-a[i])*(a[i+5]-a[i+2]))/2;return sum;};
const win={at:[5,0],z:1,width:2,height:1,polygon:[[4,0],[6,0],[6,2],[4,2]]};
test('thick-wall window cuts front and rear while retaining the sill and lintel',()=>{
 for(const y of [0,2]){
  const out=cutIndoorWindows(face(y),[win],[0,y],[10,y]);
  assert.ok(Math.abs(area(out)-28)<1e-5);
  assert.ok(out.some((v,i)=>i%3===2&&v===1));assert.ok(out.some((v,i)=>i%3===2&&v===2));
 }
 assert.deepEqual(cutIndoorWindows(face(5),[win],[0,5],[10,5]),face(5));
});
test('splitting a wall at the window node does not double or resize the opening',()=>{
 const half=(a,b)=>[a,0,0,b,0,0,b,0,3,a,0,0,b,0,3,a,0,3];
 const left=cutIndoorWindows(half(0,5),[win],[0,0],[5,0]);
 const right=cutIndoorWindows(half(5,10),[win],[5,0],[10,0]);
 assert.ok(Math.abs(area(left)+area(right)-28)<1e-5);
});
test('custom outline crosses both thick-wall faces; reveals join the two faces',()=>{
 const shaped={...win,outline:[[-1,0],[1,0],[0,1]]};
 for(const y of [0,2])assert.ok(Math.abs(area(cutIndoorWindows(face(y),[shaped],[0,y],[10,y]))-29)<1e-4);
 const reveals=windowReveals(shaped);assert.equal(reveals.length,3*18);
 assert.equal(Math.min(...reveals.filter((_,i)=>i%3===2)),1);
 assert.equal(Math.max(...reveals.filter((_,i)=>i%3===2)),2);
});
test('window nodes load as indoor objects without fake door tags',()=>{
 const result=parseBuildings([{type:'node',id:10,version:1,lon:37,lat:55,tags:{window:'yes',level:'1','window:breast':'1.1'}}]);
 assert.equal(result.indoor.length,1);assert.equal(result.indoor[0].kind,'poi');assert.deepEqual(result.indoor[0].levels,[1]);assert.equal(result.indoor[0].tags.door,undefined);
});
test('window binding uses the shared connector and restores after serialization',()=>{
 const r=cutSolidWall([[[[0,0],[10,0],[10,2],[0,2],[0,0]]]],[5,0],[[0,0],[10,0]],2);
 const ids=new Map();let next=1;const id=p=>{const key=p.join(',');if(!ids.has(key))ids.set(key,next++);return ids.get(key);};
 const walls=r.pieces.map((p,i)=>({key:`way/${i+1}`,kind:'wall',tags:{indoor:'wall',area:'yes'},levels:[1],polygons:[{outer:p[0].slice(0,-1),outerIds:p[0].slice(0,-1).map(id),inners:[]}]}));
 const w={key:'node/100',kind:'poi',point:[5,0],polygons:[],tags:{window:'yes',level:'1'},levels:[1]};
 const connector={key:'way/3',kind:'wall',line:true,tags:{indoor:'wall'},levels:[1],polygons:[{outer:r.front,outerIds:[id(r.front[0]),100,id(r.front[2])],inners:[]}]};
 const binding=findSolidDoorBinding(JSON.parse(JSON.stringify([...walls,connector,w])),w,p=>p);
 assert.ok(binding);assert.equal(restoreSolidDoor(binding,p=>p).length,1);
});
const ll=([x,y])=>[37+x/(111320*Math.cos(55*Math.PI/180)),55+y/111320];
for(const solid of [false,true])test(`actual plan rendering preserves window sill and lintel, solid=${solid}`,()=>{
 const layer=new BuildingsLayer('test');layer.setGraphics({edges:true});
 layer.setFocus([{key:'way/1',type:'way',id:1,version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'9'},polygons:[{outer:[[-5,-5],[15,-5],[15,8],[-5,8]].map(ll),inners:[]}]}]);
 layer.setLevel({floor:0,cut:3,doors:[],windows:[{key:'node/10',at:ll([5,0]),tags:{window:'yes'},z:0,size:{width:2,height:1,breast:1},...(solid?{polygon:win.polygon.map(ll)}:{})}],
  items:[{key:'way/2',kind:'wall',line:!solid,z:0,polygons:[{outer:(solid?[[0,0],[10,0],[10,2],[0,2]]:[[0,0],[10,0]]).map(ll),inners:[]}]}]});
 const zs=layer.indoorWallPositions.filter((_,i)=>i%3===2);
 assert.ok(zs.some(z=>Math.abs(z-1)<1e-4),'sill remains');assert.ok(zs.some(z=>Math.abs(z-2)<1e-4),'lintel remains');
 assert.ok(layer.doorOpeningEdges.has('node/10'),'selectable opening outline');
 assert.equal(layer.indoorObj.getObjectByName('indoor-glass-door'),undefined,'plan aperture has no translucent pane');
});

test('room reshaping ignores windows, including windows starting at floor height',async()=>{
 const {readFile}=await import('node:fs/promises');const {runInNewContext}=await import('node:vm');const {transformWithOxc}=await import('vite');
 const main=await readFile(new URL('../src/main.ts',import.meta.url),'utf8');
 const functionSource=main.slice(main.indexOf('function syncDoorwayRoomsImpl('),main.indexOf('function commitSolidDoorEdits('));
 const classifier=main.slice(main.indexOf('const isWindow ='),main.indexOf('/** Все двери — входы:'));
 const {isWallWindow,INDOOR_GATES}=await vite.ssrLoadModule('/src/osm/model.ts');
 const {projectedOpeningIndoor}=await vite.ssrLoadModule('/src/edit/solid-wall-doors.ts');
 for(const breast of ['0','1']){
  const room={key:'way/50',kind:'room',tags:{indoor:'room',level:'1'},levels:[1],polygons:[{outer:[[0,2],[10,2],[10,8],[0,8]],outerIds:[1,2,3,4],inners:[]}]};
  const w={key:'node/100',kind:'poi',point:[5,0],polygons:[],tags:{window:'yes',level:'1','window:breast':breast},levels:[1]};
  const edits=[{key:w.key,tags:{...w.tags,'window:width':'2'}}];
  const code=(await transformWithOxc(`${classifier}\n${functionSource}\nresult=syncDoorwayRoomsImpl(edits);`,'main.ts')).code;
  const ctx={isWallWindow,INDOOR_GATES,projectedOpeningIndoor,focus:{},buildingIndoor:()=>[room,w],overpassLayer:{focusToLocal:p=>p},edits,
   findSolidDoorBinding:()=>{throw Error('Windows must not enter the room-doorway path');}};
  runInNewContext(code,ctx);
  assert.equal(JSON.stringify(ctx.result),JSON.stringify(edits));assert.deepEqual(room.polygons[0].outer,[[0,2],[10,2],[10,8],[0,8]]);
 }
});

test('window is selectable across its aperture and reveals, has both outlines and a floor marker',async()=>{
 const THREE=await import('three');
 const layer=new BuildingsLayer('test');layer.setGraphics({edges:true});
 layer.setFocus([{key:'way/1',type:'way',id:1,version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'9'},polygons:[{outer:[[-5,-5],[15,-5],[15,8],[-5,8]].map(ll),inners:[]}]}]);
 const polygon=win.polygon.map(ll);
 layer.setLevel({floor:0,cut:3,doors:[],windows:[{key:'node/10',at:ll([5,0]),tags:{window:'yes'},z:0,size:{width:2,height:1,breast:1},polygon}],
  items:[{key:'way/2',kind:'wall',z:0,polygons:[{outer:[[0,0],[10,0],[10,2],[0,2]].map(ll),inners:[]}]},
   {key:'way/3',kind:'room',colour:0xff0000,z:0,polygons:[{outer:[[0,2.05],[10,2.05],[10,6],[0,6]].map(ll),inners:[]}]}]});
 assert.ok(layer.doorObj.getObjectByName('indoor-window-floor-marker'));
 const marker=layer.doorObj.getObjectByName('indoor-window-floor-marker');
 assert.equal(marker.material.depthTest,true,'wall occludes the middle of the marker');
 assert.equal(marker.material.color.getHex(),0xa1db44);assert.ok(Math.abs(marker.geometry.parameters.height-(Math.abs(layer.focusToLocal(ll([5,2]))[1]-layer.focusToLocal(ll([5,0]))[1])+.3))<1e-4,'marker spans wall depth plus two margins');
 assert.equal([...layer.doorOpeningEdges.get('node/10').keys()].filter(k=>k!=='reveals').length,2,'front and rear window outlines');
 assert.equal(layer.doorOpeningEdges.get('node/10').get('reveals').length,24,'four edges through the wall depth');
 layer.map={getCanvas:()=>({width:800,height:600,clientWidth:800,clientHeight:600}),triggerRepaint:()=>{}};
 layer.lastMain=new THREE.Matrix4();
 layer.applyLevel();
 const contours=[];layer.indoorObj.traverse(o=>{if(o.name==='indoor-window-contour')contours.push(o)});
 assert.equal(contours.length,2,'two available thick contours');
 const group=[...layer.groups.values()].find(g=>g.focusScene);
 const frontCenter=layer.focusToLocal(ll([5,0]));
 group.silhouetteEye.value.set(frontCenter[0],frontCenter[1]-10,2);layer.updateWindowContours();
 assert.equal(contours.filter(o=>o.visible).length,1,'outside view shows one thick contour');
 const first=contours.find(o=>o.visible);
 group.silhouetteEye.value.set(frontCenter[0],frontCenter[1]+10,2);layer.updateWindowContours();
 assert.equal(contours.filter(o=>o.visible).length,1,'inside view shows one thick contour');assert.notEqual(contours.find(o=>o.visible),first,'camera changes the emphasized face');
 const center=layer.focusToLocal(ll([5,0]));
 layer.focusRay=()=>new THREE.Ray(new THREE.Vector3(center[0],center[1]-1,1.5),new THREE.Vector3(0,1,0));
 assert.equal(layer.pickDoor([100,100]),'node/10','click anywhere inside aperture');
 const jamb=layer.focusToLocal(ll([4,1]));
 layer.focusRay=()=>new THREE.Ray(new THREE.Vector3(jamb[0]+.1,jamb[1],1.5),new THREE.Vector3(-1,0,0));
 assert.equal(layer.pickDoor([100,100]),'node/10','click reveal');
 layer.setIndoorSelection(['node/10']);
 const dot=layer.doorObj.getObjectByName('indoor-window-insertion');assert.ok(dot);assert.equal(dot.material.color.getHex(),0);assert.ok(layer.doorObj.getObjectByName('indoor-window-axis'),'vertical insertion axis');
 const hiddenMarker=layer.doorObj.getObjectByName('indoor-window-floor-hidden');assert.ok(hiddenMarker);assert.equal(hiddenMarker.material.opacity,.5);assert.equal(hiddenMarker.material.depthFunc,THREE.GreaterDepth);
 const hiddenEdges=layer.indoorSelObj.getObjectByName('indoor-window-hidden-edges');assert.ok(hiddenEdges);assert.equal(hiddenEdges.material.dashed,true);assert.equal(hiddenEdges.material.depthFunc,THREE.GreaterDepth);
 for(const kind of ['left','right','bottom','top'])assert.ok(layer.doorObj.getObjectByName('indoor-window-handle-'+kind),'plan window '+kind+' handle');
 const handleMesh=layer.doorObj.getObjectByName('indoor-window-handle-right');
 for(const zoom of [10,40]){layer.focusProjector=()=>v=>[v.x*zoom,v.z*zoom];layer.scaleGizmos();assert.ok(Math.abs(handleMesh.scale.x*.09*zoom-6)<1e-6,'constant handle radius in pixels');}
 const place=layer.focusEntrance(10);assert.ok(place?.window);assert.equal(place.z,1);assert.equal(place.window.floor,0);
 layer.focusProject=v=>[v.x,v.z];
 const right=layer.doorObj.getObjectByName('indoor-window-handle-right').position;assert.equal(layer.pickWindowHandle([right.x,right.z]),'right');assert.ok(Math.abs(dot.position.z-.04)<1e-8);
 // Opaque coloured room walls must be absent behind the glass on the rear face.
 const ray=new THREE.Ray(new THREE.Vector3(center[0],center[1]-1,1.5),new THREE.Vector3(0,1,0));
 let blocked=false;
 layer.indoorObj.traverse(o=>{
  if(!o.isMesh||o.material.transparent||!o.geometry.attributes.color)return;
  const pos=o.geometry.attributes.position;
  for(let i=0;i<pos.count;i+=3){
   const a=new THREE.Vector3().fromBufferAttribute(pos,i),b=new THREE.Vector3().fromBufferAttribute(pos,i+1),c=new THREE.Vector3().fromBufferAttribute(pos,i+2),hit=new THREE.Vector3();
   if(ray.intersectTriangle(a,b,c,false,hit)&&hit.y<center[1]+2.1)blocked=true;
  }
 });
 assert.equal(blocked,false,'room colouring is cut through the window');
 layer.setIndoorSelection(['way/2']);
 const selectedWallHit=(x,z)=>{
  const local=layer.focusToLocal(ll([x,0])),ray=new THREE.Ray(new THREE.Vector3(local[0],local[1]-1,z),new THREE.Vector3(0,1,0));
  let found=false;
  layer.indoorSelObj.traverse(o=>{
   if(!o.isMesh||o.isLineSegments2||o.isLine2||!o.geometry.attributes.position)return;
   const pos=o.geometry.attributes.position;
   for(let i=0;i<pos.count;i+=3){const a=new THREE.Vector3().fromBufferAttribute(pos,i),b=new THREE.Vector3().fromBufferAttribute(pos,i+1),c=new THREE.Vector3().fromBufferAttribute(pos,i+2);
    if(ray.intersectTriangle(a,b,c,false,new THREE.Vector3()))found=true;
   }
  });return found;
 };
 assert.equal(selectedWallHit(5,1.5),false,'wall selection leaves window aperture clear');
 assert.equal(selectedWallHit(5,.5),true,'wall selection retains wall below sill');
 assert.equal(selectedWallHit(5,2.5),true,'wall selection retains lintel');
 assert.equal(selectedWallHit(3.8,1.5),true,'wall selection respects window width');
 for(const c of contours)assert.ok(Math.abs(c.position.x)+Math.abs(c.position.y)>.01,'bold contour stays ahead of raised wall selection');

});


test('reveal edges connect outer and inner contours at the sill and lintel',()=>{
 const edges=windowRevealEdges(win);assert.equal(edges.length,24);
 for(let i=0;i<edges.length;i+=6){assert.equal(edges[i+1],0);assert.equal(edges[i+4],2);assert.equal(edges[i],edges[i+3]);assert.equal(edges[i+2],edges[i+5]);}
 const shaped={...win,outline:[[-1,0],[1,0],[0,1]]};assert.equal(windowRevealEdges(shaped).length,18);
});


test('new window appears on the facade with optional loaded-window graphics disabled',()=>{
 const layer=new BuildingsLayer('test');layer.setGraphics({windows:false});
 const coords=[[-5,-5],[0,-5],[5,-5],[5,5],[-5,5]].map(ll);
 layer.setFocus([{key:'way/1',type:'way',id:1,version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'9','building:levels':'3'},
  polygons:[{outer:coords,outerIds:[1,-10,2,3,4],inners:[]}],windows:[{id:-10,tags:{window:'yes',level:'1','window:width':'2','window:height':'1','window:breast':'1'}}]}]);
 assert.ok(layer.focusEntrance(-10)?.window,'new facade window is available in building mode');
});


test('facade windows use the actual indoor floor elevation and height for defaults',async()=>{
 const {setWindowLevels,placedWindow}=await vite.ssrLoadModule('/src/render/buildings-layer.ts');
 const f={tags:{height:'9','building:levels':'3'}};
 try{
  setWindowLevels(()=>new Map([[1,{floor:3.5,height:3}]]));
  const explicit=placedWindow({window:'yes',level:'1','window:breast':'1','window:height':'1.4'},f);
  assert.equal(explicit.z,4.5);assert.equal(explicit.height,1.4);
  const defaults=placedWindow({window:'yes',level:'1'},f);
  assert.ok(Math.abs(defaults.z-(3.5+defaults.breast))<1e-8);
 }finally{setWindowLevels(()=>undefined);}
});

test('lower floor box draws the window outline at sill/lintel heights and keeps depth coverage around it',async()=>{
 const THREE=await import('three');
 const layer=new BuildingsLayer('test'),root=new THREE.Group();
 const g={toLocal:p=>p,fromLocal:p=>p,silhouetteEye:{value:new THREE.Vector3(5,-10,5)}};
 const box={bottom:0,top:3,seen:false,cover:[],polygons:[{outer:[[0,0],[10,0],[10,2],[0,2]],inners:[]}],
  windows:[{key:'node/10',at:[5,0],z:0,tags:{window:'yes'},size:{width:2,height:1,breast:1},polygon:win.polygon}]};
 layer.drawLevelBoxes(root,g,{boxes:[box],floor:3});
 const edges=root.getObjectByName('level-box-edges').geometry.attributes.position;
 const windowVerticals=[];
 for(let i=0;i<edges.count;i+=2){
  const a=new THREE.Vector3().fromBufferAttribute(edges,i),b=new THREE.Vector3().fromBufferAttribute(edges,i+1);
  if(Math.abs(a.x-b.x)<1e-5&&Math.abs(a.x-4)<1e-5&&Math.abs(a.y)<.05&&Math.abs(b.y)<.05&&a.z!==b.z)windowVerticals.push([a.z,b.z].sort());
 }
 assert.deepEqual(windowVerticals,[[1,2]],'window jamb stops at the actual sill/lintel');
 const depthEdges=[];
 for(let i=0;i<edges.count;i+=2){
  const a=new THREE.Vector3().fromBufferAttribute(edges,i),b=new THREE.Vector3().fromBufferAttribute(edges,i+1);
  if(Math.abs(a.x-b.x)<1e-5&&Math.abs(a.y-b.y)>1.9&&Math.abs(a.z-b.z)<1e-5&&[1,2].includes(a.z))depthEdges.push([a.x,a.z]);
 }
 assert.deepEqual(depthEdges.sort(),[[4,1],[4,2],[6,1],[6,2]],'four reveal edges connect the outer and inner contours');
 assert.equal(root.getObjectByName('level-boxes').material.colorWrite,false,'reveal surfaces do not paint white');
 const face=root.getObjectByName('level-boxes').geometry.attributes.position;
 const blocked=z=>{
  const ray=new THREE.Ray(new THREE.Vector3(5,-1,z),new THREE.Vector3(0,1,0));
  for(let i=0;i<face.count;i+=3){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromBufferAttribute(face,i),new THREE.Vector3().fromBufferAttribute(face,i+1),new THREE.Vector3().fromBufferAttribute(face,i+2),false,hit)&&hit.y<.1)return true;}return false;
 };
 assert.equal(blocked(.5),true,'solid sill occludes geometry behind the lower floor');
 assert.equal(blocked(1.5),false,'window aperture remains open');
 assert.equal(blocked(2.5),true,'solid lintel occludes geometry behind the lower floor');
});

test('lower floor window keeps reveal edges without white reveal faces',async()=>{
 const THREE=await import('three');
 const layer=new BuildingsLayer('test');layer.setGraphics({edges:true});
 layer.setFocus([{key:'way/1',type:'way',id:1,version:1,kind:'part',hasParts:false,tags:{'building:part':'yes',height:'9'},polygons:[{outer:[[-5,-5],[15,-5],[15,8],[-5,8]].map(ll),inners:[]}]}]);
 const g=[...layer.groups.values()].find(g=>g.focusScene);
 const items=[{key:'way/2',kind:'wall',z:0,polygons:[{outer:[[0,0],[10,0],[10,2],[0,2]].map(ll),inners:[]}]}];
 const windows=[{key:'node/10',at:ll([5,0]),tags:{window:'yes'},z:0,size:{width:2,height:1,breast:1},polygon:win.polygon.map(ll)}];
 const center=layer.focusToLocal(ll([4.1,1]));
 for(const pale of [false,true]){
  layer.level={floor:0,cut:3,items,windows};
  const root=new THREE.Group();layer.drawPlanBody(root,g,items,[],3,pale,undefined,[]);
  const ray=new THREE.Ray(new THREE.Vector3(center[0],center[1],1.5),new THREE.Vector3(-1,0,0));let reveal=false,lines=0;
  root.traverse(o=>{
   if(o.isLineSegments)lines+=o.geometry.attributes.position?.count??0;
   if(!o.isMesh||o.isLineSegments2||!o.geometry.attributes.position)return;
   const pos=o.geometry.attributes.position;
   for(let i=0;i<pos.count;i+=3){const hit=new THREE.Vector3();if(ray.intersectTriangle(new THREE.Vector3().fromBufferAttribute(pos,i),new THREE.Vector3().fromBufferAttribute(pos,i+1),new THREE.Vector3().fromBufferAttribute(pos,i+2),false,hit)&&hit.distanceTo(ray.origin)<.2)reveal=true;}
  });
  assert.equal(reveal,!pale,'only the active floor renders solid reveals');assert.ok(lines>0,'outline geometry remains');
 }
});

test('lower floor boxes retain columns on every intermediate storey without an atrium plan',async()=>{
 const THREE=await import('three');const layer=new BuildingsLayer('test'),root=new THREE.Group();
 const g={toLocal:p=>p,fromLocal:p=>p,silhouetteEye:{value:new THREE.Vector3(5,-10,5)}};
 const column={outer:[[12,0],[13,0],[13,1],[12,1]],inners:[]};
 const boxes=[0,1,2].map(n=>({bottom:.5+3*n,top:3.5+3*n,seen:false,cover:[],polygons:[{outer:[[0,0],[10,0],[10,2],[0,2]],inners:[]}],columns:[column]}));
 layer.drawLevelBoxes(root,g,{boxes,floor:9.5});
 const p=root.getObjectByName('level-box-edges').geometry.attributes.position;
 for(const box of boxes){let verticals=0;for(let i=0;i<p.count;i+=2){if(p.getX(i)>=12&&p.getX(i)===p.getX(i+1)&&p.getY(i)===p.getY(i+1)&&Math.abs(p.getZ(i)-box.bottom)<1e-5&&Math.abs(p.getZ(i+1)-box.top)<1e-5)verticals++;}assert.equal(verticals,4,`column at ${box.bottom}–${box.top}`);}
});

test('rear window aperture edges do not depend on room wall segmentation',()=>{
 const w={at:[0,0],z:1,width:2,height:1,polygon:[[-1,0],[1,0],[1,.4],[-1,.4]]};
 const edges=windowRearEdges(w);assert.equal(edges.length,24);
 for(let i=1;i<edges.length;i+=3)assert.equal(edges[i],.4);
 assert.equal(windowRearEdges({...w,polygon:undefined}).length,0);
});
