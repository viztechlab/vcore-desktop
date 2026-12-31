const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright-core');

// Exercise the actual fence in the agent prompt and the actual Markdown renderer.
// A disposable browser origin supplies IndexedDB without needing a provider or a user profile.
test('Agent SVG renders in isolated image mode and survives a new page', async () => {
  const instructions = readFileSync(resolve(__dirname, '../../crates/vcore-server/src/theme-command.txt'), 'utf8');
  const fence = instructions.match(/```vcore-theme[\s\S]+?```/)[0];
  const bundle = buildSync({
    stdin: {
      resolveDir: resolve(__dirname, '../src'), loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { Markdown } from './components/ChatMarkdown';
        import { ChatWallpaper } from './components/Wallpaper';
        import { readPreferences } from './lib/preferences';
        import { validateSvg } from './lib/custom-theme';
        window.validateSvg = validateSvg;
        const prefs = readPreferences();
        createRoot(document.getElementById('root')).render(prefs.darkCustom
          ? <ChatWallpaper prefs={prefs} /> : <Markdown content={window.themeFixture} />);
      `,
    },
    bundle: true, jsx: 'automatic', write: false,
  });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => route.fulfill({
      contentType: 'text/html', body: '<div id="root"></div>',
    }));
    const open = async () => {
      await page.goto('http://127.0.0.1/');
      await page.evaluate(value => { window.themeFixture = value; }, fence);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const img = page.locator('[data-wallpaper=svg] img[src]');
      await img.waitFor();
      await img.evaluate(el => el.decode());
      assert.equal(await page.locator('#root style, #root script').count(), 0);
    };
    await open();
    assert(await page.evaluate(() => {
      const svg = body => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' + body + '</svg>';
      return !!window.validateSvg(svg('<path fill="url(#gradient)" />')) &&
        ['<script/>', '<foreignObject/>', '<g onclick="run()"/>', '<use href="https://example.org/"/>',
          '<style>path{fill:url(https://example.org/x)}</style>'].every(x => !window.validateSvg(svg(x)));
    }));
    await page.getByText('Save and apply').click();
    await page.getByText('Saved and applied').waitFor();
    await open();
    await page.evaluate(() => { document.documentElement.dataset.reduceMotion = 'on'; });
    await page.waitForFunction(() => decodeURIComponent(document.querySelector('img').src).includes('animation: none'));
  } finally {
    await browser.close();
  }
});
