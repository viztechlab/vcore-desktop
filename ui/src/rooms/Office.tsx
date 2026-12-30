import { sortedCopy } from '../lib/array-order';
import { useCommittedRef } from '../lib/use-committed-ref';
import {req as musicRequest} from '../lib/api';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsUp, Crosshair, LocateFixed, Minus, Plus, Scan, Smile } from 'lucide-react';
import { buildOffice, createOfficePainter, levels, withLanding } from '../areas/office-building';
import { type SceneDescriptor, findPath } from '../areas/pixel-scene';
import { residentWalkMask, standingTile, stepOffFurniture } from '../areas/pixel-office-navigation';
import { navigationBounds } from '../areas/pixel-navigation-bounds';
import { DEFAULT_BEHAVIOR_CONFIG, type AgentBehaviorConfig } from '../areas/agent-behavior';
import { renderWorkChair } from '../areas/pixel-office';
import {
  RESIDENT_SCALE,
  RESIDENT_TILE,
  REST_SEAT_LIFT,
  blitWorld,
  drawResidentOverlays,
  drawResidentSprite,
  residentsInDepthOrder,
  restSeatNudge,
  type ResidentKind,
  type ResidentVisualState,
  type SceneView,
} from '../areas/pixel-resident';
import {
  CHATTER_MAX_VISIBLE,
  ambientBubble,
  chatBubble,
  nextChatterDelay,
  nextRestChatterDelay,
  restBubble,
  type ChatterBubble,
} from '../areas/pixel-chatter';
import {
  AvatarAnimator,
  EMOTE_GROUPS,
  JUMP_DURATION_MS,
  paletteFromNameV3,
  type AnimationName,
  type AvatarPalette,
} from '../lib/pixel-avatar';
import type { CustomLayout } from '../areas/CustomLayoutEditor';
import type { Info, Act } from './Rooms';
import { Combobox } from '../components/ui/Combobox';
import { readRoomFollow, readRoomView, writeRoomFollow, writeRoomView } from '../lib/ui-state';

/* ═══════════════════════════════════════════════════════════════════════════
 * Rooms scene engine - a port of Cowork web's `SceneStudio` simulation
 * (SceneStudio): continuous RAF motion in fractional tiles, the resident
 * behaviour ladder (work at the desk while a run is busy, otherwise pace /
 * rest / think / emote / stand around), and the same world-canvas render
 * pipeline the Working Area preview uses (1:1 world -> blit at zoom/pan ->
 * nameplates in device pixels).
 * ═══════════════════════════════════════════════════════════════════════════ */

/** The four cardinal facings a resident sprite can face. */
export type Facing = 'up' | 'down' | 'left' | 'right';

const T = RESIDENT_TILE; // 32 world px per tile (RESIDENT_SCALE 2)
/** Movement speed multiplier while rushing to a desk (web `RUSH_SPEED`). */
const RUSH_SPEED = 1.6;
/** WASD manual drive speed multiplier (web `MANUAL_SPEED`). */
const MANUAL_SPEED = 1.5;
/** Keys that drive the focused resident; Shift rides alongside, not a direction. */
const DRIVE_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
const NO_DIR = { dx: 0, dy: 0 };
/** How long a chosen emote plays before the resident returns to its pose. */
const EMOTE_MS = 4000;
/** Remote body easing (web `lib/pixel-net-position.ts`). */
const NET_TAU_MS = 80;
const NET_SNAP_TILES = 2.5;
const NET_ARRIVE_TILES = 0.015;
/** Zoom range: fit-to-container floor up to 400 %, fit never below 20 %. */
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;

/** Cardinal facing for a movement delta - web cowork `dirFromDelta`. */
export function facingFromDelta(dx: number, dy: number): Facing {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/** Idle pose for a facing ('down' has no prefix - front idle is `idle`). */
export function idleAnimFor(facing: Facing): AnimationName {
  return facing === 'down' ? 'idle' : (`idle_${facing}` as AnimationName);
}

/** Movement animation for a delta - web cowork `moveAnim` (carry > rush > walk). */
export function moveAnimFor(dx: number, dy: number, rush = false, carry = false): AnimationName {
  const prefix = carry ? 'carry_' : rush ? 'rushing_' : 'walk_';
  if (Math.abs(dx) > Math.abs(dy)) return (prefix + (dx > 0 ? 'right' : 'left')) as AnimationName;
  return (prefix + (dy > 0 ? 'down' : 'up')) as AnimationName;
}

/** Walking / rushing gait for a facing. */
export function gaitAnimFor(facing: Facing, rush = false): AnimationName {
  return moveAnimFor(facing === 'left' ? -1 : facing === 'right' ? 1 : 0, facing === 'up' ? -1 : facing === 'down' ? 1 : 0, rush);
}

/**
 * Pose of a rest spot (web cowork `restAnimFor`): the zone PAINTS it
 * (`animType` / `facing`), so a spot tuned as a chair sits and one tuned as a
 * bed sleeps. `sleeping` is the fallback for a zone that carries no pose.
 */
export function restAnimFor(zone: { animType?: string; facing?: string }): AnimationName {
  const kind = zone.animType ?? 'sleeping';
  const dir = (zone.facing ?? 'down') as Facing;
  if (kind === 'sleeping') return 'sleeping';
  if (kind === 'sit') return (`sit_${dir}`) as AnimationName;
  return idleAnimFor(dir);
}

/** Pose a person shows by presence status (web `personAnimation`). */
function personAnimation(status: 'online' | 'idle' | 'dnd' | 'offline', facing: Facing): AnimationName {
  if (status === 'offline') return 'offline';
  if (status === 'idle') return 'sleeping';
  if (status === 'dnd') return 'idle';
  return idleAnimFor(facing);
}

/**
 * What a resident seated at slot `index` plays (web cowork parity): a custom
 * layout paints the pose on its work zone tile (`animType` / `facing`), a
 * generated office keeps the seat's own facing (`sit_<facing>`), and a legacy
 * scene without warm-office art falls back to `working`.
 */
export function workingAnimFor(scene: SceneDescriptor, slotIndex: number): AnimationName {
  const custom = (scene as SceneDescriptor & { customLayout?: CustomLayout }).customLayout;
  if (custom) {
    const tile = custom.zoneTiles.filter((z) => z.zone === 'work')[slotIndex];
    const kind = tile?.animType ?? 'sit';
    const dir = (tile?.facing ?? 'down') as Facing;
    return kind === 'sit' ? ((`sit_${dir}`) as AnimationName) : idleAnimFor(dir);
  }
  const dir = (scene.agentSlots[slotIndex]?.facing ?? 'up') as Facing;
  return scene.designVersion === 'warm-office-v1' ? ((`sit_${dir}`) as AnimationName) : 'working';
}

/** Direction vector for the keys held right now, or null when none is. */
function dirFromKeys(keys: Set<string>): { dx: number; dy: number } | null {
  let dx = 0;
  let dy = 0;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
  if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (keys.has('w') || keys.has('arrowup')) dy -= 1;
  if (keys.has('s') || keys.has('arrowdown')) dy += 1;
  return dx || dy ? { dx, dy } : null;
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function weightedRandom<T>(options: Array<[T, number]>): T {
  const total = options.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [val, w] of options) {
    r -= w;
    if (r <= 0) return val;
  }
  return options[options.length - 1][0];
}

/** True when the tile is inside the room and part of the walk mask. */
function canStand(scene: SceneDescriptor, x: number, y: number): boolean {
  const c = Math.round(x);
  const r = Math.round(y);
  const [minX, minY, maxX, maxY] = navigationBounds(scene);
  if (c < minX || c > maxX || r < minY || r > maxY) return false;
  return !!residentWalkMask(scene)[r]?.[c];
}

/** Random wander target around (x, y), clamped to the grid (web `wanderTarget`). */
function wanderTarget(scene: SceneDescriptor, x: number, y: number, rangeX: number, rangeY: number): [number, number] {
  const [minX, minY, maxX, maxY] = navigationBounds(scene);
  const tx = Math.round(x + randomBetween(-rangeX, rangeX));
  const ty = Math.round(y + randomBetween(-rangeY, rangeY));
  return [Math.max(minX, Math.min(maxX, tx)), Math.max(minY, Math.min(maxY, ty))];
}

/** Route to a rest spot: walk the last step ONTO the furniture when possible. */
function restRoute(scene: SceneDescriptor, fromX: number, fromY: number, zone: { x: number; y: number }): Array<[number, number]> {
  const mask = residentWalkMask(scene);
  const onto = findPath(mask, fromX, fromY, zone.x, zone.y, { allowBlockedTarget: true });
  return onto.length > 0 ? onto : findPath(mask, fromX, fromY, zone.x, zone.y);
}

/** Route OUT of a rest spot (a body on furniture steps onto the nearest floor). */
function leaveRoute(scene: SceneDescriptor, fromX: number, fromY: number, targetX: number, targetY: number): Array<[number, number]> {
  const mask = residentWalkMask(scene);
  const out = findPath(mask, fromX, fromY, targetX, targetY, { allowBlockedStart: true });
  return out.length > 0 ? out : findPath(mask, fromX, fromY, targetX, targetY);
}

type Behavior =
  | { kind: 'working' }
  | { kind: 'walking'; path: Array<[number, number]>; pathIdx: number; target: Behavior; rush?: boolean }
  | { kind: 'idle_stand'; timer: number }
  | { kind: 'idle_rest'; restX: number; restY: number; restAnim: AnimationName }
  | { kind: 'idle_pace'; path: Array<[number, number]>; pathIdx: number; laps: number }
  | { kind: 'forced_rest'; restX: number; restY: number; restAnim: AnimationName };

/** Resting, or on the way to a rest spot. */
function isRestBehavior(b: Behavior): boolean {
  if (b.kind === 'idle_rest' || b.kind === 'forced_rest') return true;
  return b.kind === 'walking' && (b.target.kind === 'idle_rest' || b.target.kind === 'forced_rest');
}

/** Rest spots somebody else is using - or is already walking to. */
function takenRestSpots(bodies: Iterable<Body>, exceptId: string): Set<string> {
  const taken = new Set<string>();
  for (const s of bodies) {
    if (s.id === exceptId) continue;
    const b = s.behavior;
    if (b.kind === 'idle_rest' || b.kind === 'forced_rest') taken.add(`${b.restX},${b.restY}`);
    else if (b.kind === 'walking' && (b.target.kind === 'idle_rest' || b.target.kind === 'forced_rest')) {
      taken.add(`${b.target.restX},${b.target.restY}`);
    }
  }
  return taken;
}

function nearestRestZone(scene: SceneDescriptor, x: number, y: number, taken: Set<string>) {
  const zones = scene.restZones ?? [];
  const distance = (z: { x: number; y: number }) => Math.abs(z.x - x) + Math.abs(z.y - y);
  const sorted = sortedCopy(zones, (a, b) => distance(a) - distance(b));
  return sorted.find((z) => !taken.has(`${z.x},${z.y}`)) ?? sorted[0] ?? null;
}

type NetTarget = { x: number; y: number; facing: Facing; emote?: string };

type BodyKind = 'assistant' | 'agent' | 'self' | 'user';

type Body = {
  id: string;
  kind: BodyKind;
  name: string;
  palette: AvatarPalette;
  paletteKey: string;
  animator: AvatarAnimator;
  x: number;
  y: number;
  facing: Facing;
  /** Assistant/agent: a run is busy for this body (working at the desk). */
  isRunning: boolean;
  /** What the latest room poll says (busy codes). */
  wantRunning: boolean;
  code?: string;
  behavior: Behavior;
  emote: { name: AnimationName; ms: number } | null;
  jump: { ms: number; facing: Facing; move: boolean; run: boolean } | null;
  manual: { dx: number; dy: number; run?: boolean } | null;
  manualSit: Facing | null;
  manualCarry: boolean;
  manualRest: boolean;
  seatLift?: number;
  seatNudge?: { dx: number; dy: number } | undefined;
  behaviorConfig: AgentBehaviorConfig;
  /** Local slot index (scene.agentSlots) this body's desk is, or null. */
  deskSlot: number | null;
  /** Somebody else's body: the last position their desktop reported. */
  net: NetTarget | null;
  presence: 'online' | 'offline';
  bubble: ChatterBubble | null;
  chatterIn: number;
  lastChatter?: string;
};

type Sim = {
  scene: SceneDescriptor | null;
  bodies: Map<string, Body>;
  rosterKey: string;
  last: number;
  lastPublished: string;
};

function paintKind(b: Body): ResidentKind {
  if (b.kind === 'assistant') return 'assistant';
  if (b.kind === 'agent') return 'agent';
  return 'user';
}

function makeBody(init: Partial<Body> & Pick<Body, 'id' | 'kind' | 'name' | 'palette' | 'x' | 'y'>): Body {
  const palette = init.palette;
  return {
    facing: 'down',
    isRunning: false,
    wantRunning: false,
    behavior: { kind: 'idle_stand', timer: randomBetween(500, 2000) },
    emote: null,
    jump: null,
    manual: null,
    manualSit: null,
    manualCarry: false,
    manualRest: false,
    behaviorConfig: DEFAULT_BEHAVIOR_CONFIG,
    deskSlot: null,
    net: null,
    presence: 'online',
    bubble: null,
    chatterIn: randomBetween(4000, 16000),
    paletteKey: '',
    ...init,
    palette,
    animator: init.animator ?? new AvatarAnimator(palette),
  } as Body;
}

/* ── Movement / per-frame behaviour (ported from web SceneStudio) ──────────── */

/** WASD/arrow drive of one body: continuous, per-axis collision (wall slide). */
function driveManual(
  s: Body,
  scene: SceneDescriptor,
  dt: number,
  dir: { dx: number; dy: number; run?: boolean },
  animate = true,
): void {
  const run = !!dir.run;
  if (s.manualSit) {
    if (dir.dx || dir.dy) s.facing = facingFromDelta(dir.dx, dir.dy);
    s.animator.setAnimation(`sit_${s.facing ?? 'down'}` as AnimationName);
    // Keep resetting the idle timer: a seated resident must not wander off.
    s.behavior = { kind: 'idle_stand', timer: 3000 };
    return;
  }
  // Standing ON furniture (a rest spot): the first manual step is a HOP to floor.
  const mask = residentWalkMask(scene);
  if (!mask[Math.round(s.y)]?.[Math.round(s.x)]) {
    const [hopX, hopY] = stepOffFurniture(mask, s.x, s.y, dir);
    if (hopX !== Math.round(s.x) || hopY !== Math.round(s.y)) {
      s.x = hopX;
      s.y = hopY;
      s.facing = facingFromDelta(dir.dx, dir.dy);
      if (animate) s.animator.setAnimation(moveAnimFor(dir.dx, dir.dy, run, !!s.manualCarry));
      s.behavior = { kind: 'idle_stand', timer: 3000 };
      return;
    }
  }
  const step = s.behaviorConfig.walkSpeed * MANUAL_SPEED * (run ? RUSH_SPEED : 1) * dt;
  let nx = s.x + dir.dx * step;
  let ny = s.y + dir.dy * step;
  if (!canStand(scene, nx, s.y)) nx = s.x;
  if (!canStand(scene, s.x, ny)) ny = s.y;
  s.x = nx;
  s.y = ny;
  s.facing = facingFromDelta(dir.dx, dir.dy);
  if (animate) s.animator.setAnimation(moveAnimFor(dir.dx, dir.dy, run, !!s.manualCarry));
  // Drop any stale path so the agent idles when the keys are released.
  s.behavior = { kind: 'idle_stand', timer: 3000 };
}

/** Space: the jump arc uses the same collision as walking; only the sprite rises. */
function advanceManualJump(s: Body, scene: SceneDescriptor, dt: number): boolean {
  const jump = s.jump;
  if (!jump) return false;
  if (s.isRunning || s.emote || s.manualSit || s.manualRest || s.net) {
    s.jump = null;
    return false;
  }
  s.facing = jump.facing;
  if (jump.move) {
    const dx = jump.facing === 'left' ? -1 : jump.facing === 'right' ? 1 : 0;
    const dy = jump.facing === 'up' ? -1 : jump.facing === 'down' ? 1 : 0;
    driveManual(s, scene, Math.min(dt, jump.ms), { dx, dy, run: jump.run }, false);
  }
  s.behavior = { kind: 'idle_stand', timer: 3000 };
  s.animator.setAnimation(`jump_${jump.facing}` as AnimationName);
  const ms = jump.ms - dt;
  s.jump = ms > 0 ? { ...jump, ms } : null;
  return true;
}

function stepTowardNet(s: Body, target: NetTarget, dt: number) {
  const dx = target.x - s.x;
  const dy = target.y - s.y;
  const dist = Math.hypot(dx, dy);
  if (dist > NET_SNAP_TILES) return { x: target.x, y: target.y, facing: target.facing, moving: false, dx, dy };
  if (dist <= NET_ARRIVE_TILES) return { x: target.x, y: target.y, facing: target.facing, moving: false, dx: 0, dy: 0 };
  const k = 1 - Math.exp(-Math.max(0, dt) / NET_TAU_MS);
  const stepX = dx * k;
  const stepY = dy * k;
  return {
    x: s.x + stepX,
    y: s.y + stepY,
    moving: Math.abs(stepX) + Math.abs(stepY) > 0,
    facing: facingFromDelta(dx, dy),
    dx: stepX,
    dy: stepY,
  };
}

/** Snap a seated / resting body onto the furniture it occupies. */
function applyZonePosition(s: Body, scene: SceneDescriptor): void {
  const b = s.behavior;
  if (b.kind === 'working') {
    const slot = s.deskSlot != null ? scene.agentSlots[s.deskSlot] : undefined;
    if (slot) {
      s.x = slot.deskX;
      s.y = slot.deskY;
    }
  } else if (b.kind === 'idle_rest' || b.kind === 'forced_rest') {
    s.x = b.restX;
    s.y = b.restY;
  }
}

type FrameCtx = {
  occupiedRest: Set<string>;
  visibleBubbles: number;
  /** Facing / drive vector the focused body gets this frame (null = no keys). */
  focusId: string | null;
  move: { dx: number; dy: number; run?: boolean } | null;
};

function updateBody(s: Body, scene: SceneDescriptor, dt: number, ctx: FrameCtx): void {
  const cfg = s.behaviorConfig;
  s.seatLift = undefined;
  s.seatNudge = undefined;

  if (advanceManualJump(s, scene, dt)) {
    // The jump owns this frame; ordinary movement resumes after landing.
  } else if (s.emote) {
    s.animator.setAnimation(s.emote.name);
    const left = s.emote.ms - dt;
    s.emote = left > 0 ? { name: s.emote.name, ms: left } : null;
  } else if (s.manual) {
    driveManual(s, scene, dt, s.manual);
  } else if (s.net) {
    // Somebody else's body: ease toward the last position their desktop sent.
    const step = stepTowardNet(s, s.net, dt);
    s.x = step.x;
    s.y = step.y;
    s.facing = step.facing;
    const pose = s.net.emote ? (s.net.emote as AnimationName) : null;
    s.animator.setAnimation(
      step.moving
        ? moveAnimFor(step.dx, step.dy, false, (pose ?? '').startsWith('carry'))
        : pose ?? personAnimation(s.presence, step.facing),
    );
    if (s.behavior.kind !== 'idle_stand') s.behavior = { kind: 'idle_stand', timer: 4000 };
  } else if (
    s.kind === 'user' ||
    (s.kind === 'self' &&
      s.behavior.kind !== 'walking' &&
      s.behavior.kind !== 'idle_rest' &&
      s.behavior.kind !== 'forced_rest')
  ) {
    // A person never works and never wanders: presence picks the pose.
    if (s.behavior.kind !== 'idle_stand') s.behavior = { kind: 'idle_stand', timer: 4000 };
    s.animator.setAnimation(
      s.manualCarry ? (`carry_${s.facing ?? 'down'}` as AnimationName) : personAnimation(s.presence, s.facing),
    );
  } else {
    const b = s.behavior;
    if (b.kind === 'walking') {
      // A pose may start on furniture; enter the route at its free access tile.
      if (b.pathIdx === 0 && b.path[0] && !residentWalkMask(scene)[Math.round(s.y)]?.[Math.round(s.x)]) {
        [s.x, s.y] = b.path[0];
      }
      const target = b.path[b.pathIdx];
      if (!target) {
        s.behavior = b.target;
      } else {
        const [tx, ty] = target;
        const dx = tx - s.x;
        const dy = ty - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const step = cfg.walkSpeed * (b.rush ? RUSH_SPEED : 1) * dt;
        if (dist <= step) {
          s.x = tx;
          s.y = ty;
          const nextIdx = b.pathIdx + 1;
          s.behavior = nextIdx >= b.path.length ? b.target : { ...b, pathIdx: nextIdx };
        } else {
          s.x += (dx / dist) * step;
          s.y += (dy / dist) * step;
        }
        s.facing = facingFromDelta(dx, dy);
        s.animator.setAnimation(moveAnimFor(dx, dy, !!b.rush, !!s.manualCarry));
      }
    } else if (b.kind === 'working') {
      s.animator.setAnimation(workingAnimFor(scene, s.deskSlot ?? 0));
    } else if (b.kind === 'idle_stand') {
      // Idle faces wherever the agent last walked (not always front).
      if (s.manualCarry) s.animator.setAnimation(`carry_${s.facing ?? 'down'}` as AnimationName);
      else if (s.animator.anim !== 'thinking') s.animator.setAnimation(idleAnimFor(s.facing ?? 'down'));
      if (s.kind === 'self') {
        // My own body never picks idle activities on its own (no auto-pacing):
        // it only runs this ladder while a manual rest is in flight.
        s.behavior = { kind: 'idle_stand', timer: 3000 };
        applyZonePosition(s, scene);
        s.animator.update(dt);
        return;
      }
      const newTimer = b.timer - dt;
      if (newTimer <= 0) {
        const choice = weightedRandom<string>([
          ['pace', cfg.paceChance],
          ['rest', cfg.restChance],
          ['think', cfg.thinkChance],
          ['emote', cfg.emoteChance ?? 0],
          ['stand', cfg.standChance],
        ]);
        if (choice === 'pace') {
          const [targetX, targetY] = wanderTarget(scene, s.x, s.y, 4, 3);
          const path = leaveRoute(scene, Math.round(s.x), Math.round(s.y), targetX, targetY);
          s.behavior =
            path.length > 1
              ? { kind: 'idle_pace', path, pathIdx: 0, laps: 1 }
              : { kind: 'idle_stand', timer: randomBetween(1000, 3000) };
        } else if (choice === 'rest' && (scene.restZones?.length ?? 0) > 0) {
          const available = (scene.restZones ?? []).filter((z) => !ctx.occupiedRest.has(`${z.x},${z.y}`));
          if (available.length === 0) {
            s.behavior = { kind: 'idle_stand', timer: randomBetween(1000, 3000) };
          } else {
            const zone = available[Math.floor(Math.random() * available.length)];
            const restAnim = restAnimFor(zone);
            const path = restRoute(scene, Math.round(s.x), Math.round(s.y), zone);
            s.behavior =
              path.length > 0
                ? {
                    kind: 'walking',
                    path,
                    pathIdx: 0,
                    target: { kind: 'idle_rest', restX: zone.x, restY: zone.y, restAnim },
                  }
                : { kind: 'idle_stand', timer: randomBetween(1000, 3000) };
          }
        } else if (choice === 'emote') {
          const pool: AnimationName[] = cfg.emoteAnims?.length ? cfg.emoteAnims : ['wave'];
          s.emote = { name: pool[Math.floor(Math.random() * pool.length)], ms: cfg.emoteMs ?? 4000 };
          s.behavior = { kind: 'idle_stand', timer: randomBetween(1500, 3000) };
        } else if (choice === 'think') {
          s.animator.setAnimation('thinking');
          s.behavior = { kind: 'idle_stand', timer: randomBetween(2000, 4000) };
        } else {
          // Standing around: pick a fresh facing so the room isn't all front-facing.
          s.facing = (['down', 'up', 'left', 'right'] as const)[Math.floor(Math.random() * 4)];
          s.behavior = { kind: 'idle_stand', timer: randomBetween(1500, 4000) };
        }
      } else {
        s.behavior = { kind: 'idle_stand', timer: newTimer };
      }
    } else if (b.kind === 'idle_rest' || b.kind === 'forced_rest') {
      s.animator.setAnimation(b.restAnim);
      // Nothing is painted over a sofa: sit ON it, not on the rug below it.
      s.seatLift = REST_SEAT_LIFT;
      s.seatNudge = restSeatNudge(b.restAnim);
      // Only randomly leave rest when NOT in forced rest mode (mean ~55 s).
      if (b.kind === 'idle_rest' && dt > 0 && Math.random() < 0.0003 * (dt / 16.67)) {
        const [targetX, targetY] = wanderTarget(scene, s.x, s.y, 3, 2);
        const path = leaveRoute(scene, Math.round(s.x), Math.round(s.y), targetX, targetY);
        if (path.length > 0) {
          s.animator.setAnimation('thinking');
          s.behavior = {
            kind: 'walking',
            path,
            pathIdx: 0,
            target: { kind: 'idle_stand', timer: randomBetween(2000, 4000) },
          };
        }
      }
    } else if (b.kind === 'idle_pace') {
      if (b.pathIdx === 0 && b.path[0] && !residentWalkMask(scene)[Math.round(s.y)]?.[Math.round(s.x)]) {
        [s.x, s.y] = b.path[0];
      }
      const target = b.path[b.pathIdx];
      if (!target) {
        s.behavior = { kind: 'idle_stand', timer: randomBetween(500, 2000) };
      } else {
        const [tx, ty] = target;
        const dx = tx - s.x;
        const dy = ty - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const step = cfg.walkSpeed * 0.7 * dt; // slower pacing
        if (dist <= step) {
          s.x = tx;
          s.y = ty;
          const nextIdx = b.pathIdx + 1;
          if (nextIdx >= b.path.length) {
            s.behavior =
              b.laps > 1
                ? { ...b, pathIdx: 0, laps: b.laps - 1 }
                : { kind: 'idle_stand', timer: randomBetween(1000, 2000) };
          } else {
            s.behavior = { ...b, pathIdx: nextIdx };
          }
        } else {
          s.x += (dx / dist) * step;
          s.y += (dy / dist) * step;
        }
        s.facing = facingFromDelta(dx, dy);
        s.animator.setAnimation(moveAnimFor(dx, dy, false, !!s.manualCarry));
      }
    }

    // Ambient chatter (web `Chatter`): a line above the head every so often.
    // AI residents only - my own body never makes small talk.
    if (s.kind !== 'self') {
      s.chatterIn = (s.chatterIn || randomBetween(3000, 12000)) - dt;
      if (s.chatterIn <= 0) {
        const resting = s.behavior.kind === 'idle_rest' || s.behavior.kind === 'forced_rest';
        const canSpeak = !s.isRunning && !s.emote && !s.bubble && ctx.visibleBubbles < CHATTER_MAX_VISIBLE;
        if (canSpeak) {
          if (resting && (s.behavior.kind === 'idle_rest' || s.behavior.kind === 'forced_rest')) {
            s.bubble = restBubble(s.behavior.restAnim, s.lastChatter);
            s.lastChatter = s.bubble.text;
            ctx.visibleBubbles++;
          } else if (s.behavior.kind === 'idle_stand' || s.behavior.kind === 'idle_pace') {
            s.bubble = ambientBubble(s.kind === 'assistant' ? 'assistant' : 'agent', s.lastChatter);
            s.lastChatter = s.bubble.text;
            ctx.visibleBubbles++;
          }
        }
        s.chatterIn = resting ? nextRestChatterDelay() : nextChatterDelay();
      }
    }
  }
  if (s.bubble) {
    const left = s.bubble.ms - dt;
    s.bubble = left > 0 ? { ...s.bubble, ms: left } : null;
  }

  applyZonePosition(s, scene);
  s.animator.update(dt);
}

/* ── Custom layout rendering (WorkingAreaEditor parity) ────────────────────── */

type SpriteCache = Map<string, HTMLImageElement | null>;

function drawCustomWorld(
  ctx: CanvasRenderingContext2D,
  layout: CustomLayout,
  cache: SpriteCache,
  drawResidents: () => void,
): void {
  const W = layout.cols * T;
  const H = layout.rows * T;
  ctx.fillStyle = '#1e1e2e';
  ctx.fillRect(0, 0, W, H);
  const sorted = sortedCopy((layout.layers ?? []), (a, b) => a.order - b.order);
  let drewResidents = false;
  for (const layer of sorted) {
    if (!drewResidents && layer.order >= (layout.avatarLayerOrder ?? 2)) {
      drawResidents();
      drewResidents = true;
    }
    if (layer.visible === false) continue;
    const src = layout.sheets?.find((s) => s.src === layer.spriteSrc)?.png ?? layer.spriteSrc;
    let img = cache.get(src);
    if (img === undefined) {
      const image = new Image();
      image.addEventListener('load', () => cache.set(src, image));
      image.src = src;
      cache.set(src, null);
      img = null;
    }
    img = cache.get(src) ?? null;
    if (!img) continue;
    for (let r = 0; r < layout.rows; r++) {
      for (let c = 0; c < layout.cols; c++) {
        const tile = layer.tiles[r]?.[c];
        if (!tile) continue;
        if (tile.flipH || tile.flipV) {
          ctx.save();
          ctx.translate(c * T + T / 2, r * T + T / 2);
          ctx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
          ctx.drawImage(img, tile.spriteCol * 32, tile.spriteRow * 32, 32, 32, -T / 2, -T / 2, T, T);
          ctx.restore();
        } else {
          ctx.drawImage(img, tile.spriteCol * 32, tile.spriteRow * 32, 32, 32, c * T, r * T, T, T);
        }
      }
    }
  }
  if (!drewResidents) drawResidents();
}

/* ── Component ──────────────────────────────────────────────────────────────── */

/**
 * A single animated sprite (used by the Cinema seat grid): frames advance at
 * the animation's own fps from the shared catalogue, like the scene bodies.
 */
export function Resident({
  name,
  anim = 'idle',
  palette,
}: {
  name: string;
  anim?: AnimationName;
  palette?: AvatarPalette;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const active = palette ?? paletteFromNameV3(name);
    const animator = new AvatarAnimator(active);
    animator.setAnimation(anim, { restart: true });
    let raf = 0;
    let last = 0;
    const loop = (ts: number) => {
      const dt = last ? Math.min(ts - last, 50) : 16;
      last = ts;
      animator.update(dt);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, 64, 64);
      animator.draw(ctx, 0, 0, 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [name, anim, palette]);
  return <canvas className="rs-resident" width={64} height={64} ref={canvas} />;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

const drivable = (b: Body): boolean => b.kind === 'self' || b.kind === 'assistant' || b.kind === 'agent';

function fitZoomOf(vp: HTMLElement, scene: SceneDescriptor): number {
  const vw = vp.clientWidth;
  const vh = vp.clientHeight;
  if (!vw || !vh) return 1;
  const w = scene.cols * T;
  const h = scene.rows * T;
  return Math.max(0.2, Math.min(vw / w, vh / h, ZOOM_MAX));
}

function baseOf(list: SceneDescriptor[], f: number): number {
  return list.slice(0, f).reduce((n, x) => n + x.agentSlots.length, 0);
}

export function Office({
  address,
  info,
  move,
  focus,
  onClear,
  focusRequest,
  chatOpen = false,
}: {
  address?: string;
  focus: (id: string) => void;
  onClear?: () => void;
  focusRequest?: { id: string; nonce: number } | null;
  info: Info;
  act: Act;
  move: (p: object) => void;
  chatOpen?: boolean;
}) {
  const [song,playing]=useState('');
  const jukeboxOn = useCommittedRef(!!song);
  const listeners=useRef(new Set<string>());
  const [prevAddress, setPrevAddress] = useState(address);
  if (prevAddress !== address) {
    setPrevAddress(address);
    playing('');
  }
  useEffect(()=>{
    listeners.current.clear();
    if(!address)return;
    let active=true, handle:number;
    async function poll(){
      try{
        const data=await musicRequest<{id:string;playing:boolean;tracks:string[][];metadata?:Record<string,{title?:string}>;social?:{listeners:string[]}}>(
          '/api/channels/'+address+'/action',{method:'POST',body:JSON.stringify({op:'music',cmd:'state'})});
        if(!active)return;
        listeners.current=new Set(data.social?.listeners);
        playing(data.playing ? data.metadata?.[data.id]?.title || data.tracks.find(t=>t[0]===data.id)?.[1] || '' : '');
      }catch{if(active){listeners.current.clear();playing('');}}
      if(active)handle=window.setTimeout(poll,5000);
    }
    void poll();
    return ()=>{active=false;clearTimeout(handle);};
  },[address]);
  const floors = useMemo(() => {
    const roots = JSON.parse(info.layout) as SceneDescriptor[];
    const list = roots.length ? roots.flatMap(levels) : levels(buildOffice(10));
    return list.map((f) => (f.entrance ? f : withLanding(f)));
  }, [info.layout]);
  const [floorIdx, setFloor] = useState(() => readRoomView(info.id)?.floor ?? 0);
  const floor = Math.min(floorIdx, floors.length - 1);
  const [emoteOpen, setEmoteOpen] = useState(false);
  const emoteBtnRef = useRef<HTMLButtonElement | null>(null);
  const emotePopRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!emoteOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (emotePopRef.current?.contains(target)) return;
      if (emoteBtnRef.current?.contains(target)) return;
      setEmoteOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEmoteOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [emoteOpen]);
  const [zoomPct, setZoomPct] = useState(100);
  const [selectedId, setSelectedId] = useState<string>(info.me);
  /**
   * Follow camera switch (web parity: `followFocus`, default ON, remembered per
   * browser). It is a view preference the user owns - only the switch flips it;
   * panning pauses the camera through `followHoldRef` instead.
   */
  const [followOn, setFollowOn] = useState<boolean>(readRoomFollow);
  const followRef = useCommittedRef(followOn);
  /** Set while the user pans by hand: following resumes on the next drive key. */
  const followHoldRef = useRef(false);

  function toggleFollow(on: boolean): void {
    followRef.current = on;
    setFollowOn(on);
    writeRoomFollow(on);
    if (on) followHoldRef.current = false;
  }

  const manualViewRef = useRef(false);
  const infoRef = useCommittedRef(info);
  const floorsRef = useCommittedRef(floors);
  const focusReqKey = focusRequest?.id ? `${focusRequest.id}|${focusRequest.nonce ?? 0}` : '';
  const [prevFocusReqKey, setPrevFocusReqKey] = useState('');
  if (focusReqKey && prevFocusReqKey !== focusReqKey) {
    setPrevFocusReqKey(focusReqKey);
    const targetId = focusRequest!.id;
    setSelectedId(targetId);
    const onlineFloor = info.online[targetId]?.floor;
    if (typeof onlineFloor === 'number' && onlineFloor >= 0 && onlineFloor < floors.length) {
      setFloor(onlineFloor);
    } else {
      const deskMap = info.state.desks;
      const deskKey = Object.keys(deskMap).find((k) => deskMap[k] === targetId);
      if (deskKey !== undefined) {
        const home = Number(deskKey);
        let n = 0;
        let targetFloor = -1;
        for (let i = 0; i < floors.length; i++) {
          n += floors[i].agentSlots.length;
          if (n > home) {
            targetFloor = i;
            break;
          }
        }
        if (targetFloor >= 0) setFloor(targetFloor);
      }
    }
  }
  useEffect(() => {
    if (!focusRequest?.id) return;
    followHoldRef.current = false;
    manualViewRef.current = true;
  }, [focusRequest?.id, focusRequest?.nonce]);

  const lastPostRef = useRef<number | null>(null);
  const lastPostAtRef = useRef<string | null>(null);
  useEffect(() => {
    const latest = info.posts.at(-1);
    const latestAt = latest?.[2] ?? '';
    if (lastPostRef.current === null) {
      lastPostRef.current = info.lastPost;
      lastPostAtRef.current = latestAt;
      return;
    }
    if (info.lastPost <= lastPostRef.current && latestAt === lastPostAtRef.current) return;
    lastPostRef.current = info.lastPost;
    lastPostAtRef.current = latestAt;
    if (!latest) return;
    const [author, body] = latest;
    const bubble = chatBubble(body.replace(/\[Team file:[^\]]*\]/g, '').trim());
    if (!bubble) return;
    const authorKey = author.trim().toLowerCase();
    let target: Body | undefined;
    for (const b of simRef.current.bodies.values()) {
      if (b.name.trim().toLowerCase() === authorKey) {
        target = b;
        break;
      }
    }
    if (!target) {
      const userId = Object.entries(info.users).find(([, n]) => n.trim().toLowerCase() === authorKey)?.[0];
      if (userId) target = simRef.current.bodies.get(userId);
    }
    if (!target) {
      const bot = info.assistants.find(
        (a) => a.name.trim().toLowerCase() === authorKey || a.code.trim().toLowerCase() === authorKey,
      );
      if (bot) target = simRef.current.bodies.get(bot.id);
    }
    if (target) {
      target.bubble = bubble;
    }
  }, [info.lastPost, info.posts, info.users, info.assistants]);
  const floorRef = useCommittedRef(floor);
  const selectedRef = useCommittedRef(selectedId);
  const meRef = useCommittedRef(info.me);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<HTMLCanvasElement | null>(null);
  const spriteCache = useRef<SpriteCache>(new Map());
  const painter = useMemo(() => createOfficePainter(), []);
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const viewRestoredRef = useRef(false);
  const roomIdRef = useCommittedRef(info.id);
  const keysRef = useRef<Set<string>>(new Set());
  /** Throttle stamp for the debug `data-people` attribute (4x per second). */
  const peopleStampRef = useRef(0);
  const simRef = useRef<Sim>({
    scene: null,
    bodies: new Map(),
    rosterKey: '',
    last: 0,
    lastPublished: '',
  });
  const homeRef = useRef(false);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    worldX: number;
    worldY: number;
  } | null>(null);
  /** On-screen drive pad (phone WASD): same key set the keyboard writes. */
  const padKeysRef = useRef<Set<string>>(new Set());
  const stickRef = useRef<{ id: number; cx: number; cy: number; radius: number } | null>(null);
  const knobRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{ pointer: number; x: number; y: number; panX: number; panY: number; moved: boolean } | null>(
    null,
  );

  /* ── Scene switching helpers ─────────────────────────────────────────────── */

  function clampPan(pan: { x: number; y: number }, zoom: number, scene: SceneDescriptor): { x: number; y: number } {
    const vp = viewportRef.current;
    if (!vp) return pan;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const w = scene.cols * T * zoom;
    const h = scene.rows * T * zoom;
    let { x, y } = pan;
    if (w <= vw) x = (vw - w) / 2;
    else x = Math.max(vw - w, Math.min(0, x));
    if (h <= vh) y = (vh - h) / 2;
    else y = Math.max(vh - h, Math.min(0, y));
    return { x, y };
  }

  function fitView(): void {
    const vp = viewportRef.current;
    const scene = floorsRef.current[floorRef.current];
    if (!vp || !scene) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    if (!vw || !vh) return;
    const w = scene.cols * T;
    const h = scene.rows * T;
    const z = fitZoomOf(vp, scene);
    zoomRef.current = z;
    panRef.current = { x: (vw - w * z) / 2, y: (vh - h * z) / 2 };
    manualViewRef.current = false;
    setZoomPct(Math.round(z * 100));
  }

  function zoomBy(factor: number, anchorX?: number, anchorY?: number): void {
    const vp = viewportRef.current;
    const scene = floorsRef.current[floorRef.current];
    if (!vp || !scene) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const old = zoomRef.current;
    const minZoom = fitZoomOf(vp, scene);
    const next = Math.min(ZOOM_MAX, Math.max(minZoom, old * factor));
    if (next <= minZoom + 0.005) {
      if (old !== minZoom || manualViewRef.current) fitView();
      return;
    }
    if (Math.abs(next - old) < 0.001) return;
    const cx = anchorX ?? vw / 2;
    const cy = anchorY ?? vh / 2;
    const worldX = (cx - panRef.current.x) / old;
    const worldY = (cy - panRef.current.y) / old;
    zoomRef.current = next;
    panRef.current = clampPan({ x: cx - worldX * next, y: cy - worldY * next }, next, scene);
    manualViewRef.current = true;
    setZoomPct(Math.round(next * 100));
    saveView();
  }

  /** Remember this room's Working Area view (floor + zoom + pan centre). */
  function saveView(): void {
    const vp = viewportRef.current;
    if (!vp || !vp.clientWidth || !vp.clientHeight) return;
    const scene = floorsRef.current[floorRef.current];
    if (!scene) return;
    const z = zoomRef.current;
    writeRoomView(roomIdRef.current, {
      floor: floorRef.current,
      zoom: z,
      centerX: (vp.clientWidth / 2 - panRef.current.x) / z / T,
      centerY: (vp.clientHeight / 2 - panRef.current.y) / z / T,
    });
  }

  function restoreSavedView(): boolean {
    const saved = readRoomView(roomIdRef.current);
    if (!saved) return false;
    const vp = viewportRef.current;
    const scene = floorsRef.current[floorRef.current];
    if (!vp || !scene || !vp.clientWidth || !vp.clientHeight) return false;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const z = Math.max(fitZoomOf(vp, scene), Math.min(ZOOM_MAX, saved.zoom));
    zoomRef.current = z;
    panRef.current = clampPan(
      { x: vw / 2 - saved.centerX * T * z, y: vh / 2 - saved.centerY * T * z },
      z,
      scene,
    );
    manualViewRef.current = true;
    setZoomPct(Math.round(z * 100));
    return true;
  }

  /* ── Roster sync: desks + online people -> bodies ─────────────────────────── */

  function syncBodies(sim: Sim, scene: SceneDescriptor, floorNow: number): void {
    const current = infoRef.current;
    const desks = current.state.desks;
    const users = current.users;
    const busy = new Set(current.busy ?? []);
    const me = current.me;
    const base = baseOf(floorsRef.current, floorNow);
    const mask = residentWalkMask(scene);
    const meta = new Map(current.assistants.map((a) => [a.id, a]));
    const seen = new Set<string>();

    const paletteFor = (id: string, name: string, kind: BodyKind): AvatarPalette => {
      if (kind === 'self' || kind === 'user') {
        const online = current.online[id]?.palette;
        const palette=online ?? current.palettes?.[id] ?? paletteFromNameV3(name || 'User');
        return listeners.current.has(id)?{...palette,headwear:'headphones',headwearColor:'#8e7bff'}:palette;
      }
      return current.palettes?.[id] ?? paletteFromNameV3(name || 'Assistant');
    };

    for (let i = 0; i < scene.agentSlots.length; i++) {
      const seat = scene.agentSlots[i];
      const occupant = desks[base + i];
      if (!occupant) continue;
      const isAssistant = occupant.startsWith('a:');
      const isAgent = occupant.startsWith('g:');
      const kind: BodyKind = occupant === me ? 'self' : isAssistant ? 'assistant' : isAgent ? 'agent' : 'user';
      const name = users[occupant] ?? meta.get(occupant)?.name ?? occupant;
      const code = isAssistant ? (meta.get(occupant)?.code ?? occupant) : undefined;
      seen.add(occupant);
      let b = sim.bodies.get(occupant);
      if (!b) {
        const running = !!code && (busy.has(code) || busy.has(occupant));
        const [sx, sy] = standingTile(scene, seat.standX, seat.standY);
        b = makeBody({
          id: occupant,
          kind,
          name,
          palette: paletteFor(occupant, name, kind),
          x: running ? seat.deskX : sx,
          y: running ? seat.deskY : sy,
          facing: (seat.facing ?? 'down') as Facing,
          isRunning: running,
          wantRunning: running,
          code,
          deskSlot: i,
          presence: 'online',
        });
        b.paletteKey = JSON.stringify(b.palette);
        if (running) b.behavior = { kind: 'working' };
        sim.bodies.set(occupant, b);
      } else {
        b.kind = kind;
        b.deskSlot = i;
        if (users[occupant]) b.name = users[occupant];
        b.code = code;
        b.wantRunning = !!code && (busy.has(code) || busy.has(occupant));
        const pal = paletteFor(occupant, b.name, kind);
        const key = JSON.stringify(pal);
        if (key !== b.paletteKey) {
          b.paletteKey = key;
          b.palette = pal;
          b.animator.palette = pal;
        }
      }
    }

    for (const id of sim.bodies.keys()) {
      if (!seen.has(id)) sim.bodies.delete(id);
    }

    // Remote bodies: what their desktop last sent / whether they are online.
    for (const b of sim.bodies.values()) {
      if(b.deskSlot==null && (b.kind==='self'||b.kind==='user')){
        const palette=paletteFor(b.id,b.name,b.kind);
        const key=JSON.stringify(palette);
        if(b.paletteKey!==key){b.paletteKey=key;b.palette=palette;b.animator.palette=palette;}
      }
      if (b.kind !== 'user') continue;
      const data = current.online[b.id];
      if (data && Number.isFinite(data.x) && Number.isFinite(data.y) && (data.floor == null || data.floor === floorNow)) {
        b.presence = 'online';
        b.net = {
          x: data.x as number,
          y: data.y as number,
          facing: (data.facing ?? 'down') as Facing,
          emote: data.emote || undefined,
        };
      } else {
        b.net = null;
        b.presence = data ? 'online' : 'offline';
      }
    }

    // Busy -> desk, done -> back to the stand tile (web `sync running state`).
    for (const b of sim.bodies.values()) {
      if (b.kind !== 'assistant' && b.kind !== 'agent') continue;
      if (b.wantRunning === b.isRunning) continue;
      const seat = b.deskSlot != null ? scene.agentSlots[b.deskSlot] : undefined;
      if (b.wantRunning) {
        b.isRunning = true;
        if (seat) {
          const path = findPath(mask, Math.round(b.x), Math.round(b.y), seat.deskX, seat.deskY);
          b.behavior = { kind: 'walking', path, pathIdx: 0, rush: true, target: { kind: 'working' } };
        }
      } else {
        b.isRunning = false;
        if (seat) {
          const path = findPath(mask, Math.round(b.x), Math.round(b.y), seat.standX, seat.standY);
          b.behavior = {
            kind: 'walking',
            path,
            pathIdx: 0,
            target: { kind: 'idle_stand', timer: randomBetween(1000, 3000) },
          };
        }
      }
    }
  }

  /* ── Actions (keyboard / pointer / toolbar) ──────────────────────────────── */

  function selectedBody(): Body | undefined {
    // Nothing selected (a click on empty floor deselects) still drives MY body:
    // the web pad does the same fallback for touch, and a dead keyboard after
    // an accidental floor click reads as broken.
    return simRef.current.bodies.get(selectedRef.current || meRef.current);
  }

  /** Space: jump the focused body in the direction (if any) being held. */
  function startManualJump(b: Body): void {
    const scene = floorsRef.current[floorRef.current];
    if (!scene) return;
    if (b.jump || b.isRunning || b.emote || b.manualSit || b.manualRest || !canStand(scene, b.x, b.y)) return;
    const dir = dirFromKeys(keysRef.current);
    const facing = dir ? facingFromDelta(dir.dx, dir.dy) : b.facing;
    b.facing = facing;
    b.jump = { ms: JUMP_DURATION_MS, facing, move: !!dir, run: keysRef.current.has('shift') };
    b.animator.setAnimation(`jump_${facing}` as AnimationName, { restart: true });
  }

  /** Insert: sit on the floor (WASD then only turns the pose), or stand back up. */
  function toggleManualSit(): void {
    const b = selectedBody();
    const scene = floorsRef.current[floorRef.current];
    if (!b || !scene || !drivable(b)) return;
    if (b.isRunning || b.emote || b.jump) return;
    if (b.manualRest) {
      const [x, y] = standingTile(scene, b.x, b.y);
      b.x = x;
      b.y = y;
      b.manualRest = false;
      b.manualSit = null;
      b.manual = null;
      b.manualCarry = false;
      b.behavior = { kind: 'idle_stand', timer: 2000 };
      return;
    }
    if (b.manualSit) {
      b.manualSit = null;
      b.manual = null;
      return;
    }
    b.manualSit = b.facing ?? 'down';
    b.manual = NO_DIR;
    b.manualCarry = false;
  }

  /** C: carry a box, or put it down (a mode, not a key hold). */
  function toggleManualCarry(): void {
    const b = selectedBody();
    if (!b || !drivable(b)) return;
    if (b.isRunning || b.emote || b.jump || b.manualSit || b.manualRest) return;
    b.manualCarry = !b.manualCarry;
  }

  /** End: walk to a free rest spot and let the body rest there, or wake up. */
  function toggleManualRest(): void {
    const b = selectedBody();
    const scene = floorsRef.current[floorRef.current];
    if (!b || !scene) return;
    if (b.isRunning || b.emote || b.jump) return;
    // Only somebody else's person body is refused; my own can rest (rooms
    // parity keeps End useful on the desktop's own avatar).
    if (b.kind === 'user') return;
    if (b.manualRest) {
      const resting = isRestBehavior(b.behavior);
      const [x, y] = resting ? standingTile(scene, b.x, b.y) : [b.x, b.y];
      b.x = x;
      b.y = y;
      b.manualRest = false;
      b.manual = null;
      b.manualCarry = false;
      if (resting) b.behavior = { kind: 'idle_stand', timer: 2000 };
      return;
    }
    if (b.behavior.kind === 'idle_rest' || b.behavior.kind === 'forced_rest') {
      b.manualRest = true;
      b.manualSit = null;
      b.manual = null;
      b.manualCarry = false;
      b.behavior = {
        kind: 'forced_rest',
        restX: b.behavior.restX,
        restY: b.behavior.restY,
        restAnim: b.behavior.restAnim,
      };
      return;
    }
    const zone = nearestRestZone(scene, b.x, b.y, takenRestSpots(simRef.current.bodies.values(), b.id));
    if (!zone) return;
    const restAnim = restAnimFor(zone);
    const path = restRoute(scene, Math.round(b.x), Math.round(b.y), zone);
    b.manualRest = true;
    b.manualSit = null;
    b.manual = null;
    b.manualCarry = false;
    b.behavior =
      path.length > 0
        ? { kind: 'walking', path, pathIdx: 0, target: { kind: 'forced_rest', restX: zone.x, restY: zone.y, restAnim } }
        : { kind: 'forced_rest', restX: zone.x, restY: zone.y, restAnim };
  }

  function playEmote(name: AnimationName): void {
    setEmoteOpen(false);
    const b = selectedBody();
    if (!b) return;
    b.jump = null;
    b.emote = { name, ms: EMOTE_MS };
    b.animator.setAnimation(name, { restart: true });
  }

  /* ── Render loop ─────────────────────────────────────────────────────────── */

  useEffect(() => {
    const keys = keysRef.current;
    let frame: number;
    const loop = (ts: number) => {
      const sim = simRef.current;
      const list = floorsRef.current;
      const floorNow = floorRef.current;
      const scene = list[Math.min(floorNow, list.length - 1)];
      if (!scene) {
        frame = requestAnimationFrame(loop);
        return;
      }
      if (sim.scene !== scene) {
        // New floor or layout: rebuild the roster from scratch.
        sim.scene = scene;
        sim.bodies.clear();
        sim.last = 0;
        sim.lastPublished = '';
        if (!viewRestoredRef.current && !readRoomView(roomIdRef.current)) viewRestoredRef.current = true;
        fitView();
      }
      if (!viewRestoredRef.current && restoreSavedView()) {
        viewRestoredRef.current = true;
      }
      const dt = sim.last ? Math.min(ts - sim.last, 50) : 16;
      sim.last = ts;

      syncBodies(sim, scene, floorNow);

      // Drive vector for the focused body this frame (web `prepare`).
      const dir = dirFromKeys(keysRef.current);
      const moveVec = dir ? (keysRef.current.has('shift') ? { ...dir, run: true } : dir) : null;
      const focusId = selectedRef.current || meRef.current;

      for (const b of sim.bodies.values()) {
        const canDrive = b.id === focusId && !b.isRunning && !b.emote && drivable(b);
        if (b.kind === 'user') {
          // Somebody else's body: their desktop owns it.
          b.manual = null;
          b.manualSit = null;
          b.manualRest = false;
          b.manualCarry = false;
        } else if (b.manualRest) {
          if (canDrive && moveVec) {
            b.manualRest = false;
            b.manual = moveVec;
          } else if (canDrive) {
            if (b.manual) b.manual = null;
          } else {
            const resting = isRestBehavior(b.behavior);
            if (resting) {
              const [x, y] = standingTile(scene, b.x, b.y);
              b.x = x;
              b.y = y;
              b.behavior = { kind: 'idle_stand', timer: 2000 };
            }
            b.manual = null;
            b.manualRest = false;
            b.manualCarry = false;
          }
        } else if (canDrive && b.manualSit) {
          b.manual = moveVec ?? NO_DIR;
        } else if (canDrive && moveVec) {
          b.manual = moveVec;
        } else if (b.manualSit) {
          b.manual = null;
          b.manualSit = null;
        } else if (b.manual) {
          b.manual = null;
        }
        if (b.manualCarry && !canDrive) b.manualCarry = false;
      }

      // One body per rest spot.
      const occupiedRest = new Set<string>();
      for (const b of sim.bodies.values()) {
        const bh = b.behavior;
        if (bh.kind === 'idle_rest' || bh.kind === 'forced_rest') occupiedRest.add(`${bh.restX},${bh.restY}`);
        else if (bh.kind === 'walking' && (bh.target.kind === 'idle_rest' || bh.target.kind === 'forced_rest')) {
          occupiedRest.add(`${bh.target.restX},${bh.target.restY}`);
        }
      }
      let visibleBubbles = 0;
      for (const b of sim.bodies.values()) if (b.bubble) visibleBubbles++;
      const ctx: FrameCtx = { occupiedRest, visibleBubbles, focusId, move: moveVec };
      for (const b of sim.bodies.values()) updateBody(b, scene, dt, ctx);

      // Skip presentation only. Simulation, presence and media stay independent.
      if (!document.documentElement.hasAttribute('data-visual-idle')) render(sim, scene, ts);
      publish(sim, floorNow);

      frame = requestAnimationFrame(loop);
    };

    const render = (sim: Sim, scene: SceneDescriptor, ts: number) => {
      const canvas = canvasRef.current;
      const vp = viewportRef.current;
      if (!canvas || !vp) return;
      const vw = vp.clientWidth;
      const vh = vp.clientHeight;
      if (!vw || !vh) return;
      const dpr = Math.min(document.documentElement.hasAttribute('data-visual-saver') ? 1.5 : 3, Math.max(1, window.devicePixelRatio || 1));
      const worldW = scene.cols * T;
      const worldH = scene.rows * T;
      const layoutNow: 'auto' | 'custom' = (scene as SceneDescriptor & { customLayout?: CustomLayout }).customLayout
        ? 'custom'
        : 'auto';

      // View state: follow the focused resident (or yourself when nothing is
      // focused) while the switch is on and no manual pan is holding the camera;
      // otherwise fit until the user pans/zooms.
      const followTargetId =
        followRef.current && !followHoldRef.current ? selectedRef.current || meRef.current : '';
      const followTarget = followTargetId ? sim.bodies.get(followTargetId) : undefined;
      if (followTarget) {
        manualViewRef.current = true;
        const z = zoomRef.current;
        const want = clampPan(
          { x: vw / 2 - (followTarget.x + 0.5) * T * z, y: vh / 2 - (followTarget.y + 0.5) * T * z },
          z,
          scene,
        );
        panRef.current = {
          x: panRef.current.x + (want.x - panRef.current.x) * 0.2,
          y: panRef.current.y + (want.y - panRef.current.y) * 0.2,
        };
      } else if (!manualViewRef.current) {
        const z = zoomRef.current;
        panRef.current = { x: (vw - worldW * z) / 2, y: (vh - worldH * z) / 2 };
      } else {
        panRef.current = clampPan(panRef.current, zoomRef.current, scene);
      }
      const view: SceneView = { zoom: zoomRef.current, panX: panRef.current.x, panY: panRef.current.y, dpr };

      const residents: ResidentVisualState[] = [];
      for (const b of sim.bodies.values()) {
        residents.push({
          agentId: b.id,
          name: b.name,
          kind: paintKind(b),
          palette: b.palette,
          animator: b.animator,
          x: b.x,
          y: b.y,
          isRunning: b.isRunning,
          showLabel: true,
          bubble: b.bubble,
          manualSit: b.manualSit,
          seatLift: b.seatLift,
          seatNudge: b.seatNudge,
        });
      }
      // Where every body is, in tiles - a small debug/testing hook on the canvas
      // (the scene itself is pixels, so there is nothing else to inspect).
      const stamp = Math.floor(ts / 250);
      if (stamp !== peopleStampRef.current) {
        peopleStampRef.current = stamp;
        canvas.dataset.people = residents
          .map((r) => `${r.agentId}@${r.x.toFixed(2)},${r.y.toFixed(2)}`)
          .join(';');
      }

      // Pass 1: the scene at 1:1 in world pixels.
      const world = worldRef.current ?? (worldRef.current = document.createElement('canvas'));
      if (world.width !== worldW || world.height !== worldH) {
        world.width = worldW;
        world.height = worldH;
      }
      const wctx = world.getContext('2d');
      if (!wctx) return;
      wctx.setTransform(1, 0, 0, 1, 0, 0);
      wctx.imageSmoothingEnabled = false;
      wctx.clearRect(0, 0, worldW, worldH);

      const selected = selectedRef.current;
      const drawBodies = () => {
        residentsInDepthOrder(residents).forEach((r) => {
          const dancer=sim.bodies.get(r.agentId);
          const dancing=jukeboxOn.current && (dancer?.emote?.name==='celebrate' || dancer?.net?.emote==='celebrate');
          if(dancing){
            wctx.save();
            wctx.translate(Math.round(Math.sin(ts/146)*4),-Math.round(Math.abs(Math.sin(ts/146))*5));
          }
          drawResidentSprite(wctx, r, selected, layoutNow);
          if(dancing)wctx.restore();
          // A seated resident keeps its chair in FRONT of the body (web parity):
          // the same prop the scene pass drew, painted inside the depth loop.
          const body = sim.bodies.get(r.agentId);
          if (layoutNow === 'auto' && body && body.behavior.kind === 'working' && body.deskSlot != null) {
            const seat = scene.agentSlots[body.deskSlot];
            const chair = seat
              ? scene.props.find(
                  (p) =>
                    p.type === 'chair' &&
                    (p as { role?: string }).role === 'work' &&
                    p.x === seat.deskX &&
                    p.y === seat.deskY,
                )
              : undefined;
            if (chair) renderWorkChair(wctx, chair as Parameters<typeof renderWorkChair>[1], RESIDENT_SCALE);
          }
        });
      };

      const custom = (scene as SceneDescriptor & { customLayout?: CustomLayout }).customLayout;
      if (custom) {
        drawCustomWorld(wctx, custom, spriteCache.current, drawBodies);
      } else {
        painter(wctx, scene, RESIDENT_SCALE, Math.floor(ts / 250) % 4, undefined);
        drawBodies();
      }

      // Pass 2: project the world, then the text over it (device pixels).
      const devW = Math.round(vw * dpr);
      const devH = Math.round(vh * dpr);
      if (canvas.width !== devW || canvas.height !== devH) {
        canvas.width = devW;
        canvas.height = devH;
      }
      const vctx = canvas.getContext('2d');
      if (!vctx) return;
      vctx.setTransform(1, 0, 0, 1, 0, 0);
      vctx.clearRect(0, 0, canvas.width, canvas.height);
      blitWorld(vctx, world, worldW, worldH, view);
      drawResidentOverlays(vctx, residents, layoutNow, true, view, ts);
    };

    /** Tell the room where MY body is and what pose it holds (presence out). */
    const publish = (sim: Sim, floorNow: number) => {
      const infoNow = infoRef.current;
      const me = sim.bodies.get(infoNow.me);
      if (!me) return;
      let emote = '';
      if (me.jump) emote = `jump_${me.jump.facing}`;
      else if (me.emote) emote = me.emote.name;
      else if (me.manualSit) emote = `sit_${me.facing}`;
      else if (me.manualCarry) emote = `carry_${me.facing}`;
      else if (me.behavior.kind === 'idle_rest' || me.behavior.kind === 'forced_rest') emote = me.behavior.restAnim;
      const payload = { x: round3(me.x), y: round3(me.y), floor: floorNow, facing: me.facing, emote };
      const key = JSON.stringify(payload);
      if (key === sim.lastPublished) return;
      sim.lastPublished = key;
      move(payload);
    };

    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      keys.clear();
      move({});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Keyboard ─────────────────────────────────────────────────────────────── */

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el?.tagName &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
      )
        return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('.rs-cover')) return;
      const k = e.key.toLowerCase();
      const b = simRef.current.bodies.get(selectedRef.current || meRef.current);
      if (k === ' ' || e.code === 'Space') {
        // Space is JUMP here: never let the page scroll or activate a focused
        // button (that used to look like the room refreshed itself).
        e.preventDefault();
        if (!e.repeat && b && drivable(b)) {
          followHoldRef.current = false;
          startManualJump(b);
        }
        return;
      }
      if (k === 'insert') {
        e.preventDefault();
        if (!e.repeat) toggleManualSit();
        return;
      }
      if (k === 'end') {
        e.preventDefault();
        if (!e.repeat) toggleManualRest();
        return;
      }
      if (k === 'c') {
        e.preventDefault();
        if (!e.repeat) toggleManualCarry();
        return;
      }
      if (!DRIVE_KEYS.has(k)) return;
      if (!b || !drivable(b)) return;
      // A direction key is the hand asking for the camera back (web parity).
      followHoldRef.current = false;
      keysRef.current.add(k);
      e.preventDefault();
    };
    const onUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase());
    };
    const onBlur = () => keysRef.current.clear();
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Releasing a selection releases its keys too (web parity).
  useEffect(() => {
    keysRef.current.clear();
  }, [selectedId]);

    const prevFloorRef = useRef(floor);
    // A new floor: my body is the default focus again, and the camera refits.
  useEffect(() => {
    setSelectedId(meRef.current);
    keysRef.current.clear();
    fitView();
    if (prevFloorRef.current !== floor) {
      prevFloorRef.current = floor;
      saveView();
    }
    if (homeRef.current) {
      homeRef.current = false;
      const sim = simRef.current;
      const scene = floorsRef.current[floor];
      const me = sim.bodies.get(meRef.current);
      const base = baseOf(floorsRef.current, floor);
      const occupantSlots = infoRef.current.state.desks;
      const local = scene?.agentSlots.findIndex((_, i) => occupantSlots[base + i] === meRef.current) ?? -1;
      if (me && scene && local >= 0) {
        const seat = scene.agentSlots[local];
        const [sx, sy] = standingTile(scene, seat.standX, seat.standY);
        me.x = sx;
        me.y = sy;
        me.behavior = { kind: 'idle_stand', timer: 2000 };
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floor]);

  // Refit when the viewport changes size, unless the user picked a view.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      const scene = floorsRef.current[floorRef.current];
      if (!scene) return;
      if (!manualViewRef.current || zoomRef.current < fitZoomOf(vp, scene)) fitView();
      else panRef.current = clampPan(panRef.current, zoomRef.current, scene);
    });
    ro.observe(vp);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl+Scroll zooms the working area around the cursor (floored at fit).
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY * 0.0022), e.clientX - rect.left, e.clientY - rect.top);
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '0' && manualViewRef.current) {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        e.preventDefault();
        fitView();
        saveView();
      }
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    return () => {
      vp.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Pointer: drag pans, click selects a resident (nearest within 2 tiles) ── */

  const toTile = (e: React.PointerEvent | React.MouseEvent): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    const scene = floorsRef.current[floorRef.current];
    if (!canvas || !scene) return null;
    const rect = canvas.getBoundingClientRect();
    const zoom = zoomRef.current;
    const pan = panRef.current;
    return {
      x: (e.clientX - rect.left - pan.x) / zoom / T,
      y: (e.clientY - rect.top - pan.y) / zoom / T,
    };
  };

  function handleCanvasClick(e: React.PointerEvent | React.MouseEvent): void {
    const tile = toTile(e);
    const sim = simRef.current;
    if (!tile) return;
    // Nearest resident within 2 tiles (web hit radius).
    let nearest: Body | null = null;
    let nearestDist = 2;
    for (const b of sim.bodies.values()) {
      const d = Math.sqrt((b.x - tile.x) ** 2 + (b.y - tile.y) ** 2);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = b;
      }
    }
    // A click is the hand asking for the camera back (web parity); the Follow
    // switch itself is never flipped here.
    followHoldRef.current = false;
    if (nearest) {
      if (selectedRef.current === nearest.id) {
        setSelectedId('');
      } else {
        setSelectedId(nearest.id);
        focus(nearest.id);
      }
      return;
    }
    setSelectedId('');
    onClear?.();
  }

  function startCanvasPinch(): void {
    const pts = Array.from(touchPointersRef.current.values());
    if (pts.length < 2) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const [a, b] = pts;
    const rect = canvas.getBoundingClientRect();
    const midX = (a.x + b.x) / 2 - rect.left;
    const midY = (a.y + b.y) / 2 - rect.top;
    const startZoom = zoomRef.current;
    pinchRef.current = {
      startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      startZoom,
      worldX: (midX - panRef.current.x) / startZoom,
      worldY: (midY - panRef.current.y) / startZoom,
    };
    dragRef.current = null;
    followHoldRef.current = true;
  }

  function moveCanvasPinch(): void {
    const pinch = pinchRef.current;
    const pts = Array.from(touchPointersRef.current.values());
    if (!pinch || pts.length < 2) return;
    const canvas = canvasRef.current;
    const scene = floorsRef.current[floorRef.current];
    const vp = viewportRef.current;
    if (!canvas || !scene || !vp) return;
    const [a, b] = pts;
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const minZoom = fitZoomOf(vp, scene);
    const nextZoom = Math.min(ZOOM_MAX, Math.max(minZoom, pinch.startZoom * (dist / pinch.startDist)));
    const rect = canvas.getBoundingClientRect();
    const midX = (a.x + b.x) / 2 - rect.left;
    const midY = (a.y + b.y) / 2 - rect.top;
    const nextPan = clampPan(
      { x: midX - pinch.worldX * nextZoom, y: midY - pinch.worldY * nextZoom },
      nextZoom,
      scene,
    );
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    manualViewRef.current = true;
    followHoldRef.current = true;
    setZoomPct(Math.round(nextZoom * 100));
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (e.button !== 0) return;
    if (e.pointerType === 'touch') {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (touchPointersRef.current.size >= 2) {
        startCanvasPinch();
        return;
      }
    }
    const canvas = canvasRef.current;
    canvas?.focus({ preventScroll: true });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
      moved: false,
    };
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinchRef.current) {
        moveCanvasPinch();
        return;
      }
    }
    const drag = dragRef.current;
    if (!drag || drag.pointer !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    // Panning by hand only pauses the camera; the Follow switch keeps its state.
    followHoldRef.current = true;
    const scene = floorsRef.current[floorRef.current];
    if (!scene) return;
    e.currentTarget.style.cursor = 'grabbing';
    panRef.current = clampPan({ x: drag.panX + dx, y: drag.panY + dy }, zoomRef.current, scene);
    manualViewRef.current = true;
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (e.pointerType === 'touch') {
      const wasPinch = Boolean(pinchRef.current);
      touchPointersRef.current.delete(e.pointerId);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (wasPinch) {
        if (touchPointersRef.current.size < 2) {
          pinchRef.current = null;
          saveView();
        }
        const remaining = Array.from(touchPointersRef.current.entries());
        if (remaining.length === 1) {
          const [id, p] = remaining[0];
          dragRef.current = {
            pointer: id,
            x: p.x,
            y: p.y,
            panX: panRef.current.x,
            panY: panRef.current.y,
            moved: true,
          };
        }
        return;
      }
    }
    const drag = dragRef.current;
    if (!drag || drag.pointer !== e.pointerId) return;
    dragRef.current = null;
    e.currentTarget.style.cursor = '';
    if (!drag.moved) handleCanvasClick(e);
    else saveView();
  }

  /** The body the on-screen pad drives: the focused resident when drivable, else you. */
  function padTarget(): Body | undefined {
    const focused = selectedRef.current ? simRef.current.bodies.get(selectedRef.current) : undefined;
    if (focused && drivable(focused) && !focused.isRunning && !focused.emote) return focused;
    return simRef.current.bodies.get(meRef.current);
  }

  function padDrive(key: 'w' | 'a' | 's' | 'd', down: boolean): void {
    if (down) padKeysRef.current.add(key);
    else padKeysRef.current.delete(key);
    const body = padTarget();
    if (!body) return;
    const apply = () => {
      if (padKeysRef.current.has(key)) keysRef.current.add(key);
    };
    if (!down) {
      keysRef.current.delete(key);
      return;
    }
    followHoldRef.current = false;
    if (selectedRef.current !== body.id) {
      setSelectedId(body.id);
      window.setTimeout(apply, 0);
    } else {
      apply();
    }
  }

  function padJump(): void {
    const body = padTarget();
    if (!body) return;
    followHoldRef.current = false;
    if (selectedRef.current !== body.id) setSelectedId(body.id);
    startManualJump(body);
  }

  function setKnobAt(x: number, y: number): void {
    const knob = knobRef.current;
    if (knob) knob.style.transform = `translate(${x}px, ${y}px)`;
  }

  function padStick(dx: number, dy: number, radius: number, active: boolean, rawLen: number): void {
    const want = new Set<'w' | 'a' | 's' | 'd'>();
    const len = Math.hypot(dx, dy);
    if (active && len > radius * 0.15) {
      if (dx > radius * 0.35) want.add('d');
      else if (dx < -radius * 0.35) want.add('a');
      if (dy > radius * 0.35) want.add('s');
      else if (dy < -radius * 0.35) want.add('w');
    }
    for (const key of ['w', 'a', 's', 'd'] as const) padDrive(key, want.has(key));
    if (active && want.size > 0 && rawLen > radius * 0.8) {
      keysRef.current.add('shift');
      window.setTimeout(() => {
        if (stickRef.current) keysRef.current.add('shift');
      }, 0);
    } else {
      keysRef.current.delete('shift');
    }
  }

  function stickStart(e: React.PointerEvent<HTMLDivElement>): void {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    stickRef.current = {
      id: e.pointerId,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      radius: rect.width / 2,
    };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* already gone */
    }
    e.preventDefault();
    stickMove(e);
  }

  function stickMove(e: React.PointerEvent<HTMLDivElement>): void {
    const stick = stickRef.current;
    if (!stick || stick.id !== e.pointerId) return;
    let dx = e.clientX - stick.cx;
    let dy = e.clientY - stick.cy;
    const len = Math.hypot(dx, dy);
    const travel = stick.radius - 12;
    if (len > travel) {
      dx = (dx / len) * travel;
      dy = (dy / len) * travel;
    }
    setKnobAt(dx, dy);
    padStick(dx, dy, stick.radius, true, len);
  }

  function stickEnd(e: React.PointerEvent<HTMLDivElement>): void {
    const stick = stickRef.current;
    if (!stick || stick.id !== e.pointerId) return;
    stickRef.current = null;
    setKnobAt(0, 0);
    padStick(0, 0, stick.radius, false, 0);
  }

  const me = info.me;
  const desks = info.state.desks;
  const hasOwnSeat = Object.values(desks).includes(me);

  // Release any active stick / movement keys when chat opens so the character stops cleanly.
  useEffect(() => {
    if (!chatOpen) return;
    stickRef.current = null;
    setKnobAt(0, 0);
    for (const key of ['w', 'a', 's', 'd', 'shift'] as const) keysRef.current.delete(key);
  }, [chatOpen]);
  const base = baseOf(floors, floor);
  const scene = floors[floor];
  const canDriveSelected = Boolean(
    selectedId && (selectedId === me || selectedId.startsWith('a:') || selectedId.startsWith('g:')),
  );
  const selectedName = canDriveSelected ? (info.users[selectedId] ?? '') : '';
  const returnTargetId = canDriveSelected ? selectedId : me;

  return (
    <div className="rs-office">
      <div className="rs-line rs-floor">
        <Combobox
          size="sm"
          value={String(floor)}
          options={floors.map((f, i) => ({
            value: String(i),
            label: `Floor ${i + 1}`,
            sublabel: `${f.agentSlots.length} desks`,
          }))}
          onChange={(v) => {
            setFloor(Number(v));
            followHoldRef.current = false;
            setEmoteOpen(false);
          }}
          title="Which floor to show"
        />
        <button
          title={returnTargetId !== me ? `Return ${info.users[returnTargetId] ?? 'assistant'} to seat` : 'Return to seat'}
          onClick={() => {
            const home = Number(Object.keys(desks).find((k) => desks[k] === returnTargetId));
            let n = 0;
            const target = Number.isInteger(home)
              ? Math.max(0, floors.findIndex((f) => (n += f.agentSlots.length) > home))
              : 0;
            homeRef.current = true;
            if (target === floor) {
              const sim = simRef.current;
              const b = sim.bodies.get(returnTargetId);
              const local = scene.agentSlots.findIndex((_, i) => desks[base + i] === returnTargetId);
              if (b && local >= 0) {
                const seat = scene.agentSlots[local];
                const [sx, sy] = standingTile(scene, seat.standX, seat.standY);
                b.x = sx;
                b.y = sy;
                b.manual = null;
                b.manualSit = null;
                b.manualRest = false;
                b.behavior = { kind: 'idle_stand', timer: 2000 };
                homeRef.current = false;
              }
            } else {
              setFloor(target);
            }
          }}
        >
          <LocateFixed />
        </button>
        <button
          title={followOn ? 'Stop following' : 'Auto-follow selected'}
          aria-pressed={followOn}
          onClick={() => toggleFollow(!followOn)}
        >
          <Crosshair />
        </button>
        <button ref={emoteBtnRef} title="Emote" aria-pressed={emoteOpen} onClick={() => setEmoteOpen((v) => !v)}>
          <Smile />
        </button>
        {selectedName && <small className="rs-driving">Driving: {selectedName}</small>}
        <span className="rs-grow" />
        <button title="Zoom out" onClick={() => zoomBy(1 / ZOOM_STEP)}>
          <Minus />
        </button>
        <button title="Reset zoom to 100%" onClick={() => setZoomPct(Math.round(zoomRef.current * 100))}>
          {zoomPct}%
        </button>
        <button title="Zoom in" onClick={() => zoomBy(ZOOM_STEP)}>
          <Plus />
        </button>
        <button title="Fit to screen" onClick={() => { fitView(); saveView(); }}>
          <Scan />
        </button>
      </div>
      {emoteOpen && (
        <div className="rs-emotes" ref={emotePopRef} onClick={(e) => e.stopPropagation()}>
          <small className="rs-emote-hint">WASD walk · Shift run · Space jump · Insert sit · C carry · End rest</small>
          {EMOTE_GROUPS.map((group) => (
            <div key={group.title}>
              <b>{group.title}</b>
              <div className="rs-line">
                {group.items.map((name) => (
                  <button key={name} title={name} onClick={() => playEmote(name)}>
                    {name.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="rs-viewport" ref={viewportRef}>
        {address && <div className="rs-jukebox">
          <button title="Open jukebox" onClick={()=>window.dispatchEvent(new CustomEvent('vcore-jukebox',{detail:address}))}>
            <i aria-hidden="true">{song && <b>♫</b>}</i><span className="truncate">{song||'Jukebox'}</span>
          </button>
          {song && <button title="Dance" onClick={()=>playEmote('celebrate')}>Dance</button>}
        </div>}
        <canvas
          ref={canvasRef}
          className="rs-stage"
          tabIndex={-1}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
        {hasOwnSeat && !chatOpen && (
          <>
            <div
              className="rs-move-pad rs-move-pad--stick"
              onContextMenu={(e) => e.preventDefault()}
            >
              <div
                role="button"
                aria-label="Move - drag to walk, push all the way out to run"
                title="Drag to walk, push to the edge to run"
                onPointerDown={stickStart}
                onPointerMove={stickMove}
                onPointerUp={stickEnd}
                onPointerCancel={stickEnd}
                className="rs-move-stick"
              >
                <span aria-hidden="true" className="rs-move-stick-ring" />
                <span ref={knobRef} aria-hidden="true" className="rs-move-stick-knob" />
              </div>
            </div>
            <div
              className="rs-move-pad rs-move-pad--jump"
              onContextMenu={(e) => e.preventDefault()}
            >
              <button
                type="button"
                aria-label="Jump"
                title="Jump"
                onPointerDown={(e) => {
                  e.preventDefault();
                  padJump();
                }}
                className="rs-move-jump"
              >
                <ChevronsUp className="w-5 h-5" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
