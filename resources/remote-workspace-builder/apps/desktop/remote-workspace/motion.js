/**
 * Motion render on THIS machine (the remote workspace client).
 *
 * Same pipeline as the server-side renderer, same output: seek the paused
 * timeline to `i / fps`, screenshot one frame, repeat, encode the PNG sequence
 * with ffmpeg. Nothing is recorded live and nothing is uploaded, so the film is
 * the render the agent would get in a local workspace (the H.264 bitstream can
 * differ when one machine uses a hardware encoder - see hardwareEncoder()).
 *
 * Division of labour (important):
 *   - The API owns COMPOSITION PREPROCESSING: `data-*` validation, audio
 *     extraction, GSAP/Three inlining, asset assertions. It sends the
 *     capture-ready HTML, so this module NEVER re-implements those rules.
 *   - This module owns CAPTURE + ENCODE, because Chromium and the CPU are here,
 *     next to the composition's own assets.
 *
 * Assets stay relative: the prepared HTML is written to a temp dir with a
 * `<base href>` pointing at the real composition folder, so an `<img>` or
 * `<audio src="assets/...">` resolves against the user's own files without
 * copying a single byte.
 *
 * ffmpeg is resolved from the bundled resources (same pattern as officecli.exe)
 * with a PATH fallback, so a dev run works without a build.
 */
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const { MOTION_RUNTIME_SCRIPT } = require('./motion-runtime');
const lazy = require('./lazy-resources');
// The browser binary is resolved by browser.js, which already knows every place
// a bundled Chromium can live and how to ignore a revision mismatch.
const { headlessShellBinary, fullChromiumBinary } = require('./browser');

const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_LAYOUT = 'stereo';
const ENCODE_TIMEOUT_MS = 10 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 60 * 1000;
const RENDER_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/* ── ffmpeg ──────────────────────────────────────────────────────────────── */

/** Bundled ffmpeg, else the one on PATH. */
function ffmpegBinary() {
    // Lazy payload in the portable EXE: unpack on the first real ffmpeg use.
    lazy.ensureBundled('ffmpeg');
    const exe = process.platform === 'win32' ? '.exe' : '';
    const candidates = [];
    if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg' + exe));
    }
    candidates.push(path.join(__dirname, 'ffmpeg', 'ffmpeg' + exe));
    candidates.push(path.join(__dirname, 'bin', 'ffmpeg' + exe));
    // Dev / headless from the repo. `@ffmpeg-installer` is the SAME binary the
    // API encodes with, so a repo run and a packaged app agree frame for frame.
    candidates.push(path.join(__dirname, '..', '..', '..', 'node_modules', '@ffmpeg-installer',
        'win32-x64', 'ffmpeg' + exe));
    candidates.push(path.join(__dirname, '..', '..', '..', 'tools', 'ffmpeg', 'ffmpeg' + exe));
    for (const candidate of candidates) {
        try { if (fs.existsSync(candidate)) return candidate; } catch { /* keep looking */ }
    }
    try {
        const installer = require('@ffmpeg-installer/ffmpeg');
        if (installer && typeof installer.path === 'string' && fs.existsSync(installer.path)) return installer.path;
    } catch { /* not installed here: PATH fallback */ }
    return 'ffmpeg' + exe;
}

/**
 * The Chromium binary to launch, resolved by folder PREFIX.
 *
 * Playwright resolves the path for the exact revision it expects, so a bundle
 * that shipped `chromium_headless_shell-1248` while the `playwright` module
 * wants 1234 fails with "Executable doesn't exist at ..." - which is what a
 * stale vendor folder produces. Handing Playwright an explicit `executablePath`
 * is the same rule browser.js follows, and the only one that survives a
 * revision bump on either side.
 */
function chromiumExecutable() {
    try {
        return headlessShellBinary() || fullChromiumBinary() || undefined;
    } catch {
        return undefined;
    }
}

function runFfmpeg(args, timeoutMs) {
    const bin = ffmpegBinary();
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            reject(new Error('ffmpeg could not start (' + bin + '): ' + e.message));
            return;
        }
        let stdout = '';
        let stderr = '';
        let settled = false;
        const killTree = () => {
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                } else {
                    child.kill('SIGKILL');
                }
            } catch { /* best effort */ }
        };
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            killTree();
            reject(new Error('ffmpeg timed out after ' + Math.round(timeoutMs / 1000) + 's'));
        }, timeoutMs);
        child.stdout?.on('data', (d) => { stdout += d.toString(); if (stdout.length > 200000) stdout = stdout.slice(-200000); });
        child.stderr?.on('data', (d) => { stderr += d.toString(); if (stderr.length > 200000) stderr = stderr.slice(-200000); });
        child.once('error', (e) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error('ffmpeg could not start (' + bin + '): ' + e.message));
        });
        child.once('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
        });
    });
}

async function ffmpegHasEncoder(name) {
    try {
        const result = await runFfmpeg(['-hide_banner', '-encoders'], 20000);
        return result.stdout.includes(' ' + name + ' ');
    } catch {
        return false;
    }
}

/**
 * Hardware H.264 encoders to probe, best first.
 *
 * ffmpeg LISTS all three on every platform, but a listed encoder is not
 * hardware: without the matching driver it fails at init. So each one is tried
 * on a synthetic frame pair with the exact arguments a real encode would use,
 * once per process. `null` means libx264 (CPU), never a failed export.
 */
const HW_ENCODERS = ['nvenc', 'amf', 'qsv'];

function encoderCodec(encoder) {
    return encoder === 'amf' ? 'h264_amf' : encoder === 'qsv' ? 'h264_qsv' : 'h264_nvenc';
}

/**
 * Encoder effort, mirroring the API's `quality` names.
 *
 * `standard` reproduces exactly what this module always encoded (libx264
 * veryfast, CRF 18), so a caller that passes no `quality` - which includes every
 * API build older than the option - gets byte-identical behaviour.
 */
const QUALITY = {
    draft: { crf: 28, preset: 'veryfast' },
    standard: { crf: 18, preset: 'veryfast' },
    high: { crf: 14, preset: 'slow' },
};

function qualityName(value) {
    return value === 'draft' || value === 'high' ? value : 'standard';
}

function qualitySettings(value) {
    return QUALITY[qualityName(value)];
}

/** Constant-quality flags at the selected effort (CRF 18 for `standard`). */
function hardwareArgs(encoder, quality) {
    const crf = String(qualitySettings(quality).crf);
    if (encoder === 'amf') {
        return ['-quality', 'quality', '-rc', 'cqp', '-qp_i', crf, '-qp_p', crf, '-qp_b', crf];
    }
    if (encoder === 'qsv') {
        return ['-global_quality', crf, '-look_ahead', '1'];
    }
    return ['-preset', 'p4', '-rc', 'vbr', '-cq', crf, '-b:v', '0'];
}

let cachedHardwareEncoder;

async function probeHardwareEncoder(encoder) {
    const target = path.join(os.tmpdir(), 'vcore-' + encoder + '-probe-' + process.pid + '-' + Date.now() + '.mp4');
    try {
        const result = await runFfmpeg([
            '-y', '-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'color=c=black:s=128x128:r=10:d=0.2',
            '-c:v', encoderCodec(encoder), ...hardwareArgs(encoder),
            '-f', 'mp4', target,
        ], 30000);
        if (result.code !== 0) return false;
        const info = await fsp.stat(target).catch(() => null);
        return !!info && info.size > 0;
    } catch {
        return false;
    } finally {
        await fsp.unlink(target).catch(() => undefined);
    }
}

async function hardwareEncoder() {
    if (cachedHardwareEncoder !== undefined) return cachedHardwareEncoder;
    for (const encoder of HW_ENCODERS) {
        if (await probeHardwareEncoder(encoder)) {
            cachedHardwareEncoder = encoder;
            return encoder;
        }
    }
    cachedHardwareEncoder = null;
    return null;
}

/**
 * Fail before the capture, not after 180 frames.
 *
 * ffmpeg is the ONE piece this machine must provide itself: the EXE ships
 * Chromium (it needs it for the browser tool) but not an encoder. Discovering
 * that after a full frame dump wastes minutes and buries the real cause, so the
 * check runs first and names the exact install command.
 */
async function assertFfmpeg() {
    try {
        const result = await runFfmpeg(['-hide_banner', '-version'], 15000);
        if (result.code === 0) return;
        throw new Error(result.stderr.trim() || 'exit ' + String(result.code));
    } catch (error) {
        throw new Error(
            'ffmpeg is required to encode motion on this machine and could not be started ('
            + ffmpegBinary() + '). Install it and make sure it is on PATH: '
            + '`winget install --id Gyan.FFmpeg -e` (Windows), `brew install ffmpeg` (macOS), '
            + 'or `apt install ffmpeg` (Linux). Detail: '
            + (error && error.message ? error.message : String(error)),
        );
    }
}

/* ── encode (mirrors apps/api/.../motion/motion-encode.ts) ───────────────── */

function round(seconds) {
    return Math.round(seconds * 1000) / 1000;
}

function audioInputArgs(tracks) {
    // Per-track length limit at the DEMUXER, not with atrim: the bundled
    // ffmpeg 4.1 asserts in trim.c when a filtergraph keeps pulling past a
    // trimmed stream and a frame starts exactly at the boundary.
    return tracks.flatMap((track) => [
        '-protocol_whitelist', 'file,pipe',
        '-t', String(track.duration),
        '-f', track.format,
        '-i', track.file,
    ]);
}

function audioFilterSegments(tracks, duration) {
    if (tracks.length === 0) return [];
    const format = 'aformat=sample_rates=' + AUDIO_SAMPLE_RATE + ':channel_layouts=' + AUDIO_LAYOUT;
    const filters = tracks.map((track, index) => {
        const delayMs = Math.round(track.start * 1000);
        const audible = Math.min(track.duration, duration - track.start);
        const fade = audible > 0 ? Math.min(0.6, audible / 4) : 0;
        const fadeOut = fade > 0 ? 'afade=t=out:st=' + round(audible - fade) + ':d=' + round(fade) + ',' : '';
        return '[' + (index + 1) + ':a]asetpts=PTS-STARTPTS,' + format + ',' + fadeOut
            + 'volume=' + track.volume + ',adelay=' + delayMs + '|' + delayMs + '[a' + index + ']';
    });
    const mixed = tracks.length === 1
        ? '[a0]'
        : tracks.map((_, index) => '[a' + index + ']').join('')
            + 'amix=inputs=' + tracks.length + ':duration=longest:dropout_transition=0,'
            + 'volume=' + tracks.length + ',';
    const totalSamples = Math.round(duration * AUDIO_SAMPLE_RATE);
    filters.push(mixed + format + ',apad=whole_len=' + totalSamples + '[audio]');
    return filters;
}

function videoFilterSegments(opts) {
    const pad = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
    if (opts.format === 'webm') {
        return ['[0:v]' + pad + ',format=yuva420p[v]'];
    }
    const color = /^#[0-9a-f]{6}$/i.test(opts.background)
        ? '0x' + opts.background.slice(1)
        : '0x000000';
    return [
        '[0:v]' + pad + ',format=rgba[fg]',
        'color=c=' + color + ':s=' + Math.round(opts.width) + 'x' + Math.round(opts.height)
        + ':r=' + opts.fps + ':d=' + round(opts.duration) + '[bg]',
        '[bg][fg]overlay=shortest=1:format=auto,format=yuv420p[v]',
    ];
}

async function encodeMotion(opts) {
    const pattern = path.join(opts.framesDir, 'frame-%08d.png');
    const audioSegments = audioFilterSegments(opts.audioTracks, opts.duration);
    const hasAudio = audioSegments.length > 0;
    const segments = [...videoFilterSegments(opts), ...audioSegments];
    const args = [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-framerate', String(opts.fps),
        '-start_number', '0',
        '-i', pattern,
        ...audioInputArgs(opts.audioTracks),
        '-filter_complex', segments.join(';'),
        '-map', '[v]',
        ...(hasAudio ? ['-map', '[audio]'] : []),
        '-pix_fmt', opts.format === 'webm' ? 'yuva420p' : 'yuv420p',
    ];

    const finish = async () => {
        const info = await fsp.stat(opts.outputPath);
        if (info.size === 0) throw new Error('ffmpeg produced an empty ' + opts.format + ' file.');
        return info.size;
    };

    if (opts.format === 'mp4') {
        const effort = qualitySettings(opts.quality);
        // Hardware encode is ON by default; `gpu: false` forces libx264. The
        // probe already proved the encoder can initialise here, and a failure
        // mid-encode retries once on the CPU so a driver hiccup cannot lose the
        // render.
        const hw = opts.gpu === false ? null : await hardwareEncoder();
        const attempts = hw ? [hw, null] : [null];
        let lastError = '';
        for (const encoder of attempts) {
            const codecArgs = encoder
                ? ['-c:v', encoderCodec(encoder), ...hardwareArgs(encoder, opts.quality)]
                : ['-c:v', 'libx264', '-preset', effort.preset, '-crf', String(effort.crf)];
            const runArgs = [
                ...args,
                ...codecArgs,
                '-movflags', '+faststart',
                ...(opts.audioTracks.length > 0 ? ['-c:a', 'aac', '-b:a', '192k'] : []),
                opts.outputPath,
            ];
            const result = await runFfmpeg(runArgs, ENCODE_TIMEOUT_MS);
            if (result.code === 0) return await finish();
            lastError = result.stderr.trim() || ('exit ' + String(result.code));
            if (encoder) await fsp.unlink(opts.outputPath).catch(() => undefined);
        }
        throw new Error('ffmpeg ' + opts.format + ' encode failed: ' + lastError.slice(0, 700));
    }

    const hasOpus = await ffmpegHasEncoder('libopus');
    args.push('-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-row-mt', '1', '-auto-alt-ref', '0');
    if (opts.audioTracks.length > 0) {
        args.push('-c:a', hasOpus ? 'libopus' : 'libvorbis', '-b:a', '160k');
    }
    args.push(opts.outputPath);

    const result = await runFfmpeg(args, ENCODE_TIMEOUT_MS);
    if (result.code !== 0) {
        throw new Error('ffmpeg ' + opts.format + ' encode failed: '
            + (result.stderr.trim() || 'exit ' + String(result.code)).slice(0, 700));
    }
    return await finish();
}

/** Container signature + one decoded frame. Catches "exit 0 but wrote garbage". */
async function verifyOutput(file, format) {
    const handle = await fsp.open(file, 'r');
    let header;
    try {
        header = Buffer.alloc(16);
        await handle.read(header, 0, 16, 0);
    } finally {
        await handle.close();
    }
    if (format === 'mp4') {
        if (header.length < 12 || header.toString('ascii', 4, 8) !== 'ftyp') {
            throw new Error('MP4 verification failed: missing ftyp box.');
        }
    } else if (header.length < 4
        || header[0] !== 0x1a || header[1] !== 0x45 || header[2] !== 0xdf || header[3] !== 0xa3) {
        throw new Error('WebM verification failed: missing EBML header.');
    }
    const result = await runFfmpeg(['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'null', '-'], VERIFY_TIMEOUT_MS);
    if (result.code !== 0 || result.stderr.trim()) {
        throw new Error('Motion output is not decodable: '
            + ((result.stderr.trim() || 'ffmpeg rejected the file').slice(0, 500)));
    }
}

async function extractPoster(videoFile, timeSeconds, target) {
    const result = await runFfmpeg([
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', String(Math.max(0, Math.round(timeSeconds * 1000) / 1000)),
        '-i', videoFile,
        '-frames:v', '1',
        target,
    ], VERIFY_TIMEOUT_MS);
    if (result.code !== 0) {
        throw new Error('Could not extract a poster frame: '
            + (result.stderr.trim() || 'ffmpeg failed').slice(0, 400));
    }
    return (await fsp.stat(target)).size;
}

/* ── Chromium ────────────────────────────────────────────────────────────── */

let chromiumModule = null;
let chromiumLoadError = null;

/**
 * Point Playwright at the Chromium bundled next to the EXE, then load it.
 *
 * `PLAYWRIGHT_BROWSERS_PATH` must be set BEFORE the require - Playwright reads
 * it at module load. Mirrors browser.js: a portable EXE unpacks to a new temp
 * dir each launch, so the per-user cache would be empty or re-downloaded.
 */
function loadChromium() {
    if (chromiumModule || chromiumLoadError) return chromiumModule;
    try {
        // Only motion calls this, so unpacking the bundled Chromium here stays
        // lazy (the normal browser feature unpacks it from browser.js launch).
        if (!lazy.ensureBundled('ms-playwright')) {
            throw new Error('The bundled Chromium could not be unpacked for this build.');
        }
        if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
            const fsSync = require('fs');
            const candidates = [path.join(__dirname, 'vendor', 'ms-playwright')];
            if (process.resourcesPath) {
                const bundled = path.join(process.resourcesPath, 'ms-playwright');
                if (lazy.isBundled('ms-playwright') || fsSync.existsSync(bundled)) candidates.unshift(bundled);
                else candidates.push(bundled);
            }
            for (const candidate of candidates) {
                if (fsSync.existsSync(candidate)) {
                    process.env.PLAYWRIGHT_BROWSERS_PATH = candidate;
                    break;
                }
            }
        }
        // Plain Playwright first: rendering wants determinism, not stealth.
        try {
            chromiumModule = require('playwright').chromium;
        } catch {
            chromiumModule = require('patchright').chromium;
        }
    } catch (e) {
        chromiumLoadError = e;
        chromiumModule = null;
    }
    return chromiumModule;
}

function injectBaseHref(html, href) {
    const tag = '<base href="' + String(href).replace(/"/g, '&quot;') + '">';
    if (/<base\s/i.test(html)) return html.replace(/<base\s[^>]*>/i, tag);
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
    if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + '<head>' + tag + '</head>');
    return tag + html;
}

/* ── render ──────────────────────────────────────────────────────────────── */

function framePath(dir, index) {
    return path.join(dir, 'frame-' + String(index).padStart(8, '0') + '.png');
}

/**
 * Render one composition that already lives on this machine.
 *
 * @param {{ html: string, absPath: string, fps: number, width: number,
 *           height: number, duration: number, background: string,
 *           audio: Array<{src: string, format: string, start: number,
 *                         duration: number, volume: number}>,
 *           formats: string[], posterAt?: number, outDir: string,
 *           outName: string }} payload
 * @param {{ safePath: (rel: string) => string, log?: (line: string) => void }} deps
 */
async function renderMotion(payload, deps) {
    const startedAt = Date.now();
    const frames = Math.max(1, Math.ceil(payload.duration * payload.fps));
    const compositionDir = path.dirname(payload.absPath);
    // A still pass captures PNGs and stops. No encoder is involved, so it must
    // not fail on a machine whose ffmpeg is missing or broken - the whole point
    // of stills is to look at the work BEFORE paying for a render.
    const stillTimes = (Array.isArray(payload.stills) ? payload.stills : [])
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value) && value >= 0);

    if (!stillTimes.length) await assertFfmpeg();

    const chromium = loadChromium();
    if (!chromium) {
        throw new Error(
            'Chromium is unavailable in this build, so motion cannot be rendered here. '
            + (chromiumLoadError ? String(chromiumLoadError.message || chromiumLoadError) : ''),
        );
    }

    // Audio paths come in RELATIVE to the composition folder; resolve them on
    // this machine and keep the jail check, so a crafted src cannot read
    // outside the allowed roots.
    const audioTracks = (payload.audio || []).map((track) => {
        const abs = deps.safePath(path.resolve(compositionDir, track.src));
        return {
            file: abs,
            format: track.format,
            start: track.start,
            duration: track.duration,
            volume: track.volume,
        };
    });

    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'vcore-motion-'));
    const framesDir = path.join(tempRoot, 'frames');
    await fsp.mkdir(framesDir, { recursive: true });
    const documentPath = path.join(tempRoot, 'composition.html');
    const baseHref = pathToFileURL(compositionDir + path.sep).href;
    await fsp.writeFile(documentPath, injectBaseHref(payload.html, baseHref), 'utf8');

    const deadline = Date.now() + RENDER_TIMEOUT_MS;
    let browser = null;
    let driver = 'unknown';
    try {
        // Launch by PATH: the bundled revision is authoritative, not whatever
        // the installed `playwright` module happens to expect.
        const executablePath = chromiumExecutable();
        browser = await chromium.launch({
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                '--force-color-profile=srgb',
                '--force-device-scale-factor=1',
                '--hide-scrollbars',
                '--mute-audio',
                '--allow-file-access-from-files',
            ],
        });
        const context = await browser.newContext({
            viewport: { width: Math.round(payload.width), height: Math.round(payload.height) },
            deviceScaleFactor: 1,
            reducedMotion: 'no-preference',
        });
        const page = await context.newPage();
        page.setDefaultTimeout(60000);

        const pageErrors = [];
        const failedFiles = [];
        page.on('pageerror', (error) => pageErrors.push(String(error && error.message || error)));
        page.on('requestfailed', (request) => {
            const url = String(request.url() || '');
            if (url.startsWith('file:')) failedFiles.push(url);
        });

        await page.goto(pathToFileURL(documentPath).href, { waitUntil: 'load', timeout: 60000 });
        await page.addScriptTag({ content: MOTION_RUNTIME_SCRIPT });
        await page.waitForFunction(
            () => window.__vcoreMotion && window.__vcoreMotion.status !== 'pending',
            undefined,
            { timeout: 20000 },
        );

        const meta = await page.evaluate(() => {
            const bridge = window.__vcoreMotion;
            if (!bridge) return { error: 'runtime bridge missing' };
            if (bridge.status === 'error') return { error: String(bridge.error) };
            return { driver: String(bridge.driver), duration: Number(bridge.duration), fps: Number(bridge.fps) };
        });
        if (meta.error) {
            throw new Error(
                'Composition is not seekable: ' + meta.error
                + (failedFiles.length ? '\n- failed local file: ' + failedFiles.join('; ') : '')
                + (pageErrors.length ? '\n- page error: ' + pageErrors.join('; ') : ''),
            );
        }
        if (meta.driver === 'static' && /gsap|__timelines|__motion|@keyframes|animation\s*:|THREE\./i.test(payload.html)) {
            throw new Error(
                'Composition rendered as a STATIC film: no seekable timeline was found.\n'
                + '- driver: static\n'
                + (failedFiles.length ? '- failed local file: ' + failedFiles.join('; ') + '\n' : '')
                + (pageErrors.length ? '- page error: ' + pageErrors.join('; ') + '\n' : '')
                + 'Fix the timeline (a paused GSAP timeline in window.__timelines[id], '
                + 'or window.__motion.seek(t)) and render again.',
            );
        }
        driver = meta.driver;

        const clip = {
            x: 0,
            y: 0,
            width: Math.round(payload.width),
            height: Math.round(payload.height),
        };

        // PRE-RENDER REVIEW: one seek + one screenshot per requested time.
        // Same page, viewport and runtime as the render, so a still cannot
        // disagree with the film it is reviewing. Names match the API's own
        // still pass (<clamped>s.png) so a path means the same thing on both
        // lanes.
        if (stillTimes.length) {
            const stillsRel = payload.stillsDir
                || (payload.outDir.replace(/\/+$/, '') + '/' + payload.outName + '-stills');
            const stillsDirAbs = deps.safePath(stillsRel);
            await fsp.mkdir(stillsDirAbs, { recursive: true });
            const stills = [];
            for (let index = 0; index < stillTimes.length; index += 1) {
                // Clamp into the film: a seek past the end would capture the
                // last frame and report a time that never existed.
                const at = Math.min(stillTimes[index], Math.max(0, payload.duration - 1 / payload.fps));
                await page.evaluate((t) => window.__vcoreMotion.seek(t), at);
                const name = Math.round(at * 1000) / 1000 + 's.png';
                const target = path.join(stillsDirAbs, name);
                await page.screenshot({
                    path: target,
                    clip,
                    omitBackground: true,
                    animations: 'allow',
                    caret: 'hide',
                });
                stills.push({
                    time: Math.round(at * 1000) / 1000,
                    bytes: (await fsp.stat(target)).size,
                    path: stillsRel.replace(/\\/g, '/').replace(/\/+$/, '') + '/' + name,
                });
                deps.onProgress?.({
                    stage: 'capture',
                    percent: Math.round(((index + 1) / stillTimes.length) * 100),
                    frame: index + 1,
                    frames: stillTimes.length,
                    message: 'Captured ' + (index + 1) + '/' + stillTimes.length + ' still(s).',
                });
            }
            await page.close();
            deps.log?.('Motion stills ' + payload.outName + ': ' + stills.length + ' frame(s) in '
                + Math.round((Date.now() - startedAt) / 1000) + 's');
            return {
                frames: 0,
                driver,
                duration: payload.duration,
                fps: payload.fps,
                stills,
                quality: qualityName(payload.quality),
                files: [],
                poster: null,
                ms: Date.now() - startedAt,
            };
        }

        for (let index = 0; index < frames; index += 1) {
            if (Date.now() > deadline) {
                throw new Error('Motion render exceeded ' + Math.round(RENDER_TIMEOUT_MS / 60000)
                    + ' minutes at frame ' + (index + 1) + '/' + frames + '.');
            }
            const time = index / payload.fps;
            await page.evaluate((t) => window.__vcoreMotion.seek(t), time);
            await page.screenshot({
                path: framePath(framesDir, index),
                clip,
                omitBackground: true,
                animations: 'allow',
                caret: 'hide',
            });
            deps.onProgress?.({
                stage: 'capture',
                // Same split as the API renderer: capture 2..90, encode/poster
                // the rest, so the remote card's bar moves like a local one.
                percent: 2 + Math.round(((index + 1) / frames) * 88),
                frame: index + 1,
                frames,
                message: 'Rendered ' + (index + 1) + '/' + frames + ' frames.',
            });
        }
        await page.close();

        // Outputs land straight in the workspace folder the API asked for, so
        // the caller reads them back through its normal file tools.
        const outDirAbs = deps.safePath(payload.outDir);
        await fsp.mkdir(outDirAbs, { recursive: true });

        const files = [];
        let firstVideo = null;
        for (const [formatIndex, format] of payload.formats.entries()) {
            const outputPath = path.join(outDirAbs, payload.outName + '.' + format);
            deps.onProgress?.({
                stage: 'encode',
                percent: 90 + Math.round((formatIndex / Math.max(1, payload.formats.length)) * 9),
                message: 'Encoding ' + format.toUpperCase() + '...',
            });
            const bytes = await encodeMotion({
                framesDir,
                fps: payload.fps,
                format,
                outputPath,
                duration: payload.duration,
                width: payload.width,
                height: payload.height,
                background: payload.background,
                audioTracks,
                quality: payload.quality,
                // Hardware encode is ON unless the caller says otherwise; the
                // probe in encodeMotion picks NVENC/AMF/QSV or libx264.
                gpu: payload.gpu !== false,
            });
            await verifyOutput(outputPath, format);
            if (bytes > MAX_OUTPUT_BYTES) {
                throw new Error('Rendered ' + format + ' is ' + Math.round(bytes / 1024 / 1024)
                    + ' MB; the limit is ' + Math.round(MAX_OUTPUT_BYTES / 1024 / 1024) + ' MB.');
            }
            firstVideo = firstVideo || outputPath;
            files.push({
                format,
                bytes,
                path: payload.outDir.replace(/\\/g, '/').replace(/\/+$/, '') + '/' + payload.outName + '.' + format,
            });
        }

        let posterPath = null;
        if (firstVideo) {
            deps.onProgress?.({ stage: 'poster', percent: 99, message: 'Grabbing the poster frame...' });
            const target = path.join(outDirAbs, payload.outName + '-poster.png');
            try {
                await extractPoster(firstVideo, Number.isFinite(payload.posterAt) ? payload.posterAt : payload.duration / 2, target);
                posterPath = {
                    bytes: (await fsp.stat(target)).size,
                    path: payload.outDir.replace(/\\/g, '/').replace(/\/+$/, '') + '/' + payload.outName + '-poster.png',
                };
            } catch (error) {
                // A poster is a review aid, not part of the contract.
                deps.log?.('Poster frame failed: ' + (error && error.message ? error.message : error));
            }
        }

        deps.log?.('Motion render ' + payload.outName + ': ' + frames + ' frames in '
            + Math.round((Date.now() - startedAt) / 1000) + 's');

        return {
            frames,
            driver,
            duration: payload.duration,
            fps: payload.fps,
            // The resolved effort, so the API can say what actually encoded this
            // instead of assuming its request was understood.
            quality: qualityName(payload.quality),
            files,
            poster: posterPath,
            ms: Date.now() - startedAt,
        };
    } finally {
        if (browser) {
            try { await browser.close(); } catch { /* crashed browser */ }
        }
        await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
}

module.exports = { renderMotion, ffmpegBinary, runFfmpeg, loadChromium, chromiumExecutable };
