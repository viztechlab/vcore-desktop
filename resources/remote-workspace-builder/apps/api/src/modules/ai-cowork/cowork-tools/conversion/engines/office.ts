/**
 * Office documents through LibreOffice.
 *
 * Two things matter here:
 *
 * 1. LibreOffice converts WITHIN a family directly (docx -> odt -> rtf -> txt ->
 *    html, xlsx -> ods -> csv, pptx -> odp). The old tool only ever asked for
 *    pdf and then rebuilt the target from that, which throws away styles and
 *    takes two passes. A direct edge is both better and faster.
 *
 * 2. Cross-family pairs stay on the pdf hub (xlsx -> docx is still
 *    xlsx -> pdf -> docx). LibreOffice would happily "convert" a spreadsheet to
 *    a Word file, but the result is a document nobody wants; the graph rule is
 *    that a direct family edge must be real, not merely possible.
 *
 * Filters are given explicitly where the default would pick the wrong charset:
 * `txt` defaults to the system code page and `csv` to whatever the locale says,
 * so both are pinned to UTF-8.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerConverter } from '../graph';
import { REQUIREMENTS } from '../requirements';
import { findLibreOffice, runLibreOffice } from '../../../../reporting/engine/libreoffice-converter';

const WRITER = ['docx', 'doc', 'odt', 'rtf', 'txt', 'html'];
const CALC = ['xlsx', 'xls', 'ods'];
const IMPRESS = ['pptx', 'ppt', 'odp'];

/** Target extension -> LibreOffice `--convert-to` filter. */
const FILTERS: Record<string, string> = {
    pdf: 'pdf',
    docx: 'docx',
    odt: 'odt',
    rtf: 'rtf',
    txt: 'txt:Text (encoded):UTF8',
    html: 'html:HTML (StarWriter)',
    xlsx: 'xlsx',
    ods: 'ods',
    csv: 'csv:Text - txt - csv (StarCalc):44,34,76',
    pptx: 'pptx',
    odp: 'odp',
};

/** Same profile the reporting engine uses, so the two never fight over a lock. */
function profileUri(): string {
    // `require.resolve` keeps the profile next to the reporting module in a repo
    // checkout, but the conversion worker ships as a single bundle where that
    // specifier does not resolve - fall back to the temp dir instead of throwing.
    let base: string;
    try {
        base = path.dirname(require.resolve('../../../../reporting/engine/libreoffice-converter'));
    } catch {
        base = os.tmpdir();
    }
    const dir = path.join(base, '.lo_profile');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    return 'file:///' + dir.replace(/\\/g, '/');
}

async function loConvert(input: Buffer, from: string, to: string): Promise<Buffer> {
    const lo = findLibreOffice();
    if (!lo) throw new Error('LibreOffice is not installed on this server - it is required for office document conversion.');
    const filter = FILTERS[to];
    if (!filter) throw new Error(`No LibreOffice filter for ${to}.`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-office-'));
    try {
        const inPath = path.join(tmp, `input.${from}`);
        fs.writeFileSync(inPath, input);
        await runLibreOffice(lo, [
            '--headless', '--norestore', '--nofirststartwizard',
            `-env:UserInstallation=${profileUri()}`,
            '--convert-to', filter,
            '--outdir', tmp,
            inPath,
        ]);
        const outPath = path.join(tmp, `input.${to}`);
        if (!fs.existsSync(outPath)) {
            const produced = fs.readdirSync(tmp).filter((f) => f !== path.basename(inPath));
            throw new Error(`LibreOffice produced ${produced.join(', ') || 'nothing'} instead of input.${to}.`);
        }
        return fs.readFileSync(outPath);
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
    }
}

registerConverter({
    id: 'office:writer',
    from: WRITER,
    to: ['pdf', 'docx', 'odt', 'rtf', 'txt', 'html'],
    requires: [REQUIREMENTS.libreoffice],
    run: async (input, from, to) => loConvert(input, from, to),
});

registerConverter({
    id: 'office:calc',
    from: CALC,
    to: ['pdf', 'xlsx', 'ods', 'csv'],
    requires: [REQUIREMENTS.libreoffice],
    run: async (input, from, to) => loConvert(input, from, to),
});

registerConverter({
    id: 'office:impress',
    from: IMPRESS,
    to: ['pdf', 'pptx', 'odp'],
    requires: [REQUIREMENTS.libreoffice],
    run: async (input, from, to) => loConvert(input, from, to),
});
