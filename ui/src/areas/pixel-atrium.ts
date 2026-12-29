import type { Prop, SceneDescriptor } from './pixel-scene';

/** Two workstation wings around a planted central aisle. Furniture footprints
 * define navigation. No capacity-specific hand painted masks are required. */
export function generateAtrium(count: number, open: boolean): SceneDescriptor {
    const cols = 40;
    const center = cols / 2;
    const banks = Math.ceil(count / 4);
    const rows = 18 + banks * 6;
    const scene: SceneDescriptor = {
        cols, rows, designVersion: 'warm-office-v1',
        bgColor: '#282c3c', floorColor: '#657f8c', wallColor: '#f5e3c1',
        tiles: Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ type: 'floor' }))),
        walkableMask: Array.from({ length: rows }, () => Array<boolean>(cols).fill(true)),
        entrance: { x: center - 1, y: rows - 1 },
        agentSlots: [], restZones: [], teamWorkZones: [], props: [],
        rooms: [
            { id: 'pantry', label: 'CAFE', x: 1, y: 2, width: 11, height: 10 },
            { id: 'meeting', label: 'FORUM', x: 13, y: 2, width: 14, height: 10 },
            { id: 'lounge', label: 'LIBRARY', x: 28, y: 2, width: 11, height: 10 },
            { id: 'atrium', label: 'ATRIUM', x: 16, y: 15, width: 8, height: rows - 17 },
        ],
    };
    const { tiles, walkableMask: mask, props } = scene;
    const wall = (x: number, y: number, vertical = false) => {
        tiles[y][x].type = vertical ? 'wall_v' : 'wall_h';
        mask[y][x] = false;
    };
    for (let x = 0; x < cols; x++) {
        wall(x, 0);
        wall(x, 1);
        if (x === center || x === center - 1) tiles[rows - 1][x].type = 'door';
        else wall(x, rows - 1);
    }
    for (let y = 0; y < rows; y++) {
        wall(0, y, true);
        wall(cols - 1, y, true);
        if (y <= (open ? 5 : 12)) for (const x of [12, 27]) wall(x, y, true);
    }
    if (!open) for (let x = 13; x < 27; x++) {
        if (x >= 18 && x <= 21) tiles[12][x].type = 'door';
        else {
            wall(x, 12);
            mask[11][x] = false;
        }
    }
    function add(type: Prop['type'], x: number, y: number, width = 1, height = 1,
        role: Prop['role'] = 'decor', facing: Prop['facing'] = 'front') {
        const prop: Prop = { type, x, y, width, height, role, facing };
        props.push(prop);
        if (role !== 'work' || type !== 'chair') {
            for (let j = y; j < y + height; j++) mask[j].fill(false, x, x + width);
        }
        return prop;
    }
    const bench = (x: number, y: number) => {
        add('sofa', x, y, 6, 2, 'lounge', 'back');
        for (const dx of [1, 3, 5]) scene.restZones.push({
            id: 'bench-' + x + '-' + dx, x: x + dx, y: y + 1, type: 'sofa', capacity: 1, animType: 'sit', facing: 'down',
        });
    };
    add('desk', 2, 3, 6, 2, 'pantry', 'back');
    add('coffee_machine', 3, 2, 2, 1, 'pantry', 'back');
    add('fridge', 9, 2, 2, 3, 'pantry', 'back');
    bench(3, 7);
    add('coffee_table', 5, 10, 2, 2);
    add('monitor', 15, 2, 4, 2, 'meeting');
    add('whiteboard', 20, 2, 5, 2, 'meeting');
    add('desk', 18, 5, 4, 5, 'meeting');
    for (const x of [16, 23]) for (const y of [5, 7, 9]) {
        const facing = x < center ? 'right' : 'left';
        add('chair', x, y, 1, 1, 'meeting', facing);
        scene.teamWorkZones!.push({ id: 'forum-' + x + '-' + y, x, y, animType: 'sit', facing });
    }
    for (const x of [29, 32, 35]) add('bookshelf', x, 2, 2, 3);
    bench(30, 6);
    add('coffee_table', 32, 9, 3, 2);
    for (const x of [2, 37]) add('plant', x, 10);
    for (let i = 0; i < count; i++) {
        const x = [4, 32, 11, 25][i % 4];
        const y = 15 + Math.floor(i / 4) * 6;
        add('desk', x, y, 4, 2, 'work').variant = i % 4;
        add('chair', x + 1, y + 2, 2, 2, 'work');
        scene.agentSlots.push({ id: 'slot-' + i, deskX: x + 1, deskY: y + 2, standX: x + 1, standY: y + 4 });
    }
    for (let i = 0; i < banks; i++) {
        for (const x of [2, 37]) {
            add('bookshelf', x, 15 + i * 6, 1, 3);
            if (i === banks - 1) add('plant', x, 18 + i * 6);
        }
        if (i === 0) for (const x of [17, 22]) add('plant', x, 16 + i * 6);
    }
    return scene;
}
