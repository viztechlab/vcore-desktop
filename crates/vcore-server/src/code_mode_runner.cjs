// Minimal Code Mode runner for Automation `code` actions.
// Runs user JavaScript inside a node:vm context with only state/input/fetch
// and bounded console capture. No require/process/fs are exposed.
const vm = require('node:vm');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', async () => {
  let req;
  try {
    req = JSON.parse(raw || '{}');
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'Invalid request JSON' }));
    return;
  }
  const logs = [];
  const fmt = (value) => {
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  };
  const consoleProxy = {
    log: (...a) => logs.push(a.map(fmt).join(' ')),
    info: (...a) => logs.push(a.map(fmt).join(' ')),
    warn: (...a) => logs.push(a.map(fmt).join(' ')),
    error: (...a) => logs.push(a.map(fmt).join(' ')),
  };
  const initialState = req.state && typeof req.state === 'object' ? req.state : {};
  const state = JSON.parse(JSON.stringify(initialState));
  const sandbox = {
    state,
    input: req.input === undefined ? null : req.input,
    console: consoleProxy,
    fetch: globalThis.fetch,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  try {
    const context = vm.createContext(sandbox);
    const wrapped = `(async () => {\n${String(req.code || '')}\n})()`;
    const script = new vm.Script(wrapped, { filename: 'automation-code.js' });
    const promise = script.runInContext(context, { timeout: Number(req.syncTimeoutMs) || 10000 });
    const result = await promise;
    process.stdout.write(JSON.stringify({
      ok: true,
      result: result === undefined ? null : result,
      state: sandbox.state,
      logs,
    }));
  } catch (err) {
    process.stdout.write(JSON.stringify({
      ok: false,
      error: String((err && err.stack) || err),
      logs,
    }));
  }
});
