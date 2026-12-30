const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright-core');

test('Streaming chat keeps committed text, drains the last chunk and cancels on unmount', async t => {
  const bundle = buildSync({
    stdin: {
      loader: 'tsx', resolveDir: require('node:path').resolve(__dirname, '..'),
      contents: `
        import React, { StrictMode } from 'react';
        import { flushSync } from 'react-dom';
        import { createRoot } from 'react-dom/client';
        import { usePacedContent } from './src/lib/usePacedContent';
        const root = createRoot(document.body.appendChild(document.createElement('div')));
        function Message({ text, live }) {
          const paced = usePacedContent(text, live);
          return <span data-ink={paced.ink}>{paced.text}</span>;
        }
        window.render = (text, live) => flushSync(() => root.render(
          <StrictMode><Message text={text} live={live}/></StrictMode>
        ));
        window.removeMessage = () => root.unmount();
      `,
    },
    bundle: true, write: false,
  });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const message = page.locator('span');
  await page.evaluate(() => render('Complete', false));
  assert.equal(await message.textContent(), 'Complete');
  const text = 'Here is **some text** in a long streaming reply. '.repeat(3);
  const initial = await page.evaluate(value => {
    render(value, true);
    return document.querySelector('span').textContent;
  }, text);
  assert.ok(text.startsWith(initial) && initial.length < text.length);
  await page.clock.runFor(100);
  const next = await message.textContent();
  assert.ok(next.startsWith(initial) && next.length > initial.length);
  await page.evaluate(value => render(value + 'Final.', false), text);
  await page.clock.runFor(200);
  assert.equal(await message.textContent(), text + 'Final.');
  assert.equal(await message.getAttribute('data-ink'), 'false');
  await page.evaluate(value => { render(value, true); render('Retry', true); }, text);
  assert.equal(await message.textContent(), 'Retry');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(value => render(value, true), text);
  assert.equal(await message.textContent(), text);
  assert.equal(await message.getAttribute('data-ink'), 'false');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(value => { render(value + 'more', true); removeMessage(); }, text);
  await page.clock.runFor(300);
  assert.equal(await message.count(), 0);
  assert.deepEqual(errors, []);
});
