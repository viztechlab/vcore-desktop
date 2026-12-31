const fs = require('node:fs'),
  path = require('node:path'),
  readline = require('node:readline');
const load = (name) => require(path.join(process.cwd(), name));
const limit = (n, def, max) => (Number.isInteger(n) ? Math.max(1, Math.min(n, max)) : def);
const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
function language(root, a) {
  const tsRoot = ['typescript-worker', 'vcore-language-service/node_modules/typescript', 'typescript']
    .map(name => path.resolve(process.cwd(), name))
    .find(p => fs.existsSync(path.join(p, 'lib/typescript.js')) && fs.existsSync(path.join(p, 'package.json'))
      && Number(require(path.join(p, 'package.json')).version.split('.')[0]) < 7);
  check(tsRoot, 'Install the UI agent-language workspace for TypeScript language services.');
  const ts = require(tsRoot);
  const file = path.resolve(root, a.path);
  const relative = (p) => path.relative(root, p).replaceAll('\\', '/');
  const inside = (p) => {
    const r = relative(p);
    return r !== '..' && !r.startsWith('../') && !path.isAbsolute(r);
  };
  const safe = (p) => {
    try {
      return inside(fs.realpathSync.native(p));
    } catch {
      return false;
    }
  };
  const libs = path.resolve(fs.realpathSync.native(tsRoot), 'lib') + path.sep;
  const allowed = (p) => path.resolve(p).startsWith(libs) || safe(p);
  check(safe(file) && /\.[cm]?[jt]sx?$/i.test(file), 'Expected a JS or TS file in the workspace');
  const read = (p) =>
    allowed(p) && fs.statSync(p, { throwIfNoEntry: false })?.size <= 5000000 ? ts.sys.readFile(p) : undefined;
  const sys = {
    ...ts.sys,
    readFile: read,
    fileExists: (p) => allowed(p) && ts.sys.fileExists(p),
    directoryExists: (p) => allowed(p) && ts.sys.directoryExists(p),
    readDirectory: (p, ...rest) => (safe(p) ? ts.sys.readDirectory(p, ...rest).filter(safe) : []),
  };
  let dir = path.dirname(file),
    config;
  while (inside(dir)) {
    config = ['tsconfig.json', 'jsconfig.json'].map((f) => path.join(dir, f)).find(sys.fileExists);
    if (config || dir === root || dir === path.dirname(dir)) break;
    dir = path.dirname(dir);
  }
  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    skipLibCheck: true,
  };
  let files = [];
  if (config) {
    const parsed = ts.readConfigFile(config, read);
    if (parsed.error) throw Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, ' '));
    const project = ts.parseJsonConfigFileContent(parsed.config, sys, path.dirname(config));
    Object.assign(options, project.options, { allowJs: true, noEmit: true });
    files = project.fileNames.filter(safe).slice(0, 3500);
  } else
    files = ts.sys
      .readDirectory(
        root,
        ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'],
        ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/target/**'],
        undefined,
        8,
      )
      .filter(safe)
      .slice(0, 1200);
  const host = {
    ...sys,
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...new Set([file, ...files])],
    getScriptVersion: () => '0',
    getScriptSnapshot: (p) => {
      const body = read(p);
      return body == null ? undefined : ts.ScriptSnapshot.fromString(body);
    },
    getCurrentDirectory: () => root,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };
  const service = ts.createLanguageService(host);
  const program = service.getProgram();
  const source = program.getSourceFile(file);
  check(source, 'Could not read source (max 5 MB)');
  const loc = (p, pos) => {
    const src = program.getSourceFile(p);
    const at = src?.getLineAndCharacterOfPosition(pos) || { line: 0, character: 0 };
    return {
      path: inside(p) ? relative(p) : path.basename(p),
      line: at.line + 1,
      character: at.character + 1,
    };
  };
  let rows = [];
  if (a.operation === 'documentSymbol') {
    const visit = (t) => {
      for (const child of t.childItems || []) {
        rows.push({ name: child.text, kind: child.kind, ...loc(file, child.spans[0].start) });
        visit(child);
      }
    };
    visit(service.getNavigationTree(file));
  } else if (a.operation === 'diagnostics') {
    rows = [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)].map((d) => ({
      ...loc(file, d.start || 0),
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 500),
    }));
  } else {
    check(
      Number.isInteger(a.line) && Number.isInteger(a.character) && a.line > 0 && a.character > 0,
      'Use 1-based line and character',
    );
    const pos = source.getPositionOfLineAndCharacter(a.line - 1, a.character - 1);
    if (a.operation === 'hover') {
      const h = service.getQuickInfoAtPosition(file, pos);
      return {
        type: ts.displayPartsToString(h?.displayParts).slice(0, 1800),
        docs: ts.displayPartsToString(h?.documentation).slice(0, 1800),
      };
    }
    check(['goToDefinition', 'findReferences', 'findImplementations'].includes(a.operation), 'Unknown LSP operation');
    const hits =
      a.operation === 'findReferences'
        ? service.getReferencesAtPosition(file, pos)
        : a.operation === 'findImplementations'
          ? service.getImplementationAtPosition(file, pos)
          : service.getDefinitionAtPosition(file, pos);
    rows = (hits || []).map((h) => loc(h.fileName, h.textSpan.start));
  }
  return { total: rows.length, items: rows.slice(0, limit(a.limit, 25, 80)) };
}

let browser,
  browserMode = null,
  context,
  page,
  refs = [],
  logs = [],
  idle,
  nextDialog;
function isVcoreAppUrl(url) {
  if (!url || url === 'about:blank') return true;
  return /^(tauri:|devtools:|edge:|chrome:|chrome-extension:|https?:\/\/tauri\.localhost|https?:\/\/localhost:5173|https?:\/\/127\.0\.0\.1:8788)/i.test(
    url,
  );
}
async function end() {
  clearTimeout(idle);
  await Promise.all(refs.map((e) => e.dispose().catch(() => {})));
  if (browser && browserMode === 'headless') {
    await browser.close().catch(() => {});
  }
  browser = browserMode = context = page = null;
  refs = [];
  logs = [];
  nextDialog = null;
}
function attachPageListeners(tab) {
  if (tab.__vcoreBound) return;
  tab.__vcoreBound = true;
  tab.on('dialog', async (dialog) => {
    const response = nextDialog;
    nextDialog = null;
    logs.push('Dialog ' + dialog.message().slice(0, 250));
    logs = logs.slice(-25);
    if (response?.accept === true) await dialog.accept(response.text).catch(() => {});
    else await dialog.dismiss().catch(() => {});
  });
  tab.on('console', (m) => {
    logs.push(m.type() + ': ' + m.text().slice(0, 300));
    logs = logs.slice(-25);
  });
  tab.on('framenavigated', (frame) => {
    if (tab === page && frame === page.mainFrame()) refs = [];
  });
}
async function connectInternal(targetUrl) {
  const { chromium } = load('playwright-core');
  const port = process.env.VCORE_WEBVIEW2_CDP_PORT;
  check(port, 'Internal browser CDP port is not active. Restart VCORE Desktop or use mode: "headless".');
  if (browser && browserMode !== 'internal') {
    await end();
  }
  if (!browser?.isConnected()) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 6000 });
    browserMode = 'internal';
  }
  const pickInternalPage = () => {
    const all = browser.contexts().flatMap((c) => c.pages());
    const external = all.filter((p) => !p.isClosed() && !isVcoreAppUrl(p.url()));
    if (targetUrl) {
      const exact = external.find((p) => p.url().startsWith(targetUrl));
      if (exact) return exact;
    }
    return external[external.length - 1] || null;
  };
  let found = pickInternalPage();
  for (let i = 0; !found && i < 20; i++) {
    await new Promise((r) => setTimeout(r, 200));
    found = pickInternalPage();
  }
  check(
    found,
    'No Internal Browser tab is open yet. Ask to open a URL with action: "open", mode: "internal" first, or open a page in the Browser panel.',
  );
  page = found;
  context = page.context();
  attachPageListeners(page);
}
async function launchHeadless() {
  const { chromium } = load('playwright-core');
  if (browser && browserMode !== 'headless') {
    await end();
  }
  const exe = process.env.VCORE_BROWSER_EXECUTABLE;
  const channels = exe
    ? [null]
    : process.platform === 'win32'
      ? ['msedge', 'chrome', null]
      : ['chrome', null];
  for (const channel of channels) {
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: exe || undefined,
        channel: channel || undefined,
        timeout: 8000,
        chromiumSandbox: true,
      });
      browserMode = 'headless';
      break;
    } catch {}
  }
  check(browser, 'Install Edge/Chrome or set VCORE_BROWSER_EXECUTABLE to Chromium');
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    acceptDownloads: false,
    serviceWorkers: 'block',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  });
  await context.route('**/*', (route) =>
    /^https?:/.test(route.request().url()) ? route.continue() : route.abort(),
  );
  context.on('page', attachPageListeners);
  page = await context.newPage();
}
async function smartClick(el, force) {
  if (force) {
    await el.click({ force: true, timeout: 6000 });
    return;
  }
  try {
    await el.click({ timeout: 4500 });
  } catch (err) {
    const msg = String(err?.message || '');
    if (/outside of the viewport|intercepts pointer events|not visible|Timeout/i.test(msg)) {
      try {
        if (el.scrollIntoViewIfNeeded) await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        await el.click({ force: true, timeout: 4000 });
      } catch {
        // Last resort: DOM click (handles sticky banners / off-screen menus cleanly)
        await el.evaluate((n) => {
          if (typeof n.scrollIntoView === 'function') n.scrollIntoView({ block: 'center', inline: 'center' });
          n.click();
        });
      }
    } else {
      throw err;
    }
  }
}
async function resolveTarget(a) {
  if (a.ref != null) return refs[a.ref - 1] || null;
  if (a.selector) {
    const loc = page.locator('css=' + a.selector);
    const vis = loc.filter({ visible: true });
    const visCount = await vis.count().catch(() => 0);
    return visCount > 0 ? vis.first() : loc.first();
  }
  return null;
}
async function browse(root, a) {
  const op = a.action;
  const desiredMode = a.mode === 'internal' ? 'internal' : a.mode === 'headless' ? 'headless' : browserMode || 'headless';
  if (op === 'close') {
    await end();
    return { closed: true };
  }
  if (desiredMode === 'internal') {
    if (op === 'open' && a.url) {
      check(['http:', 'https:'].includes(new URL(a.url).protocol), 'Expected HTTP(S) URL');
    }
    await connectInternal(op === 'open' ? a.url : undefined);
  } else {
    if (op === 'open') {
      check(['http:', 'https:'].includes(new URL(a.url).protocol), 'Expected HTTP(S) URL');
      if (!browser?.isConnected() || browserMode !== 'headless') await launchHeadless();
    }
    check(browser?.isConnected(), 'Open a browser URL first');
    if (!page || page.isClosed()) {
      page = context.pages()[0] || (await context.newPage());
      refs = [];
    }
  }
  context.setDefaultTimeout(limit(a.timeoutMs, 10000, 25000));
  const nav = { waitUntil: 'domcontentloaded' };
  if (op === 'open') {
    if (desiredMode !== 'internal' || !page.url().startsWith(a.url)) {
      await page.goto(a.url, nav);
    } else {
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    }
  } else if (op === 'tabs') {
    const pages = (desiredMode === 'internal' ? browser.contexts().flatMap((c) => c.pages()).filter((p) => !isVcoreAppUrl(p.url())) : context.pages());
    return { mode: browserMode, tabs: pages.map((p, index) => ({ index, url: p.url(), current: p === page })) };
  } else if (op === 'switch') {
    const pages = (desiredMode === 'internal' ? browser.contexts().flatMap((c) => c.pages()).filter((p) => !isVcoreAppUrl(p.url())) : context.pages());
    check(pages[a.index], 'Unknown tab');
    page = pages[a.index];
    refs = [];
  } else if (op === 'back') await page.goBack(nav);
  else if (op === 'forward') await page.goForward(nav);
  else if (op === 'reload') await page.reload(nav);
  else if (op === 'dialog') {
    nextDialog = a;
    return { configured: true };
  } else if (op === 'scroll') await page.mouse.wheel(0, Math.max(-5000, Math.min(5000, a.deltaY ?? 600)));
  else if (op === 'resize')
    await page.setViewportSize({ width: limit(a.width, 1280, 1920), height: limit(a.height, 800, 1440) });
  else if (op === 'drag') {
    const src = await refs[a.ref - 1]?.boundingBox(),
      dst = await refs[a.targetRef - 1]?.boundingBox();
    check(src && dst, 'Choose two visible controls');
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    try {
      await page.mouse.move(dst.x + dst.width / 2, dst.y + dst.height / 2, { steps: 10 });
    } finally {
      await page.mouse.up();
    }
  } else if (op === 'console') return { logs };
  else if (op === 'screenshot')
    return { url: page.url(), png: (await page.screenshot({ timeout: 10000, fullPage: !!a.fullPage })).toString('base64') };
  else if (op === 'extract') {
    const sel = a.selector ? String(a.selector) : 'body';
    const maxChars = limit(a.limit, 10000, 16000);
    const data = await page.evaluate(
      ({ sel, maxChars }) => {
        const root = document.querySelector(sel) || document.body;
        const text = (root?.innerText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxChars);
        const links = Array.from(root.querySelectorAll('a[href]'))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0;
          })
          .slice(0, 60)
          .map((el) => ({
            text: (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 100),
            href: el.href,
          }))
          .filter((x) => x.text || x.href);
        return { title: document.title.slice(0, 240), url: location.href, text, links };
      },
      { sel, maxChars },
    );
    return data;
  } else if (op === 'eval') {
    check(typeof a.script === 'string' && a.script.trim(), 'Missing script for eval');
    const out = await page.evaluate((code) => {
      // eslint-disable-next-line no-new-func
      const res = new Function(`return (${code})`)();
      return typeof res === 'string' ? res : JSON.stringify(res, null, 2);
    }, a.script);
    return { url: page.url(), result: String(out ?? '').slice(0, 12000) };
  } else if (op !== 'snapshot') {
    const el = await resolveTarget(a);
    if (op === 'press' && !el && a.ref == null) await page.keyboard.press(a.key);
    else {
      check(el, 'Missing selector or stale ref. Take a snapshot.');
      if (op === 'click') {
        const pagesBefore = context.pages().length;
        await smartClick(el, !!a.force);
        // Wait briefly for navigation or target="_blank" popup tab
        await page.waitForTimeout(350);
        const pagesNow = context.pages();
        if (pagesNow.length > pagesBefore) {
          page = pagesNow[pagesNow.length - 1];
          await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
          refs = [];
        }
      } else if (op === 'fill') await el.fill(a.text);
      else if (op === 'upload') {
        check(typeof a.filePath === 'string' && a.filePath.trim(), 'Missing filePath for upload');
        const resolved = path.resolve(root, a.filePath);
        check(fs.existsSync(resolved) && fs.statSync(resolved).isFile(), 'Upload file not found: ' + a.filePath);
        await el.setInputFiles(resolved);
      } else if (op === 'press') await el.press(a.key);
      else if (op === 'hover') await el.hover();
      else if (op === 'select') await el.selectOption(a.text);
      else if (op === 'wait') {
        if (el.waitFor) await el.waitFor({ state: 'visible' });
        else await el.waitForElementState('visible');
      } else throw Error('Unknown browser action');
    }
  }
  const meta = { mode: browserMode, title: (await page.title()).slice(0, 240), url: page.url().slice(0, 1800) };
  if (!['open', 'snapshot', 'switch'].includes(op)) return meta;
  await Promise.all(refs.map((e) => e.dispose().catch(() => {})));
  refs = [];
  const candidates = page
    .locator('a[href],button,input:not([type=hidden]),textarea,select,[role=button],[contenteditable=true]')
    .filter({ visible: true });
  const els = await candidates.count();
  const controls = [];
  const vp = page.viewportSize() || { width: 1280, height: 800 };
  const inView = [];
  const belowFold = [];
  for (let i = 0; i < Math.min(220, els); i++) {
    const e = await candidates.nth(i).elementHandle({ timeout: 600 }).catch(() => null);
    if (!e) continue;
    const info = await e
      .evaluate((n) => {
        const r = n.getBoundingClientRect();
        const cs = getComputedStyle(n);
        if (
          r.width < 2 ||
          r.height < 2 ||
          r.right <= 0 ||
          r.bottom <= 0 ||
          r.left > 4000 ||
          cs.visibility === 'hidden' ||
          cs.opacity === '0'
        ) {
          return null;
        }
        const tag = n.getAttribute('role') || n.tagName.toLowerCase();
        const text = (
          n.getAttribute('aria-label') ||
          n.placeholder ||
          n.labels?.[0]?.innerText ||
          n.innerText ||
          n.name ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);
        const href = n.tagName === 'A' && n.href ? n.href.slice(0, 120) : '';
        return {
          inViewport: r.top >= -10 && r.top < window.innerHeight && r.left >= 0 && r.left < window.innerWidth,
          label: [tag, text, href ? `-> ${href}` : ''].filter(Boolean).join(' ').slice(0, 160),
        };
      })
      .catch(() => null);
    if (!info) {
      await e.dispose().catch(() => {});
      continue;
    }
    if (info.inViewport) inView.push({ e, label: info.label });
    else belowFold.push({ e, label: info.label });
    if (inView.length + belowFold.length >= 90) break;
  }
  const ordered = [...inView, ...belowFold].slice(0, 80);
  for (const item of ordered) {
    controls.push([refs.push(item.e), item.label]);
  }
  // Dispose any overflow handles
  for (const item of [...inView, ...belowFold].slice(80)) {
    await item.e.dispose().catch(() => {});
  }
  return {
    ...meta,
    controls,
    totalControls: els,
    viewport: vp,
    text: await page.locator('body').evaluate((b) => (b.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 5000)),
  };
}
(async () => {
  const lines = readline.createInterface({ input: process.stdin });
  for await (const line of lines) {
    clearTimeout(idle);
    try {
      const { kind, root, args } = JSON.parse(line);
      const result = kind === 'lsp' ? language(fs.realpathSync.native(root), args) : await browse(fs.realpathSync.native(root), args);
      console.log(JSON.stringify({ result }));
    } catch (e) {
      console.log(JSON.stringify({ error: String(e.message).slice(0, 700) }));
    }
    idle = setTimeout(async () => {
      await end();
      process.exit(0);
    }, 300000);
  }
  await end();
})();
