import { useEffect, useMemo, useRef } from 'react';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { rust } from '@codemirror/lang-rust';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';

function language(path: string) {
  if (/\.[cm]?[jt]sx?$/i.test(path)) return javascript({ jsx: true, typescript: true });
  if (/\.json$/i.test(path)) return json();
  if (/\.rs$/i.test(path)) return rust();
  if (/\.py$/i.test(path)) return python();
  if (/\.css$/i.test(path)) return css();
  if (/\.html?$/i.test(path)) return html();
  if (/\.md$/i.test(path)) return markdown();
  return [];
}

const lineHighlightMark = Decoration.line({ class: 'cm-vcore-search-line' });
const termHighlightMark = Decoration.mark({ class: 'cm-vcore-search-hit' });

function buildHighlightExtension(query?: string, targetLine?: number, caseSensitive = false) {
  const needle = (query ?? '').trim();
  const hasLine = typeof targetLine === 'number' && targetLine >= 1;
  if (!needle && !hasLine) return [];

  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let re: RegExp | null = null;
  if (needle) {
    try {
      re = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
    } catch {
      re = null;
    }
  }

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }
      build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const doc = view.state.doc;
        const marks: Array<{ from: number; to: number; deco: Decoration }> = [];

        if (hasLine && targetLine! <= doc.lines) {
          const ln = doc.line(targetLine!);
          marks.push({ from: ln.from, to: ln.from, deco: lineHighlightMark });
        }

        if (re) {
          for (const { from, to } of view.visibleRanges) {
            const slice = doc.sliceString(from, to);
            re.lastIndex = 0;
            let m: RegExpExecArray | null;
            let count = 0;
            while ((m = re.exec(slice)) !== null && count < 500) {
              if (m[0].length === 0) {
                re.lastIndex += 1;
                continue;
              }
              marks.push({
                from: from + m.index,
                to: from + m.index + m[0].length,
                deco: termHighlightMark,
              });
              count++;
            }
          }
        }

        marks.sort((a, b) => a.from - b.from || a.to - b.to);
        for (const mk of marks) {
          builder.add(mk.from, mk.to, mk.deco);
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

export default function PreviewCode({
  path,
  value,
  onChange,
  wrap,
  highlight,
  highlightLine,
  highlightCaseSensitive,
  highlightNonce,
  readOnly = false,
}: {
  path: string;
  value: string;
  onChange: (v: string) => void;
  wrap: boolean;
  highlight?: string;
  highlightLine?: number;
  highlightCaseSensitive?: boolean;
  highlightNonce?: number;
  readOnly?: boolean;
}) {
  const cmRef = useRef<ReactCodeMirrorRef>(null);

  const extensions = useMemo(
    () => [
      language(path),
      wrap ? EditorView.lineWrapping : [],
      buildHighlightExtension(highlight, highlightLine, highlightCaseSensitive),
      EditorView.theme({
        '&': { background: 'var(--bg-code)', fontSize: '12px' },
        '.cm-gutters': { background: 'var(--bg-subtle)', borderRight: '1px solid var(--border)' },
        '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.65' },
        '.cm-vcore-search-line': {
          backgroundColor: 'rgba(59, 130, 246, 0.16)',
        },
        '.cm-vcore-search-hit': {
          backgroundColor: 'rgba(234, 179, 8, 0.36)',
          borderRadius: '2px',
          boxShadow: '0 0 0 1px rgba(234, 179, 8, 0.5)',
        },
      }),
    ],
    [path, wrap, highlight, highlightLine, highlightCaseSensitive],
  );

  // Smoothly scroll the matched line into the center of the editor viewport.
  useEffect(() => {
    if (!highlightLine || highlightLine < 1) return;
    const timer = window.setTimeout(() => {
      const view = cmRef.current?.view;
      if (!view) return;
      const doc = view.state.doc;
      if (highlightLine > doc.lines) return;
      const ln = doc.line(highlightLine);
      view.dispatch({
        selection: { anchor: ln.from },
        effects: EditorView.scrollIntoView(ln.from, { y: 'center' }),
      });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [highlightLine, highlightNonce, value]);

  return (
    <CodeMirror
      ref={cmRef}
      className="min-h-0 flex-1 overflow-hidden"
      height="100%"
      value={value}
      theme={document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'}
      extensions={extensions}
      readOnly={readOnly}
      onChange={onChange}
      basicSetup={{ autocompletion: false }}
    />
  );
}
