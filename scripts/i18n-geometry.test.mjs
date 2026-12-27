import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const english = JSON.parse(readFileSync(new URL('../src/i18n/locales/en.json', import.meta.url), 'utf8'));
const geometry = readFileSync(new URL('../src/edit/indoor-geometry.ts', import.meta.url), 'utf8');
const model = readFileSync(new URL('../src/osm/model.ts', import.meta.url), 'utf8');
const start = source.indexOf('function localizeGeometryMessage(');
const fn = source.slice(start, source.indexOf('\n/**', start)).replace('(message: string): string', '(message)');
function translator(lang) {
  return vm.runInNewContext(`${fn}\nlocalizeGeometryMessage`, {
    tr: key => { assert.ok(key in english, `Missing translation: ${key}`); return lang === 'ru' ? key : english[key]; },
  });
}

test('all raw indoor geometry and skipped building diagnostics translate at the UI boundary', () => {
  const messages = new Set([
    ...[...geometry.matchAll(/throw new Error\('([^']+)'\)/g)].map(m => m[1]),
    ...[...model.matchAll(/skipped.push\(\{ key, reason: '([^']+)'/g)].map(m => m[1]),
  ]);
  assert.ok(messages.size >= 10);
  const en = translator('en'), ru = translator('ru');
  for (const message of messages) {
    assert.equal(en(message), english[message]);
    assert.notEqual(en(message), message);
    assert.equal(ru(message), message);
  }
});

test('already translated errors and unknown diagnostics remain intact', () => {
  const translate = translator('en');
  assert.equal(translate('HTTP 503'), 'HTTP 503');
  const translated = english['Контур не должен пересекать сам себя.'];
  assert.equal(translate(translated), translated);
});
