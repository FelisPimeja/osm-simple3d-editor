import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const en=JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json',import.meta.url),'utf8'));
const action=src.slice(src.indexOf('  const action = e.code'),src.indexOf('  if (!action) return;',src.indexOf('  const action = e.code')));

test('Contour uses C, circle uses Shift+C, Square retains Shift+A',()=>{
  const run=(code,shiftKey=false)=>vm.runInNewContext(action+'\naction',{e:{code,shiftKey}});
  assert.equal(run('KeyC'),'fillet');
  assert.equal(run('KeyC',true),'circle');
  assert.equal(run('KeyA'),undefined);
  assert.equal(run('KeyA',true),'square');
});
test('map circle starts only on Shift+C, not C',()=>{
  const start=src.indexOf('  const sketchKeys:');
  const end=src.indexOf('  // На карте с выделенным ограждением',start);
  const code=src.slice(start,end).replace(': Record<string, DrawShape>','');
  const run=(shiftKey,ctrlKey=false)=>{
    const calls=[];
    vm.runInNewContext('(function(){'+code+'})()',{focus:false,e:{code:'KeyC',shiftKey,ctrlKey,preventDefault(){}},closeCtxMenu(){},startSketch:s=>calls.push(s)});
    return calls;
  };
  assert.deepEqual(run(false),[]);
  assert.deepEqual(run(true),['circle']);
  assert.deepEqual(run(true,true),[]);
});
test('Help, toolbar and dynamic circle hints agree in Russian and English',()=>{
  const help=src.slice(src.indexOf('const HELP:'),src.indexOf('/** Клавиши в тексте справки'));
  assert.match(help,/fillet: \{ title: tr\('Контур \(C\)'\)/);
  assert.match(help,/circle: \{ title: tr\('Круг \(Shift\+C\)'\)/);
  assert.match(help,/Shift\+клик по дуге или филе/);
  assert.doesNotMatch(help,/Контур \(A\)|Круг \(C\)|A — Контур|, C — кругом/);
  assert.match(html,/data-tool="fillet" title="Контур \(C\)"/);
  assert.match(html,/data-tool="circle" title="Круг: новая часть \(Shift\+C\)"/);
  assert.match(src,/indoorDrawTitle\(tool, 'Shift\+C; Tab'\)/);
  assert.equal(en['Контур (C)'],'Contour (C)');
  assert.equal(en['Круг (Shift+C)'],'Circle (Shift+C)');
});
