/**
 * Archives: zip / 7z / tar / cbz / rar.
 *
 * Repacking (extract with the bundled 7za, then re-add into the target
 * container) is the only lossless way to move between formats - a tar has no
 * per-entry compression to copy, and a zip entry cannot be streamed into 7z.
 * `rar` and `cbz` are read-only inputs plus a normal target: 7za can open a rar
 * but never writes one, and a cbz IS a zip with a comic-book extension.
 *
 * This is the closest thing to a "conversion" of a folder, which is why the tool
 * reports the entry count: an empty archive usually means the source was
 * password protected or nested one level deeper than expected.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { registerConverter } from '../graph';
import { sevenZipBinary } from '../runtime';
import { REQUIREMENTS } from '../requirements';

const SEVEN_ZIP = ['zip', '7z', 'tar'];
/** Comic containers are the same three formats with a different extension. */
const COMIC = ['cbz', 'cbt', 'cb7'];
const ARCHIVE_IN = [...SEVEN_ZIP, ...COMIC, 'rar', 'lzh'];
const ARCHIVE_OUT = [...SEVEN_ZIP, ...COMIC];

export function run7za(bin: string, args: string[], cwd?: string): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { cwd, timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
            const out = `${stdout || ''}${stderr || ''}`;
            if (error) {
                const detail = out.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(' | ').slice(0, 400);
                reject(new Error(`7-Zip failed: ${detail || error.message}`));
                return;
            }
            resolve(out);
        });
    });
}

function sevenZipType(ext: string): string {
    if (ext === 'zip' || ext === 'cbz') return 'zip';
    if (ext === '7z' || ext === 'cb7') return '7z';
    return 'tar';
}

async function repack(input: Buffer, from: string, to: string): Promise<Buffer> {
    const bin = sevenZipBinary();
    if (!bin) throw new Error('7-Zip (7za) is not available on this server - archive conversion needs it.');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-archive-'));
    const src = path.join(tmp, `input.${from}`);
    const outDir = path.join(tmp, 'extracted');
    const out = path.join(tmp, `output.${to}`);
    try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(src, input);
        await run7za(bin, ['x', src, `-o${outDir}`, '-y']);
        const entries = countEntries(outDir);
        if (!entries) throw new Error('That archive has no files (it may be password protected, or it contains only empty folders).');
        // A trailing dot would be read as an extension; let the entries speak.
        await run7za(bin, ['a', `-t${sevenZipType(to)}`, out, '.'], outDir);
        if (!fs.existsSync(out) || fs.statSync(out).size === 0) throw new Error(`7-Zip produced no ${to} file.`);
        return fs.readFileSync(out);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

function countEntries(dir: string): number {
    let n = 0;
    const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            if (entry.isDirectory()) walk(path.join(d, entry.name));
            else n += 1;
        }
    };
    walk(dir);
    return n;
}

registerConverter({
    id: 'archive',
    from: ARCHIVE_IN,
    to: ARCHIVE_OUT,
    requires: [REQUIREMENTS.sevenzip],
    run: async (input, from, to) => repack(input, from, to),
});
