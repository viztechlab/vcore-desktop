/**
 * Procedural customization parts for the v3 painter.
 *
 * These replace the fixed hair / top / pants / footwear of the approved base sprite
 * with the stored category selections. Every part is derived from the rendered frame
 * (semantic cell names + the head/waist/foot anchors found in that frame), so the same
 * code works for the front, back and profile views, for the body bob, and for poses
 * that redraw limbs.
 *
 * Only active when the palette carries `v3Parts.version === 1`; a legacy v3 palette
 * therefore keeps the approved fixed artwork byte for byte.
 */

import { N, type Pixel } from './pixel';
import type { AvatarPalette } from '../pixel-avatar';
import { humanLayers, headBase, overlay } from './foundation';
import { dressFeet } from './footwear';
import { hairstyleLayers } from './hairstyles';
import { topLayer } from './tops';
import { bottomLayer } from './bottoms';
import { mirror } from './motion';


type View = 'front' | 'back' | 'side';


interface Box {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
}

function boxOf(p: Pixel, test: (cell: string, x: number, y: number) => boolean, yLimit = N, yMin = 0): Box | null {
    let x0 = N;
    let x1 = -1;
    let y0 = N;
    let y1 = -1;
    for (let y = yMin; y < yLimit; y++) {
        for (let x = 0; x < N; x++) {
            const c = p.cells[y * N + x];
            if (!c || !test(c, x, y)) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    return x1 < 0 ? null : { x0, x1, y0, y1 };
}

function drawBelt(p: Pixel, pal: AvatarPalette, view: View, bottom: Pixel): void {
    if (pal.belt !== 'belt') return;
    const waist = boxOf(bottom, c => c === 'pants' || c === 'pantsShade');
    if (!waist) return;
    const y = waist.y0;
    const row = bottom.cells.slice(y * N, (y + 1) * N);
    const xs = row.flatMap((c, x) => c && c !== 'ink' ? [x] : []);
    if (!xs.length) return;
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    for (let x = x0; x <= x1; x++) {
        const i = y * N + x;
        // Coat hems, hands and cartons occlude the waistband naturally.
        if (['pants', 'pantsShade'].includes(p.cells[i] || '')) p.cells[i] = 'ink';
    }
    const buckle = view === 'side' ? x1 : Math.round((x0 + x1) / 2);
    if (view !== 'back' && p.cells[y * N + buckle] === 'ink') p.dot(buckle, y, pal.buckleColor || pal.accent);
}

/** Apply every stored part selection over the rendered frame. */
export function applyParts(p: Pixel, pal: AvatarPalette, view: View, robot: boolean, bob = 0, left = false, trouserGuide?: Pixel, profileGuide?: Pixel): void {
    if (robot) return;
    // All profile constructors use right-facing local coordinates. Normalize the
    // posed frame and its guide together, then mirror the completed parts back.
    if (view === 'side' && left) {
        const right = mirror(p);
        applyParts(right, pal, view, false, bob, false, trouserGuide ? mirror(trouserGuide) : undefined, profileGuide ? mirror(profileGuide) : undefined);
        p.cells = mirror(right).cells;
        return;
    }
    const source = p.cells.slice();
    const layers = humanLayers(p, view, bob, left);
    if (profileGuide && view === 'side' && pal.hairStyle !== 'default') {
        const anatomy = humanLayers(profileGuide, view, bob, left);
        // Restore only neck/shoulder cells hidden by the authored bob. Never
        // copy the guide's head, lower body, or replace the female silhouette.
        layers.head.cells.forEach((c, i) => {
            const y = Math.floor(i / N);
            if (!c || y < 36 + bob || y > 42 + bob) return;
            for (const key of ['body', 'top'] as const) {
                const under = anatomy[key].cells[i];
                if (under) layers[key].cells[i] = under;
            }
        });
    }
    const hairstyle = hairstyleLayers(p.palette, pal.hairStyle, view, bob, left);
    p.cells = layers.body.cells.slice();
    const guide = trouserGuide ? humanLayers(trouserGuide, view, bob, left) : layers;
    if (trouserGuide) {
        // Remove the skirt-shaped skin scaffold before installing articulated legs.
        layers.bottom.cells.forEach((c, i) => {
            if (c) p.cells[i] = guide.body.cells[i];
        });
        guide.bottom.cells.forEach((c, i) => {
            if (c) p.cells[i] = c === 'ink' ? 'ink' : 'skin';
        });
    }
    const bottom = bottomLayer(layers, guide, pal.pants, view);
    if (pal.pants === 'shorts' || pal.pants === 'skirt') {
        const legMask = guide.bottom.cells;
        const rows = legMask.flatMap((c, i) => c && c !== 'ink' ? [Math.floor(i / N)] : []);
        const hip = rows.length ? Math.min(...rows) : 49;
        legMask.forEach((c, i) => {
            const y = Math.floor(i / N);
            // A trouser crotch contour is not flesh connecting both calves.
            if (c === 'ink' && y >= hip + 5 && legMask[i - 1] && legMask[i + 1]
                && !bottom.cells[i]) p.cells[i] = null;
        });
        const bare = p.cells.slice();
        legMask.forEach((c, i) => {
            if (!c || bottom.cells[i] || bare[i] !== 'skin') return;
            const x = i % N;
            if (x > 0 && !bare[i - 1] || x < N - 1 && !bare[i + 1]) p.cells[i] = 'ink';
        });
        if (pal.pants === 'skirt') {
            const hemRows = bottom.cells.flatMap((c, i) => c ? [Math.floor(i / N)] : []);
            const hem = hemRows.length ? Math.max(...hemRows) : hip;
            // The swinging thigh is behind the skirt, not in front of its side.
            legMask.forEach((c, i) => {
                if (c && Math.floor(i / N) <= hem && !bottom.cells[i]) p.cells[i] = null;
            });
        }
    }
    if (trouserGuide && pal.pants !== 'skirt') {
        // Female shirts end at the authored skirt waist, above the male trouser
        // guide. Carry the new waistband up to that waist instead of exposing skin.
        const waist = boxOf(layers.bottom, c => c === 'pants' || c === 'pantsShade');
        const trousers = boxOf(bottom, c => c === 'pants' || c === 'pantsShade');
        if (waist && trousers && waist.y0 < trousers.y0) {
            const row = bottom.cells.slice(trousers.y0 * N, (trousers.y0 + 1) * N);
            for (let y = waist.y0; y < trousers.y0; y++) row.forEach((c, x) => {
                if (c) bottom.cells[y * N + x] = c;
            });
        }
    }
    overlay(p, bottom);
    if (pal.pants === 'shorts' || pal.pants === 'skirt') {
        // Bare shins must meet the selected family's shoes, not the shoe contour
        // hidden in the trouser guide. Bridge only columns already over a calf.
        for (let x = 0; x < N; x++) {
            const shoeTop = layers.footwear.cells.findIndex((c, i) => i % N === x && c === 'shoe');
            if (shoeTop < 0) continue;
            const topY = Math.floor(shoeTop / N);
            for (let dy = 1; dy <= 4; dy++) {
                const y = topY - dy;
                if (y < 53) break;
                const c = p.cells[y * N + x];
                if (c === 'skin' || c === 'skinShade') {
                    for (let yy = y + 1; yy < topY; yy++) {
                        const i = yy * N + x;
                        if (!p.cells[i] || p.cells[i] === 'ink') p.cells[i] = 'skin';
                    }
                    break;
                }
                if (c && c !== 'ink') break;
            }
        }
    }
    overlay(p, layers.footwear);
    if (pal.boots !== 'default') dressFeet(p, pal.boots, pal);
    overlay(p, topLayer(layers, pal, view));
    drawBelt(p, pal, view, bottom);
    const dressed = p.cells.slice();
    p.cells = hairstyle.back.cells.slice();
    dressed.forEach((c, i) => { if (c) p.cells[i] = c; });
    if (pal.hairStyle === 'default') {
        // Clear only the scalp silhouette, never a rectangular clothing region.
        const scalp = headBase(p.palette, view, bob, left);
        scalp.cells.forEach((c, i) => {
            if (c && !source[i]) p.cells[i] = null;
        });
        overlay(p, layers.head);
    } else {
        // From behind, the rear hair mass is in front of the back of the shirt.
        if (view === 'back') overlay(p, hairstyle.back);
        overlay(p, hairstyle.front);
    }
    if ((pal.bodyFamily ?? pal.gender) === 'male' && pal.hairStyle !== 'default' && view === 'front') {
        // The custom scalp has no external ear lobes. Remove the authored ear
        // remnants outside the jaw instead of leaving skin tabs beside the face.
        for (let y = 26 + bob; y <= 32 + bob; y++) {
            for (const x of [18, 19, 20, 43, 44, 45]) {
                const i = y * N + x;
                if (p.cells[i] === 'skin' || p.cells[i] === 'skinShade'
                    || p.cells[i] === 'ink' && source[i] && !['hair', 'hairShade', 'hairLight'].includes(source[i]!)) p.cells[i] = null;
            }
        }
    }
    overlay(p, layers.foreground);

}
