// Run with node scripts/database-studio.test.mjs from ui/. No customer data is used.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const server = await createServer({
  configFile: false,
  cacheDir: 'node_modules/.vite-database-studio',
  plugins: [
    tailwindcss(),
    {
      name: 'database-studio-test',
      resolveId(id) {
        if (id === '/db-entry.js') return id;
      },
      load(id) {
        if (id === '/db-entry.js')
          return [
            "import '/src/styles/theme.css'",
            "export {createRoot} from 'react-dom/client'",
            "export {createElement} from 'react'",
            "export {default as Studio} from '/src/database/DatabaseStudio.tsx'",
          ].join(';');
      },
    },
  ],
  appType: 'custom',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  esbuild: { jsx: 'automatic' },
});
server.middlewares.use((req, res, next) => {
  if (req.url !== '/studio-test') return next();
  res.setHeader('Content-Type', 'text/html');
  res.end('<div id="root" style="display:flex;height:100vh"></div>');
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.env.VCORE_TEST_BROWSER || 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/studio-test');
  await page.evaluate(async () => {
    const { createRoot, createElement, Studio } = await import('/db-entry.js');
    window.queries = [];
    window.downloads = [];
    window.backupHistory = [];
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWebview: { label: 'main' } },
      async invoke(command, payload) {
        if (command === 'prepare_download_path') {
          return {
            path: 'C:\\Users\\test\\Downloads\\' + (payload?.fileName || 'backup.sql'),
            dir: 'C:\\Users\\test\\Downloads',
            name: payload?.fileName || 'backup.sql',
          };
        }
        const args = payload?.args;
        if (command !== 'database_studio') throw Error('Unexpected command ' + command);
        switch (args.op) {
          case 'init':
            return { key: 'isolated-test', windows: true, storedSecrets: [] };
          case 'state_get':
            return { value: null };
          case 'state_put':
          case 'history_add':
          case 'history_clear':
          case 'secret_save':
          case 'secret_delete':
          case 'pool_close':
          case 'agent_context':
          case 'agent_context_clear':
            return { ok: true };
          case 'backup_default_path':
            return { path: 'C:\\Backups\\', remoteHost: args.source?.kind === 'sqlserver' };
          case 'backup_browse':
            return {
              path: 'C:\\Backups\\',
              parent: 'C:\\',
              directories: [{ name: 'archive', path: 'C:\\Backups\\archive' }],
              files: [
                {
                  name: 'analytics_db_20270102.sql',
                  path: 'C:\\Backups\\analytics_db_20270102.sql',
                  modifiedAt: '2027-01-02 10:00:00',
                  sizeBytes: 4096,
                },
              ],
            };
          case 'backup_run': {
            const fp = args.filePath || 'C:\\Backups\\vcore_local_20270102.db';
            const rec = {
              id: 'bkp-1',
              connId: args.source?.id || 'local',
              connName: args.source?.name || 'VCORE Local',
              engine: args.source?.engine || 'SQLite',
              kind: args.source?.kind || 'local',
              databaseName: args.database || 'VCORE Local',
              operation: 'BACKUP',
              filePath: fp,
              sizeBytes: 8192,
              durationMs: 42,
              status: 'SUCCESS',
              message: 'Backup completed.',
              startedAt: Date.now(),
            };
            window.backupHistory.unshift(rec);
            return {
              id: rec.id,
              status: 'SUCCESS',
              filePath: fp,
              sizeBytes: 8192,
              durationMs: 42,
              message: 'Backup completed.',
            };
          }
          case 'restore_preview':
            return {
              kind: args.source?.kind || 'postgres',
              database: args.database || 'analytics_db',
              filePath: args.filePath,
              sizeBytes: 4096,
              format: 'sql',
              files: [],
            };
          case 'backup_download':
            window.downloads.push(args);
            return { path: args.targetPath, bytes: 8192, transport: 'local' };
          case 'backup_history':
            return { items: window.backupHistory };
          case 'history_list':
            return { items: [] };
          case 'drivers':
            return { dsns: [] };
          case 'databases':
            return { databases: ['app_prod', 'analytics_db', 'master'] };
          case 'test':
            return { databases: ['app_prod', 'analytics_db', 'master'] };
          case 'schema':
            return {
              objects: [
                {
                  type: 'table',
                  name: 'cowork_threads',
                  ddl: 'CREATE TABLE "cowork_threads" ("id" INTEGER PRIMARY KEY, "title" TEXT);',
                  links: [{ from: 'project_id', table: 'cowork_projects', to: 'id' }],
                  cols: [
                    { name: 'id', type: 'INTEGER', pk: true, nullable: false },
                    { name: 'title', type: 'TEXT', pk: false, nullable: true },
                  ],
                },
                {
                  type: 'table',
                  name: 'cowork_projects',
                  ddl: 'CREATE TABLE "cowork_projects" ("id" INTEGER PRIMARY KEY, "name" TEXT);',
                  links: [],
                  cols: [
                    { name: 'id', type: 'INTEGER', pk: true, nullable: false },
                    { name: 'name', type: 'TEXT', pk: false, nullable: false },
                  ],
                },
                {
                  type: 'procedure',
                  name: 'sp_archive_threads',
                  params: 'days INTEGER',
                  returns: '',
                  ddl: 'CREATE PROCEDURE sp_archive_threads(days INTEGER) LANGUAGE SQL AS $$ DELETE FROM cowork_threads; $$;',
                  links: [],
                  cols: [],
                },
              ],
            };
          case 'query':
            window.queries.push(args);
            return {
              ms: 2,
              results: [
                {
                  columns: ['id', 'title', 'score'],
                  rows: [
                    [1, 'First thread', 10],
                    [2, 'Second thread', 20],
                    [3, 'Third thread', 30],
                  ],
                  affected: 0,
                  truncated: false,
                },
              ],
            };
          default:
            throw Error('Unexpected operation ' + args.op);
        }
      },
    };
    createRoot(document.getElementById('root')).render(
      createElement(Studio, {
        chat: {
          threadId: 'conversation',
          threads: [
            {
              id: 'conversation',
              title: 'Existing SQL Thread',
              threadType: 'ai',
              createdAt: new Date().toISOString(),
              lastMessageAt: new Date().toISOString(),
            },
          ],
          projects: [],
          start: async () => 'conversation',
          createNew: async () => 'conversation',
          openThread: () => {},
          renameThread: () => {},
          deleteThread: () => {},
          refreshThreads: () => {},
          openFullChat: () => {},
          insert: (text) => {
            window.draft = text;
          },
          render: () => createElement('div', null, 'Composer fixture'),
          suggestion: 'SELECT 42;',
        },
      }),
    );
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  const wait = (name) => page.getByText(name, { exact: true }).first().waitFor();
  await wait('cowork_threads');
  assert.equal(await page.evaluate(() => window.queries.length), 0);

  // Explorer search mode pill: defaults to Objects, cycles Objects -> Columns -> All
  const modeBtn = page.getByRole('button', { name: /Search mode:/ });
  assert.equal((await modeBtn.innerText()).trim(), 'Objects');
  const filterBox = page.getByPlaceholder('Filter objects...');
  await filterBox.fill('title');
  await page.locator('.db-tree .db-leaf').first().waitFor({ state: 'detached' });
  await modeBtn.click();
  assert.equal((await modeBtn.innerText()).trim(), 'Columns');
  await wait('cowork_threads');
  await modeBtn.click();
  assert.equal((await modeBtn.innerText()).trim(), 'All');
  await page.getByRole('button', { name: 'Clear filter', exact: true }).click();
  await modeBtn.click();
  assert.equal((await modeBtn.innerText()).trim(), 'Objects');
  await wait('cowork_projects');

  // Single-click selects object without opening query; right-click opens SSMS-style context menu
  await page.getByText('cowork_threads', { exact: true }).first().click();
  assert.equal(await page.evaluate(() => window.queries.length), 0);
  await page.getByText('cowork_threads', { exact: true }).first().click({ button: 'right' });
  await click('Edit Top 200 Rows');
  await wait('First thread');
  assert.match(await page.evaluate(() => window.queries[0].sql), /^SELECT \* FROM "cowork_threads"/);
  assert.equal(await page.evaluate(() => window.queries[0].maxRows), 10000);
  const rowHeight = await page.locator('.db-grid tbody tr td').first().evaluate((el) => el.getBoundingClientRect().height);
  assert(rowHeight <= 27, `Expected compact grid row <= 27px, got ${rowHeight}`);

  // Excel-style cell selection: click cell -> Ctrl+Shift+Down + Ctrl+Shift+Right -> Ctrl+C / Ctrl+Shift+C
  await page.evaluate(() => {
    window.__copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (txt) => {
          window.__copied = txt;
        },
      },
    });
  });
  await page.locator('.db-grid tbody tr').first().locator('td').nth(1).click();
  await page.keyboard.press('Control+Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Control+c');
  const copiedNoHeader = await page.evaluate(() => window.__copied);
  assert.equal(copiedNoHeader, '1\tFirst thread\n2\tSecond thread\n3\tThird thread');
  await page.keyboard.press('Control+Shift+ArrowRight');
  await page.keyboard.press('Control+Shift+C');
  const copiedWithHeader = await page.evaluate(() => window.__copied);
  assert.equal(
    copiedWithHeader,
    'id\ttitle\tscore\n1\tFirst thread\t10\n2\tSecond thread\t20\n3\tThird thread\t30',
  );
  await wait('9 cells (3x3) · Sum: 66 · Avg: 11');

  // Record View (transpose) & Pin Result Set (focus is on Row #3 after Ctrl+Shift+Down)
  await click('Show record view (transpose active row)');
  await wait('Row #3');
  await click('Close record view');
  await click('Pin current result set for comparison');
  await wait('Pinned (3)');

  // Stored procedure right-click context menu -> Execute Stored Procedure...
  await wait('sp_archive_threads');
  await page.getByText('sp_archive_threads', { exact: true }).first().click({ button: 'right' });
  await click('Execute Stored Procedure...');
  assert.match(await page.locator('.cm-content').innerText(), /CALL "sp_archive_threads"/);

  // CodeMirror Ctrl+F search panel uses themed dark styling (not default white buttons)
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+f');
  await page.locator('.cm-panel.cm-search').waitFor();
  const searchBtnBg = await page
    .locator('.cm-panel.cm-search .cm-button')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  assert.equal(searchBtnBg, 'none');
  await page.keyboard.press('Escape');

  // Interactive ER Diagram
  await click('Schema map');
  await wait('ER Diagram');

  // Switch back to table tab, test Chart & AI assistant (Room-style thread picker, no auto-create)
  await click('cowork_threads');
  await click('Chart');
  await wait('Bars');
  await click('Open SQL');
  await wait('Select conversation...');
  await page.locator('.rs-picker-trigger').click();
  await wait('Existing SQL Thread');
  await page.getByRole('option', { name: /Existing SQL Thread/i }).click();
  await wait('Composer fixture');
  await click('Generate');
  assert.match(await page.evaluate(() => window.draft), /cowork_threads/);
  await click('Review SQL');
  await click('Apply to draft');
  await click('Revert draft');
  // Test live AI tool sync event creating a tab and opening AI diff review panel
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('vcore:db-studio-sync', {
        detail: {
          threadId: 'conversation',
          action: 'create_tab',
          tabId: 'ai-tab-1',
          title: 'AI Live Tab',
          sql: 'SELECT 777 AS lucky;',
          focus: true,
        },
      }),
    );
  });
  assert.match(await page.locator('.cm-content').innerText(), /SELECT 777 AS lucky;/);
  await wait('AI edit');
  await click('Accept AI changes');
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('vcore:db-studio-sync', {
        detail: {
          threadId: 'conversation',
          action: 'update_tab',
          tabId: 'ai-tab-1',
          sql: 'SELECT 888 AS updated;',
        },
      }),
    );
  });
  await wait('AI edit');
  assert.match(await page.locator('.cm-content').innerText(), /SELECT 888 AS updated;/);
  await click('Undo AI changes and restore previous SQL');
  assert.match(await page.locator('.cm-content').innerText(), /SELECT 777 AS lucky;/);
  assert.equal(await page.evaluate(() => window.queries.length), 1);
  await click('Close assistant');

  // Quick Search modal via toolbar
  await click('Quick search (Ctrl+P)');
  await wait('Quick search (Ctrl+P)');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // Backdrop drag dismissal (must NOT close on drag release outside dialog) + Microsoft Access preset check
  await click('Add connection');
  await wait('Microsoft Access');
  await page.getByText('Microsoft Access', { exact: true }).click();
  await wait('Microsoft Access file (.accdb / .mdb)');
  await click('Back');
  await page.getByText('PostgreSQL', { exact: true }).click();
  const box = await page.getByLabel('Connection name').boundingBox();
  await page.mouse.move(box.x + 12, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(15, 15);
  await page.mouse.up();
  assert.equal(await page.getByRole('dialog').count(), 1);
  await page.mouse.click(15, 15);
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // Light theme + remote connection + no password leaked to localStorage
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  await click('Add connection');
  await page.getByText('PostgreSQL', { exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill('postgres');
  await page.getByPlaceholder(/Database name|Type to filter/i).click();
  await wait('analytics_db');
  await page.getByRole('option', { name: 'analytics_db', exact: true }).dispatchEvent('mousedown');
  await page.getByLabel('Password', { exact: true }).fill('fixture-only-password');
  await click('Save and connect');
  await wait('Server permissions');
  assert(!(await page.evaluate(() => JSON.stringify(localStorage).includes('fixture-only-password'))));
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('SELECT 1;');
  await click('Run selection or entire script (F5 / Ctrl+Enter)');
  await wait('First thread');
  assert.equal(await page.evaluate(() => window.queries[1].source.kind), 'postgres');

  // Import wizard with CSV quoting
  await click('Import data or SQL');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'items.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from("name,quantity\n\"O'Brien, Ltd\",3\n"),
  });
  await click('Review import SQL');
  assert.match(await page.locator('.cm-content').innerText(), /O''Brien, Ltd/);
  assert.equal(await page.evaluate(() => window.queries.length), 2);

  // Multi-engine Backup & Restore manager (Backup -> Download -> Browse -> Restore preview -> History)
  await click('Backup & Restore');
  await page.getByRole('dialog', { name: 'Backup & Restore' }).waitFor();
  await click('Start Backup');
  await wait('Backup completed.');
  await page.getByRole('dialog', { name: 'Backup & Restore' }).getByRole('button', { name: 'Download', exact: true }).first().click();
  await page.waitForFunction(() => window.downloads.length === 1);
  await click('Browse');
  await wait('analytics_db_20270102.sql');
  await page.getByRole('tab', { name: 'Restore' }).click();
  await page.getByPlaceholder('Select or enter backup file path to restore').fill('C:\\Backups\\analytics_db_20270102.sql');
  await wait('SQL script');
  await page.getByRole('tab', { name: /History/ }).click();
  await wait('BACKUP');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // Saved queries & Escape
  await click('Save query');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await click('Saved queries');
  await wait('Import items');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Database Studio UI checks passed.');
} finally {
  await browser?.close();
  await server.close();
}
