import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'vite';

test('default LiDAR survives legacy profiles and explicit opt-out survives reload and sync', async () => {
  const previous = globalThis.localStorage;
  const values = new Map([['osm3d.plugins', '[]']]);
  globalThis.localStorage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
  let vite;
  const load = async () => {
    await vite?.close();
    vite = await createServer({configFile:false, server:{middlewareMode:true, ws:false, watch:null}, appType:'custom'});
    return vite.ssrLoadModule('/src/plugins.ts');
  };
  const enabled = api => api.pluginEntries().some(e => e.manifest.id === 'lidar-prototype');
  try {
    let api = await load();
    assert.equal(enabled(api), true);
    api.applyPluginsSetting(undefined);
    assert.equal(enabled(api), true);
    api.applyPluginsSetting('');
    assert.equal(enabled(api), true);
    api.enableCatalog('lidar-prototype', false);
    assert.equal(enabled(api), false);
    const disabled = api.pluginsSetting();
    assert.equal(disabled, '!lidar-prototype');
    api = await load();
    assert.equal(enabled(api), false);
    api.applyPluginsSetting(disabled);
    assert.equal(enabled(api), false);
    api.enableCatalog('lidar-prototype', true);
    assert.equal(enabled(api), true);
    api.applyPluginsSetting(disabled);
    assert.equal(enabled(api), false);
    api.applyPluginsSetting('lidar-prototype');
    assert.equal(enabled(api), true);
    api = await load();
    assert.equal(enabled(api), true);
  } finally {
    await vite?.close();
    if (previous === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous;
  }
});
