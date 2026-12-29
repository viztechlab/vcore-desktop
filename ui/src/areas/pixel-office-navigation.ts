import type { SceneDescriptor } from './pixel-scene';

const cache = new WeakMap<SceneDescriptor, boolean[][]>();

/**
 * Movement permission = the authored WALK area plus the WORK seats.
 *
 * A REST spot is deliberately NOT walkable: it sits on the sofa or chair, and
 * stepping onto furniture is exactly what the room editor shows as blocked. Idle
 * rest still works - `findPath` ends a blocked target on the nearest reachable
 * floor tile ("access tile"), and `applyZonePosition` puts the resident on the
 * authored spot the moment the rest pose starts.
 */
export function residentWalkMask(scene: SceneDescriptor): boolean[][] {
    const previous = cache.get(scene);
    if (previous) return previous;
    const mask = scene.walkableMask.map(row => row.slice());
    const allow = (x: number, y: number) => {
        const type = scene.tiles[y]?.[x]?.type;
        if (!type || type === 'wall_h' || type === 'wall_v' || type === 'wall_corner') return;
        if (mask[y]?.[x] !== undefined) mask[y][x] = true;
    };
    for (const slot of scene.agentSlots) allow(slot.deskX, slot.deskY);
    // Rest spots are furniture on EVERY layout. A custom scene marks its rest
    // zone tiles walkable (the zone list is its permission source), so close
    // them here as the last step: the rule has to be identical to the generated
    // office, where the sofa already blocks the tile.
    for (const zone of scene.restZones) {
        if (mask[zone.y]?.[zone.x] !== undefined) mask[zone.y][zone.x] = false;
    }
    // A team work spot is a meeting chair: furniture, exactly like a rest spot.
    // It is claimed for the duration of a task, never walked over.
    for (const zone of scene.teamWorkZones ?? []) {
        if (mask[zone.y]?.[zone.x] !== undefined) mask[zone.y][zone.x] = false;
    }
    cache.set(scene, mask);
    return mask;
}

/**
 * Where a body STANDING ON furniture lands when it steps off, in tiles.
 *
 * A rest spot is not walkable, so a resident lying on one has no floor under it
 * and every direction it tries to walk is blocked at the destination check. In
 * the tuned presets 58 of 113 spots have exactly ONE free neighbour (the rest
 * are sofa, wall or table), and one spot (AUTO_2 18,15) has none - so a hand
 * driven body looks frozen on the sofa. The first manual step is therefore a
 * single hop onto floor: the pressed direction first, then the other orthogonal
 * neighbours, then the nearest free tile in the room.
 *
 * Deliberately a HOP and not a path: it moves one tile, so it can never walk
 * through the furniture the body is standing on. Returns the tile itself when
 * the room has no floor at all.
 */
export function stepOffFurniture(
    mask: boolean[][],
    x: number,
    y: number,
    dir?: { dx: number; dy: number },
): [number, number] {
    const rows = mask.length;
    const cols = mask[0]?.length ?? 0;
    const tx = Math.round(x);
    const ty = Math.round(y);
    const free = (cx: number, cy: number) =>
        cy >= 0 && cy < rows && cx >= 0 && cx < cols && !!mask[cy][cx];
    const candidates: Array<[number, number]> = [];
    if (dir && (dir.dx || dir.dy)) {
        const sx = Math.sign(dir.dx);
        const sy = Math.sign(dir.dy);
        // Straight ahead, then a slide along either axis: a key pressed into the
        // back of the sofa still gets the body off it.
        candidates.push([tx + sx, ty + sy], [tx + sx, ty], [tx, ty + sy]);
    }
    candidates.push([tx, ty - 1], [tx, ty + 1], [tx - 1, ty], [tx + 1, ty]);
    for (const [cx, cy] of candidates) if (free(cx, cy)) return [cx, cy];
    let best: [number, number] = [tx, ty];
    let bestDistance = Infinity;
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
        if (!mask[cy][cx]) continue;
        const d = Math.abs(cx - tx) + Math.abs(cy - ty);
        if (d < bestDistance) { bestDistance = d; best = [cx, cy]; }
    }
    return best;
}

/**
 * Tile a resident occupies after standing up. On floor it is its own tile; on a
 * rest spot (or a work seat switched off) it is the hop from
 * `stepOffFurniture`, so a body that gets up from furniture lands somewhere it
 * can walk away from instead of standing on the cushions with every direction
 * blocked.
 */
export function standingTile(scene: SceneDescriptor, x: number, y: number): [number, number] {
    const mask = residentWalkMask(scene);
    const tx = Math.round(x);
    const ty = Math.round(y);
    if (mask[ty]?.[tx]) return [tx, ty];
    return stepOffFurniture(mask, x, y);
}
