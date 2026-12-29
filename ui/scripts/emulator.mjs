// Stage only the desktop catalogue. Never copy ROMs, BIOS, threaded builds or user data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, 'node_modules/@emulatorjs');
const out = path.join(root, 'public/emulatorjs');
const data = path.join(out, 'data');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const cores = Object.keys(pkg.dependencies)
  .filter((k) => k.startsWith('@emulatorjs/core-'))
  .map((k) => k.slice(17));
fs.mkdirSync(path.join(data, 'cores/reports'), { recursive: true });
fs.cpSync(path.join(runtime, 'emulatorjs/data'), data, {
  recursive: true,
  filter: (f) => path.basename(f) !== 'cores',
});
const file = path.join(data, 'loader.js');
const loader = fs.readFileSync(file, 'utf8');
const start = loader.indexOf('if (("undefined" != typeof EJS_DEBUG_XX');
const end = loader.indexOf('const config = {};');
if (start < 0 || end < start) throw Error('Unexpected EmulatorJS loader');
fs.writeFileSync(
  file,
  loader.slice(0, start) +
    'for(const src of scripts) await loadScript(src); await loadStyle("emulator.css");\n' +
    loader.slice(end),
);
for (const core of cores) {
  const folder = path.join(runtime, 'core-' + core);
  for (const file of fs.readdirSync(folder))
    if (file.endsWith('-wasm.data') && !file.includes('-thread-'))
      fs.copyFileSync(path.join(folder, file), path.join(data, 'cores', file));
  const reports = path.join(folder, 'reports');
  if (fs.existsSync(reports)) fs.cpSync(reports, path.join(data, 'cores/reports'), { recursive: true });
}
for (const name of ['emulatorjs', ...cores.map((c) => 'core-' + c)]) {
  for (const file of fs.readdirSync(path.join(runtime, name)))
    if (/^licen[cs]e/i.test(file))
      fs.copyFileSync(path.join(runtime, name, file), path.join(out, name + '-' + file));
}
fs.writeFileSync(path.join(out, 'cores.json'), JSON.stringify(cores));

// The web package normally checks the CDN and can load an alternate core.
// Desktop ships all selected cores and must work offline, including in dev.
const src = path.join(data, 'src/emulator.js');
const js = fs.readFileSync(src, 'utf8');
const cdn = js.indexOf('console.log("File not found, attemping to fetch from emulatorjs cdn.');
const finish = js.indexOf('gotCore(res.data);', cdn);
if (cdn < 0 || finish < cdn) throw Error('Unexpected EmulatorJS core fallback');
fs.writeFileSync(
  src,
  (
    js.slice(0, cdn) +
    'this.startGameError("Missing local core: "+filename);return;}\n' +
    js.slice(finish)
  ).replace('this.checkForUpdates();', 'void 0;'),
);
