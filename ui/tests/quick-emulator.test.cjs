const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

test('quick dev reuses the catalogue and restages changed inputs or damaged outputs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-emulator-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'node_modules/@emulatorjs/core-test', 'public/emulatorjs']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.copyFileSync(path.join(__dirname, '../scripts/quick-emulator.mjs'), path.join(root, 'scripts/quick-emulator.mjs'));
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  const stage = () => execFileSync(process.execPath, ['scripts/quick-emulator.mjs'], { cwd: root });
  write('package.json', '{}');
  write('scripts/emulator.mjs', `
    import fs from 'node:fs';
    fs.appendFileSync('runs', 'x');
    fs.copyFileSync('node_modules/@emulatorjs/core-test/core.data', 'public/emulatorjs/core.data');
  `);
  write('node_modules/@emulatorjs/core-test/core.data', 'first');
  stage();
  stage();
  assert.equal(fs.readFileSync(path.join(root, 'runs'), 'utf8'), 'x');
  write('node_modules/@emulatorjs/core-test/core.data', 'second');
  stage();
  const output = path.join(root, 'public/emulatorjs/core.data');
  assert.equal(fs.readFileSync(output, 'utf8'), 'second');
  fs.unlinkSync(output);
  stage();
  assert.equal(fs.readFileSync(output, 'utf8'), 'second');
  write('public/emulatorjs/core.data', 'broken output');
  stage();
  assert.equal(fs.readFileSync(output, 'utf8'), 'second');
});
