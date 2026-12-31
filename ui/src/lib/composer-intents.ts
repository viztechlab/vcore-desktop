/**
 * Composer intents - caret-based triggers inside the send box (DPCORE
 * `composer-intents.ts` parity):
 *
 *  - "/"  slash command menu. Matches while the WHOLE composer is `/query`
 *         (optionally one extra word, for commands that take a prefix).
 *  - "@"  assistant mention: any `@query` token under the caret. Boundary
 *         chars end the token; `\@` escapes a literal at-sign.
 *  - "!"  workspace file reference: any `!query` token under the caret.
 *         Stricter than `@` on purpose - `!` is ordinary code punctuation, so
 *         the trigger must follow start-of-box/whitespace and the query may
 *         not start with one of `=!<>[` (that is `!=`, `!==`, `![alt](url)`).
 */

export interface SlashCommandItem {
  key: string;
  label: string;
  description?: string;
  badge?: string;
  /** 'execute' runs an action immediately; 'insert' fills the box with a template. */
  behavior: 'execute' | 'insert';
  insertText?: string;
  /** Extra names that resolve to this command (e.g. `/summarize` -> `/compact`). */
  aliases?: string[];
}

// Command name, with ONE optional trailing word so insertion templates such as
// `/teamwork ` stay matched while the user starts typing the goal.
const SLASH_QUERY_RE = /^\/([a-zA-Z0-9_-]*(?:[ \t]+[a-zA-Z0-9_-]*)?)$/;

/** Returns the command query after "/" when the whole input is a slash command. */
export function matchSlashQuery(input: string): string | null {
  const match = input.match(SLASH_QUERY_RE);
  return match ? match[1] : null;
}

export function filterSlashCommands(commands: SlashCommandItem[], query: string): SlashCommandItem[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return commands;
  // Once arguments start, only skill subcommands can still be completed.
  if (/\s/.test(query)) return commands.filter(c => c.key.startsWith('skillcmd:') &&
    [c.label.slice(1), ...(c.aliases ?? [])].some(name => name.toLowerCase().startsWith(query.toLowerCase())));
  const exact = commands.find(c => c.label.toLowerCase() === '/' + keyword || c.aliases?.includes(keyword));
  const matches = commands.filter((command) => {
    if (command.label.toLowerCase().includes(keyword)) return true;
    if ((command.description ?? '').toLowerCase().includes(keyword)) return true;
    return (command.aliases ?? []).some((a) => a.toLowerCase().includes(keyword));
  });
  return exact ? [exact] : matches;
}

export type MenuKeyAction = 'dismiss' | 'up' | 'down' | 'accept' | null;

/** Keyboard contract for the slash menu. */
export function resolveSlashMenuKey(key: string, hasItems: boolean): MenuKeyAction {
  if (key === 'Escape') return 'dismiss';
  if (!hasItems) return null;
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowUp') return 'up';
  if (key === 'Enter' || key === 'Tab') return 'accept';
  return null;
}

/** Keyboard contract for the mention/file menus (mirrors the slash menu). */
export function resolveMentionMenuKey(key: string, hasItems: boolean): MenuKeyAction {
  if (key === 'Escape') return 'dismiss';
  if (!hasItems) return null;
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowUp') return 'up';
  if (key === 'Enter' || key === 'Tab') return 'accept';
  return null;
}

export const MENTION_TRIGGER = '@';
export const FILE_TRIGGER = '!';
export const CHANNEL_TRIGGER = '#';

/** Characters that end a token: `@VCORE AI` / `!src/a.ts` stop here. */
const BOUNDARY_SRC = '\\s,;!?()[\\]{}';
const BOUNDARY_RE = new RegExp('[' + BOUNDARY_SRC + ']');

/** A file query may not START with these: `!=`, `!==`, `!<`, `!>` and `![alt](url)`. */
const FILE_QUERY_DENY_FIRST = '=!<>[';

function isBoundaryChar(char: string): boolean {
  return BOUNDARY_RE.test(char);
}

function isSpaceChar(char: string): boolean {
  return /\s/.test(char);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isEscaped(value: string, index: number): boolean {
  let backslashCount = 0;
  let cursor = index - 1;
  while (cursor >= 0 && value[cursor] === '\\') {
    backslashCount += 1;
    cursor -= 1;
  }
  return backslashCount % 2 === 1;
}

/** Remove escape backslashes (`\!`, `\ `, `\,` ...). */
export function unescapeToken(value: string): string {
  return value.replace(/\\(.)/g, '$1');
}

/** Escape a workspace-relative path for a safe `!` insertion. */
export function escapeFilePath(path: string): string {
  return path.replace(/([\\\s,;!?()[\]{}])/g, '\\$1');
}

/** Build the `!path` insertion for a workspace file/folder. */
export function buildFileInsertion(path: string): string {
  return `${FILE_TRIGGER}${escapeFilePath(path)}`;
}

export interface ActiveTokenQuery {
  start: number;
  end: number;
  query: string;
  rawQuery: string;
  token: string;
}

function getActiveTokenQuery(
  value: string,
  caretPosition: number,
  trigger: string,
  opts: { before: 'boundary' | 'space'; denyFirst?: string },
): ActiveTokenQuery | null {
  if (!value) return null;

  const safeCaret = Math.max(0, Math.min(caretPosition, value.length));
  let atIndex = -1;

  for (let index = safeCaret - 1; index >= 0; index -= 1) {
    const char = value[index];
    if (char === trigger && !isEscaped(value, index)) {
      const previousChar = index > 0 ? value[index - 1] : '';
      const allowed = !previousChar
        || (opts.before === 'space' ? isSpaceChar(previousChar) : isBoundaryChar(previousChar));
      if (allowed) {
        atIndex = index;
        break;
      }
    }

    if (isBoundaryChar(char) && !isEscaped(value, index)) {
      return null;
    }
  }

  if (atIndex === -1) return null;

  let tokenEnd = value.length;
  for (let index = atIndex + 1; index < value.length; index += 1) {
    const char = value[index];
    if (isBoundaryChar(char) && !isEscaped(value, index)) {
      tokenEnd = index;
      break;
    }
  }

  if (safeCaret < atIndex || safeCaret > tokenEnd) return null;

  const rawQuery = value.slice(atIndex + 1, tokenEnd);
  if (rawQuery && opts.denyFirst?.includes(rawQuery[0])) return null;
  return {
    start: atIndex,
    end: tokenEnd,
    query: unescapeToken(rawQuery),
    rawQuery,
    token: value.slice(atIndex, tokenEnd),
  };
}

/** The `@` token under the caret: an assistant mention. */
export function getActiveMentionQuery(value: string, caretPosition: number): ActiveTokenQuery | null {
  return getActiveTokenQuery(value, caretPosition, MENTION_TRIGGER, { before: 'boundary' });
}

/** The `!` token under the caret: a workspace file or folder. */
export function getActiveFileQuery(value: string, caretPosition: number): ActiveTokenQuery | null {
  return getActiveTokenQuery(value, caretPosition, FILE_TRIGGER, {
    before: 'space',
    denyFirst: FILE_QUERY_DENY_FIRST,
  });
}

/** The `#` token under the caret: a room or team channel mention.
 *  Requires start-of-box or whitespace before `#` (so URL anchors like
 *  `https://example.com#section` do not trigger) and denies a leading `#`
 *  so Markdown headings (`## Heading`) stay unaffected. */
export function getActiveChannelQuery(value: string, caretPosition: number): ActiveTokenQuery | null {
  return getActiveTokenQuery(value, caretPosition, CHANNEL_TRIGGER, {
    before: 'space',
    denyFirst: '#',
  });
}

/** Strip characters that would break an `@Name` token out of a display name. */
export function sanitizeMentionName(name: string): string {
  return (name ?? '').replace(/[[\]()`]/g, '').replace(/\s+/g, ' ').trim();
}

/** One matched `@Name` occurrence: the target plus its range. */
export interface MentionNameHit {
  id: string;
  name: string;
  /** Offset of the `@`. */
  start: number;
  /** Offset just past the name. */
  end: number;
}

/**
 * Every `@Name` mention in the value, matched against known candidates.
 *
 * Two rules keep it from inventing targets: a name must end at a boundary, and
 * the longest name wins at any overlapping span (`@VCORE AI` never claims the
 * span owned by `@VCORE AI Butler`). Returned in document order.
 */
export function matchAllMentionNames(
  value: string,
  candidates: { id: string; name?: string | null }[],
): MentionNameHit[] {
  if (!value || !value.includes('@')) return [];

  const hits: MentionNameHit[] = [];
  for (const candidate of candidates) {
    const name = sanitizeMentionName(candidate.name ?? '');
    if (!name || !candidate.id) continue;
    const pattern = new RegExp(
      '(^|[' + BOUNDARY_SRC + '])@' + escapeRegExp(name) + '(?=$|[' + BOUNDARY_SRC + '])',
      'gi',
    );
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(value)) !== null) {
      const start = match.index + match[1].length;
      hits.push({ id: candidate.id, name, start, end: start + 1 + name.length });
      if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
    }
  }

  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: MentionNameHit[] = [];
  for (const hit of hits) {
    if (out.some((kept) => hit.start < kept.end && hit.end > kept.start)) continue;
    out.push(hit);
  }
  return out;
}
