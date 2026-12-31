import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-run-controls',
  plugins: [
    {
      name: 'run-controls-test',
      resolveId(id) {
        if (id === '/test-entry.js') return id;
      },
      load(id) {
        if (id === '/test-entry.js')
          return "export { createElement } from 'react'; export { createRoot } from 'react-dom/client'; export { RunControls } from '/src/components/RunControls.tsx';";
      },
    },
  ],
  appType: 'custom',
  optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-runtime'] },
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  esbuild: { jsx: 'automatic' },
});
server.middlewares.use((req, res, next) => {
  if (!req.url.startsWith('/run-controls-test')) return next();
  res.setHeader('Content-Type', 'text/html');
  res.end('<div id="root"></div>');
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.env.VCORE_TEST_BROWSER || 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/run-controls-test');
  await page.evaluate(async () => {
    const { RunControls, createRoot, createElement } = await import('/test-entry.js');
    window.calls = [];
    createRoot(document.querySelector('#root')).render(
      createElement(RunControls, {
        settings: { alwaysAllowedTools: ['edit'] },
        lab: {
          models: ['alpha', 'beta'].map((id) => ({
            id,
            name: id,
            modelId: id + '-model',
            providerType: 'openai',
          })),
          list: async () => [{ id: 'a', description: 'First change', base: 'abcdef12', path: 'tmp/a' }],
          merge: async (ids, digest) => {
            window.calls.push([ids, digest || 'preview']);
            return { applied: !!digest, digest: 'hash', patch: '+added', files: ['test.txt'] };
          },
          benchmark: async (ids, prompt, expected) => {
            window.calls.push([ids, prompt, expected]);
            return [
              {
                id: 'alpha',
                name: 'alpha',
                model: 'alpha-model',
                durationMs: 10,
                usd: 0.0001,
                matched: true,
                answer: 'yes',
              },
            ];
          },
        },
        refresh: async () => {},
        fork: (id) => window.calls.push('fork ' + id),
        review: () => window.calls.push('review'),
        activity: [{ id: 'other', title: 'Build', waiting: true }],
        messages: [1, 2].map((step) => ({
          id: String(step),
          createdAt: new Date().toISOString(),
          senderType: 'assistant',
          status: step === 2 ? 'failed' : 'sent',
          content: 'Recorded ' + step,
          metadataJson: {
            harness: {
              runId: 'run',
              step,
              instructions: ['AGENTS.md'],
              usage: { calls: step, tokens: 20, seconds: 1, cost: { usd: step * 0.01, lines: [] } },
            },
          },
        })),
        save: async (value) => window.calls.push(value),
        resume: () => window.calls.push('resume'),
        worktree: async () => window.calls.push('worktree'),
        open: (id) => window.calls.push(id),
      }),
    );
  });
  page.setDefaultTimeout(5000);
  const click = (text) => page.getByText(text, { exact: true }).click();
  await click('Run settings');
  await page.locator('[name="isolateSubagents"]').check();
  await page.locator('[name="steps"]').fill('3');
  await page.locator('[name="rules"]').fill('invalid');
  await click('Save settings');
  await page.getByText(/Use one rule/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.locator('[name="rules"]').fill('deny edit src/*');
  await page.locator('[name="verificationAttempts"]').fill('2');
  await click('Save settings');
  await page.getByText(/Enter a verification command/).waitFor();
  await page.locator('[name="verification"]').fill('npm test');
  await click('Save settings');
  await page.getByText('Saved for the next run.').waitFor();
  await click('Step replay · 2');
  await click('Previous');
  await page.getByText('Recorded 1', { exact: true }).waitFor();
  await click('Next');
  await page.getByText('Recorded 2', { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.calls);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].steps, 3);
  assert.equal(calls[0].verificationAttempts, 2);
  assert.equal(calls[0].verification, 'npm test');
  assert.deepEqual(calls[0].toolRules, [{ action: 'deny', tool: 'edit', resource: 'src/*' }]);
  await click('Previous');
  await click('Review and hand off');
  assert.match(await page.getByLabel('Handoff summary').inputValue(), /Recorded 1/);
  await click('Fork at this step');
  await click('Review Git changes');
  await click('Review state and resume');
  await click('Isolated Git workspace');
  await click('Create worktree and open chat');
  await click('Active chats · 1');
  await click('Build');
  assert.deepEqual(await page.evaluate(() => window.calls.slice(1)), [
    'fork 1',
    'review',
    'resume',
    'worktree',
    'other',
  ]);
  await click('Saved tool approvals · 1');
  await click('Revoke');
  await page.getByText('Revoked approval for edit.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { revokeTool: 'edit' });
  assert.equal(calls[0].isolateSubagents, true);
  await click('Compare runs · 1');
  await page.getByText('Estimated cost · $0.020000 across 1 of 1 runs').waitFor();
  await click('Review subagents');
  await page.getByText('First change').click();
  await click('Preview merge');
  await page.getByText('+added', { exact: true }).waitFor();
  await click('Apply reviewed changes');
  await page.getByText(/Applied .*test.txt/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.slice(-2)), [
    [['a'], 'preview'],
    [['a'], 'hash'],
  ]);
  await click('Model rates');
  await page.locator('[name="alpha-input"]').fill('0');
  await page.locator('[name="alpha-output"]').fill('2');
  await click('Save rates');
  await page.getByText('Model rates saved.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), {
    modelRates: { alpha: { model: 'alpha-model', input: 0, output: 2 } },
  });
  await click('Model benchmark');
  await page.getByRole('checkbox', { name: 'alpha · alpha-model' }).check();
  await page.getByRole('checkbox', { name: 'beta · beta-model' }).check();
  await page.getByLabel('Benchmark prompt').fill('Say yes');
  await page.getByLabel('Expected text').fill('yes');
  await click('Run benchmark');
  await page.getByText('Match', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), [['alpha', 'beta'], 'Say yes', 'yes']);
  await page.getByLabel('Benchmark prompt').fill('Changed');
  await page.getByText('Match', { exact: true }).waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log('Run controls passed.');
} finally {
  await browser?.close();
  await server.close();
}
