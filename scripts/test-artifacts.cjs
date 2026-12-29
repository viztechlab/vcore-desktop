const fs = require('fs'),
  path = require('path'),
  assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'VCORE test - '));
const file = path.join(root, 'test.db'),
  db = new DatabaseSync(file);
const sql = fs.readFileSync('crates/vcore-db/migrations/0001_init.sql', 'utf8');
db.exec(
  'CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ("owner"), ("guest");'.replaceAll(
    '"',
    "'",
  ),
);
for (const name of ['cowork_artifacts', 'cowork_artifact_aliases', 'cowork_share_grants']) {
  const i = sql.indexOf('CREATE TABLE IF NOT EXISTS ' + name + ' (');
  db.exec(sql.slice(i, sql.indexOf(');', i) + 2));
}
db.close();
const packaged = process.argv.includes('--packaged');
const child = require('child_process').spawn(
  packaged ? 'target/release/artifact-node/node.exe' : process.execPath,
  [
    packaged ? 'target/release/artifacts/manager.cjs' : 'resources/artifacts/manager.cjs',
    file,
    root,
    path.resolve(packaged ? 'target/release/agent-modules' : 'ui/node_modules'),
  ],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);
const lines = require('readline').createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let seq = 0;
async function call(op, a = {}, user = 'owner') {
  child.stdin.write(JSON.stringify({ seq: ++seq, op, a, user, workspace: root }) + '\n');
  const resp = JSON.parse((await lines.next()).value);
  assert.equal(resp.seq, seq);
  if (resp.error) throw Error(resp.error);
  return resp.result;
}
async function measure(label, n, action) {
  const values = [];
  for (let i = 0; i < n; i++) {
    const begin = performance.now();
    await action();
    values.push(performance.now() - begin);
  }
  values.sort((a, b) => a - b);
  const percentile = (q) => values[Math.ceil(q * n) - 1].toFixed(2);
  console.log(label + ' n=' + n + ' median=' + percentile(0.5) + 'ms p95=' + percentile(0.95) + 'ms');
}
async function benchmark() {
  let sample;
  for (let i = 0; i < 50; i++) sample = await call('create', { title: 'Demo ' + i });
  await call('list');
  await measure('List 50 drafts via IPC', 40, () => call('list'));
  const row = await call('release', { slug: sample.slug });
  const { path: link } = await call('preview', { slug: row.slug, slot: 'live' });
  const { port, secret } = await call('route', { name: row.slug, slot: 'live', token: link.split('/')[3] });
  const read = async () => {
    const res = await fetch('http://127.0.0.1:' + port + '/', { headers: { 'x-vcore-slot-token': secret } });
    assert.equal(res.status, 200);
    await res.text();
  };
  await read();
  await measure('Warm HTML slot, loopback only', 50, read);
  await call('stop', { slug: row.slug, slot: 'live' });
}
async function test() {
  if (process.argv.includes('--benchmark')) await benchmark();
  for (const template of ['blank', 'landing', 'crud', 'api']) {
    const r = await call('create', { title: 'Demo', template }),
      slug = r.slug;
    console.log('Testing', template, slug);
    const act = (op, a = {}) => call(op, { slug, ...a });
    await assert.rejects(call('release', { slug }, 'guest'));
    if (template === 'blank') {
      const bundle = await act('export');
      const restored = await call('create', { bundle, kind: r.kind, title: r.title });
      assert.notEqual(restored.slug, slug);
      assert.equal(
        fs.readFileSync(path.join(restored.folder, restored.entry), 'utf8'),
        fs.readFileSync(path.join(r.folder, r.entry), 'utf8'),
      );
      await assert.rejects(call('create', { alias: r.alias, title: r.title }));
      await assert.rejects(
        call('create', { title: 'Bad import', bundle: { version: 1, files: { 'app/../outside': 'AA==' } } }),
      );
    }
    await act('dev_start');
    if (r.kind === 'node') {
      await act('db_query', { sql: "INSERT INTO items(title) VALUES ('dev')", write: true });
      assert.equal((await act('db_query', { sql: 'SELECT * FROM items' })).count, 1);
    }
    const v1 = await act('release');
    assert(!v1.publicEnabled);
    if (template === 'landing' && process.argv.includes('--capture')) {
      await act('thumbnail', { capture: true });
      assert.match((await act('status')).thumbnail, /^data:image\/jpeg/);
      await act('thumbnail', { image: null });
    }
    assert.equal((await act('status')).changed, false);
    await act('share', { userId: 'guest' });
    const preview = await call('preview', { slug, slot: 'live' }, 'guest');
    const route = () => call('route', { name: slug, slot: 'live', token: preview.path.split('/')[3] });
    await route();
    await act('share', { userId: 'guest', revoke: true });
    await assert.rejects(route());
    if (r.kind === 'node')
      assert.equal((await act('db_query', { slot: 'live', sql: 'SELECT * FROM items' })).count, 0);
    const entry = path.join(r.folder, r.entry);
    if (template === 'crud') {
      const original = fs.readFileSync(entry, 'utf8');
      fs.writeFileSync(entry, original + '\nconst broken: number = "not-a-number";\n');
      const tsLint = await act('lint');
      assert.equal(tsLint.ok, false);
      assert(tsLint.diagnostics.length >= 1);
      assert.equal(tsLint.diagnostics[0].file, 'app/server.ts');
      assert(tsLint.diagnostics[0].line > 0);
      fs.writeFileSync(entry, original);
      const bad = path.join(r.folder, 'db/migrations/002-invalid.sql');
      fs.writeFileSync(bad, 'THIS IS NOT SQL;');
      await assert.rejects(act('release'));
      fs.unlinkSync(bad);
      fs.writeFileSync(bad, 'CREATE TABLE preflight_only(id INTEGER);');
      fs.writeFileSync(
        entry,
        "import {createServer} from 'node:http'; createServer((req,res)=>{res.statusCode=500;res.end('Fail')}).listen(Number(process.env.PORT),'127.0.0.1')",
      );
      await assert.rejects(act('release'), /Health check/);
      const tables = await act('db_query', {
        slot: 'live',
        sql: "SELECT name FROM sqlite_schema WHERE name='preflight_only'",
      });
      assert.equal(tables.count, 0);
      fs.unlinkSync(bad);
      fs.writeFileSync(entry, original);
      assert.equal((await act('status')).releasedId, v1.releasedId);
      assert.equal((await act('db_query', { slot: 'live', sql: 'SELECT * FROM items' })).count, 0);
    }
    if (template === 'api') {
      await act('db_reset_dev', { confirm: slug });
      assert.equal((await act('db_query', { sql: 'SELECT * FROM items' })).count, 0);
      await act('update', { dataEntry: false });
      await assert.rejects(
        act('db_query', { write: true, sql: "INSERT INTO items(title) VALUES ('blocked')" }),
      );
      await act('update', { dataEntry: true });
      assert.equal((await act('db_query', { sql: 'SELECT * FROM items' })).count, 0);
    }
    if (template === 'blank') {
      const original = fs.readFileSync(entry, 'utf8');
      fs.writeFileSync(entry, original + '<script src="missing.js"></script>');
      const lintBad = await act('lint');
      assert.equal(lintBad.ok, false);
      assert.equal(lintBad.diagnostics.length, 1);
      assert.match(lintBad.diagnostics[0].message, /missing\.js/);
      fs.writeFileSync(entry, original);
      const lintOk = await act('lint');
      assert.equal(lintOk.ok, true);
      assert.equal(lintOk.diagnostics.length, 0);
      const { path: url } = await act('preview', { slot: 'live' });
      const old = await call('route', { name: slug, slot: 'live', token: url.split('/')[3] });
      fs.writeFileSync(entry, '<h1>New source</h1>');
      const oldHtml = await fetch('http://127.0.0.1:' + old.port + '/', {
        headers: { 'x-vcore-slot-token': old.secret },
      });
      assert.doesNotMatch(await oldHtml.text(), /New source/);
      await assert.rejects(act('delete_release', { releaseId: v1.releasedId }));
    }
    fs.appendFileSync(entry, '\n');
    assert.equal((await act('status')).changed, true);
    await act('release');
    assert.equal((await act('rollback', { releaseId: v1.releasedId })).releasedId, v1.releasedId);
    await act('delete');
    await act('delete', { mode: 'restore' });
    await act('delete');
    await act('delete', { mode: 'purge', confirm: slug });
  }
}
test()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    child.stdin.end();
    child.on('exit', () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8 }));
  });
