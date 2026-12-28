import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

// Only the DOM event surface used by the shared fields; rendering is checked in Chrome.
class Element extends EventTarget {
  constructor(tag) { super(); this.tagName = tag; this.children = []; this.value = ''; }
  append(...children) { this.children.push(...children.filter(c => typeof c !== 'string')); }
  get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
}
const walk = el => [el, ...el.children.flatMap(walk)];
test('shared layer offsets preserve axes, validate input, and reset all three dimensions', async () => {
  const previous = globalThis.document;
  globalThis.document = { documentElement: {}, createElement: tag => new Element(tag) };
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' });
  try {
    const { offsetFields, createOffsetSettings } = await vite.ssrLoadModule('/src/view/layer-offset.ts');
    let imagery = { east: 3, north: 4 };
    const horizontal = offsetFields({ getOffset: () => imagery, onChange: o => { imagery = o; } });
    const xy = walk(horizontal.el).filter(e => e.tagName === 'input');
    assert.equal(xy.length, 2);
    xy[0].value = '8.5'; xy[0].dispatchEvent(new Event('change'));
    assert.deepEqual(imagery, { east: 3, north: 8.5 });
    xy[1].value = ''; xy[1].dispatchEvent(new Event('change'));
    assert.deepEqual(imagery, { east: 3, north: 8.5 });
    assert.equal(xy[1].value, '3.0');
    let offset = { east: 0, north: 0, up: 0 };
    const settings = createOffsetSettings({ vertical: true, getOffset: () => offset, onChange: o => { offset = o; } });
    const fields = walk(settings.el).filter(e => e.tagName === 'input');
    assert.equal(fields.length, 3); assert.equal(settings.filtered(), false);
    fields[2].value = '-6.2'; fields[2].dispatchEvent(new Event('change'));
    assert.deepEqual(offset, { east: 0, north: 0, up: -6.2 }); assert.equal(settings.filtered(), true);
    let changed = 0; settings.el.addEventListener('change', () => changed++);
    walk(settings.el).find(e => e.tagName === 'button').dispatchEvent(new Event('click'));
    assert.deepEqual(offset, { east: 0, north: 0, up: 0 }); assert.equal(settings.filtered(), false);
    assert.equal(changed, 1);
    assert.deepEqual(fields.map(f => f.value), ['0.0', '0.0', '0.0']);
  } finally { await vite.close(); if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
});
