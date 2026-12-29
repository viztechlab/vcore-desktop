'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const managers = new Map();
function manager(root, directory) {
  const canonical = fs.realpathSync(root);
  if (managers.has(canonical)) return managers.get(canonical);
  const base = process.resourcesPath
    ? path.join(process.resourcesPath, 'artifact-desktop')
    : path.resolve(__dirname, '../../../artifact-desktop');
  const bundled = fs.existsSync(path.join(base, 'artifacts/manager.cjs'));
  const source = path.resolve(__dirname, '../../../../');
  const create = require(path.join(bundled ? base : source, 'artifacts/manager.cjs'));
  const name = crypto.createHash('sha256').update(canonical).digest('hex');
  const registry = path.join(directory, 'artifact-registries');
  fs.mkdirSync(registry, { recursive: true });
  const instance = create(
    path.join(registry, name + '.db'),
    registry,
    bundled ? path.join(base, 'agent-modules') : path.resolve(source, '../ui/node_modules'),
    true,
  );
  managers.set(canonical, instance);
  return instance;
}
module.exports = async function handle({ req, res, p, root, directory, sendJson, readBody }) {
  const runtime = manager(root, directory);
  if (p === '/api/artifact/desktop') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST required' });
    const { op, a } = JSON.parse(await readBody(req, 2 * 1024 * 1024));
    if (
      ![
        'create',
        'list',
        'status',
        'build',
        'lint',
        'dev_start',
        'dev_stop',
        'start',
        'stop',
        'preview',
        'release',
        'releases',
        'rollback',
        'db_status',
        'db_query',
        'db_reset_dev',
        'db_migrate',
        'duplicate',
        'update',
        'logs',
        'delete',
        'delete_release',
        'thumbnail',
        'clean_backups',
      ].includes(op) ||
      a?.publicEnabled !== undefined
    )
      return sendJson(res, 400, { error: 'This action is unavailable on remote workspaces' });
    try {
      return sendJson(res, 200, await runtime.dispatch({ op, a, workspace: root, user: 'owner' }));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }
  const [, slot, name, token, sub] =
    p.match(/^\/api\/artifact\/desktop\/(live|dev)\/([a-z0-9-]+)\/([0-9a-f-]+)\/(.*)$/) || [];
  if (
    !slot ||
    sub.includes('%') ||
    sub.includes('\\') ||
    sub.includes('..') ||
    (sub.startsWith('__vcore') && !['__vcore/live.js', '__vcore/rev'].includes(sub))
  )
    return sendJson(res, 403, { error: 'Invalid preview' });
  const { port, secret } = await runtime.dispatch({ op: 'route', a: { slot, name, token } });
  const headers = { 'x-vcore-slot-token': secret };
  for (const key of ['content-type', 'accept', 'last-event-id'])
    if (req.headers[key]) headers[key] = req.headers[key];
  const upstream = http.request(
    {
      host: '127.0.0.1',
      port,
      path: '/' + sub + new URL(req.url, 'http://localhost').search,
      headers,
      method: req.method,
    },
    (reply) => {
      const h = {};
      for (const key of ['content-type', 'location']) if (reply.headers[key]) h[key] = reply.headers[key];
      res.writeHead(reply.statusCode, h);
      reply.pipe(res);
    },
  );
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
};

module.exports.shutdown = () => {
  for (const mgr of managers.values()) mgr.shutdown();
  managers.clear();
};
