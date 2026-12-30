import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import * as THREE from 'three';
import {createServer} from 'vite';

let vite,BuildingsLayer,savedWindow;
before(async()=>{
 savedWindow=globalThis.window;globalThis.window={};
 vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
 ({BuildingsLayer}=await vite.ssrLoadModule('/src/render/buildings-layer.ts'));
});
after(async()=>{await vite.close();if(savedWindow===undefined)delete globalThis.window;else globalThis.window=savedWindow});
function frame({wireframe=true,visible=true,clouds=true,underlays=false}={}){
 const calls=[],layer=new BuildingsLayer('test',15),main=new THREE.Matrix4();
 layer.wireframe=wireframe;layer.visible=visible;layer.graphics.shadows=false;
 layer.map={getZoom:()=>18,triggerRepaint(){}};
 layer.renderer={getViewport:out=>out.set(0,0,128,128),resetState(){},info:{programs:[]}};
 layer.drawMain=()=>main;layer.updateSunShadow=()=>{};
 layer.renderGroups=(_options,pass)=>calls.push(pass);
 layer.underlays={size:Number(underlays),hasOver:()=>underlays,render:(_main,pass)=>calls.push(`underlay-${pass}`)};
 if(clouds)layer.drawOverlays=(renderer,matrix)=>{assert.equal(renderer,layer.renderer);assert.equal(matrix,main);calls.push('clouds')};
 layer.renderFrame({drawingBufferWidth:128,drawingBufferHeight:128},{defaultProjectionData:{mainMatrix:main.elements}});
 return calls;
}
test('wireframe draws clouds before invisible building depth and edges, exactly once',()=>{
 assert.deepEqual(frame(),['wire-fills','clouds','wire-lines']);
});
test('raised underlays stay below wireframe clouds and edges',()=>{
 assert.deepEqual(frame({underlays:true}),['underlay-under','wire-fills','underlay-over','clouds','wire-lines','underlay-outline']);
});
test('solid and hidden buildings retain their existing cloud render order',()=>{
 assert.deepEqual(frame({wireframe:false}),['all','clouds']);
 assert.deepEqual(frame({visible:false}),['clouds']);
});
test('wireframe without a cloud callback keeps its existing passes',()=>{
 assert.deepEqual(frame({clouds:false}),['wire']);
 assert.deepEqual(frame({clouds:false,underlays:true}),['underlay-under','wire-fills','underlay-over','wire-lines','underlay-outline']);
});
