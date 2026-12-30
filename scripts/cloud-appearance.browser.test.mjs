import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';

const run=async()=>{
 const THREE=await import('/node_modules/three/build/three.module.js');
 const {MercatorCoordinate}=await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
 const {createPointCloud,drawPointClouds}=await import('/src/render/plugin-clouds.ts');
 const {disposeCloudEdlRenderer}=await import('/src/render/cloud-edl.ts');
 const check=(v,message)=>{if(!v)throw Error(message)};
 const renderer=new THREE.WebGLRenderer({antialias:false});renderer.setSize(120,80);renderer.autoClear=false;document.body.append(renderer.domElement);
 const target=new THREE.WebGLRenderTarget(120,80);target.texture.colorSpace=THREE.SRGBColorSpace;renderer.setRenderTarget(target);renderer.setClearColor(0xffffff,0.7);
 const camera=new THREE.OrthographicCamera(-2,2,4/3,-4/3,.1,100);camera.position.set(0,0,30);camera.lookAt(0,0,0);camera.updateMatrixWorld();
 const origin=[0,0,100],c=MercatorCoordinate.fromLngLat(origin,100),s=c.meterInMercatorCoordinateUnits();
 const model=new THREE.Matrix4().makeTranslation(c.x,c.y,c.z).scale(new THREE.Vector3(s,-s,s));
 const main=camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(model.clone().invert());
 const cloud=createPointCloud(()=>{},()=>{});
 const pixel=(x,y)=>{const bytes=new Uint8Array(4);renderer.readRenderTargetPixels(target,x,y,1,1,bytes);return bytes};
 const draw=()=>{renderer.clear();drawPointClouds(renderer,main)};
 const close=(actual,expected)=>actual.slice(0,3).every((n,i)=>Math.abs(n-expected[i])<=3);
 try {
  cloud.setData({origin,positions:new Float32Array([-1,0,0,0,0,5,1,0,10]),colors:new Uint8Array([255,0,0,255,0,0,255,0,0])});cloud.setPointSize(10);
  cloud.setAppearance({colorMode:'height',heightRange:[100,110]});draw();
  check(close(pixel(30,40),[68,1,84]),'Viridis lower endpoint: '+pixel(30,40));
  check(close(pixel(60,40),[33,145,140]),'Viridis midpoint: '+pixel(60,40));
  check(close(pixel(90,40),[253,231,37]),'Viridis upper endpoint: '+pixel(90,40));
  cloud.setAppearance({colorMode:'classification'});draw();check(close(pixel(60,40),[255,0,0]),'Classification colours restore');
  cloud.setOffset([0,0,5]);cloud.setAppearance({colorMode:'height',heightRange:[100,110]});draw();check(close(pixel(30,40),[33,145,140]),'Z offset changes height colour');cloud.setOffset([0,0,0]);
  const positions=[],colors=[];
  for(let y=-1;y<=1;y+=.05)for(let x=-1.5;x<=1.5;x+=.05){positions.push(x,y,x<0?6:0);colors.push(255,0,0)}
  cloud.setData({origin,positions:new Float32Array(positions),colors:new Uint8Array(colors)});cloud.setPointSize(4);
  cloud.setAppearance({colorMode:'classification'});draw();const before=Array.from({length:16},(_,i)=>pixel(57+i,40)[0]);
  cloud.setAppearance({colorMode:'classification',edl:true});draw();
  const after=Array.from({length:16},(_,i)=>pixel(57+i,40)[0]);
  check(after.some((v,i)=>v<before[i]-10),'EDL darkens depth discontinuities: '+JSON.stringify({before,after}));
  check(renderer.getRenderTarget()===target,'EDL restores destination framebuffer');
  check(renderer.getClearAlpha()===0.7&&renderer.getClearColor(new THREE.Color()).getHex()===0xffffff,'EDL restores clear colour');
  const background=new THREE.Scene(),plane=new THREE.Mesh(new THREE.PlaneGeometry(4,3),new THREE.MeshBasicMaterial({color:0x00ff00}));plane.position.z=12;background.add(plane);
  renderer.clear();renderer.render(background,camera);drawPointClouds(renderer,main);
  check(close(pixel(60,40),[0,255,0]),'EDL preserves existing building/map occlusion');
  cloud.setAppearance({colorMode:'height',heightRange:[100,106],edl:true});draw();check(pixel(60,40)[3]>0,'Height and EDL combine');
  renderer.setPixelRatio(2);renderer.setSize(180,120);target.setSize(360,240);renderer.setRenderTarget(target);draw();check(renderer.getRenderTarget()===target,'EDL resizes and restores target');
  const beforeCamera=new THREE.PerspectiveCamera(50,1.5,.1,100);beforeCamera.position.set(0,0,30);beforeCamera.lookAt(0,0,0);beforeCamera.updateMatrixWorld();
  const perspectiveMain=beforeCamera.projectionMatrix.clone().multiply(beforeCamera.matrixWorldInverse).multiply(model.clone().invert());
  renderer.clear();drawPointClouds(renderer,perspectiveMain);check(pixel(180,120)[3]>0,'EDL works with perspective on high-DPI canvas');
  disposeCloudEdlRenderer(renderer);check(renderer.info.memory.textures===1,'Renderer removal frees EDL target');
  renderer.clear();drawPointClouds(renderer,perspectiveMain);check(renderer.info.memory.textures===2,'EDL recreates target after renderer cleanup');
  cloud.setAppearance({colorMode:'classification',edl:false});check(renderer.info.memory.textures===1,'Disabling last EDL layer frees target');
  check(renderer.getContext().getError()===0,'No WebGL errors or framebuffer feedback');
  return 'PASS: Viridis, fixed range, Z offsets, classification restore, EDL shading, framebuffer/depth preservation and resize';
 }finally{cloud.dispose();target.dispose();renderer.dispose()}
};
const profile=await mkdtemp(join(tmpdir(),'cloud-appearance-'));
const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:0,ws:false},appType:'custom'});
let resolveResult,chrome,timer;const result=new Promise(resolve=>resolveResult=resolve);
vite.middlewares.use('/__result',(req,res)=>{let body='';req.on('data',data=>body+=data);req.on('end',()=>{resolveResult(body);res.end('ok')})});
vite.middlewares.use('/__test',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(`<body><script>addEventListener('error',e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.message}));</script><script type="module">(${run.toString()})().then(s=>fetch('/__result',{method:'POST',body:s})).catch(e=>fetch('/__result',{method:'POST',body:'FAIL: '+e.stack}));</script>`)});
try{
 await vite.listen();const port=vite.httpServer.address().port;
 chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless','--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-extensions','--user-data-dir='+profile,`http://127.0.0.1:${port}/__test`],{stdio:'ignore'});
 const output=await Promise.race([result,new Promise(resolve=>timer=setTimeout(()=>resolve('FAIL: browser test timeout'),45000))]);assert.match(output,/^PASS:/,output);console.log(output);
}finally{clearTimeout(timer);if(chrome){chrome.kill();await new Promise(resolve=>chrome.once('exit',resolve))}await vite.close();await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
