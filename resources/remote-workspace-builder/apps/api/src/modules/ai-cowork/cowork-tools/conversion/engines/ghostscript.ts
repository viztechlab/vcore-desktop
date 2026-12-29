/**
 * Ghostscript: PostScript in and out.
 *
 * A .ps/.eps file is a program, not a picture, so it cannot be parsed by an image
 * library - Ghostscript is the reference interpreter. It is also the only sane
 * way to turn a PDF back into PostScript.
 *
 * Server-only by policy (`ghostscript` requirement): a client without it gets the
 * install line, not a broken conversion.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { registerConverter, type ConvertOptions } from '../graph';
import { REQUIREMENTS } from '../requirements';
import { ghostscriptBinary } from '../runtime';

const DEVICES: Record<string, string> = {
    pdf: 'pdfwrite',
    ps: 'ps2write',
    png: 'png16m',
    jpg: 'jpeg',
    txt: 'txtwrite',
    // PCLm is the "mobile print" PDF profile some Windows print stacks emit.
    // Ghostscript 10.x has the device built in, so the edge is free.
    pclm: 'pclm',
};

function runGhostscript(args: string[], timeoutMs = 5 * 60 * 1000): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile(ghostscriptBinary(), args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            if (!error) { resolve(); return; }
            if ((error as any)?.code === 'ENOENT') {
                reject(new Error('Ghostscript (gswin64c) is not installed on this machine.'));
                return;
            }
            const detail = (stderr || stdout || '').toString().trim().split(/\r?\n/).slice(-5).join(' | ').slice(0, 500);
            reject(new Error(`Ghostscript failed: ${detail || error.message}`));
        });
    });
}

async function gsConvert(input: Buffer, from: string, to: string, opts: ConvertOptions): Promise<Buffer> {
    const device = DEVICES[to];
    if (!device) throw new Error(`No Ghostscript device for ${to}.`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-gs-'));
    try {
        const inPath = path.join(tmp, `input.${from}`);
        const outPath = path.join(tmp, `output.${to}`);
        fs.writeFileSync(inPath, input);

        const args = ['-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', `-sDEVICE=${device}`, `-sOutputFile=${outPath}`];
        const dpi = Math.max(36, Math.min(600, Number(opts.dpi) || (to === 'pclm' ? 300 : 150)));
        if (to === 'png' || to === 'jpg' || to === 'txt') {
            // A raster/text target is one page: page 1 unless asked otherwise.
            args.push(`-r${dpi}`);
            const pages = String(opts.pages ?? '').trim();
            const single = /^\d+$/.exec(pages);
            args.push(`-dFirstPage=${single ? single[0] : 1}`, `-dLastPage=${single ? single[0] : 1}`);
        } else if (to === 'pclm') {
            // PCLm is a paginated container: keep every page, just set the raster.
            args.push(`-r${dpi}`);
        }
        args.push(inPath);
        await runGhostscript(args);

        if (!fs.existsSync(outPath)) {
            // %d-less output should be exact; anything else means the page count
            // surprised Ghostscript.
            const produced = fs.readdirSync(tmp).filter((f) => f.startsWith('output'));
            if (!produced.length) throw new Error(`Ghostscript produced no ${to} file.`);
            return fs.readFileSync(path.join(tmp, produced[0]));
        }
        return fs.readFileSync(outPath);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

const OPTIONS = [
    { key: 'dpi', type: 'number' as const, description: 'Raster resolution for ps/eps -> png/jpg (default 150).', min: 36, max: 600 },
    { key: 'pages', type: 'string' as const, description: 'Single page number for ps/eps -> png/jpg/txt (default page 1).' },
];

registerConverter({
    id: 'ghostscript',
    from: ['ps', 'eps'],
    to: ['pdf', 'png', 'jpg', 'txt'],
    options: OPTIONS,
    requires: [REQUIREMENTS.ghostscript],
    run: async (input, from, to, opts) => gsConvert(input, from, to, opts),
});

registerConverter({
    id: 'ghostscript',
    from: ['pdf'],
    to: ['ps', 'pclm'],
    options: OPTIONS,
    requires: [REQUIREMENTS.ghostscript],
    run: async (input, from, to, opts) => gsConvert(input, from, to, opts),
});
