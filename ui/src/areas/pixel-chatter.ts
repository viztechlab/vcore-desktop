/**
 * Speech bubbles for the pixel scene (Mission Control Visual).
 *
 * Two layers, deliberately separate:
 *   ambient - short, generic social lines. They never claim that work was done,
 *             so a random bubble cannot be mistaken for real agent output.
 *   event   - raised by a real run or chat transition (finished, failed, waiting
 *             for input) and painted in the outcome colour.
 *
 * Canvas only: no DOM, no React state, safe to call from inside a RAF loop.
 */

export type ChatterTone = 'ambient' | 'success' | 'warn' | 'error';
export type ChatterKind = 'agent' | 'assistant';

export interface ChatterBubble {
    text: string;
    tone: ChatterTone;
    /** Remaining display time in ms. The scene loop counts this down. */
    ms: number;
}

// --- Timings and limits ---

export const CHATTER_MS_MIN = 4200;
export const CHATTER_MS_MAX = 7500;
/** Gap between two ambient bubbles of the same resident. */
export const CHATTER_GAP_MIN = 18000;
export const CHATTER_GAP_MAX = 45000;
/** Hard cap on visible bubbles, so a full office does not turn into a wall of text. */
export const CHATTER_MAX_VISIBLE = 3;
/** Longest bubble text. Longer run summaries are cut at a word boundary. */
export const CHATTER_MAX_CHARS = 46;

// --- Lines ---

/**
 * Ambient lines stay neutral on purpose: no "done", no numbers, nothing that
 * could be read as a real result. They are flavour, not status.
 *
 * Kept broad on purpose: a resident speaks every 18-45s, so a small pool makes
 * the room repeat itself within a few minutes. Adding lines here is cheap -
 * keep them short, neutral and office-flavoured.
 */
const AGENT_LINES = [
    'Standing by.',
    'Queue is clear.',
    'Watching the logs.',
    'Nothing pending.',
    'Looks quiet in here.',
    'Good time for a coffee.',
    'Let me stretch a bit.',
    'Ready when you are.',
    'Picking up the next task.',
    'All calm on my side.',
    'Idle for now.',
    'Waiting for the next run.',
    'No jobs in the queue.',
    'Just keeping watch.',
    'Sipping coffee.',
    'Checking my desk.',
    'Everything tidy.',
    'Nothing on fire today.',
    'Back in a moment.',
    'Reading my notes.',
    'Planning the next step.',
    'Taking a short break.',
    'Logs look normal.',
    'Ready for a new run.',
    'Just thinking.',
    'Where did my pen go?',
    'Quiet shift today.',
    'Keeping the seat warm.',
    'On standby.',
    'Any task for me?',
];

const ASSISTANT_LINES = [
    'Need anything?',
    'Ask me anything.',
    'I can take a task.',
    'Reading the workspace.',
    'Waiting for a thread.',
    'Happy to help.',
    'Idle, but ready.',
    'Say the word.',
    'What are we working on?',
    'Got a question for me?',
    'I can open a chat.',
    'Ready for a new thread.',
    'Checking my notes.',
    'Just here if you need me.',
    'Send a message anytime.',
    'I can help with files.',
    'Give me a task.',
    'Standing by for a chat.',
    'No open thread right now.',
    'I have time for a quick task.',
    'Ask me about the project.',
    'Need a hand with something?',
    'I can write or review docs.',
    'Open a chat with me.',
    'My desk is free.',
    'Waiting for a mention.',
];

/**
 * Rest poses the scene supports (scene.restZones[].animType): sleeping, sit and
 * idle/standing. Each gets its own voice - a sleeping avatar should not say the
 * same thing as one that is just standing around.
 */
const SLEEP_LINES = [
    'zZZz...',
    'zZz zZz',
    'Five more minutes.',
    'Napping. Do not disturb.',
    'Dreaming of clean logs.',
    'Wake me for coffee.',
    'Zzz... still here.',
    'Shh. Sleeping.',
    'Charging up.',
    'One short nap.',
];

const SIT_LINES = [
    'Just resting my feet.',
    'Taking a seat.',
    'Feet up for a bit.',
    'Good chair, this one.',
    'Watching the room from here.',
    'Sitting this one out.',
    'Short break.',
    'Comfy corner.',
    'No rush, right?',
    'Back shortly.',
];

const STAND_LINES = [
    'Resting my legs.',
    'Standing break.',
    'Stretching my back.',
    'Leaning here for a bit.',
    'Just catching my breath.',
    'Taking a breather.',
    'Wall support duty.',
    'Stretch break.',
    'Holding this spot.',
    'Easy does it.',
];

// --- Factories ---

function randomBetween(min: number, max: number): number {
    return min + Math.random() * (max - min);
}

/** Gap before the next ambient chatter attempt of one resident. */
export function nextChatterDelay(): number {
    return randomBetween(CHATTER_GAP_MIN, CHATTER_GAP_MAX);
}

/** Resting residents are quieter than idle ones, so their gap is doubled. */
export function nextRestChatterDelay(): number {
    return randomBetween(CHATTER_GAP_MIN * 2, CHATTER_GAP_MAX * 2);
}

/** Collapse whitespace and clip to CHATTER_MAX_CHARS at a word boundary. */
function clampText(raw: string): string {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text.length <= CHATTER_MAX_CHARS) return text;
    const cut = text.slice(0, CHATTER_MAX_CHARS - 3);
    const space = cut.lastIndexOf(' ');
    const head = (space > 16 ? cut.slice(0, space) : cut).trim();
    return `${head}...`;
}

/**
 * Pick an ambient line. `avoid` (the resident's previous line) is never
 * returned, so the same bubble cannot show twice in a row on one avatar.
 */
export function ambientBubble(kind: ChatterKind, avoid?: string): ChatterBubble {
    const pool = kind === 'assistant' ? ASSISTANT_LINES : AGENT_LINES;
    return {
        text: pickLine(pool, avoid),
        tone: 'ambient',
        ms: randomBetween(CHATTER_MS_MIN, CHATTER_MS_MAX),
    };
}

/** Pick from a pool, never returning the previous line when avoid is set. */
function pickLine(pool: string[], avoid?: string): string {
    let text = pool[Math.floor(Math.random() * pool.length)];
    if (avoid && text === avoid && pool.length > 1) {
        const idx = pool.indexOf(text);
        text = pool[(idx + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length];
    }
    return text;
}

export type RestMood = 'sleep' | 'sit' | 'stand';

/** Map a rest pose to its line pool: sleeping, any sit_*, otherwise standing. */
export function restMoodFor(restAnim: string): RestMood {
    if (restAnim === 'sleeping') return 'sleep';
    if (restAnim.startsWith('sit_')) return 'sit';
    return 'stand';
}

/** Bubble for a resident that reached its rest spot. */
export function restBubble(restAnim: string, avoid?: string): ChatterBubble {
    const mood = restMoodFor(restAnim);
    const pool = mood === 'sleep' ? SLEEP_LINES : mood === 'sit' ? SIT_LINES : STAND_LINES;
    return {
        text: pickLine(pool, avoid),
        tone: 'ambient',
        // A napping avatar should not hold a bubble for long.
        ms: mood === 'sleep' ? randomBetween(3200, 5000) : randomBetween(4500, 7000),
    };
}

/**
 * Bubble for a run status transition. Returns null for statuses we do not
 * announce (a run that keeps running, or an unknown one).
 */
export function runEventBubble(status: string, summary: string | null): ChatterBubble | null {
    if (status === 'completed') {
        return {
            text: clampText(summary ? `Done: ${summary}` : 'Run finished.'),
            tone: 'success',
            ms: 7000,
        };
    }
    if (status === 'failed') {
        return { text: 'Hit an error.', tone: 'error', ms: 9000 };
    }
    if (status === 'waiting_input') {
        return { text: 'Waiting on your input.', tone: 'warn', ms: 9000 };
    }
    if (status === 'stopped') {
        return { text: 'Stopped.', tone: 'warn', ms: 5000 };
    }
    return null;
}

/** A Cowork assistant just picked up a chat. */
export function assistantBusyBubble(): ChatterBubble {
    return { text: 'In a chat right now.', tone: 'ambient', ms: 6000 };
}

/**
 * How long a bubble that quotes a ROOM CHAT message stays up, and how much of
 * the message it may carry.
 *
 * Both are larger than the ambient settings on purpose: this is somebody's
 * actual sentence, not flavour, and it deserves enough time to be read. The
 * painter already wraps to three lines and trims the rest, and the visual is not
 * the place to read a paragraph anyway.
 */
const CHAT_BUBBLE_MS = 9000;
const CHAT_BUBBLE_MAX_CHARS = 110;
/** A bubble may carry at most this many rows, explicit breaks included. */
const CHAT_BUBBLE_MAX_LINES = 3;

/**
 * A bubble quoting what a person said in the room chat of the office they are
 * standing in.
 *
 * Tone stays `ambient`: a conversation is not a run outcome, so it must not
 * wear a success/warning colour it did not earn. Returns null for an empty
 * message (an attachment-only message has no text to quote).
 */
export function chatBubble(raw: string): ChatterBubble | null {
    // Explicit line breaks are KEPT: `Shift+Enter` in the composer is how a
    // person writes a list or a two-part answer, and folding it into one
    // sentence loses the shape they typed. `wrapLines` breaks on `\n` and then
    // wraps each block on its own.
    const text = raw
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter((line) => line.length > 0)
        .slice(0, CHAT_BUBBLE_MAX_LINES)
        .join('\n');
    if (!text) return null;
    if (text.length <= CHAT_BUBBLE_MAX_CHARS) {
        return { text, tone: 'ambient', ms: CHAT_BUBBLE_MS };
    }
    const cut = text.slice(0, CHAT_BUBBLE_MAX_CHARS - 3);
    // Break at the last word OR line break, whichever the writer used last.
    const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'));
    const head = (space > CHAT_BUBBLE_MAX_CHARS * 0.5 ? cut.slice(0, space) : cut).trim();
    return { text: `${head.replace(/[ ,;:.!?-]+$/, '')}...`, tone: 'ambient', ms: CHAT_BUBBLE_MS };
}

// --- Drawing ---

/** Shared by the Working Area canvas painter and the Cinema's DOM bubble. */
export const PAPER_BUBBLE_STYLE = {
    paper: '#f5e3c1',
    ink: '#201715',
    maxWidth: 160,
} as const;

/** Slightly darker than the app's status colours: the border sits on white now. */
const TONE_COLOR: Record<ChatterTone, string> = {
    ambient: '#64748b',
    success: '#16a34a',
    warn: '#d97706',
    error: '#dc2626',
};

/** font|width|text -> wrapped lines. Bounded so it cannot grow forever. */
const wrapCache = new Map<string, string[]>();

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, font: string): string[] {
    const key = `${font}|${Math.round(maxWidth)}|${text}`;
    const cached = wrapCache.get(key);
    if (cached) return cached;

    ctx.font = font;
    const lines: string[] = [];

    // A hard break (from Shift+Enter) ends a line exactly where it was typed;
    // each block then wraps on its own width, so a short second line never gets
    // pulled up into the first one.
    for (const block of text.split('\n')) {
        let line = '';
        for (const word of block.split(' ').filter(Boolean)) {
            // A word wider than the box (a URL, a long path) breaks by
            // character, the same way the DOM bubble's `break-words` does.
            // Without it the box was sized from the word and grew past 160px.
            if (ctx.measureText(word).width > maxWidth) {
                if (line) {
                    lines.push(line);
                    line = '';
                }
                let rest = word;
                while (ctx.measureText(rest).width > maxWidth && rest.length > 1) {
                    let cut = rest.length - 1;
                    while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut -= 1;
                    lines.push(rest.slice(0, cut));
                    rest = rest.slice(cut);
                }
                line = rest;
                continue;
            }
            const next = line ? `${line} ${word}` : word;
            if (line && ctx.measureText(next).width > maxWidth) {
                lines.push(line);
                line = word;
            } else {
                line = next;
            }
        }
        if (line) lines.push(line);
    }

    if (lines.length > CHAT_BUBBLE_MAX_LINES) {
        // Fold everything past the last allowed row into it, then clip it.
        let rest = lines.slice(CHAT_BUBBLE_MAX_LINES - 1).join(' ');
        while (rest.length > 3 && ctx.measureText(`${rest}...`).width > maxWidth) {
            rest = rest.slice(0, -1);
        }
        lines.length = CHAT_BUBBLE_MAX_LINES;
        lines[CHAT_BUBBLE_MAX_LINES - 1] = `${rest.replace(/[ ,]+$/, '')}...`;
    }

    wrapCache.set(key, lines);
    if (wrapCache.size > 200) wrapCache.clear();
    return lines;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

/**
 * Draw one bubble above the resident.
 *
 * `cx` is the avatar's horizontal centre, `anchorY` the y the tail should point
 * at (the nameplate top when labels are on, otherwise just above the head).
 * Font size follows the inverse of `zoom` so the bubble keeps a constant screen
 * size, exactly like the nameplate. When there is no room above the avatar the
 * bubble moves beside the head with a sideways tail.
 */
export function drawChatBubble(
    ctx: CanvasRenderingContext2D,
    bubble: ChatterBubble,
    opts: { cx: number; anchorY: number; zoom: number },
): void {
    const zoom = Math.max(0.1, opts.zoom);
    /**
     * `zoom` is 1/dpr here (see `drawResidentOverlay`), so this is how many
     * device pixels one CSS pixel is worth. Every metric below is written in
     * CSS px and converted - the same numbers the DOM bubble in the Cinema hall
     * uses - so both bubbles measure identically at ANY display scaling. Drawing
     * them raw in device pixels is what made this one look thinner and less
     * crisp than the DOM copy.
     */
    const px = 1 / zoom;
    const fontSize = Math.max(7, Math.round(10 * px));
    /** The app's own stack: the Cinema bubble is DOM text in this font. */
    const font = `500 ${fontSize}px "Segoe UI", "Trebuchet MS", sans-serif`;
    const padX = Math.round(6 * px);
    const padY = Math.round(2 * px);
    const lineH = Math.round(12.5 * px);
    const border = Math.max(1, Math.round(px));
    const radius = Math.max(2, Math.round(4 * px));
    const shadow = Math.max(1, Math.round(2 * px));
    /**
     * The cone is the lower half of a square rotated 45 degrees - the shape the
     * Cinema bubble draws with a rotated span. Its mouth is 2 * half wide and it
     * drops exactly `half` below the body, so both slopes sit at 45 degrees and
     * the tip is a true right angle instead of a slightly pinched one.
     */
    const half = Math.max(3, Math.round(4 * px));
    const tailH = half;
    /** 160px border box minus horizontal padding and border, as in the DOM. */
    const maxContentW = Math.round((PAPER_BUBBLE_STYLE.maxWidth - 14) * px);

    ctx.save();
    // wrapLines returns cached lines without touching ctx.font, so set it here
    // before measuring the box width.
    ctx.font = font;
    const lines = wrapLines(ctx, bubble.text, maxContentW, font);
    if (lines.length === 0) {
        ctx.restore();
        return;
    }
    const textW = Math.max(...lines.map(l => ctx.measureText(l).width));
    // Border box: the DOM bubble is `border-box`, so its border sits INSIDE the
    // 160px width and inside the height. Leaving it out made this copy 2px
    // narrower and 2px shorter than the Cinema one.
    const boxW = Math.ceil(textW) + padX * 2 + border * 2;
    const boxH = lines.length * lineH + padY * 2 + border * 2;

    const canvasW = ctx.canvas.width;
    const canvasH = ctx.canvas.height;

    let x = Math.round(opts.cx - boxW / 2);
    let y = Math.round(opts.anchorY - tailH - 1 - boxH);
    let tail: 'down' | 'left' | 'right' = 'down';

    if (y < 2) {
        // No room above: sit beside the torso, below the nameplate so the two
        // texts do not collide. Tail points sideways at the avatar.
        y = Math.round(opts.anchorY + 16);
        x = Math.round(opts.cx + 22);
        tail = 'right';
        if (x + boxW > canvasW - 2) {
            x = Math.round(opts.cx - 22 - boxW);
            tail = 'left';
        }
    }

    // Keep the hard shadow inside the canvas too, not just the body.
    x = Math.max(shadow, Math.min(canvasW - boxW - shadow, x));
    y = Math.max(shadow, Math.min(canvasH - boxH - shadow, y));

    // The same paper as the Cinema bubble: cream, ink line, ink shadow, ink
    // text. Only a RUN event keeps its tone colour, so an outcome stays
    // distinguishable from somebody simply talking.
    const { paper, ink } = PAPER_BUBBLE_STYLE;
    const color = bubble.tone === 'ambient' ? ink : TONE_COLOR[bubble.tone];

    // Hard shadow first, so the body covers all but the 2px lip.
    roundedRect(ctx, x + shadow, y + shadow, boxW, boxH, radius);
    ctx.fillStyle = ink;
    ctx.fill();

    // Body and border in ONE pass, the way CSS paints a border-box: fill the
    // whole shape with the line colour, then fill the inside with paper, which
    // leaves a `border`-wide ring. A 1px STROKE cannot do this cleanly - its two
    // antialiased edges are less than a pixel apart, so at the 45 degree corner
    // the ink coverage dropped to half and the corner read as a pale notch (very
    // visible on the bottom right, where the ink shadow sits behind it). With a
    // ring the ink is solid and only the inner edge fades into the paper.
    roundedRect(ctx, x, y, boxW, boxH, radius);
    ctx.fillStyle = color;
    ctx.fill();
    roundedRect(
        ctx,
        x + border,
        y + border,
        boxW - border * 2,
        boxH - border * 2,
        Math.max(0.5, radius - border),
    );
    ctx.fillStyle = paper;
    ctx.fill();

    /**
     * Tail.
     *
     * The Cinema bubble paints its cone as a square rotated 45 degrees that
     * carries a border on two sides only, and the bubble's own border vanishes
     * underneath it. A plain triangle did not survive that: its slopes started
     * INSIDE the body, so each one ended in a blunt cut above the border and the
     * border kept poking out on both sides of the cone. So the mouth is cleared
     * along the slopes themselves (one border wider at the top on each side),
     * then the cone is filled and stroked from the border's outer edge. One
     * continuous line: border, slope, tip, slope, border.
     */
    ctx.fillStyle = paper;
    ctx.strokeStyle = color;
    ctx.lineWidth = border;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    if (tail === 'down') {
        const tipX = Math.max(x + half + border, Math.min(x + boxW - half - border, Math.round(opts.cx)));
        const baseY = y + boxH;
        ctx.beginPath();
        ctx.moveTo(tipX - half - border, baseY - border);
        ctx.lineTo(tipX + half + border, baseY - border);
        ctx.lineTo(tipX + half, baseY);
        ctx.lineTo(tipX - half, baseY);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(tipX - half, baseY);
        ctx.lineTo(tipX, baseY + tailH);
        ctx.lineTo(tipX + half, baseY);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(tipX - half, baseY);
        ctx.lineTo(tipX, baseY + tailH);
        ctx.lineTo(tipX + half, baseY);
        ctx.stroke();
    } else if (tail === 'right') {
        const tipY = Math.round(y + boxH / 2);
        const baseX = x;
        ctx.beginPath();
        ctx.moveTo(baseX + border, tipY - half - border);
        ctx.lineTo(baseX, tipY - half);
        ctx.lineTo(baseX, tipY + half);
        ctx.lineTo(baseX + border, tipY + half + border);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(baseX, tipY - half);
        ctx.lineTo(baseX - tailH, tipY);
        ctx.lineTo(baseX, tipY + half);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(baseX, tipY - half);
        ctx.lineTo(baseX - tailH, tipY);
        ctx.lineTo(baseX, tipY + half);
        ctx.stroke();
    } else {
        const tipY = Math.round(y + boxH / 2);
        const baseX = x + boxW;
        ctx.beginPath();
        ctx.moveTo(baseX - border, tipY - half - border);
        ctx.lineTo(baseX, tipY - half);
        ctx.lineTo(baseX, tipY + half);
        ctx.lineTo(baseX - border, tipY + half + border);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(baseX, tipY - half);
        ctx.lineTo(baseX + tailH, tipY);
        ctx.lineTo(baseX, tipY + half);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(baseX, tipY - half);
        ctx.lineTo(baseX + tailH, tipY);
        ctx.lineTo(baseX, tipY + half);
        ctx.stroke();
    }

    // Text
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;
    lines.forEach((line, i) => {
        ctx.fillText(line, x + boxW / 2, y + border + padY + lineH * i + lineH / 2);
    });

    ctx.restore();
}
