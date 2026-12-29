/**
 * PDF: the layout hub.
 *
 * Page images keep the vector rendering (pdfjs + canvas) so a PDF page looks the
 * same as it does in the reader, while text extraction is the honest plain-text
 * path (pdf-parse keeps no structure, and pretending otherwise would invent
 * headings that are not there).
 *
 * `pdf -> docx/pptx` reuses the reporting engine's converters, which already fix
 * VML layering for Word - one implementation, not two.
 */
import { registerConverter, type ConvertOptions } from '../graph';
import { REQUIREMENTS } from '../requirements';
import { pdfToImages, pdfToText } from '../../pdf-raster';
import { pdfToDocx, pdfToPptx } from '../../../../reporting/engine/libreoffice-converter';

async function pdfText(input: Buffer): Promise<string> {
    // Same pdfjs instance the rasterizer uses - never pdf-parse, whose pinned
    // pdfjs/canvas pair disagrees with this repo's hoisted copies.
    return pdfToText(input);
}

function wrapHtml(text: string): string {
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:32px;line-height:1.6"><pre style="white-space:pre-wrap;font-family:inherit">${esc}</pre></body>`;
}

registerConverter({
    id: 'pdf:image',
    from: ['pdf'],
    to: ['png', 'jpg', 'webp'],
    // One file per page: a route never continues past this converter.
    multi: true,
    run: async (input, _from, to, opts: ConvertOptions) => {
        try {
            return await pdfToImages(input, { to, pages: opts.pages, scale: opts.scale });
        } catch {
            // pdfjs/canvas unavailable: LibreOffice exports page 1 only.
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { pdfToImage } = require('../../../../reporting/engine/libreoffice-converter');
            return [await pdfToImage(input, to)];
        }
    },
});

registerConverter({
    id: 'pdf:text',
    from: ['pdf'],
    to: ['txt'],
    run: async (input) => Buffer.from(await pdfText(input), 'utf8'),
});

registerConverter({
    id: 'pdf:html',
    from: ['pdf'],
    to: ['html'],
    run: async (input) => Buffer.from(wrapHtml(await pdfText(input)), 'utf8'),
});

registerConverter({
    id: 'pdf:docx',
    from: ['pdf'],
    to: ['docx'],
    // Both converters below are LibreOffice --infilter runs and nothing else, so
    // the pre-flight must stop a caller here instead of inside the engine.
    requires: [REQUIREMENTS.libreoffice],
    run: async (input) => pdfToDocx(input),
});

registerConverter({
    id: 'pdf:pptx',
    from: ['pdf'],
    to: ['pptx'],
    requires: [REQUIREMENTS.libreoffice],
    run: async (input) => pdfToPptx(input),
});
