/**
 * EPUB: the one ebook format worth supporting, because it is a zip of XHTML.
 *
 * `epub -> html` reads the package (container.xml -> OPF -> spine) and joins the
 * chapters in READING ORDER into a single HTML document, so everything else
 * follows for free: epub -> txt, epub -> pdf, epub -> docx are just the graph
 * continuing through html.
 *
 * `html -> epub` produces a valid EPUB 3 with one chapter. The `mimetype` entry
 * must be the FIRST file in the zip and STORED (not deflated), otherwise readers
 * refuse the book - JSZip keeps insertion order, so this is a one-line contract.
 *
 * Images inside a source EPUB are dropped: inlining them would mean rewriting
 * every relative src and building a manifest, and a text-only book is what a
 * conversion is usually for.
 */
import { registerConverter } from '../graph';

const MIMETYPE = 'application/epub+zip';

function dirOf(p: string): string {
    const i = p.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
}

/** Resolve a manifest href against the OPF's own folder. */
function resolveHref(base: string, href: string): string {
    const clean = decodeURIComponent(href.split('#')[0]);
    if (!base) return clean.replace(/^\.\//, '');
    const parts = `${base}/${clean}`.split('/');
    const out: string[] = [];
    for (const part of parts) {
        if (!part || part === '.') continue;
        if (part === '..') out.pop();
        else out.push(part);
    }
    return out.join('/');
}

function xmlParse(text: string): any {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { XMLParser } = require('fast-xml-parser');
    return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', ignoreDeclaration: true }).parse(text);
}

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function bodyOf(xhtml: string): string {
    const m = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(xhtml);
    let body = m ? m[1] : xhtml;
    body = body.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
    return body.trim();
}

async function epubToHtml(input: Buffer): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const JSZip: any = require('jszip');
    const zip: any = await JSZip.loadAsync(input);

    const containerFile = zip.file('META-INF/container.xml');
    if (!containerFile) throw new Error('Not a valid EPUB: META-INF/container.xml is missing.');
    const container = xmlParse(await containerFile.async('string'));
    const rootfile = asArray(container?.container?.rootfiles?.rootfile)[0];
    const opfPath = String(rootfile?.['@_full-path'] ?? '').trim() || 'OEBPS/content.opf';

    const opfFile = zip.file(opfPath);
    if (!opfFile) throw new Error(`Not a valid EPUB: package file ${opfPath} is missing.`);
    const opf = xmlParse(await opfFile.async('string'));
    const pkg = opf?.package ?? {};

    const base = dirOf(opfPath);
    const manifest = new Map<string, string>();
    for (const item of asArray<any>(pkg?.manifest?.item)) {
        const id = String(item?.['@_id'] ?? '');
        const href = String(item?.['@_href'] ?? '');
        if (id && href) manifest.set(id, resolveHref(base, href));
    }
    const spine = asArray<any>(pkg?.spine?.itemref)
        .map((ref) => manifest.get(String(ref?.['@_idref'] ?? '')))
        .filter((p): p is string => !!p);
    // A book with no spine still has a manifest: fall back to its XHTML items.
    if (!spine.length) {
        for (const item of asArray<any>(pkg?.manifest?.item)) {
            const type = String(item?.['@_media-type'] ?? '');
            const href = String(item?.['@_href'] ?? '');
            if (/xhtml|html/i.test(type) && href) spine.push(resolveHref(base, href));
        }
    }

    const title = String(pkg?.metadata?.['dc:title'] ?? pkg?.metadata?.title ?? ''),
        chapters: string[] = [];
    let index = 0;
    for (const path of spine) {
        const file = zip.file(path);
        if (!file) continue;
        index += 1;
        const body = bodyOf(await file.async('string'));
        if (!body) continue;
        // Only number a chapter when it has no heading of its own.
        const heading = /<h[1-6]\b/i.test(body) ? '' : `<h2>Chapter ${index}</h2>`;
        chapters.push(`<section class="chapter">${heading}${body}</section>`);
    }
    if (!chapters.length) throw new Error('This EPUB has no readable chapters.');

    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${title.replace(/[<>&]/g, '')}</title></head>
<body>
${chapters.join('\n<hr/>\n')}
</body></html>`;
    return Buffer.from(html, 'utf8');
}

async function htmlToEpub(input: Buffer): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const JSZip: any = require('jszip');
    const html = input.toString('utf8');
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = (titleMatch ? titleMatch[1] : 'Converted document').trim().slice(0, 200).replace(/[<>]/g, '') || 'Converted document';
    const rawBody = bodyOf(html) || '<p>(empty)</p>';
    // Keep it well-formed enough for an XML parser: xhtml needs a namespace and
    // no bare entities, so wrap the body instead of trusting the source.
    const chapter = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"/><title>${title}</title></head>
<body>${rawBody}</body></html>`;

    const zip = new JSZip();
    // MUST be first and uncompressed.
    zip.file('mimetype', MIMETYPE, { compression: 'STORE' });
    zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
    zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:vcore-${Date.now().toString(36)}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter1"/></spine>
</package>`);
    zip.file('OEBPS/nav.xhtml', `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>Contents</title></head>
<body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">${title}</a></li></ol></nav></body></html>`);
    zip.file('OEBPS/chapter1.xhtml', chapter);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

registerConverter({
    id: 'ebook',
    from: ['epub'],
    to: ['html'],
    run: async (input) => epubToHtml(input),
});

registerConverter({
    id: 'ebook',
    from: ['html'],
    to: ['epub'],
    run: async (input) => htmlToEpub(input),
});

// --- FictionBook (FB2) ------------------------------------------------------

/** Tags that survive into HTML; everything else is unwrapped to its children. */
const FB2_TAGS: Record<string, (inner: string) => string> = {
    'section': (inner) => `<div class="section">${inner}</div>`,
    // FB2 wraps every heading's text in <p>; keeping it would nest a block
    // element inside <h2> and inherit the paragraph margins.
    'title': (inner) => `<h2>${stripWrappingP(inner)}</h2>`,
    'subtitle': (inner) => `<h3>${stripWrappingP(inner)}</h3>`,
    'p': (inner) => `<p>${inner}</p>`,
    'v': (inner) => `<p class="verse">${inner}</p>`,
    'emphasis': (inner) => `<em>${inner}</em>`,
    'strong': (inner) => `<strong>${inner}</strong>`,
    'strikethrough': (inner) => `<s>${inner}</s>`,
    'code': (inner) => `<code>${inner}</code>`,
    'epigraph': (inner) => `<blockquote>${inner}</blockquote>`,
    'cite': (inner) => `<blockquote>${inner}</blockquote>`,
    'poem': (inner) => `<div class="poem">${inner}</div>`,
    'stanza': (inner) => `<div class="stanza">${inner}</div>`,
    'empty-line': () => '<br/>',
    'table': (inner) => `<table>${inner}</table>`,
    'tr': (inner) => `<tr>${inner}</tr>`,
    'td': (inner) => `<td>${inner}</td>`,
    'th': (inner) => `<th>${inner}</th>`,
    'a': (inner) => `<span>${inner}</span>`,
    // Binary images live in <binary>; inlining them is out of scope, so the
    // reference is dropped rather than left as a broken <img>.
    'image': () => '',
};

function fb2Html(nodes: any[]): string {
    let out = '';
    for (const node of nodes) {
        for (const [key, value] of Object.entries(node)) {
            if (key === ':@') continue;
            if (key === '#text') { out += escapeXml(String(value)); continue; }
            const inner = Array.isArray(value) ? fb2Html(value as any[]) : '';
            const wrap = FB2_TAGS[key];
            out += wrap ? wrap(inner) : inner;
        }
    }
    return out;
}

function escapeXml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function stripWrappingP(inner: string): string {
    const m = /^<p>([\s\S]*)<\/p>$/.exec(inner.trim());
    return m ? m[1] : inner;
}

/** FB2 -> a single HTML document (title from the book metadata). */
async function fb2ToHtml(input: Buffer): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { XMLParser } = require('fast-xml-parser');
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', preserveOrder: true, ignoreDeclaration: true });
    const tree = parser.parse(input.toString('utf8'));
    const book = (tree as any[]).find((n) => n && typeof n === 'object' && 'FictionBook' in n);
    if (!book) throw new Error('Not a FictionBook: the root element is not <FictionBook>.');
    const root = book.FictionBook as any[];
    const bodies = root.filter((n) => n && typeof n === 'object' && 'body' in n);
    if (!bodies.length) throw new Error('This FB2 has no <body>.');

    // The title lives in <description><title-info><book-title>.
    let title = 'FictionBook';
    const description = root.find((n) => n && typeof n === 'object' && 'description' in n);
    const titleNode = JSON.stringify(description ?? {});
    const match = /"book-title":\[\{"#text":"((?:[^"\\]|\\.)*)"/.exec(titleNode);
    if (match) title = JSON.parse('"' + match[1] + '"');

    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeXml(title)}</title></head>
<body>
${bodies.map((b) => fb2Html(b.body as any[])).join('\n<hr/>\n')}
</body></html>`;
    return Buffer.from(html, 'utf8');
}

registerConverter({
    id: 'ebook',
    from: ['fb2'],
    to: ['html'],
    run: async (input) => fb2ToHtml(input),
});
