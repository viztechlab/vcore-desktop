import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';

const [base, thread] = process.argv.slice(2);
const root = fileURLToPath(new URL('../', import.meta.url));
const server = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ channel: process.env.VCORE_TEST_BROWSER || 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  const windows = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.url().endsWith('/message-sync') && request.method() === 'POST')
      windows.push(request.postDataJSON().window);
  });
  await page.addInitScript(
    ({ base, thread }) => {
      localStorage.setItem('vcore.apiBase', base);
      localStorage.setItem('vcore.viewMode', 'chat');
      localStorage.setItem('vcore.lastThread', thread);
    },
    { base, thread },
  );
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  try {
    const earlier = page.getByRole('button', { name: 'Load earlier messages', exact: true });
    await earlier.waitFor({ timeout: 10000 });
    assert.ok(windows.length && windows.every((size) => size === 20));
    const more = page.waitForResponse(
      (r) =>
        r.url().endsWith('/message-sync') &&
        r.request().method() === 'POST' &&
        r.request().postDataJSON().window === 120,
    );
    await earlier.click();
    const pageData = await (await more).json();
    assert.equal(pageData.order.length, 120);
    assert.equal(pageData.rows.length, 100);
    assert.equal(pageData.older, true);
    await page.getByRole('button', { name: 'Load all', exact: true }).click();
    await earlier.waitFor({ state: 'detached', timeout: 15000 });
    assert.ok(windows.includes(undefined));
    await page.reload();
    await earlier.waitFor({ timeout: 10000 });
    const search = page.getByRole('button', { name: 'Search messages', exact: true }).first();
    await search.click({ timeout: 5000 });
    await earlier.waitFor({ state: 'detached', timeout: 15000 });
    assert.deepEqual(errors, []);
    console.log('Desktop history loading passed', windows);
  } catch (error) {
    console.error(windows, errors.slice(0, 3), (await page.innerText('body')).slice(0, 250));
    throw error;
  }
} finally {
  await browser.close();
  await server.close();
}
