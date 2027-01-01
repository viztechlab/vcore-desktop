import { decodeTheme } from '../lib/custom-theme';
import { ThemeCard } from './ThemeCard';
import { escapedNames } from '../lib/escaped-names';
import { lastPathSegment } from '../lib/path-segment';
import { memo, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { CommandIcon } from './CommandIcon';
import { Check, Copy, Download, FileText, Hash, WrapText } from 'lucide-react';
import { getApiBase } from '../lib/api';
import { interceptDownloadClick, saveBlobDownload } from '../lib/downloads';
import { isSafeExternalUrl, openExternalUrl } from '../lib/external-links';
import { toggleCodeBlockLineWrap, toggleTableCellWrap, useMarkdownBlockPrefs } from '../lib/markdownBlockPrefs';
import type { LightboxImage } from './ImageLightbox';

/**
 * VCORE Cowork markdown renderer - port of DPCORE
 * `components/ai-cowork/markdown.tsx` (react-markdown + remark-gfm +
 * remark-breaks) with mention / file-reference tokens, fenced-code cards and
 * GFM table toolbars.
 */

export interface MarkdownProps {
  content: string;
  /** Open a workspace file in the Preview Panel. */
  onOpenFile?: (path: string, line?: number) => void;
  /** Right-click on a workspace file link (only wired for local workspaces). */
  onFileContextMenu?: (event: ReactMouseEvent<HTMLElement>, path: string) => void;
  /** Open an inline image in the lightbox viewer. */
  onOpenImage?: (img: LightboxImage) => void;
  /** Right-click on an inline image (chat image context menu). */
  onImageContextMenu?: (event: ReactMouseEvent<HTMLElement>, img: LightboxImage) => void;
  /** Base URL (`/api/ai-cowork/fm/raw/<token>`) to auto-resolve relative workspace media & download links. */
  rawBase?: string | null;
  /** Known mentionable names (assistants/users); `@Name` renders as an accent badge. */
  mentions?: string[];
  /** Known mentionable channel/room names; `#Name` renders as a clickable badge. */
  channels?: string[];
  /** Invoked when the user clicks a `#Channel` or `#Room` badge. */
  onOpenChannel?: (name: string) => void;
}

const MENTION_MARK_START = '\uE000';
const MENTION_MARK_END = '\uE001';
const FILE_MARK_START = '\uE002';
const FILE_MARK_END = '\uE003';
const CHANNEL_MARK_START = '\uE004';
const CHANNEL_MARK_END = '\uE005';
const SLASH_MARK_START = '\uE006';
const SLASH_MARK_END = '\uE007';
const MENTION_BOUNDARY_SRC = '\\s,;!?()[\\]{}';
const FENCE_RE = /```[\s\S]*?```/g;

const FILE_TOKEN_RE = /(^|[\s])!((?:\\[^\uE000-\uE007]|[^\uE000-\uE007\\\s])+)/g;
const SLASH_TOKEN_RE = /(^|\n)\/([a-z][a-z0-9_-]{1,40})(?=$|[\s,;!?()[\]{}])/gi;
const FILE_TOKEN_DENY_FIRST = '=!<>[';
const NOT_A_FILE_EXT = new Set(['com', 'org', 'net', 'io', 'dev', 'app', 'co', 'id']);

const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv', '.avi']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.oga', '.m4a', '.aac', '.flac', '.opus']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif']);
const DOWNLOAD_EXT = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods',
  '.zip', '.tar', '.gz', '.7z', '.rar', '.csv', '.tsv', '.json', '.xml', '.txt',
  '.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg',
  '.mp4', '.webm', '.mov', '.m4v', '.mp3', '.wav', '.ogg', '.m4a', '.flac',
]);

export function resolveMediaUrl(raw: string, rawBase?: string | null): string {
  const s = (raw ?? '').trim();
  if (!s) return s;
  if (s.startsWith('/api/')) {
    return `${getApiBase()}${s}`;
  }
  if (/^(https?:|data:|blob:|mailto:|tel:|#)/i.test(s)) {
    return s;
  }
  if (rawBase) {
    const clean = s.replace(/^file:\/\//i, '').replace(/^\.?\//, '');
    const encoded = clean
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${rawBase}/${encoded}`;
  }
  return s;
}

function fileNameFromUrl(raw: string): string {
  const clean = raw.split('#')[0].split('?')[0];
  const last = lastPathSegment(clean) || 'download';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

const FILE_EXT_SET = new Set([
  'md', 'mdx', 'txt', 'rst', 'php', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'json', 'jsonc', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'vue', 'svelte',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'cc', 'cpp', 'h', 'hpp',
  'cs', 'sql', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'sh', 'bash',
  'ps1', 'bat', 'cmd', 'dockerfile', 'lock', 'xml', 'csv', 'tsv',
  'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'pdf', 'odt', 'ods',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico',
  'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'm4a', 'zip', 'tar', 'gz',
]);

const KNOWN_FILE_BASENAMES = new Set([
  'dockerfile', 'makefile', 'readme', 'license', '.env', '.gitignore',
  '.npmrc', 'artisan', 'procfile',
]);

function unescapeToken(value: string): string {
  // Windows drive paths like `D:\test-vcore.txt` or `C:\Projects\foo\bar.ts`
  // use `\` as a path separator, never as a markdown escape character.
  if (/^[!@]?[`"']?[A-Za-z]:\\/.test(value)) {
    return value.replace(/\\/g, '/');
  }
  return value.replace(/\\(.)/g, '$1');
}

function mediaExt(src?: string): string {
  const withoutHash = (src ?? '').split('#')[0];
  const qIndex = withoutHash.indexOf('?');
  const pathname = qIndex >= 0 ? withoutHash.slice(0, qIndex) : withoutHash;
  const direct = pathname.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (direct) return direct;
  if (qIndex < 0) return '';
  try {
    const fromParam = new URLSearchParams(withoutHash.slice(qIndex + 1)).get('path') ?? '';
    return fromParam.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
  } catch {
    return '';
  }
}

function looksLikeFilePath(token: string): boolean {
  const path = unescapeToken(token);
  if (!path || /[\r\n]/.test(path)) return false;
  if (path.startsWith('..') || path.startsWith('/')) return false;
  const base = lastPathSegment(path).toLowerCase();
  if (KNOWN_FILE_BASENAMES.has(base)) return true;
  // Folder or nested relative paths like `src/components` or `crates/vcore-server`
  if (path.includes('/') && /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(path)) return true;
  const dot = path.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = path.slice(dot + 1).toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,15}$/.test(ext)) return false;
  if (NOT_A_FILE_EXT.has(ext)) return false;
  return true;
}

function insideMarkers(src: string, offset: number): boolean {
  const before = src.slice(0, offset);
  const marks = [
    MENTION_MARK_START,
    MENTION_MARK_END,
    FILE_MARK_START,
    FILE_MARK_END,
    CHANNEL_MARK_START,
    CHANNEL_MARK_END,
    SLASH_MARK_START,
    SLASH_MARK_END,
  ];
  let nearest = -1;
  let which = -1;
  for (let i = 0; i < marks.length; i++) {
    const at = before.lastIndexOf(marks[i]);
    if (at > nearest) {
      nearest = at;
      which = i;
    }
  }
  return which >= 0 && which % 2 === 0;
}

function markSlashTokens(part: string): string {
  return part.replace(SLASH_TOKEN_RE, (full, lead: string, cmd: string, offset: number, src: string) => {
    if (insideMarkers(src, offset + lead.length)) return full;
    return lead + '`' + SLASH_MARK_START + '/' + cmd + SLASH_MARK_END + '`';
  });
}

function markFileTokens(part: string): string {
  return part.replace(FILE_TOKEN_RE, (full, lead: string, token: string, offset: number, src: string) => {
    if (FILE_TOKEN_DENY_FIRST.includes(token[0])) return full;
    if (looksLikeFilePath(token) && !insideMarkers(src, offset + lead.length)) {
      return lead + '`' + FILE_MARK_START + '!' + token + FILE_MARK_END + '`';
    }
    return full;
  });
}

function markIdTokens(part: string): string {
  let out = '';
  let cursor = 0;
  const re = /@\[([^\]]+)\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(part)) !== null) {
    out += part.slice(cursor, match.index) + '`' + MENTION_MARK_START + '@' + match[1] + MENTION_MARK_END + '`';
    cursor = match.index + match[0].length;
  }
  return out + part.slice(cursor);
}

function prepareMentions(text: string, mentions?: string[], channels?: string[]): string {
  const hasIdTokens = text.includes('@[');
  const hasChannels = Boolean(channels && channels.length > 0 && text.includes('#'));
  const hasSlash = /(^|\n)\/[a-z]/i.test(text);
  if (!hasIdTokens && (!mentions || mentions.length === 0) && !hasChannels && !hasSlash && !text.match(FILE_TOKEN_RE)) {
    return text;
  }
  const sorted = escapedNames(new Set((mentions ?? []).filter((name) => name?.trim())));
  const pattern =
    sorted.length > 0
      ? new RegExp(
          '(^|[' + MENTION_BOUNDARY_SRC + '])@(' + sorted.join('|') + ')(?=$|[' + MENTION_BOUNDARY_SRC + '])',
          'gi'
        )
      : null;
  const sortedChannels = escapedNames(new Set((channels ?? []).filter((name) => name?.trim())));
  const channelPattern =
    sortedChannels.length > 0
      ? new RegExp(
          '(^|[' + MENTION_BOUNDARY_SRC + '])#(' + sortedChannels.join('|') + ')(?=$|[' + MENTION_BOUNDARY_SRC + '])',
          'gi'
        )
      : null;
  const withMentions = (src: string) =>
    pattern
      ? src.replace(pattern, (_full, lead: string, name: string, offset: number, whole: string) => {
          if (insideMarkers(whole, offset + lead.length)) return _full;
          return lead + '`' + MENTION_MARK_START + '@' + name + MENTION_MARK_END + '`';
        })
      : src;
  const withChannels = (src: string) =>
    channelPattern
      ? src.replace(channelPattern, (_full, lead: string, name: string, offset: number, whole: string) => {
          if (insideMarkers(whole, offset + lead.length)) return _full;
          return lead + '`' + CHANNEL_MARK_START + '#' + name + CHANNEL_MARK_END + '`';
        })
      : src;

  const parts: string[] = [];
  const isFenced: boolean[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  FENCE_RE.lastIndex = 0;
  while ((m = FENCE_RE.exec(text)) !== null) {
    parts.push(text.slice(last, m.index), m[0]);
    isFenced.push(false, true);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  isFenced.push(false);

  return parts
    .map((part, i) => {
      if (isFenced[i]) return part;
      const withFiles = markFileTokens(markIdTokens(part));
      const withSlashes = markSlashTokens(withFiles);
      return withChannels(withMentions(withSlashes));
    })
    .join('');
}

function hasKnownFileExt(path: string): boolean {
  const ext = (path.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();
  return FILE_EXT_SET.has(ext);
}

function isKnownFileName(path: string): boolean {
  const base = lastPathSegment(path).toLowerCase();
  return KNOWN_FILE_BASENAMES.has(base);
}

/** Parse `path`, `path:line`, `path:line:col`, `path:start-end`, `path#Lline`. */
function parseFileRef(value: string): { path: string; line?: number } | null {
  let s = unescapeToken(String(value ?? '').trim()).replace(/^[!@]/, '');
  if (!s) return null;
  if (
    (s.startsWith('`') && s.endsWith('`')) ||
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[.,;!?]+$/g, '');
  if (s.endsWith(')') && !s.includes('(')) s = s.slice(0, -1);
  if (s.endsWith(']') && !s.includes('[')) s = s.slice(0, -1);
  if (!s || s.includes('://') || /[\r\n]/.test(s)) return null;

  const range = s.match(/^(.*?):(\d+)-(\d+)$/);
  if (range) return { path: range[1], line: Number(range[2]) };
  const hash = s.match(/^(.*)#L(\d+)(?:C\d+)?$/i);
  if (hash) return { path: hash[1], line: Number(hash[2]) };
  const line = s.match(/^(.*?):(\d+)(?::(\d+))?$/);
  if (line) return { path: line[1], line: Number(line[2]) };
  s = s.replace(/:+$/, '').trim();
  if (!s) return null;
  return { path: s };
}

const ICON_BUTTON =
  'inline-flex h-6 w-6 items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text)]';
/** Unified inline badge geometry for `/`, `!`, `#`, `@` tokens so composer and chat bubbles match cleanly. */
const FILE_CHIP_CLASS =
  'mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 align-baseline text-[11.5px] font-semibold leading-4 cursor-pointer no-underline transition-colors hover:brightness-110';
const FILE_CHIP_STYLE = {
  background: 'color-mix(in srgb, var(--warning, #f59e0b) 15%, transparent)',
  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--warning, #f59e0b) 40%, transparent)',
  color: 'var(--warning, #f59e0b)',
} as const;
const MENTION_CHIP_CLASS =
  'mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 align-baseline text-[11.5px] font-semibold leading-4';
const MENTION_CHIP_STYLE = {
  background: 'color-mix(in srgb, var(--accent) 18%, transparent)',
  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 42%, transparent)',
  color: 'var(--accent)',
} as const;
const CHANNEL_CHIP_STYLE = {
  background: 'color-mix(in srgb, #10b981 16%, transparent)',
  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, #10b981 42%, transparent)',
  color: '#10b981',
} as const;
const SLASH_CHIP_STYLE = {
  background: 'color-mix(in srgb, #8b5cf6 18%, transparent)',
  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, #8b5cf6 44%, transparent)',
  color: '#a78bfa',
} as const;
const MENU =
  'absolute right-0 top-full z-50 mt-1 min-w-[128px] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-popover)] py-1 shadow-lg';
const MENU_ITEM =
  'block w-full border-0 bg-transparent px-2.5 py-1 text-left text-[11px] text-[var(--text)] hover:bg-[var(--bg-elevated)]';

function nodeText(node: any): string {
  if (!node) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(nodeText).join('');
  return '';
}

function cellText(node: any, markdown: boolean): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  if (node.type === 'element' && node.tagName === 'a' && markdown) {
    const href = String(node.properties?.href ?? '');
    if (!href) return nodeText(node);
    const url = href.replace(/ /g, '%20');
    return `[${nodeText(node)}](${url})`;
  }
  if (node.type === 'element' && node.tagName === 'br') return '\n';
  if (Array.isArray(node.children)) return node.children.map((c: any) => cellText(c, markdown)).join('');
  return nodeText(node);
}

function rowsOf(node: any): any[] {
  const rows: any[] = [];
  const walk = (n: any) => {
    if (!n) return;
    if (n.type === 'element' && n.tagName === 'tr') {
      rows.push(n);
      return;
    }
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(node);
  return rows;
}

function cellsOf(tr: any, markdown: boolean): string[] {
  const cells: string[] = [];
  for (const child of tr?.children ?? []) {
    if (child.type === 'element' && (child.tagName === 'th' || child.tagName === 'td')) {
      cells.push(cellText(child, markdown).trim());
    }
  }
  return cells;
}

function tableData(node: any, markdown: boolean): { headers: string[]; rows: string[][] } {
  const trs = rowsOf(node);
  const headers = trs.length ? cellsOf(trs[0], markdown) : [];
  const rows = trs.slice(1).map((tr) => cellsOf(tr, markdown));
  return { headers, rows };
}

const escapeCsv = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

function toCsv({ headers, rows }: { headers: string[]; rows: string[][] }): string {
  return [headers, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\n');
}

function toTsv({ headers, rows }: { headers: string[]; rows: string[][] }): string {
  return [headers, ...rows].map((row) => row.map((v) => v.replace(/\t/g, ' ')).join('\t')).join('\n');
}

const escapeMdCell = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, '<br>');

function toMarkdown({ headers, rows }: { headers: string[]; rows: string[][] }): string {
  if (!headers.length) return '';
  const head = `| ${headers.map(escapeMdCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map(escapeMdCell).join(' | ')} |`).join('\n');
  return `${head}\n${sep}\n${body}`;
}

function downloadText(name: string, content: string, mime: string): void {
  // Save As dialog in the desktop app, plain anchor download in a browser.
  void saveBlobDownload(new Blob([content], { type: mime }), name);
}

function useCopiedFlag(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };
  return [copied, copy];
}

function CodeBlock({
  language,
  code,
  children,
}: {
  language: string;
  code: string;
  children: ReactNode;
}) {
  const prefs = useMarkdownBlockPrefs();
  const [copied, copy] = useCopiedFlag();
  const wrap = prefs.codeBlockLineWrap;
  return (
    <div
      dir="ltr"
      className="group my-2 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border)] px-2.5 py-1">
        <span className="font-mono text-[11px] text-[var(--text-muted)]">{language || 'text'}</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className={ICON_BUTTON}
            title={wrap ? 'Unwrap' : 'Wrap'}
            aria-label={wrap ? 'Unwrap' : 'Wrap'}
            onClick={toggleCodeBlockLineWrap}
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={ICON_BUTTON}
            title={copied ? 'Copied' : 'Copy'}
            aria-label={copied ? 'Copied' : 'Copy'}
            onClick={() => copy(code)}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      <div className="overflow-x-auto px-2.5 py-2">
        <pre
          className={`m-0 bg-transparent p-0 text-[12px] ${
            wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
          }`}
        >
          {children}
        </pre>
      </div>
    </div>
  );
}

function TableBlock({ node, children }: { node: any; children: ReactNode }) {
  const prefs = useMarkdownBlockPrefs();
  const [menu, setMenu] = useState<null | 'copy' | 'download'>(null);
  const [copied, copy] = useCopiedFlag();
  const wrap = prefs.tableCellWrap;
  const pick = (kind: 'copy' | 'download', format: 'csv' | 'tsv' | 'markdown') => {
    const data = tableData(node, format === 'markdown');
    setMenu(null);
    if (kind === 'copy') {
      copy(format === 'csv' ? toCsv(data) : format === 'tsv' ? toTsv(data) : toMarkdown(data));
      return;
    }
    if (format === 'csv') downloadText('table.csv', toCsv(data), 'text/csv');
    else downloadText('table.md', toMarkdown(data), 'text/markdown');
  };
  return (
    <div
      className="group my-2 flex w-full max-w-full flex-col space-y-1"
      onMouseLeave={() => setMenu(null)}
    >
      <div className="flex items-center justify-end gap-0.5">
        <button
          type="button"
          className={ICON_BUTTON}
          title={wrap ? 'Unwrap cells' : 'Wrap cells'}
          aria-label={wrap ? 'Unwrap cells' : 'Wrap cells'}
          onClick={toggleTableCellWrap}
        >
          <WrapText className="h-3.5 w-3.5" />
        </button>
        <div className="relative">
          <button
            type="button"
            className={ICON_BUTTON}
            title={copied ? 'Copied' : 'Copy table'}
            aria-label={copied ? 'Copied' : 'Copy table'}
            onClick={() => setMenu((m) => (m === 'copy' ? null : 'copy'))}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          {menu === 'copy' && (
            <div className={MENU}>
              <button type="button" className={MENU_ITEM} onClick={() => pick('copy', 'csv')}>
                CSV
              </button>
              <button type="button" className={MENU_ITEM} onClick={() => pick('copy', 'tsv')}>
                TSV
              </button>
              <button type="button" className={MENU_ITEM} onClick={() => pick('copy', 'markdown')}>
                Markdown
              </button>
            </div>
          )}
        </div>
        <div className="relative">
          <button
            type="button"
            className={ICON_BUTTON}
            title="Download table"
            aria-label="Download table"
            onClick={() => setMenu((m) => (m === 'download' ? null : 'download'))}
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          {menu === 'download' && (
            <div className={MENU}>
              <button type="button" className={MENU_ITEM} onClick={() => pick('download', 'csv')}>
                CSV
              </button>
              <button type="button" className={MENU_ITEM} onClick={() => pick('download', 'markdown')}>
                Markdown
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)]">
        <table className={`border-collapse text-[12px] ${wrap ? 'w-full' : 'w-max'}`}>{children}</table>
      </div>
    </div>
  );
}

function fileContextProps(
  onFileContextMenu: MarkdownProps['onFileContextMenu'],
  path: string,
) {
  if (!onFileContextMenu) return {};
  return {
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      onFileContextMenu(event, path);
    },
  };
}

function buildMarkdownComponents({
  onOpenFile,
  onOpenImage,
  onImageContextMenu,
  onFileContextMenu,
  rawBase,
  onOpenChannel,
}: Pick<
  MarkdownProps,
  'onOpenFile' | 'onOpenImage' | 'onImageContextMenu' | 'onFileContextMenu' | 'rawBase' | 'onOpenChannel'
>) {
  return {
      code({ className, children, ...props }: any) {
        const raw = String(Array.isArray(children) ? children.join('') : children);
        if (!className && raw.length >= 4 && raw.startsWith(SLASH_MARK_START) && raw.endsWith(SLASH_MARK_END)) {
          const label = raw.slice(1, -1);
          return (
            <span className={MENTION_CHIP_CLASS} style={SLASH_CHIP_STYLE} title={`Command: ${label}`}>
              <CommandIcon name={label} size={13} />
              <span>{label}</span>
            </span>
          );
        }
        if (!className && raw.length >= 4 && raw.startsWith(CHANNEL_MARK_START) && raw.endsWith(CHANNEL_MARK_END)) {
          const label = raw.slice(1, -1);
          const channelName = label.replace(/^#/, '');
          if (onOpenChannel) {
            return (
              <button
                type="button"
                onClick={() => onOpenChannel(channelName)}
                className={`${MENTION_CHIP_CLASS} border-0 cursor-pointer hover:brightness-110`}
                style={CHANNEL_CHIP_STYLE}
                title={`Open ${label}`}
              >
                <Hash className="h-3 w-3 shrink-0" />
                <span>{channelName}</span>
              </button>
            );
          }
          return (
            <span className={MENTION_CHIP_CLASS} style={CHANNEL_CHIP_STYLE} title={label}>
              <Hash className="h-3 w-3 shrink-0" />
              <span>{channelName}</span>
            </span>
          );
        }
        if (!className && raw.length >= 4 && raw.startsWith(MENTION_MARK_START) && raw.endsWith(MENTION_MARK_END)) {
          const name = raw.slice(1, -1);
          if (/^@[^@\s]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(name)) {
            return (
              <span className={MENTION_CHIP_CLASS} style={MENTION_CHIP_STYLE} title="Attached image">
                {name}
              </span>
            );
          }
          return (
            <span className={MENTION_CHIP_CLASS} style={MENTION_CHIP_STYLE} title={`Mention: ${name}`}>
              {name}
            </span>
          );
        }
        if (!className && raw.length >= 4 && raw.startsWith(FILE_MARK_START) && raw.endsWith(FILE_MARK_END)) {
          const path = raw.slice(1, -1);
          const displayPath = path.replace(/^!/, '');
          const parsed = parseFileRef(path);
          const target = parsed?.path ?? displayPath.replace(/^@/, '');
          if (!onOpenFile) {
            return (
              <span className={MENTION_CHIP_CLASS} style={FILE_CHIP_STYLE} title={displayPath}>
                <FileText className="h-3 w-3 shrink-0" />
                <span className="truncate max-w-[320px]">{displayPath}</span>
              </span>
            );
          }
          return (
            <button
              type="button"
              onClick={() => onOpenFile(target, parsed?.line)}
              {...fileContextProps(onFileContextMenu, target)}
              className={FILE_CHIP_CLASS}
              style={FILE_CHIP_STYLE}
              title={`Open ${displayPath} in the preview panel`}
            >
              <FileText className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[320px]">{displayPath}</span>
            </button>
          );
        }
        if (!className && onOpenFile) {
          const parsed = parseFileRef(raw);
          const isWinAbs = Boolean(parsed && /^[A-Za-z]:\//.test(parsed.path));
          if (
            parsed &&
            (looksLikeFilePath(parsed.path) || isKnownFileName(parsed.path)) &&
            (hasKnownFileExt(parsed.path) || isKnownFileName(parsed.path)) &&
            (!/\s/.test(parsed.path) || (isWinAbs && !/[|&;<>"]/.test(parsed.path)))
          ) {
            return (
              <button
                type="button"
                onClick={() => onOpenFile(parsed.path, parsed.line)}
                {...fileContextProps(onFileContextMenu, parsed.path)}
                className={FILE_CHIP_CLASS}
                style={FILE_CHIP_STYLE}
                title={`Open ${parsed.path} in the preview panel`}
              >
                <FileText className="h-3 w-3 shrink-0" style={{ color: 'var(--accent)' }} />
                <span className="truncate max-w-[320px]">{raw}</span>
              </button>
            );
          }
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      },
      pre({ children }: any) {
        const child = Array.isArray(children) ? children[0] : children;
        const childProps = child && typeof child === 'object' ? (child.props ?? {}) : {};
        const className = String(childProps.className ?? '');
        const language = (/language-([\w+#.-]+)/.exec(className)?.[1] ?? 'text').toLowerCase();
        const code = String(childProps.children ?? '').replace(/\n$/, '');
        if (language === 'vcore-theme') {
          const theme = decodeTheme(code);
          if (theme) return <ThemeCard theme={theme} />;
        }
        return (
          <CodeBlock language={language} code={code}>
            {children}
          </CodeBlock>
        );
      },
      a({ href, children }: any) {
        const rawHref = String(href ?? '');
        const resolved = resolveMediaUrl(rawHref, rawBase);
        const isApiRaw = rawHref.startsWith('/api/') || /\/api\/ai-cowork\/fm\/raw\//i.test(rawHref);
        const isWeb = /^(https?:|mailto:|tel:|data:|blob:)/i.test(rawHref);
        const isRelativeResolved = !isWeb && !isApiRaw && Boolean(rawBase) && !rawHref.startsWith('#');
        const ext = mediaExt(rawHref);

        const linkLabel = nodeText(children).trim() || (typeof children === 'string' ? children : '');
        const isDownloadOnly = /\b(download|unduh)\b/i.test(linkLabel);

        if ((isWeb || isApiRaw || isRelativeResolved) && VIDEO_EXT.has(ext) && !isDownloadOnly) {
          return (
            <span className="my-1.5 block space-y-1">
              <video
                src={resolved}
                controls
                preload="metadata"
                className="block max-h-[320px] max-w-[min(480px,100%)] rounded-lg border border-[var(--border)] bg-black/40"
              >
                Your browser does not support video playback.
              </video>
              <a
                href={resolved}
                download={fileNameFromUrl(rawHref)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] underline text-[var(--accent)]"
                onClick={(e) => {
                  interceptDownloadClick(e, resolved, fileNameFromUrl(rawHref));
                }}
              >
                <Download className="h-3 w-3" /> {children || fileNameFromUrl(rawHref)}
              </a>
            </span>
          );
        }

        if ((isWeb || isApiRaw || isRelativeResolved) && AUDIO_EXT.has(ext) && !isDownloadOnly) {
          return (
            <span className="my-1.5 block space-y-1">
              <audio src={resolved} controls preload="metadata" className="w-[320px] max-w-full block">
                Your browser does not support audio playback.
              </audio>
              <a
                href={resolved}
                download={fileNameFromUrl(rawHref)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] underline text-[var(--accent)]"
                onClick={(e) => {
                  interceptDownloadClick(e, resolved, fileNameFromUrl(rawHref));
                }}
              >
                <Download className="h-3 w-3" /> {children || fileNameFromUrl(rawHref)}
              </a>
            </span>
          );
        }

        if (isApiRaw || (isRelativeResolved && DOWNLOAD_EXT.has(ext)) || (isWeb && DOWNLOAD_EXT.has(ext) && /download/i.test(rawHref))) {
          const fname = fileNameFromUrl(rawHref);
          return (
            <a
              href={resolved}
              download={fname}
              target="_blank"
              rel="noreferrer"
              className="my-0.5 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] no-underline hover:bg-[var(--bg-hover)]"
              title={`Download ${fname}`}
              onClick={(e) => {
                interceptDownloadClick(e, resolved, fname);
              }}
            >
              <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span className="truncate max-w-[260px]">{children || fname}</span>
            </a>
          );
        }

        if (!isWeb && !isApiRaw && rawHref && !rawHref.startsWith('#') && onOpenFile) {
          const parsed = parseFileRef(rawHref);
          const target = parsed?.path ?? rawHref.replace(/^file:\/\//i, '');
          let decoded = target;
          try {
            decoded = decodeURIComponent(target);
          } catch {
            // keep raw
          }
          return (
            <a
              href={rawHref}
              title={`Open ${decoded} in the preview panel`}
              onClick={(event) => {
                event.preventDefault();
                onOpenFile(decoded, parsed?.line);
              }}
              {...fileContextProps(onFileContextMenu, decoded)}
              className={FILE_CHIP_CLASS}
              style={FILE_CHIP_STYLE}
            >
              <FileText className="h-3 w-3 shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="truncate max-w-[320px]">{children}</span>
            </a>
          );
        }
        if (rawHref.startsWith('#')) {
          return (
            <a href={rawHref} className="underline text-[var(--accent)]">
              {children}
            </a>
          );
        }
        const safeExternal = isSafeExternalUrl(resolved);
        return (
          <a
            href={resolved}
            target="_blank"
            rel="noopener noreferrer"
            className="external-link underline text-[var(--accent)]"
            onClick={(event) => {
              if (!safeExternal) return;
              event.preventDefault();
              openExternalUrl(resolved);
            }}
          >
            {children}
          </a>
        );
      },
      img({ src, alt }: any) {
        const rawUrl = String(src ?? '');
        const url = resolveMediaUrl(rawUrl, rawBase);
        const ext = mediaExt(rawUrl);
        // Workspace-relative markdown images (generated files, screenshots,
        // uploads) map back to a real local path for "Reveal in File Explorer".
        const remoteOrInline = /^(?:data:|blob:|https?:|\/\/|\/api\/)/i.test(rawUrl);
        let imagePath: string | undefined;
        if (!remoteOrInline && rawUrl) {
          const cleaned = rawUrl.replace(/^file:\/\//i, '').replace(/^\.?\//, '');
          try {
            imagePath = decodeURIComponent(cleaned);
          } catch {
            imagePath = cleaned;
          }
        }
        const imgObj: LightboxImage = {
          src: url,
          alt: String(alt ?? 'Image'),
          ...(imagePath ? { path: imagePath } : {}),
        };
        if (VIDEO_EXT.has(ext)) {
          return (
            <video
              src={url}
              controls
              preload="metadata"
              className="my-1.5 block max-h-[320px] max-w-[min(480px,100%)] rounded-lg border border-[var(--border)] bg-black/40"
            >
              Your browser does not support video playback.
            </video>
          );
        }
        if (AUDIO_EXT.has(ext)) {
          return (
            <audio src={url} controls preload="metadata" className="my-1.5 w-[320px] max-w-full block">
              Your browser does not support audio playback.
            </audio>
          );
        }
        const isImageUrl =
          rawUrl.startsWith('data:image/') ||
          rawUrl.startsWith('blob:') ||
          IMAGE_EXT.has(ext) ||
          /^https?:\/\//i.test(rawUrl) && !ext;
        if (!isImageUrl && ext) {
          const fname = fileNameFromUrl(rawUrl);
          const isApiOrWeb = rawUrl.startsWith('/api/') || /^https?:\/\//i.test(rawUrl);
          if (!isApiOrWeb && onOpenFile) {
            return (
              <button
                type="button"
                onClick={() => onOpenFile(rawUrl.replace(/^file:\/\//i, ''))}
                {...fileContextProps(onFileContextMenu, rawUrl.replace(/^file:\/\//i, ''))}
                className="my-1 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] hover:bg-[var(--bg-hover)]"
                title={`Open ${rawUrl}`}
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate max-w-[260px]">{alt || fname}</span>
              </button>
            );
          }
          return (
            <a
              href={url}
              download={fname}
              target="_blank"
              rel="noreferrer"
              className="my-1 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] no-underline hover:bg-[var(--bg-hover)]"
              title={`Download ${fname}`}
              onClick={(e) => {
                interceptDownloadClick(e, url, fname);
              }}
            >
              <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              <span className="truncate max-w-[260px]">{alt || fname}</span>
            </a>
          );
        }
        if (onOpenImage) {
          return (
            <button
              type="button"
              onClick={() => onOpenImage(imgObj)}
              onContextMenu={
                onImageContextMenu ? (event) => onImageContextMenu(event, imgObj) : undefined
              }
              className="my-1.5 inline-block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg border-0 bg-transparent p-0 transition-transform hover:scale-[1.01]"
              title={`Click to view ${alt || 'image'}`}
            >
              <img
                src={url}
                alt={alt ?? ''}
                loading="lazy"
                className="block h-auto max-h-[360px] w-auto max-w-full rounded-lg object-contain"
              />
            </button>
          );
        }
        return (
          <img
            src={url}
            alt={alt ?? ''}
            loading="lazy"
            onContextMenu={
              onImageContextMenu ? (event) => onImageContextMenu(event, imgObj) : undefined
            }
            className="my-1.5 block h-auto max-h-[360px] w-auto max-w-full rounded-lg object-contain"
          />
        );
      },
      table({ node, children }: any) {
        return <TableBlock node={node}>{children}</TableBlock>;
      },
      th({ children }: any) {
        return (
          <th className="border-e border-b border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-left align-top font-semibold last:border-e-0">
            {children}
          </th>
        );
      },
      td({ children }: any) {
        return (
          <td className="border-e border-b border-[var(--border)] px-3 py-1.5 align-top [overflow-wrap:anywhere] last:border-e-0">
            {children}
          </td>
        );
      },
  };
}

export const Markdown = memo(function Markdown({ content, onOpenFile, onOpenImage, onImageContextMenu, onFileContextMenu, rawBase, mentions, channels, onOpenChannel }: MarkdownProps) {
  const components = useMemo(
    () =>
      buildMarkdownComponents({
        onOpenFile,
        onOpenImage,
        onImageContextMenu,
        onFileContextMenu,
        rawBase,
        onOpenChannel,
      }),
    [onOpenFile, onOpenImage, onImageContextMenu, onFileContextMenu, rawBase, onOpenChannel]
  );

  const cleanedContent = useMemo(
    () => content.replace(/<prior_tool_activity>[\s\S]*?(?:<\/prior_tool_activity>|$)/gi, '').trim(),
    [content],
  );
  const blocks = useMemo(() => splitMarkdownBlocks(cleanedContent), [cleanedContent]);

  if (!cleanedContent) return null;

  if (blocks.length <= 1) {
    return (
      <div className="prose-cowork text-[13px] leading-relaxed">
        <MarkdownBlock block={cleanedContent} mentions={mentions} channels={channels} components={components} />
      </div>
    );
  }

  const seenBlocks = new Map<string, number>();
  return (
    <div className="prose-cowork text-[13px] leading-relaxed">
      {blocks.map((block) => {
        const count = (seenBlocks.get(block) ?? 0) + 1;
        seenBlocks.set(block, count);
        return (
          <MarkdownBlock
            key={`${count}:${block.slice(0, 64)}:${block.length}`}
            block={block}
            mentions={mentions}
            channels={channels}
            components={components}
          />
        );
      })}
    </div>
  );
});

const REMARK_PLUGINS = [remarkGfm, remarkBreaks];

/**
 * Splits a Markdown document into independent top-level blocks (separated by
 * blank lines outside fenced code blocks / GFM tables). During streaming, all
 * completed blocks keep identical strings so `memo(MarkdownBlock)` skips
 * re-parsing them - turning O(N) per-frame streaming renders into O(1).
 */
function splitMarkdownBlocks(src: string): string[] {
  if (!src || src.length < 600) return [src];
  const lines = src.split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;

  const flush = () => {
    if (buf.length > 0) {
      blocks.push(buf.join('\n'));
      buf = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fenceChar === null) {
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === '') {
        fenceChar = null;
        fenceLen = 0;
      }
      buf.push(line);
      continue;
    }

    if (fenceChar !== null) {
      buf.push(line);
      continue;
    }

    // Split on blank line when buffer already has content and next line isn't
    // continuing a list/blockquote/indented block.
    if (line.trim() === '') {
      const next = lines[i + 1];
      const continuesStructure =
        next !== undefined &&
        (/^\s{2,}/.test(next) || /^\s*([-*+]|\d+\.)\s/.test(next) || /^\s*>/.test(next));
      if (buf.length > 0 && !continuesStructure) {
        flush();
        continue;
      }
    }
    buf.push(line);
  }
  flush();
  return blocks.length > 0 ? blocks : [src];
}

const MarkdownBlock = memo(function MarkdownBlock({
  block,
  mentions,
  channels,
  components,
}: {
  block: string;
  mentions?: string[];
  channels?: string[];
  components: Record<string, any>;
}) {
  const prepared = useMemo(() => prepareMentions(block, mentions, channels), [block, mentions, channels]);
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
      {prepared}
    </ReactMarkdown>
  );
});
