/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import type { WorkBook } from '@e965/xlsx';
import { sortedCopy } from '../lib/array-order';

type Slide = { lines: string[]; images: string[] };

async function slides(file: File) {
  const zip = await (await import('jszip')).default.loadAsync(file);
  const xml = async (path: string) =>
    new DOMParser().parseFromString((await zip.file(path)?.async('string')) || '<empty/>', 'application/xml');
  const items = sortedCopy(
    Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)),
    (a, b) => a.localeCompare(b, 'en', { numeric: true }),
  );
  if (!items.length) throw Error('No slides found');
  return Promise.all(
    items.map(async (path) => {
      const doc = await xml(path);
      const rel = await xml(path.replace('slides/', 'slides/_rels/') + '.rels');
      const lines = Array.from(
        doc.getElementsByTagNameNS('*', 'p'),
        (p) => p.textContent?.trim() || '',
      ).filter(Boolean);
      const mediaTargets = Array.from(rel.getElementsByTagName('Relationship'))
        .map((node) => node.getAttribute('Target') ?? '')
        .filter((target) => /^\.\.\/media\/[^/]+\.(png|jpe?g|gif|webp)$/i.test(target));
      const images = (
        await Promise.all(
          mediaTargets.map(async (target) => {
            const data = await zip.file(target.replace('../', 'ppt/'))?.async('base64');
            return data ? 'data:image/' + target.split('.').pop() + ';base64,' + data : null;
          }),
        )
      ).filter((img): img is string => img !== null);
      return { lines, images };
    }),
  );
}

export default function OfficeReader({ file }: { file: File }) {
  const host = useRef<HTMLDivElement>(null);
  const [book, setBook] = useState<WorkBook>();
  const [sheet, setSheet] = useState(0);
  const [deck, setDeck] = useState<Slide[]>();
  const [message, setMessage] = useState('Rendering document…');
  const [rows, setRows] = useState<string[][]>([]);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  const [outline, setOutline] = useState(false);

  useEffect(() => {
    let active = true;
    async function open() {
      if (/\.docx$/i.test(file.name)) {
        const { renderAsync } = await import('docx-preview');
        const container = document.createElement('div');
        await renderAsync(file, container, undefined, {
          ignoreWidth: true,
          ignoreHeight: true,
          useBase64URL: true,
          renderAltChunks: false,
        });
        if (!active || !host.current) return;
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', '');
        frame.title = file.name;
        frame.style.cssText = 'width:100%;height:100%;border:0;background:white';
        frame.srcdoc =
          '<meta http-equiv="Content-Security-Policy" content="default-src ' +
          "'none'; img-src data:; font-src data:; style-src 'unsafe-inline'" +
          '"><style>body{margin:0}.docx-wrapper{padding:8px!important}.docx-wrapper section.docx{width:100%!important;box-sizing:border-box;padding:6%!important}img{max-width:100%}</style>' +
          container.innerHTML;
        host.current.replaceChildren(frame);
      } else if (/\.pptx$/i.test(file.name)) {
        if (outline) {
          const result = await slides(file);
          if (active) setDeck(result);
        } else {
          // Keep slide markup and scripts away from the desktop origin and IPC.
          const { default: script } = await import('pptx-preview/dist/pptx-preview.umd.js?raw');
          if (!active || !host.current) return;
          const frame = document.createElement('iframe');
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.title = file.name;
          frame.style.cssText = 'width:100%;height:100%;border:0';
          frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
            <style>body{margin:0;background:#444}#slides{width:960px;transform-origin:0 0}</style>
            <div id="slides"></div><script>${script.replace(/<\/script/gi, '<\\/script')}</script>
            <script>
              const slides=document.getElementById('slides');
              function fit(){slides.style.zoom=Math.min(1,innerWidth/960)}
              addEventListener('resize',fit);fit();
              addEventListener('message',async e=>{
                if(e.source!==parent)return;
                try {await pptxPreview.init(slides,{width:960,height:540}).preview(await e.data.arrayBuffer());fit()}
                catch {e.ports[0].postMessage('outline')}
              });
            </script>`;
          frame.addEventListener('load', () => {
            const { port1, port2 } = new MessageChannel();
            port1.addEventListener('message', () => {
              if (active) setOutline(true);
              port1.close();
            });
            port1.start();
            frame.contentWindow?.postMessage(file, '*', [port2]);
          }, { once: true });
          host.current.replaceChildren(frame);
        }
      } else if (/\.(xlsx?|xlsm|ods)$/i.test(file.name)) {
        const xlsx = await import('@e965/xlsx');
        const workbook = xlsx.read(await file.arrayBuffer(), { cellHTML: false });
        if (active) setBook(workbook);
      } else throw Error('This format needs the Office runtime for viewing.');
      if (active) setMessage('');
    }
    open().catch((e) => {
      if (active) setMessage(String(e));
    });
    return () => {
      active = false;
    };
  }, [file, outline]);

  useEffect(() => {
    if (!book) return;
    let active = true;
    import('@e965/xlsx').then(({ utils }) => {
      if (!active) return;
      const ws = book.Sheets[book.SheetNames[sheet]];
      const range = utils.decode_range(ws['!ref'] || 'A1');
      const start = page * 200;
      const end = Math.min(range.e.r, start + 199);
      setMore(range.e.r > end);
      setRows(
        Array.from({ length: Math.max(0, end - start + 1) }, (_, r) =>
          Array.from({ length: Math.min(range.e.c + 1, 256) }, (_cell, c) =>
            utils.format_cell(ws[utils.encode_cell({ r: r + start, c })]),
          ),
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [book, sheet, page]);

  return (
    <>
      {/\.pptx$/i.test(file.name) && !outline && (
        <button className="preview-action self-end mr-2" onClick={() => setOutline(true)}>
          Show slide outline
        </button>
      )}
      {message && <p className="text-xs p-4 text-[var(--text-muted)]">{message}</p>}
      <div ref={host} className={book || deck ? 'hidden' : 'flex-1 min-h-0'} />
      {book && (
        <>
          <div className="flex-1 min-h-0 overflow-auto bg-[var(--bg)]">
            <table className="text-xs border-separate border-spacing-0 whitespace-pre">
              <tbody>
                {rows
                  .map((values, i) => ({
                    rowNum: page * 200 + i + 1,
                    cells: values.map((v, j) => ({ col: j, v })),
                  }))
                  .map((row) => (
                    <tr key={row.rowNum}>
                      <th className="sticky left-0 px-2 bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                        {row.rowNum}
                      </th>
                      {row.cells.map((cell) => (
                        <td
                          key={cell.col}
                          title={cell.v}
                          className="px-2 py-1 border-r border-b max-w-80 truncate min-w-16"
                        >
                          {cell.v}
                        </td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-2 overflow-auto px-2 py-2 border-t text-xs">
            <button disabled={!page} onClick={() => setPage(page - 1)}>
              ←
            </button>
            <button disabled={!more} onClick={() => setPage(page + 1)}>
              →
            </button>
            {book.SheetNames.map((n, i) => (
              <button
                key={n}
                className="rounded-md px-2 py-1 whitespace-nowrap aria-pressed:bg-[var(--accent-soft)]"
                aria-pressed={i === sheet}
                onClick={() => {
                  setSheet(i);
                  setPage(0);
                }}
              >
                {n}
              </button>
            ))}
          </div>
        </>
      )}
      {deck && (
        <div className="overflow-auto p-3 space-y-4 bg-[var(--bg)]">
          {deck
            .map((s, i) => ({
              slideNum: i + 1,
              lines: s.lines.map((line, j) => ({ id: j, line })),
              images: s.images.map((url, j) => ({ id: j, url })),
            }))
            .map((s) => (
              <article key={s.slideNum}>
                <div className="mb-1 text-xs text-[var(--text-muted)]">
                  Slide {s.slideNum} / {deck.length}
                </div>
                <div className="rounded-lg p-6 min-h-44 bg-white text-zinc-800 space-y-2 text-sm break-words">
                  {s.lines.map((entry) => (
                    <p key={entry.id} className={entry.id === 0 ? 'font-semibold text-lg' : ''}>
                      {entry.line}
                    </p>
                  ))}
                  {s.images.map((img) => (
                    <img key={img.id} className="max-w-full max-h-72 object-contain" src={img.url} />
                  ))}
                </div>
              </article>
            ))}
        </div>
      )}
    </>
  );
}
