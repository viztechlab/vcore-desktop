'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { join, relative, resolve, dirname } = path;
const { randomUUID: id, createHash } = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
function createManager(file, data, modules, remote = false) {
  const db = new DatabaseSync(file);
  if (remote) db.exec(fs.readFileSync(join(__dirname, 'remote.sql'), 'utf8'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
  const get = (q, ...p) => db.prepare(q).get(...p);
  const all = (q, ...p) => db.prepare(q).all(...p);
  const run = (q, ...p) => db.prepare(q).run(...p);
  const now = () => new Date().toISOString();
  function check(ok, message) {
    if (!ok) throw Error(message);
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const runtime = join(__dirname, '../remote-workspace-builder/tools/artifact-runtime');
  const template = (k) => fs.readFileSync(join(__dirname, k + '.txt'), 'utf8');
  const publicHits = new Map();
  const seen = new Map();
  const slots = new Map(),
    tickets = new Map(),
    crashes = new Map();
  const templates = ['blank', 'crud', 'api', 'landing'];
  const ignored = new Set([
    'data',
    'logs',
    '.vcore-build',
    '.git',
    'node_modules',
    '.vcore',
    '.skills',
    '.mcp',
  ]);
  const key = (r, s) => r.id + ':' + s;
  function confined(root, sub) {
    const full = resolve(root, sub),
      rel = relative(root, full);
    check(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(':'), 'Invalid artifact path');
    let p = root;
    for (const part of rel.split(path.sep)) {
      p = join(p, part);
      const stat = fs.lstatSync(p, { throwIfNoEntry: false });
      check(
        !stat?.isSymbolicLink() && (!stat?.isFile() || stat.nlink === 1),
        'Linked artifact files are not supported',
      );
    }
    return full;
  }
  function folder(r) {
    check(/^[a-z0-9-]+$/.test(r.slug), 'Invalid slug');
    const root = r.scope === 'desktop' ? data : dirname(dirname(r.folder));
    if (r.scope !== 'desktop')
      check(resolve(r.folder) === resolve(root, 'artifacts', r.slug), 'Artifact location needs review');
    return confined(root, 'artifacts/' + r.slug);
  }
  function files(root, sourceOnly = true) {
    const out = [];
    function walk(dir) {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (sourceOnly && ignored.has(item.name.toLowerCase())) continue;
        const rel = relative(root, join(dir, item.name)),
          p = confined(root, rel);
        if (item.isDirectory()) walk(p);
        else if (item.isFile()) out.push(rel);
      }
    }
    walk(root);
    return out.sort();
  }
  function inspect(root, dest) {
    const h = createHash('sha256'),
      names = files(root);
    let bytes = 0;
    for (const name of names) {
      const src = join(root, name);
      bytes += fs.statSync(src).size;
      check(bytes <= 128 * 1024 * 1024, 'Source exceeds 128 MB');
      const buf = fs.readFileSync(src);
      h.update(JSON.stringify([name, buf.length])).update(buf);
      if (dest) {
        const p = join(dest, name);
        fs.mkdirSync(dirname(p), { recursive: true });
        fs.writeFileSync(p, buf, { flag: 'wx' });
      }
    }
    return { hash: h.digest('hex'), bytes, files: names.length };
  }
  function nameAvailable(alias, except = '') {
    check(
      /^[a-z0-9][a-z0-9-]{2,39}$/.test(alias) &&
        !['api', 'internal', 'health', 'login', 'assets', 'admin'].includes(alias),
      'Choose 3–40 lowercase letters, digits or hyphens',
    );
    check(
      !get('SELECT id FROM cowork_artifacts WHERE (slug=? OR alias=?) AND id<>?', alias, alias, except) &&
        !get('SELECT alias FROM cowork_artifact_aliases WHERE alias=? AND artifact_id<>?', alias, except),
      'Link name already taken',
    );
  }
  function create(a, user, workspace, source) {
    const title = String(a.title ?? (source ? source.title + ' copy' : '')).trim();
    check(title && title.length <= 160, 'Enter a title up to 160 characters');
    const slug =
      (title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'app') +
      '-' +
      id().slice(-12);
    const alias = a.alias?.trim().toLowerCase() || slug;
    nameAvailable(slug);
    nameAvailable(alias);
    const t = a.template || 'blank';
    check(templates.includes(t), 'Unknown template');
    const crud = t === 'crud' || t === 'api',
      kind = source?.kind || (crud ? 'node' : t === 'landing' ? 'html' : a.kind || 'html');
    check(['html', 'node'].includes(kind), 'Invalid kind');
    const entry = source?.entry || (kind === 'node' ? 'app/server.ts' : 'app/index.html');
    const uid = id(),
      root = confined(workspace, 'artifacts/' + slug);
    fs.mkdirSync(dirname(root), { recursive: true });
    fs.mkdirSync(root);
    const write = (f, v) => {
      const p = confined(root, f);
      fs.mkdirSync(dirname(p), { recursive: true });
      fs.writeFileSync(p, v, { flag: 'wx' });
    };
    const safe = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    try {
      if (a.bundle) {
        const paths = Object.entries(a.bundle.files);
        check(paths.length > 0 && paths.length <= 500, 'Invalid source file count');
        let size = 0;
        for (const [name, encoded] of paths) {
          check(
            /^(app\/|db\/migrations\/|types\/|README\.md$|thumbnail\.jpg$)/.test(name) &&
              !name.includes('\\') &&
              name
                .split('/')
                .every((part) => part && !part.startsWith('.') && !ignored.has(part.toLowerCase())),
            'Unsupported source path',
          );
          const bytes = Buffer.from(encoded, 'base64');
          size += bytes.length;
          check(size <= 1024 * 1024, 'Import limit is 1 MB');
          write(name, bytes);
        }
        check(fs.existsSync(confined(root, entry)), 'Missing application entry');
        write('artifact.json', JSON.stringify({ kind, entry, staticRoot: 'app' }, null, 2));
        write('.gitignore', template('ignore'));
      } else if (source) {
        check(source.scope !== 'desktop', 'Upgrade legacy source before duplicating');
        inspect(folder(source), root);
      } else {
        write('artifact.json', JSON.stringify({ kind, entry, staticRoot: 'app' }, null, 2));
        write('.gitignore', template('ignore'));
        write('README.md', '# ' + title + '\n');
        if (kind === 'node') {
          write('types/vcore-db.d.ts', template('types'));
          write('db/migrations/README.md', template('readme'));
          if (crud) write('db/migrations/001-items.sql', template('migration'));
          write(
            entry,
            crud
              ? template(t)
              : "import {createServer} from 'node:http';\ncreateServer((req,res)=>res.end('Hello world')).listen(Number(process.env.PORT),'127.0.0.1');",
          );
        } else
          write(
            entry,
            t === 'landing'
              ? template(t).replaceAll('TITLE_MARKER', () => safe)
              : (a.htmlContent ??
                  '<!doctype html><meta charset="utf-8"><title>' + safe + '</title><h1>' + safe + '</h1>'),
          );
      }
      run(
        "INSERT INTO cowork_artifacts(id,slug,alias,title,description,kind,entry,scope,scope_id,folder,created_by_id,data_entry,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'workspace',?,?,?,?,?,?)",
        uid,
        slug,
        alias,
        title,
        a.description ?? null,
        kind,
        entry,
        a.threadId || user,
        root,
        user,
        Number(a.dataEntry ?? source?.data_entry ?? crud),
        now(),
        now(),
      );
    } catch (e) {
      fs.rmSync(root, { recursive: true, force: true });
      throw e;
    }
    return dto(byId(uid), user);
  }
  const byId = (x) => get('SELECT * FROM cowork_artifacts WHERE id=?', x);
  function visible(r, u) {
    return (
      r.created_by_id === u ||
      !!get(
        "SELECT id FROM cowork_share_grants WHERE resource_type='artifact' AND resource_id=? AND (subject_type='everyone' OR (subject_type='user' AND subject_id=?))",
        r.id,
        u,
      )
    );
  }
  function dto(r, user) {
    const owner = r.created_by_id === user,
      legacy = r.scope === 'desktop';
    const status = (s) =>
      slots.has(key(r, s)) ? 'running' : s === 'live' && r.desired_state === 'RUNNING' ? 'sleeping' : 'stopped';
    const d = {
      id: r.id,
      slug: r.slug,
      alias: r.alias,
      title: r.title,
      description: r.description,
      kind: r.kind,
      entry: r.entry,
      createdAt: r.created_at,
      archivedAt: r.archived_at,
      publicEnabled: !legacy && !!r.public_enabled,
      releasedId: legacy ? null : r.released_id,
      releasedAt: legacy ? null : r.released_at,
      owner,
      legacy,
      lastOpened: seen.get(user + ':' + r.id),
      live: status('live'),
    };
    if (!legacy && r.scope === 'workspace') {
      try {
        const file = confined(folder(r), 'thumbnail.jpg');
        if (fs.existsSync(file) && fs.statSync(file).size <= 100000)
          d.thumbnail = 'data:image/jpeg;base64,' + fs.readFileSync(file, 'base64');
      } catch {}
    }
    if (owner)
      Object.assign(d, {
        folder: folder(r),
        devSince: slots.get(key(r, 'dev'))?.start,
        liveSince: slots.get(key(r, 'live'))?.start,
        threadId: r.scope_id === user ? null : r.scope_id,
        dataEntry: !!r.data_entry,
        autoStart: !!r.auto_start,
        dev: status('dev'),
        lastStopReason: r.last_stop_reason,
      });
    return d;
  }
  function parseDiagnostics(raw, root) {
    const diagnostics = [];
    for (const line of String(raw || '').split(/\r?\n/)) {
      const m = line.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+(TS\d+):\s*(.+)$/);
      if (!m) continue;
      const file = path.isAbsolute(m[1]) ? relative(root, m[1]).split(path.sep).join('/') : m[1].split(path.sep).join('/');
      diagnostics.push({
        file,
        line: Number(m[2]),
        column: Number(m[3]),
        severity: m[4],
        code: m[5],
        message: m[6].trim(),
      });
    }
    return diagnostics;
  }
  async function build(r, root, lint = false, summary = inspect(root)) {
    const entry = confined(root, r.entry);
    check(fs.existsSync(entry), 'Entry file missing: ' + r.entry);
    if (r.kind === 'html') {
      check(summary.bytes <= 8 * 1024 * 1024, 'HTML artifact exceeds 8 MB');
      const diagnostics = [];
      const content = fs.readFileSync(entry, 'utf8');
      for (const m of content.matchAll(/\b(?:src|href)=["']([^"'?#]+)/gi)) {
        if (/^[a-z]+:|^\/\//i.test(m[1])) continue;
        const p = m[1].startsWith('/') ? join(root, 'app', m[1]) : resolve(dirname(entry), m[1]);
        let missing = false;
        if (m[1] !== '/') {
          try {
            missing = !fs.existsSync(confined(root, relative(root, p)));
          } catch {
            missing = true;
          }
        }
        if (missing) {
          if (!lint) throw Error('Missing asset: ' + m[1]);
          const before = content.slice(0, m.index || 0);
          const line = before.split('\n').length;
          const column = before.length - before.lastIndexOf('\n');
          diagnostics.push({
            file: r.entry,
            line,
            column,
            severity: 'error',
            message: 'Missing asset: ' + m[1],
          });
        }
      }
      return { ok: diagnostics.length === 0, diagnostics, ...summary };
    } else {
      const output = confined(root, '.vcore-build');
      if (fs.existsSync(output)) files(output, false);
      const args = [
        join(modules, 'typescript/bin/tsc'),
        '--pretty',
        'false',
        '--target',
        'es2022',
        '--module',
        'commonjs',
        '--esModuleInterop',
        '--skipLibCheck',
        '--strict',
        '--noEmitOnError',
        '--typeRoots',
        join(modules, '@types'),
        '--types',
        'node',
        '--rootDir',
        root,
        '--outDir',
        output,
        ...(lint ? ['--noEmit'] : []),
        ...files(root)
          .filter((f) => /\.(?:ts|mts|cts)$/.test(f))
          .map((f) => join(root, f)),
      ];
      const p = spawn(process.execPath, args, {
        cwd: root,
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
        timeout: 45000,
      });
      let msg = '';
      for (const stream of [p.stdout, p.stderr])
        stream.on('data', (part) => {
          if (msg.length < 16000) msg += part;
        });
      const [code] = await once(p, 'close');
      const diagnostics = parseDiagnostics(msg, root);
      if (lint && code !== 0) {
        return { ok: false, diagnostics, raw: msg.trim(), ...summary };
      }
      check(code === 0, msg || 'TypeScript build failed');
      return { ok: true, diagnostics, ...summary };
    }
  }

  async function preflight(r, dest) {
    if (r.kind !== 'node') return;
    const dir = confined(folder(r), 'data'),
      live = confined(dir, 'app.db');
    const scratch = fs.mkdtempSync(join(dir, 'preflight-'));
    const file = join(scratch, 'check.db');
    try {
      if (fs.existsSync(live)) {
        const source = new DatabaseSync(live, { readOnly: true });
        try {
          await backup(source, file);
        } finally {
          source.close();
        }
      }
      const probe = require(join(runtime, 'db.js')).createArtifactDb({
        file,
        mode: 'rw',
        migrationsDir: confined(dest, 'db/migrations'),
      });
      let changes;
      try {
        changes = await probe.migrate({ backupFirst: false });
      } finally {
        probe.close();
      }
      // Validate the candidate against migrated data before altering Live.
      if (changes.applied.length && fs.existsSync(live)) {
        const candidate = await launch(r, 'live', false, file);
        const exit = once(candidate.child, 'exit');
        candidate.child.stdin.end();
        await exit;
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 6 });
    }
  }
  const pending = new Map();
  function serial(k, fn) {
    const task = (pending.get(k) || Promise.resolve()).catch(() => {}).then(fn);
    pending.set(k, task);
    return task.finally(() => {
      if (pending.get(k) === task) pending.delete(k);
    });
  }
  const releases = (r) => confined(folder(r), 'data/releases');
  function history(r) {
    const dir = releases(r);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((n) => /^\d{13}-[a-f0-9-]{36}$/.test(n))
      .sort()
      .reverse();
  }
  function stop(r, s) {
    const k = key(r, s),
      p = slots.get(k);
    slots.delete(k);
    p?.watcher?.close();
    clearTimeout(p?.timer);
    p?.child.stdin.end();
  }
  function slotRoot(r, s) {
    if (s === 'dev') return folder(r);
    check(r.scope !== 'desktop' && history(r).includes(r.released_id), 'Release this artifact first');
    return confined(releases(r), r.released_id);
  }
  async function stopAndWait(r, s) {
    const p = slots.get(key(r, s));
    if (!p) return;
    const exited = once(p.child, 'exit');
    stop(r, s);
    await exited;
  }
  const base = (r, s) => '/a/' + (s === 'dev' ? 'internal/' : '') + r.slug;
  async function internal(p, url, body) {
    const res = await fetch('http://127.0.0.1:' + p.port + url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      method: body ? 'POST' : 'GET',
      headers: { 'x-vcore-slot-token': p.secret, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res;
  }
  async function screenshot(r) {
    const slot = slots.get(key(r, 'live'));
    check(slot, 'Start Live before capturing a thumbnail');
    const { chromium } = require(join(modules, 'playwright-core'));
    const browser = await chromium.launch({ channel: 'msedge', headless: true, timeout: 15000 });
    try {
      const page = await browser.newPage({
        viewport: { width: 960, height: 480 },
        deviceScaleFactor: 0.5,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const prefix = 'http://artifact.localhost' + base(r, 'live') + '/';
      await page.context().route('**/*', async (route) => {
        const url = route.request().url();
        if (!url.startsWith(prefix) || route.request().method() !== 'GET') return route.abort();
        const sub = url.slice(prefix.length);
        if (sub.startsWith('__vcore') || sub.includes('%')) return route.abort();
        try {
          const res = await internal(slot, '/' + sub);
          const body = Buffer.from(await res.arrayBuffer());
          await route.fulfill({
            status: res.status,
            contentType: res.headers.get('content-type') || 'text/plain',
            body,
          });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      await page.goto(prefix + (slot.page || ''), { waitUntil: 'load', timeout: 8000 });
      return await page.screenshot({ type: 'jpeg', quality: 72, timeout: 5000, animations: 'disabled' });
    } finally {
      await browser.close();
    }
  }
  async function launch(r, s, rebuild = true, probeFile) {
    const k = key(r, s),
      root = slotRoot(r, s),
      home = folder(r);
    check(r.scope !== 'desktop', 'Upgrade legacy source first');
    if (s === 'dev' && rebuild) await build(r, root);
    files(root);
    const dbFile = probeFile || confined(home, s === 'dev' ? 'data/app.dev.db' : 'data/app.db');
    for (const suffix of ['-shm', '-wal', '-journal']) confined(home, relative(home, dbFile) + suffix);
    const log = confined(home, 'logs/' + s + '.log');
    const secret = id();
    const args = [
      join(runtime, 'slot.js'),
      '--root',
      root,
      '--kind',
      r.kind,
      '--entry',
      r.entry,
      '--static-root',
      'app',
      '--slug',
      r.slug,
      '--slot',
      s,
      '--base',
      base(r, s),
      '--idle-ms',
      '1800000',
      '--log',
      log,
      '--db-file',
      dbFile,
      '--live-db-file',
      confined(home, 'data/app.db'),
      '--db-migrations',
      confined(root, 'db/migrations'),
      '--db-mode',
      r.data_entry ? 'rw' : 'off',
      ...(s === 'live' ? ['--no-watch'] : []),
    ];
    const child = spawn(process.execPath, args, {
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        VCORE_SLOT_TOKEN: secret,
        VCORE_MANAGED_SLOT: '1',
      },
    });
    const p = { child, secret, start: Date.now() };
    child.stdin.on('error', () => {});
    let message = '';
    child.stderr.on('data', (chunk) => (message = (message + chunk).slice(-2000)));
    child.once('exit', (code) => {
      if (slots.get(k) !== p) return;
      stop(r, s);
      if (s !== 'live' || !code || closing) return;
      const list = (crashes.get(k) || []).filter((t) => Date.now() - t < 120000);
      crashes.set(k, [...list, Date.now()]);
      if (list.length >= 3) {
        run(
          "UPDATE cowork_artifacts SET desired_state='STOPPED',last_stop_reason='Crash loop',restart_count=? WHERE id=?",
          list.length,
          r.id,
        );
        return;
      }
      setTimeout(
        () =>
          serial(r.id, async () => {
            const row = byId(r.id);
            if (row?.desired_state === 'RUNNING' && !slots.has(k) && !row.archived_at) await start(row, s);
          }).catch(console.error),
        1000 * 2 ** list.length,
      );
    });
    try {
      await new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(Error('Runtime startup timed out')), 15000);
        const finish = (e) => {
          clearTimeout(timer);
          e ? fail(e) : ok();
        };
        child.once('error', finish);
        child.once('exit', () => finish(Error(message || 'Runtime exited before startup')));
        createInterface({ input: child.stdout }).on('line', (line) => {
          try {
            const m = JSON.parse(line);
            if (m.event === 'listening') {
              p.port = m.port;
              finish();
            } else if (m.event === 'error') finish(Error(m.message));
            else if (m.message) message = m.message;
          } catch {}
        });
      });
      const response = await internal(p, '/');
      if (response.status === 404 && r.kind === 'node') {
        const health = await internal(p, '/health');
        check(health.ok, 'Neither / nor /health passed the release check');
        p.page = 'health';
      } else check(response.status >= 200 && response.status < 400, 'Health check failed: ' + response.status);
      await response.body?.cancel();
      return p;
    } catch (e) {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit');
        child.stdin.end();
        await exit;
      }
      throw e;
    }
  }
  function install(r, s, p) {
    stop(r, s);
    slots.set(key(r, s), p);
    if (s === 'dev' && r.kind === 'node') {
      p.watcher = fs.watch(folder(r), { recursive: true }, (_, f) => {
        if (!f || !/^app[\\/]|^db[\\/]migrations[\\/]/.test(f)) return;
        clearTimeout(p.timer);
        p.timer = setTimeout(
          () =>
            serial(r.id, async () => {
              if (slots.get(key(r, s)) === p) await start(byId(r.id), s);
            }).catch((e) => (p.error = e.message)),
          450,
        );
      });
    }
  }
  async function start(r, s) {
    const p = await launch(r, s);
    install(r, s, p);
    return p;
  }
  async function publish(r, existing) {
    const dir = releases(r);
    fs.mkdirSync(dir, { recursive: true });
    const rid = existing || Date.now() + '-' + id();
    check(!existing || history(r).includes(existing), 'Release unavailable');
    const dest = confined(dir, rid);
    let p;
    try {
      if (!existing) fs.mkdirSync(dest);
      const summary = existing ? inspect(dest) : inspect(folder(r), dest);
      if (!existing) await build(r, dest, false, summary);
      await preflight({ ...r, released_id: rid }, dest);
      const { hash } = summary;
      const next = { ...r, released_id: rid };
      p = await launch(next, 'live', false);
      run(
        "UPDATE cowork_artifacts SET released_id=?,released_hash=?,released_at=?,desired_state='RUNNING',last_stop_reason=NULL,updated_at=? WHERE id=?",
        rid,
        hash,
        now(),
        now(),
        r.id,
      );
      install(next, 'live', p);
    } catch (e) {
      if (p?.child?.pid && p.child.exitCode === null && p.child.signalCode === null) {
        const exit = once(p.child, 'exit');
        p.child.stdin.end();
        await exit;
      } else {
        p?.child.stdin.end();
      }
      if (!existing)
        await fs.promises
          .rm(dest, { recursive: true, force: true, maxRetries: 8 })
          .catch((error) => console.error('Snapshot cleanup failed:', error.message));
      throw e;
    }
    for (const old of history(r)
      .filter((n) => n !== rid)
      .slice(2))
      fs.rmSync(confined(dir, old), { recursive: true, force: true });
  }
  function issue(r, s, user, subpath = '') {
    const cleanSub = String(subpath || '').replace(/^\/+/, '');
    const suffix = cleanSub || slots.get(key(r, s))?.page || '';
    if (!user) {
      for (const [token, t] of tickets)
        if (t.rid === r.id && !t.user && t.expires > Date.now() + 60000)
          return { path: base(r, s) + '/' + token + '/' + suffix };
    }
    if (tickets.size >= 4096) tickets.delete(tickets.keys().next().value);
    if (user) seen.set(user + ':' + r.id, Date.now());
    const token = id();
    tickets.set(token, { rid: r.id, s, user, expires: Date.now() + 14400000 });
    return { path: base(r, s) + '/' + token + '/' + suffix };
  }
  function route(a) {
    const t = tickets.get(a.token);
    check(t && t.expires > Date.now(), 'Preview expired');
    const r = byId(t.rid);
    check(r && !r.archived_at && r.slug === a.name && t.s === a.slot, 'Preview unavailable');
    check(
      t.user
        ? visible(r, t.user) && (t.s === 'live' || t.user === r.created_by_id)
        : t.s === 'live' && r.public_enabled,
      'Access revoked',
    );
    if (!t.user) {
      const window = Math.floor(Date.now() / 60000);
      const sample = publicHits.get(t.rid);
      const count = sample?.window === window ? sample.count + 1 : 1;
      publicHits.set(t.rid, { window, count });
      check(count <= 120, 'Too many public requests');
    }
    return serial(r.id, async () => {
      let p = slots.get(key(r, t.s));
      if (!p && t.s === 'live' && r.auto_start && r.desired_state === 'RUNNING') {
        const current = byId(r.id);
        check(
          current?.auto_start && current.desired_state === 'RUNNING' && !current.archived_at,
          'Application stopped',
        );
        p = await start(current, t.s);
      }
      check(p, 'Slot is stopped');
      return { port: p.port, secret: p.secret, public: !t.user };
    });
  }
  setInterval(() => {
    for (const [k, t] of tickets) if (t.expires < Date.now()) tickets.delete(k);
  }, 60000).unref();

  async function dispatch({ op, a = {}, user, workspace, admin }) {
    if (op === 'route') return route(a);
    if (op === 'public') {
      const r = get(
        'SELECT * FROM cowork_artifacts WHERE slug=? OR alias=? OR id=(SELECT artifact_id FROM cowork_artifact_aliases WHERE alias=?)',
        a.name,
        a.name,
        a.name,
      );
      check(r?.public_enabled && r.released_id && !r.archived_at && r.scope !== 'desktop', 'No public release');
      return issue(r, 'live', null, a.subpath || '');
    }
    check(user, 'Sign in first');
    if (op === 'template_list')
      return templates.map((code) => ({
        code,
        kind: code === 'blank' ? null : code === 'landing' ? 'html' : 'node',
        dataEntry: ['api', 'crud'].includes(code),
      }));
    if (op === 'list')
      return all('SELECT * FROM cowork_artifacts ORDER BY created_at DESC')
        .filter(
          (r) =>
            ((admin && a.admin) || visible(r, user)) &&
            (a.filter === 'all' || !!r.archived_at === (a.filter === 'archived')),
        )
        .map((r) => dto(r, user));
    if (op === 'create') {
      if (a.bundle)
        check(
          a.bundle.version === 1 && a.bundle.files && typeof a.bundle.files === 'object',
          'Invalid source bundle',
        );
      return create(a, user, workspace);
    }
    const row = get('SELECT * FROM cowork_artifacts WHERE slug=? OR id=?', a.slug ?? '', a.id ?? '');
    check(row && visible(row, user), 'Artifact not found');
    return serial(row.id, async () => {
      const r = byId(row.id),
        owner = r.created_by_id === user,
        s = a.slot === 'live' ? 'live' : 'dev';
      check(owner || (op === 'preview' && s === 'live'), 'Only the owner can manage this artifact');
      const home = folder(r),
        k = key(r, s);
      if (op === 'delete') {
        await Promise.all([stopAndWait(r, 'dev'), stopAndWait(r, 'live')]);
        if (a.mode === 'purge') {
          check(r.archived_at && a.confirm === r.slug, 'Archive first and confirm the slug');
          check(r.scope === 'workspace', 'Legacy folder must be reviewed manually');
          const tomb = home + '.deleted-' + id();
          fs.renameSync(home, tomb);
          try {
            transaction(() => {
              run("DELETE FROM cowork_share_grants WHERE resource_type='artifact' AND resource_id=?", r.id);
              run('DELETE FROM cowork_artifacts WHERE id=?', r.id);
            });
          } catch (e) {
            fs.renameSync(tomb, home);
            throw e;
          }
          fs.rmSync(tomb, { recursive: true, force: true });
          return { ok: true };
        }
        run(
          "UPDATE cowork_artifacts SET archived_at=?,public_enabled=0,desired_state='STOPPED' WHERE id=?",
          a.mode === 'restore' ? null : now(),
          r.id,
        );
        for (const [ticket, t] of tickets) if (t.rid === r.id) tickets.delete(ticket);
        return dto(byId(r.id), user);
      }
      check(!r.archived_at, 'Restore this artifact first');
      if (op === 'upgrade') {
        check(
          r.scope === 'desktop' && r.kind === 'html' && r.entry === 'index.html',
          'Unsupported legacy entry',
        );
        const upgraded = create(
          { title: r.title, htmlContent: fs.readFileSync(confined(home, r.entry), 'utf8') },
          user,
          workspace,
        );
        run('UPDATE cowork_artifacts SET archived_at=?,public_enabled=0 WHERE id=?', now(), r.id);
        return upgraded;
      }
      check(r.scope === 'workspace', 'Upgrade the old artifact to a private draft first');
      if (op === 'export') {
        const entries = {};
        let size = 0;
        for (const name of files(home)) {
          const rel = name.split(path.sep).join('/');
          if (
            !/^(app\/|db\/migrations\/|types\/|README\.md$|thumbnail\.jpg$)/.test(rel) ||
            rel.split('/').some((part) => part.startsWith('.'))
          )
            continue;
          const p = confined(home, name);
          size += fs.statSync(p).size;
          check(size <= 1024 * 1024 && Object.keys(entries).length < 500, 'Export limit is 1 MB or 500 files');
          entries[rel] = fs.readFileSync(p, 'base64');
        }
        return { version: 1, title: r.title, kind: r.kind, files: entries };
      }
      if (op === 'thumbnail') {
        const file = confined(home, 'thumbnail.jpg');
        if (a.image === null) fs.rmSync(file, { force: true });
        else {
          const buf =
            a.capture === true && !remote ? await screenshot(r) : Buffer.from(String(a.image), 'base64');
          check(buf.length <= 100000 && buf[0] === 255 && buf[1] === 216, 'Use a JPEG thumbnail under 100 KB');
          fs.writeFileSync(file, buf);
        }
        return dto(r, user);
      }
      if (op === 'duplicate') return create(a, user, workspace, r);
      if (op === 'share') {
        if (a.publicEnabled === undefined) {
          const subject = a.userId || null;
          if (subject) check(get('SELECT id FROM users WHERE id=?', subject), 'Unknown user');
          check(subject || a.everyone === true, 'Choose userId or everyone');
          if (a.revoke)
            run(
              "DELETE FROM cowork_share_grants WHERE resource_type='artifact' AND resource_id=? AND subject_id IS ?",
              r.id,
              subject,
            );
          else
            run(
              "INSERT OR IGNORE INTO cowork_share_grants VALUES(?,'artifact',?,?,?,?)",
              id(),
              r.id,
              subject ? 'user' : 'everyone',
              subject,
              now(),
            );
          return { ok: true };
        }
      }
      if (op === 'update' || op === 'share') {
        const alias = a.alias === null ? r.slug : a.alias?.trim().toLowerCase() || r.alias;
        if (alias !== r.alias) nameAvailable(alias, r.id);
        check(!a.publicEnabled || r.released_id, 'Release before enabling public access');
        const title = (a.title ?? r.title).trim();
        check(title && title.length <= 160, 'Invalid title');
        transaction(() => {
          if (alias !== r.alias && r.alias)
            run('INSERT OR IGNORE INTO cowork_artifact_aliases VALUES(?,?)', r.alias, r.id);
          run(
            'UPDATE cowork_artifacts SET title=?,alias=?,description=?,data_entry=?,auto_start=?,public_enabled=?,updated_at=? WHERE id=?',
            title,
            alias,
            a.description ?? r.description,
            Number(a.dataEntry ?? r.data_entry),
            Number(a.autoStart ?? r.auto_start),
            Number(a.publicEnabled ?? r.public_enabled),
            now(),
            r.id,
          );
        });
        if (a.dataEntry !== undefined && !!a.dataEntry !== !!r.data_entry) {
          const running = ['dev', 'live'].filter((slot) => slots.has(key(r, slot)));
          await Promise.all(running.map((slot) => stopAndWait(r, slot)));
          for (const slot of running) await start(byId(r.id), slot);
        }
      } else if (op === 'build' || op === 'lint') return build(r, home, op === 'lint');
      else if (op === 'release' || op === 'rollback') {
        if (op === 'rollback') check(a.releaseId, 'Select a release');
        await publish(r, op === 'rollback' ? a.releaseId : null);
      } else if (op === 'releases')
        return history(r).map((releaseId) => ({ releaseId, current: r.released_id === releaseId }));
      else if (op === 'delete_release') {
        check(
          history(r).includes(a.releaseId) && a.releaseId !== r.released_id,
          'Cannot remove active or missing release',
        );
        fs.rmSync(confined(releases(r), a.releaseId), { recursive: true });
      } else if (op === 'start' || op === 'dev_start') {
        crashes.delete(k);
        if (!slots.has(k)) await start(r, s);
        if (s === 'live')
          run("UPDATE cowork_artifacts SET desired_state='RUNNING',last_stop_reason=NULL WHERE id=?", r.id);
        return { ...dto(byId(r.id), user), ...issue(r, s, user) };
      } else if (op === 'stop' || op === 'dev_stop') {
        await stopAndWait(r, s);
        if (s === 'live') run("UPDATE cowork_artifacts SET desired_state='STOPPED' WHERE id=?", r.id);
      } else if (op === 'preview') {
        if (!slots.has(k)) {
          check(
            (owner && s === 'dev') || (s === 'live' && r.desired_state === 'RUNNING' && r.auto_start),
            'Start the application first',
          );
          await start(r, s);
        }
        return issue(r, s, user);
      } else if (op === 'logs') {
        const f = confined(home, 'logs/' + s + '.log');
        return {
          logs: fs.existsSync(f)
            ? fs
                .readFileSync(f, 'utf8')
                .split('\n')
                .slice(-Math.min(400, Math.max(1, a.lines || 80)))
                .join('\n')
                .slice(-24000)
            : '',
          error: slots.get(k)?.error,
        };
      } else if (op === 'status') {
        const summary = inspect(home),
          dir = confined(home, 'data');
        const backups = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((x) => x.startsWith('app.db.bak-'))
          : [];
        return {
          ...dto(r, user),
          ...summary,
          changed: summary.hash !== r.released_hash,
          backups,
          storage: files(home, false).reduce((n, f) => n + fs.statSync(join(home, f)).size, 0),
          error: slots.get(key(r, 'dev'))?.error,
        };
      } else if (op === 'clean_backups') {
        check(a.confirm === r.slug, 'Confirm the slug');
        const dir = confined(home, 'data');
        for (const n of fs.readdirSync(dir)) if (n.startsWith('app.db.bak-')) fs.unlinkSync(confined(dir, n));
      } else if (op.startsWith('db_')) {
        check(r.kind === 'node', 'Only Node applications have databases');
        if (op === 'db_reset_dev') check(a.confirm === r.slug, 'Confirm the slug to reset Dev');
        if (op === 'db_reset_dev' || op === 'db_migrate') {
          check(s === 'dev', 'Live migrations run during release');
          await stopAndWait(r, s);
          if (op === 'db_reset_dev') {
            const suffix = '.previous-' + id();
            for (const n of ['', '-wal', '-shm', '-journal']) {
              const f = confined(home, 'data/app.dev.db' + n);
              if (fs.existsSync(f)) fs.renameSync(f, f + suffix);
            }
          }
          await start(r, s);
        }
        const p = slots.get(k);
        check(p, 'Start ' + s + ' before querying the database');
        const res = await internal(
          p,
          op === 'db_query' ? '/__vcore/db/query' : '/__vcore/db',
          op === 'db_query' ? a : null,
        );
        const result = await res.json();
        check(res.ok && !result.error, result.error || 'Database operation failed');
        return result;
      } else throw Error('Unknown artifact operation');
      return dto(byId(r.id), user);
    });
  }
  let closing = false;
  function shutdown() {
    closing = true;
    for (const p of slots.values()) p.child.stdin.end();
    db.close();
  }
  if (require.main === module) {
    const input = createInterface({ input: process.stdin });
    input.on('line', async (line) => {
      let seq;
      try {
        const msg = JSON.parse(line);
        seq = msg.seq;
        const result = await dispatch(msg);
        console.log(JSON.stringify({ seq, result }));
      } catch (error) {
        console.log(JSON.stringify({ seq, error: error.message }));
      }
    });
    input.on('close', () => {
      shutdown();
      process.exit(0);
    });
  }
  (async () => {
    for (const r of all(
      "SELECT * FROM cowork_artifacts WHERE scope='workspace' AND desired_state='RUNNING' AND auto_start=1 AND released_id IS NOT NULL AND archived_at IS NULL",
    )) {
      await serial(r.id, () => (slots.has(key(r, 'live')) ? null : start(r, 'live'))).catch(console.error);
    }
  })();

  return { dispatch, shutdown };
}
module.exports = createManager;
if (require.main === module) createManager(...process.argv.slice(2));
