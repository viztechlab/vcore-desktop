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
    assert.ok(windows.length && windows.every((size) => size === 100));
    const more = page.waitForResponse(
      (r) =>
        r.url().endsWith('/message-sync') &&
        r.request().method() === 'POST' &&
        r.request().postDataJSON().window === 200,
    );
    await earlier.click();
    const pageData = await (await more).json();
    assert.equal(pageData.order.length, 200);
    assert.equal(pageData.rows.length, 100);
    assert.equal(pageData.older, true);
    await page.getByRole('button', { name: 'Load all', exact: true }).click();
    await earlier.waitFor({ state: 'detached', timeout: 15000 });
    assert.ok(windows.includes(undefined));
    await page.reload();
    await earlier.waitFor({ timeout: 10000 });
    const group = page.getByRole('button', { name: /^\d+ turns \(1-1\d\d\)$/ }).first();
    await group.waitFor({ timeout: 8000 });
    const message = i => page.locator('[data-message-id="msg_0000001000'+String(i).padStart(16,'0')+'"]');
    await group.click();
    const latest = page.getByRole('button', { name: 'Back to latest', exact:true });
    await latest.waitFor();
    await message(0).waitFor();
    await page.waitForFunction(() => {
      const top = document.querySelector('[data-chat-scroll]').getBoundingClientRect().top;
      const node = document.querySelector('[data-message-id="msg_00000010000000000000000000"]');
      return node && Math.abs(node.getBoundingClientRect().top-top)<70;
    }, undefined, {timeout:5000});
    await latest.click();
    await message(999).waitFor();
    await group.hover();
    await page.locator('div.fixed.z-40 button').filter({hasText:/2 x{20}/}).first().click({timeout:5000});
    await message(2).waitFor();
    await latest.click();
    await page.getByRole('button', { name:'Search messages', exact:true }).first().click();
    const search = page.getByPlaceholder('Search messages…');
    const response = page.waitForResponse(r=>r.url().endsWith('/history') &&
      r.request().method()==='POST' && r.request().postDataJSON().query==='needleinside');
    await search.fill('needleinside');
    const matches = await (await response).json();
    assert.equal(matches.length,1);
    assert.equal(matches[0].index,51);
    await page.locator('[data-minimap-item-index="0"]').click();
    await message(50).waitFor();
    assert.ok(!windows.slice(windows.lastIndexOf(100)).includes(undefined));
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
