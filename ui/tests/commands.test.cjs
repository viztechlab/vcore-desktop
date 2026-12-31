const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildSync } = require('esbuild');
const { resolve } = require('node:path');

const bundle = buildSync({
  stdin: {
    contents: "export * from './composer-intents'; export * from './custom-theme';",
    resolveDir: resolve(__dirname, '../src/lib'),
  },
  platform: 'node', bundle: true, write: false,
});
const helpers = {};
new Function('module', bundle.outputFiles[0].text)(helpers);
const { matchSlashQuery, filterSlashCommands, decodeTheme, themePatch } = helpers.exports;

test('Exact commands win over descriptions and arguments are sent to the agent', () => {
  const commands = [
    { key: 'pair', label: '/pair', description: 'Pair a browser' },
    { key: 'browser', label: '/browser' },
    { key: 'skill:vcore', label: '/vcore' },
    { key: 'skillcmd:vcore:inspect', label: '/vcore inspect' },
  ];
  const visible = text => filterSlashCommands(commands, matchSlashQuery(text)).map(c => c.key);
  assert.deepEqual(visible('/browser'), ['browser']);
  assert.deepEqual(visible('/browser '), []);
  assert.deepEqual(visible('/vcore ins'), ['skillcmd:vcore:inspect']);
  assert.deepEqual(visible('/vcore setup'), []);
  assert.equal(matchSlashQuery('/theme cool blue'), null);
});

test('Only color values reach custom theme preferences and modes are independent', () => {
  const palette = { name: 'Dusk', mode: 'dark', bg: '#111122', fg: '#fafafa', accent: '#88aaee' };
  const decode = patch => decodeTheme(JSON.stringify({ ...palette, ...patch }));
  assert.equal(decode({ glow: 'url(https://example.org)' }), null);
  assert.equal(decode({ fg: 'red' }), null);
  assert.equal(decode({ mode: 'auto' }), null);
  assert.equal(decodeTheme('{'), null);
  const first = themePatch(decode({}), []);
  const second = themePatch(decode({ mode: 'light' }), first.savedThemes);
  const updated = themePatch(decode({ bg: '#101010' }), second.savedThemes);
  assert.equal(updated.savedThemes.length, 2);
  assert.equal(updated.darkBg, '#101010');
  assert.equal(updated.lightBg, undefined);
  assert.equal(updated.savedThemes[1].mode, 'light');
});

test('Wallpaper presets survive saving and reject arbitrary animation code', () => {
  const base = { name: 'Sky', mode: 'dark', bg: '#111122', fg: '#ffffff', accent: '#9999ff' };
  for (const wallpaper of ['stars', 'rain', 'sakura', 'aurora']) {
    const t = decodeTheme(JSON.stringify({ ...base, wallpaper, speed: 'slow' }));
    assert.equal(themePatch(t, []).darkCustom.wallpaper, wallpaper);
    assert.equal(t.speed, 'slow');
  }
  assert.equal(decodeTheme(JSON.stringify({ ...base, wallpaper: 'url(example)' })), null);
  assert.equal(decodeTheme(JSON.stringify({ ...base, speed: 500 })), null);
  assert.equal(decodeTheme(JSON.stringify(base)).wallpaper, undefined);
});

test('Incoming theme cards cannot select stored media or pass arbitrary URLs', () => {
  const base = { name: 'Wave', mode: 'dark', bg: '#121122', fg: '#ffffff', accent: '#8899ee' };
  for (const patch of [
    { wallpaper: 'video', assetId: '00000000-0000-0000-0000-000000000000' },
    { wallpaper: 'image', assetId: 'https://example.org' },
    { wallpaper: 'svg' }, { opacity: -1 }, { opacity: 150 },
  ]) assert.equal(decodeTheme(JSON.stringify({ ...base, ...patch })), null);
});
