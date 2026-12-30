import { sortedCopy } from '../lib/array-order';
/** Warm, architectural office. Runtime imports deliberately avoided (scene owns dispatch). */
import type { SceneDescriptor, Prop, PropType } from './pixel-scene';
import { OFFICE_ZONE_PRESETS } from './pixel-office-zones';

const WALL_TYPES = new Set(['wall_h', 'wall_v', 'wall_corner']);

/**
 * A raised horizontal wall paints its plaster face ABOVE its own footprint, so
 * the tile directly in front of it is covered by 20 world pixels of wall: a
 * resident standing there reads as embedded in the wall. Block that tile.
 *
 * Two exceptions, both from the renderer in this file. Only an EXPOSED face is
 * raised (a wall with another wall under it stays flat), and the south exterior
 * is a low cutaway sill drawn entirely inside its own row - which is exactly why
 * the row above the bottom border stays walkable.
 */
function blockRaisedWallFaces(tiles: SceneDescriptor['tiles'], walkableMask: boolean[][]): void {
    const isWall = (x: number, y: number) => WALL_TYPES.has(tiles[y]?.[x]?.type ?? '');
    for (let y = 1; y < tiles.length; y++) {
        for (let x = 0; x < tiles[y].length; x++) {
            if (tiles[y][x].type !== 'wall_h') continue;
            if (y === tiles.length - 1) continue;   // south cutaway sill
            if (isWall(x, y + 1)) continue;         // face not raised: nothing to clear
            walkableMask[y - 1][x] = false;
        }
    }
}

export function generateOfficeScene(agentCount: number): SceneDescriptor {
    const count = Math.max(1, Math.min(10, Number.isFinite(agentCount) ? Math.floor(agentCount) : 1));
    // Small studios have no empty meeting room; larger teams earn a shared
    // meeting room and, eventually, the full two-manager/eight-staff plan.
    const small = count <= 2;
    const full = count >= 7;
    const managerWidth = small ? (count === 1 ? 15 : 11) : full ? 14 : 10;
    const cols = small ? (count === 1 ? 16 : 24) : full ? 44 : 31;
    const rows = small ? 20 + count : full ? 24 + count : 21 + count + (count >= 5 ? 3 : 0);
    const dividerY = full ? 12 : 11;
    const managerCount = Math.min(2, count);
    const rooms: NonNullable<SceneDescriptor['rooms']> = [];
    const restZones: SceneDescriptor['restZones'] = [];
    const tiles: SceneDescriptor['tiles'] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ type: 'floor' })));
    const walkableMask = Array.from({ length: rows }, () => Array(cols).fill(true) as boolean[]);
    const wall = (x: number, y: number, vertical = false) => {
        tiles[y][x] = { type: vertical ? 'wall_v' : 'wall_h' }; walkableMask[y][x] = false;
    };
    for (let x = 0; x < cols; x++) { wall(x, 0); wall(x, 1); wall(x, rows - 1); wall(x, dividerY); }
    for (let y = 0; y < rows; y++) { wall(0, y, true); wall(cols - 1, y, true); }
    const door = (x: number, y: number) => { tiles[y][x] = { type: 'door' }; walkableMask[y][x] = true; };
    const topRoomCount = small ? managerCount : 3;
    for (let i = 0; i < topRoomCount; i++) {
        const left = 1 + i * managerWidth;
        const right = i === topRoomCount - 1 ? cols - 1 : (i + 1) * managerWidth;
        if (i > 0) for (let y = 0; y <= dividerY; y++) wall(left - 1, y, true);
        rooms.push({ id: i < managerCount ? `manager-${i + 1}` : 'meeting', label: i < managerCount ? `MANAGER 0${i + 1}` : 'MEETING', x: left, y: 2, width: right - left, height: dividerY - 2 });
        const center = Math.floor((left + right) / 2);
        door(center, dividerY); door(center + 1, dividerY);
    }
    const entrance = { x: Math.floor(cols / 2), y: rows - 1 };
    door(entrance.x, entrance.y); door(entrance.x + 1, entrance.y);
    const props: Prop[] = [];
    const add = (type: PropType, x: number, y: number, width = 1, height = 1, role: Prop['role'] = 'decor', facing: Prop['facing'] = 'front', solid = true) => {
        const prop: Prop = { type, x, y, width, height, role, facing };
        props.push(prop);
        if (solid) for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) walkableMask[y + dy][x + dx] = false;
        return prop;
    };
    const agentSlots: SceneDescriptor['agentSlots'] = [];
    const workstation = (x: number, y: number) => {
        add('desk', x, y, 4, 2, 'work').variant = agentSlots.length % 4;
        // Auto residents are 64px: top = deskY*32-8, centre = deskX*32+16.
        // Keep navigation anchors integer and walkable. A two-tile-deep chair
        // supports the lower torso, not the head, and its arms stay visible.
        add('chair', x + 1, y + 2, 2, 2, 'work', 'front', false);
        agentSlots.push({ id: `slot-${agentSlots.length}`, agentId: null, deskX: x + 1, deskY: y + 2, standX: x + 1, standY: y + 4 });
    };
    for (let i = 0; i < managerCount; i++) {
        const room = rooms[i];
        const x = room.x + Math.floor((room.width - 4) / 2);
        // Leave room for the full standing sprite in front of the raised wall,
        // not just its walkable tile. Feet extend below the logical anchor.
        const y = dividerY - 7;
        // Keep the working set and both visitor seats aligned in large offices.
        const workX = x + (full ? 1 : 0);
        workstation(workX, y);
        agentSlots[agentSlots.length - 1].standY = y + 3;
        // One clear tile between visitor seats and the desk, not a distant row.
        add('chair', workX, y - 2, 1, 1, 'decor', 'back');
        add('chair', workX + 3, y - 2, 1, 1, 'decor', 'back');
        add('bookshelf', room.x + room.width - 2, 2, 2, 2);
        add('plant', room.x + room.width - 1, dividerY - 4);
        if (full) {
            // A low credenza and compact conversation nook fill the left edge
            // without consuming work slots or the central door/standing aisle.
            add('desk', room.x + 1, 2, 3, 1, 'decor').variant = 0;
            add('plant', room.x, 4);
            add('sofa', room.x, y + 1, 2, 4, 'decor', 'right');
            add('coffee_table', room.x + 3, y + 3, 1, 2, 'decor');
        }
    }
    const staffCount = Math.max(0, count - managerCount);
    const staffTop = full ? rows - 16 : 15;
    for (let i = 0; i < staffCount; i++) {
        const group = full ? Math.floor(i / 4) : 0;
        const within = full ? i % 4 : i;
        workstation(3 + group * 14 + (within % 2) * (full ? 6 : 8), staffTop + Math.floor(within / 2) * 6);
    }
    if (staffCount) rooms.push({ id: 'staff', label: 'STUDIO', x: 1, y: dividerY + 2, width: full ? 27 : 18, height: rows - dividerY - 6 });
    if (!small) {
        const room = rooms.find(r => r.id === 'meeting')!;
        const x = room.x + (full ? 6 : 4);
        add('desk', x, 5, full ? 3 : 2, full ? 5 : 3, 'meeting');
        for (const y of full ? [5, 7, 9] : [5, 7]) {
            add('chair', x - 2, y, 1, 1, 'meeting', 'right');
            add('chair', x + (full ? 4 : 3), y, 1, 1, 'meeting', 'left');
        }
        add('monitor', room.x + 1, 2, 3, 2, 'meeting');
        add('whiteboard', room.x + 5, 2, full ? 5 : 3, 2, 'meeting');
    }
    if (full) {
        const top = rows - 17;
        rooms.push({ id: 'lounge', label: 'LOUNGE', x: 30, y: top, width: 12, height: 14 });
        add('sofa', 32, top + 2, 6, 2, 'lounge', 'back');
        add('sofa', 40, top + 6, 2, 6, 'lounge', 'left');
        add('chair', 31, top + 10, 2, 2, 'lounge', 'right');
        add('coffee_table', 35, top + 7, 3, 3, 'lounge');
        add('bookshelf', 40, top, 2, 4);
        restZones.push(
            { id: 'lounge-north', type: 'sofa', x: 34, y: top + 4, capacity: 3, animType: 'sit', facing: 'up' },
            { id: 'lounge-east', type: 'sofa', x: 39, y: top + 8, capacity: 3, animType: 'sit', facing: 'right' },
            { id: 'lounge-chair', type: 'sofa', x: 33, y: top + 11, capacity: 1, animType: 'sit', facing: 'left' },
        );
        // Group greenery against boundaries and beside furniture, not in aisles.
        for (const [x, y] of [[1, 14], [42, 14], [1, staffTop + 1], [30, top + 1], [42, rows - 3], [11, rows - 2]]) add('plant', x, y);
    } else {
        const x = small ? cols - 8 : 21;
        const y = small ? dividerY + 3 : 15;
        rooms.push({ id: 'lounge', label: 'LOUNGE', x, y: y - 1, width: cols - x - 2, height: small ? 6 : rows - y - 3 });
        add('sofa', x + 1, y, 4, 2, 'lounge', 'back');
        add('coffee_table', x + 2, y + 3, 2, 2, 'lounge');
        add('plant', cols - 2, y);
        restZones.push({ id: 'lounge-north', type: 'sofa', x: x + 2, y: y + 2, capacity: Math.min(count, 3), animType: 'sit', facing: 'up' });
        if (count >= 4) {
            add('chair', x + 5, y + 5, 2, 2, 'lounge', 'left');
            restZones.push({ id: 'lounge-chair', type: 'sofa', x: x + 4, y: y + 5, capacity: 1, animType: 'sit', facing: 'right' });
        }
    }
    const pantryY = rows - 4;
    const pantryWidth = small ? 3 : 5;
    add('desk', 2, pantryY + 1, pantryWidth, 2, 'pantry', 'back');
    add('coffee_machine', 2, pantryY, 2, 1, 'pantry', 'back');
    add('fridge', small ? 6 : 8, pantryY, 2, 3, 'pantry', 'back');
    rooms.push({ id: 'pantry', label: 'PANTRY', x: 1, y: pantryY - 1, width: small ? 7 : 9, height: 4 });

    // -- Hand-tuned zones (the benchmark for this layout) ---------------------
    //
    // The wall-face rule first: it follows the renderer, so it holds for every
    // capacity, including a future room the preset table does not know yet.
    // Then the tiles a tuner blocked on top of it, then the rest spots - one
    // resident each, keeping the pose and facing they were painted with. The
    // procedural restZones above stay as the fallback for a capacity with no
    // preset.
    blockRaisedWallFaces(tiles, walkableMask);
    const preset = OFFICE_ZONE_PRESETS[count];
    if (preset) {
        for (const [x, y] of preset.blocked) {
            if (walkableMask[y]?.[x] !== undefined) walkableMask[y][x] = false;
        }
        restZones.length = 0;
        preset.rest.forEach((spot, index) => restZones.push({
            // Stable, capacity-scoped id: two rooms must never share one.
            id: `rest-${count}-${index}`,
            type: 'sofa',       // the prop around the spot decides how it looks
            x: spot.x,
            y: spot.y,
            capacity: 1,
            animType: spot.animType,
            facing: spot.facing,
        }));
    }

    // -- Team work spots: the meeting room's chairs ---------------------------
    //
    // A team's leader and the members it assigned a task to sit here while that
    // task is open (see scene-studio). The rule is the ROOM, not a second table:
    // a rest spot painted INSIDE the meeting room is a meeting chair, so it
    // becomes a team work spot, while the lounge and the manager nooks stay
    // rest. A small studio has no meeting room, so it has no team work spot and
    // a team task simply falls back to the assigned desks.
    const teamWorkZones: SceneDescriptor['teamWorkZones'] = [];
    const meeting = rooms.find(r => r.id === 'meeting');
    if (meeting) {
        const inside = (x: number, y: number) =>
            x >= meeting.x && x < meeting.x + meeting.width
            && y >= meeting.y && y < meeting.y + meeting.height;
        const kept: SceneDescriptor['restZones'] = [];
        for (const zone of restZones) {
            if (!inside(zone.x, zone.y)) { kept.push(zone); continue; }
            teamWorkZones.push({
                id: `team-${count}-${teamWorkZones.length}`,
                x: zone.x,
                y: zone.y,
                facing: (zone.facing ?? 'down') as 'up' | 'down' | 'left' | 'right',
                animType: zone.animType ?? 'sit',
            });
        }
        restZones.length = 0;
        restZones.push(...kept);
    }

    return { cols, rows, tiles, props, agentSlots, walkableMask, restZones, teamWorkZones, rooms, entrance,
        bgColor: '#292c3b', floorColor: '#657f8c', wallColor: '#f5e3c1', designVersion: 'warm-office-v1',
    };
}

const C = { ink: '#303542', oak: '#cd9553', oakLight: '#f1c783', oakDark: '#916139', cream: '#f5e3c1', trim: '#b78e67', teal: '#478d91', tealLight: '#78b8b3' };

/** Fill one scene-unit rectangle, integer-snapped like every other sprite. */
function paintRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

/** Ink-outlined block every furniture sprite is built from. */
function paintBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, light = C.cream): void {
    paintRect(ctx, x + 2, y + 3, w, h, '#26313b35');
    paintRect(ctx, x, y, w, h, C.ink);
    paintRect(ctx, x + 1, y + 1, w - 2, h - 2, color);
    paintRect(ctx, x + 2, y + 1, w - 4, 1, light);
    paintRect(ctx, x + 1, y + h - 3, w - 2, 2, '#00000020');
}

/**
 * The office chair of one work slot, in scene units.
 *
 * Exported because the resident pass paints it AGAIN after the seated body: a
 * chair drawn underneath shows only its casters, so the avatar reads as
 * standing beside the desk instead of sitting at it. Empty desks keep the copy
 * the scene pass paints.
 *
 * `scale` is world pixels per scene unit: the scene pass draws into a context
 * that is already scaled, the resident pass draws 1:1 in world pixels.
 */
export function renderWorkChair(ctx: CanvasRenderingContext2D, p: Prop, scale = 1): void {
    if (scale !== 1) {
        ctx.save();
        ctx.scale(scale, scale);
        ctx.imageSmoothingEnabled = false;
    }
    const x = p.x * 16, y = p.y * 16;
    // Resident centre is x+8 in scene units (x+16 at runtime scale 2). Sprite
    // torso lands at y+16..21; keep the arms on both sides and the casters
    // below its feet visible even though this pass runs last.
    const cx = x + 8;
    paintRect(ctx, cx - 1, y + 22, 2, 8, C.ink);
    paintRect(ctx, cx - 12, y + 29, 24, 2, C.ink);
    for (const dx of [-12, -2, 9]) paintRect(ctx, cx + dx, y + 30, 3, 3, '#303542');
    paintBox(ctx, cx - 10, y + 10, 20, 13, '#697687', '#a9b9c8');
    paintBox(ctx, cx - 10, y + 19, 20, 6, '#526574', '#9aadb8');
    for (const dx of [-13, 9]) {
        paintRect(ctx, cx + dx + 1, y + 12, 2, 12, C.ink);
        paintBox(ctx, cx + dx, y + 12, 4, 8, '#8395a3', '#c4d0ce');
    }
    if (scale !== 1) ctx.restore();
}

const hexColor = (value?: string) => (value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined);

/** Integer-pixel sprites, drawn in local 16px tile coordinates. No image assets. */
export function renderOfficeScene(ctx: CanvasRenderingContext2D, scene: SceneDescriptor, offsetX = 0, offsetY = 0, scale = 2, frame = 0, highlight?: string): void {
    ctx.save(); ctx.translate(offsetX, offsetY); ctx.scale(scale, scale); ctx.imageSmoothingEnabled = false;
    const R = (x: number, y: number, w: number, h: number, color: string) => paintRect(ctx, x, y, w, h, color);
    const box = (x: number, y: number, w: number, h: number, color: string, light = C.cream) => paintBox(ctx, x, y, w, h, color, light);
    const wood = (x: number, y: number, w: number, h: number) => {
        box(x, y, w, h, C.oak, C.oakLight);
        for (let yy = y + 4; yy < y + h - 2; yy += 5) {
            R(x + 3, yy, w - 6, 1, '#ad774843');
            for (let xx = x + 5 + (yy % 7); xx < x + w - 4; xx += 13) R(xx, yy + 2, 4, 1, '#ffe0a52b');
        }
    };
    const tick = Math.abs(Math.floor(frame)) % 4;
    const screen = (x: number, y: number, w: number, h: number, meeting = false) => {
        const phase = (tick + Math.floor(x / 16)) % 4;
        R(x + w / 2 - 2, y + h, 4, 3, C.ink); R(x + w / 2 - 5, y + h + 3, 10, 1, C.ink);
        box(x, y, w, h, '#5b748e', '#aebac6');
        const sx = x + 3, sy = y + 3, sw = w - 6, sh = h - 6;
        R(sx, sy, sw, sh, '#233f58');
        if (meeting) {
            // A live presentation: changing chart bars and slide-progress dots.
            R(sx + 2, sy + 2, sw - 4, 2, '#c9e5e7');
            for (let bar = 0; bar < 4; bar++) {
                const bh = 3 + (bar * 3 + phase * 2) % Math.max(4, sh - 8);
                R(sx + 3 + bar * Math.floor((sw - 5) / 4), sy + sh - bh - 3, 4, bh, ['#70b4c7', '#cfb76f', '#83be9a', '#ad9bc6'][bar]);
            }
            for (let dot = 0; dot < 4; dot++) R(sx + sw - 12 + dot * 3, sy + sh - 2, 2, 1, dot === phase ? '#f2df9d' : '#6a889c');
        } else {
            R(sx, sy, 4, sh, '#31546a');
            for (let row = 0; row < 3; row++) {
                const lineY = sy + 2 + row * 3;
                if (lineY + 1 < sy + sh) R(sx + 6, lineY, Math.min(sw - 8, 5 + (row + phase) % 4 * 2), 1, row === phase % 3 ? '#c4e9b5' : '#79b5cf');
            }
            R(sx + 6 + phase * 2, sy + sh - 2, 2, 1, '#f2d48b');
        }
        R(x + w - 3, y + h - 2, 1, 1, tick % 2 ? '#a3d9ad' : '#79ad91');
    };
    const flowers = (x: number, y: number, variant: number) => {
        // One-tile ceramic vase. Keep the foliage below the flower heads.
        const [petal, light] = [
            ['#cd5965', '#ffb4a1'], ['#8967a1', '#e3bcf3'], ['#db8a3b', '#fff0ac'],
        ][variant % 3];
        R(x + 4, y + 14, 10, 2, '#30243754');
        R(x + 7, y + 3, 1, 8, '#335957');
        R(x + 4, y + 6, 2, 2, '#42766b');
        R(x + 5, y + 8, 6, 2, '#335957');
        R(x + 10, y + 6, 3, 2, '#498979');
        R(x + 11, y + 6, 2, 1, '#a4c5a5');
        for (const [dx, dy] of [[3, 5], [7, 2], [11, 4]]) {
            R(x + dx - 1, y + dy - 2, 3, 5, petal);
            R(x + dx - 2, y + dy - 1, 5, 3, petal);
            R(x + dx - 1, y + dy - 1, 3, 1, light);
            R(x + dx, y + dy, 1, 1, '#fff3b8');
        }
        R(x + 3, y + 9, 10, 3, C.ink);
        R(x + 4, y + 11, 8, 4, C.ink);
        R(x + 5, y + 15, 6, 1, C.ink);
        R(x + 4, y + 10, 8, 1, '#fff2d9');
        R(x + 5, y + 11, 6, 3, '#d3af95');
        R(x + 5, y + 11, 4, 3, '#fff4da');
        R(x + 6, y + 14, 4, 1, '#bd8c69');
    };
    const themeKey = scene.studio?.theme ?? 'harbor';
    const paintSkyBackdrop = (w: number, h: number) => {
        const sky = {
            harbor: ['#5fa9e0', '#89c7f2', '#bce2fa', '#ffffff', '#dceefa', '#7498b5', '#527494'],
            grove: ['#64b8c8', '#98d8d6', '#cceee5', '#ffffff', '#e2f4ee', '#598d71', '#3f6e57'],
            dusk: ['#5e4d82', '#b8687c', '#f2a279', '#ffe1ba', '#f7be9c', '#573c5e', '#3e2948'],
            midnight: ['#131b36', '#1e2c54', '#2c4170', '#c7d8ff', '#8ea8de', '#182447', '#0f1730'],
        }[themeKey];
        const band1 = Math.max(16, Math.floor(h * 0.38));
        const band2 = Math.max(16, Math.floor(h * 0.34));
        R(0, 0, w, band1, sky[0]);
        R(0, band1, w, band2, sky[1]);
        R(0, band1 + band2, w, Math.max(0, h - band1 - band2), sky[2]);
        if (themeKey === 'midnight') {
            for (let sx = 8; sx < w; sx += 23) {
                for (let sy = 6; sy < Math.min(h, 96); sy += 19) {
                    if ((sx * 7 + sy * 13) % 5 === 0) {
                        R(sx, sy, 2, 2, (sx + sy + tick) % 3 === 0 ? '#fff5cc' : '#b8d0ff');
                    }
                }
            }
            R(w - 58, 12, 12, 12, '#fff2c2');
            R(w - 54, 10, 10, 10, sky[0]);
        } else {
            // Fluffy drifting pixel clouds across the sky backdrop.
            const drift = tick * 2;
            for (let cx = -16; cx < w + 48; cx += 92) {
                const bx = cx + drift;
                const by = 10 + ((Math.abs(cx) * 3) % 24);
                R(bx + 8, by, 28, 12, sky[3]);
                R(bx, by + 6, 46, 10, sky[3]);
                R(bx + 14, by - 4, 18, 6, sky[3]);
                R(bx + 2, by + 13, 42, 3, sky[4]);
            }
        }
        // Subtle distant skyline / treetop horizon peeking along the sides and bottom.
        for (let hx = 0; hx < w; hx += 18) {
            const bh = 12 + ((hx * 11) % 22);
            R(hx, h - bh, 17, bh, sky[5]);
            R(hx + 2, h - Math.floor(bh * 0.7), 13, Math.floor(bh * 0.7), sky[6]);
            if (themeKey === 'midnight' && bh > 18) {
                R(hx + 4, h - bh + 4, 2, 2, '#ffe194');
                R(hx + 10, h - bh + 8, 2, 2, '#ffe194');
            }
        }
    };
    const isRooftop = scene.environment === 'rooftop';
    const isOpenAir = scene.environment === 'open';
    if (isRooftop) {
        paintSkyBackdrop(scene.cols * 16, scene.rows * 16);
    } else {
        R(0, 0, scene.cols * 16, scene.rows * 16, scene.bgColor);
    }
    const palette = {
        harbor: ['#688798', '#a99d91', '#ffdb96', '#9ad9ed', '#5787aa', '#385475', '#316579'],
        grove: ['#628578', '#a39f82', '#ffdf94', '#c5eab6', '#70a789', '#365b58', '#376454'],
        dusk: ['#886f86', '#ba9381', '#ffc47a', '#f59991', '#b16583', '#634566', '#824362'],
        midnight: ['#425672', '#69637a', '#79ead7', '#42477b', '#32365e', '#1f2446', '#274863'],
    }[themeKey];
    const accent = scene.studio?.accent;
    if (palette && accent && accent !== 'original') palette[6] = { teal: '#276a6d', clay: '#934d42', navy: '#303b64' }[accent] ?? palette[6];
    const atrium = scene.rooms?.find(room => room.id === 'atrium');
    const garden = scene.rooms?.find(room => room.id === 'garden');
    // Fine tile grout, warm grey executive carpet, slate-blue staff floor.
    const executiveBottom = Math.max(0, ...(scene.rooms ?? []).filter(room => room.id.startsWith('manager') || room.id === 'meeting').map(room => room.y + room.height));
    const floorYStart = isOpenAir ? 0 : 1;
    const floorYEnd = isOpenAir ? scene.rows : scene.rows - 1;
    const floorXStart = isOpenAir ? 0 : 1;
    const floorXEnd = isOpenAir ? scene.cols : scene.cols - 1;
    for (let y = floorYStart; y < floorYEnd; y++) for (let x = floorXStart; x < floorXEnd; x++) {
        if (scene.tiles[y]?.[x]?.type === 'empty') continue;
        const warm = scene.studio?.finish === 'oak' || (scene.studio?.finish !== 'carpet' && y < executiveBottom + 4); const hash = (x * 13 + y * 7) % 5;
        if (isOpenAir) {
            const px = x * 16, py = y * 16;
            const greens = ['#4f8454', '#589059', '#47794d', '#548b58', '#4c8051'];
            R(px, py, 16, 16, greens[hash]);
            R(px + 2 + hash, py + 4, 1, 3, '#6fb069');
            continue;
        }
        if (scene.studio && palette) {
            const deck = garden && y >= garden.y;
            const px = x * 16, py = y * 16;
            R(px, py, 16, 16, deck ? '#ac7753' : palette[warm ? 1 : 0]);
            R(px, py, 16, 16, ['#ffffff06', '#1f193411', '#ffffff0c', '#ffffff00', '#19173408'][hash]);
            if (deck || warm) {
                for (let i = 0; i < 16; i += 8) {
                    R(px, py + i, 16, 1, '#241e3838');
                    R(px, py + i + 1, 16, 1, '#fff3b433');
                    if ((x + y + i) % 3 === 0) R(px, py + i, 1, 8, '#2917253d');
                    R(px + hash, py + i + 4, 9, 1, '#ffe8ca1c');
                }
            } else {
                R(px, py, 16, 1, '#ffffff18');
                R(px, py, 1, 16, '#14153120');
                for (let i = 2; i < 16; i += 4) R(px + 2, py + i, 12, 1, '#1013290a');
            }
            continue;
        }
        R(x * 16, y * 16, 16, 16, warm ? ['#a79d91', '#a49a8e', '#ada297', '#a69c91', '#aa9f93'][hash] : ['#68818d', '#647e8b', '#6c8590', '#67808d', '#69838f'][hash]);
        R(x * 16, y * 16, 16, 1, warm ? '#c3b6a2' : '#8397a0'); R(x * 16, y * 16, 1, 16, warm ? '#b9ac9b' : '#778e99');
        R(x * 16 + 3, y * 16 + 8, 2, 1, '#ffffff09'); R(x * 16 + 11, y * 16 + 4, 1, 2, '#172c3910');
    }
    for (const zone of scene.zones ?? []) {
        const minX = isOpenAir ? 0 : 1;
        const minY = isOpenAir ? 0 : isRooftop ? 3 : 2;
        const maxX = isOpenAir ? scene.cols : scene.cols - 1;
        const maxY = isOpenAir ? scene.rows : scene.rows - 1;
        const x0 = Math.max(minX, Math.floor(zone.x));
        const y0 = Math.max(minY, Math.floor(zone.y));
        const x1 = Math.min(maxX, Math.floor(zone.x + zone.width));
        const y1 = Math.min(maxY, Math.floor(zone.y + zone.height));
        if (x1 <= x0 || y1 <= y0) continue;
        const zx = x0 * 16, zy = y0 * 16, zw = (x1 - x0) * 16, zh = (y1 - y0) * 16;
        const custom = hexColor(zone.color);
        if (zone.surface === 'sky') {
            ctx.save();
            ctx.beginPath();
            ctx.rect(zx, zy, zw, zh);
            ctx.clip();
            paintSkyBackdrop(scene.cols * 16, scene.rows * 16);
            ctx.restore();
            continue;
        }
        if (zone.surface === 'rug') {
            box(zx, zy, zw, zh, custom ?? palette?.[6] ?? '#638c85', '#e5c78d');
            for (const inset of [3, 9]) {
                if (zw <= inset * 2 + 4 || zh <= inset * 2 + 4) continue;
                R(zx + inset, zy + inset, zw - inset * 2, 2, '#e0c38e');
                R(zx + inset, zy + zh - inset - 2, zw - inset * 2, 2, '#e0c38e');
                R(zx + inset, zy + inset, 2, zh - inset * 2, '#e0c38e');
                R(zx + zw - inset - 2, zy + inset, 2, zh - inset * 2, '#e0c38e');
            }
            for (let yy = zy + 14; yy < zy + zh - 12; yy += 4) {
                for (let xx = zx + 14; xx < zx + zw - 12; xx += 4) R(xx + yy % 3, yy, 1, 1, '#c6d2ac26');
            }
            continue;
        }
        if (zone.surface === 'water') {
            box(zx, zy, zw, zh, '#7f858d', '#aeb3b8');
            R(zx + 2, zy + 2, zw - 4, zh - 4, '#184454');
            R(zx + 3, zy + 4, zw - 6, Math.max(1, zh - 7), '#2d717d');
            // Deterministic 2D hash scatter avoids diagonal banding on wide ponds.
            for (let ty = y0; ty < y1; ty++) {
                for (let tx = x0; tx < x1; tx++) {
                    const h2 = ((tx * 374761393 + ty * 668265263) >>> 0) % 100;
                    const px = tx * 16 + 2 + (h2 % 7);
                    const py = ty * 16 + 3 + ((h2 * 3) % 7);
                    if (px + 6 >= zx + zw - 3 || py + 4 >= zy + zh - 3) continue;
                    if (h2 < 24) {
                        R(px + (tick % 2), py, 5, 1, '#99eee899');
                    } else if (h2 >= 86 && zw >= 40 && zh >= 40) {
                        R(px - 2, py - 1, 7, 5, '#365f43');
                        R(px - 1, py - 2, 5, 4, '#90c36c');
                        if (h2 >= 94) R(px, py - 3, 3, 2, '#ffd9d5');
                    }
                }
            }
            if (zw >= 48 && zh >= 48) {
                const fishCount = zw >= 160 ? 4 : 2;
                for (let fi = 0; fi < fishCount; fi++) {
                    const dir = fi % 2 === 0 ? -1 : 1;
                    const bandX = zx + Math.floor(((fi + 0.5) * zw) / fishCount);
                    const bandY = zy + Math.floor(((fi % 2 === 0 ? 0.35 : 0.65) * zh));
                    const fx = bandX + dir * (4 + tick * 2) - 5;
                    const fy = bandY + (fi % 2 === 0 ? -2 : 2);
                    R(fx, fy, 11, 4, '#ff9753');
                    R(fx + 3, fy, 4, 4, '#fff2cb');
                    R(fx + (dir > 0 ? -3 : 11), fy - 1, 3, 6, '#fa653d');
                }
            }
            continue;
        }
        if (zone.surface === 'pool') {
            // Architectural swimming pool: travertine coping, recessed 3D walls,
            // mosaic water tiles, 4-phase caustics, and stainless ladder.
            box(zx, zy, zw, zh, '#d6cbb8', '#f2eadb');
            R(zx + 2, zy + 2, zw - 4, zh - 4, '#b8ab96');
            const px = zx + 5, py = zy + 5, pw = Math.max(4, zw - 10), ph = Math.max(4, zh - 10);
            R(px, py, pw, ph, '#2ea8ca');
            R(px, py, pw, Math.min(5, ph), '#195e7a');
            R(px, py, Math.min(3, pw), ph, '#207796');
            R(px + 3, py + 5, Math.max(0, pw - 4), Math.max(0, ph - 6), '#38bcdd');
            for (let gx = px + 8; gx < px + pw - 2; gx += 8) R(gx, py + 5, 1, Math.max(0, ph - 6), '#1d83a344');
            for (let gy = py + 11; gy < py + ph - 2; gy += 8) R(px + 3, gy, Math.max(0, pw - 4), 1, '#1d83a344');
            if (pw >= 96 && ph >= 48) {
                if (pw >= ph) {
                    const midY = py + Math.floor(ph / 2);
                    R(px + 8, midY, pw - 16, 2, '#155873');
                    for (let lx = px + 10; lx < px + pw - 10; lx += 8) R(lx, midY, 4, 2, '#e8f7fa');
                } else {
                    const midX = px + Math.floor(pw / 2);
                    R(midX, py + 8, 2, ph - 16, '#155873');
                    for (let ly = py + 10; ly < py + ph - 10; ly += 8) R(midX, ly, 2, 4, '#e8f7fa');
                }
            }
            for (let gy = py + 7; gy < py + ph - 5; gy += 12) {
                for (let gx = px + 6; gx < px + pw - 8; gx += 16) {
                    const shift = ((gx + gy) / 4 + tick * 2) % 6;
                    R(gx + shift, gy + (tick % 2), 5, 1, '#b4f4ff77');
                    R(gx + shift + 2, gy + 3 - (tick % 2), 3, 1, '#ffffff4d');
                }
            }
            if (pw >= 32 && ph >= 24) {
                const lx = px + pw - 12, ly = py - 2;
                R(lx, ly, 2, 12, '#5a6b7a'); R(lx + 7, ly, 2, 12, '#5a6b7a');
                R(lx, ly, 1, 11, '#e6eef2'); R(lx + 7, ly, 1, 11, '#e6eef2');
                for (let ry = ly + 4; ry <= ly + 10; ry += 3) R(lx + 1, ry, 7, 1, '#e6eef2');
            }
            continue;
        }
        for (let ty = y0; ty < y1; ty++) {
            for (let tx = x0; tx < x1; tx++) {
                const px = tx * 16, py = ty * 16;
                const hash = (tx * 13 + ty * 7) % 5;
                if (zone.surface === 'office') {
                    R(px, py, 16, 16, custom ?? palette?.[0] ?? '#688798');
                    R(px, py, 16, 1, '#8397a0'); R(px, py, 1, 16, '#778e99');
                } else if (zone.surface === 'oak' || zone.surface === 'deck') {
                    const base = custom ?? (zone.surface === 'deck' ? '#ac7753' : '#b6895a');
                    R(px, py, 16, 16, base);
                    R(px, py, 16, 16, ['#ffffff06', '#1f193411', '#ffffff0c', '#ffffff00', '#19173408'][hash]);
                    for (let i = 0; i < 16; i += 8) {
                        R(px, py + i, 16, 1, '#241e3838');
                        R(px, py + i + 1, 16, 1, '#fff3b433');
                        if ((tx + ty + i) % 3 === 0) R(px, py + i, 1, 8, '#2917253d');
                        R(px + hash, py + i + 4, 9, 1, '#ffe8ca1c');
                    }
                } else if (zone.surface === 'carpet') {
                    R(px, py, 16, 16, custom ?? palette?.[0] ?? '#688798');
                    R(px, py, 16, 1, '#ffffff18');
                    R(px, py, 1, 16, '#14153120');
                    for (let i = 2; i < 16; i += 4) R(px + 2, py + i, 12, 1, '#1013290a');
                } else if (zone.surface === 'tile') {
                    R(px, py, 16, 16, custom ?? '#d7d3c8');
                    R(px, py, 8, 8, '#ccc7ba'); R(px + 8, py + 8, 8, 8, '#ccc7ba');
                    R(px, py, 16, 1, '#9fa2a855'); R(px, py, 1, 16, '#9fa2a855');
                    R(px, py + 8, 16, 1, '#9fa2a833'); R(px + 8, py, 1, 16, '#9fa2a833');
                } else if (zone.surface === 'stone') {
                    const tones = ['#8f949a', '#9a9fa5', '#858a90', '#92979d', '#8a8f95'];
                    R(px, py, 16, 16, custom ?? tones[hash]);
                    R(px, py, 16, 1, '#b6bbc2'); R(px, py + 15, 16, 1, '#585e66');
                    R(px + (ty % 2 ? 7 : 3), py, 1, 8, '#585e66');
                    R(px + (ty % 2 ? 2 : 11), py + 8, 1, 8, '#585e66');
                    R(px, py + 8, 16, 1, '#686e77');
                } else if (zone.surface === 'grass') {
                    const greens = ['#4f8454', '#589059', '#47794d', '#548b58', '#4c8051'];
                    R(px, py, 16, 16, custom ?? greens[hash]);
                    R(px + 2 + hash, py + 4, 1, 3, '#6fb069');
                    R(px + 3 + hash, py + 5, 1, 2, '#3a6641');
                    R(px + 10 - hash, py + 11, 1, 3, '#78ba6e');
                    if ((tx * 7 + ty * 13) % 11 === 0) {
                        R(px + 6, py + 7, 2, 2, (tx + ty) % 2 ? '#ffe58f' : '#ffd1dc');
                    }
                } else if (zone.surface === 'sand') {
                    const sands = ['#dfc68f', '#d7bd84', '#e3cb96', '#d3b77d', '#dcc28a'];
                    R(px, py, 16, 16, custom ?? sands[hash]);
                    R(px + 2, py + 4 + (hash % 3), 6, 1, '#fff0c455');
                    R(px + 7, py + 11, 5, 1, '#ab8d5444');
                } else if (zone.surface === 'tatami') {
                    // Authentic woven tatami mats with dark green cloth borders (heri).
                    const alt = (Math.floor(tx / 2) + ty) % 2 === 0;
                    R(px, py, 16, 16, custom ?? (alt ? '#c9c58d' : '#bfba82'));
                    for (let i = 2; i < 16; i += 3) R(px + 1, py + i, 14, 1, '#9b965f33');
                    R(px, py, 16, 1, '#3b4a3e');
                    R(px, py + 15, 16, 1, '#3b4a3e');
                    if (tx % 2 === 0) R(px, py, 1, 16, '#3b4a3e');
                    if (tx % 2 === 1) R(px + 15, py, 1, 16, '#3b4a3e');
                } else if (zone.surface === 'marble') {
                    const tones = ['#e8e6e0', '#e0ddd6', '#eceae4', '#dcd9d1', '#e4e1da'];
                    R(px, py, 16, 16, custom ?? tones[hash]);
                    R(px, py, 16, 1, '#c8c4bc'); R(px, py, 1, 16, '#c8c4bc');
                    if (hash % 2 === 0) {
                        R(px + 3, py + 4, 6, 1, '#b5b0a655');
                        R(px + 7, py + 5, 5, 1, '#b5b0a644');
                    }
                }
            }
        }
    }
    if (atrium && palette) {
        // Inlaid stone path from the lift to the forum. Leave a clear central lane.
        const x = atrium.x * 16, w = atrium.width * 16, y = atrium.y * 16 - 12;
        const h = atrium.height * 16 + 24;
        R(x, y, w, h, '#25324348');
        R(x + 2, y + 2, w - 4, h - 4, palette[6]);
        for (const dx of [6, w - 8]) R(x + dx, y + 4, 2, h - 8, palette[2]);
        for (let dy = 12; dy < h - 10; dy += 16) {
            for (let j = 0; j < 6; j++) {
                R(x + 58 + j, y + dy - j, 12 - 2 * j, 1, '#fff2d24d');
                R(x + 58 + j, y + dy + j, 12 - 2 * j, 1, '#fff2d24d');
            }
        }
        for (const col of [1, 28]) {
            const left = col * 16;
            R(left + 4, 198, 168, 3, palette[6]);
            R(left + 4, 201, 168, 1, palette[2]);
        }
    }
    // The rug follows the lounge, not the dimensions of the ten-member preset.
    const lounge = scene.rooms?.find(room => room.id === 'lounge');
    if (lounge) {
        const rx = lounge.x * 16, ry = (lounge.y + Math.min(5, Math.floor(lounge.height / 3))) * 16;
        const rw = Math.max(2, lounge.width - 2) * 16;
        const rh = Math.max(2, lounge.height - Math.min(5, Math.floor(lounge.height / 3)) - 1) * 16;
        box(rx, ry, rw, rh, scene.studio && palette ? palette[6] : '#638c85', '#e5c78d');
        for (const inset of [3, 9]) {
            R(rx + inset, ry + inset, rw - inset * 2, 2, '#e0c38e');
            R(rx + inset, ry + rh - inset - 2, rw - inset * 2, 2, '#e0c38e');
            R(rx + inset, ry + inset, 2, rh - inset * 2, '#e0c38e');
            R(rx + rw - inset - 2, ry + inset, 2, rh - inset * 2, '#e0c38e');
        }
        for (let y = ry + 14; y < ry + rh - 12; y += 4) for (let x = rx + 14; x < rx + rw - 12; x += 4) R(x + y % 3, y, 1, 1, '#c6d2ac26');
    }
    // Draw all shadows first: a tile's offset shadow must never stripe its neighbor's face.
    const isWall = (x: number, y: number) => {
        const type = scene.tiles[y]?.[x]?.type;
        return type === 'wall_h' || type === 'wall_v' || type === 'wall_corner';
    };
    for (let y = 0; y < scene.rows; y++) for (let x = 0; x < scene.cols; x++) {
        if (isWall(x, y)) R(x * 16 + 3, y * 16 + 4, 16, 16, '#20243030');
    }
    // Only exposed edges receive trim. Connected tiles share an uninterrupted cream face.
    // Door tiles remain genuine openings, with capped ends on either side.
    for (let y = 0; y < scene.rows; y++) for (let x = 0; x < scene.cols; x++) {
        if (!isWall(x, y)) continue;
        const px = x * 16, py = y * 16;
        R(px, py, 16, 16, C.cream);
        if (!isWall(x, y - 1)) { R(px, py, 16, 2, C.ink); R(px, py + 2, 16, 2, '#fff3d6'); }
        if (!isWall(x, y + 1)) { R(px, py + 12, 16, 2, C.trim); R(px, py + 14, 16, 2, C.ink); }
        const faceTop = isWall(x, y - 1) ? 0 : 2;
        const faceHeight = 16 - faceTop - (isWall(x, y + 1) ? 0 : 2);
        if (!isWall(x - 1, y)) { R(px, py, 2, 16, C.ink); R(px + 2, py + faceTop, 2, faceHeight, '#fff3d6'); }
        if (!isWall(x + 1, y)) { R(px + 12, py + faceTop, 2, faceHeight, C.trim); R(px + 14, py, 2, 16, C.ink); }
    }
    // Cutaway elevation: wall tiles are footprints, not flat fence sprites.
    // Lift a continuous plaster face above each horizontal run; leave every
    // doorway at its original width and keep elevation out of navigation data.
    for (let row = 0; row < scene.rows; row++) {
        for (let col = 1; col < scene.cols - 1;) {
            if (scene.tiles[row][col].type !== 'wall_h' || isWall(col, row + 1)) { col++; continue; }
            const start = col;
            while (col < scene.cols - 1 && scene.tiles[row][col].type === 'wall_h' && !isWall(col, row + 1)) col++;
            const x = start * 16, width = (col - start) * 16;
            const base = (row + 1) * 16;
            // The south exterior is a low cutaway sill, not a raised wall in
            // front of the pantry. Keep its entire drawing in its blocked row.
            const top = row === scene.rows - 1 || row === (garden?.y ?? 0) - 1 ? row * 16 : Math.max(2, base - 36);
            const height = base - top;
            R(x + 3, base, width, 4, '#252b3930');
            R(x, top, width, height, C.ink);
            R(x + 1, top + 6, width - 2, height - 8, '#efdab6');
            R(x + 2, top + 7, width - 4, Math.max(1, height - 14), '#fae8c8');
            R(x + 2, top + 8, width - 4, 3, '#fff0d4');
            R(x, top + 1, width, 4, '#b7a38e');
            R(x + 1, top + 1, width - 2, 1, '#f7ecd8');
            R(x + 1, top + 5, width - 2, 1, '#725e52');
            R(x + 1, base - 5, width - 2, 2, '#c5a476');
            R(x + 1, base - 3, width - 2, 1, '#fff0cf');
            // Capped jambs expose the wall's thickness next to open doors.
            for (const end of [start, col - 1]) {
                const neighbor = end === start ? start - 1 : col;
                if (scene.tiles[row][neighbor]?.type !== 'door') continue;
                const px = end === start ? x : x + width - 7;
                R(px, top - 1, 7, height + 1, C.ink);
                R(px + 1, top + 1, 4, height - 3, '#eedcbd');
                R(px + 1, top, 5, 4, '#b9a38c');
                R(px + 2, top + 5, 2, height - 9, '#fff0d4');
                R(px + 5, top + 4, 1, height - 5, '#a38362');
            }
        }
    }
    // Slim side walls have a lit top rail and a shaded inside return. Their
    // corner posts join the elevated back and front walls rather than floating.
    for (const room of scene.rooms ?? []) {
        if (!room.id.startsWith('manager') && room.id !== 'meeting') continue;
        for (const col of [room.x - 1, room.x + room.width]) {
            const x = col * 16, bottom = (room.y + room.height + 1) * 16;
            if (!isWall(col, room.y)) continue;
            R(x, 2, 16, bottom - 2, C.ink);
            R(x + 2, 3, 5, bottom - 5, '#fff0d4');
            R(x + 7, 3, 5, bottom - 5, '#decaab');
            R(x + 12, 3, 2, bottom - 5, '#a88c6a');
            // Match the horizontal wall's raised cap (base - 36), not its face.
            for (const y of [2, Math.max(2, bottom - 36)]) {
                R(x - 1, y, 18, 9, C.ink);
                R(x + 1, y + 1, 14, 6, '#b6a18c');
                R(x + 2, y + 1, 12, 1, '#f1dfc2');
            }
        }
    }
    if (scene.studio && palette) {
        const drawNorthWindow = (x: number, w: number) => {
            if (w < 16) return;
            box(x - 3, 5, w + 6, 25, palette[5], C.oakLight);
            R(x, 8, w, 18, palette[3]);
            R(x, 17, w, 9, palette[2]);
            R(x + w - 24, 10, 7, 7, '#fff4cd');
            R(x + w - 25, 12, 9, 3, '#fff4cd');
            for (let layer = 0; layer < 2; layer++) {
                for (let i = 0; i < w; i += 9) {
                    const h = 3 + ((i * 7 + x + layer * 3) % (layer ? 7 : 12));
                    R(x + i, 26 - h, Math.min(9, w - i), h, palette[4 + layer]);
                    if (i + 6 < w && h > 5) {
                        R(x + i + 2, 28 - h, 2, 2, palette[2]);
                        R(x + i + 5, 28 - h, 1, 2, '#fff7cf99');
                    }
                }
            }
            for (let i = 0; i < w; i += 32) {
                R(x + i, 8, 2, 18, C.ink);
                if (i + 16 < w) for (let j = 0; j < 8; j++) R(x + i + 12 - j, 8 + j * 2, 4, 2, '#ffffff36');
            }
            R(x - 4, 27, w + 8, 2, C.oakLight);
            if (scene.studio?.theme !== 'midnight') {
                for (let j = 0; j < 24; j++) {
                    R(x + 5 + j, 32 + j * 2, 19, 2, '#fff2b820');
                    R(x + 27 + j, 32 + j * 2, 6, 2, '#fff2b818');
                }
            }
        };
        // Recessed clerestories with two skyline depths, transoms and reflected light.
        for (const room of scene.rooms ?? []) {
            if (room.y !== 2) continue;
            drawNorthWindow(room.x * 16 + 12, room.width * 16 - 24);
        }
        if (scene.studio.plan === 'free' || scene.studio.plan === 'resort' || scene.studio.plan === 'rooftop' || scene.studio.plan === 'zen' || scene.studio.plan === 'loft') {
            let hasExplicitNorthWin = false;
            for (let col = 1; col < scene.cols - 1;) {
                if (scene.tiles[1]?.[col]?.type !== 'window') { col++; continue; }
                hasExplicitNorthWin = true;
                const start = col;
                while (col < scene.cols - 1 && scene.tiles[1][col].type === 'window') col++;
                if (col - start >= 2) drawNorthWindow(start * 16 + 4, (col - start) * 16 - 8);
            }
            if (!hasExplicitNorthWin && !isRooftop && !isOpenAir) {
                for (let col = 1; col < scene.cols - 1;) {
                    if (scene.tiles[1]?.[col]?.type !== 'wall_h' || isWall(col, 2)) { col++; continue; }
                    const start = col;
                    while (col < scene.cols - 1 && scene.tiles[1][col].type === 'wall_h' && !isWall(col, 2)) col++;
                    if (col - start >= 5) drawNorthWindow(start * 16 + 12, (col - start) * 16 - 24);
                }
            }
            // Interior glass partitions on rows >= 2.
            for (let row = 2; row < scene.rows - 1; row++) {
                for (let col = 1; col < scene.cols - 1;) {
                    if (scene.tiles[row]?.[col]?.type !== 'window') { col++; continue; }
                    const start = col;
                    while (col < scene.cols - 1 && scene.tiles[row][col].type === 'window') col++;
                    const gx = start * 16, gw = (col - start) * 16;
                    const base = (row + 1) * 16, top = Math.max(2, base - 36), gh = base - top;
                    R(gx, top, gw, gh, C.ink);
                    R(gx + 1, top + 1, gw - 2, 3, '#5c6e80');
                    R(gx + 1, base - 8, gw - 2, 7, '#d8c5a3');
                    R(gx + 1, top + 4, gw - 2, gh - 12, '#8acbe077');
                    R(gx + 2, top + 6, gw - 4, 3, '#ffffff55');
                    for (let mx = gx + 16; mx < gx + gw - 2; mx += 16) R(mx, top + 4, 2, gh - 12, '#465668');
                    for (let sx = gx + 6; sx < gx + gw - 10; sx += 24) {
                        for (let j = 0; j < 6; j++) R(sx + 6 - j, top + 8 + j * 2, 3, 2, '#ffffff44');
                    }
                }
            }
            // Interior Japanese shoji wood-and-washi sliding screens on rows >= 2.
            for (let row = 2; row < scene.rows - 1; row++) {
                for (let col = 1; col < scene.cols - 1;) {
                    if (scene.tiles[row]?.[col]?.type !== 'shoji') { col++; continue; }
                    const start = col;
                    while (col < scene.cols - 1 && scene.tiles[row][col].type === 'shoji') col++;
                    const gx = start * 16, gw = (col - start) * 16;
                    const base = (row + 1) * 16, top = Math.max(2, base - 36), gh = base - top;
                    R(gx, top, gw, gh, C.ink);
                    R(gx + 1, top + 1, gw - 2, gh - 2, '#7d5336');
                    R(gx + 2, top + 2, gw - 4, 2, '#a87750');
                    R(gx + 2, base - 7, gw - 4, 6, '#936441');
                    R(gx + 2, top + 4, gw - 4, gh - 11, '#f6eedb');
                    R(gx + 2, top + 4, gw - 4, 3, '#fff9ec');
                    for (let mx = gx + 8; mx < gx + gw - 2; mx += 8) R(mx, top + 4, 1, gh - 11, '#8c6140');
                    for (let my = top + 10; my < base - 8; my += 7) R(gx + 2, my, gw - 4, 1, '#8c6140');
                }
            }
            // Low concrete rooftop parapets and glass railings (keep sky visible behind them).
            const isParapet = (tx: number, ty: number) => {
                const t = scene.tiles[ty]?.[tx]?.type;
                return t === 'parapet_h' || t === 'parapet_v';
            };
            for (let row = 0; row < scene.rows; row++) {
                for (let col = 0; col < scene.cols; col++) {
                    const t = scene.tiles[row]?.[col]?.type;
                    const px = col * 16, py = row * 16;
                    if (t === 'parapet_h' || t === 'parapet_v') {
                        R(px + 2, py + 3, 16, 16, '#1f283630');
                        R(px, py, 16, 16, '#c8cfd6');
                        if (!isParapet(col, row - 1)) { R(px, py, 16, 2, C.ink); R(px, py + 2, 16, 2, '#eef3f7'); }
                        if (!isParapet(col, row + 1)) { R(px, py + 12, 16, 2, '#8b95a0'); R(px, py + 14, 16, 2, C.ink); }
                        if (!isParapet(col - 1, row)) { R(px, py, 2, 16, C.ink); R(px + 2, py + 2, 2, 12, '#eef3f7'); }
                        if (!isParapet(col + 1, row)) { R(px + 12, py + 2, 2, 12, '#8b95a0'); R(px + 14, py, 2, 16, C.ink); }
                    } else if (t === 'railing_h') {
                        R(px, py + 4, 16, 10, '#bce8fa55');
                        R(px, py + 3, 16, 2, C.ink);
                        R(px, py + 4, 16, 1, '#d6e4ed');
                        R(px, py + 13, 16, 2, '#5a6978');
                        R(px + 1, py + 3, 2, 12, '#465463');
                        R(px + 13, py + 3, 2, 12, '#465463');
                    } else if (t === 'railing_v') {
                        R(px + 4, py, 8, 16, '#bce8fa55');
                        R(px + 4, py, 2, 16, C.ink);
                        R(px + 5, py, 1, 16, '#d6e4ed');
                        R(px + 10, py, 2, 16, '#465463');
                        R(px + 4, py + 1, 8, 2, '#465463');
                    }
                }
            }
        }
        if (scene.entrance) {
            const x = scene.entrance.x * 16, y = scene.entrance.y * 16;
            const sideEntry = scene.entrance.x === 0 || scene.entrance.x === scene.cols - 1 || (isRooftop && (scene.entrance.x === 1 || scene.entrance.x === scene.cols - 2));
            if (isRooftop) {
                // Warm wooden rooftop stairs landing.
                if (sideEntry) {
                    box(x, y, 16, 32, C.oak, C.oakLight);
                    for (let sx = x + 3; sx < x + 14; sx += 4) R(sx, y + 2, 1, 28, '#5a3d27');
                } else {
                    box(x, y, 32, 16, C.oak, C.oakLight);
                    for (let sy = y + 3; sy < y + 14; sy += 4) R(x + 2, sy, 28, 1, '#5a3d27');
                }
            } else {
                if (sideEntry) {
                    ctx.save();
                    ctx.translate(x + 16, y);
                    ctx.rotate(Math.PI / 2);
                    ctx.translate(-x, -y);
                }
                box(x, y, 32, 16, palette[5], palette[2]);
                for (let j = 0; j < 4; j++) {
                    R(x + 7 + j, y + 9 - j, 2, 2, palette[2]);
                    R(x + 14 - j, y + 9 - j, 2, 2, palette[2]);
                    R(x + 18 + j, y + 5 + j, 2, 2, '#fff4d2');
                    R(x + 25 - j, y + 5 + j, 2, 2, '#fff4d2');
                }
                R(x + 3 + tick * 7, y + 13, 5, 1, palette[2]);
                if (sideEntry) ctx.restore();
            }
        }
    }
    if (scene.studio && palette) {
        // Light pools and cable trays sit under each bank of monitors.
        for (const p of scene.props) {
            if (p.type !== 'desk' || p.role !== 'work') continue;
            const x = p.x * 16, y = p.y * 16;
            R(x - 4, y + 2, 72, 36, '#17182a23');
            R(x - 2, y + 3, 68, 34, '#191e3426');
            R(x + 4, y + 23, 56, 32, '#23243b45');
            R(x + 6, y + 25, 52, 28, palette[6]);
            R(x + 8, y + 49, 48, 2, palette[2]);
            for (let j = 0; j < 3; j++) R(x + 10, y + 40 + j * 3, 7, 1, '#ffffff3a');
        }
        for (const room of scene.rooms ?? []) {
            if (room.y !== 2) continue;
            if (atrium && (room.id !== 'meeting' || scene.studio.openPlan)) continue;
            if (scene.studio.openPlan && room.id.startsWith('manager')) continue;
            // Small framed mountain prints on either side of each passage.
            const y = (room.y + room.height + 1) * 16 - 25;
            for (const x of [room.x * 16 + 14, (room.x + room.width) * 16 - 46]) {
                box(x, y, 31, 16, C.oakDark);
                R(x + 2, y + 2, 27, 12, palette[3]);
                R(x + 19, y + 4, 5, 5, palette[2]);
                for (let j = 0; j < 8; j++) {
                    R(x + 10 - j, y + 6 + j, 1 + 2 * j, 1, palette[4]);
                    R(x + 17 - j, y + 6 + j, 2 + 2 * j, 1, palette[5]);
                }
            }
        }
        if (garden) {
            const y = garden.y * 16;
            const right = (scene.cols - 1) * 16;
            for (let x = 16; x < right; x += 4) {
                const sag = Math.round(6 * Math.sin(Math.PI * ((x - 16) % 96) / 96));
                R(x, y - 13 + sag, 4, 2, '#524338');
                if ((x - 16) % 24 === 12) {
                    R(x - 4, y - 14 + sag, 12, 12, '#ffd87536');
                    R(x - 1, y - 12 + sag, 6, 7, '#d38b41');
                    R(x, y - 11 + sag, 4, 5, '#fff4af');
                }
            }
            for (const x of [32, right - 80]) {
                R(x - 5, y + 28, 74, 60, '#573d4159');
                R(x - 3, y + 30, 70, 56, palette[6]);
                for (let i = 0; i < 5; i++) {
                    R(x + 2, y + 68 + i * 3, 60, 1, i % 2 ? palette[2] : '#ffffff4d');
                }
            }
            if (scene.cols >= 30) {
                // Shallow mosaic pools, flush with the deck under glass.
                for (const cx of [Math.floor(right * 0.32), Math.floor(right * 0.7)]) {
                    box(cx - 42, y + 26, 84, 52, C.oakDark);
                    R(cx - 40, y + 28, 80, 48, '#163e50');
                    R(cx - 39, y + 30, 78, 45, '#2f7480');
                    for (let i = 0; i < 18; i++) {
                        const x = cx - 36 + (i * 23) % 66;
                        const py = y + 32 + (i * 17) % 39;
                        R(x, py, 6, 1, '#99eee899');
                        if (i % 5 === 0) {
                            R(x - 2, py - 1, 7, 5, '#365f43');
                            R(x - 1, py - 2, 5, 4, '#90c36c');
                            R(x, py - 3, 3, 2, '#ffd9d5');
                        }
                    }
                    for (const dir of [-1, 1]) {
                        const x = cx + dir * (10 + tick * 2), py = y + 50 + dir * 9;
                        R(x, py, 12, 5, '#ff9753');
                        R(x + 4, py, 4, 5, '#fff2cb');
                        R(x + (dir > 0 ? -4 : 12), py - 1, 4, 7, '#fa653d');
                    }
                    R(cx - 40, y + 53, 80, 1, '#caeeeb80');
                    R(cx, y + 28, 1, 48, '#caeeeb80');
                }
            }
        }
    }
    // Night Library has its kitchen against the south wall. From the
    // cutaway camera we see the rear panels, with handles on the far edge.
    const libraryKitchen = scene.studio?.name === 'Night Library' && !atrium;
    if (libraryKitchen) {
        for (const appliance of scene.props) {
            if (appliance.role !== 'pantry' || appliance.facing !== 'back') continue;
            for (let dx = 0; dx < (appliance.width ?? 1); dx++) {
                const col = appliance.x + dx, row = appliance.y - 1;
                if (!scene.walkableMask[row]?.[col]) continue;
                const x = col * 16, y = row * 16;
                R(x, y + 2, 16, 13, '#243847');
                R(x, y + 3, 16, 11, '#39616c');
                for (let j = 1; j < 16; j += 3) R(x + j, y + 5, 1, 7, '#58828a');
                R(x, y + 3, 16, 1, '#d8b97d');
            }
        }
    }
    // Room metadata is retained for layout/IO, but no nameplates are painted.
    // Tile-defined walls alone determine every partition at every capacity.
    // Props are depth-sorted, retaining authored order on a shared baseline.
    for (const p of sortedCopy(scene.props, (a, b) => (a.y + (a.height ?? 1)) - (b.y + (b.height ?? 1)))) {
        const x = p.x * 16, y = p.y * 16, w = (p.width ?? 1) * 16, h = (p.height ?? 1) * 16;
        if (libraryKitchen && p.role === 'pantry' && p.facing === 'back' && p.type === 'fridge') {
            // Far-side double doors with projecting pulls into the clear aisle.
            box(x, y, w, h, '#758699', '#dae4ea');
            for (const dx of [1, w / 2]) {
                R(x + dx, y, w / 2 - 1, 7, C.ink);
                R(x + dx + 1, y + 1, w / 2 - 3, 5, '#dfe9ec');
                R(x + dx + 3, y - 2, w / 2 - 7, 3, C.ink);
                R(x + dx + 4, y - 2, w / 2 - 9, 1, '#e8c282');
            }
            R(x + 1, y + 7, w - 2, 17, '#bacbd7');
            R(x + 2, y + 8, w - 4, 15, '#e2eaed');
            R(x + 1, y + 24, w - 2, 2, '#505e70');
            R(x + 4, y + 29, w - 8, h - 33, '#394757');
            for (let dy = 31; dy < h - 4; dy += 3) R(x + 6, y + dy, w - 12, 1, '#8998a7');
        } else if (p.type === 'desk' && p.role === 'pantry') {
            // The serving edge faces the aisle. Keep the rear rail and stone
            // surface on the wall side, without rotating the whole cabinet.
            const north = p.facing === 'back';
            const rearView = north && libraryKitchen;
            const doors = north ? y + 1 : y + h - 14;
            const stone = rearView ? y + 3 : north ? y + 14 : y + 1;
            box(x, y, w, h, C.oakDark);
            if (rearView) {
                R(x + 1, y + 1, w - 2, 2, '#efce96');
                R(x + 1, y + 20, w - 2, 10, '#905839');
                for (let i = 3; i < w - 3; i += 5) R(x + i, y + 21, 3, 8, '#b77949');
            }
            const panels = rearView ? 0 : Math.max(2, Math.round(w / 24));
            for (let i = 0; i < panels; i++) {
                const left = x + 1 + Math.floor(i * (w - 2) / panels);
                const width = Math.floor((i + 1) * (w - 2) / panels) - (left - x - 1);
                R(left, doors, width - 1, 13, '#965b3e');
                R(left + 1, doors + 1, width - 3, 11, C.oak);
                R(left + 2, doors + 1, width - 5, 1, C.oakLight);
                R(left + Math.floor(width / 2) - 3, doors + (north ? 8 : 3), 6, 2, '#614437');
            }
            R(x + 1, stone, w - 2, 17, '#d6c5ac');
            R(x + 1, stone + (north ? 0 : 15), w - 2, 2, '#fff2d8');
            R(x + 1, stone + (north ? 14 : 0), w - 2, 3, '#857363');
            const sx = x + Math.floor(w / 2) - 9;
            R(sx, stone + 4, 18, 9, '#fff1d4');
            R(sx + 1, stone + 5, 16, 7, '#536471');
            R(sx + 2, stone + 6, 14, 5, '#8ca5ab');
            R(sx + 8, stone + (north ? 9 : 2), 3, 6, '#424e5c');
            R(sx + 9, stone + (north ? 9 : 2), 1, 5, '#e5efef');
            for (const dx of [4, 11]) {
                R(x + dx, stone + 5, 6, 7, '#917a6e');
                R(x + dx, stone + 4, 5, 6, dx === 4 ? '#fff5de' : '#7e989c');
                R(x + dx + 1, stone + 5, 3, 2, '#684737');
            }
        } else if (p.type === 'desk') {
            const tint = hexColor(p.color);
            const v = p.variant ?? 0;
            const customSurface = (sx: number, sy: number, sw: number, sh: number, fill: string, hi: string, trim: string) => {
                box(sx, sy, sw, sh, fill, hi);
                R(sx + 2, sy + sh - 2, sw - 4, 2, trim);
            };
            R(x + 3, y + h - 3, 5, 7, C.ink); R(x + w - 8, y + h - 3, 5, 7, C.ink);
            if (p.role === 'work' && (tint || v === 5 || v === 6)) {
                const fill = tint ?? (v === 5 ? '#e8e4db' : '#6f4931');
                const hi = tint ? '#ffffff66' : v === 5 ? '#ffffff' : '#9c6d4a';
                const trim = v === 5 ? '#b8b4aa' : '#4b301f';
                customSurface(x, y, w, h - 3, fill, hi, trim);
                for (const dx of [3, w - 17]) {
                    customSurface(x + dx, y + h - 9, 14, 10, fill, hi, trim);
                    R(x + dx + 5, y + h - 5, 4, 1, trim);
                }
            } else {
                if (tint) customSurface(x, y, w, h - 3, tint, '#ffffff55', C.oakDark);
                else { wood(x, y, w, h - 3); R(x + 2, y + h - 5, w - 4, 3, C.oakDark); }
            }
            if (p.role === 'work') {
                if (!tint && v !== 5 && v !== 6) {
                    for (const dx of [3, w - 17]) { wood(x + dx, y + h - 9, 14, 10); R(x + dx + 5, y + h - 5, 4, 1, '#674c35'); }
                }
                if (p.shapes?.length) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(x, y - 6, w, h + 6);
                    ctx.clip();
                    for (const s of p.shapes.slice(0, 16)) {
                        const sc = hexColor(s.color) ?? C.oak;
                        const sx = x + Math.max(0, Math.min(w - 1, Math.round(s.x)));
                        const sy = y + Math.max(-6, Math.min(h - 1, Math.round(s.y)));
                        const sw = Math.max(1, Math.min(w, Math.round(s.w)));
                        const sh = Math.max(1, Math.min(h + 6, Math.round(s.h)));
                        if (s.border) box(sx, sy, sw, sh, sc);
                        else R(sx, sy, sw, sh, sc);
                    }
                    ctx.restore();
                } else {
                    if (v === 6) R(x + 17, y + 14, 37, 12, '#2d4a4c');
                    if (v === 4) {
                        screen(x + 6, y - 5, 24, 15);
                        screen(x + 33, y - 5, 24, 15);
                    } else if (v === 5) {
                        screen(x + 17, y - 5, 30, 17);
                    } else {
                        screen(x + 19, y - 5, 27, 17);
                    }
                    box(x + 20, y + 17, 24, 7, v === 5 ? '#f5f4ef' : '#d0c8b8');
                    for (let ky = 0; ky < 2; ky++) for (let kx = 0; kx < 7; kx++) R(x + 22 + kx * 3, y + 19 + ky * 2, 2, 1, '#62646a');
                    box(x + 48, y + 17, 4, 6, '#dfded2');
                    // Stable personal desk dressing: never randomize on each frame.
                    const dv = v % 4;
                    const book = (bx: number, by: number, color: string) => {
                        R(bx, by, 11, 5, C.ink); R(bx + 1, by + 1, 9, 3, color);
                        R(bx + 2, by + 3, 7, 1, '#f1e6cb');
                    };
                    if (v !== 4) {
                        if (dv === 0 || dv === 2 || v === 6) {
                            book(x + 4, y + 12, '#768f9a'); book(x + 5, y + 9, '#b96e50');
                        } else {
                            R(x + 4, y + 10, 11, 11, '#f5e8cd');
                            for (let line = 0; line < 3; line++) R(x + 6, y + 12 + line * 3, 7, 1, '#a0a4a0');
                            R(x + 13, y + 10, 1, 10, '#a46b45');
                        }
                    }
                    if (v === 5 || (v !== 4 && dv === 2)) {
                        R(x + w - 14, y + 7, 8, 8, '#bd945a');
                        R(x + w - 13, y + 8, 6, 6, '#507e62');
                        R(x + w - 11, y + 6, 3, 4, '#83ad6b');
                    } else {
                        R(x + w - 13, y + 7, 7, 1, '#71614d');
                        box(x + w - 13, y + 6, 6, 6, dv === 1 ? '#a4c3c0' : '#f2e6cf');
                        R(x + w - 12, y + 7, 4, 1, '#714f36');
                        R(x + w - 7, y + 8, 2, 3, '#e3d6bd');
                    }
                }
            } else if (p.role === 'decor') {
                // Executive credenza: closed storage rather than another seat.
                for (let dx = 3; dx < w - 5; dx += 16) {
                    const dw = Math.min(14, w - dx - 3);
                    box(x + dx, y + 8, dw, h - 13, tint ?? C.oak);
                    R(x + dx + dw - 4, y + 12, 1, 3, '#6c503a');
                }
                box(x + 5, y + 2, 9, 5, '#b9654a');
                R(x + 6, y + 5, 7, 1, '#f0e2bf');
            }
        } else if (p.type === 'chair' && p.role === 'work') {
            // Also painted by the resident pass, over a seated body.
            renderWorkChair(ctx, p);
        } else if (p.type === 'chair') {
            const tint = hexColor(p.color);
            const isLounge = p.role === 'lounge', color = tint ?? (isLounge ? C.teal : p.role === 'work' ? '#697687' : '#d5a24f');
            R(x + 3, y + h - 1, w - 6, 3, C.ink); R(x + 1, y + h - 3, 3, 3, C.ink); R(x + w - 4, y + h - 3, 3, 3, C.ink);
            box(x + 1, y + 1, w - 2, h - 3, color, tint ? '#ffffff66' : isLounge ? C.tealLight : '#f4d28b');
            if (p.facing === 'left' || p.facing === 'right') {
                box(x + (p.facing === 'left' ? w - 6 : 0), y, 6, h - 5, color);
            } else box(x + 2, y + (p.facing === 'back' ? 0 : h - 8), w - 4, 6, color);
            R(x, y + 6, 2, h - 9, C.oakLight); R(x + w - 2, y + 6, 2, h - 9, C.oakLight);
        } else if (p.type === 'sofa') {
            const vertical = h > w;
            const tint = hexColor(p.color);
            const seatFill = tint ?? C.teal;
            const seatHi = tint ? '#ffffff66' : C.tealLight;
            const backFill = tint ?? '#589d9d';
            const backHi = tint ? '#ffffff88' : '#9bc9bb';
            box(x, y, w, h, C.oakDark, C.oakLight);
            for (let i = 0; i < 3; i++) {
                if (vertical) {
                    // Facing names the open side; the backrest belongs opposite it.
                    const facesRight = p.facing === 'right';
                    box(x + (facesRight ? 5 : 3), y + 3 + i * (h - 6) / 3, w - 8, (h - 6) / 3 - 1, seatFill, seatHi);
                    box(x + (facesRight ? 1 : w - 7), y + 3 + i * (h - 6) / 3, 6, (h - 6) / 3 - 1, backFill, backHi);
                } else if (p.variant === 2) {
                    // North-facing horizontal sofa: backrest on the south edge, cushions on top.
                    box(x + 4 + i * (w - 8) / 3, y + 3, (w - 8) / 3 - 1, h - 20, seatFill, seatHi);
                    box(x + 4 + i * (w - 8) / 3, y + h - 16, (w - 8) / 3 - 1, 14, backFill, backHi);
                } else {
                    box(x + 4 + i * (w - 8) / 3, y + 2, (w - 8) / 3 - 1, 14, backFill, backHi);
                    box(x + 4 + i * (w - 8) / 3, y + 17, (w - 8) / 3 - 1, h - 20, seatFill, seatHi);
                }
            }
            if (!vertical) {
                const armY = p.variant === 2 ? y + 1 : y + 12;
                R(x + 1, armY, 3, h - 13, C.oakLight); R(x + w - 4, armY, 3, h - 13, C.oakLight);
            }
        } else if (p.type === 'bed') {
            const horiz = w > h;
            const blanket = hexColor(p.color) ?? palette?.[6] ?? C.teal;
            box(x, y, w, h, C.oakDark, C.oakLight);
            R(x + 2, y + 2, w - 4, h - 4, '#f5ebd6');
            if (horiz) {
                const headLeft = p.facing !== 'left';
                box(x + (headLeft ? 2 : w - 12), y + 3, 10, h - 6, '#ffffff', '#ffffff');
                box(x + (headLeft ? 16 : 3), y + 2, w - 19, h - 4, blanket, '#a7d4d2');
                R(x + (headLeft ? 16 : w - 19), y + 2, 3, h - 4, '#f8f2e4');
            } else {
                const headTop = p.facing !== 'back';
                box(x + 3, y + (headTop ? 2 : h - 11), w - 6, 9, '#ffffff', '#ffffff');
                box(x + 2, y + (headTop ? 14 : 3), w - 4, h - 17, blanket, '#a7d4d2');
                R(x + 2, y + (headTop ? 14 : h - 17), w - 4, 3, '#f8f2e4');
            }
        } else if (p.type === 'sun_lounger') {
            const horiz = w > h;
            const accentColor = hexColor(p.color) ?? (p.variant ? '#c86b52' : C.teal);
            box(x + 1, y + 1, w - 2, h - 2, C.oakDark, C.oakLight);
            if (horiz) {
                const headLeft = p.facing !== 'left';
                for (let sx = x + 3; sx < x + w - 4; sx += 4) R(sx, y + 2, 2, h - 4, C.oak);
                box(x + 3, y + 3, w - 6, h - 6, '#f6eedb', '#ffffff');
                R(x + (headLeft ? 5 : w - 11), y + 4, 6, h - 8, '#ffffff');
                R(x + 4, y + Math.floor(h / 2) - 2, w - 8, 4, accentColor);
            } else {
                const headTop = p.facing !== 'back';
                for (let sy = y + 3; sy < y + h - 4; sy += 4) R(x + 2, sy, w - 4, 2, C.oak);
                box(x + 3, y + 3, w - 6, h - 6, '#f6eedb', '#ffffff');
                R(x + 4, y + (headTop ? 5 : h - 11), w - 8, 6, '#ffffff');
                R(x + Math.floor(w / 2) - 2, y + 4, 4, h - 8, accentColor);
            }
        } else if (p.type === 'umbrella') {
            const cx = x + Math.floor(w / 2), cy = y + Math.floor(h / 2);
            const r = Math.max(10, Math.min(w, h) / 2 - 1);
            const stripe = hexColor(p.color) ?? (p.variant ? C.teal : '#c86b52');
            R(cx - r + 2, cy - r + 4, r * 2, r * 2 - 2, '#1f28363a');
            for (let dy = -r; dy <= r; dy++) {
                const span = Math.round(Math.sqrt(Math.max(0, r * r - dy * dy)));
                R(cx - span, cy + dy, span * 2, 1, C.ink);
                if (Math.abs(dy) < r - 1 && span > 2) {
                    R(cx - span + 1, cy + dy, span * 2 - 2, 1, '#f8eed9');
                    const wedge = Math.max(2, Math.floor(span * 0.45));
                    R(cx - wedge, cy + dy, wedge * 2, 1, dy < 0 ? stripe : '#f8eed9');
                    if (dy >= 0) {
                        R(cx - span + 1, cy + dy, wedge, 1, stripe);
                        R(cx + span - wedge - 1, cy + dy, wedge, 1, stripe);
                    }
                }
            }
            R(cx - 2, cy - 2, 4, 4, C.ink);
            R(cx - 1, cy - 1, 2, 2, C.oakLight);
        } else if (p.type === 'tree') {
            const cx = x + Math.floor(w / 2);
            R(x + 3, y + h - 4, w - 6, 4, '#1b273344');
            if (p.variant === 1) {
                // Lush tropical palm filling the 2x2 footprint with 6 arched fronds.
                R(cx - 2, y + h - 12, 4, 10, C.ink);
                R(cx - 1, y + h - 11, 2, 9, '#8b5e3c');
                R(cx - 3, y + 11, 4, 10, C.ink);
                R(cx - 2, y + 12, 2, 8, '#ad784e');
                const topY = y + 11;
                R(cx - 3, topY, 6, 3, '#5d422e');
                for (const [dx, dy, fw, fh] of [
                    [-15, -2, 14, 5], [2, -2, 14, 5],
                    [-13, -7, 12, 5], [2, -7, 12, 5],
                    [-7, -10, 14, 5],
                    [-15, 2, 7, 3], [9, 2, 7, 3],
                ]) {
                    R(cx + dx, topY + dy, fw, fh, '#295736');
                    R(cx + dx + 1, topY + dy + 1, Math.max(1, fw - 2), Math.max(1, fh - 2), '#4e9652');
                    R(cx + dx + 2, topY + dy + 1, Math.max(1, fw - 5), 1, '#94cf73');
                }
            } else {
                R(cx - 3, y + h - 11, 6, 10, C.ink);
                R(cx - 2, y + h - 10, 4, 8, '#7a5236');
                R(cx - 1, y + h - 10, 2, 7, '#a2714b');
                R(x + 2, y + 4, w - 4, h - 11, '#264d36');
                R(x + 3, y + 2, w - 6, h - 12, '#3c774d');
                R(x + 5, y + 3, w - 10, Math.max(4, h - 16), '#64a660');
                R(x + 7, y + 4, Math.max(4, w - 16), 4, '#95cc77');
            }
        } else if (p.type === 'bush') {
            R(x + 2, y + h - 2, w - 4, 3, '#1d273238');
            box(x + 1, y + 2, w - 2, h - 3, '#335f43', '#7ab36e');
            R(x + 3, y + 3, w - 6, Math.max(2, h - 7), '#4b8756');
            for (let bx = x + 4; bx < x + w - 4; bx += 7) {
                R(bx, y + 4, 3, 2, '#86bf72');
                if ((bx + y) % 2 === 0) R(bx + 1, y + 6, 2, 2, '#ffd6dc');
            }
        } else if (p.type === 'fountain') {
            box(x + 1, y + 1, w - 2, h - 2, '#9aa2a9', '#e2e6ea');
            R(x + 4, y + 4, w - 8, h - 8, '#1b5f7a');
            R(x + 5, y + 6, w - 10, h - 11, '#36b2d4');
            const cx = x + Math.floor(w / 2), cy = y + Math.floor(h / 2);
            box(cx - 5, cy - 5, 10, 10, '#bfc5cb', '#f2f5f7');
            R(cx - 2, cy - 8, 4, 6, '#dbe1e6');
            const ring = 4 + tick * 2;
            R(cx - ring, cy + 2, ring * 2, 1, '#c9f6ff99');
            R(cx - 3 + (tick % 2), cy - 10 - (tick % 3), 2, 3, '#e8fbff');
            R(cx + 1 - (tick % 2), cy - 9 - ((tick + 1) % 3), 2, 3, '#e8fbff');
        } else if (p.type === 'dining_table') {
            const tint = hexColor(p.color);
            R(x + 3, y + h - 3, 4, 5, C.ink); R(x + w - 7, y + h - 3, 4, 5, C.ink);
            if (tint) box(x + 1, y + 1, w - 2, h - 4, tint, '#ffffff55');
            else wood(x + 1, y + 1, w - 2, h - 4);
            R(x + 5, y + 4, w - 10, Math.max(4, h - 11), '#f4ebd7');
            R(x + 7, y + 6, 4, 4, '#ffffff'); R(x + w - 11, y + 6, 4, 4, '#7ea8ab');
        } else if (p.type === 'bar_stool') {
            const tint = hexColor(p.color);
            R(x + 5, y + 8, 6, 7, C.ink);
            R(x + 6, y + 9, 1, 5, '#8b97a4'); R(x + 9, y + 9, 1, 5, '#8b97a4');
            box(x + 3, y + 2, 10, 8, tint ?? (p.variant ? C.teal : '#c87b53'), '#f5ebd6');
        } else if (p.type === 'vending_machine') {
            const tint = hexColor(p.color);
            box(x + 1, y, w - 2, h, tint ?? '#3d4f63', tint ? '#ffffff66' : '#a6b6c6');
            R(x + 3, y + 3, w - 12, h - 16, '#1f3649');
            R(x + 4, y + 4, w - 14, h - 18, '#b6e2f0');
            for (let ry = y + 6; ry < y + h - 16; ry += 7) {
                R(x + 4, ry + 5, w - 14, 1, '#4c6278');
                for (let cx = x + 5; cx < x + w - 11; cx += 4) {
                    R(cx, ry + 1, 3, 4, ['#d45d5d', '#5aa87d', '#e5b858', '#5b92c7'][(cx + ry) % 4]);
                }
            }
            R(x + w - 8, y + 6, 4, 10, '#232c38');
            R(x + w - 7, y + 8, 2, 2, tick % 2 ? '#78e8b0' : '#4a8e72');
            R(x + 4, y + h - 10, w - 8, 7, '#1d242e');
        } else if (p.type === 'game_table') {
            const tint = hexColor(p.color);
            R(x + 3, y + h - 3, 4, 5, C.ink); R(x + w - 7, y + h - 3, 4, 5, C.ink);
            box(x + 1, y + 1, w - 2, h - 4, tint ?? '#2c6e5b', tint ? '#ffffff66' : '#73b39a');
            R(x + 3, y + 3, w - 6, h - 8, tint ?? '#36806a');
            R(x + 3, y + 3, w - 6, 1, '#eef4f2'); R(x + 3, y + h - 6, w - 6, 1, '#eef4f2');
            R(x + Math.floor(w / 2), y + 1, 2, h - 4, '#e6eef2');
            R(x + 7, y + 7, 5, 4, '#d15a4a'); R(x + w - 12, y + 8, 5, 4, '#4e83b8');
            R(x + Math.floor(w / 2) - 4, y + 9, 2, 2, '#ffffff');
        } else if (p.type === 'lamp') {
            R(x - 4, y - 4, 24, 24, '#ffdb8a24');
            R(x + 6, y + 13, 4, 2, C.ink);
            R(x + 7, y + 6, 2, 8, '#5a4a3f');
            box(x + 3, y + 1, 10, 7, hexColor(p.color) ?? '#f4c86c', '#fff4cc');
        } else if (p.type === 'reception_desk') {
            const tint = hexColor(p.color);
            box(x, y + 2, w, h - 2, tint ?? C.oakDark, tint ? '#ffffff55' : C.oakLight);
            box(x, y, w, 10, '#d8d1c2', '#f7f2e8');
            screen(x + 8, y - 6, 20, 13);
            flowers(x + w - 18, y - 2, 0);
        } else if (p.type === 'planter_box') {
            // Raised timber garden bed with soil, leafy plants, and blossoms.
            const tint = hexColor(p.color);
            box(x + 1, y + 2, w - 2, h - 2, tint ?? C.oakDark, tint ? '#ffffff55' : C.oakLight);
            R(x + 3, y + 4, w - 6, Math.max(4, h - 8), '#4d382b');
            for (let gx = x + 5; gx < x + w - 7; gx += 10) {
                for (let gy = y + 3; gy < y + h - 5; gy += 10) {
                    R(gx, gy, 7, 5, '#356844');
                    R(gx + 1, gy - 1, 5, 4, '#5ba05a');
                    R(gx + 2, gy - 1, 3, 2, '#9cd179');
                    const flowerColors = ['#e05a5a', '#f5c758', '#d482b8', '#f5f0dc'];
                    R(gx + 2, gy + 1, 2, 2, flowerColors[(gx + gy) % 4]);
                }
            }
        } else if (p.type === 'bench') {
            const tint = hexColor(p.color);
            R(x + 3, y + h - 2, 3, 4, C.ink); R(x + w - 6, y + h - 2, 3, 4, C.ink);
            box(x + 1, y + 2, w - 2, h - 4, tint ?? C.oak, tint ? '#ffffff55' : C.oakLight);
            for (let sy = y + 5; sy < y + h - 4; sy += 4) R(x + 3, sy, w - 6, 1, '#5a3d2755');
            R(x + 1, y + 2, 3, h - 4, '#4e5b68'); R(x + w - 4, y + 2, 3, h - 4, '#4e5b68');
        } else if (p.type === 'solar_panel') {
            box(x + 1, y + 1, w - 2, h - 2, '#aebbc7', '#eef4f8');
            R(x + 3, y + 3, w - 6, h - 6, '#233f63');
            for (let gx = x + 8; gx < x + w - 3; gx += 6) R(gx, y + 3, 1, h - 6, '#7a9ab8');
            for (let gy = y + 8; gy < y + h - 3; gy += 6) R(x + 3, gy, w - 6, 1, '#7a9ab8');
            R(x + 5, y + 5, Math.max(4, Math.floor((w - 10) / 2)), 2, '#a7d4f255');
        } else if (p.type === 'custom_prop') {
            // AI-designed procedural pixel prop, clipped and framed to blend with warm-office-v1.
            R(x + 2, y + 3, w, h, '#26313b35');
            if (p.shapes?.length) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(x, y, w, h);
                ctx.clip();
                for (const s of p.shapes.slice(0, 24)) {
                    const sc = hexColor(s.color) ?? hexColor(p.color) ?? C.oak;
                    const sx = x + Math.max(0, Math.min(w - 1, Math.round(s.x)));
                    const sy = y + Math.max(0, Math.min(h - 1, Math.round(s.y)));
                    const sw = Math.max(1, Math.min(w - (sx - x), Math.round(s.w)));
                    const sh = Math.max(1, Math.min(h - (sy - y), Math.round(s.h)));
                    if (s.border) box(sx, sy, sw, sh, sc);
                    else R(sx, sy, sw, sh, sc);
                }
                ctx.restore();
            } else {
                box(x + 1, y + 1, w - 2, h - 2, hexColor(p.color) ?? C.oak, C.oakLight);
            }
        } else if (p.type === 'plant') flowers(x, y, (p.x + 2 * p.y) % 3);
        else if (p.type === 'coffee_table') {
            const tint = hexColor(p.color);
            if (tint) box(x, y, w, h - 5, tint, '#ffffff55');
            else wood(x, y, w, h - 5);
            R(x + 3, y + h - 5, 4, 7, C.oakDark); R(x + w - 7, y + h - 5, 4, 7, C.oakDark);
            // The potted plant rides ON the table, so it needs a table: at one
            // tile wide it landed beside the table (over the right leg) and read
            // as a stray plant next to the manager's desk. Two tiles or more is
            // a surface; anything narrower stays a plain table.
            if (w >= 32) flowers(x + w / 2 - 8, y + h / 2 - 11, 1);
        }
        else if (p.type === 'bookshelf') {
            const tint = hexColor(p.color);
            if (tint) box(x, y, w, h, tint, '#ffffff55');
            else wood(x, y, w, h);
            for (let sy = 8; sy < h - 12; sy += 14) { R(x + 3, y + sy, w - 6, 11, '#594c3e'); for (let bx = 4; bx < w - 5; bx += 4) { const colors = ['#b9654a', '#7fa5a7', '#e4bf75', '#586e90']; R(x + bx, y + sy + 2 + bx % 3, 3, 8 - bx % 3, colors[(bx / 4 + sy) % 4]); R(x + bx, y + sy + 4, 2, 1, '#f0dab3'); } R(x + 2, y + sy + 11, w - 4, 2, C.oakLight); }
            box(x + 3, y + h - 12, w - 6, 9, tint ?? C.oak); R(x + w / 2, y + h - 10, 1, 5, C.oakDark);
        } else if (p.type === 'monitor') screen(x, y, w, h - 4, p.role === 'meeting');
        else if (p.type === 'whiteboard') {
            box(x, y, w, h, '#f4f0e3', '#fffcf2');
            // Keep every diagram inside the writable surface, even on a 3-tile
            // board. Fixed-size cards used to protrude beyond its right frame.
            ctx.save(); ctx.beginPath(); ctx.rect(x + 3, y + 3, w - 6, h - 8); ctx.clip();
            const cardW = Math.min(12, Math.floor((w - 16) / 3));
            const step = Math.floor((w - 12) / 3);
            R(x + 8, y + 10, w - 16, 1, '#718597');
            R(x + Math.floor(w / 2), y + 10, 1, 10, '#718597');
            for (let i = 0; i < 3; i++) box(x + 6 + i * step, y + (i === 1 ? 16 : 5), cardW, 6, '#fff9ea');
            ctx.restore();
            R(x + w - 22, y + h - 4, 8, 2, '#6094b4'); R(x + w - 12, y + h - 4, 8, 2, '#c27c57');
        } else if (p.type === 'coffee_machine') {
            const north = p.facing === 'back';
            const panel = north ? y + 1 : y + h - 9;
            const cup = north ? y + 1 : y + h - 7;
            box(x + 2, y, w - 4, h, '#525965', '#acbac0');
            R(x + 4, panel, w - 8, 8, '#252d39');
            R(x + 6, panel + 2, 3, 2, '#84dbc1');
            R(x + w - 9, panel + 2, 3, 2, '#efaa6f');
            R(x + 6, north ? y + h - 5 : y + 2, w - 12, 2, '#8b97a5');
            R(x + 13, cup, 6, 6, '#fff3d6');
            R(x + 19, cup + 1, 2, 3, '#eac998');
            R(x + 14, cup + 1, 4, 2, '#784d37');
            for (let puff = 0; puff < 2; puff++) {
                const lift = (tick + puff * 2) % 4;
                R(x + 14 + puff * 3 + (tick % 2), cup - 2 - lift, 1, 2, '#fff5dcac');
            }
        } else if (p.type === 'fridge') {
            // North-facing refrigerator exposes its doors toward the room,
            // with the top/depth panel on the opposite (south) edge.
            const north = p.facing === 'back';
            box(x, y, w, h, '#929fac', '#f1f0e9');
            const face = north ? y + 1 : y + 9;
            const split = north ? face + h - 22 : face + 11;
            const rail = north ? y + h - 8 : y + 1;
            R(x + 2, face, w - 4, h - 10, '#d0d9e0');
            R(x + 3, face, 3, h - 10, '#f4f6ed');
            R(x + 2, split, w - 4, 2, '#566171');
            R(x + 2, split + 2, w - 4, 1, '#f4f6ed');
            const hx = north ? x + 6 : x + w - 8;
            R(hx, split - (north ? 13 : 7), 2, north ? 11 : 5, C.ink);
            R(hx, split + 4, 2, north ? 5 : 11, C.ink);
            R(x + 1, rail, w - 2, 7, '#687684');
            for (let dx = 5; dx < w - 4; dx += 3) R(x + dx, rail + 2, 1, 3, '#374453');
        }
    }
    if (highlight) {
        const slot = scene.agentSlots.find(s => s.id === highlight);
        if (slot) { const x = (slot.deskX - 1) * 16, y = (slot.deskY - 2) * 16; ctx.strokeStyle = '#f9da87'; ctx.lineWidth = 1; ctx.strokeRect(x - 2, y - 7, 68, 59); }
    }
    ctx.restore();
}
