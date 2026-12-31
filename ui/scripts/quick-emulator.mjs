import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Only quick dev uses this cache. Production builds always stage the full catalogue.
const ui = fileURLToPath(new URL('../', import.meta.url));
const cache = path.join(ui, '.vite/emulator-files.json');
const output = path.join(ui, 'public/emulatorjs');

function snapshot(relative) {
  const dir = path.join(ui, relative);
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir, { recursive: true }).sort().map((name) => {
    const stat = fs.statSync(path.join(dir, name), { bigint: true });
    return [name, Number(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)];
  });
}

const inputs = [
  fs.readFileSync(path.join(ui, 'scripts/emulator.mjs'), 'utf8'),
  fs.readFileSync(path.join(ui, 'package.json'), 'utf8'),
  snapshot('node_modules/@emulatorjs'),
];
const stamp = () => JSON.stringify([inputs, snapshot('public/emulatorjs')]);
if (!fs.existsSync(output) || !fs.existsSync(cache) || fs.readFileSync(cache, 'utf8') !== stamp()) {
  await import('./emulator.mjs');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, stamp());
}
