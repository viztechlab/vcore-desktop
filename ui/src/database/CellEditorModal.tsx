import { memo, useMemo, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { json as jsonLang } from '@codemirror/lang-json';
import { sql as sqlLang } from '@codemirror/lang-sql';
import { html as htmlLang } from '@codemirror/lang-html';
import { EditorView } from '@codemirror/view';
import { Check, Copy, Minimize2, Sparkles, WrapText } from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import { Action, Dialog } from './Controls';
import { text, type Cell, type Kind, languages } from './model';

type LangMode = 'json' | 'sql' | 'xml' | 'text';

const EDITOR_SETUP = {
  foldGutter: true,
  highlightActiveLineGutter: false,
} as const;

const LANG_OPTIONS = [
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'xml', label: 'XML / HTML' },
  { value: 'text', label: 'Plain text' },
];

function detectLang(raw: string): LangMode {
  const t = raw.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      JSON.parse(t);
      return 'json';
    } catch {
      // fall through
    }
  }
  if (t.startsWith('<') && t.endsWith('>')) return 'xml';
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|WITH)\b/i.test(t)) return 'sql';
  return 'text';
}

function formatXml(xml: string): string {
  const tokens = xml.replace(/>\s*</g, '>\n<').split('\n');
  let indent = 0;
  const out: string[] = [];
  for (const raw of tokens) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('</')) indent = Math.max(0, indent - 1);
    out.push('  '.repeat(indent) + line);
    if (/^<[^!?/][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) indent += 1;
  }
  return out.join('\n');
}

type Props = {
  col: string;
  value: Cell;
  row: Cell[];
  columns: string[];
  columnKeys: string[];
  kind: Kind;
  editable: boolean;
  onApply?: (nextValue: string) => void;
  onClose: () => void;
};

export const CellEditorModal = memo(function CellEditorModal({
  col,
  value,
  row,
  columns,
  columnKeys,
  kind,
  editable,
  onApply,
  onClose,
}: Props) {
  const initialRaw = value === null ? '' : typeof value === 'object' ? text(value) : String(value);
  const initialLang = useMemo(() => detectLang(initialRaw), [initialRaw]);
  const [lang, setLang] = useState<LangMode>(initialLang);
  const [wrap, setWrap] = useState(true);
  const [draft, setDraft] = useState(() => {
    if (initialLang === 'json') {
      try {
        return JSON.stringify(JSON.parse(initialRaw), null, 2);
      } catch {
        return initialRaw;
      }
    }
    return initialRaw;
  });
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  const extensions = useMemo(() => {
    const exts = [];
    if (wrap) exts.push(EditorView.lineWrapping);
    if (lang === 'json') exts.push(jsonLang());
    else if (lang === 'sql') exts.push(sqlLang());
    else if (lang === 'xml') exts.push(htmlLang());
    return exts;
  }, [lang, wrap]);

  async function handleFormat() {
    setErr('');
    try {
      if (lang === 'json') {
        setDraft(JSON.stringify(JSON.parse(draft), null, 2));
      } else if (lang === 'sql') {
        const { format } = await import('sql-formatter');
        setDraft(format(draft, { language: languages[kind], keywordCase: 'upper' }));
      } else if (lang === 'xml') {
        setDraft(formatXml(draft));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  function handleMinify() {
    setErr('');
    try {
      if (lang === 'json') {
        setDraft(JSON.stringify(JSON.parse(draft)));
      } else {
        setDraft(draft.replace(/\s+/g, ' ').trim());
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  function handleApply(minify: boolean) {
    if (!editable || !onApply) return;
    setErr('');
    let out = draft;
    if (lang === 'json') {
      try {
        const parsed = JSON.parse(draft);
        out = minify ? JSON.stringify(parsed) : draft;
      } catch (e) {
        setErr('Invalid JSON: ' + (e instanceof Error ? e.message : String(e)));
        return;
      }
    } else if (minify) {
      out = draft.replace(/\s+/g, ' ').trim();
    }
    onApply(out);
    onClose();
  }

  return (
    <Dialog title={`${editable ? 'Edit' : 'Inspect'} cell · ${col}`} close={onClose} wide>
      <div className="db-row" style={{ marginTop: 0 }}>
        <Combobox
          size="sm"
          ariaLabel="Editor language"
          className="w-32 shrink-0"
          value={lang}
          options={LANG_OPTIONS}
          onChange={(v) => {
            setLang(v as LangMode);
            setErr('');
          }}
        />
        <span className="db-badge">
          {value === null ? 'NULL' : typeof value} · {draft.length.toLocaleString()} chars
        </span>
        <span className="grow" />
        {lang !== 'text' && (
          <Action icon={Sparkles} label="Format" click={() => void handleFormat()} />
        )}
        <Action icon={Minimize2} label="Minify" click={handleMinify} />
        <Action icon={WrapText} title="Toggle word wrap" active={wrap} click={() => setWrap((w) => !w)} />
        <Action
          icon={copied ? Check : Copy}
          label={copied ? 'Copied' : 'Copy'}
          click={() => {
            void navigator.clipboard?.writeText(draft);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        />
      </div>

      {err && <p className="db-warning">{err}</p>}

      <div className="db-cell-editor-box">
        <CodeMirror
          height="240px"
          theme="none"
          value={draft}
          readOnly={!editable}
          extensions={extensions}
          onChange={(val) => {
            setDraft(val);
            if (err) setErr('');
          }}
          basicSetup={EDITOR_SETUP}
        />
      </div>

      <strong style={{ display: 'block', marginTop: 10 }}>Full row ({columns.length} columns)</strong>
      <div className="db-inspect-grid">
        {columns.map((c, i) => (
          <div key={columnKeys[i]} className="db-inspect-item">
            <small>{c}</small>
            <span className="truncate" title={text(row[i])}>
              {text(row[i])}
            </span>
          </div>
        ))}
      </div>

      <div className="db-modal-actions">
        <Action label="Close" click={onClose} />
        {editable && onApply && (
          <>
            {lang === 'json' && (
              <Action label="Minify & apply" click={() => handleApply(true)} />
            )}
            <Action icon={Check} label="Apply to cell" primary click={() => handleApply(false)} />
          </>
        )}
      </div>
    </Dialog>
  );
});
