import { generateScene, renderScene, type SceneDescriptor } from './pixel-scene';

import { generateAtrium } from './pixel-atrium';
import { generateLoftScene, generateRooftopScene, generateZenScene } from './pixel-presets';
import { generateResortScene } from './pixel-resort';

export type Studio = NonNullable<SceneDescriptor['studio']>;
export type FloorPlan = Studio & { seats: number };
export const themes = ['harbor', 'grove', 'dusk', 'midnight'] as const;

export function levels(root: SceneDescriptor) {
    return [root, ...(root.upperFloors ?? [])];
}

export function capacity(root: SceneDescriptor) {
    return levels(root).reduce((sum, level) => sum + level.agentSlots.length, 0);
}

export function assemble(floors: SceneDescriptor[]): SceneDescriptor {
    const first = { ...floors[0] };
    delete first.upperFloors;
    if (floors.length > 1) first.upperFloors = floors.slice(1);
    return first;
}

export function standardPlan(index: number, seats = 10): FloorPlan {
    return { seats, plan: seats >= 3 ? 'atrium' : 'classic', name: 'Floor ' + (index + 1), theme: themes[index % themes.length], mirror: index % 2 === 1, terrace: false, openPlan: false };
}

export function buildFloor({ seats, ...studio }: FloorPlan) {
    const atrium = studio.plan === 'atrium' && seats >= 3;
    const resort = studio.plan === 'resort';
    const rooftop = studio.plan === 'rooftop';
    const zen = studio.plan === 'zen';
    const loft = studio.plan === 'loft';
    const floor = resort ? generateResortScene(seats, studio.openPlan ?? false)
        : rooftop ? generateRooftopScene(seats)
        : zen ? generateZenScene(seats)
        : loft ? generateLoftScene(seats, studio.openPlan ?? false)
        : atrium ? generateAtrium(seats, studio.openPlan ?? false)
        : generateScene(seats);
    floor.studio = studio;
    if (studio.openPlan && !atrium && !resort && !rooftop && !zen && !loft) {
        // Open the private suites onto the main aisle. Keep the meeting room
        // enclosed and restore the clearance row reserved for raised plaster.
        for (const room of floor.rooms ?? []) {
            if (!room.id.startsWith('manager')) continue;
            const y = room.y + room.height;
            for (let x = room.x; x < room.x + room.width; x++) {
                floor.tiles[y][x] = { type: 'floor' };
                floor.walkableMask[y][x] = true;
                floor.walkableMask[y - 1][x] = true;
            }
        }
    }
    if (studio.mirror) {
        const flip = (x: number, width = 1) => floor.cols - width - x;
        const reflect = (item: { x: number; width?: number; facing?: string }) => {
            item.x = flip(item.x, item.width);
            if (item.facing === 'left') item.facing = 'right';
            else if (item.facing === 'right') item.facing = 'left';
        };
        for (const row of floor.tiles) row.reverse();
        for (const row of floor.walkableMask) row.reverse();
        floor.rooms?.forEach(reflect);
        floor.zones?.forEach(reflect);
        floor.props.forEach(reflect);
        floor.restZones.forEach(reflect);
        floor.teamWorkZones?.forEach(reflect);
        for (const seat of floor.agentSlots) {
            seat.deskX = flip(seat.deskX, 2);
            seat.standX = flip(seat.standX, 2);
        }
        if (floor.entrance) floor.entrance.x = flip(floor.entrance.x, 2);
    }
    if (studio.terrace && floor.entrance) {
        // Extend the south door into a garden. Keep every tuned interior tile intact.
        const y = floor.rows;
        const width = floor.cols;
        floor.rooms?.push({ id: 'garden', label: 'GARDEN', x: 1, y, width: width - 2, height: 6 });
        for (let j = 0; j < 7; j++) {
            floor.tiles.push(Array.from({ length: width }, (_, x) => ({
                type: x === 0 || x === width - 1 ? 'wall_v' : j < 6 ? 'floor'
                    : x === floor.entrance!.x || x === floor.entrance!.x + 1 ? 'door' : 'wall_h',
            })));
            floor.walkableMask.push(floor.tiles[y + j].map(t => t.type === 'floor' || t.type === 'door'));
        }
        floor.rows += 7;
        floor.entrance.y += 7;
        for (const x of [2, width - 6]) {
            floor.props.push({ type: 'sofa', facing: 'front', x, y: y + 2, width: 4, height: 2 });
            for (const dx of [1, 2]) floor.restZones.push({ id: 'garden-' + (x + dx), x: x + dx, y: y + 3, type: 'sofa', capacity: 1, facing: 'down', animType: 'sit' });
            for (const row of [2, 3]) floor.walkableMask[y + row].fill(false, x, x + 4);
        }
        for (let x = 2; x < width - 1; x += 7) {
            if (Math.abs(x - floor.entrance.x) < 3) continue;
            floor.props.push({ type: 'plant', facing: 'front', x, y, width: 1, height: 1 });
            floor.walkableMask[y][x] = false;
        }
    }
    if (studio.greenery === 'minimal') {
        floor.props = floor.props.filter(prop => {
            if (prop.type !== 'plant') return true;
            floor.walkableMask[prop.y][prop.x] = true;
            return false;
        });
    } else if (studio.greenery === 'lush') {
        // Only fill free wall niches away from workstations and doorways.
        for (let y = 4; y < floor.rows - 4; y += 5) {
            for (const x of [1, floor.cols - 2]) {
                if (!floor.walkableMask[y][x] || !floor.walkableMask[y][x === 1 ? 2 : x - 1]) continue;
                if (floor.agentSlots.some(slot => Math.abs(x - slot.standX) < 2 && Math.abs(y - slot.standY) < 3)) continue;
                if ([...floor.restZones, ...(floor.teamWorkZones ?? [])].some(z => Math.abs(x - z.x) + Math.abs(y - z.y) < 2)) continue;
                floor.props.push({ type: 'plant', facing: 'front', x, y, width: 1, height: 1 });
                floor.walkableMask[y][x] = false;
            }
        }
    }
    return floor;
}

export function buildOffice(count: number) {
    return assemble(Array.from({ length: Math.ceil(count / 10) }, (_, i) => buildFloor(standardPlan(i, Math.min(10, count - i * 10)))));
}

export function withLanding(floor: SceneDescriptor): SceneDescriptor {
    if (floor.entrance) return floor;
    // Manually painted areas have no built-in lift. Use the bottom-most
    // clear walk tile instead of changing their sprites or collision grid.
    const blocked = [...floor.restZones, ...(floor.teamWorkZones ?? [])];
    for (let y = floor.rows - 1; y >= 0; y--) {
        const x = floor.walkableMask[y]?.findIndex((open, col) => open && !blocked.some(z => z.x === col && z.y === y));
        if (x >= 0) return { ...floor, entrance: { x, y } };
    }
    return floor;
}

/** A single clock shared by viewers. Visits never write to the desk roster. */
export function officeTrips(floors: SceneDescriptor[], slots: { slotIndex: number; assistantId: string | null; agentId: string | null }[], busy: Set<string>, seconds: number) {
    const trips = new Map<string, { floor: number; leaving: boolean; home: number }>();
    const phase = seconds % 60;
    if (floors.length < 2 || phase < 10 || phase >= 55) return trips;
    const cycle = Math.floor(seconds / 60);
    // One floor sends a visitor per cycle so two floors never "swap" bodies at the elevator at the same instant.
    const home = cycle % floors.length;
    const floor = floors[home];
    const start = floors.slice(0, home).reduce((sum, f) => sum + f.agentSlots.length, 0);
    const end = start + floor.agentSlots.length;
    const seen = new Set<string>();
    const people: string[] = [];
    for (const slot of slots) {
        const id = slot.agentId || slot.assistantId;
        if (!id || slot.slotIndex < start || slot.slotIndex >= end || seen.has(id)) continue;
        seen.add(id);
        people.push(id);
    }
    if (!people.length) return trips;
    const turn = Math.floor(cycle / floors.length);
    const id = people[turn % people.length];
    const destination = (home + 1 + turn % (floors.length - 1)) % floors.length;
    if (!id || busy.has(id) || !floor.entrance || !floors[destination].entrance) return trips;
    trips.set(id, { home, floor: phase < 25 ? home : destination, leaving: phase < 25 || phase >= 45 });
    return trips;
}

// Only keep the active background. Residents animate every frame, while
// monitors, koi and the elevator change four times a second.
export function createOfficePainter() {
    let cached: { scene: SceneDescriptor; frame: number; highlight?: string; canvas: HTMLCanvasElement } | undefined;
    return (ctx: CanvasRenderingContext2D, scene: SceneDescriptor, scale: number, frame: number, highlight?: string) => {
        if (!scene.studio) {
            renderScene(ctx, scene, 0, 0, scale, frame, highlight);
            return;
        }
        const canvas = cached?.canvas ?? document.createElement('canvas');
        if (cached?.scene !== scene || cached.frame !== frame || cached.highlight !== highlight
            || canvas.width !== ctx.canvas.width || canvas.height !== ctx.canvas.height) {
            if (canvas.width !== ctx.canvas.width) canvas.width = ctx.canvas.width;
            if (canvas.height !== ctx.canvas.height) canvas.height = ctx.canvas.height;
            const background = canvas.getContext('2d');
            if (!background) {
                renderScene(ctx, scene, 0, 0, scale, frame, highlight);
                return;
            }
            renderScene(background, scene, 0, 0, scale, frame, highlight);
            cached = { scene, frame, highlight, canvas };
        }
        ctx.drawImage(canvas, 0, 0);
    };
}
