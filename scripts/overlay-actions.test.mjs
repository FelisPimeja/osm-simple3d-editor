import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';

class Element extends EventTarget {
  children=[]; hidden=false;
  append(...items){for(const item of items){if(item instanceof Element){item.remove();item.parent=this;}this.children.push(item)}}
  after(...items){const parent=this.parent;let index=parent.children.indexOf(this)+1;for(const item of items){item.remove();item.parent=parent;parent.children.splice(index++,0,item)}}
  remove(){if(this.parent){const siblings=this.parent.children;siblings.splice(siblings.indexOf(this),1);this.parent=undefined}}
  get previousElementSibling(){return this.parent?.children.slice(0,this.parent.children.indexOf(this)).filter(item=>item instanceof Element).at(-1)}
}
const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {BasemapButton}=await vite.ssrLoadModule('/src/view/basemaps.ts');
 test('overlay actions survive unavailable layers, ignore duplicate IDs and clean up their group',()=>{
  const previous=globalThis.document;globalThis.document={createElement:()=>new Element()};
  try {
   const host={menu:new Element(),overlays:new Map(),sync(){}};
   const group=BasemapButton.prototype.addOverlayGroup.call(host,'Plugins','',undefined,[]);
   const head=host.menu.children[0];assert.equal(head.hidden,true);
   group.add({id:'regional',label:'Regional',on:false,onChange(){}});
   group.setAvailable('regional',false);assert.equal(head.hidden,true);
   let clicks=0;group.addAction('sample','Sample',()=>clicks++);
   const row=host.menu.children.at(-1),button=row.children[0];
   assert.equal(head.hidden,false);assert.equal(button.type,'button');
   group.addAction('sample','Duplicate',()=>clicks+=10);assert.equal(host.menu.children.at(-1),row);
   button.dispatchEvent(new Event('click'));assert.equal(clicks,1);
   group.setAvailable('regional',false);assert.equal(head.hidden,false);
   group.remove('sample');assert.equal(head.hidden,true);
   group.addAction('sample','Sample',()=>{});assert.equal(head.hidden,false);
   group.remove('regional');group.remove('sample');
   assert.deepEqual(host.menu.children,[head]);assert.equal(head.hidden,true);assert.equal(host.overlaysAt,head);
   group.remove('sample');group.addAction('new','New',()=>{});
   assert.equal(host.menu.children.length,2);assert.equal(host.overlaysAt,host.menu.children[1]);
  } finally {globalThis.document=previous}
 });
} finally {await vite.close()}
