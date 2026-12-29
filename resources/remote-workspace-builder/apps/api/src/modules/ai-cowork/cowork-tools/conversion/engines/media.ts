/**
 * Audio and video through ffmpeg.
 *
 * The API host already ships a static ffmpeg (`@ffmpeg-installer`), which is the
 * only reason this family can exist without a new dependency - p2r3/convert
 * needs the same binary (compiled to wasm) for its audio/video handlers.
 *
 * Video targets are re-encoded rather than remuxed: a container change with
 * `-c copy` fails for most real pairs (h264 into webm, vp9 into avi), and a
 * confusing ffmpeg error is worse than a couple of seconds of encoding.
 *
 * Audio extraction from a video is the same code path with `-vn`, which is what
 * `mp4 -> mp3` resolves to.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { registerConverter } from '../graph';
import { ffmpegBinary } from '../runtime';
import { REQUIREMENTS } from '../requirements';

const AUDIO = ['mp3', 'wav', 'ogg', 'opus', 'flac', 'aac', 'm4a', 'aiff', 'wma', 'amr'];
const VIDEO = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'asf', 'm4v', 'mpg', 'mpeg', 'ts', '3gp', 'gif'];
const VIDEO_OUT = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'asf', 'gif'];

/** Lossy audio codec + bitrate per target extension. */
const AUDIO_CODEC: Record<string, { codec: string; bitrate?: string }> = {
    mp3: { codec: 'libmp3lame', bitrate: '192k' },
    wav: { codec: 'pcm_s16le' },
    ogg: { codec: 'libvorbis', bitrate: '160k' },
    opus: { codec: 'libopus', bitrate: '128k' },
    flac: { codec: 'flac' },
    aac: { codec: 'aac', bitrate: '192k' },
    m4a: { codec: 'aac', bitrate: '192k' },
    aiff: { codec: 'pcm_s16be' },
    wma: { codec: 'wmav2', bitrate: '192k' },
    amr: { codec: 'libopencore_amrnb', bitrate: '12.2k' },
};

function runFfmpeg(args: string[], timeoutMs = 20 * 60 * 1000): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile(ffmpegBinary(), ['-hide_banner', '-nostdin', ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
            if (!error) { resolve(); return; }
            if ((error as any)?.code === 'ENOENT') {
                reject(new Error('ffmpeg is not available on this server - audio and video conversion needs it.'));
                return;
            }
            const detail = (stderr || stdout || '').toString().trim().split(/\r?\n/).slice(-6).join(' | ').slice(0, 600);
            reject(new Error(`ffmpeg failed: ${detail || error.message}`));
        });
    });
}

async function convertMedia(input: Buffer, from: string, to: string): Promise<Buffer> {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-media-'));
    const inPath = path.join(tmp, `input.${from}`);
    const outPath = path.join(tmp, `output.${to}`);
    try {
        fs.writeFileSync(inPath, input);
        const audio = AUDIO_CODEC[to];
        if (audio) {
            // Audio target, from either family: drop any video stream.
            await runFfmpeg(['-y', '-i', inPath, '-vn', '-c:a', audio.codec, ...(audio.bitrate ? ['-b:a', audio.bitrate] : []), outPath]);
        } else if (to === 'gif') {
            await runFfmpeg([
                '-y', '-i', inPath,
                '-vf', 'fps=12,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse',
                '-loop', '0', outPath,
            ]);
        } else {
            const video = videoArgs(to);
            await runFfmpeg(['-y', '-i', inPath, ...video, outPath]);
        }
        if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
            throw new Error(`ffmpeg produced no ${to} file.`);
        }
        return fs.readFileSync(outPath);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

/** Encoder args per video container (H.264 is the one build that is everywhere). */
function videoArgs(to: string): string[] {
    switch (to) {
        case 'mp4':
        case 'mov':
        case 'm4v':
            return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'];
        case 'webm':
            return ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-c:a', 'libopus', '-b:a', '128k'];
        case 'mkv':
            return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k'];
        case 'avi':
            return ['-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame', '-b:a', '160k'];
        case 'asf':
            // ASF is a WMV container: h264 inside it is not a thing players expect.
            return ['-c:v', 'wmv2', '-q:v', '4', '-c:a', 'wmav2', '-b:a', '160k'];
        default:
            return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac'];
    }
}

registerConverter({
    id: 'media:audio',
    from: AUDIO,
    to: AUDIO,
    requires: [REQUIREMENTS.ffmpeg],
    run: async (input, from, to) => convertMedia(input, from, to),
});

registerConverter({
    id: 'media:video',
    from: VIDEO,
    // A video can also become a soundtrack, so the audio targets are included.
    to: [...VIDEO_OUT, ...AUDIO],
    requires: [REQUIREMENTS.ffmpeg],
    run: async (input, from, to) => convertMedia(input, from, to),
});
