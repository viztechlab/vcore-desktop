/**
 * Client-side conversion worker (one job per process).
 *
 * This is the entry esbuild bundles into `convert/convert.js`, which ships inside
 * the remote-workspace EXE and the SSH agent. It runs as its OWN process, never
 * inside `server.js`, for three reasons: a 500 MB conversion cannot take the
 * agent down with it, the native modules (sharp, canvas) live outside the asar,
 * and the caller gets a hard timeout by simply killing the child.
 *
 * Contract: ONE JSON job on stdin, ONE JSON line on stdout, exit 0. A failure is
 * still a result object (`ok: false`) so the caller never has to parse a stack
 * trace; a crash exits non-zero with the reason on stderr.
 *
 * Paths, never base64: the files are already on this machine.
 *
 *   {"mode":"capabilities"}
 *   {"in":"C:/ws/a.png","from":"png","to":"jpg","out":"C:/ws/b.jpg","options":{}}
 */
'use strict';

const fs = require('fs');
const path = require('path');

// The binaries this worker may use (ffmpeg, 7za) sit BESIDE the convert folder in
// the packaged app, so runtime.ts finds them through VCORE_RESOURCES.
if (!process.env.VCORE_RESOURCES) process.env.VCORE_RESOURCES = path.dirname(__dirname);

// The native packages (sharp, @napi-rs/canvas and their prebuilds) ship in `pkgs`,
// NOT `node_modules`: electron-builder strips any node_modules tree from
// extraResources, silently, and a worker without sharp converts nothing. Keeping
// the same packages under a name the packager does not touch makes the layout
// survive, and NODE_PATH makes `require('sharp')` find it.
const Module = require('module');
const pkgsDir = path.join(__dirname, 'pkgs');
if (fs.existsSync(pkgsDir)) {
    process.env.NODE_PATH = process.env.NODE_PATH
        ? pkgsDir + path.delimiter + process.env.NODE_PATH
        : pkgsDir;
    // eslint-disable-next-line no-underscore-dangle
    Module._initPaths();
}

const conv = require('../../apps/api/src/modules/ai-cowork/cowork-tools/conversion');

function readStdin() {
    try {
        const raw = fs.readFileSync(0, 'utf8');
        return raw.trim() ? JSON.parse(raw) : {};
    } catch (e) {
        throw new Error('The job on stdin is not valid JSON: ' + e.message);
    }
}

function capabilities() {
    return {
        ok: true,
        mode: 'capabilities',
        formats: { input: conv.inputFormats(), output: conv.outputFormats() },
        engines: conv.engineTable().map((e) => ({
            id: e.id,
            from: e.from,
            to: e.to,
            options: e.options.map((o) => o.key),
            available: e.available,
            missing: e.missing.map((m) => m.id),
        })),
        requirements: conv.requirementsUsed().map((r) => ({
            id: r.id,
            label: r.label,
            kind: r.kind,
            sizeMb: r.sizeMb,
            installed: r.detect(),
            unlocks: r.unlocks,
            install: conv.installHint(r),
        })),
    };
}

/** Section page numbers out of the options, so a name matches the page it holds. */
function pageNumbers(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    if (/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(text)) {
        const out = [];
        for (const part of text.split(',')) {
            const [a, b] = part.split('-').map(Number);
            if (b === undefined) { if (Number.isFinite(a)) out.push(a); continue; }
            for (let i = a; i <= b; i += 1) out.push(i);
        }
        return out.length ? out : null;
    }
    return null;
}

function ensureDir(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
}

function failure(e) {
    const err = e && typeof e === 'object' ? e : { message: String(e) };
    const out = { ok: false, error: err.message || String(e) };
    if (err.code) out.code = err.code;
    if (err.from) out.from = err.from;
    if (err.to) out.to = err.to;
    if (Array.isArray(err.requirements)) {
        out.requirements = err.requirements.map((r) => ({
            id: r.id,
            label: r.label,
            kind: r.kind,
            sizeMb: r.sizeMb,
            unlocks: r.unlocks,
            install: conv.installHint(r),
            winget: r.install && r.install.winget ? r.install.winget : null,
            npm: r.install && r.install.npm ? r.install.npm : null,
            url: r.install ? r.install.url : null,
        }));
    }
    if (Array.isArray(err.possible)) out.possible = err.possible;
    return out;
}

async function convert(job) {
    const input = String(job.in || '');
    const outPath = String(job.out || '');
    const from = String(job.from || '').trim();
    const to = String(job.to || '').trim();
    if (!input || !outPath) throw new Error('`in` and `out` are required (absolute paths on this machine).');
    if (!from || !to) throw new Error('`from` and `to` are required.');
    if (!fs.existsSync(input)) throw new Error('Input file not found: ' + input);

    const buf = fs.readFileSync(input);
    const result = await conv.convertBuffer(buf, from, to, job.options && typeof job.options === 'object' ? job.options : {});

    const ext = result.to;
    const files = [];
    if (result.multi) {
        const dot = outPath.lastIndexOf('.');
        const stem = dot > 0 ? outPath.slice(0, dot) : outPath;
        let pages = pageNumbers(job.options && job.options.pages);
        if (!pages || pages.length !== result.buffers.length) pages = result.buffers.map((_, i) => i + 1);
        result.buffers.forEach((b, i) => {
            const target = `${stem}-page-${pages[i]}.${ext}`;
            ensureDir(target);
            fs.writeFileSync(target, b);
            files.push({ path: target, bytes: b.length });
        });
    } else {
        ensureDir(outPath);
        fs.writeFileSync(outPath, result.buffers[0]);
        files.push({ path: outPath, bytes: result.buffers[0].length });
    }

    return { ok: true, from: result.from, to: result.to, route: result.route, multi: !!result.multi, files };
}

(async () => {
    let job;
    try {
        job = readStdin();
        const out = job.mode === 'capabilities' ? capabilities() : await convert(job);
        process.stdout.write(JSON.stringify(out) + '\n');
    } catch (e) {
        // MissingRequirementError / ConversionError carry the useful fields; a
        // plain Error is still a clean JSON answer, never a stack trace.
        try {
            process.stdout.write(JSON.stringify(failure(e)) + '\n');
        } catch {
            process.stderr.write(String((e && e.stack) || e) + '\n');
            process.exitCode = 1;
        }
    }
})();
