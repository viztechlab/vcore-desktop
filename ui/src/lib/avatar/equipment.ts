import type { AvatarPalette } from '../pixel-avatar';
import { N, Pixel } from './pixel';
import { mirror } from './motion';

export interface EquipmentPose {
    bob: number;
    lean: number;
    left: boolean;
}

/** Equipment follows the rendered eye anchors, including bob and side depth. */
export function applyEquipment(p: Pixel, pal: AvatarPalette, view: 'front' | 'back' | 'side', pose: EquipmentPose = { bob: 0, lean: 0, left: false }): void {
    if (view === 'side' && pose.left) {
        const right = mirror(p);
        applyEquipment(right, pal, view, { ...pose, lean: -pose.lean, left: false });
        p.cells = mirror(right).cells;
        return;
    }
    const source = p.cells.slice();
    const eyes: { x: number; y: number }[] = [];
    for (let i = 0; i < p.cells.length; i++) {
        if (p.cells[i] === 'eye') eyes.push({ x: i % N, y: Math.floor(i / N) });
    }
    const side = view === 'side';
    const ys = eyes.map(e => e.y);
    const xs = eyes.map(e => e.x);
    const y = ys.length ? Math.min(...ys) : (side ? 24 : 26) + pose.bob;
    const cx = xs.length ? Math.round((Math.min(...xs) + Math.max(...xs)) / 2) : (side ? 40 : 32) + pose.lean;
    const color = pal.faceAccColor || pal.outline;
    // Skull anchors are anatomical, not the min/max of the hairstyle. Afro,
    // mohawk, bald and long hair must not move hats or a seated neck accessory.
    const top = 4 + pose.bob;
    const hatColor = pal.headwearColor || pal.hairAccColor || pal.accent;
    const hatX = (side ? 29 : 32) + pose.lean;
    if (pal.headwear && pal.headwear !== 'none') {
        if (pal.headwear === 'headphones') {
            if (side) {
                // Profile shows the near earcup on the temple/ear, not the rear
                // cup from a front-facing pair stranded behind the skull.
                const earX = 30 + pose.lean, earY = 26 + pose.bob;
                p.line([[earX - 1, earY - 4], [earX - 3, top + 9], [earX - 2, top + 3], [earX + 1, top + 1], [earX + 3, top + 4], [earX + 3, earY - 4]], hatColor);
                p.shape([[earX - 3, earY - 5], [earX + 2, earY - 5], [earX + 4, earY - 2], [earX + 4, earY + 3], [earX + 1, earY + 5], [earX - 3, earY + 3]], hatColor);
                p.rect(earX - 1, earY - 2, 3, 5, 'ink');
            } else {
                // The scalp spans x=20..43 at the temples, centered on 31.5,
                // not 32. Both inner pads overlap that contour by one pixel.
                // Only the arch height follows the central crown; hair width
                // must never push an earcup away from the actual head.
                let crown = 10 + pose.bob;
                for (let yy = 0; yy < crown; yy++) {
                    for (let xx = 26; xx <= 37; xx++) {
                        const c = source[yy * N + xx + pose.lean];
                        if (c && ['hair', 'hairShade', 'hairLight'].includes(c)) crown = Math.min(crown, yy);
                    }
                }
                const arch = Math.max(0, crown - 2), earTop = 22 + pose.bob;
                const headphones = new Pixel(p.palette);
                headphones.line([[18, earTop], [18, arch + 7], [21, arch + 2], [25, arch], [31, arch]], hatColor);
                headphones.shape([[16, earTop - 1], [20, earTop - 1], [20, earTop + 8], [16, earTop + 8]], hatColor);
                for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < 32; xx++) {
                    const c = headphones.cells[yy * N + xx];
                    if (c) {
                        p.dot(xx + pose.lean, yy, c);
                        p.dot(63 - xx + pose.lean, yy, c);
                    }
                }
            }
        } else if (pal.headwear === 'party_hat') {
            p.shape([[hatX - 9, top + 6], [hatX, Math.max(0, top - 4)], [hatX + 9, top + 6]], hatColor);
            p.dot(hatX, top + 2, pal.accent);
        } else if (pal.headwear === 'bandana') {
            // A tied cloth band is not another hat crown.
            p.shape([[hatX - 15, top + 9], [hatX + 15, top + 9], [hatX + 14, top + 13], [hatX - 14, top + 13]], hatColor);
            p.shape([[hatX - 14, top + 11], [hatX - 20, top + 16], [hatX - 17, top + 18], [hatX - 12, top + 13]], hatColor);
        } else if (pal.headwear === 'cowboy_hat') {
            // Paint the crown and brim as a single silhouette after the hair
            // layer so no fringe or crown pixels leak through the hat.
            p.shape([
                [hatX - 12, top + 11], [hatX - 10, top + 1], [hatX - 3, top + 3], [hatX + 3, top + 3], [hatX + 10, top + 1], [hatX + 12, top + 11],
                [hatX + 21, top + 9], [hatX + 17, top + 13], [hatX + 17, top + 15], [hatX - 17, top + 15], [hatX - 17, top + 13], [hatX - 21, top + 9],
            ], hatColor);
            p.line([[hatX - 10, top + 9], [hatX + 10, top + 9]], 'ink');
        } else {
            const beanie = pal.headwear === 'beanie';
            p.shape([[hatX - 16, top + 12], [hatX - 15, top + 7], [hatX - 10, top + 2], [hatX - 3, top], [hatX + 6, top], [hatX + 13, top + 5], [hatX + 16, top + 12]], hatColor);
            if (beanie) {
                p.shape([[hatX - 16, top + 11], [hatX + 16, top + 11], [hatX + 16, top + 15], [hatX - 16, top + 15]], hatColor);
                for (let x = hatX - 12; x <= hatX + 12; x += 4) p.line([[x, top + 12], [x, top + 14]], pal.accent);
            } else if (pal.headwear === 'hard_hat') {
                p.shape([[hatX - 18, top + 11], [hatX + 18, top + 11], [hatX + 18, top + 14], [hatX - 18, top + 14]], hatColor);
                p.line([[hatX - 2, top + 2], [hatX - 2, top + 10]], pal.accent);
                p.line([[hatX + 2, top + 2], [hatX + 2, top + 10]], pal.accent);
            } else if (side) {
                p.shape([[hatX + 4, top + 11], [hatX + 21, top + 12], [hatX + 23, top + 14], [hatX + 7, top + 14]], hatColor);
            } else if (view === 'front') {
                p.shape([[hatX - 13, top + 11], [hatX + 13, top + 11], [hatX + 10, top + 15], [hatX - 10, top + 15]], hatColor);
            } else {
                p.rect(hatX - 3, top + 10, 6, 3, 'ink');
            }
        }
    }
    if (pal.hairAccessory === 'headband') p.line([[hatX - 13, top + 10], [hatX - 8, top + 5], [hatX + 8, top + 5], [hatX + 13, top + 10]], pal.hairAccColor);
    if (pal.hairAccessory === 'ribbon') {
        const x = hatX - 13, yy = top + 12;
        p.shape([[x - 4, yy - 3], [x, yy - 1], [x + 4, yy - 3], [x + 4, yy + 3], [x, yy + 1], [x - 4, yy + 3]], pal.hairAccColor);
    }
    const groups = side ? [cx] : [cx - 5, cx + 5];
    if (view !== 'back' && pal.faceAccessory && pal.faceAccessory !== 'none') {
        for (const x of (pal.faceAccessory === 'monocle' || pal.faceAccessory === 'eyepatch' ? groups.slice(0, 1) : groups)) {
            const w = side ? 2 : 3;
            p.line([[x - w, y - 1], [x + w, y - 1], [x + w, y + 4], [x - w, y + 4], [x - w, y - 1]], color);
            if (pal.faceAccessory === 'sunglasses' || pal.faceAccessory === 'eyepatch') p.rect(x - w + 1, y, w * 2 - 1, 4, color);
            if (pal.faceAccessory === 'goggles') p.line([[x - w - 1, y - 2], [x + w + 1, y - 2]], color);
        }
        if (!side && groups.length > 1 && pal.faceAccessory !== 'monocle' && pal.faceAccessory !== 'eyepatch') p.line([[cx - 2, y + 1], [cx + 2, y + 1]], color);
    }
    if (view !== 'back' && pal.facialHair && pal.facialHair !== 'none') {
        // Symmetric, face-fitted facial hair. Span widths come from the rendered
        // face so male/female, bob offsets and the profile all attach the beard to
        // the jaw instead of stamping a fixed blob. Only skin is recoloured, so
        // the mouth, eyes and outline keep reading underneath.
        const front = view === 'front';
        const cxFace = (front ? 32 : 40) + pose.lean;
        const mouthY = (front ? 33 : 31) + pose.bob;
        const facial = new Pixel(p.palette);
        const kind = pal.facialHair;
        const sides = front ? [-1, 1] : [1];
        const stroke = front ? 4 : 3;
        for (const dir of sides) {
            for (let dx = 2; dx < 2 + stroke; dx++) facial.dot(cxFace + dir * dx, mouthY - 2, 'hair');
            facial.dot(cxFace + dir * (1 + stroke), mouthY - 1, 'hair');
        }
        if (kind === 'beard' || kind === 'goatee') {
            const depth = kind === 'beard' ? 4 : 3;
            const half = kind === 'beard' ? 8 : 2;
            for (let dy = 1; dy <= depth; dy++) {
                const span = Math.max(1, half - Math.max(0, dy - 1));
                for (let dx = -span; dx <= span; dx++) {
                    // Leave the mouth line visible on the first beard row.
                    if (dy === 1 && Math.abs(dx) <= 1) continue;
                    facial.dot(cxFace + dx, mouthY + dy, 'hair');
                }
            }
        }
        facial.cells.forEach((c, i) => {
            if (c && ['skin', 'skinShade'].includes(source[i] || '')) p.cells[i] = c;
        });
    }
    // Replace hand skin by connectivity below the face, preserving the neck.
    if (pal.gloves === 'gloves') {
        const visited = new Set<number>();
        for (let i = 0; i < p.cells.length; i++) {
            if (visited.has(i) || p.cells[i] !== 'skin' || Math.floor(i / N) < 37) continue;
            const component: number[] = [], queue = [i];
            let touchesFace = false;
            while (queue.length) {
                const j = queue.pop()!;
                if (visited.has(j) || p.cells[j] !== 'skin') continue;
                visited.add(j); component.push(j);
                const yy = Math.floor(j / N), xx = j % N;
                if (yy < 37) touchesFace = true;
                if (xx > 0) queue.push(j - 1);
                if (xx < 63) queue.push(j + 1);
                if (yy > 0) queue.push(j - N);
                if (yy < 63) queue.push(j + N);
            }
            if (!touchesFace && component.every(j => Math.floor(j / N) < 55)) {
                for (const j of component) p.cells[j] = pal.gloveColor || '#353943';
            }
        }
    }
    if (pal.scarf === 'scarf') {
        const scarf = new Pixel(p.palette), neckY = 38 + pose.bob;
        const neckX = (side ? 31 : 32) + pose.lean;
        const scarfColor = pal.scarfColor || pal.accent;
        scarf.rect(neckX - (side ? 3 : 5), neckY, side ? 7 : 11, 3, scarfColor);
        if (view !== 'back') scarf.rect(neckX + (side ? 1 : 3), neckY + 2, 2, 5, scarfColor);
        scarf.cells.forEach((c, i) => {
            if (c && source[i] && !['hair', 'hairShade', 'hairLight', 'cardboard', 'cardboardDark'].includes(source[i]!)) p.cells[i] = c;
        });
    }
    if (pal.badge === 'badge' && view !== 'back') {
        const x = (side ? 36 : 35) + pose.lean, yy = 43 + pose.bob;
        for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
            const i = (yy + dy) * N + x + dx;
            if (['white', 'clothShade', pal.outfit, pal.shirtColor, '#faf9fc'].includes(source[i] || '')) {
                p.cells[i] = dy === 1 && dx === 1 ? '#faf9fc' : pal.buckleColor || pal.accent;
            }
        }
    }
}