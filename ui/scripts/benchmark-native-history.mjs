import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';

const [base, thread, count] = process.argv.slice(2);
const password = process.env.BENCH_PASSWORD;
const root = fileURLToPath(new URL('../', import.meta.url));
const server = password
  ? null
  : await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ channel: process.env.VCORE_TEST_BROWSER || 'chrome' });
try {
  const page = await browser.newPage(
    password ? { httpCredentials: { username: 'opencode', password, origin: base } } : {},
  );
  page.setDefaultTimeout(10000);
  if (password) {
    await page.goto(base);
    // The OpenCode canvas receives clicks over its accessibility tree.
    await page.getByText('Use password', { exact: true }).click({ force: true });
    await page.waitForTimeout(300);
    await page.locator('input[type=text]').click({ force: true });
    await page.keyboard.press('Control+a');
    await page.keyboard.type(base);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(100);
    await page.keyboard.type(password);
    await page.getByText('Connect', { exact: true }).click({ force: true });
    await page.getByRole('button', { name: 'Search sessions' }).waitFor();
  } else {
    await page.addInitScript(
      ({ base, thread }) => {
        localStorage.setItem('vcore.apiBase', base);
        localStorage.setItem('vcore.viewMode', 'chat');
        localStorage.setItem('vcore.lastThread', thread);
      },
      { base, thread },
    );
  }
  const url = password ? base + '/?session=' + thread : 'http://127.0.0.1:' + server.httpServer.address().port;
  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const elapsed = await page.waitForFunction(
      ({ selector, needle }) => {
        const text = document.querySelector(selector)?.innerText;
        if (text?.includes(needle)) return performance.now();
      },
      {
        selector: password ? '[role=tabpanel]' : '[data-chat-scroll]',
        needle: Number(count) - 1 + ' ' + 'x'.repeat(32),
      },
    );
    if (i) samples.push(Math.round(await elapsed.jsonValue()));
  }
  console.log(
    password ? 'OpenCode' : 'VCORE',
    count,
    'app reload ms',
    samples,
    'median',
    samples.toSorted((a, b) => a - b)[2],
  );
} finally {
  await browser.close();
  await server?.close();
}
