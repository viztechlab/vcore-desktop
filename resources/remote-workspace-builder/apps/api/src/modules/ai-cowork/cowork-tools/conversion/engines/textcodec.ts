/**
 * Text encodings: the `.utf16le` / `.cp1252` family.
 *
 * A CSV or TXT exported by a legacy system is frequently not UTF-8, and "the
 * file looks like mojibake" is not a fixable state. This engine decodes a text
 * file with an explicitly named encoding into UTF-8, so the rest of the graph
 * (csv, json, pdf, docx) can work on it.
 *
 * `utf8wb` / `utf8nb` are the same bytes with and without a BOM, which p2r3's
 * registry exposes as separate formats; both are kept so a request written
 * against that list still resolves.
 */
import { registerConverter } from '../graph';

/** format id -> iconv-lite encoding. */
const ENCODINGS: Record<string, string> = {
    utf16le: 'utf16le',
    utf16be: 'utf16-be',
    utf32le: 'utf32le',
    utf32be: 'utf32-be',
    latin1: 'latin1',
    cp1252: 'cp1252',
    iso88591: 'latin1',
};

const UTF8_VARIANTS = ['utf8wb', 'utf8nb'];

function iconv(): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('iconv-lite');
}

function decode(input: Buffer, format: string): string {
    if (format === 'utf8wb' || format === 'utf8nb') {
        const text = input.toString('utf8');
        // Strip a BOM if the source had one; the pair only differs on OUTPUT.
        return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    }
    const encoding = ENCODINGS[format];
    if (!encoding) throw new Error(`No text decoder for ${format}.`);
    return iconv().decode(input, encoding);
}

function encode(text: string, format: string): Buffer {
    if (format === 'utf8nb' || format === 'txt') return Buffer.from(text, 'utf8');
    if (format === 'utf8wb') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
    const encoding = ENCODINGS[format];
    if (!encoding) throw new Error(`No text encoder for ${format}.`);
    return iconv().encode(text, encoding);
}

const TEXT_FORMATS = [...Object.keys(ENCODINGS), ...UTF8_VARIANTS];

registerConverter({
    id: 'textcodec',
    from: TEXT_FORMATS,
    to: ['txt'],
    run: async (input, from) => Buffer.from(decode(input, from), 'utf8'),
});

registerConverter({
    id: 'textcodec',
    from: ['txt'],
    to: TEXT_FORMATS,
    run: async (input, _from, to) => encode(decode(input, 'utf8nb'), to),
});
