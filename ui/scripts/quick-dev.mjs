import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const [, , mode, cargo] = process.argv;
const desktop = mode.toLowerCase() === 'desktop';
const name = desktop ? 'vcore-cowork-desktop' : 'vcore-server';
const ui = fileURLToPath(new URL('../', import.meta.url));
const root = path.dirname(path.resolve(ui));
const started = performance.now();
let child;
let server;

// Keep Cargo's freshness checks, including build scripts, features and resources.
// Read the actual executable path so custom target directories work too.
async function build() {
  const args = ['build', '-p', name, '--bin', name, '--message-format=json-render-diagnostics'];
  if (desktop) args.push('--no-default-features');
  child = spawn(cargo, args, { cwd: root, stdio: ['inherit', 'pipe', 'inherit'] });
  let executable;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    if (!line.startsWith('{') || !line.includes('"executable"')) return;
    const event = JSON.parse(line);
    if (event.reason === 'compiler-artifact' && event.target.name === name && event.executable) {
      executable = event.executable;
    }
  });
  const [code] = await once(child, 'close');
  if (code !== 0 || !executable) throw new Error(`Cargo failed to build ${name} (exit ${code}).`);
  return executable;
}

async function startUI() {
  process.chdir(ui);
  const { createServer } = await import('vite');
  await import('./quick-emulator.mjs');
  server = await createServer();
  await server.listen();
  server.printUrls();
  server.bindCLIShortcuts({ print: true });
}

function stopChild() {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
  }
}

process.on('exit', stopChild);
process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

try {
  console.log(`[dev-quick] Starting Vite and building ${name} in parallel...`);
  const [exe] = await Promise.all([build(), startUI()]);
  console.log(`[dev-quick] Launching ${name} after ${Math.round(performance.now() - started)} ms. Press Ctrl+C to stop both.`);
  // Match Cargo's Windows DLL search path when starting the emitted binary.
  process.env.PATH = [path.join(path.dirname(exe), 'deps'), path.dirname(exe), process.env.PATH].join(path.delimiter);
  child = spawn(exe, [], { cwd: root, stdio: 'inherit' });
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
} catch (error) {
  console.error('[dev-quick]', error.message);
  // The other startup promise may still be opening a listener or compiling.
  process.exit(1);
} finally {
  await server?.close();
}
