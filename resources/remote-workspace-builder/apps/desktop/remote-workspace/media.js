/**
 * Media operations on THIS machine (the remote workspace client).
 *
 * `motion_media` used to be server-only: every probe, frame dump, derivative
 * and concat pulled the file to the API host, ran ffmpeg there, and pushed the
 * result back. That is the wrong machine. The media belongs to the user, the
 * CPU belongs to the user, and a 200 MB clip should never cross the LAN twice.
 *
 * So the split is the same one `motion.js` uses for renders:
 *   - The API keeps the RULES: which action was asked for, argument ranges,
 *     output naming, what the answer means to the agent.
 *   - This module keeps the WORK: ffmpeg and Playwright, next to the files.
 *
 * Only decisions and file paths cross the wire; pixels stay here.
 *
 * ffmpeg is resolved from the bundled resources with a PATH fallback (same rule
 * as motion.js), so a dev run works without a build.
 */
'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const { ffmpegBinary, runFfmpeg, loadChromium, chromiumExecutable } = require('./motion');

const MAX_FRAMES = 120;
const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 60 * 1000;
const FRAME_TIMEOUT_MS = 120 * 1000;
const ENCODE_TIMEOUT_MS = 15 * 60 * 1000;

/** Fail before the browser is up, and name the binary we tried. */
async function assertFfmpeg() {
    try {
        const result = await runFfmpeg(['-hide_banner', '-version'], 15000);
        if (result.code === 0) return;
        throw new Error((result.stderr || '').trim() || ('exit ' + String(result.code)));
    } catch (error) {
        throw new Error(
            'ffmpeg could not be started on this machine (' + ffmpegBinary() + '). '
            + 'Detail: ' + (error && error.message ? error.message : String(error)),
        );
    }
}

async function sizeOf(file) {
    try {
        return (await fsp.stat(file)).size;
    } catch {
        return 0;
    }
}

/* --- probe ---------------------------------------------------------------- */

/**
 * ffmpeg metadata. `ffmpeg -i <file>` exits 1 by design (no output file), and
 * the banner on stderr IS the metadata, so the exit code is not an error here.
 */
async function probeMedia(file) {
    await assertFfmpeg();
    const result = await runFfmpeg(['-hide_banner', '-i', file], PROBE_TIMEOUT_MS);
    const info = result.stderr || result.stdout || '';
    if (!/Input #0/.test(info)) {
        throw new Error('ffmpeg could not read that file: ' + (info.trim().slice(0, 400) || 'no output'));
    }

    const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
    const containerMatch = /Input #0,\s*([^,]+),/.exec(info);
    const videoMatch = /Stream #\d+:\d+.*?: Video: (\w+)[^\n]*?,\s*(\d+)x(\d+)[^\n]*?,\s*([\d.]+) fps/.exec(info);
    const audioMatches = [...info.matchAll(/Stream #\d+:\d+.*?: Audio: (\w+)[^\n]*?,\s*(\d+) Hz,\s*([^,\n]+)/g)];

    return {
        duration: durationMatch
            ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
            : null,
        container: containerMatch ? containerMatch[1].trim() : null,
        video: videoMatch
            ? {
                codec: videoMatch[1],
                width: Number(videoMatch[2]),
                height: Number(videoMatch[3]),
                fps: Number(videoMatch[4]),
                alpha: /alpha_mode\s*:\s*1/.test(info),
            }
            : null,
        audio: audioMatches.map((match) => ({
            codec: match[1],
            sampleRate: Number(match[2]),
            channels: match[3].trim(),
        })),
        sizeBytes: await sizeOf(file),
    };
}

/* --- extract -------------------------------------------------------------- */

function frameTimes(request, duration) {
    let times = Array.isArray(request.times)
        ? request.times.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value >= 0)
        : [];
    if (times.length === 0) {
        const start = Math.max(0, Number(request.start) || 0);
        const span = Math.max(0.001, duration - start);
        const every = Number(request.every);
        const count = Number(request.count);
        if (every > 0) {
            for (let time = start; time < start + span; time += every) times.push(Math.round(time * 1000) / 1000);
        } else if (count > 0) {
            const total = Math.min(MAX_FRAMES, Math.round(count));
            for (let index = 0; index < total; index += 1) {
                times.push(Math.round((start + (span * index) / total) * 1000) / 1000);
            }
        } else {
            times = [0];
        }
    }
    if (times.length > MAX_FRAMES) {
        throw new Error('At most ' + MAX_FRAMES + ' frames per call; got ' + times.length + '.');
    }
    return times;
}

/**
 * Frame sequence as PNG (alpha survives, and the analysis scripts expect it),
 * written straight into the folder the caller named.
 */
async function extractMedia(request) {
    await assertFfmpeg();
    const info = await probeMedia(request.file);
    if (!info.duration) throw new Error('Could not read the video duration.');
    const times = frameTimes(request, info.duration);

    await fsp.mkdir(request.outDir, { recursive: true });
    const frames = [];
    for (let index = 0; index < times.length; index += 1) {
        const time = times[index];
        const name = 'frame-' + String(index).padStart(3, '0') + '-' + time + 's.png';
        const target = path.join(request.outDir, name);
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', request.file, '-frames:v', '1'];
        if (request.chroma && /^#[0-9a-f]{6}$/i.test(request.chroma)) {
            args.push('-vf', 'chromakey=0x' + request.chroma.slice(1) + ':0.12:0.05');
        }
        if (Number(request.quality) > 0) args.push('-q:v', String(Number(request.quality)));
        args.push(target);
        const result = await runFfmpeg(args, FRAME_TIMEOUT_MS);
        if (result.code !== 0) {
            throw new Error('ffmpeg could not extract ' + time + 's: '
                + (result.stderr || '').trim().slice(0, 400));
        }
        frames.push({ time, name, path: request.outDirRel + '/' + name, bytes: await sizeOf(target) });
    }
    return { duration: info.duration, frames };
}

/* --- optimize ------------------------------------------------------------- */

/** A shareable derivative, encoded next to the source. */
async function optimizeMedia(request) {
    await assertFfmpeg();
    const format = String(request.format || '').toLowerCase();
    if (!['gif', 'webp', 'mp4', 'webm'].includes(format)) {
        throw new Error('optimize needs format gif, webp, mp4 or webm.');
    }
    const fps = Number(request.fps) > 0 ? Number(request.fps) : undefined;
    const width = Number(request.width) > 0 ? Math.round(Number(request.width) / 2) * 2 : undefined;
    const output = path.join(request.outDir, request.outName + '.' + format);
    await fsp.mkdir(request.outDir, { recursive: true });

    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    if (Number(request.start) > 0) args.push('-ss', String(Number(request.start)));
    args.push('-i', request.file);
    if (Number(request.duration) > 0) args.push('-t', String(Number(request.duration)));

    const scale = width ? 'scale=' + width + ':-2:flags=lanczos' : null;

    if (format === 'gif') {
        const chain = [fps ? 'fps=' + fps : 'fps=15', scale].filter(Boolean).join(',');
        args.push(
            '-filter_complex',
            '[0:v]' + chain + ',split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse',
            '-loop', request.loop === false ? '1' : '0',
            '-an',
            output,
        );
    } else if (format === 'webp') {
        const chain = [fps ? 'fps=' + fps : null, scale, 'format=rgba'].filter(Boolean).join(',');
        args.push(
            '-vf', chain,
            '-c:v', 'libwebp',
            '-lossless', '0',
            '-q:v', String(Number(request.quality) || 75),
            '-loop', request.loop === false ? '1' : '0',
            '-an',
            output,
        );
    } else if (format === 'webm') {
        const chain = [fps ? 'fps=' + fps : null, scale,
            request.alpha ? 'format=yuva420p' : 'format=yuv420p'].filter(Boolean).join(',');
        args.push(
            '-vf', chain,
            '-c:v', 'libvpx-vp9',
            '-b:v', '0',
            '-crf', String(Number(request.quality) || 30),
            '-row-mt', '1',
            '-auto-alt-ref', '0',
            ...(request.alpha ? ['-pix_fmt', 'yuva420p'] : []),
            '-an',
            output,
        );
    } else {
        const chain = [fps ? 'fps=' + fps : null, scale, 'format=yuv420p'].filter(Boolean).join(',');
        args.push(
            ...(chain ? ['-vf', chain] : []),
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', String(Number(request.quality) || 20),
            '-movflags', '+faststart',
            '-an',
            output,
        );
    }

    const result = await runFfmpeg(args, ENCODE_TIMEOUT_MS);
    if (result.code !== 0) {
        throw new Error('ffmpeg could not encode that ' + format + ': '
            + (result.stderr || '').trim().slice(0, 500));
    }
    const bytes = await sizeOf(output);
    if (!bytes) throw new Error('optimize produced an empty file.');
    if (bytes > MAX_OUTPUT_BYTES) {
        throw new Error('optimize output is ' + Math.round(bytes / 1024 / 1024) + ' MB; limit '
            + Math.round(MAX_OUTPUT_BYTES / 1024 / 1024) + ' MB.');
    }
    return { path: request.outDirRel + '/' + request.outName + '.' + format, bytes, format };
}

/* --- concat --------------------------------------------------------------- */

/**
 * Join clips into one film.
 *
 * Every input is normalised to one canvas + fps + SAR before the concat filter,
 * so shots from different lanes join without failing or drifting. Audio is kept
 * only when EVERY input has a track: a concat cannot invent silence, and
 * silently dropping half a narration is worse than saying the output is silent.
 */
async function concatMedia(request) {
    await assertFfmpeg();
    const files = (request.files || []).filter(Boolean);
    if (files.length < 2) throw new Error('concat needs at least two clips.');
    if (files.length > 20) throw new Error('concat accepts at most 20 clips; join them in stages.');

    const probes = await Promise.all(files.map((file) => probeMedia(file)));
    const first = (probes.find((probe) => probe.video) || {}).video || null;
    const even = (value) => Math.max(2, Math.round(value / 2) * 2);
    const width = even(Number(request.width) > 0 ? Number(request.width) : (first ? first.width : 1920));
    const height = even(Number(request.height) > 0 ? Number(request.height) : (first ? first.height : 1080));
    const fps = Math.max(1, Math.min(120, Math.round(Number(request.fps) > 0 ? Number(request.fps) : (first ? first.fps : 30))));
    const withAudio = probes.every((probe) => probe.audio.length > 0);

    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    for (const file of files) args.push('-i', file);

    const chains = [];
    for (let index = 0; index < files.length; index += 1) {
        chains.push(
            '[' + index + ':v]scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease,'
            + 'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=' + fps + ',format=yuv420p[v' + index + ']',
        );
    }
    const videoLabels = files.map((_, index) => '[v' + index + ']').join('');
    chains.push(videoLabels + 'concat=n=' + files.length + ':v=1:a=0[v]');
    if (withAudio) {
        const audioLabels = files.map((_, index) => '[' + index + ':a]').join('');
        chains.push(audioLabels + 'concat=n=' + files.length + ':v=0:a=1[a]');
    }

    await fsp.mkdir(request.outDir, { recursive: true });
    const output = path.join(request.outDir, request.outName + '.mp4');
    args.push('-filter_complex', chains.join(';'), '-map', '[v]');
    if (withAudio) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k');
    args.push(
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', String(Number(request.crf) > 0 ? Number(request.crf) : 18),
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        output,
    );

    const result = await runFfmpeg(args, ENCODE_TIMEOUT_MS);
    if (result.code !== 0) {
        throw new Error('ffmpeg could not join those clips: ' + (result.stderr || '').trim().slice(0, 500));
    }
    const bytes = await sizeOf(output);
    if (!bytes) throw new Error('concat produced an empty file.');
    if (bytes > MAX_OUTPUT_BYTES) {
        throw new Error('concat output is ' + Math.round(bytes / 1024 / 1024) + ' MB; limit '
            + Math.round(MAX_OUTPUT_BYTES / 1024 / 1024) + ' MB.');
    }
    const info = await probeMedia(output).catch(() => null);
    return {
        path: request.outDirRel + '/' + request.outName + '.mp4',
        bytes,
        duration: info ? info.duration : null,
        audio: withAudio,
    };
}

/* --- scroll capture ------------------------------------------------------- */

/** Encode a PNG sequence into one MP4 (the scroll recording). */
async function encodeFrames(framesDir, fps, output) {
    const result = await runFfmpeg([
        '-y', '-hide_banner', '-loglevel', 'error',
        '-framerate', String(fps),
        '-start_number', '0',
        '-i', path.join(framesDir, 'frame-%08d.png'),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        output,
    ], ENCODE_TIMEOUT_MS);
    if (result.code !== 0) {
        throw new Error('ffmpeg could not encode the scroll capture: ' + (result.stderr || '').trim().slice(0, 400));
    }
    return sizeOf(output);
}

/**
 * Record a page scroll as viewport screenshots, then encode them into a clip.
 * Sticky headers repeat in every frame, exactly like a real screen recording.
 *
 * A `path` is read from THIS machine, so relative assets in the page resolve
 * against their own folder - no base href and no HTML upload.
 */
async function scrollCapture(request, deps) {
    const chromium = loadChromium();
    if (!chromium) throw new Error('Chromium is unavailable in this build, so a scroll capture cannot run here.');

    const width = Math.round(Number(request.width) / 2) * 2;
    const height = Math.round(Number(request.height) / 2) * 2;
    if (!(width > 0) || !(height > 0)) throw new Error('scroll_capture needs width and height.');
    const fps = Number(request.fps) > 0 ? Number(request.fps) : 30;
    const maxFrames = Math.max(2, Math.min(MAX_FRAMES, Math.round(Number(request.maxFrames) || MAX_FRAMES)));
    const framesPerStep = Math.max(1, Math.min(10, Math.round(Number(request.framesPerStep) || 2)));
    const settle = Math.max(0, Math.round(Number(request.settleMs) || 250));
    const keepFrames = request.keepFrames === true || request.video === false;
    const warnings = [];

    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'vcore-scroll-'));
    const frameDir = path.join(tempRoot, 'frames');
    await fsp.mkdir(frameDir, { recursive: true });
    let browser = null;
    try {
        // Same rule as the renderer: hand Playwright the binary this bundle
        // shipped instead of the revision its module expects.
        const executablePath = chromiumExecutable();
        browser = await chromium.launch({
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--force-color-profile=srgb', '--hide-scrollbars', '--mute-audio'],
        });
        const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
        page.setDefaultTimeout(60000);

        if (request.path) {
            const abs = deps.safePath(request.path);
            if (!fs.existsSync(abs)) throw new Error('scroll_capture could not read ' + request.path + ' on this machine.');
            await page.goto(pathToFileURL(abs).href, { waitUntil: 'load', timeout: 60000 });
        } else if (request.url) {
            await page.goto(String(request.url), { waitUntil: 'load', timeout: 60000 });
        } else {
            throw new Error('scroll_capture needs a url or a workspace HTML path.');
        }

        await page.evaluate(async () => {
            if (document.fonts && document.fonts.ready) await document.fonts.ready;
        });

        const metrics = await page.evaluate((selector) => {
            const target = selector ? document.querySelector(selector) : document.scrollingElement;
            if (!target) return { scrollHeight: 0, clientHeight: 0 };
            return { scrollHeight: target.scrollHeight, clientHeight: target.clientHeight };
        }, request.selector || null);

        const scrollable = Math.max(0, (metrics.scrollHeight || 0) - height);
        const step = Number(request.step) > 0
            ? Math.round(Number(request.step))
            : Math.max(1, Math.round(height * 0.9));
        const positions = [];
        for (let y = 0; y <= scrollable; y += Math.max(step, Math.ceil(scrollable / maxFrames))) {
            positions.push(Math.min(scrollable, y));
        }
        if (positions[positions.length - 1] !== scrollable) positions.push(scrollable);
        if (positions.length > maxFrames) {
            warnings.push('scroll needs ' + positions.length + ' steps; capped at ' + maxFrames);
            positions.length = maxFrames;
        }

        let written = 0;
        for (const y of positions) {
            await page.evaluate((args) => {
                if (args.selector) {
                    const target = document.querySelector(args.selector);
                    if (target) target.scrollTop = args.y;
                } else {
                    window.scrollTo(0, args.y);
                }
            }, { y, selector: request.selector || null });
            await new Promise((resolve) => setTimeout(resolve, settle));
            await page.evaluate(() => new Promise((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }));
            const shot = await page.screenshot({ type: 'png' });
            for (let repeat = 0; repeat < framesPerStep; repeat += 1) {
                await fsp.writeFile(path.join(frameDir, 'frame-' + String(written).padStart(8, '0') + '.png'), shot);
                written += 1;
            }
        }
        await page.close();

        await fsp.mkdir(request.outDir, { recursive: true });
        let video = null;
        if (request.video !== false && written > 0) {
            const output = path.join(request.outDir, request.outName + '-scroll.mp4');
            const bytes = await encodeFrames(frameDir, fps, output);
            video = { path: request.outDirRel + '/' + request.outName + '-scroll.mp4', bytes };
        }

        let framesDirRel = null;
        let frames = null;
        if (keepFrames) {
            const target = path.join(request.outDir, request.outName + '-frames');
            await fsp.mkdir(target, { recursive: true });
            for (let index = 0; index < written; index += 1) {
                await fsp.copyFile(
                    path.join(frameDir, 'frame-' + String(index).padStart(8, '0') + '.png'),
                    // 3 digits, the same names the local lane writes, so a
                    // skill's `--frames <dir>` glob works on both lanes.
                    path.join(target, 'frame-' + String(index).padStart(3, '0') + '.png'),
                );
            }
            framesDirRel = request.outDirRel + '/' + request.outName + '-frames';
            frames = written;
        }

        return {
            scrollHeight: metrics.scrollHeight || 0,
            steps: positions.length,
            framesWritten: written,
            frames: framesDirRel ? { path: framesDirRel, count: frames } : null,
            video,
            warnings,
        };
    } finally {
        if (browser) {
            try { await browser.close(); } catch { /* already gone */ }
        }
        await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
}

module.exports = { probeMedia, extractMedia, optimizeMedia, concatMedia, scrollCapture, assertFfmpeg, MAX_INPUT_BYTES };
