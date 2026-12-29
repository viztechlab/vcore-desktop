/**
 * Text-ish edges: markdown, html, plain text.
 *
 * `md -> html` is the reason markdown reaches every Office format at all
 * (md -> html -> pdf -> docx), and `html -> txt` is what makes an EPUB or a
 * saved page readable as text without a PDF round trip.
 */
import { registerConverter } from '../graph';

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
    hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', copy: '(c)', reg: '(R)', trade: '(TM)',
};

function decodeEntities(s: string): string {
    return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
        }
        const hit = ENTITIES[body.toLowerCase()];
        return hit === undefined ? m : hit;
    });
}

/**
 * Markdown -> a self-contained HTML document.
 *
 * `marked` when installed (same renderer the chat uses), otherwise a minimal
 * fallback that still produces readable HTML - a missing markdown dep must not
 * turn into "conversion unsupported".
 */
export function mdToHtml(md: string): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const marked: any = require('marked');
        const html = typeof marked.parse === 'function' ? marked.parse(md) : marked(md);
        if (typeof html === 'string') {
            return `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:32px;line-height:1.6">${html}</body>`;
        }
    } catch { /* fall through */ }
    return `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:32px"><pre style="white-space:pre-wrap;font-family:inherit">${esc(md)}</pre></body>`;
}

/**
 * HTML -> readable plain text.
 *
 * Deliberately a structural strip, not a renderer: block elements become line
 * breaks, list items get a bullet, and table cells get a tab - so the result of
 * `pdf -> html -> txt` reads like the document instead of one long line.
 */
export function htmlToText(html: string): string {
    let s = String(html ?? '');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|section|article|h[1-6]|tr|blockquote|pre|li|ul|ol|table)\s*>/gi, '\n');
    s = s.replace(/<(h[1-6])\b[^>]*>/gi, '\n');
    s = s.replace(/<li\b[^>]*>/gi, '- ');
    s = s.replace(/<\/(td|th)\s*>/gi, '\t');
    s = s.replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ');
    return s.trim() + '\n';
}

/** Plain text -> a minimal HTML document (one <pre>, wrapping preserved). */
export function textToHtml(text: string): string {
    const esc = String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!doctype html><meta charset="utf-8"><body style="font-family:ui-monospace,Consolas,monospace;padding:32px"><pre style="white-space:pre-wrap;font-family:inherit">${esc}</pre></body>`;
}

registerConverter({
    id: 'text',
    from: ['md'],
    to: ['html'],
    run: async (input) => Buffer.from(mdToHtml(input.toString('utf8')), 'utf8'),
});

registerConverter({
    id: 'text',
    from: ['html'],
    to: ['txt'],
    run: async (input) => Buffer.from(htmlToText(input.toString('utf8')), 'utf8'),
});

registerConverter({
    id: 'text',
    // `txt -> html` exists so txt can reach every hub (html -> pdf -> docx)
    // without a LibreOffice text import, which gets the encoding wrong.
    from: ['txt'],
    to: ['html'],
    run: async (input) => Buffer.from(textToHtml(input.toString('utf8')), 'utf8'),
});
