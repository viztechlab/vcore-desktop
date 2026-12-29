/**
 * Causal Adaptive Drip for streaming assistant text (port of OpenCode desktop
 * `session-view/src/line_reveal` + `drip.rs` to UTF-16 strings).
 *
 * Server deltas arrive in bursts (provider chunks flushed every ~64 ms by the
 * socket layer). Instead of dumping a whole burst on screen at once, a cursor
 * `shown` advances through the arrived text at a smoothed rate calculated from
 * the recent arrival rate + backlog (leaky bucket). The reveal is:
 *   - strictly causal: never past the arrived text,
 *   - strictly monotonic: text already shown never disappears,
 *   - Markdown-safe: never stops inside `**`, backticks, link syntax, or a
 *     half-written table row (until a short quiet release or the turn ends),
 *   - drained linearly over 90 ms when the turn finishes.
 *
 * No React imports here so the logic can be unit-tested directly with Node.
 */

export type DripPhase = 'streaming' | 'draining' | 'done';

export interface DripState {
  arrivedLen: number;
  shown: number;
  cursor: number;
  rate: number;
  arrRate: number;
  emaBatchDt: number;
  lastArrival: number;
  lastTick: number;
  phase: DripPhase;
  drainStart: number;
  drainFrom: number;
  shownText: string;
}

const DRAIN_SECS = 0.09;
const MAX_STREAM_DT = 0.14;
const TABLE_HOLD_MAX_SECS = 0.18;
/** Quiet pause after which an unclosed inline delimiter releases instead of stranding. */
const QUIET_RELEASE_SECS = 0.18;
const TABLE_LONG_ROW_CHARS = 280;
const INITIAL_SNAPSHOT_CHARS = 256;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** First displayable word so a fresh live stream never opens as an empty box. */
export function initialSeed(text: string): number {
  if (!text) return 0;
  let i = 0;
  while (i < text.length && /\s/.test(text[i])) i++;
  while (i < text.length && /[#\-*+>0-9.)]/.test(text[i])) i++;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  const cap = Math.min(text.length, i + 18);
  while (i < cap && !/\s/.test(text[i])) i++;
  if (i > 0 && i < text.length) {
    const code = text.charCodeAt(i - 1);
    if (code >= 0xd800 && code <= 0xdbff) i++;
  }
  return snapStreamBoundary(text, i, false);
}

/** Drop trailing incomplete bare block markers (`#`, `-`, `1.`, a lone fence line, …). */
function isBareBlockPrefix(line: string): boolean {
  const stem = line.endsWith('.') || line.endsWith(')') ? line.slice(0, -1) : line;
  return (
    line.length === 0 ||
    /^#+$/.test(line) ||
    /^`+$/.test(line) ||
    /^~+$/.test(line) ||
    line === '-' ||
    line === '*' ||
    line === '+' ||
    line === '>' ||
    line === '|' ||
    line === '---' ||
    line === '***' ||
    line === '___' ||
    (stem.length > 0 && stem.length <= 4 && /^\d+$/.test(stem)) ||
    (line.startsWith('|') && /^\|[\s|:-]*$/.test(line)) ||
    ((line.startsWith('```') || line.startsWith('~~~')) && !line.includes(' '))
  );
}

function isWordSep(ch: string): boolean {
  return /[\s.,!?;:)\]]/.test(ch);
}

function alnum(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

/**
 * Earliest offset that would leave an inline Markdown construct half-written
 * (`**bold`, `` `code ``, `![alt](url`, `[label](url`). Scans text lines outside
 * fenced code blocks; returns `limit` when everything up to `limit` is settled.
 */
function inlineSafeCut(text: string, limit: number): number {
  let cut = limit;
  let i = 0;
  let fence: { mark: string; len: number } | null = null;
  let codeLen = 0;
  let codeStart = -1;
  let bold = '';
  let boldStart = -1;
  let strikeStart = -1;
  let linkStart = -1;
  let linkIsImage = false;
  let linkExpectParen = false;
  let parenDepth = 0;

  const register = (start: number) => {
    if (start >= 0 && start < cut) cut = start;
  };
  const resetInline = () => {
    codeLen = 0;
    codeStart = -1;
    bold = '';
    boldStart = -1;
    strikeStart = -1;
    linkStart = -1;
    linkIsImage = false;
    linkExpectParen = false;
    parenDepth = 0;
  };

  while (i < limit) {
    if (i === 0 || text[i - 1] === '\n') {
      const nl = text.indexOf('\n', i);
      const lineEnd = nl === -1 ? text.length : nl;
      const lineFull = text.slice(i, lineEnd);
      const m = lineFull.match(/^[ \t>]*(`{3,}|~{3,})/);
      if (fence) {
        if (
          m &&
          lineEnd <= limit &&
          m[1][0] === fence.mark &&
          m[1].length >= fence.len &&
          lineFull.slice(m[0].length).trim() === ''
        ) {
          fence = null;
          resetInline();
          i = lineEnd + 1;
          continue;
        }
        const next = lineEnd < limit ? lineEnd + 1 : limit;
        i = next;
        continue;
      }
      if (m && (m[1][0] === '~' || !lineFull.slice(m[0].length).includes('`'))) {
        fence = { mark: m[1][0], len: m[1].length };
        resetInline();
        const next = lineEnd < limit ? lineEnd + 1 : limit;
        i = next;
        continue;
      }
    }

    const ch = text[i];

    if (ch === '\\' && i + 1 < limit) {
      i += 2;
      continue;
    }

    if (linkExpectParen) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') {
        parenDepth--;
        if (parenDepth === 0) {
          linkExpectParen = false;
          linkStart = -1;
          linkIsImage = false;
        }
      }
      i++;
      continue;
    }

    if (codeLen > 0) {
      if (ch === '`') {
        let run = 0;
        while (i + run < limit && text[i + run] === '`') run++;
        if (run === codeLen) {
          codeLen = 0;
          codeStart = -1;
        }
        i += run;
        continue;
      }
      i++;
      continue;
    }

    if (ch === '`') {
      let run = 0;
      while (i + run < limit && text[i + run] === '`') run++;
      codeLen = run;
      codeStart = i;
      i += run;
      continue;
    }

    if (ch === '!' && text[i + 1] === '[' && i + 1 < limit) {
      if (linkStart < 0) {
        linkStart = i;
        linkIsImage = true;
      }
      i += 2;
      continue;
    }

    if (ch === '[') {
      if (linkStart < 0) {
        linkStart = i;
        linkIsImage = false;
      }
      i++;
      continue;
    }

    if (ch === ']' && linkStart >= 0) {
      if (text[i + 1] === '(' && i + 1 < limit) {
        linkExpectParen = true;
        parenDepth = 1;
        i += 2;
        continue;
      }
      if (i + 1 >= limit) {
        // The `]` is the last arrived char: wait for the next chunk (it may be
        // `(` starting an image/link URL) instead of flashing literal `[text]`.
        register(linkStart);
        linkStart = -1;
        linkIsImage = false;
        i++;
        continue;
      }
      // `[label]` without `(` is ordinary text; `![alt]` without `(` is held
      // only until the quiet release when it looks like an unfinished image.
      if (linkIsImage) register(linkStart);
      linkStart = -1;
      linkIsImage = false;
      i++;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      let run = 1;
      while (i + run < limit && text[i + run] === ch) run++;
      if (run >= 2 && (ch !== '_' || !alnum(text[i - 1]) || !alnum(text[i + run]))) {
        if (ch === '~') {
          if (strikeStart >= 0) strikeStart = -1;
          else strikeStart = i;
        } else {
          const marker = ch + ch;
          if (bold === marker) {
            bold = '';
            boldStart = -1;
          } else if (!bold) {
            bold = marker;
            boldStart = i;
          }
        }
        i += run;
        continue;
      }
      i += run;
      continue;
    }

    i++;
  }

  if (codeLen > 0) register(codeStart);
  if (bold && boldStart >= 0) register(boldStart);
  if (strikeStart >= 0) register(strikeStart);
  if (linkExpectParen) register(linkStart);
  if (linkStart >= 0 && linkIsImage) register(linkStart);
  return cut;
}

function dropBareBlockPrefix(text: string, limit: number, release: boolean): number {
  let n = limit;
  for (let iter = 0; iter < 16 && n > 0; iter++) {
    let end = n;
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
    if (end === 0) return 0;
    const before = text.slice(0, end);
    if (before.trim() === '') return 0;
    const ls = before.lastIndexOf('\n') + 1;
    const last = before.slice(ls).trim();
    let drop = isBareBlockPrefix(last);
    if (!drop && !release && last.startsWith('|') && last.length < TABLE_LONG_ROW_CHARS) {
      // A partial table row must not paint until its newline (or a long pause) arrives.
      drop = true;
    }
    if (!drop) return n;
    if (ls === 0) return 0;
    n = ls - 1;
  }
  return n;
}

/**
 * Largest prefix length <= `limit` that is safe to render as Markdown while the
 * turn is still streaming. `release` lifts the inline/table holds (quiet pause
 * or turn-end drain).
 */
export function snapStreamBoundary(text: string, limit: number, release = false): number {
  let n = clamp(Math.floor(limit), 0, text.length);
  if (n > 0 && n < text.length) {
    const code = text.charCodeAt(n - 1);
    if (code >= 0xd800 && code <= 0xdbff) n -= 1;
  }
  if (n <= 0) return 0;

  // Prefer cutting at a word boundary (never mid-word when a separator is within 16 chars).
  if (n < text.length && !/\s/.test(text[n])) {
    let w = n;
    for (let k = 0; k < 16 && w > 0; k++) {
      if (isWordSep(text[w - 1])) break;
      w--;
    }
    if (w > 0 && n - w < 16) n = w;
  }

  for (let iter = 0; iter < 4; iter++) {
    const prev = n;
    n = dropBareBlockPrefix(text, n, release);
    if (n <= 0) return 0;
    if (!release) {
      const cut = inlineSafeCut(text, n);
      if (cut < n) {
        n = cut;
        if (n <= 0) return 0;
      }
    }
    if (n === prev) break;
  }
  return n;
}

/** Creates the drip state for a newly tracked streaming text part. */
export function createDripState(text: string, now: number): DripState {
  const len = text.length;
  // Rejoining a live stream (or a long first snapshot) should not replay old text.
  const start = len > INITIAL_SNAPSHOT_CHARS ? len : initialSeed(text);
  const initRate = clamp(len > 0 ? len / 0.08 : 240, 90, 420);
  return {
    arrivedLen: len,
    shown: start,
    cursor: start,
    rate: initRate,
    arrRate: initRate,
    emaBatchDt: 0.065,
    lastArrival: now,
    lastTick: now,
    phase: 'streaming',
    drainStart: 0,
    drainFrom: 0,
    shownText: text.slice(0, start),
  };
}

/** Feeds newly arrived text into the arrival-rate estimator. */
export function syncDripArrival(state: DripState, text: string, now: number): void {
  const len = text.length;
  if (len < state.arrivedLen) {
    // Replacement / retry: restart at the new snapshot, fully revealed.
    const fresh = createDripState(text, now);
    fresh.shown = len;
    fresh.cursor = len;
    fresh.shownText = text;
    fresh.arrivedLen = len;
    Object.assign(state, fresh);
    return;
  }
  if (len > state.arrivedLen) {
    const added = len - state.arrivedLen;
    const gap = clamp(now - state.lastArrival, 0.016, 0.35);
    const instRate = clamp(added / gap, 24, 2400);
    const w = 1 - Math.exp(-gap / 0.28);
    state.arrRate += (instRate - state.arrRate) * w;
    state.emaBatchDt = state.emaBatchDt * 0.65 + gap * 0.35;
    state.lastArrival = now;
    state.arrivedLen = len;
  }
}

function advanceStreaming(
  state: DripState,
  len: number,
  now: number,
  dt: number
): { arrRate: number; rate: number; cursor: number } {
  const quietThreshold = state.emaBatchDt * 1.25;
  const dtPost = clamp(now - state.lastArrival - quietThreshold, 0, dt);
  const arrRate = dtPost > 0 ? Math.max(24, state.arrRate * Math.exp(-dtPost / 0.45)) : state.arrRate;
  const backlog = len - state.cursor;
  const tau = clamp(state.emaBatchDt * 1.45, 0.075, 0.26);
  const cDes = arrRate * clamp(state.emaBatchDt * 0.65, 0.025, 0.14);
  const vTarget =
    backlog >= cDes
      ? arrRate + (backlog - cDes) / tau
      : Math.max((arrRate * backlog) / Math.max(cDes, 8), backlog / tau, 18);
  const smoothTau = vTarget > state.rate ? 0.065 : 0.14;
  const alpha = dt > 0 ? 1 - Math.exp(-dt / smoothTau) : 0;
  const rate = state.rate + (vTarget - state.rate) * alpha;
  const cursor = dt > 0 ? Math.min(len, state.cursor + rate * dt) : state.cursor;
  return { arrRate, rate, cursor };
}

/**
 * Advances one frame. Returns true when the visible prefix changed (the caller
 * should schedule a React re-render, subject to its own cadence budget).
 */
export function stepDrip(state: DripState, text: string, streaming: boolean, now: number): boolean {
  const len = text.length;

  if (streaming) {
    if (state.phase !== 'streaming') state.phase = 'streaming';
    const dt = clamp(now - state.lastTick, 0, MAX_STREAM_DT);
    state.lastTick = now;
    if (state.cursor < len) {
      const next = advanceStreaming(state, len, now, dt);
      state.arrRate = next.arrRate;
      state.rate = next.rate;
      state.cursor = next.cursor;
    }
    const target = Math.floor(state.cursor);
    const quiet = now - state.lastArrival >= Math.max(QUIET_RELEASE_SECS, TABLE_HOLD_MAX_SECS);
    const snapped = snapStreamBoundary(text, target, quiet);
    const shown = Math.max(state.shown, Math.min(snapped, len));
    if (shown !== state.shown) {
      state.shown = shown;
      state.shownText = text.slice(0, shown);
      return true;
    }
    return false;
  }

  if (state.phase === 'streaming') {
    state.phase = 'draining';
    state.drainStart = now;
    state.drainFrom = state.shown;
  }
  if (state.phase === 'draining') {
    const progress = clamp((now - state.drainStart) / DRAIN_SECS, 0, 1);
    if (progress >= 1 || state.drainFrom >= len) {
      state.shown = len;
      state.cursor = len;
      state.shownText = text;
      state.phase = 'done';
      return true;
    }
    const target = Math.floor(state.drainFrom + (len - state.drainFrom) * progress);
    const snapped = snapStreamBoundary(text, target, true);
    const shown = Math.max(state.shown, Math.min(snapped, len));
    if (shown !== state.shown) {
      state.shown = shown;
      state.shownText = text.slice(0, shown);
      return true;
    }
    return false;
  }

  state.shown = len;
  state.shownText = text;
  return false;
}
