/**
 * DEBUG overlay for the generated office: walk / work / stand / rest zones
 * painted over the live scene.
 *
 * It reads the SAME data the simulation reads (`walkableMask`, the slot anchors,
 * the rest zones), so what is on screen is what the pathfinder uses. The dashed
 * 2x2 box is where a 64px resident body lands on its 32px tile: a walk tile
 * whose box touches a desk or a wall is exactly the tile that makes the feet
 * step onto it.
 *
 * Canvas only, no DOM: drawn from the RAF loop in screen-space device pixels,
 * on top of the projected scene and under the nameplates.
 */

import type { SceneDescriptor } from './pixel-scene';
import { RESIDENT_TILE, type SceneView } from './pixel-resident';
import { residentWalkMask } from './pixel-office-navigation';

export const ZONE_DEBUG_COLORS = {
    walk: 'rgba(167, 139, 250, 0.34)',
    /** Hairline between walk tiles: a flat tint loses the tile boundaries. */
    walkEdge: 'rgba(216, 200, 255, 0.55)',
    work: 'rgba(56, 189, 248, 0.30)',
    stand: 'rgba(240, 198, 116, 0.26)',
    rest: 'rgba(52, 211, 153, 0.28)',
    teamWork: 'rgba(244, 114, 182, 0.30)',
} as const;

export interface ZonePoint {
    x: number;
    y: number;
    /** Which way the body faces there (work seats, rest spots). */
    facing?: 'up' | 'down' | 'left' | 'right';
}

/** Which layers to paint. Everything on by default; the room editor isolates one. */
export interface ZoneDebugOptions {
    walk?: boolean;
    work?: boolean;
    stand?: boolean;
    rest?: boolean;
    teamWork?: boolean;
    /** Painting edits authored permissions; inspection shows actual clearance. */
    authoredWalk?: boolean;
}

export function drawZoneDebug(
    ctx: CanvasRenderingContext2D,
    scene: SceneDescriptor,
    view: SceneView,
    seats: ZonePoint[],
    stands: ZonePoint[],
    rests: ZonePoint[],
    teamWork: ZonePoint[] = [],
    options: ZoneDebugOptions = {},
): void {
    const show = {
        walk: options.walk !== false,
        work: options.work !== false,
        stand: options.stand !== false,
        rest: options.rest !== false,
        teamWork: options.teamWork !== false,
    };
    const { zoom, dpr, panX, panY } = view;
    const cell = RESIDENT_TILE * zoom * dpr;
    if (cell < 5) return;

    // Same rounding as `blitWorld`, so the tiles sit exactly on the pixels.
    const left = Math.round(panX * dpr);
    const top = Math.round(panY * dpr);
    const firstCol = Math.max(0, Math.floor(-left / cell));
    const lastCol = Math.min(scene.cols - 1, Math.ceil((ctx.canvas.width - left) / cell));
    const firstRow = Math.max(0, Math.floor(-top / cell));
    const lastRow = Math.min(scene.rows - 1, Math.ceil((ctx.canvas.height - top) / cell));
    const px = (tx: number) => Math.round(left + tx * cell);
    const py = (ty: number) => Math.round(top + ty * cell);
    const size = Math.round(cell);
    const line = Math.max(1, Math.round(dpr));

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // Walk area: every tile the pathfinder treats as free.
    if (show.walk) {
        const walkMask = options.authoredWalk ? scene.walkableMask : residentWalkMask(scene);
        ctx.fillStyle = ZONE_DEBUG_COLORS.walk;
        for (let y = firstRow; y <= lastRow; y++) {
            for (let x = firstCol; x <= lastCol; x++) {
                if (walkMask[y]?.[x]) ctx.fillRect(px(x), py(y), size, size);
            }
        }
        // One hairline per tile: a flat tint reads as "this part of the room is
        // purple", the grid makes every tile a separate permission. Drawn as a
        // single path, so it stays one stroke per frame.
        if (cell / dpr >= 9) {
            ctx.strokeStyle = ZONE_DEBUG_COLORS.walkEdge;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let y = firstRow; y <= lastRow; y++) {
                for (let x = firstCol; x <= lastCol; x++) {
                    if (walkMask[y]?.[x]) ctx.rect(px(x) + 0.5, py(y) + 0.5, size - 1, size - 1);
                }
            }
            ctx.stroke();
        }
    }

    const tile = (tx: number, ty: number, fill: string, color: string, label: string | null, dash: number[] = []) => {
        if (tx < firstCol - 1 || tx > lastCol + 1 || ty < firstRow - 1 || ty > lastRow + 1) return;
        ctx.fillStyle = fill;
        ctx.fillRect(px(tx), py(ty), size, size);
        ctx.strokeStyle = color;
        ctx.lineWidth = line;
        ctx.setLineDash(dash);
        ctx.strokeRect(px(tx) + 0.5, py(ty) + 0.5, size - 1, size - 1);
        ctx.setLineDash([]);
        if (label && cell / dpr >= 18) {
            ctx.fillStyle = color;
            // Device pixels: 11 CSS px has to be scaled by dpr or the label is
            // half size on a retina screen.
            ctx.font = `700 ${Math.min(Math.round(11 * dpr), Math.round(cell * 0.34))}px ui-monospace, monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, px(tx) + size / 2, py(ty) + size * 0.26);
        }
    };

    /** Small arrow in the middle of a tile, pointing where the body faces. */
    const facingArrow = (tx: number, ty: number, facing: 'up' | 'down' | 'left' | 'right', color: string) => {
        if (tx < firstCol - 1 || tx > lastCol + 1 || ty < firstRow - 1 || ty > lastRow + 1) return;
        if (cell / dpr < 14) return;
        const angle = { up: -Math.PI / 2, right: 0, down: Math.PI / 2, left: Math.PI }[facing] ?? -Math.PI / 2;
        const r = size * 0.26;
        ctx.save();
        ctx.translate(px(tx) + size / 2, py(ty) + size * 0.62);
        ctx.rotate(angle);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(-r * 0.65, r * 0.55);
        ctx.lineTo(-r * 0.65, -r * 0.55);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    };

    // Body footprint: 64px sprite on a 32px tile, 0.25 tile up and 1.75 down.
    const footprint = (tx: number, ty: number) => {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = line;
        ctx.setLineDash([3 * dpr, 3 * dpr]);
        ctx.strokeRect(px(tx) - cell / 2, py(ty) - cell / 4, cell * 2, cell * 2);
        ctx.setLineDash([]);
    };

    if (show.work) {
        for (const seat of seats) footprint(seat.x, seat.y);
        seats.forEach((seat, i) => tile(seat.x, seat.y, ZONE_DEBUG_COLORS.work, '#38bdf8', String(i + 1)));
        for (const seat of seats) if (seat.facing) facingArrow(seat.x, seat.y, seat.facing, '#38bdf8');
    }
    if (show.stand) {
        for (const stand of stands) tile(stand.x, stand.y, ZONE_DEBUG_COLORS.stand, '#f0c674', 'S', [2 * dpr, 2 * dpr]);
    }
    if (show.rest) {
        for (const rest of rests) footprint(rest.x, rest.y);
        for (const rest of rests) tile(rest.x, rest.y, ZONE_DEBUG_COLORS.rest, '#34d399', 'R');
        for (const rest of rests) if (rest.facing) facingArrow(rest.x, rest.y, rest.facing, '#34d399');
    }
    if (show.teamWork) {
        for (const spot of teamWork) footprint(spot.x, spot.y);
        for (const spot of teamWork) tile(spot.x, spot.y, ZONE_DEBUG_COLORS.teamWork, '#f472b6', 'T');
        for (const spot of teamWork) if (spot.facing) facingArrow(spot.x, spot.y, spot.facing, '#f472b6');
    }

    ctx.restore();
}
