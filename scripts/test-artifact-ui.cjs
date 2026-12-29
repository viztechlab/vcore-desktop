const { chromium } = require('../ui/node_modules/playwright-core');
const fs = require('node:fs'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const data = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vcore-art-ui-'));
const api = 'http://127.0.0.1:8789';
const server = spawn('target/debug/vcore-server.exe', [], {
  windowsHide: true,
  env: {
    ...process.env,
    VCORE_DATA_DIR: data,
    VCORE_DB_PATH: path.join(data, 'cowork.db'),
    VCORE_PORT: '8789',
    VCORE_MODE: 'local',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--port', '5174', '--host', '127.0.0.1', '--strictPort'],
  { cwd: 'ui', windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] },
);
const remoteHandler = require('../resources/remote-workspace-builder/apps/desktop/remote-workspace/artifact-desktop.js');
const remoteRoot = path.join(data, 'remote');
fs.mkdirSync(remoteRoot);
const agent = require('node:http').createServer(async (req, res) => {
  const p = new URL(req.url, api).pathname;
  const sendJson = (res, code, value) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  if (req.headers.authorization !== 'Bearer demo-remote')
    return sendJson(res, 401, { error: 'Wrong remote token' });
  if (p === '/api/list') return sendJson(res, 200, []);
  if (decodeURIComponent(req.headers['x-artifact-folder']) !== remoteRoot.replaceAll('\\', '/'))
    return sendJson(res, 403, { error: 'Wrong folder' });
  const readBody = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  try {
    await remoteHandler({ req, res, p, root: remoteRoot, directory: data, sendJson, readBody });
  } catch (e) {
    sendJson(res, 400, { error: e.message });
  }
});
async function run() {
  let browser;
  try {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(api + '/health')).ok && (await fetch('http://127.0.0.1:5174')).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    const action = async (op, a = {}) => {
      const res = await fetch(api + '/api/ai-cowork/artifacts/action/' + op, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(a),
      });
      const json = await res.json();
      if (!res.ok) throw Error(JSON.stringify(json));
      return json;
    };
    console.log('Workspaces', (await action('workspaces')).length);
    const { slug } = await action('create', { title: 'Inventory', template: 'crud' });
    await action('release', { slug });
    const { path: link } = await action('preview', { slug, slot: 'live' });
    assert.equal((await fetch(api + link)).status, 200);
    assert.equal((await fetch(api + '/a/' + slug + '/')).status, 404);
    assert.equal((await fetch(api + link + '__vcore/db')).status, 403);
    await action('update', { slug, alias: 'inventory-public', publicEnabled: true });
    const pub = await fetch(api + '/a/inventory-public/');
    assert.equal(pub.status, 200);
    assert.equal((await fetch(pub.url, { method: 'POST' })).status, 403);
    const subRedirect = await fetch(api + '/a/inventory-public/items?view=all', { redirect: 'manual' });
    assert.equal(subRedirect.status, 307);
    assert.match(subRedirect.headers.get('location') || '', /\/items\?view=all$/);
    await action('update', { slug, alias: 'inventory-v2' });
    assert.equal((await fetch(api + '/a/inventory-public/')).status, 200);
    const oldAliasSub = await fetch(api + '/a/inventory-public/items?from=old', { redirect: 'manual' });
    assert.equal(oldAliasSub.status, 307);
    assert.match(oldAliasSub.headers.get('location') || '', /\/items\?from=old$/);
    await action('update', { slug, publicEnabled: false });
    assert.equal((await fetch(pub.url)).status, 403);
    console.log('Private and public Live routes, alias history, revocation OK');
    await new Promise((ok) => agent.listen(0, '127.0.0.1', ok));
    const post = async (endpoint, obj) => {
      const response = await fetch(api + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(obj),
      });
      const json = await response.json();
      assert.equal(response.ok, true, JSON.stringify(json));
      return json;
    };
    const { workspace } = await post('/api/ai-cowork/remote-workspaces', {
      transport: 'exe',
      name: 'Test agent',
      baseUrl: 'http://127.0.0.1:' + agent.address().port,
      token: 'demo-remote',
    });
    const { id: threadId } = await post('/api/remote/' + workspace.id + '/open', { folder: remoteRoot });
    const remote = (op, args) => action(op, { ...args, threadId, remote: true });
    const sample = await remote('create', { title: 'Remote preview', template: 'landing' });
    assert(fs.existsSync(path.join(remoteRoot, 'artifacts', sample.slug, 'app', 'index.html')));
    const live = await remote('release', { slug: sample.slug });
    assert(live.remote && live.releasedId);
    const remoteUrl = await remote('preview', { slug: sample.slug, slot: 'live' });
    const response = await fetch(api + remoteUrl.path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Remote preview/);
    await remote('stop', { slug: sample.slug, slot: 'live' });
    console.log('Remote action, snapshot and proxy OK');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1350, height: 900 } });
    page.setDefaultTimeout(12000);
    await page.addInitScript((api) => {
      if (window !== window.top) return;
      localStorage.setItem('vcore.apiBase', api);
      localStorage.setItem('vcore.viewMode', 'studio');
    }, api);
    page.on('pageerror', (e) => console.error(e.message));
    const failures = [];
    page.on('response', (res) => {
      if (res.status() >= 400) {
        const path = new URL(res.url()).pathname;
        console.error('HTTP', res.status(), path);
        if (path.includes('/artifacts/') || path.startsWith('/a/')) failures.push(path);
      }
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().slice(0, 220));
    });
    await page.goto('http://127.0.0.1:5174');
    const click = async (name) => page.getByRole('button', { name, exact: true }).first().click();
    try {
      await click('Artifacts');
      await click('New artifact');
      const dialog = page.getByRole('dialog', { name: 'New artifact' });
      const title = dialog.getByLabel('Title');
      await title.fill('Hello');
      const box = await title.boundingBox();
      await page.mouse.move(box.x + 8, box.y + 8);
      await page.mouse.down();
      await page.mouse.move(20, 20, { steps: 8 });
      await page.mouse.up();
      assert(await dialog.isVisible());
      await page.mouse.click(20, 20);
      await dialog.waitFor({ state: 'hidden' });
      await click('New artifact');
      await title.fill('Hello');
      await click('Create artifact');
      await click('Start');
      const frame = page.frameLocator('iframe[title="Artifact preview"]');
      await frame.getByRole('heading', { name: 'Hello' }).waitFor();
      await page.locator('.art-panel').getByRole('button', { name: 'Artifacts', exact: true }).click();
      await page.getByText('Inventory', { exact: true }).first().click();
      await page
        .locator('.art-box')
        .filter({ hasText: 'Live running' })
        .getByText('Preview', { exact: true })
        .click();
      await frame.getByRole('heading', { name: 'Items' }).waitFor();
      await frame.locator('input[name=title]').fill('Tablet');
      await frame.locator('input[name=title]').press('Enter');
      await frame.getByText('Tablet', { exact: true }).waitFor();
      assert.deepEqual(failures, []);
      console.log('Modal drag, HTML Dev, Live CRUD OK');
    } catch (e) {
      console.error((await page.locator('body').innerText()).slice(-1200));
      throw e;
    }
  } finally {
    await browser?.close();
    agent.close();
    remoteHandler.shutdown();
    server.kill();
    vite.kill();
    await new Promise((r) => setTimeout(r, 1200));
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10 });
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
