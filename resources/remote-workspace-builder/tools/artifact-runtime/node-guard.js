#!/usr/bin/env node
/**
 * Module policy for `kind: node` artifacts (P2).
 *
 * Loaded as `node --require node-guard.js <entry>`, in the SAME process as the
 * artifact, so it patches `Module._load` before the first application line runs.
 * A denied module reads as a policy violation ("Module "node:child_process" is
 * not part of the artifact runtime."), not as a mysterious crash - that wording
 * is what `artifact_lint` and the log tail show the user.
 *
 * This is a SECOND layer, never the only one:
 *   1. `--permission` keeps writes inside the artifact folder (and `data/`) and
 *      blocks child processes and worker threads at the runtime level;
 *   2. this guard refuses the module BEFORE it is loaded, so `node:child_process`
 *      and `node:sqlite` cannot even be inspected;
 *   3. there is no `node_modules` inside an artifact, so a package that is not
 *      on the allowlist could not resolve anyway - the guard just says why.
 *
 * The allowlist is `node-packages.json` next to this file. If it is missing the
 * guard FAILS CLOSED: every builtin is refused, because silently allowing
 * everything would turn a packaging mistake into a security hole.
 *
 * Dynamic `import()` cannot be intercepted from a CommonJS preload; layer 1 is
 * what stops it (child_process is denied by `--permission`, and the fs read
 * scope is the artifact folder).
 */
'use strict';

const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(process.env.VCORE_ARTIFACT_ROOT || process.cwd());

function readPolicy() {
    const file = path.join(__dirname, 'node-packages.json');
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return {
            ok: true,
            builtins: new Set(Array.isArray(parsed.builtins) ? parsed.builtins : []),
            denied: new Set(Array.isArray(parsed.denied) ? parsed.denied : []),
            packages: new Set(Array.isArray(parsed.packages) ? parsed.packages : []),
        };
    } catch {
        return { ok: false, builtins: new Set(), denied: new Set(), packages: new Set() };
    }
}

const policy = readPolicy();

// Loaded BEFORE `Module._load` is patched, so `db.js` may require
// `node:sqlite` even though artifacts cannot. `@vcore/db` below is the only
// handle an artifact ever gets, and it applies the mode/pragma/SQL policy.
const { createArtifactDb } = require('./db.js');

let artifactDb = null;

/** One handle per process: the app and its modules share the same database. */
function vcoreDb() {
    if (!artifactDb) {
        artifactDb = createArtifactDb({
            file: process.env.VCORE_DB_FILE || '',
            // Anything that is not explicitly writable is read-only: a missing
            // env var must never upgrade an artifact to writes.
            mode: process.env.VCORE_DB_MODE === 'rw' ? 'rw' : 'off',
            migrationsDir: process.env.VCORE_DB_MIGRATIONS || null,
        });
    }
    return artifactDb;
}

function deny(request, hint) {
    const error = new Error(`Module "${request}" is not part of the artifact runtime.${hint ? ` ${hint}` : ''}`);
    error.code = 'ERR_ARTIFACT_MODULE_DENIED';
    return error;
}

function insideRoot(target) {
    const rel = path.relative(ROOT, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertAllowed(request, parent) {
    if (typeof request !== 'string' || request.length === 0) {
        throw deny(String(request));
    }

    if (Module.isBuiltin(request)) {
        const name = request.startsWith('node:') ? request.slice(5) : request;
        if (!policy.ok) {
            throw deny(request, 'The module policy file (node-packages.json) is missing from this runtime.');
        }
        if (policy.denied.has(name) || !policy.builtins.has(name)) {
            throw deny(request, 'Only the modules in node-packages.json are available, and this one is not on the list.');
        }
        return;
    }

    const from = parent && typeof parent.filename === 'string' ? parent.filename : path.join(ROOT, 'index.js');
    const looksRelative = request.startsWith('.');
    const looksAbsolute = path.isAbsolute(request);
    if (looksRelative || looksAbsolute) {
        const resolved = looksAbsolute ? request : path.resolve(path.dirname(from), request);
        if (!insideRoot(resolved)) {
            throw deny(request, 'A module outside the artifact folder cannot be loaded.');
        }
        return;
    }

    const top = request.startsWith('@') ? request.split('/').slice(0, 2).join('/') : request.split('/')[0];
    if (!policy.packages.has(request) && !policy.packages.has(top)) {
        throw deny(request, 'Artifacts cannot install packages; node-packages.json is the fixed library list.');
    }
}

const load = Module._load;
Module._load = function guardedLoad(request, parent, isMain) {
    // The runtime-provided library: `require('@vcore/db')` is answered HERE,
    // never by Node's resolver, so an artifact cannot shadow it with a file.
    if (request === '@vcore/db') return vcoreDb();
    assertAllowed(request, parent);
    return load.call(this, request, parent, isMain);
};

// The two escape hatches that bypass module loading entirely.
process.binding = () => {
    throw deny('process.binding');
};
process.dlopen = () => {
    throw deny('process.dlopen');
};
