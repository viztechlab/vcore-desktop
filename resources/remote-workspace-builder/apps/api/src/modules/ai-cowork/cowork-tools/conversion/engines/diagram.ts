/**
 * Mermaid diagrams: source -> svg / png.
 *
 * Rendering happens in a real Chromium (Playwright), loading the SAME bundled
 * mermaid build and config the chat preview uses, so an exported diagram matches
 * what the user saw in the message - including text measurement, which no DOM
 * stub can fake.
 *
 * Only the two real outputs are registered. `mermaid -> jpg/webp/pdf` follows
 * from the graph (mermaid -> png -> jpg, png -> pdf), so there is exactly one
 * rasterizing path instead of a bespoke branch per target.
 */
import * as fs from 'fs';
import * as path from 'path';
import { registerConverter } from '../graph';
import { REQUIREMENTS } from '../requirements';

interface MermaidRenderer {
    renderSvg: (code: string) => Promise<string>;
    renderPng: (code: string, scale?: number) => Promise<Buffer>;
}

/** The mermaid browser build, wherever the workspace hoisted it. */
function mermaidBundlePath(): string | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require.resolve('mermaid/dist/mermaid.min.js', { paths: [__dirname] });
    } catch { /* walk up below */ }
    let dir = __dirname;
    for (let i = 0; i < 8; i += 1) {
        const candidate = path.join(dir, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
        try {
            fs.accessSync(candidate, fs.constants.F_OK);
            return candidate;
        } catch { /* next level */ }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

const MERMAID_INIT = {
    startOnLoad: false,
    securityLevel: 'antiscript',
    theme: 'default',
    fontFamily: 'inherit',
    flowchart: { useMaxWidth: false },
    sequence: { useMaxWidth: false },
    er: { useMaxWidth: false },
    gantt: { useMaxWidth: false },
};

let _renderer: Promise<MermaidRenderer | null> | null = null;

function mermaidRenderer(): Promise<MermaidRenderer | null> {
    if (!_renderer) {
        _renderer = (async () => {
            let playwright: any;
            try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                playwright = require('playwright');
            } catch {
                return null;
            }
            const mermaidPath = mermaidBundlePath();
            if (!mermaidPath) return null;
            const mermaidSrc = fs.readFileSync(mermaidPath, 'utf8');
            const browser = await playwright.chromium.launch({
                headless: true,
                args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
            });

            const renderSvg = async (code: string): Promise<string> => {
                const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
                try {
                    await page.setContent(
                        `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}</style></head><body><div id="mermaid"></div><script>${mermaidSrc}</script></body></html>`,
                        { waitUntil: 'load' },
                    );
                    return await page.evaluate(async (payload: { src: string; init: Record<string, unknown> }) => {
                        const mermaid = (window as any).mermaid;
                        if (!mermaid) throw new Error('mermaid not loaded');
                        mermaid.initialize(payload.init);
                        const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2, 8), payload.src);
                        return svg as string;
                    }, { src: code, init: MERMAID_INIT });
                } finally {
                    await page.close().catch(() => null);
                }
            };

            const renderPng = async (code: string, scale = 2): Promise<Buffer> => {
                const ctx = await browser.newContext({
                    deviceScaleFactor: Math.max(1, Math.min(4, scale)),
                    viewport: { width: 1600, height: 1200 },
                });
                try {
                    const page = await ctx.newPage();
                    await page.setContent(
                        `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body><div id="mmd-host" style="display:inline-block;padding:12px;background:#fff"></div><script>${mermaidSrc}</script></body></html>`,
                        { waitUntil: 'load' },
                    );
                    const size = await page.evaluate(async (payload: { src: string; init: Record<string, unknown> }) => {
                        const mermaid = (window as any).mermaid;
                        if (!mermaid) throw new Error('mermaid not loaded');
                        mermaid.initialize(payload.init);
                        const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2, 8), payload.src);
                        const host = document.getElementById('mmd-host') as HTMLElement;
                        host.innerHTML = svg;
                        const el = host.querySelector('svg') as SVGSVGElement | null;
                        if (!el) throw new Error('mermaid.render produced no <svg>');
                        // mermaid defaults to max-width:100%; drop it so the
                        // screenshot is not clipped to the viewport.
                        el.removeAttribute('height');
                        el.style.maxWidth = 'none';
                        const r = host.getBoundingClientRect();
                        return { w: Math.ceil(r.width) + 4, h: Math.ceil(r.height) + 4 };
                    }, { src: code, init: MERMAID_INIT });
                    await page.setViewportSize({
                        width: Math.max(200, Math.min(size.w, 8000)),
                        height: Math.max(200, Math.min(size.h, 8000)),
                    });
                    const handle = await page.$('#mmd-host');
                    if (!handle) throw new Error('mermaid element not found for screenshot');
                    return await handle.screenshot({ type: 'png' });
                } finally {
                    await ctx.close().catch(() => null);
                }
            };

            return { renderSvg, renderPng };
        })();
    }
    return _renderer;
}

/** SVG -> raster, for the case where Chromium cannot be started at all. */
async function svgToRaster(svg: string, to: string): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sharp = require('sharp');
    const image = sharp(Buffer.from(svg, 'utf8'));
    if (to === 'jpg') return image.jpeg({ quality: 90 }).toBuffer();
    if (to === 'webp') return image.webp().toBuffer();
    return image.png().toBuffer();
}

async function renderMermaid(code: string, to: string): Promise<Buffer> {
    const raw = String(code || '').trim();
    if (!raw) throw new Error('Empty mermaid code.');
    const renderer = await mermaidRenderer();
    if (!renderer) {
        throw new Error('Mermaid render unavailable: playwright or mermaid/dist/mermaid.min.js is not installed on this server.');
    }
    if (to === 'svg') {
        const svg = await renderer.renderSvg(raw);
        if (!svg.includes('<svg')) throw new Error('mermaid.render produced no SVG');
        return Buffer.from(svg, 'utf8');
    }
    try {
        return await renderer.renderPng(raw, 2);
    } catch {
        // A screenshot can fail on a diagram larger than the max viewport;
        // sharp from the SVG still produces a usable image.
        const svg = await renderer.renderSvg(raw);
        return svgToRaster(svg, to);
    }
}

registerConverter({
    id: 'mermaid',
    from: ['mermaid'],
    to: ['svg', 'png'],
    requires: [REQUIREMENTS.chromium],
    run: async (input, _from, to) => renderMermaid(input.toString('utf8'), to),
});
