import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';
class Element {
  children=[];dataset={};hidden=false;title='';textContent='';attributes={};
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node)}}
  prepend(node){node.parent=this;this.children.unshift(node)}
  setAttribute(name,value){this.attributes[name]=value}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this)}
}
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try{
 const {createStatusIndicator,STATUS_READY_MS}=await vite.ssrLoadModule('/src/view/status-indicator.ts');
 test('owned loader rows coexist, expire once and are fully removed on disposal',t=>{
  const previous=globalThis.document;globalThis.document={createElement:()=>new Element()};t.mock.timers.enable({apis:['setTimeout']});
  try{
   const container=new Element(),api=new Element();container.append(api);
   const lidar=createStatusIndicator(container,'LiDAR'),other=createStatusIndicator(container,'Other'),row=container.children[1],second=container.children[0];
   lidar.set({text:'Loading 1/4 tiles',state:'loading'});other.set({text:'Loading',state:'loading'});
   t.mock.timers.tick(10000);assert.equal(row.hidden,false);assert.equal(second.hidden,false);assert.equal(row.dataset.state,'loading');assert.equal(row.children[1].textContent,'LiDAR: Loading 1/4 tiles');
   const ready={text:'4/4 tiles',state:'ready'};lidar.set(ready);t.mock.timers.tick(STATUS_READY_MS+1);assert.equal(row.hidden,true);assert.equal(second.hidden,false);
   lidar.set(ready);assert.equal(row.hidden,true,'Identical camera reports must not reopen settled status');
   lidar.set({text:'Error: unavailable',state:'error'});t.mock.timers.tick(20000);assert.equal(row.hidden,false);assert.equal(row.dataset.state,'down');
   lidar.clear();assert.equal(row.hidden,true);assert.equal(row.children[1].textContent,'');
   lidar.set({text:'Waiting for a file',state:'idle'});t.mock.timers.tick(6001);assert.equal(row.hidden,true);
   lidar.dispose();lidar.dispose();lidar.set({text:'Late callback',state:'loading'});assert.equal(container.children.includes(row),false);assert.equal(container.children.includes(api),true);
   other.dispose();assert.deepEqual(container.children,[api]);
  }finally{globalThis.document=previous;t.mock.timers.reset();}
 });
}finally{await vite.close()}
