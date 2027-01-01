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
    const root = createRoot(document.querySelector('#root'));
    window.showProvider = (providerType, groupMode) =>
      root.render(
        createElement(RunControls, {
          settings: { alwaysAllowedTools: ['edit'], agyMode: groupMode ? 'group' : undefined },
          providerType,
          agyWorkspace: { name: 'Fixture', groupMode, openTerminal: () => window.calls.push('open-terminal') },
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
  await page.evaluate(() => window.showProvider('openai'));
  await page.getByText('Agent run', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Antigravity/).count(), 0);
  await page.evaluate(() => window.showProvider('antigravity', 'hybrid'));
  await page.getByText('Antigravity · Hybrid').waitFor();
  await page.evaluate(() => window.showProvider('antigravity', 'mcp'));
  await page.getByText('Antigravity · VCORE MCP').waitFor();
  await page.evaluate(() => window.showProvider('openai_codex'));
  await page.getByText(/Antigravity/).waitFor({ state: 'detached' });
  await page.evaluate(() => window.showProvider('antigravity'));
  const click = (text) => page.getByText(text, { exact: true }).click();
  const section = (name) =>
    page
      .getByRole('navigation', { name: 'Agent run sections' })
      .getByRole('button', { name, exact: true })
      .click();
  await section('Overrides');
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
  await section('History');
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
  await section('Run');
  await click('Review state and resume');
  await section('Git');
  await click('Isolated Git workspace');
  await click('Create worktree and open chat');
  await section('Overrides');
  assert.deepEqual(await page.evaluate(() => window.calls.slice(1)), ['fork 1', 'review', 'resume', 'worktree']);
  await click('Saved tool approvals · 1');
  await click('Revoke');
  await page.getByText('Revoked approval for edit.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { revokeTool: 'edit' });
  assert.equal(calls[0].isolateSubagents, true);
  await section('History');
  await click('Compare runs · 1');
  await page.getByText('Estimated cost · $0.020000 across 1 of 1 runs').waitFor();
  await section('Git');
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
  await section('Overrides');
  await click('Model rates');
  await page.locator('[name="alpha-input"]').fill('0');
  await page.locator('[name="alpha-output"]').fill('2');
  await click('Save rates');
  await page.getByText('Model rates saved.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), {
    modelRates: { alpha: { model: 'alpha-model', input: 0, output: 2 } },
  });
  await section('Lab');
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
  await page.evaluate(async () => {
    const { createRoot, createElement } = await import('/test-entry.js');
    const { ToolCallsGroup } = await import('/src/components/ToolCallsGroup.tsx');
    const { buildDesktopTurnFeed } = await import('/src/components/TurnWorkFold.tsx');
    const el = document.createElement('div');
    el.id = 'activity';
    document.body.append(el);
    const root = createRoot(el);
    const step = {
      id: 'a',
      name: 'agy_step',
      args: {
        location: 'Windows / Fixture',
        tool: 'replace_file_content',
        stepIndex: 2,
        parameters: { TargetFile: 'src/test.ts', TargetContent: 'before', ReplacementContent: 'after' },
      },
      status: 'running',
    };
    const completed = {
      ...step,
      status: 'ok',
      durationMs: 300,
      result: { output: 'Applied successfully', usage: { input_tokens: 12, output_tokens: 3 } },
    };
    const child = {
      id: 'b',
      name: 'agy_step',
      args: { location: 'Windows / Fixture', tool: 'subagent', stepIndex: 3 },
      status: 'ok',
      result: { subagents: [{ name: 'Reviewer', role: 'Verify changes' }] },
    };
    const message = {
      id: 'm',
      senderType: 'assistant',
      status: 'streaming',
      content: 'Final answer',
      toolCallsJson: [step],
    };
    const feed = buildDesktopTurnFeed([message], { m: [completed] });
    if (!feed.some((item) => item.kind === 'message' && item.message.id === 'm'))
      throw new Error('Final text hidden');
    window.showActivity = (calls, live) =>
      root.render(createElement(ToolCallsGroup, { toolCalls: calls, live, openChange: () => {} }));
    window.showActivity([step], true);
    window.finishActivity = () => window.showActivity(JSON.parse(JSON.stringify([completed, child])), true);
  });
  const activity = page.locator('#activity');
  await activity.locator('summary').first().click();
  await activity.getByText(/replace_file_content .* Running/).waitFor();
  await page.evaluate(() => window.finishActivity());
  await activity.getByText('Fragment diff').waitFor();
  await activity.getByText('Applied successfully').waitFor();
  await activity.getByText(/300 ms .*15 tokens/).waitFor();
  await activity.locator('summary').nth(1).click();
  await activity.getByText('Reviewer', { exact: true }).click();
  await activity.getByText('Verify changes').waitFor();
  await section('Run');
  await click('Antigravity · Native');
  await click('Open remote terminal');
  assert.equal(await page.evaluate(() => window.calls.at(-1)), 'open-terminal');
  await page.getByTitle('Native', { exact: true }).click();
  await page
    .locator('div.font-medium')
    .filter({ hasText: /^VCORE MCP$/ })
    .click();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { agyMode: 'mcp', agyLocalMcp: null });
  await page.getByTitle('Native', { exact: true }).click();
  await click('Hybrid');
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), { agyMode: 'hybrid', agyLocalMcp: null });
  await page.evaluate(async () => {
    const { createRoot, createElement } = await import('/test-entry.js');
    const { AgyMode } = await import('/src/components/RemoteAgySetup.tsx');
    const el = document.createElement('div');
    el.id = 'local-mode';
    document.body.append(el);
    const root = createRoot(el);
    window.renderMode = (remote, settings, running = false) =>
      root.render(
        createElement(AgyMode, {
          workspace: remote ? { name: 'Fixture', openTerminal: () => {} } : { name: 'this device' },
          settings,
          running,
          save: async (patch) => window.renderMode(remote, patch),
        }),
      );
    window.renderMode(true, { agyLocalMcp: true });
  });
  const localMode = page.locator('#local-mode');
  await localMode.getByText('Antigravity · VCORE MCP').click();
  await page.evaluate(() => window.renderMode(false, { agyLocalMcp: true }));
  await localMode.getByText(/AGY runs in the local project/).waitFor();
  assert.equal(await localMode.getByText('Open remote terminal').count(), 0);
  for (const [current, next] of [
    ['Native', 'Hybrid'],
    ['Hybrid', 'VCORE MCP'],
    ['VCORE MCP', 'Native'],
  ]) {
    await localMode.getByTitle(current, { exact: true }).click();
    await page
      .locator('body')
      .locator('div.font-medium')
      .filter({ hasText: new RegExp('^' + next + '$') })
      .click();
    await localMode.getByText('Antigravity · ' + next).waitFor();
  }
  const commands = await page.evaluate(async () => {
    const { createRoot, createElement } = await import('/test-entry.js');
    const { RemoteAgySetup, setupCommand } = await import('/src/components/RemoteAgySetup.tsx');
    const el = document.createElement('div');
    document.body.append(el);
    createRoot(el).render(
      createElement(RemoteAgySetup, {
        host: { name: 'Win fixture', transport: 'exe' },
        online: true,
        start: (action) => window.calls.push(action),
      }),
    );
    return ['ssh', 'exe'].map((kind) => ['check', 'install', 'login'].map((action) => setupCommand(kind, action)));
  });
  await click('Antigravity setup · Win fixture');
  await click('Check status');
  await click('Install AGY');
  await click('Sign in');
  assert.deepEqual(await page.evaluate(() => window.calls.slice(-3)), ['check', 'install', 'login']);
  for (const [check, install, login] of commands) {
    assert.match(check, /login --status/);
    assert.match(install, /https:\/\/antigravity\.google\/cli\/install\.(ps1|sh)/);
    assert.match(login, /login --no-browser/);
    assert.doesNotMatch(login, /Invoke-Expression|curl /);
  }
  for (const transport of ['exe', 'ssh']) {
    await page.evaluate(async (transport) => {
      const { createRoot, createElement } = await import('/test-entry.js');
      const { TerminalPanel } = await import('/src/components/TerminalPanel.tsx');
      const { vcoreApi } = await import('/src/lib/api.ts');
      vcoreApi.listTasks = async () => ({ tasks: [], inputs: [] });
      vcoreApi.listShells = vcoreApi.listTerminalSessions = async () => [];
      window.inputs = [];
      window.WebSocket = class extends EventTarget {
        static OPEN = 1;
        readyState = 1;
        constructor(url) {
          super();
          this.url = url;
          setTimeout(() => {
            this.dispatchEvent(new Event('open'));
            if (transport === 'exe')
              for (let i = 0; i < 2; i++)
                this.dispatchEvent(
                  new MessageEvent('message', { data: JSON.stringify({ type: 'ready', sessionId: url }) }),
                );
          }, 10);
        }
        send(data) {
          const msg = JSON.parse(data);
          if (msg.type === 'input') window.inputs.push([this.url, msg.data]);
        }
        close() {}
      };
      const el = document.createElement('div');
      el.id = 'terminal-' + transport;
      document.body.append(el);
      window.terminalRoot = createRoot(el);
      window.terminalRoot.render(
        createElement(TerminalPanel, {
          threadId: 'fixture',
          focus: null,
          serverOnline: true,
          defaultRemote: 'host',
          remoteWorkspaces: [{ id: 'host', transport, name: 'Terminal fixture' }],
        }),
      );
    }, transport);
    const terminal = page.locator('#terminal-' + transport);
    await terminal.getByText('Antigravity setup · Terminal fixture').click({ timeout: 5000 });
    await terminal.getByText('Sign in', { exact: true }).click();
    await page.waitForFunction(() => window.inputs.length > 0, null, { timeout: 5000 });
    const inputs = await page.evaluate(() => {
      window.terminalRoot.unmount();
      return window.inputs;
    });
    assert.equal(inputs.length, 1);
    const params = new URL(inputs[0][0]).searchParams;
    assert.equal(params.get('ws'), 'host');
    assert.equal(params.get('threadId'), 'fixture');
    assert.equal(params.has('session'), false);
    assert.equal(params.get('shell'), transport === 'exe' ? 'powershell.exe' : 'bash');
    assert.equal(inputs[0][1], commands[transport === 'exe' ? 1 : 0][2] + '\r');
  }
  await page.evaluate(async () => {
    const { createRoot, createElement } = await import('/test-entry.js');
    const { AgentSettings } = await import('/src/components/AgentSettings.tsx');
    const el = document.createElement('div');
    el.id = 'defaults';
    document.body.append(el);
    const layers = { global: { agyMode: 'mcp', steps: 8 }, project: {} };
    window.fetch = async (url, init) => {
      if (!url.includes('/agent-defaults')) throw new Error('Unexpected request ' + url);
      const scope = url.includes('?project=abc') ? 'project' : 'global';
      if (init.method === 'PUT') {
        layers[scope] = JSON.parse(init.body);
        window.calls.push([scope, layers[scope]]);
      }
      return Response.json({
        overrides: layers[scope],
        global: layers.global,
        values: { ...layers.global, ...layers[scope] },
      });
    };
    createRoot(el).render(
      createElement(AgentSettings, { projects: [{ id: 'abc', name: 'Sample project' }], providers: [] }),
    );
  });
  const defaults = page.locator('#defaults');
  await defaults.getByText('Execution and permissions').waitFor();
  assert.equal(await defaults.getByText(/Antigravity/).count(), 0);
  assert.equal(await defaults.locator('[name=steps]').inputValue(), '8');
  await defaults.getByLabel('Default scope').click();
  await click('Sample project');
  await defaults.getByText('Set the project permission mode in Edit project.').waitFor();
  await defaults.locator('[name=subagentConcurrency]').fill('2');
  await defaults.getByText('Save settings', { exact: true }).click();
  await defaults.getByText('Saved for new chats.').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['project', { subagentConcurrency: 2 }]);
  await defaults.getByText('Reset agent overrides to global defaults').click();
  await page.waitForFunction(() => JSON.stringify(window.calls.at(-1)) === '["project",{}]');
  await page.evaluate(async () => {
    const { createRoot, createElement } = await import('/test-entry.js');
    const { ProviderGroupModal } = await import('/src/components/ProviderGroupModal.tsx');
    const { vcoreApi } = await import('/src/lib/api.ts');
    vcoreApi.updateProviderGroup = async (id, patch) => window.calls.push([id, patch.agyDefaultMode]);
    vcoreApi.syncProviderGroup = async () => ({});
    window.fetch = async () => Response.json({});
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    window.showGroup = (providerType) =>
      root.render(
        createElement(ProviderGroupModal, {
          open: true,
          group: { id: providerType, name: 'Fixture group', providerType, agyDefaultMode: 'hybrid' },
          existingModels: [],
          onClose: () => {},
          onSaved: async () => {},
        }),
      );
    window.showGroup('antigravity');
  });
  const modePicker = page.getByLabel('Default Antigravity execution mode');
  await modePicker.getByText('Hybrid').waitFor();
  await modePicker.click();
  await page
    .locator('div.font-medium')
    .filter({ hasText: /^VCORE MCP$/ })
    .click();
  await click('Save & Sync Group');
  await page.waitForFunction(() => window.calls.at(-1)?.[0] === 'antigravity');
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), ['antigravity', 'mcp']);
  await page.evaluate(() => window.showGroup('openai'));
  await modePicker.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Run controls passed.');
} finally {
  await browser?.close();
  await server.close();
}
