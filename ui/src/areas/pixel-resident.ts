/**
 * How a resident is DRAWN - the sprite pass and the nameplate overlay.
 *
 * Extracted from Mission Control Visual so the room editor's live preview and
 * the real office paint a resident with the SAME code. They used to be two
 * implementations: the preview rasterised a 7px label inside the world bitmap
 * and let CSS scale it up (which is why the name came out blurry), while the
 * office drew a real, screen-space nameplate at 11 CSS px with the kind stripe
 * and glyph. A preview that does not look like the thing it previews is worse
 * than no preview, so the shared path is the only one left.
 *
 * Canvas only: no DOM, no React, safe to call from a RAF loop.
 */

import { TILE_SIZE } from './pixel-scene';
import { sortedCopy } from '../lib/array-order';
import { getAvatarFeetOffset, type AvatarAnimator, type AvatarPalette } from '../lib/pixel-avatar';
import { drawChatBubble, type ChatterBubble } from './pixel-chatter';

/** Sprite scale for a scene tile: a 32px sprite is drawn at 64px. */
export const RESIDENT_SCALE = 2;
/** World size of one tile in scene pixels. */
export const RESIDENT_TILE = TILE_SIZE * RESIDENT_SCALE;

/**
 * How the scene sits in the viewport: pan in CSS pixels, zoom factor, and the
 * device pixel ratio. The renderer uses it twice - as a canvas transform for
 * the world pass, and to project text anchors into device pixels for the
 * overlay pass.
 */
export type SceneView = { zoom: number; panX: number; panY: number; dpr: number };

/**
 * How each resident KIND looks in the scene.
 *
 * One colour per kind, reused by every surface that has to answer "who is
 * this?" - the stripe and the glyph on the nameplate above the head, and the
 * legend in the toolbar - so the two can never disagree about what blue, violet
 * or green means. The ground stays neutral on purpose: a ring under every
 * resident made the floor of a busy room look like a traffic light.
 *   agent     - an AI Agent: it can run a task, and it has logs
 *   assistant - a Cowork assistant: it answers in chats, no runs of its own
 *   user      - a person wearing their scene avatar, moved by presence
 */
export const KIND_THEME = {
    agent: { color: '#38bdf8', label: 'AI Agent' },
    assistant: { color: '#a78bfa', label: 'Assistant' },
    user: { color: '#34d399', label: 'User' },
} as const;
export type ResidentKind = keyof typeof KIND_THEME;

/**
 * Everything the sprite and the nameplate need from a resident.
 *
 * Deliberately structural rather than Mission Control's full `AgentState`: the
 * room editor has no behaviour, presence or run behind its slots, and it must
 * not have to invent them to draw a name.
 */
export interface ResidentVisualState {
    agentId: string;
    name: string;
    /** Fallback label when `name` is blank (an agent's code, a username). */
    code?: string;
    /** Absent/legacy = an AI agent. */
    kind?: ResidentKind;
    palette: AvatarPalette;
    animator: AvatarAnimator;
    /** Tile coordinates (fractional while walking). */
    x: number;
    y: number;
    isRunning: boolean;
    showLabel: boolean;
    bubble?: ChatterBubble | null;
    /**
     * A run of this resident is PARKED on the user: a question, a permission
     * prompt, a loop check. NOT the same as `isRunning` - a parked run stopped
     * generating, so the body stands idle exactly while it is blocked on you.
     * Drawn as an amber pill and an amber plate edge, never the green one.
     */
    waiting?: boolean;
    /**
     * The TEAM CHANNEL's Leader (one per channel, picked in the room's Seats tab
     * or the team editor). Drawn as a gold crown on the nameplate - a title, not
     * a look, so it never changes the body itself.
     */
    leader?: boolean;
    /**
     * Manually seated ON THE FLOOR (Mission Control's INSERT toggle). The pose is
     * a `sit_*`, but the resident is not on furniture, so the anchor keeps the
     * body inside its own tile and the standing shadow stays visible.
     */
    manualSit?: 'up' | 'down' | 'left' | 'right' | null;
    /**
     * How far a seat pose sits BELOW the standing anchor, in tiles. Absent means
     * `WORK_SEAT_LIFT`: a desk chair is painted OVER the body, so the legs have
     * to drop behind it. A rest spot has nothing over it and passes
     * `REST_SEAT_LIFT`, which lands the body ON the sofa instead of on the rug
     * one tile below it.
     */
    seatLift?: number;
    /**
     * Extra offset for a seat pose, in world px. A seated body's LEGS stick out
     * towards the facing, so a rest spot nudges the sprite the same way to keep
     * the feet on the furniture instead of hanging past its edge. Absent = no
     * offset; a desk chair never nudges (its look is tuned and covered).
     */
    seatNudge?: { dx: number; dy: number };
}

/**
 * Seat lift of a desk chair, in tiles. The chair sprite is painted after the
 * seated body (so the backrest covers the legs), which is why the body is drawn
 * this far down.
 */
export const WORK_SEAT_LIFT = 1.25;

/**
 * Seat lift of a rest spot, in tiles. Same pose, different furniture: nothing is
 * painted over a sofa, so the work-chair lift would leave the resident sitting
 * on the floor in front of it.
 */
export const REST_SEAT_LIFT = 0.25;

/** How far a rest seat pose is nudged towards its facing, in world px. */
export const REST_SIT_NUDGE = 8;

/**
 * Nudge of a rest SIT pose, from its facing: the legs are the part that hangs
 * over the furniture, so the body follows them a few pixels that way. A lying
 * (`sleeping`) or standing (`idle`) rest pose gets nothing.
 */
export function restSeatNudge(anim: string): { dx: number; dy: number } | undefined {
    if (!anim.startsWith('sit_')) return undefined;
    switch (anim.slice(4)) {
        case 'left': return { dx: -REST_SIT_NUDGE, dy: 0 };
        case 'right': return { dx: REST_SIT_NUDGE, dy: 0 };
        case 'down': return { dx: 0, dy: REST_SIT_NUDGE };
        case 'up': return { dx: 0, dy: -REST_SIT_NUDGE };
        default: return undefined;
    }
}

/** Legacy residents carry no `kind`; they have always been AI agents. */
export function residentKind(s: Pick<ResidentVisualState, 'kind'>): ResidentKind {
    return s.kind === 'user' ? 'user' : s.kind === 'assistant' ? 'assistant' : 'agent';
}

/**
 * The tiny mark that identifies a kind at a glance, drawn in the nameplate.
 * Kept to a few strokes on purpose: at 11 CSS px a detailed icon turns to mush,
 * so the SHAPE carries the meaning and the plate's accent carries the colour.
 */
export function drawKindGlyph(
    ctx: CanvasRenderingContext2D,
    kind: ResidentKind,
    left: number,
    top: number,
    size: number,
): void {
    const color = KIND_THEME[kind].color;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1, size * 0.12);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (kind === 'agent') {
        // Robot head: antenna, two eyes.
        const headTop = top + size * 0.3;
        const headH = size * 0.62;
        ctx.strokeRect(left + size * 0.08, headTop, size * 0.84, headH);
        ctx.beginPath();
        ctx.moveTo(left + size * 0.5, headTop);
        ctx.lineTo(left + size * 0.5, top + size * 0.06);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(left + size * 0.32, headTop + headH * 0.5, size * 0.07, 0, Math.PI * 2);
        ctx.arc(left + size * 0.68, headTop + headH * 0.5, size * 0.07, 0, Math.PI * 2);
        ctx.fill();
    } else if (kind === 'assistant') {
        // Speech bubble with a tail: it exists to answer in chats.
        ctx.strokeRect(left + size * 0.06, top + size * 0.16, size * 0.88, size * 0.56);
        ctx.beginPath();
        ctx.moveTo(left + size * 0.3, top + size * 0.72);
        ctx.lineTo(left + size * 0.3, top + size * 0.96);
        ctx.lineTo(left + size * 0.54, top + size * 0.72);
        ctx.closePath();
        ctx.fill();
    } else {
        // Person: head plus shoulders.
        ctx.beginPath();
        ctx.arc(left + size * 0.5, top + size * 0.3, size * 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(left + size * 0.12, top + size * 0.94);
        ctx.quadraticCurveTo(left + size * 0.5, top + size * 0.5, left + size * 0.88, top + size * 0.94);
        ctx.stroke();
    }
    ctx.restore();
}

/**
 * The TEAM LEADER's crown on the nameplate.
 *
 * It is LUCIDE'S `Crown` - the exact icon the Residents chip draws - traced into
 * the canvas. The plate cannot render a React icon, and a hand-made peak shape
 * drifts from the list the moment either one is touched; the 24x24 design box is
 * therefore scaled onto `size` and filled with the icon's own geometry (three
 * peaks, the deep valleys, the bar underneath), so the chip and the plate always
 * read as the same crown.
 *
 * Filled, not stroked like the SVG: the plate is 15 CSS px tall, where lucide's
 * 1px outline turns to mush. The SILHOUETTE is what carries the identity.
 */
function drawLeaderGlyph(ctx: CanvasRenderingContext2D, left: number, top: number, size: number): void {
    const u = size / 24;
    const x = (v: number) => left + v * u;
    const y = (v: number) => top + v * u;
    ctx.save();
    ctx.fillStyle = '#fbbf24';
    // The crown itself: lucide's path, corner for corner (`M11.562 3.266...`).
    ctx.beginPath();
    ctx.moveTo(x(11.562), y(3.266));
    ctx.lineTo(x(15.39), y(8.87));
    ctx.lineTo(x(16.906), y(9.164));
    ctx.lineTo(x(21.183), y(5.5));
    ctx.lineTo(x(21.981), y(6.019));
    ctx.lineTo(x(19.147), y(16.265));
    ctx.lineTo(x(18.191), y(16.999));
    ctx.lineTo(x(5.81), y(16.999));
    ctx.lineTo(x(4.853), y(16.265));
    ctx.lineTo(x(2.02), y(6.02));
    ctx.lineTo(x(2.818), y(5.501));
    ctx.lineTo(x(7.094), y(9.165));
    ctx.lineTo(x(8.61), y(8.871));
    ctx.closePath();
    ctx.fill();
    // The band under it (`M5 21h14`), round ends like the stroke it replaces.
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x(5), y(20), 14 * u, 2 * u, u);
    else ctx.rect(x(5), y(20), 14 * u, 2 * u);
    ctx.fill();
    ctx.restore();
}

/**
 * The nameplate: rounded plate, kind stripe, kind glyph and the name.
 *
 * Drawn with an IDENTITY canvas transform, in DEVICE pixels, so the label is
 * real text at a constant screen size (11 CSS px) instead of a magnified
 * bitmap. Anything drawn in world space and then scaled - the old preview - is
 * exactly what made the name blurry.
 *
 * Returns the plate's top edge in device px, which is where a speech bubble
 * anchors so the two never overlap.
 */
export function drawNamePlate(
    ctx: CanvasRenderingContext2D,
    req: {
        /** Centre of the resident, in device pixels. */
        cx: number;
        /** Top of the resident's head, in device pixels. */
        headY: number;
        name: string;
        kind: ResidentKind;
        isRunning?: boolean;
        /** TEAM LEADER: a gold plate edge plus a crown after the name. */
        leader?: boolean;
        /** A parked run: the plate edges amber and the name turns amber too. */
        waiting?: boolean;
        dpr: number;
    },
): number {
    const { cx, headY, kind, dpr, leader = false, waiting = false } = req;
    const padX = Math.round(4 * dpr);
    const padY = Math.round(2 * dpr);
    const labelText = req.name || '?';
    const label = labelText.length > 12 ? labelText.substring(0, 10) + '..' : labelText;
    const fontSize = Math.round(11 * dpr);
    const boxH = fontSize + padY * 2;
    ctx.font = `600 ${fontSize}px sans-serif`;
    // A kind stripe plus a kind glyph sit left of the name: the stripe keeps the
    // colour readable when the plate is narrow, the glyph says WHICH kind even
    // for somebody who cannot tell the colours apart.
    const glyphSize = Math.round(boxH * 0.72);
    const barW = Math.max(2, Math.round(2 * dpr));
    const innerGap = Math.round(4 * dpr);
    const leaderW = leader ? glyphSize + innerGap : 0;
    const labelW = Math.ceil(ctx.measureText(label).width) + padX * 2 + barW + innerGap + glyphSize + innerGap + leaderW;
    const labelY = Math.max(Math.round(2 * dpr), headY - boxH - padY);
    const plateLeft = cx - labelW / 2;

    ctx.fillStyle = 'rgba(9, 12, 20, 0.82)';
    const r = Math.round(4 * dpr);
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(plateLeft, labelY, labelW, boxH, r);
        ctx.fill();
    } else {
        ctx.fillRect(plateLeft, labelY, labelW, boxH);
    }

    if (leader || waiting) {
        /**
         * Gold for a Leader, amber for a parked run: at a fit zoom the plate is
         * a few pixels tall, so the edge is what survives - and amber is the
         * app's "this needs you" colour (the sidebar row uses the same one).
         */
        ctx.save();
        // Waiting is a shade more orange than the Leader's gold: both are amber
        // family on purpose (that is what "attention" means in this app), and
        // the pill below plus the crown are what tell the two apart.
        ctx.strokeStyle = waiting ? '#f59e0b' : '#fbbf24';
        ctx.lineWidth = Math.max(1, Math.round(1.2 * dpr));
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(plateLeft, labelY, labelW, boxH, r);
        else ctx.rect(plateLeft, labelY, labelW, boxH);
        ctx.stroke();
        ctx.restore();
    }

    // The stripe is clipped to the plate so it cannot poke out of the rounded
    // corners.
    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(plateLeft, labelY, labelW, boxH, r);
    else ctx.rect(plateLeft, labelY, labelW, boxH);
    ctx.clip();
    ctx.fillStyle = KIND_THEME[kind].color;
    ctx.fillRect(plateLeft, labelY, barW, boxH);
    ctx.restore();

    drawKindGlyph(ctx, kind, plateLeft + barW + innerGap, labelY + (boxH - glyphSize) / 2, glyphSize);

    // WAITING outranks running for the NAME too: a parked run is still flagged
    // busy by the office poll (the run has not finished), so checking `isRunning`
    // first kept the name green - the one colour that does not mean "needs you".
    ctx.fillStyle = waiting ? '#fcd34d' : req.isRunning ? '#4ade80' : '#e2e8f5';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, plateLeft + barW + innerGap + glyphSize + innerGap, labelY + boxH / 2);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';

    if (leader) {
        /**
         * A crown AFTER the name, inside the plate: the plate's top edge is what
         * a speech bubble / busy pill anchors to, so a marker above it would be
         * covered the moment the resident is working - exactly when the title
         * matters most.
         */
        drawLeaderGlyph(ctx, plateLeft + labelW - padX - glyphSize, labelY + (boxH - glyphSize) / 2, glyphSize);
    }

    return labelY;
}

/**
 * The busy pill: three bouncing dots, drawn where the name would be.
 *
 * This is the ONLY indicator that still answers "who is working" when the names
 * are hidden - before it, the whole answer lived in the plate turning green, so
 * "Names: off" threw it away. Same treatment as the plate: identity transform,
 * device pixels, `dpr`-scaled, so it stays a constant 15 CSS px tall at any
 * zoom. Green on a dark plate on purpose: the office floor is light, and a bare
 * green mark on it disappears exactly like the green name did.
 *
 * `anchorY` is the BOTTOM of the pill (device pixels). Returns its top edge, so
 * a caller can stack something above it.
 */
export function drawBusyPill(
    ctx: CanvasRenderingContext2D,
    req: { cx: number; anchorY: number; dpr: number; now?: number },
): number {
    const { dpr } = req;
    const h = Math.max(10, Math.round(15 * dpr));
    const w = Math.max(20, Math.round(31 * dpr));
    const top = Math.round(req.anchorY) - h;
    const left = Math.round(req.cx - w / 2);
    const radius = h / 2;

    ctx.fillStyle = 'rgba(9, 12, 20, 0.88)';
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(left, top, w, h, radius);
        ctx.fill();
    } else {
        ctx.fillRect(left, top, w, h);
    }

    // A hairline of the activity colour keeps the plate from reading as a hole
    // in the scene when it happens to sit over a dark tile.
    ctx.strokeStyle = 'rgba(34, 197, 94, 0.55)';
    ctx.lineWidth = Math.max(1, Math.round(1.2 * dpr));
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(left, top, w, h, radius);
        ctx.stroke();
    } else {
        ctx.strokeRect(left, top, w, h);
    }

    // Three dots, out of phase, so the pill reads as "working" even in a still
    // frame instead of looking like a fixed ellipsis.
    const phase = ((req.now ?? 0) / 620) % 1;
    const dotR = Math.max(1.2, Math.round(2.2 * dpr));
    for (let i = 0; i < 3; i++) {
        const p = (phase + i * 0.18) % 1;
        const lift = Math.sin(p * Math.PI) * 2.4 * dpr;
        ctx.fillStyle = i === 1 ? '#22c55e' : 'rgba(74, 222, 128, 0.8)';
        ctx.beginPath();
        ctx.arc(
            Math.round(left + w / 2 + (i - 1) * 6.5 * dpr),
            Math.round(top + h / 2 - lift),
            dotR,
            0,
            Math.PI * 2,
        );
        ctx.fill();
    }

    return top;
}

/**
 * The wait pill: one amber question mark, where the busy pill sits.
 *
 * A parked run stopped generating, so the green pill is not on screen - the
 * body would read as idle exactly while it is blocked on YOU. This is the same
 * slot and the same size as the busy pill on purpose: one thing above the head,
 * and the colour says which one it is (green working, amber waiting for you).
 *
 * `anchorY` is the BOTTOM of the pill (device pixels). Returns its top edge.
 */
export function drawWaitPill(
    ctx: CanvasRenderingContext2D,
    req: { cx: number; anchorY: number; dpr: number; now?: number },
): number {
    const { dpr } = req;
    const h = Math.max(10, Math.round(15 * dpr));
    const w = Math.max(20, Math.round(31 * dpr));
    const top = Math.round(req.anchorY) - h;
    const left = Math.round(req.cx - w / 2);
    const radius = h / 2;
    // A slow breath, never a spin: a parked run is doing nothing, and motion
    // would say the opposite. 1.9s keeps it readable without nagging.
    const beat = 0.5 + 0.5 * Math.sin(((req.now ?? 0) / 1900) * Math.PI * 2);

    ctx.fillStyle = 'rgba(9, 12, 20, 0.9)';
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(left, top, w, h, radius);
        ctx.fill();
    } else {
        ctx.fillRect(left, top, w, h);
    }

    ctx.strokeStyle = `rgba(245, 158, 11, ${0.45 + 0.4 * beat})`;
    ctx.lineWidth = Math.max(1, Math.round(1.2 * dpr));
    if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(left, top, w, h, radius);
        ctx.stroke();
    } else {
        ctx.strokeRect(left, top, w, h);
    }

    ctx.save();
    ctx.fillStyle = '#fbbf24';
    ctx.globalAlpha = 0.72 + 0.28 * beat;
    ctx.font = `700 ${Math.round(11 * dpr)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', left + w / 2, top + h / 2 + Math.round(0.5 * dpr));
    ctx.restore();

    return top;
}

/**
 * Where one resident is painted, in world pixels.
 *
 * The sprite pass and the overlay pass both read this one function. Two copies
 * of the anchor math is exactly how a plate ends up floating a tile away from
 * its owner's head.
 */
export type ResidentAnchor = {
    avatarScale: number;
    isSitting: boolean;
    drawX: number;
    drawY: number;
    centerX: number;
    shadowY: number;
};

/**
 * ONE anchor for every layout. The generated office and a custom room used to
 * have two formulas - the custom one bottom-aligned the sprite and nudged it
 * sideways to suit its own chair art - and that is exactly how the two surfaces
 * drifted apart. The rule is now shared:
 *   standing  feet at the tile CENTRE (manual drive is continuous while the walk
 *             check rounds, so the centre is what keeps the body inside the tile
 *             it was allowed into);
 *   seat pose keeps the historical lift, so tuned furniture does not move.
 */
export function residentAnchor(s: ResidentVisualState, layout: 'auto' | 'custom'): ResidentAnchor {
    // Still in the signature because every call site names its layout; the math
    // no longer branches on it.
    void layout;
    const T = RESIDENT_TILE;
    const avatarScale = RESIDENT_SCALE * 0.5;
    const anim = s.animator.anim;
    /** A floor seat (INSERT) is not furniture: keep the standing vertical anchor. */
    const floorSit = !!s.manualSit;
    const isSitting = !floorSit && anim.startsWith('sit_');
    /**
     * A pose spent ON furniture. `working` is the legacy office's seated pose;
     * `sleeping` is a body lying on the sofa.
     */
    const seatPose = isSitting || anim === 'sleeping' || anim === 'working';

    // A 64px sprite is two tiles wide at T=32: centre it on the tile, half a
    // tile overhanging each side.
    const ax = s.x * T + (T / 2) - (32 * avatarScale);
    /**
     * Where the FEET go, in world pixels.
     *
     * Standing: the CENTRE of the tile. A bottom-edge anchor let the feet sit up
     * to half a tile inside the neighbouring row, because manual drive moves
     * continuously while `canStand` rounds to a whole tile. The centre stays
     * inside `round(y)` for every fractional position, so the drawing and the
     * permission always agree.
     *
     * Seat pose: the standing anchor plus `seatLift` tiles. It is furniture
     * specific on purpose (see WORK_SEAT_LIFT / REST_SEAT_LIFT): a desk chair is
     * painted over the body, a sofa has nothing over it.
     */
    const seatLift = s.seatLift ?? WORK_SEAT_LIFT;
    const ay = seatPose
        ? s.y * T + T * 0.5 - (64 * avatarScale) + T * seatLift
        : s.y * T + T * 0.5 - (64 * avatarScale);
    /** A rest sit pose leans towards the legs it is drawn with (restSeatNudge). */
    const nudge = seatPose ? s.seatNudge : undefined;

    const drawX = Math.round(ax + (nudge?.dx ?? 0));
    const drawY = Math.round(ay + (nudge?.dy ?? 0));
    const feetY = drawY + getAvatarFeetOffset(s.palette) * avatarScale;
    return {
        avatarScale,
        isSitting,
        drawX,
        drawY,
        centerX: Math.round(s.x * T + T / 2),
        // When sitting the shadow stays close under the avatar (which moved up relative to tile)
        shadowY: isSitting ? feetY + 2 : feetY + 3,
    };
}

/**
 * Back-to-front paint order: the resident nearest the bottom of the room is
 * drawn LAST, so its body covers the one standing behind it.
 *
 * This is the rule for the whole scene, not just the office: a sprite is 64px
 * tall on a 32px tile, so two residents one tile apart always overlap, and if
 * seat order decided the paint order instead, the resident BEHIND covered the
 * one in front - the office looked inside-out. Sorting is stable, so residents
 * on the same row keep their authored order.
 */
export function residentsInDepthOrder<T extends Pick<ResidentVisualState, 'y'>>(residents: T[]): T[] {
    return sortedCopy(residents, (a, b) => a.y - b.y);
}

/**
 * Sprite pass for one resident: shadow, selection glow, sprite.
 *
 * Two anchors, because the two scene layouts place a resident differently:
 *   - `custom` (the room editor's layout): the tile is a seated body, so a
 *     `sit_*` animation needs the sit offsets that line the sprite up with the
 *     chair it is drawn on top of.
 *   - `auto` (a generated room): the sprite stands ABOVE its tile, so its top is
 *     a quarter tile up from the tile's top edge and it never sits.
 * Getting these two backwards is what once put the preview's residents a tile
 * away from where the office drew them.
 */
export function drawResidentSprite(
    ctx: CanvasRenderingContext2D,
    s: ResidentVisualState,
    selectedId: string | null,
    layout: 'auto' | 'custom' = 'custom',
): void {
    const T = RESIDENT_TILE;
    const {
        avatarScale,
        isSitting,
        drawX: avatarDrawX,
        drawY: avatarDrawY,
        centerX: avatarCenterX,
        shadowY,
    } = residentAnchor(s, layout);

    // Selection glow
    if (selectedId === s.agentId) {
        ctx.save();
        ctx.shadowColor = '#ffcc00';
        ctx.shadowBlur = 12;
        ctx.fillStyle = 'rgba(255,220,0,0.2)';
        ctx.beginPath();
        ctx.ellipse(avatarCenterX, isSitting ? avatarDrawY + T * 0.75 : shadowY, T / 2, T / 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    // Shadow
    if (!isSitting) {
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.beginPath();
        ctx.ellipse(avatarCenterX, shadowY, T / 3, T / 7, 0, 0, Math.PI * 2);
        ctx.fill();
    }

    // Avatar sprite
    s.animator.draw(ctx, avatarDrawX, avatarDrawY, avatarScale);
    // The run indicator used to be a 3px dot next to the head, drawn HERE - in
    // world space, so it scaled with the zoom and turned to mush at a fit view.
    // It lives in the overlay now (`drawBusyPill`), at a constant screen size,
    // and it survives "Names: off" because it does not need the plate.
}

/**
 * Nameplate, busy pill and speech bubble of one resident, in SCREEN space.
 *
 * Drawn in its own pass AFTER the scene bitmap, so a chair, a foreground tile or
 * a neighbouring avatar can never cover them. `drawResidentOverlays` paints that
 * pass back to front, so when two plates touch, the one nearer the camera wins -
 * the same rule the bodies follow. Exactly one of the three is drawn above the
 * head: the bubble outranks the pill, and the pill is what still says "working"
 * when the plate is switched off.
 *
 * The anchor is computed in scene coordinates first (the same math as the
 * sprite passes - a sitting avatar's head is not where its tile centre is) and
 * then projected: screen = pan + world * zoom, in CSS px, times dpr for the
 * device-pixel canvas.
 */
export function drawResidentOverlay(
    ctx: CanvasRenderingContext2D,
    s: ResidentVisualState,
    layout: 'auto' | 'custom',
    showLabels: boolean,
    view: SceneView,
    now = 0,
): void {
    const anchor = residentAnchor(s, layout);
    const worldCenterX = anchor.centerX;
    // The head sits near the top of the sprite, whichever anchor placed it.
    const worldHeadY = anchor.drawY + 12 * anchor.avatarScale;

    const { zoom, dpr } = view;
    const cx = Math.round((view.panX + worldCenterX * zoom) * dpr);
    const headY = Math.round((view.panY + worldHeadY * zoom) * dpr);

    // Text is drawn with an IDENTITY transform, so the label is real text at a
    // constant screen size (11 CSS px) instead of a magnified bitmap. The bubble
    // gets `1 / dpr` as its zoom because drawChatBubble divides every size by
    // that factor - that keeps it in the same device-pixel space.
    const padY = Math.round(2 * dpr);
    let namePlateTop = headY - Math.round(3 * dpr);

    if (showLabels) {
        namePlateTop = drawNamePlate(ctx, {
            cx,
            headY,
            name: s.name || s.code || '?',
            kind: residentKind(s),
            isRunning: s.isRunning,
            leader: s.leader === true,
            waiting: s.waiting === true,
            dpr,
        });
    }

    // ONE thing above the head, in order of loudness: a speech bubble wins, then
    // the busy pill, then nothing. The bubble already says "I have something to
    // say", so the pill steps aside while one is up instead of fighting it for
    // the same pixels - which is exactly what a chatty assistant would have done.
    /**
     * A parked run OUTRANKS the chatter: the bubble is ambient, the wait pill is
     * the only thing that says "this body is blocked on YOU" - and the office
     * does not start chatter for a waiting body either (see `updateAgent`).
     */
    if (s.waiting) {
        drawWaitPill(ctx, { cx, anchorY: namePlateTop - padY, dpr, now });
    } else if (s.bubble) {
        drawChatBubble(ctx, s.bubble, { cx, anchorY: namePlateTop - padY, zoom: 1 / dpr });
    } else if (s.isRunning) {
        drawBusyPill(ctx, { cx, anchorY: namePlateTop - padY, dpr, now });
    }
}

/**
 * Every resident's plate and bubble, composited in DEPTH order.
 *
 * The plates float above the heads, so at a zoomed-out fit view two of them can
 * touch; painting back to front keeps the one nearer the camera on top, the same
 * rule the bodies follow.
 */
export function drawResidentOverlays(
    ctx: CanvasRenderingContext2D,
    residents: ResidentVisualState[],
    layout: 'auto' | 'custom',
    showLabels: boolean,
    view: SceneView,
    now = 0,
    /**
     * Which residents get a plate. Everyone in the list is already painted in
     * the scene, so an empty seat simply contributes no label.
     */
    hasPlate: (s: ResidentVisualState) => boolean = () => true,
): void {
    if (residents.length === 0) return;
    for (const resident of residentsInDepthOrder(residents)) {
        if (!hasPlate(resident)) continue;
        drawResidentOverlay(ctx, resident, layout, showLabels, view, now);
    }
}

/**
 * Put the finished 1:1 scene on screen at the current zoom and pan.
 *
 * Smoothing is enabled ONLY when the result is SMALLER than the source. That is
 * the case that needs averaging, and the one that used to turn the floor grid
 * (a 2px line per tile) into a dotted lattice: at a fit zoom of ~0.4 the line is
 * 0.8 device px, so nearest-neighbour sampling keeps it on some tiles and drops
 * it on others. At 1x and above the pixels are copied or scaled up with nearest
 * neighbour, so the pixel art stays crisp.
 */
export function blitWorld(
    ctx: CanvasRenderingContext2D,
    world: CanvasImageSource,
    sceneW: number,
    sceneH: number,
    view: SceneView,
): void {
    const { zoom, dpr, panX, panY } = view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = zoom * dpr < 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
        world,
        Math.round(panX * dpr),
        Math.round(panY * dpr),
        Math.round(sceneW * zoom * dpr),
        Math.round(sceneH * zoom * dpr),
    );
    ctx.imageSmoothingEnabled = false;
}
