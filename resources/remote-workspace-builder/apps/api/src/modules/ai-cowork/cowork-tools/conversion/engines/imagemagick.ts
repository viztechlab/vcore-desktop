/**
 * ImageMagick: the formats nobody else reads.
 *
 * XCF (GIMP), JXR (JPEG-XR), JBIG2 (scanned documents) and PSD layers have no
 * pure-JS decoder worth shipping. ImageMagick has them all, so it is used as an
 * opaque converter for exactly those edges - everything else stays in-process
 * (sharp, our own codecs, ag-psd).
 *
 * This engine is SERVER-ONLY by policy: it declares an `imagemagick`
 * requirement, so a machine without it answers MISSING_RUNTIME with the winget
 * line instead of failing deeper in.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { registerConverter } from '../graph';
import { REQUIREMENTS } from '../requirements';
import { magickBinary } from '../runtime';

function runMagick(args: string[], timeoutMs = 5 * 60 * 1000): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile(magickBinary(), args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            if (!error) { resolve(); return; }
            if ((error as any)?.code === 'ENOENT') {
                reject(new Error('ImageMagick (magick) is not installed on this machine.'));
                return;
            }
            const detail = (stderr || stdout || '').toString().trim().split(/\r?\n/).slice(-5).join(' | ').slice(0, 500);
            reject(new Error(`ImageMagick failed: ${detail || error.message}`));
        });
    });
}

async function magickConvert(input: Buffer, from: string, to: string): Promise<Buffer> {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-im-'));
    try {
        const inPath = path.join(tmp, `input.${from}`);
        const outPath = path.join(tmp, `output.${to}`);
        fs.writeFileSync(inPath, input);
        await runMagick(['-quiet', inPath, outPath]);
        if (!fs.existsSync(outPath)) {
            // Multi-frame sources can come back as output-0.ext.
            const produced = fs.readdirSync(tmp).filter((f) => f.startsWith('output'));
            if (!produced.length) throw new Error(`ImageMagick produced no ${to} file.`);
            return fs.readFileSync(path.join(tmp, produced[0]));
        }
        return fs.readFileSync(outPath);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

registerConverter({
    id: 'imagemagick:decode',
    from: ['xcf', 'jxr', 'jbig2'],
    to: ['png'],
    requires: [REQUIREMENTS.imagemagick],
    run: async (input, from) => magickConvert(input, from, 'png'),
});

registerConverter({
    id: 'imagemagick:encode',
    from: ['png', 'jpg', 'webp', 'tiff', 'gif', 'bmp'],
    to: ['jxl', 'jp2', 'psd'],
    requires: [REQUIREMENTS.imagemagick],
    run: async (input, from, to) => magickConvert(input, from, to),
});
