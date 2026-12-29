import type { FloorZone, Prop, SceneDescriptor } from './pixel-scene';

/**
 * Resort / poolside villa office preset (1-10 seats).
 * Tightly composed indoor studio (oak work wing, glass-walled meeting room,
 * tiled cafe, designer lounge) paired with a lush outdoor tropical patio
 * (fountain garden, teak pool deck, swimming pool, sun loungers & umbrellas,
 * optional cabana lounge for larger teams, and a koi pond with a wooden bridge).
 */
export function generateResortScene(agentCount: number, open = false): SceneDescriptor {
    const count = Math.max(1, Math.min(10, Number.isFinite(agentCount) ? Math.floor(agentCount) : 6));
    const cols = 52;
    const deskRows = Math.ceil(count / 3);
    const workBottom = 4 + deskRows * 6;
    const meetTop = workBottom + 2;
    const rows = meetTop + 13;
    const pondTop = rows - 7;
    const poolY = 6;
    const poolH = Math.min(14, Math.max(9, pondTop - 13));
    const hasCabana = pondTop - (poolY + poolH) >= 7;
    const doorPatioY = Math.min(rows - 6, 9);

    const tiles: SceneDescriptor['tiles'] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ type: 'floor' })),
    );
    const walkableMask = Array.from({ length: rows }, () => Array<boolean>(cols).fill(true));
    const wall = (x: number, y: number, vertical = false) => {
        tiles[y][x] = { type: vertical ? 'wall_v' : 'wall_h' };
        walkableMask[y][x] = false;
    };
    for (let x = 0; x < cols; x++) {
        wall(x, 0);
        wall(x, 1);
        wall(x, rows - 1);
    }
    for (let y = 0; y < rows; y++) {
        wall(0, y, true);
        wall(cols - 1, y, true);
    }

    // Facade wall separating indoor studio from outdoor resort wing.
    for (let y = 2; y < rows - 1; y++) {
        if (y >= doorPatioY && y <= doorPatioY + 2) tiles[y][30] = { type: 'door' };
        else wall(30, y, true);
    }

    // South-west glass-walled meeting room.
    for (let y = meetTop; y < rows - 1; y++) wall(15, y, true);
    if (!open) {
        for (let x = 1; x <= 14; x++) {
            if (x === 7 || x === 8) {
                tiles[meetTop][x] = { type: 'door' };
            } else {
                tiles[meetTop][x] = { type: 'window' };
                walkableMask[meetTop][x] = false;
                walkableMask[meetTop - 1][x] = false;
            }
        }
    }

    // Main south entrance opening straight onto the central aisle.
    const entrance = { x: 16, y: rows - 1 };
    tiles[entrance.y][entrance.x] = { type: 'door' };
    tiles[entrance.y][entrance.x + 1] = { type: 'door' };
    walkableMask[entrance.y][entrance.x] = true;
    walkableMask[entrance.y][entrance.x + 1] = true;

    const zones: FloorZone[] = [
        { id: 'resort-oak', surface: 'oak', x: 1, y: 2, width: 29, height: workBottom - 2 },
        { id: 'resort-meet', surface: 'carpet', x: 1, y: meetTop + 1, width: 14, height: rows - meetTop - 2 },
        { id: 'resort-cafe', surface: 'tile', x: 16, y: meetTop, width: 14, height: 6 },
        { id: 'resort-rug', surface: 'rug', x: 17, y: meetTop + 7, width: 12, height: 5, color: '#3b6b73' },
        // Outdoor tropical layers: stone path -> north/south grass -> teak deck -> pool & pond + bridge.
        { id: 'resort-patio', surface: 'stone', x: 31, y: 2, width: 20, height: rows - 3 },
        { id: 'resort-grass-n', surface: 'grass', x: 31, y: 2, width: 20, height: 3 },
        { id: 'resort-grass-s', surface: 'grass', x: 31, y: pondTop - 1, width: 20, height: rows - pondTop },
        { id: 'resort-deck', surface: 'deck', x: 32, y: 5, width: 18, height: pondTop - 6 },
        { id: 'resort-pool', surface: 'pool', x: 36, y: poolY, width: 10, height: poolH },
        { id: 'resort-pond', surface: 'water', x: 36, y: pondTop, width: 10, height: 5 },
        { id: 'resort-bridge', surface: 'deck', x: 40, y: pondTop, width: 2, height: 5 },
    ];

    const liquidMask = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
    for (const z of zones) {
        const blocks = z.surface === 'pool' || z.surface === 'water';
        for (let y = z.y; y < z.y + z.height; y++) {
            for (let x = z.x; x < z.x + z.width; x++) {
                if (liquidMask[y]?.[x] !== undefined) liquidMask[y][x] = blocks;
            }
        }
    }
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            if (liquidMask[y][x]) walkableMask[y][x] = false;
        }
    }

    const props: Prop[] = [];
    const agentSlots: SceneDescriptor['agentSlots'] = [];
    const restZones: SceneDescriptor['restZones'] = [];
    const teamWorkZones: NonNullable<SceneDescriptor['teamWorkZones']> = [];

    const add = (
        type: Prop['type'],
        x: number,
        y: number,
        width = 1,
        height = 1,
        role: Prop['role'] = 'decor',
        facing: Prop['facing'] = 'front',
        solid = true,
        variant?: number,
        color?: string,
    ) => {
        const prop: Prop = {
            type, x, y, width, height, role, facing,
            ...(variant !== undefined ? { variant } : {}),
            ...(color ? { color } : {}),
        };
        props.push(prop);
        if (solid) {
            for (let dy = 0; dy < height; dy++) {
                for (let dx = 0; dx < width; dx++) {
                    if (walkableMask[y + dy]?.[x + dx] !== undefined) walkableMask[y + dy][x + dx] = false;
                }
            }
        }
        return prop;
    };

    // Workstations (3 per row, modern studio desk mix).
    const deskVariants = [5, 4, 0, 4, 5, 6, 0, 4, 5, 6];
    for (let i = 0; i < count; i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const dx = 2 + col * 8;
        const dy = 3 + row * 6;
        add('desk', dx, dy, 4, 2, 'work', 'front', true, deskVariants[i % deskVariants.length]);
        add('chair', dx + 1, dy + 2, 2, 2, 'work', 'front', false);
        agentSlots.push({ id: `slot-${i}`, agentId: null, deskX: dx + 1, deskY: dy + 2, standX: dx + 1, standY: dy + 4 });
    }
    add('reception_desk', 25, 3, 4, 2, 'decor', 'front');
    add('plant', 29, 3);
    add('bookshelf', 27, 6, 2, 3, 'decor', 'front');
    add('lamp', 26, 6);
    if (deskRows >= 2) {
        add('plant', 29, 13);
        add('bookshelf', 27, 10, 2, 3, 'decor', 'front');
    }

    // Meeting room (south-west).
    add('whiteboard', 1, meetTop + 1, 4, 2, 'meeting', 'front');
    add('monitor', 11, meetTop + 1, 3, 2, 'meeting', 'front');
    add('desk', 5, meetTop + 5, 6, 3, 'meeting', 'front');
    const meetChairs: Array<[number, number, 'up' | 'down' | 'left' | 'right']> = [
        [6, meetTop + 4, 'down'],
        [9, meetTop + 4, 'down'],
        [6, meetTop + 8, 'up'],
        [9, meetTop + 8, 'up'],
        [4, meetTop + 6, 'right'],
        [11, meetTop + 6, 'left'],
    ];
    for (const [cx, cy, dir] of meetChairs) {
        const pf = dir === 'up' ? 'back' : dir === 'down' ? 'front' : dir;
        add('chair', cx, cy, 1, 1, 'meeting', pf, true);
        teamWorkZones.push({ id: `resort-team-${cx}-${cy}`, x: cx, y: cy, facing: dir, animType: 'sit' });
    }
    add('plant', 1, rows - 3);
    add('lamp', 14, rows - 3);

    // Cafe & designer lounge (south-center).
    add('desk', 17, meetTop + 1, 5, 2, 'pantry', 'back');
    add('coffee_machine', 23, meetTop + 1, 2, 1, 'pantry', 'back');
    add('fridge', 25, meetTop + 1, 2, 3, 'pantry', 'back');
    add('vending_machine', 27, meetTop + 1, 2, 3, 'pantry', 'back');
    add('dining_table', 19, meetTop + 4, 2, 2, 'pantry', 'front');
    add('bar_stool', 18, meetTop + 4, 1, 1, 'pantry', 'right', true, 0);
    add('bar_stool', 21, meetTop + 4, 1, 1, 'pantry', 'left', true, 1);
    restZones.push(
        { id: 'resort-stool-w', type: 'sofa', x: 18, y: meetTop + 4, capacity: 1, animType: 'sit', facing: 'right' },
        { id: 'resort-stool-e', type: 'sofa', x: 21, y: meetTop + 4, capacity: 1, animType: 'sit', facing: 'left' },
    );

    add('sofa', 18, meetTop + 7, 4, 2, 'lounge', 'front');
    for (const ox of [19, 20]) {
        restZones.push({ id: `resort-sofa-${ox}`, type: 'sofa', x: ox, y: meetTop + 8, capacity: 1, animType: 'sit', facing: 'down' });
    }
    add('coffee_table', 19, meetTop + 10, 2, 2, 'lounge', 'front');
    add('chair', 22, meetTop + 10, 2, 2, 'lounge', 'left', true, undefined, '#c86b52');
    restZones.push({ id: 'resort-lchair', type: 'sofa', x: 22, y: meetTop + 10, capacity: 1, animType: 'sit', facing: 'left' });
    add('game_table', 25, meetTop + 8, 3, 2, 'lounge', 'front');
    add('lamp', 17, meetTop + 7);
    add('plant', 28, meetTop + 11);

    // Outdoor North Fountain Garden (y = 2..4).
    add('fountain', 39, 2, 3, 3, 'decor', 'front');
    add('tree', 33, 2, 2, 2, 'decor', 'front', true, 1);
    add('tree', 46, 2, 2, 2, 'decor', 'front', true, 1);
    add('bush', 36, 3, 2, 1, 'decor', 'front');
    add('bush', 43, 3, 2, 1, 'decor', 'front');
    add('lamp', 32, 4);
    add('lamp', 49, 4);

    // Poolside sun loungers & umbrellas along both west & east decks.
    const loungerRows = poolH >= 11 ? [poolY, poolY + 6] : [poolY, poolY + 6];
    const umbRows = poolH >= 11 ? [poolY + 3, poolY + 9] : [poolY + 3];
    for (let i = 0; i < loungerRows.length; i++) {
        const ly = loungerRows[i];
        if (ly + 1 >= poolY + poolH) continue;
        add('sun_lounger', 32, ly, 3, 2, 'lounge', 'right', true, i % 2);
        restZones.push({ id: `resort-lounger-w-${ly}`, type: 'bed', x: 33, y: ly, capacity: 1, animType: 'sleeping', facing: 'right' });
        add('sun_lounger', 47, ly, 3, 2, 'lounge', 'left', true, (i + 1) % 2);
        restZones.push({ id: `resort-lounger-e-${ly}`, type: 'bed', x: 48, y: ly, capacity: 1, animType: 'sleeping', facing: 'left' });
    }
    for (let i = 0; i < umbRows.length; i++) {
        const uy = umbRows[i];
        if (uy + 1 >= pondTop - 1) continue;
        add('umbrella', 32, uy, 2, 2, 'decor', 'front', true, i % 2);
        add('umbrella', 48, uy, 2, 2, 'decor', 'front', true, (i + 1) % 2);
    }

    // Mid-deck poolside cabana lounge (for 4-10 seats where space opens between pool and koi pond).
    if (hasCabana) {
        const cabY = poolY + poolH + 1;
        add('sofa', 39, cabY, 4, 2, 'lounge', 'front', true, undefined, '#c86b52');
        for (const ox of [40, 41]) {
            restZones.push({ id: `resort-cabana-sofa-${ox}`, type: 'sofa', x: ox, y: cabY + 1, capacity: 1, animType: 'sit', facing: 'down' });
        }
        add('coffee_table', 40, cabY + 3, 2, 2, 'lounge', 'front');
        add('chair', 36, cabY + 1, 2, 2, 'lounge', 'right', true);
        restZones.push({ id: 'resort-cabana-w', type: 'sofa', x: 37, y: cabY + 1, capacity: 1, animType: 'sit', facing: 'right' });
        add('chair', 44, cabY + 1, 2, 2, 'lounge', 'left', true);
        restZones.push({ id: 'resort-cabana-e', type: 'sofa', x: 44, y: cabY + 1, capacity: 1, animType: 'sit', facing: 'left' });
        add('lamp', 34, cabY + 1);
        add('lamp', 47, cabY + 1);
        if (pondTop - cabY >= 10) {
            const barY = cabY + 6;
            add('tree', 33, cabY + 4, 2, 2, 'decor', 'front', true, 1);
            add('tree', 47, cabY + 4, 2, 2, 'decor', 'front', true, 1);
            // Poolside tiki bar & outdoor daybeds for large 7-10 seat resorts.
            add('desk', 39, barY, 4, 2, 'pantry', 'front', true, undefined, '#8b5e3c');
            add('bar_stool', 39, barY + 2, 1, 1, 'pantry', 'back', true, 0);
            add('bar_stool', 42, barY + 2, 1, 1, 'pantry', 'back', true, 1);
            restZones.push(
                { id: 'resort-tiki-1', type: 'sofa', x: 39, y: barY + 2, capacity: 1, animType: 'sit', facing: 'up' },
                { id: 'resort-tiki-2', type: 'sofa', x: 42, y: barY + 2, capacity: 1, animType: 'sit', facing: 'up' },
            );
            add('bed', 33, barY + 1, 3, 2, 'lounge', 'right', true, undefined, '#c86b52');
            add('bed', 46, barY + 1, 3, 2, 'lounge', 'left', true, undefined, '#478d91');
            restZones.push(
                { id: 'resort-daybed-w', type: 'bed', x: 34, y: barY + 1, capacity: 1, animType: 'sleeping', facing: 'right' },
                { id: 'resort-daybed-e', type: 'bed', x: 47, y: barY + 1, capacity: 1, animType: 'sleeping', facing: 'left' },
            );
            add('lamp', 37, barY);
            add('lamp', 44, barY);
        }
    }

    // South Koi Pond Garden, Poolside Bistro & Tropical Palms.
    add('dining_table', 32, pondTop + 1, 2, 2, 'pantry', 'front');
    add('bar_stool', 34, pondTop + 1, 1, 1, 'pantry', 'left', true, 0);
    restZones.push({ id: 'resort-patio-stool', type: 'sofa', x: 34, y: pondTop + 1, capacity: 1, animType: 'sit', facing: 'left' });
    add('lamp', 32, pondTop + 3);
    add('bush', 47, pondTop, 2, 1, 'decor', 'front');
    add('tree', 47, pondTop + 2, 2, 2, 'decor', 'front', true, 1);
    add('lamp', 49, pondTop + 1);

    return {
        cols,
        rows,
        tiles,
        props,
        agentSlots,
        restZones,
        teamWorkZones,
        zones,
        walkableMask,
        entrance,
        designVersion: 'warm-office-v1',
        bgColor: '#292c3b',
        floorColor: '#657f8c',
        wallColor: '#f5e3c1',
    };
}
