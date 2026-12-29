/**
 * pixel-avatar.ts
 * Core pixel-art avatar engine: sprite definitions, animation state machine,
 * and canvas renderer. 64x64 pixel art, imageSmoothingEnabled = false.
 */

import { composeV3 } from './avatar/compose';

export const JUMP_ANIMATIONS = ['jump_down', 'jump_up', 'jump_left', 'jump_right'] as const;
type JumpAnimation = typeof JUMP_ANIMATIONS[number];
const JUMP_LIFT = [0, 0, 6, 11, 8, 3, 0];
const JUMP_FPS = 16;
export const JUMP_DURATION_MS = JUMP_LIFT.length * 1000 / JUMP_FPS;
export const JUMP_HEADROOM = Math.max(...JUMP_LIFT);

export function isJumpAnimation(name: AnimationName): name is JumpAnimation {
    return JUMP_ANIMATIONS.some((jump) => jump === name);
}

export type AnimationName =
    | 'idle' | 'idle_up' | 'idle_left' | 'idle_right'
    | 'walk_up' | 'walk_down' | 'walk_left' | 'walk_right'
    | JumpAnimation
    | 'sit_down' | 'sit_up' | 'sit_left' | 'sit_right'
    | 'working' | 'sleeping' | 'thinking' | 'alert'
    | 'rushing_down' | 'rushing_up' | 'rushing_left' | 'rushing_right'
    | 'wave' | 'point' | 'carry' | 'carry_down' | 'carry_up' | 'carry_left' | 'carry_right'
    | 'operate' | 'talk' | 'celebrate' | 'error' | 'offline';

export interface AnimationDef {
    name: AnimationName;
    frames: number;
    fps: number;
    loop: boolean;
}

export const ANIMATION_CATALOGUE: AnimationDef[] = [
    { name: 'idle',        frames: 4, fps: 4,  loop: true },
    { name: 'idle_up',     frames: 4, fps: 4,  loop: true },
    { name: 'idle_left',   frames: 4, fps: 4,  loop: true },
    { name: 'idle_right',  frames: 4, fps: 4,  loop: true },
    { name: 'walk_down',   frames: 4, fps: 8,  loop: true },
    { name: 'walk_up',     frames: 4, fps: 8,  loop: true },
    { name: 'walk_left',   frames: 4, fps: 8,  loop: true },
    { name: 'walk_right',  frames: 4, fps: 8,  loop: true },
    ...JUMP_ANIMATIONS.map((name) => ({ name, frames: JUMP_LIFT.length, fps: JUMP_FPS, loop: false })),
    { name: 'sit_down',    frames: 2, fps: 2,  loop: true },
    { name: 'sit_up',      frames: 2, fps: 2,  loop: true },
    { name: 'sit_left',    frames: 2, fps: 2,  loop: true },
    { name: 'sit_right',   frames: 2, fps: 2,  loop: true },
    { name: 'working',     frames: 4, fps: 6,  loop: true },
    { name: 'sleeping',    frames: 3, fps: 2,  loop: true },
    { name: 'rushing_down',  frames: 4, fps: 12, loop: true },
    { name: 'rushing_up',    frames: 4, fps: 12, loop: true },
    { name: 'rushing_left',  frames: 4, fps: 12, loop: true },
    { name: 'rushing_right', frames: 4, fps: 12, loop: true },
    { name: 'thinking',    frames: 3, fps: 3,  loop: true },
    { name: 'alert',       frames: 3, fps: 6,  loop: false },
    { name: 'wave',        frames: 4, fps: 6,  loop: true },
    { name: 'point',       frames: 2, fps: 2,  loop: true },
    { name: 'carry',       frames: 4, fps: 8,  loop: true },
    { name: 'carry_down',  frames: 4, fps: 8,  loop: true },
    { name: 'carry_up',    frames: 4, fps: 8,  loop: true },
    { name: 'carry_left',  frames: 4, fps: 8,  loop: true },
    { name: 'carry_right', frames: 4, fps: 8,  loop: true },
    { name: 'operate',     frames: 4, fps: 6,  loop: true },
    { name: 'talk',        frames: 2, fps: 4,  loop: true },
    { name: 'celebrate',   frames: 4, fps: 8,  loop: true },
    { name: 'error',       frames: 2, fps: 4,  loop: true },
    { name: 'offline',     frames: 1, fps: 1,  loop: true },
];

/**
 * Emote picker groups (actions / states / moves / seating). Shared by the
 * avatar studio and Mission Control so both offer the same emote vocabulary.
 */
export const EMOTE_GROUPS: { title: string; items: AnimationName[] }[] = [
    { title: 'Actions', items: ['wave', 'point', 'talk', 'celebrate', 'carry', 'carry_down', 'carry_up', 'carry_left', 'carry_right', 'operate'] },
    { title: 'States', items: ['thinking', 'alert', 'error', 'offline', 'working', 'sleeping'] },
    { title: 'Moves', items: ['rushing_down', 'rushing_up', 'rushing_left', 'rushing_right'] },
    { title: 'Seating', items: ['sit_down', 'sit_up', 'sit_left', 'sit_right'] },
];

export interface AvatarPalette {
    /** Independent v3 eye colors; absent values use the reference colors. */
    eyeColor?: string;
    eyeHighlightColor?: string;
    skin: string;
    hair: string;
    outfit: string;
    outline: string;
    bg: string;
    shadow: string;
    highlight: string;
    accent: string;
    gender: 'male' | 'female';
    /** v3 body family. Absent on legacy palettes, which stay male/female. */
    bodyFamily?: 'male' | 'female' | 'robot';
    /** Which painter draws this palette. Absent means the legacy v2 painter. */
    artVersion?: 'v2' | 'v3';
    /** Part-editor schema, used only to distinguish v3 selections from legacy ignored values. */
    v3Parts?: { version: 1 };
    build: 'slim' | 'normal' | 'broad';
    hairStyle:
        | 'default' | 'short' | 'medium' | 'long' | 'very_long' | 'buzz' | 'ponytail' | 'twin_tails'
        | 'bald' | 'mohawk' | 'afro' | 'buns' | 'bob' | 'undercut';
    outfitTop:
        | 'default' | 'shirt' | 'jacket' | 'utility_vest' | 'hoodie' | 'tank_top' | 'trench_coat' | 'suit'
        | 'lab_coat' | 'apron' | 'polo' | 'sweater';
    pants: 'default' | 'slim' | 'cargo' | 'shorts' | 'skirt' | 'suit';
    boots: 'default' | 'sneakers' | 'boots' | 'heavy_boots' | 'heels' | 'sandals' | 'dress_shoes' | 'barefoot';
    belt: 'none' | 'belt';
    pantsColor: string;
    bootsColor: string;
    /** Suit dress-shirt color. Optional: defaults to a near-white tint of `outfit`. */
    shirtColor?: string;
    /** Suit necktie color. Optional: defaults to `accent`. */
    tieColor?: string;
    /** Belt buckle color. Optional: defaults to `accent`. */
    buckleColor?: string;
    /** Headwear. Optional (legacy palettes have none). */
    headwear?: 'none' | 'cap' | 'beanie' | 'hard_hat' | 'cowboy_hat' | 'party_hat' | 'headphones' | 'bandana';
    /** Headwear color. Optional: defaults to `hairAccColor`. */
    headwearColor?: string;
    /** Facial hair. Optional (legacy palettes have none). */
    facialHair?: 'none' | 'mustache' | 'beard' | 'goatee';
    /** Gloves recolor both hands. Optional (legacy palettes have none). */
    gloves?: 'none' | 'gloves';
    /** Glove color. Optional: defaults to a dark neutral. */
    gloveColor?: string;
    /** Neck scarf. Optional (legacy palettes have none). */
    scarf?: 'none' | 'scarf';
    /** Scarf color. Optional: defaults to `accent`. */
    scarfColor?: string;
    /** Small chest badge/lanyard dot. Optional (legacy palettes have none). */
    badge?: 'none' | 'badge';
    hairAccessory: 'none' | 'ribbon' | 'headband';
    faceAccessory: 'none' | 'glasses' | 'sunglasses' | 'eyepatch' | 'monocle' | 'goggles';
    hairAccColor: string;
    faceAccColor: string;
}

export const DEFAULT_PALETTES: AvatarPalette[] = [
    // Classic Blue - default/fallback look: navy jacket + sky-blue details so
    // the jacket reads cool, with a gold buckle kept separate from the accent
    // (slate-navy pants + leather boots so nothing collapses into a single
    // dark blob at 64px).
    { skin: '#f5c5a3', hair: '#43301f', outfit: '#2f66c4', outline: '#16213e', bg: 'transparent', shadow: '#c8956a', highlight: '#ffe4cb', accent: '#8fd3ff', pantsColor: '#27374d', bootsColor: '#5c4033', gender: 'male',   build: 'normal', hairStyle: 'medium',     outfitTop: 'jacket',       pants: 'slim',     boots: 'boots',        belt: 'belt', hairAccessory: 'none',     faceAccessory: 'none',        hairAccColor: '#f4c542', faceAccColor: '#2c2c2c', buckleColor: '#f4c542' },
    { skin: '#dda882', hair: '#7c3f00', outfit: '#27ae60', outline: '#1a1a2e', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#2ecc71', pantsColor: '#2c3e50', bootsColor: '#5d4037', gender: 'male',   build: 'broad', hairStyle: 'short',      outfitTop: 'utility_vest', pants: 'cargo',    boots: 'heavy_boots',  belt: 'belt', hairAccessory: 'none',     faceAccessory: 'glasses',     hairAccColor: '#2ecc71', faceAccColor: '#2c2c2c' },
    { skin: '#c8835a', hair: '#1a1a1a', outfit: '#8e44ad', outline: '#1a1a2e', bg: 'transparent', shadow: '#a0623a', highlight: '#e8a080', accent: '#3498db', pantsColor: '#1a1a2e', bootsColor: '#222222', gender: 'female', build: 'slim',   hairStyle: 'long',       outfitTop: 'hoodie',       pants: 'slim',     boots: 'sneakers',     belt: 'belt', hairAccessory: 'ribbon',   faceAccessory: 'none',        hairAccColor: '#ff6b9d', faceAccColor: '#2c2c2c' },
    { skin: '#f0d5b0', hair: '#d4a050', outfit: '#c0392b', outline: '#1a1a2e', bg: 'transparent', shadow: '#d4a877', highlight: '#fff0d5', accent: '#16a085', pantsColor: '#2c3e50', bootsColor: '#4a3728', gender: 'female', build: 'normal', hairStyle: 'ponytail',   outfitTop: 'jacket',       pants: 'skirt',    boots: 'heels',        belt: 'belt', hairAccessory: 'headband', faceAccessory: 'none',        hairAccColor: '#16a085', faceAccColor: '#2c2c2c' },
    // v2 curated presets (appended; first four keep their paletteFromSeed slots)
    { skin: '#e8b89a', hair: '#1a1a1a', outfit: '#c0392b', outline: '#1a1a2e', bg: 'transparent', shadow: '#c98a5e', highlight: '#ffd9b3', accent: '#f39c12', pantsColor: '#2c3e50', bootsColor: '#3d2b1f', gender: 'male',   build: 'broad', hairStyle: 'buzz',       outfitTop: 'jacket',       pants: 'cargo',    boots: 'heavy_boots',  belt: 'belt', hairAccessory: 'none',     faceAccessory: 'none',        hairAccColor: '#f39c12', faceAccColor: '#2c2c2c' },
    { skin: '#dda882', hair: '#3d2b1f', outfit: '#2e7d46', outline: '#1a1a2e', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#f39c12', pantsColor: '#7a6a3a', bootsColor: '#5d4037', gender: 'male',   build: 'normal', hairStyle: 'medium',     outfitTop: 'utility_vest', pants: 'cargo',    boots: 'heavy_boots',  belt: 'belt', hairAccessory: 'none',     faceAccessory: 'none',        hairAccColor: '#f39c12', faceAccColor: '#2c2c2c' },
    { skin: '#f5c5a3', hair: '#ff6b9d', outfit: '#8e44ad', outline: '#1a1a2e', bg: 'transparent', shadow: '#c8956a', highlight: '#ffe4cb', accent: '#00e5ff', pantsColor: '#2d6ed6', bootsColor: '#ffffff', gender: 'female', build: 'slim',   hairStyle: 'twin_tails', outfitTop: 'hoodie',       pants: 'shorts',   boots: 'sneakers',     belt: 'belt', hairAccessory: 'ribbon',   faceAccessory: 'none',        hairAccColor: '#ff6b9d', faceAccColor: '#2c2c2c' },
    { skin: '#f0d5b0', hair: '#2c2c2c', outfit: '#e8ecf1', outline: '#1a1a2e', bg: 'transparent', shadow: '#d4a877', highlight: '#fff0d5', accent: '#2d6ed6', pantsColor: '#4a4a52', bootsColor: '#2c2c2c', gender: 'male',   build: 'slim',   hairStyle: 'short',      outfitTop: 'shirt',        pants: 'slim',     boots: 'sneakers',     belt: 'belt', hairAccessory: 'none',     faceAccessory: 'glasses',     hairAccColor: '#2d6ed6', faceAccColor: '#2c2c2c' },
    { skin: '#dda882', hair: '#101014', outfit: '#2c3e50', outline: '#1a1a2e', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#e84393', pantsColor: '#1a1a2e', bootsColor: '#1a1a1a', gender: 'male',   build: 'normal', hairStyle: 'long',       outfitTop: 'hoodie',       pants: 'slim',     boots: 'boots',        belt: 'belt', hairAccessory: 'none',     faceAccessory: 'sunglasses',  hairAccColor: '#e84393', faceAccColor: '#1a1a1a' },
    { skin: '#f8dcc5', hair: '#7c3f00', outfit: '#ffffff', outline: '#1a1a2e', bg: 'transparent', shadow: '#e0b48f', highlight: '#fff2df', accent: '#e84393', pantsColor: '#e84393', bootsColor: '#ffffff', gender: 'female', build: 'normal', hairStyle: 'ponytail',   outfitTop: 'jacket',       pants: 'skirt',    boots: 'sneakers',     belt: 'belt', hairAccessory: 'headband', faceAccessory: 'none',        hairAccColor: '#e84393', faceAccColor: '#2c2c2c' },
    // Matched formal suit: charcoal jacket + trousers, gold tie, black shoes.
    { skin: '#e8b89a', hair: '#2c2c2c', outfit: '#232a3d', outline: '#12161f', bg: 'transparent', shadow: '#c98a5e', highlight: '#ffd9b3', accent: '#c9a227', pantsColor: '#232a3d', bootsColor: '#1a1a1e', shirtColor: '#f2f4f7', tieColor: '#8e2f3c', gender: 'male', build: 'normal', hairStyle: 'short', outfitTop: 'suit', pants: 'suit', boots: 'boots', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#c9a227', faceAccColor: '#2c2c2c' },
    // v3 presets: show off headwear, facial hair, new tops/footwear, gloves/scarf.
    { skin: '#dda882', hair: '#3d2b1f', outfit: '#f39c12', outline: '#1a1a2e', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#2c3e50', pantsColor: '#3a4a5a', bootsColor: '#4a3728', gender: 'male', build: 'broad', hairStyle: 'short', outfitTop: 'utility_vest', pants: 'cargo', boots: 'heavy_boots', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#f1c40f', faceAccColor: '#2c2c2c', headwear: 'hard_hat', headwearColor: '#f1c40f', facialHair: 'beard', gloves: 'gloves', gloveColor: '#3a4a5a' },
    { skin: '#f0d5b0', hair: '#2c2c2c', outfit: '#1f3a5f', outline: '#101828', bg: 'transparent', shadow: '#d4a877', highlight: '#fff0d5', accent: '#1f3a5f', pantsColor: '#1a2436', bootsColor: '#1a1a1e', gender: 'male', build: 'normal', hairStyle: 'short', outfitTop: 'jacket', pants: 'slim', boots: 'boots', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#1f3a5f', faceAccColor: '#2c2c2c', headwear: 'cap', headwearColor: '#1f3a5f', badge: 'badge', buckleColor: '#c9a227' },
    { skin: '#e8b89a', hair: '#6b4a2b', outfit: '#a3492f', outline: '#1a1a2e', bg: 'transparent', shadow: '#c98a5e', highlight: '#ffd9b3', accent: '#e0a83c', pantsColor: '#5a4630', bootsColor: '#5c4033', gender: 'male', build: 'normal', hairStyle: 'short', outfitTop: 'shirt', pants: 'slim', boots: 'boots', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#e0a83c', faceAccColor: '#2c2c2c', headwear: 'cowboy_hat', headwearColor: '#8b5a2b', facialHair: 'mustache' },
    { skin: '#f5c5a3', hair: '#7c3f00', outfit: '#f2f4f7', outline: '#2c2c2c', bg: 'transparent', shadow: '#c8956a', highlight: '#ffe4cb', accent: '#e74c3c', pantsColor: '#4a4a52', bootsColor: '#2c2c2c', gender: 'female', build: 'normal', hairStyle: 'buns', outfitTop: 'apron', pants: 'slim', boots: 'dress_shoes', belt: 'none', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#e74c3c', faceAccColor: '#2c2c2c', scarf: 'scarf', scarfColor: '#e74c3c' },
    { skin: '#f0d5b0', hair: '#2c2c2c', outfit: '#eef2f6', outline: '#1f3a5f', bg: 'transparent', shadow: '#d4a877', highlight: '#fff0d5', accent: '#2e86c1', pantsColor: '#2c3e50', bootsColor: '#1a1a1e', gender: 'male', build: 'normal', hairStyle: 'short', outfitTop: 'lab_coat', pants: 'slim', boots: 'dress_shoes', belt: 'none', hairAccessory: 'none', faceAccessory: 'glasses', hairAccColor: '#2e86c1', faceAccColor: '#2c2c2c', gloves: 'gloves', gloveColor: '#7fb8e6', badge: 'badge' },
    { skin: '#e8b89a', hair: '#3d2b1f', outfit: '#dfe6ee', outline: '#1a2436', bg: 'transparent', shadow: '#c98a5e', highlight: '#ffd9b3', accent: '#27ae60', pantsColor: '#34495e', bootsColor: '#2c2c2c', gender: 'female', build: 'slim', hairStyle: 'bob', outfitTop: 'lab_coat', pants: 'slim', boots: 'sneakers', belt: 'none', hairAccessory: 'none', faceAccessory: 'goggles', hairAccColor: '#27ae60', faceAccColor: '#2c2c2c', gloves: 'gloves', gloveColor: '#27ae60' },
    { skin: '#f8dcc5', hair: '#ff6b9d', outfit: '#8e44ad', outline: '#1a1a2e', bg: 'transparent', shadow: '#e0b48f', highlight: '#fff2df', accent: '#f1c40f', pantsColor: '#2d6ed6', bootsColor: '#ffffff', gender: 'female', build: 'slim', hairStyle: 'twin_tails', outfitTop: 'jacket', pants: 'skirt', boots: 'sneakers', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#f1c40f', faceAccColor: '#2c2c2c', headwear: 'party_hat', headwearColor: '#f1c40f' },
    { skin: '#c8835a', hair: '#101014', outfit: '#2c3e50', outline: '#0f1520', bg: 'transparent', shadow: '#a0623a', highlight: '#e8a080', accent: '#00e5ff', pantsColor: '#1a1a2e', bootsColor: '#2c2c2c', gender: 'male', build: 'slim', hairStyle: 'undercut', outfitTop: 'hoodie', pants: 'slim', boots: 'sneakers', belt: 'belt', hairAccessory: 'none', faceAccessory: 'sunglasses', hairAccColor: '#00e5ff', faceAccColor: '#1a1a1a', headwear: 'headphones', headwearColor: '#e84393' },
    { skin: '#f0d5b0', hair: '#e84393', outfit: '#1a1a1e', outline: '#0d0d12', bg: 'transparent', shadow: '#d4a877', highlight: '#fff0d5', accent: '#e84393', pantsColor: '#2c2c2c', bootsColor: '#111111', gender: 'male', build: 'normal', hairStyle: 'mohawk', outfitTop: 'jacket', pants: 'cargo', boots: 'heavy_boots', belt: 'belt', hairAccessory: 'none', faceAccessory: 'eyepatch', hairAccColor: '#e84393', faceAccColor: '#2c2c2c' },
    { skin: '#dda882', hair: '#3d2b1f', outfit: '#d98f00', outline: '#7a5200', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#8b5a2b', pantsColor: '#b8770a', bootsColor: '#8b5a2b', gender: 'male', build: 'normal', hairStyle: 'bald', outfitTop: 'trench_coat', pants: 'slim', boots: 'sandals', belt: 'none', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#8b5a2b', faceAccColor: '#2c2c2c', scarf: 'scarf', scarfColor: '#8b5a2b' },
    { skin: '#f8dcc5', hair: '#2c2c2c', outfit: '#3b3f4a', outline: '#12161f', bg: 'transparent', shadow: '#e0b48f', highlight: '#fff2df', accent: '#e84393', shirtColor: '#ffffff', tieColor: '#e84393', pantsColor: '#3b3f4a', bootsColor: '#1a1a1e', gender: 'female', build: 'slim', hairStyle: 'bob', outfitTop: 'suit', pants: 'suit', boots: 'heels', belt: 'belt', hairAccessory: 'none', faceAccessory: 'none', hairAccColor: '#e84393', faceAccColor: '#2c2c2c' },
    { skin: '#dda882', hair: '#2c2c2c', outfit: '#e74c3c', outline: '#1a1a2e', bg: 'transparent', shadow: '#b0704d', highlight: '#f0c090', accent: '#f1c40f', pantsColor: '#2c3e50', bootsColor: '#ffffff', gender: 'female', build: 'normal', hairStyle: 'ponytail', outfitTop: 'shirt', pants: 'shorts', boots: 'sneakers', belt: 'none', hairAccessory: 'headband', faceAccessory: 'none', hairAccColor: '#f1c40f', faceAccColor: '#2c2c2c' },
];

interface FrameSpec {
    headOffset:  number;
    legPhase:    number;
    armPhase:    number;
    eyeOpen:     boolean;
    mouthState:  'normal' | 'open' | 'happy' | 'sleeping';
    bodyLean:    number;
    direction:   'front' | 'back' | 'left' | 'right';
    handRaise:   'none' | 'right' | 'both';
    zzz:         boolean;
    excl:        boolean;
    thought:     boolean;
    typing:      boolean;
    // v2 optional overlays (absent = legacy behavior, all old specs keep working)
    handAlt?:    boolean; // alternate typing-hand offsets (working frames)
    glyphDX?:    number;  // horizontal drift for zzz / thought bubbles
    armWave?:    boolean; // raised-arm wave wobble (wave action)
    prop?:       'none' | 'box' | 'console'; // held/workplace props (carry/operate)
    dizzy?:      boolean; // X eyes (error action)
    desat?:      boolean; // grayscale whole sprite (offline action)
}

function jumpFrames(direction: FrameSpec['direction']): FrameSpec[] {
    return JUMP_LIFT.map((lift, frame) => ({
        headOffset: frame === 1 || frame === 5 ? 2 : 0,
        legPhase: lift > 3 ? 1 : 0,
        armPhase: lift > 3 ? 1 : 0,
        eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction,
        handRaise: 'none', zzz: false, excl: false, thought: false, typing: false,
    }));
}

const FRAME_SPECS: Record<AnimationName, FrameSpec[]> = {
    jump_down: jumpFrames('front'),
    jump_up: jumpFrames('back'),
    jump_left: jumpFrames('left'),
    jump_right: jumpFrames('right'),
    idle: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    idle_up: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    idle_left: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    idle_right: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    sit_down: [
        { headOffset: 1,  legPhase: 3, armPhase: 3, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 2,  legPhase: 3, armPhase: 3, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    sit_up: [
        { headOffset: 1,  legPhase: 3, armPhase: 3, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 2,  legPhase: 3, armPhase: 3, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    sit_left: [
        { headOffset: 1,  legPhase: 3, armPhase: 3, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 2,  legPhase: 3, armPhase: 3, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    sit_right: [
        { headOffset: 1,  legPhase: 3, armPhase: 3, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 2,  legPhase: 3, armPhase: 3, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    walk_down: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 2, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    walk_up: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back', handRaise: 'none',   zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back', handRaise: 'none',   zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 2, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back', handRaise: 'none',   zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'back', handRaise: 'none',   zzz: false, excl: false, thought: false, typing: false },
    ],
    walk_left: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 2, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'left',  handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    walk_right: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 2, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
    ],
    working: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: true },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: true },
    ],
    sleeping: [
        { headOffset: 2,  legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'sleeping', bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: true,  excl: false, thought: false, typing: false, glyphDX: 0 },
        { headOffset: 3,  legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'sleeping', bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: true,  excl: false, thought: false, typing: false, glyphDX: 1 },
        { headOffset: 2,  legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'sleeping', bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: true,  excl: false, thought: false, typing: false, glyphDX: 2 },
    ],
    // rushing_* = the urgent "heading to a job" gait: same stride as walk_* but
    // faster (fps 12), arms pumping (armPhase 1/2), mouth open, torso leaning
    // into the direction of travel (left/right only; front/back have no lean).
    rushing_down: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
    ],
    rushing_up: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'back',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'back',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'back',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 0,  direction: 'back',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
    ],
    rushing_left: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: -2, direction: 'left',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: -2, direction: 'left',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: -2, direction: 'left',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: -2, direction: 'left',  handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
    ],
    rushing_right: [
        { headOffset: 0,  legPhase: 1, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 2,  direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 2,  direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 1, eyeOpen: true,  mouthState: 'open',     bodyLean: 2,  direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 2, eyeOpen: true,  mouthState: 'open',     bodyLean: 2,  direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false },
    ],
    thinking: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: true,  typing: false, glyphDX: 0 },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: true,  typing: false, glyphDX: 1 },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: true,  typing: false, glyphDX: 0 },
    ],
    alert: [
        { headOffset: -2, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'open',     bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: true,  thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: true,  thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'open',     bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: true,  thought: false, typing: false },
    ],
    wave: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false, armWave: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false, armWave: true },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false, armWave: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false, armWave: true },
    ],
    point: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 1, direction: 'right', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 1, direction: 'right', handRaise: 'right', zzz: false, excl: false, thought: false, typing: false },
    ],
    carry: [
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
    ],
    carry_down: [
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'front', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
    ],
    carry_up: [
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'back', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'back', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'back', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'back', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
    ],
    carry_left: [
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'left', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'left', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'left', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'left', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
    ],
    carry_right: [
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true, mouthState: 'normal', bodyLean: 0, direction: 'right', handRaise: 'none', zzz: false, excl: false, thought: false, typing: false, prop: 'box' },
    ],
    operate: [
        { headOffset: 0,  legPhase: 3, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: false },
        { headOffset: 0,  legPhase: 3, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: true },
        { headOffset: -1, legPhase: 3, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: false },
        { headOffset: -1, legPhase: 3, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: true,  handAlt: true },
    ],
    talk: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'open',     bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false },
    ],
    celebrate: [
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 1, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: -1, legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: false, thought: false, typing: false },
        { headOffset: 0,  legPhase: 2, armPhase: 0, eyeOpen: false, mouthState: 'happy',    bodyLean: 0, direction: 'front', handRaise: 'both',  zzz: false, excl: false, thought: false, typing: false },
    ],
    error: [
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'open',     bodyLean: 1, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, dizzy: true },
        { headOffset: 0,  legPhase: 0, armPhase: 0, eyeOpen: true,  mouthState: 'open',     bodyLean: -1, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, dizzy: true },
    ],
    offline: [
        { headOffset: 1,  legPhase: 0, armPhase: 0, eyeOpen: false, mouthState: 'normal',   bodyLean: 0, direction: 'front', handRaise: 'none',  zzz: false, excl: false, thought: false, typing: false, desat: true },
    ],
};

function composeFrame(spec: FrameSpec, palette: AvatarPalette): Map<string, string> {
    const pixels = new Map<string, string>();

    function blit(vr: number, vc: number, color: string) {
        for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) {
            const cr = vr * 2 + dr; const cc = vc * 2 + dc;
            if (cr >= 0 && cr < 64 && cc >= 0 && cc < 64)
                pixels.set(cr + "," + cc, color);
        }
    }
    function blitRect(vr: number, vc: number, rows: number, cols: number, color: string) {
        for (let r = vr; r < vr + rows; r++) for (let c = vc; c < vc + cols; c++) blit(r, c, color);
    }

    let S  = palette.skin;
    let H  = palette.hair;
    let O  = palette.outfit;
    let L  = palette.outline;
    let A  = palette.accent;
    let BK = palette.buckleColor || palette.accent;
    let W  = palette.shadow;
    let G  = palette.highlight;
    let P  = palette.pantsColor  ?? palette.outline;
    let BT = palette.bootsColor  ?? '#3d2b1f';
    let HAC = palette.hairAccColor ?? '#ffcc00';
    let FAC = palette.faceAccColor  ?? '#2c2c2c';
    // Optional per-feature colors (defaults keep legacy palettes unchanged).
    let HWC = palette.headwearColor || HAC;
    let GVC = palette.gloveColor    || shadeHex(palette.outfit, 0.45);
    let SCC = palette.scarfColor    || A;
    const hairAccessory = palette.hairAccessory ?? 'none';
    const faceAccessory = palette.faceAccessory ?? 'none';
    const headwearType  = palette.headwear   ?? 'none';
    const facialHairType = palette.facialHair ?? 'none';
    const glovesType    = palette.gloves     ?? 'none';
    const scarfType     = palette.scarf      ?? 'none';
    const badgeType     = palette.badge      ?? 'none';
    // Hands are recolored when gloves are worn (gloves default dark).
    const handC = glovesType === 'gloves' ? GVC : S;

    const shade = shadeHex;
    const lighten = lightenHex;
    // v2 region ramps: base / dark / deep / light + per-region outline derived
    // from the region color (no more global black halo on light hair).
    const OW  = shade(O, 0.28);   // outfit dark
    const OD  = shade(O, 0.5);    // outfit deep
    const OL  = lighten(O, 0.25); // outfit light
    const oO  = shade(O, 0.62);   // outfit outline
    const PW  = shade(P, 0.28);
    const PD  = shade(P, 0.5);
    const oP  = shade(P, 0.62);
    let BTW = shade(BT, 0.28);
    let BTL = lighten(BT, 0.28); // boot highlight (toe cap / cuff)
    const BTB = shade(BT, 0.25);   // belt leather (matches the shoes)
    const oB  = shade(BT, 0.62);   // boot/belt outline
    // Formal suit: dress shirt + tie, both overridable per palette (fall back
    // to a near-white tint of the suit / the accent color). PO = trouser crease.
    const OS  = palette.shirtColor || lighten(O, 0.82);
    const TC  = palette.tieColor || A;
    const PO  = lighten(P, 0.22);
    const HD  = shade(H, 0.3);    // hair dark
    const HL  = lighten(H, 0.3);  // hair shine
    const oH  = shade(H, 0.55);   // hair outline
    // Headwear / gloves / scarf ramps (own outlines so light hats don't halo).
    const HWL = lighten(HWC, 0.28);
    const HWD = shade(HWC, 0.32);
    const oHW = shade(HWC, 0.6);
    const SCCD = shade(SCC, 0.32);
    const oSC  = shade(SCC, 0.6);
    const SD  = shade(S, 0.35);   // skin deep (nose, ears inner, mouth dark)
    const oS  = shade(S, 0.55);   // skin outline
    const EYE_W = '#ffffff';      // true eye white (was skin highlight)
    const MOUTH_D = '#5a2a2a';    // open-mouth dark

    const beltType   = palette.belt       ?? 'belt'; // 'none' = outfit continues, same skeleton
    const gender     = palette.gender     ?? 'male';
    const build      = palette.build      ?? 'normal';
    const hairStyle  = palette.hairStyle  ?? 'medium';
    const outfitTop  = palette.outfitTop  ?? 'jacket';
    const pantsType  = palette.pants      ?? 'slim';
    const bootsType  = palette.boots      ?? 'boots';
    // Barefoot: draw the feet in skin tones (belt keeps the original leather).
    if (bootsType === 'barefoot') {
        BT = S; BTW = shade(S, 0.28); BTL = lighten(S, 0.28);
    }

    // v2: odd torso widths only (5/7/9) so the torso centers exactly on the
    // head/legs axis. The old even width (6) sat half a pixel left and made
    // normal-build arms read lopsided. Slim < head < broad reads stocky.
    const bodyW = build === 'slim' ? 5 : build === 'broad' ? 9 : 7;
    const legW  = build === 'broad' ? 3 : 2;

    const isSide = spec.direction === 'left' || spec.direction === 'right';
    const isBack = spec.direction === 'back';
    const isSitting = spec.legPhase === 3;

    const vcx = 16 + Math.round(spec.bodyLean / 2);
    const hBob = spec.headOffset;

    const vHairTop  = 6 + hBob;
    const vFaceTop  = vHairTop + 2;
    const vNeck     = vFaceTop + 5;
    const vTorsoTop = vNeck + 1;
    const vBeltRow  = vTorsoTop + (isSitting ? 4 : 5);
    const vLegsTop  = vBeltRow + (isSitting ? 1 : 2);

    // v2: wider chibi face (7px) — same rows, so skeleton/feet math unchanged.
    const fW = 7;
    const fX = vcx - Math.floor(fW / 2);

    if (isBack) {
        // v2: back hair varies per style (was a single silhouette).
        const backTop = vHairTop - 1;
        if (hairStyle === 'bald') {
            blitRect(vHairTop, vcx-3, 4, 7, S);
            blitRect(backTop, vcx-3, 1, 7, oS);
            blitRect(vHairTop, vcx-4, 4, 1, oS); blitRect(vHairTop, vcx+3, 4, 1, oS);
        } else if (hairStyle === 'mohawk') {
            blitRect(vHairTop-2, vcx-1, 3, 3, H);
            blitRect(vHairTop, vcx-3, 2, 7, S);
            blit(vHairTop, vcx-4, oS); blit(vHairTop, vcx+3, oS);
            blitRect(vHairTop-2, vcx-2, 3, 1, oH); blitRect(vHairTop-2, vcx+2, 3, 1, oH);
        } else if (hairStyle === 'afro') {
            blitRect(vHairTop-2, vcx-5, 5, 11, H);
            blitRect(vHairTop-1, vcx-3, 1, 3, HL);
            blitRect(vHairTop-3, vcx-4, 1, 9, oH);
            blitRect(vHairTop-2, vcx-6, 5, 1, oH); blitRect(vHairTop-2, vcx+6, 5, 1, oH);
            blitRect(vHairTop+2, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'buns') {
            blitRect(vHairTop, vcx-4, 4, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop-2, vcx-5, 3, 3, H); blitRect(vHairTop-2, vcx+3, 3, 3, H);
            blitRect(vHairTop-3, vcx-4, 1, 3, oH); blitRect(vHairTop-3, vcx+4, 1, 3, oH);
            blitRect(vHairTop-1, vcx-4, 1, 9, oH);
            blitRect(vHairTop+4, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'bob') {
            blitRect(vHairTop, vcx-4, 5, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop, vcx-5, 5, 1, oH); blitRect(vHairTop, vcx+5, 5, 1, oH);
            blitRect(vHairTop+4, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'undercut') {
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop+2, vcx-5, 2, 11, HD);
            blitRect(vHairTop, vcx-5, 3, 1, oH); blitRect(vHairTop, vcx+5, 3, 1, oH);
        } else if (hairStyle === 'buzz') {
            blitRect(vHairTop, vcx-4, 2, 9, H);
            blitRect(vHairTop, vcx-2, 1, 5, HL);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 2, 1, oH); blitRect(vHairTop, vcx+5, 2, 1, oH);
            blitRect(vHairTop+2, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'short') {
            blitRect(backTop, vcx-4, 1, 9, oH);
            blitRect(vHairTop, vcx-4, 4, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop, vcx-5, 4, 1, oH); blitRect(vHairTop, vcx+5, 4, 1, oH);
            blitRect(vHairTop+4, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'ponytail') {
            blitRect(backTop, vcx-4, 1, 9, oH);
            blitRect(vHairTop, vcx-4, 4, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop, vcx-5, 4, 1, oH); blitRect(vHairTop, vcx+5, 4, 1, oH);
            // centered hanging tail + tie (symmetric from behind)
            blitRect(vHairTop+4, vcx-1, 3, 3, H);
            blitRect(vHairTop+4, vcx-1, 1, 3, A);
            blitRect(vHairTop+4, vcx-2, 3, 1, oH); blitRect(vHairTop+4, vcx+2, 3, 1, oH);
            blitRect(vHairTop+7, vcx-1, 1, 3, oH);
        } else if (hairStyle === 'twin_tails') {
            blitRect(backTop, vcx-4, 1, 9, oH);
            blitRect(vHairTop, vcx-4, 4, 9, H);
            blitRect(vHairTop, vcx-3, 2, 3, HL);
            blitRect(vHairTop, vcx-5, 4, 1, oH); blitRect(vHairTop, vcx+5, 4, 1, oH);
            // twin tails + ties (mirrored pairs)
            blitRect(vHairTop+4, vcx-6, 3, 2, H); blitRect(vHairTop+4, vcx+5, 3, 2, H);
            blit(vHairTop+4, vcx-5, A); blit(vHairTop+5, vcx-5, A);
            blit(vHairTop+4, vcx+5, A); blit(vHairTop+5, vcx+5, A);
            blitRect(vHairTop+4, vcx-7, 3, 1, oH); blitRect(vHairTop+4, vcx-4, 3, 1, oH);
            blitRect(vHairTop+4, vcx+4, 3, 1, oH); blitRect(vHairTop+4, vcx+7, 3, 1, oH);
            blitRect(vHairTop+7, vcx-6, 1, 2, oH); blitRect(vHairTop+7, vcx+5, 1, 2, oH);
        } else {
            // medium / long: full curtain down the back
            blitRect(backTop, vcx-4, 1, 9, oH);
            blitRect(vHairTop, vcx-4, 6, 9, H);
            blitRect(vHairTop, vcx-3, 3, 2, HL);
            blit(vHairTop+3, vcx-2, HD); blit(vHairTop+4, vcx-2, HD);
            blit(vHairTop+3, vcx+2, HD); blit(vHairTop+4, vcx+2, HD);
            blitRect(vHairTop, vcx-5, 6, 1, oH); blitRect(vHairTop, vcx+5, 6, 1, oH);
            blitRect(vHairTop+6, vcx-4, 1, 9, oH);
        }
    } else if (isSide) {
        const hX = vcx - 2;
        // All side hair drawn for right-facing. Left-facing is auto-flipped.
        // hX-N = back of head, hX+N = face/front side
        if (hairStyle === 'bald') {
            blitRect(vHairTop, hX-2, 2, 6, S);
            blitRect(vHairTop-1, hX-2, 1, 6, oS);
            blit(vHairTop, hX-3, oS); blit(vHairTop, hX+4, oS);
        } else if (hairStyle === 'mohawk') {
            blitRect(vHairTop-2, hX-1, 3, 3, H);
            blit(vHairTop-2, hX-2, oH); blit(vHairTop-2, hX+2, oH);
            blitRect(vHairTop, hX-2, 1, 6, oH);
        } else if (hairStyle === 'afro') {
            blitRect(vHairTop-2, hX-4, 5, 9, H);
            blitRect(vHairTop-1, hX-2, 1, 3, HL);
            blitRect(vHairTop-3, hX-1, 1, 5, oH);
            blitRect(vHairTop-2, hX-5, 5, 1, oH); blitRect(vHairTop-2, hX+4, 5, 1, oH);
            blitRect(vHairTop+2, hX-4, 1, 9, oH);
        } else if (hairStyle === 'buns') {
            blitRect(vHairTop, hX-2, 4, 6, H);
            blitRect(vHairTop-1, hX-3, 3, 2, H);
            blitRect(vHairTop-2, hX-2, 1, 3, oH);
            blitRect(vHairTop-1, hX-4, 1, 3, oH);
            blitRect(vHairTop, hX-3, 1, 6, oH); blitRect(vHairTop+4, hX-3, 1, 6, oH);
        } else if (hairStyle === 'bob') {
            blitRect(vHairTop, hX-2, 4, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+3, hX-4, 4, 3, HD);
            for (let r = vHairTop; r < vHairTop+3; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            for (let r = vHairTop+3; r < vHairTop+6; r++) { blit(r, hX-5, oH); blit(r, hX+4, oH); }
            blitRect(vHairTop+6, hX-4, 1, 3, oH);
            blitRect(vHairTop-1, hX-2, 1, 4, oH);
        } else if (hairStyle === 'undercut') {
            blitRect(vHairTop, hX-2, 2, 6, H);
            blitRect(vHairTop, hX-1, 2, 3, HL);
            blitRect(vHairTop+2, hX-3, 3, 1, HD);
            for (let r = vHairTop; r < vHairTop+3; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blitRect(vHairTop+2, hX-3, 1, 7, oH);
        } else if (hairStyle === 'buzz') {
            blitRect(vHairTop, hX-3, 2, 7, H);
            blitRect(vHairTop, hX-2, 1, 3, HL);
            blitRect(vHairTop-1, hX-1, 1, 2, oH);
            for (let r = vHairTop; r < vHairTop+2; r++) { blit(r, hX-4, oH); blit(r, hX+4, oH); }
            blitRect(vHairTop+2, hX-3, 1, 7, oH);
        } else if (hairStyle === 'short') {
            blitRect(vHairTop, hX-2, 4, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+3, hX-4, 3, 3, HD);
            blitRect(vHairTop-1, hX-1, 1, 2, oH);
            for (let r = vHairTop; r < vHairTop+3; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blit(vHairTop+3, hX+4, oH);
            for (let r = vHairTop+3; r < vHairTop+6; r++) { blit(r, hX-5, oH); }
            blitRect(vHairTop+3, hX-1, 3, 1, oH);
            blitRect(vHairTop+6, hX-4, 1, 3, oH);
        } else if (hairStyle === 'medium') {
            // medium adds back length + sideburn over short
            blitRect(vHairTop, hX-2, 4, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+3, hX-4, 4, 3, HD);
            blitRect(vHairTop-1, hX-1, 1, 2, oH);
            for (let r = vHairTop; r < vHairTop+3; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blit(vHairTop+3, hX+4, oH);
            for (let r = vHairTop+3; r < vHairTop+7; r++) { blit(r, hX-5, oH); blit(r, hX-1, oH); }
            blitRect(vHairTop+7, hX-4, 1, 4, oH);
        } else if (hairStyle === 'long' || hairStyle === 'very_long') {
            blitRect(vHairTop, hX-2, 3, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+2, hX-4, 7, 3, HD);
            blitRect(vHairTop-1, hX-1, 1, 1, oH);
            for (let r = vHairTop; r < vHairTop+2; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blit(vHairTop+2, hX+4, oH);
            for (let r = vHairTop+2; r < vHairTop+9; r++) { blit(r, hX-5, oH); blit(r, hX-1, oH); }
            blitRect(vHairTop+9, hX-4, 1, 4, oH);
        } else if (hairStyle === 'twin_tails') {
            blitRect(vHairTop, hX-2, 3, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+2, hX-4, 7, 3, HD);
            blitRect(vHairTop-1, hX-1, 1, 1, oH);
            for (let r = vHairTop; r < vHairTop+2; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blit(vHairTop+2, hX+4, oH);
            for (let r = vHairTop+2; r < vHairTop+9; r++) { blit(r, hX-5, oH); blit(r, hX-1, oH); }
            // back tie visible at the curtain edge
            blit(vHairTop+3, hX-5, A); blit(vHairTop+4, hX-5, A);
            blitRect(vHairTop+9, hX-4, 1, 4, oH);
        } else if (hairStyle === 'ponytail') {
            blitRect(vHairTop, hX-2, 3, 6, H);
            blitRect(vHairTop, hX-1, 2, 2, HL);
            blitRect(vHairTop+3, hX-4, 5, 2, HD);
            blit(vHairTop+3, hX-3, A);
            blitRect(vHairTop-1, hX-1, 1, 1, oH);
            for (let r = vHairTop; r < vHairTop+2; r++) { blit(r, hX-3, oH); blit(r, hX+4, oH); }
            blit(vHairTop+2, hX-3, oH); blit(vHairTop+2, hX+4, oH);
            for (let r = vHairTop+3; r < vHairTop+8; r++) { blit(r, hX-5, oH); blit(r, hX-2, oH); }
            blitRect(vHairTop+8, hX-4, 1, 3, oH);
        }
    } else {
        // v2 front hair: odd-width masses centered on vcx (mirror pairs sum
        // to 2*vcx). Structural shapes mirror; shine/shade stay directional.
        if (hairStyle === 'bald') {
            // skin scalp; the face block draws the hairline outline at vFaceTop-1
            blitRect(vHairTop, fX, 2, fW, S);
            blit(vHairTop, fX-1, oS); blit(vHairTop, fX+fW, oS);
            blitRect(vHairTop-1, fX, 1, fW, oS);
        } else if (hairStyle === 'mohawk') {
            blitRect(vHairTop-2, vcx-1, 4, 3, H);
            blit(vHairTop-3, vcx, H); blit(vHairTop-3, vcx+1, H);
            blit(vHairTop-2, vcx-2, oH); blit(vHairTop-2, vcx+2, oH);
            blitRect(vHairTop+1, vcx-3, 1, 6, oH);
        } else if (hairStyle === 'afro') {
            blitRect(vHairTop-2, vcx-5, 5, 11, H);
            blitRect(vHairTop-3, vcx-3, 1, 7, H);
            blitRect(vHairTop-3, vcx-4, 1, 9, oH);
            blitRect(vHairTop-2, vcx-6, 5, 1, oH); blitRect(vHairTop-2, vcx+6, 5, 1, oH);
            blitRect(vHairTop-1, vcx-3, 1, 3, HL);
            blitRect(vHairTop+2, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'buns') {
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blitRect(vHairTop-2, vcx-5, 3, 3, H); blitRect(vHairTop-2, vcx+3, 3, 3, H);
            blitRect(vHairTop-3, vcx-4, 1, 3, oH); blitRect(vHairTop-3, vcx+4, 1, 3, oH);
            blitRect(vHairTop, vcx-4, 1, 9, oH); blitRect(vHairTop+5, vcx-4, 1, 9, oH);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
        } else if (hairStyle === 'bob') {
            blitRect(vHairTop, vcx-4, 5, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blitRect(vHairTop+2, vcx-5, 3, 2, H); blitRect(vHairTop+2, vcx+4, 3, 2, H);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 5, 1, oH); blitRect(vHairTop, vcx+5, 5, 1, oH);
            for (let r = vHairTop; r < vHairTop+4; r++) { blit(r, vcx-6, oH); blit(r, vcx+6, oH); }
            blitRect(vHairTop+4, vcx-5, 1, 2, oH); blitRect(vHairTop+4, vcx+5, 1, 2, oH);
            blitRect(vHairTop+3, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'undercut') {
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blitRect(vHairTop+1, vcx-5, 2, 2, HD); blitRect(vHairTop+1, vcx+4, 2, 2, HD);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 3, 1, oH); blitRect(vHairTop, vcx+5, 3, 1, oH);
            blitRect(vHairTop+2, vcx-4, 1, 9, oH);
            // fringe teeth
            blit(vHairTop+2, vcx-2, H); blit(vHairTop+2, vcx, H); blit(vHairTop+2, vcx+2, H);
        } else if (hairStyle === 'buzz') {
            blitRect(vHairTop, vcx-4, 2, 9, H);
            blitRect(vHairTop, vcx-2, 1, 5, HL);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 2, 1, oH); blitRect(vHairTop, vcx+5, 2, 1, oH);
            blitRect(vHairTop+2, vcx-4, 1, 9, oH);
        } else if (hairStyle === 'long' || hairStyle === 'very_long') {
            blitRect(vHairTop, vcx-4, 6, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 3, HL);
            blitRect(vHairTop+3, vcx-5, 3, 2, H);
            blitRect(vHairTop+3, vcx+3, 3, 2, H);
            blit(vHairTop+3, vcx-4, HD); blit(vHairTop+4, vcx-4, HD);
            blit(vHairTop+3, vcx+4, HD); blit(vHairTop+4, vcx+4, HD);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 6, 1, oH); blitRect(vHairTop, vcx+5, 6, 1, oH);
            for (let r = vHairTop+3; r < vHairTop+6; r++) { blit(r, vcx-6, oH); blit(r, vcx+6, oH); }
            blitRect(vHairTop+6, vcx-5, 1, 2, oH); blitRect(vHairTop+6, vcx+4, 1, 2, oH);
            // framing strands over the cheeks
            blitRect(vHairTop+3, vcx-4, 3, 1, H); blitRect(vHairTop+3, vcx+4, 3, 1, H);
        } else if (hairStyle === 'short') {
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blit(vHairTop+2, vcx-4, HD); blit(vHairTop+2, vcx+4, HD);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 3, 1, oH); blitRect(vHairTop, vcx+5, 3, 1, oH);
            blitRect(vHairTop+3, vcx-4, 1, 9, oH);
            // fringe teeth
            blit(vHairTop+3, vcx-2, H); blit(vHairTop+3, vcx, H); blit(vHairTop+3, vcx+2, H);
        } else if (hairStyle === 'ponytail') {
            // side tail (right) is asymmetric by design; mass stays centered
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blitRect(vHairTop+2, vcx+3, 5, 2, H);
            blit(vHairTop+4, vcx+3, A); blit(vHairTop+5, vcx+3, A);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 3, 1, oH); blitRect(vHairTop, vcx+5, 3, 1, oH);
            blitRect(vHairTop+3, vcx-4, 1, 9, oH);
            blit(vHairTop+2, vcx+2, oH); blit(vHairTop+3, vcx+2, oH);
            blitRect(vHairTop+2, vcx+5, 5, 1, oH);
            blitRect(vHairTop+7, vcx+3, 1, 2, oH);
        } else if (hairStyle === 'twin_tails') {
            blitRect(vHairTop, vcx-4, 3, 9, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blitRect(vHairTop+2, vcx-6, 5, 2, H);
            blitRect(vHairTop+2, vcx+5, 5, 2, H);
            blit(vHairTop+3, vcx-5, A); blit(vHairTop+4, vcx-5, A);
            blit(vHairTop+3, vcx+5, A); blit(vHairTop+4, vcx+5, A);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 3, 1, oH); blitRect(vHairTop, vcx+5, 3, 1, oH);
            blitRect(vHairTop+3, vcx-3, 1, 7, oH);
            blit(vHairTop+2, vcx-3, oH); blit(vHairTop+3, vcx-3, oH);
            blitRect(vHairTop+2, vcx-7, 5, 1, oH); blitRect(vHairTop+7, vcx-6, 1, 2, oH);
            blit(vHairTop+2, vcx+3, oH); blit(vHairTop+3, vcx+3, oH);
            blitRect(vHairTop+2, vcx+7, 5, 1, oH); blitRect(vHairTop+7, vcx+5, 1, 2, oH);
        } else {
            // medium: bob with side locks + shine
            blitRect(vHairTop, vcx-4, 5, 9, H);
            blitRect(vHairTop+3, vcx-5, 2, 2, H);
            blitRect(vHairTop+3, vcx+4, 2, 2, H);
            blitRect(vHairTop+1, vcx-2, 2, 2, HL);
            blit(vHairTop+3, vcx-4, HD); blit(vHairTop+3, vcx+4, HD);
            blitRect(vHairTop-1, vcx-2, 1, 5, oH);
            blitRect(vHairTop, vcx-5, 5, 1, oH); blitRect(vHairTop, vcx+5, 5, 1, oH);
            for (let r = vHairTop+3; r < vHairTop+5; r++) { blit(r, vcx-6, oH); blit(r, vcx+6, oH); }
            blitRect(vHairTop+5, vcx-5, 1, 2, oH); blitRect(vHairTop+5, vcx+4, 1, 2, oH);
        }
    }

    if (isBack) {
        blitRect(vFaceTop+3, vcx-2, 2, 4, S);
        blitRect(vFaceTop+2, vcx-2, 1, 4, oS);
        blitRect(vFaceTop+5, vcx-2, 1, 4, oS);
        blit(vFaceTop+3, vcx-3, oS); blit(vFaceTop+4, vcx-3, oS);
        blit(vFaceTop+3, vcx+2, oS); blit(vFaceTop+4, vcx+2, oS);
    } else {
        // v2 face: 7 wide, ears, jaw variants, soft skin outline (oS).
        const tapered = gender === 'female'; // narrower chin row
        const jawOut = build === 'broad' ? 1 : 0;
        for (let r = 0; r < 5; r++) {
            let x0 = fX, x1 = fX + fW - 1;
            if (tapered && r === 4) { x0 += 1; x1 -= 1; }
            if (jawOut > 0 && (r === 2 || r === 3)) { x0 -= 1; x1 += 1; }
            blitRect(vFaceTop + r, x0, 1, x1 - x0 + 1, S);
        }
        // ears
        blit(vFaceTop+2, fX-1, S); blit(vFaceTop+3, fX-1, S);
        blit(vFaceTop+2, fX+fW, S); blit(vFaceTop+3, fX+fW, S);
        blit(vFaceTop+2, fX-2, oS); blit(vFaceTop+3, fX-2, oS);
        blit(vFaceTop+2, fX+fW+1, oS); blit(vFaceTop+3, fX+fW+1, oS);
        // shade: light from the right — left column highlight, right edge deep
        for (let r = 0; r < 5; r++) blit(vFaceTop + r, fX, W);
        for (let r = 1; r < 4; r++) blit(vFaceTop + r, fX + fW - 1, SD);
        // outline
        blitRect(vFaceTop-1, fX, 1, fW, oS);
        blitRect(vFaceTop+5, fX + (tapered ? 1 : 0), 1, fW - (tapered ? 2 : 0), oS);
        for (let r = vFaceTop; r < vFaceTop+5; r++) { blit(r, fX-1, oS); blit(r, fX+fW, oS); }
        if (jawOut > 0) {
            for (let r = vFaceTop+2; r < vFaceTop+4; r++) { blit(r, fX-2, oS); blit(r, fX+fW+1, oS); }
        }
    }

    if (!isBack && hairAccessory !== 'none') {
        if (hairAccessory === 'ribbon') {
            if (!isSide) {
                const bX = vcx + 2; const bY = vHairTop;
                blit(bY, bX-1, HAC); blit(bY-1, bX-2, HAC);
                blit(bY, bX+1, HAC); blit(bY-1, bX+2, HAC);
                blit(bY, bX, G);
                blit(bY-2, bX-2, L); blit(bY-2, bX+2, L);
                blit(bY-1, bX-3, L); blit(bY-1, bX+3, L);
                blit(bY, bX-2, L); blit(bY, bX+2, L);
                blit(bY+1, bX-1, L); blit(bY+1, bX+1, L);
            } else {
                blit(vHairTop, vcx-3, HAC); blit(vHairTop, vcx-4, HAC);
                blit(vHairTop+1, vcx-3, G);
                blit(vHairTop-1, vcx-3, L); blit(vHairTop-1, vcx-4, L);
                blit(vHairTop, vcx-5, L); blit(vHairTop, vcx-2, L);
                blit(vHairTop+2, vcx-3, L); blit(vHairTop+2, vcx-4, L);
            }
        } else if (hairAccessory === 'headband') {
            if (!isSide) {
                blitRect(vFaceTop-1, vcx-5, 1, 10, HAC);
                blitRect(vFaceTop-1, vcx-2, 1, 4, HL);
                blitRect(vFaceTop-2, vcx-5, 1, 10, oH);
                blitRect(vFaceTop, vcx-5, 1, 10, oH);
            } else {
                // v2: integer coords (was fractional vcx-5.5, accidental snap)
                blitRect(vFaceTop-1, vcx-5, 1, 10, HAC);
                blitRect(vFaceTop-1, vcx-2, 1, 3, HL);
                blitRect(vFaceTop-2, vcx-5, 1, 10, oH);
                blitRect(vFaceTop, vcx-5, 1, 10, oH);
            }
        }
    }

    // v2 eyes: brows (hair-dark), true-white sclera, dark pupils; consistent mouths.
    // NOTE: the whole face block is skipped for back views (hair only there).
    const PUPIL = '#23232e';
    if (isBack) {
        // back of head: nothing (neck patch was drawn with the face base)
    } else if (spec.dizzy) {
        // X eyes (error action)
        const dxs: Array<[number, number]> = !isSide
            ? [[1, -2], [2, -1], [1, -1], [2, -2], [1, 1], [2, 2], [1, 2], [2, 1]]
            : [[1, -2], [2, -1], [1, -1], [2, -2]];
        for (const [dr, dc] of dxs) blit(vFaceTop + dr, (isSide ? fX + fW - 1 : vcx) + dc, oS);
    } else if (!isSide) {
        // v2: eyes/brows/mouths centered on vcx (mirror pairs sum to 2*vcx)
        // brows
        blitRect(vFaceTop+1, vcx-2, 1, 2, HD); blitRect(vFaceTop+1, vcx+1, 1, 2, HD);
        if (spec.eyeOpen) {
            blitRect(vFaceTop+2, vcx-2, 1, 2, EYE_W); blitRect(vFaceTop+2, vcx+1, 1, 2, EYE_W);
            blit(vFaceTop+2, vcx-1, PUPIL); blit(vFaceTop+2, vcx+1, PUPIL);
            blit(vFaceTop+1, vcx-3, oS); blit(vFaceTop+1, vcx+3, oS);
        } else {
            blitRect(vFaceTop+2, vcx-2, 1, 2, oS); blitRect(vFaceTop+2, vcx+1, 1, 2, oS);
        }
        blit(vFaceTop+3, vcx, SD);
        if (spec.mouthState === 'happy') {
            blit(vFaceTop+3, vcx-2, oS); blit(vFaceTop+3, vcx+2, oS);
            blitRect(vFaceTop+4, vcx-1, 1, 3, oS);
        } else if (spec.mouthState === 'open') {
            blitRect(vFaceTop+4, vcx-1, 1, 3, MOUTH_D);
        } else if (spec.mouthState === 'sleeping') {
            blit(vFaceTop+4, vcx, SD);
        } else {
            blitRect(vFaceTop+4, vcx-1, 1, 3, oS);
        }
    } else {
        const ex = fX + fW - 1;
        blitRect(vFaceTop+1, ex-2, 1, 2, HD);
        if (spec.eyeOpen) {
            blitRect(vFaceTop+2, ex-2, 1, 2, EYE_W);
            blit(vFaceTop+2, ex-2, PUPIL);
            blit(vFaceTop+1, ex-2, oS);
        } else {
            blitRect(vFaceTop+2, ex-2, 1, 2, oS);
        }
        blit(vFaceTop+3, ex, SD); blit(vFaceTop+3, ex+1, SD);
        if (spec.mouthState === 'happy') {
            blit(vFaceTop+3, ex-2, oS);
            blitRect(vFaceTop+4, ex-1, 1, 2, oS);
        } else if (spec.mouthState === 'open') {
            blitRect(vFaceTop+4, ex-1, 1, 2, MOUTH_D);
        } else if (spec.mouthState === 'sleeping') {
            blit(vFaceTop+4, ex, SD);
        } else {
            blitRect(vFaceTop+4, ex-1, 1, 2, oS);
        }
    }

    // ── Facial hair (hair-colored, drawn around the mouth) ─────────────────
    if (!isBack && facialHairType !== 'none') {
        if (!isSide) {
            if (facialHairType === 'mustache') {
                blitRect(vFaceTop+3, vcx-2, 1, 5, HD);
                blit(vFaceTop+3, vcx-3, HD); blit(vFaceTop+3, vcx+3, HD);
            } else if (facialHairType === 'beard') {
                blit(vFaceTop+2, vcx-4, HD); blit(vFaceTop+2, vcx+4, HD);            // sideburns
                blitRect(vFaceTop+3, vcx-2, 1, 5, HD);                                // mustache
                blit(vFaceTop+3, vcx-3, HD); blit(vFaceTop+3, vcx+3, HD);
                blitRect(vFaceTop+4, vcx-3, 1, 2, HD); blitRect(vFaceTop+4, vcx+2, 1, 2, HD);
                blitRect(vFaceTop+5, vcx-2, 1, 5, HD);                                // chin
                blitRect(vFaceTop+6, vcx-1, 1, 3, oH);
            } else if (facialHairType === 'goatee') {
                blitRect(vFaceTop+3, vcx-1, 1, 3, HD);
                blitRect(vFaceTop+4, vcx-1, 1, 3, HD);
                blitRect(vFaceTop+5, vcx-1, 1, 3, HD);
            }
        } else {
            const ex = fX + fW - 1;
            if (facialHairType === 'mustache') blitRect(vFaceTop+3, ex-2, 1, 3, HD);
            else if (facialHairType === 'beard') { blitRect(vFaceTop+3, ex-3, 3, 3, HD); blitRect(vFaceTop+5, ex-3, 1, 4, HD); }
            else if (facialHairType === 'goatee') blitRect(vFaceTop+4, ex-2, 2, 3, HD);
        }
    }

    if (gender === 'female' && !isBack) {
        // Blush is a warmer shade of the skin (not the accent): an accent-colored
        // blush went gold/green whenever the accent was a metal or cool hue.
        if (!isSide) {
            blit(vFaceTop+3, vcx-3, SD); blit(vFaceTop+3, vcx+3, SD);
        } else {
            blit(vFaceTop+3, fX + fW - 2, SD);
        }
    }

    if (!isBack && faceAccessory !== 'none') {
        if (!isSide) {
            if (faceAccessory === 'glasses') {
                // v2: outline-only rings so the eyes stay clean (no muddy fill)
                for (const lx of [vcx - 4, vcx + 1]) {
                    blitRect(vFaceTop+1, lx, 1, 3, FAC);
                    blitRect(vFaceTop+3, lx, 1, 3, FAC);
                    blit(vFaceTop+2, lx - 1, FAC); blit(vFaceTop+2, lx + 3, FAC);
                }
                blit(vFaceTop+2, vcx-1, FAC); blit(vFaceTop+2, vcx, FAC); // bridge
                blit(vFaceTop+1, vcx-5, FAC); blit(vFaceTop+1, vcx+4, FAC); // temples
            } else if (faceAccessory === 'sunglasses') {
                blitRect(vFaceTop+1, vcx-4, 2, 4, FAC); blitRect(vFaceTop+1, vcx+1, 2, 4, FAC);
                blit(vFaceTop+1, vcx-3, HL); blit(vFaceTop+1, vcx+2, HL); // glint
                blitRect(vFaceTop+1, vcx-5, 1, 1, oS); blitRect(vFaceTop+1, vcx+5, 1, 1, oS);
                blitRect(vFaceTop+3, vcx-4, 1, 4, oS); blitRect(vFaceTop+3, vcx+1, 1, 4, oS);
            } else if (faceAccessory === 'eyepatch') {
                blitRect(vFaceTop+1, vcx-3, 3, 3, FAC);                 // patch over one eye
                blit(vFaceTop+1, vcx-2, HWD);                            // subtle sheen
                blitRect(vFaceTop+1, vcx-5, 1, 1, FAC); blit(vFaceTop+2, vcx+4, FAC); // strap
            } else if (faceAccessory === 'monocle') {
                blitRect(vFaceTop+1, vcx+1, 3, 3, FAC);
                blit(vFaceTop+2, vcx+4, FAC);
                blit(vFaceTop+2, vcx+1, HL);
                blitRect(vFaceTop+4, vcx+3, 1, 1, FAC);                  // chain drop
            } else if (faceAccessory === 'goggles') {
                blitRect(vFaceTop-1, vcx-4, 2, 9, FAC);                  // forehead band
                blitRect(vFaceTop-1, vcx-3, 1, 2, HL); blitRect(vFaceTop-1, vcx+2, 1, 2, HL);
                blitRect(vFaceTop-1, vcx-5, 1, 1, oS); blitRect(vFaceTop-1, vcx+4, 1, 1, oS);
            }
        } else {
            const ex = fX + fW - 1;
            if (faceAccessory === 'glasses') {
                blitRect(vFaceTop+1, ex-3, 1, 4, FAC);
                blitRect(vFaceTop+3, ex-3, 1, 4, FAC);
                blit(vFaceTop+2, ex, FAC); blit(vFaceTop+2, ex-4, FAC);
                blit(vFaceTop+1, ex-5, FAC); // temple arm
            } else if (faceAccessory === 'sunglasses') {
                blitRect(vFaceTop+1, ex-3, 2, 4, FAC);
                blit(vFaceTop+1, ex-2, HL); // glint
                blitRect(vFaceTop+1, ex-4, 2, 1, oS);
                blitRect(vFaceTop+3, ex-3, 1, 4, oS);
                blit(vFaceTop+1, ex-5, oS); // temple arm
            } else if (faceAccessory === 'eyepatch') {
                blitRect(vFaceTop+1, ex-3, 3, 3, FAC);
                blit(vFaceTop+1, ex-4, FAC);
            } else if (faceAccessory === 'monocle') {
                blitRect(vFaceTop+1, ex-3, 3, 3, FAC);
                blit(vFaceTop+2, ex, FAC);
            } else if (faceAccessory === 'goggles') {
                blitRect(vFaceTop-1, ex-4, 2, 6, FAC);
                blitRect(vFaceTop-1, ex-3, 1, 2, HL);
            }
        }
    }

    // ── Headwear (after the face so brims/bands/ear-cups sit on top) ───────
    if (headwearType !== 'none') {
        if (!isSide && !isBack) {
            if (headwearType === 'cap') {
                blitRect(vHairTop-1, vcx-4, 3, 9, HWC);
                blitRect(vHairTop-1, vcx-2, 1, 2, HWL);
                blitRect(vHairTop-2, vcx-4, 1, 9, oHW);
                for (let r = vHairTop-1; r < vHairTop+2; r++) { blit(r, vcx-5, oHW); blit(r, vcx+4, oHW); }
                blitRect(vHairTop+2, vcx-4, 1, 9, HWD);
                blitRect(vHairTop+3, vcx-4, 1, 9, oHW);
            } else if (headwearType === 'beanie') {
                blitRect(vHairTop-2, vcx-4, 5, 9, HWC);
                blitRect(vHairTop-1, vcx-2, 1, 2, HWL);
                blitRect(vHairTop-3, vcx-4, 1, 9, oHW);
                for (let r = vHairTop-2; r < vHairTop+3; r++) { blit(r, vcx-5, oHW); blit(r, vcx+4, oHW); }
                blitRect(vHairTop+2, vcx-4, 1, 9, HWD);
                blitRect(vHairTop+3, vcx-4, 1, 9, oHW);
                blitRect(vHairTop-4, vcx-1, 1, 2, HWL); blitRect(vHairTop-3, vcx-1, 1, 2, HWC);
            } else if (headwearType === 'hard_hat') {
                blitRect(vHairTop-2, vcx-3, 3, 7, HWC);
                blitRect(vHairTop-2, vcx-1, 1, 3, HWL);
                blitRect(vHairTop-3, vcx-3, 1, 7, oHW);
                for (let r = vHairTop-2; r < vHairTop+1; r++) { blit(r, vcx-4, oHW); blit(r, vcx+3, oHW); }
                blitRect(vHairTop+1, vcx-6, 1, 13, HWC);
                blitRect(vHairTop+2, vcx-6, 1, 13, oHW);
                blit(vHairTop+1, vcx-7, oHW); blit(vHairTop+1, vcx+6, oHW);
            } else if (headwearType === 'cowboy_hat') {
                blitRect(vHairTop-3, vcx-3, 4, 7, HWC);
                blitRect(vHairTop-2, vcx-1, 1, 3, HWL);
                blitRect(vHairTop-4, vcx-3, 1, 7, oHW);
                for (let r = vHairTop-3; r < vHairTop+1; r++) { blit(r, vcx-4, oHW); blit(r, vcx+3, oHW); }
                blitRect(vHairTop+1, vcx-7, 1, 15, HWC);
                blitRect(vHairTop+2, vcx-7, 1, 15, HWD);
                blit(vHairTop+1, vcx-8, oHW); blit(vHairTop+1, vcx+7, oHW);
            } else if (headwearType === 'party_hat') {
                blit(vHairTop-5, vcx, HWL);
                blitRect(vHairTop-4, vcx-1, 1, 3, HWC);
                blitRect(vHairTop-3, vcx-2, 1, 5, HWC);
                blitRect(vHairTop-2, vcx-3, 1, 7, HWC);
                blitRect(vHairTop-1, vcx-4, 1, 9, HWC);
                blitRect(vHairTop, vcx-4, 1, 9, HWD);
                blitRect(vHairTop-3, vcx-1, 1, 3, HWD);
                blitRect(vHairTop-1, vcx-2, 1, 5, HWD);
                blit(vHairTop-4, vcx-2, oHW); blit(vHairTop-4, vcx+2, oHW);
            } else if (headwearType === 'headphones') {
                blitRect(vHairTop-1, vcx-5, 1, 11, HWC);
                blitRect(vHairTop-2, vcx-4, 1, 9, oHW);
                blit(vHairTop-1, vcx-6, oHW); blit(vHairTop-1, vcx+5, oHW);
                blitRect(vFaceTop, vcx-6, 3, 2, HWC); blitRect(vFaceTop, vcx+4, 3, 2, HWC);
                blitRect(vFaceTop-1, vcx-6, 1, 2, oHW); blitRect(vFaceTop-1, vcx+4, 1, 2, oHW);
                blitRect(vFaceTop+2, vcx-6, 1, 2, oHW); blitRect(vFaceTop+2, vcx+4, 1, 2, oHW);
            } else if (headwearType === 'bandana') {
                blitRect(vFaceTop-1, vcx-5, 2, 11, HWC);
                blitRect(vFaceTop-1, vcx-5, 1, 11, oHW);
                blitRect(vFaceTop+1, vcx-5, 1, 11, oHW);
                blit(vFaceTop-1, vcx-6, HWD); blit(vFaceTop, vcx-6, HWD);
            }
        } else {
            // Side / back: symmetric silhouettes (the hat reads the same way
            // from behind; side gets one visible ear cup for headphones).
            const hx = isSide ? vcx - 2 : vcx;
            if (headwearType === 'cap') {
                blitRect(vHairTop-1, hx-4, 3, 8, HWC);
                blitRect(vHairTop-2, hx-4, 1, 8, oHW);
                blitRect(vHairTop+2, hx-2, 1, 6, HWD);
                blitRect(vHairTop+3, hx-2, 1, 6, oHW);
                if (isSide) { blitRect(vHairTop+2, hx-4, 1, 4, HWD); blitRect(vHairTop+3, hx-4, 1, 4, oHW); }
            } else if (headwearType === 'beanie') {
                blitRect(vHairTop-2, hx-4, 5, 8, HWC);
                blitRect(vHairTop-3, hx-4, 1, 8, oHW);
                for (let r = vHairTop-2; r < vHairTop+3; r++) { blit(r, hx-5, oHW); blit(r, hx+3, oHW); }
                blitRect(vHairTop+2, hx-4, 1, 8, HWD);
                blitRect(vHairTop+3, hx-4, 1, 8, oHW);
                if (!isSide) { blitRect(vHairTop-4, vcx-1, 1, 2, HWL); blitRect(vHairTop-3, vcx-1, 1, 2, HWC); }
            } else if (headwearType === 'hard_hat') {
                blitRect(vHairTop-2, hx-3, 3, 7, HWC);
                blitRect(vHairTop-3, hx-3, 1, 7, oHW);
                blitRect(vHairTop+1, hx-6, 1, 13, HWC);
                blitRect(vHairTop+2, hx-6, 1, 13, oHW);
            } else if (headwearType === 'cowboy_hat') {
                blitRect(vHairTop-3, hx-3, 4, 7, HWC);
                blitRect(vHairTop-4, hx-3, 1, 7, oHW);
                blitRect(vHairTop+1, hx-6, 1, 13, HWC);
                blitRect(vHairTop+2, hx-6, 1, 13, HWD);
            } else if (headwearType === 'party_hat') {
                blit(vHairTop-5, hx, HWL);
                blitRect(vHairTop-4, hx-1, 1, 3, HWC);
                blitRect(vHairTop-3, hx-2, 1, 4, HWC);
                blitRect(vHairTop-2, hx-3, 1, 6, HWC);
                blitRect(vHairTop-1, hx-4, 1, 8, HWC);
                blitRect(vHairTop, hx-4, 1, 8, HWD);
            } else if (headwearType === 'headphones') {
                blitRect(vHairTop-1, hx-5, 1, 10, HWC);
                blitRect(vHairTop-2, hx-4, 1, 8, oHW);
                blitRect(vFaceTop, hx-6, 3, 2, HWC);
                blitRect(vFaceTop-1, hx-6, 1, 2, oHW);
                blitRect(vFaceTop+2, hx-6, 1, 2, oHW);
                blitRect(vFaceTop, hx+3, 3, 2, HWC);
                blitRect(vFaceTop-1, hx+3, 1, 2, oHW);
                blitRect(vFaceTop+2, hx+3, 1, 2, oHW);
            } else if (headwearType === 'bandana') {
                blitRect(vFaceTop-1, hx-5, 2, 10, HWC);
                blitRect(vFaceTop-1, hx-5, 1, 10, oHW);
                blitRect(vFaceTop+1, hx-5, 1, 10, oHW);
                if (!isSide) { blit(vFaceTop-1, vcx-6, HWD); blit(vFaceTop, vcx-6, HWD); }
            }
        }
    }

    // v2: 3-wide centered neck (was off-center 2-wide)
    blitRect(vNeck, vcx-1, 1, 3, S);
    blit(vNeck, vcx-2, oS); blit(vNeck, vcx+2, oS);

    const tSideW = isSide ? Math.max(4, Math.ceil(bodyW * 0.7)) : bodyW;
    const tX2    = vcx - Math.floor(tSideW / 2);

    blitRect(vTorsoTop, tX2, 5, tSideW, O);
    blitRect(vTorsoTop-1, tX2, 1, tSideW, L);
    for (let r = vTorsoTop; r < vTorsoTop+5; r++) { blit(r, tX2-1, L); blit(r, tX2+tSideW, L); }

    // v2 torso: two-tone shading (light top-left, deep bottom-right) + waist
    // shaping + per-outfit insignia on every view (was front-only).
    const waistIn = gender === 'female' && build !== 'broad' ? 1 : 0;
    if (!isBack && !isSide) {
        blit(vTorsoTop, tX2, OL); blit(vTorsoTop, tX2+tSideW-1, OL);
        blitRect(vTorsoTop+3, tX2, 2, 1, OD); blitRect(vTorsoTop+3, tX2+tSideW-1, 2, 1, OD);
        if (waistIn > 0) {
            blit(vTorsoTop+2, tX2, O); blit(vTorsoTop+3, tX2, O);
            blit(vTorsoTop+2, tX2+tSideW-1, O); blit(vTorsoTop+3, tX2+tSideW-1, O);
        }
        if (gender === 'female') {
            blitRect(vTorsoTop+2, tX2+1, 2, 1, OW); blitRect(vTorsoTop+2, tX2+tSideW-2, 2, 1, OW);
        }
        if (outfitTop === 'jacket') {
            blitRect(vTorsoTop, vcx-1, 1, 3, S); blit(vTorsoTop+1, vcx, S);
            blitRect(vTorsoTop+1, vcx-3, 2, 2, A);
            blit(vTorsoTop, vcx-3, oO); blit(vTorsoTop, vcx-2, oO);
            blit(vTorsoTop+3, vcx-3, oO); blit(vTorsoTop+3, vcx-2, oO);
            blit(vTorsoTop+1, vcx-4, oO); blit(vTorsoTop+2, vcx-4, oO);
            blit(vTorsoTop+1, vcx-1, oO); blit(vTorsoTop+2, vcx-1, oO);
            // lapels (mirrored)
            blit(vTorsoTop+2, vcx-2, OD); blit(vTorsoTop+2, vcx+2, OD);
        } else if (outfitTop === 'hoodie') {
            blit(vTorsoTop, tX2+1, OL); blit(vTorsoTop, tX2+tSideW-2, OL);
            blitRect(vTorsoTop+2, vcx-2, 2, 4, OD);
            blit(vTorsoTop+2, vcx, OL);
            blit(vTorsoTop+1, vcx-2, oO); blit(vTorsoTop+1, vcx+1, oO);
            blit(vTorsoTop+4, vcx-2, oO); blit(vTorsoTop+4, vcx+1, oO);
            // drawstrings (mirrored pair)
            blit(vTorsoTop+1, vcx-1, OL); blit(vTorsoTop+1, vcx+1, OL);
        } else if (outfitTop === 'utility_vest') {
            blitRect(vTorsoTop+1, tX2+1, 2, 1, A);
            blitRect(vTorsoTop+1, tX2+tSideW-2, 2, 1, A);
            blitRect(vTorsoTop+3, tX2, 2, tSideW, OW);
            blit(vTorsoTop+3, tX2+1, OL);
            blit(vTorsoTop, tX2+2, OL);
        } else if (outfitTop === 'tank_top') {
            blitRect(vTorsoTop, vcx-2, 2, 5, S);
            blitRect(vTorsoTop, tX2, 1, 1, O); blitRect(vTorsoTop, tX2+tSideW-1, 1, 1, O);
            blit(vTorsoTop+2, tX2+1, OL);
            blitRect(vTorsoTop, vcx-2, 1, 1, oO); blitRect(vTorsoTop, vcx+2, 1, 1, oO);
        } else if (outfitTop === 'trench_coat') {
            blitRect(vTorsoTop, vcx-1, 1, 3, S); blitRect(vTorsoTop+1, vcx-2, 1, 5, S);
            for (let r = vTorsoTop+2; r <= vTorsoTop+4; r += 1) blit(r, vcx, OL);
            blit(vTorsoTop+2, vcx-1, OD); blit(vTorsoTop+2, vcx+1, OD);
            blitRect(vBeltRow+2, tX2-1, 3, tSideW+2, O);
            for (let r = vBeltRow+2; r < vBeltRow+5; r++) { blit(r, tX2-2, oO); blit(r, tX2+tSideW+1, oO); }
            blitRect(vBeltRow+5, tX2-2, 1, tSideW+4, oO);
        } else if (outfitTop === 'suit') {
            // Single-breasted suit with a necktie. blitRect(vr, vc, rows, cols).
            //   row0  O  oO S  S  S  oO O    shirt collar (3 wide, centered)
            //   row1  O  OD S  T  S  OD O    shirt either side of the tie
            //   row2  O  O  OD T  OD O  O    lapels step in
            //   row3  O  O  O  T  O  O  O    tie blade on the closed jacket
            // The tie stops on row3 so it never merges into the gold buckle.
            // Every element is mirrored around vcx (pairs sum to 2*vcx).
            const TIE = TC;
            blitRect(vTorsoTop, vcx-1, 1, 3, OS);                    // collar
            blit(vTorsoTop+1, vcx-1, OS); blit(vTorsoTop+1, vcx+1, OS);
            blit(vTorsoTop+1, vcx-2, OD); blit(vTorsoTop+1, vcx+2, OD);
            blit(vTorsoTop+2, vcx-1, OD); blit(vTorsoTop+2, vcx+1, OD);
            blitRect(vTorsoTop+1, vcx, 3, 1, TIE);                   // necktie (knot -> blade)
            // V-opening outline
            blit(vTorsoTop, vcx-2, oO); blit(vTorsoTop, vcx+2, oO);
            blit(vTorsoTop+1, vcx-3, oO); blit(vTorsoTop+1, vcx+3, oO);
            blit(vTorsoTop+2, vcx-2, oO); blit(vTorsoTop+2, vcx+2, oO);
            blit(vTorsoTop+3, vcx-1, oO); blit(vTorsoTop+3, vcx+1, oO);
        } else if (outfitTop === 'polo') {
            // crew collar + 2-button placket
            blitRect(vTorsoTop, vcx-1, 1, 3, OD);
            blit(vTorsoTop, vcx-2, OD); blit(vTorsoTop, vcx+2, OD);
            blit(vTorsoTop+1, vcx, OW); blit(vTorsoTop+2, vcx, A);
            blit(vTorsoTop+1, tX2+2, OL);
        } else if (outfitTop === 'sweater') {
            // crew neck + ribbed hem
            blitRect(vTorsoTop, vcx-2, 1, 5, OD);
            blitRect(vTorsoTop+1, tX2, 1, tSideW, OD);
            blitRect(vTorsoTop+4, tX2, 1, tSideW, OW);
            blit(vTorsoTop+2, tX2+1, OL);
        } else if (outfitTop === 'lab_coat') {
            // open coat: collar + V lapels + chest pocket with a pen
            blitRect(vTorsoTop, vcx-1, 1, 3, OD);
            blitRect(vTorsoTop+1, vcx-2, 3, 1, OD);
            blit(vTorsoTop+2, vcx-1, OD); blit(vTorsoTop+2, vcx+1, OD);
            blitRect(vTorsoTop+2, tX2+1, 1, 2, OL);
            blit(vTorsoTop+1, vcx+2, A);
        } else if (outfitTop === 'apron') {
            // bib panel + shoulder straps
            blitRect(vTorsoTop+1, vcx-2, 4, 5, OD);
            blit(vTorsoTop, vcx-2, OD); blit(vTorsoTop, vcx+2, OD);
            blitRect(vTorsoTop+1, vcx-2, 1, 5, oO);
            blit(vTorsoTop+2, vcx, OW);
        } else {
            // shirt: collar + placket (centered 3-wide)
            blitRect(vTorsoTop, vcx-1, 1, 3, OD);
            blit(vTorsoTop+1, vcx, OD); blit(vTorsoTop+2, vcx, OW);
            blit(vTorsoTop+1, tX2+2, OL);
        }
    } else if (isBack) {
        blitRect(vTorsoTop, tX2, 5, 1, OW); blitRect(vTorsoTop, tX2+tSideW-1, 5, 1, OW);
        blitRect(vTorsoTop+1, vcx-1, 1, 3, OW);
        // collar + center seam on every top
        blitRect(vTorsoTop, vcx-2, 1, 5, OD);
        for (let r = vTorsoTop+1; r < vTorsoTop+5; r++) blit(r, vcx, OD);
        if (outfitTop === 'utility_vest') {
            blitRect(vTorsoTop+1, tX2+1, 2, 1, A);
            blitRect(vTorsoTop+1, tX2+tSideW-2, 2, 1, A);
        } else if (outfitTop === 'hoodie') {
            blitRect(vTorsoTop+1, vcx-2, 2, 5, OD);
        } else if (outfitTop === 'suit') {
            // suit back: collar + center vent (seam already drawn above)
            blitRect(vTorsoTop+3, vcx, 2, 1, OD);
        }
    } else {
        blit(vTorsoTop+1, tX2+tSideW-1, OL);
        blitRect(vTorsoTop, tX2, 5, 1, OW);
        // side panel per top
        if (outfitTop === 'utility_vest') blitRect(vTorsoTop+1, tX2+tSideW-1, 2, 1, A);
        else if (outfitTop === 'jacket' || outfitTop === 'suit') blitRect(vTorsoTop+1, tX2+1, 3, 1, OD);
        else if (outfitTop === 'hoodie') blitRect(vTorsoTop+2, tX2+1, 2, 2, OD);
        else if (outfitTop === 'tank_top') blitRect(vTorsoTop, tX2+1, 1, 1, S);
        else blit(vTorsoTop+2, tX2+1, OW);
    }

    // v2 belt: pants-dark fill + buckle (accent by default, `buckleColor`
    // lets the buckle be recolored independently of other accent details).
    // belt:'none' extends the outfit through the belt rows (same skeleton,
    // so height/feet math never changes).
    if (beltType === 'none') {
        // Belt off: the coat runs straight through the waist. The TOP seam is
        // dropped (it read as a "ghost belt" line across the outfit); the hem
        // line at the bottom is kept so the garment still ends cleanly.
        blitRect(vBeltRow, tX2, 2, tSideW, O);
        blitRect(vBeltRow+1, tX2-1, 1, tSideW+2, oO);
        if (!isSide && !isBack) {
            blit(vBeltRow, tX2, OW); blit(vBeltRow, tX2+tSideW-1, OW);
        }
    } else {
        // The belt matches the FOOTWEAR (leather rule), not the trousers:
        // recoloring the pants must not repaint the belt on the torso.
        blitRect(vBeltRow, tX2, 2, tSideW, BTB);
        blitRect(vBeltRow-1, tX2-1, 1, tSideW+2, oB);
        blitRect(vBeltRow+1, tX2-1, 1, tSideW+2, oB);
        if (!isSide && !isBack) {
            blitRect(vBeltRow, vcx-1, 2, 3, BK); blit(vBeltRow, vcx, BTL);
        } else if (isSide) {
            blitRect(vBeltRow, tX2+1, 2, 1, BK);
        }
    }

    // Optional neck scarf + chest badge (after the torso so they sit on top).
    if (scarfType === 'scarf' && !isBack) {
        blitRect(vNeck, tX2-1, 2, tSideW+2, SCC);
        blitRect(vNeck, tX2-1, 1, tSideW+2, SCCD);
        blitRect(vNeck+2, tX2-1, 1, tSideW+2, oSC);
        if (!isSide) {
            blitRect(vNeck+1, vcx+1, 3, 2, SCC);
            blit(vNeck+3, vcx+1, oSC);
        }
    }
    if (badgeType === 'badge' && !isBack) {
        blitRect(vTorsoTop+1, tX2+2, 1, 2, A);
        blit(vTorsoTop+1, tX2+2, L);
    }

    const lSwing = spec.armPhase === 1 ? 1 : spec.armPhase === 2 ? -1 : 0;
    const rSwing = spec.armPhase === 1 ? -1 : spec.armPhase === 2 ? 1 : 0;

    if (!isSide) {
        const uA = outfitTop === 'tank_top' ? S : O;
        // Left arm hangs at rest. Suppressed when BOTH arms are raised (alert,
        // celebrate): otherwise it stayed behind the raised arm and read as a
        // second left hand.
        if (spec.handRaise !== 'both') {
            blitRect(vTorsoTop, tX2-2, 4, 2, uA);
            blitRect(vTorsoTop-1, tX2-2, 1, 2, L);
            blitRect(vTorsoTop, tX2-3, 5, 1, L);
            // inner seam between the left arm and the torso: mirrors the right
            // arm's inner outline at tX2+tSideW-1 (was missing -> lopsided arms)
            for (let r = vTorsoTop; r < vTorsoTop+4; r++) blit(r, tX2, L);
            const laY = vTorsoTop + 4 + lSwing;
            blitRect(laY, tX2-2, 2, 2, handC); blitRect(laY+2, tX2-2, 1, 2, L);
            for (let r = laY; r < laY+2; r++) blit(r, tX2-3, L);
        }

        // v2: wave wobble shifts the raised arm sideways on alternate frames
        const waveDX = spec.armWave ? 1 : 0;
        if (spec.handRaise === 'right' || spec.handRaise === 'both') {
            const rx0 = tX2 + tSideW + waveDX;
            blitRect(vTorsoTop-3, rx0, 4, 2, uA);
            blitRect(vTorsoTop-4, rx0, 1, 2, L);
            for (let r = vTorsoTop-3; r < vTorsoTop+1; r++) { blit(r, rx0-1, L); blit(r, rx0+2, L); }
            blitRect(vTorsoTop-3, rx0, 2, 2, handC);
        }
        if (spec.handRaise === 'both') {
            const lx0 = tX2 - 2 - waveDX;
            blitRect(vTorsoTop-3, lx0, 4, 2, uA);
            blitRect(vTorsoTop-4, lx0, 1, 2, L);
            for (let r = vTorsoTop-3; r < vTorsoTop+1; r++) { blit(r, lx0-1, L); blit(r, lx0+2, L); }
            blitRect(vTorsoTop-3, lx0, 2, 2, handC);
        }
        if (spec.handRaise === 'none') {
            blitRect(vTorsoTop, tX2+tSideW, 4, 2, uA);
            blitRect(vTorsoTop-1, tX2+tSideW, 1, 2, L);
            for (let r = vTorsoTop; r < vTorsoTop+4; r++) { blit(r, tX2+tSideW-1, L); blit(r, tX2+tSideW+2, L); }
            const raY = vTorsoTop + 4 + rSwing;
            blitRect(raY, tX2+tSideW, 2, 2, handC); blitRect(raY+2, tX2+tSideW, 1, 2, L);
            for (let r = raY; r < raY+2; r++) blit(r, tX2+tSideW+2, L);
        }
        if (spec.typing) {
            // v2: hands alternate offsets per frame (was a static stamp).
            // Seated typing (operate) draws on the belt row: sitting legs
            // occupy vBeltRow+1 and would cover the hands otherwise.
            // Right hand mirrors left (pairs sum to 2*vcx).
            const alt = spec.handAlt ? 1 : 0;
            const tY = isSitting ? vBeltRow : vBeltRow + 1;
            blitRect(tY, vcx-3+alt, 1, 2, handC); blitRect(tY, vcx+2-alt, 1, 2, handC);
            blitRect(tY+1, vcx-3+alt, 1, 2, oS); blitRect(tY+1, vcx+2-alt, 1, 2, oS);
        }
        if (spec.prop === 'box' && !isSide) {
            // carried box in front (carry action)
            const bx0 = vcx - 2, by0 = vBeltRow - 1;
            blitRect(by0, bx0, 3, 5, '#c49a5a');
            blitRect(by0, bx0, 1, 5, '#e0bc7e');
            blitRect(by0+1, vcx, 2, 1, A);
            for (let r = by0; r < by0+3; r++) { blit(r, bx0-1, oS); blit(r, bx0+5, oS); }
            blitRect(by0-1, bx0, 1, 5, oS); blitRect(by0+3, bx0, 1, 5, oS);
            blitRect(by0+1, bx0-2, 2, 2, handC); blitRect(by0+1, bx0+5, 2, 2, handC);
        }
    } else {
        const aS = spec.armPhase === 1 ? 1 : spec.armPhase === 2 ? -1 : 0;
        const bDX = aS === 1 ? 1 : aS === -1 ? -1 : 0;
        const fDX = aS === 1 ? -1 : aS === -1 ? 1 : 0;

        const bAC = outfitTop === 'tank_top' ? W : OW;
        const bX = tX2 - 1 + bDX;
        blitRect(vTorsoTop, bX, 3, 2, bAC);
        blitRect(vTorsoTop-1, bX, 1, 2, L);
        blitRect(vTorsoTop, bX-1, 5, 1, L);
        blitRect(vTorsoTop+3, bX, 2, 2, W); blitRect(vTorsoTop+5, bX, 1, 2, L);

        const uA = outfitTop === 'tank_top' ? S : O;
        if (spec.handRaise !== 'none') {
            // v2: forward-extended arm for point (right-drawn; flip mirrors left)
            const pY = vTorsoTop + 2;
            blitRect(pY, tX2+2, 2, 5, uA);
            blitRect(pY-1, tX2+2, 1, 5, L); blitRect(pY+2, tX2+2, 1, 5, L);
            blitRect(pY, tX2+7, 2, 2, handC); blitRect(pY+2, tX2+7, 1, 2, L);
            blitRect(vTorsoTop-1, tX2+2, 1, 2, L);
        } else {
            const fAAX = tX2 + 1 + fDX;
            blitRect(vTorsoTop, fAAX, 3, 2, uA);
            blitRect(vTorsoTop-1, fAAX, 1, 2, L);
            blitRect(vTorsoTop, fAAX-1, 3, 1, L); blitRect(vTorsoTop, fAAX+2, 5, 1, L);
            blitRect(vTorsoTop+3, fAAX, 2, 2, handC); blitRect(vTorsoTop+5, fAAX, 1, 2, L);
        }
    }

    const lLeg = spec.legPhase === 1 ? 1 : 0;
    const rLeg = spec.legPhase === 2 ? 1 : 0;
    // v2 fixed lower-body zones: every bottom type occupies the same rows so
    // the character height never changes with pants/boots style.
    // Pants zone = 4 rows, boots zone = 4 rows (3 shoe + 1 sole).
    const LEG_ROWS = 4;
    const BOOT_TOP = vLegsTop + LEG_ROWS;

    if (!isSide) {
        // v2: legs flush under the torso edges, mirrored exactly
        // (rLX mirrors lLX: pairs sum to 2*vcx for every build width)
        const lLX = tX2; const rLX = tX2 + tSideW - legW;
        if (isSitting) {
            // Sitting front/back - Closed legs (Parallel)
            const sitW = legW; // No extra width expansion
            // Draw exactly aligned with the standing legs position
            blitRect(vLegsTop, lLX, 2, sitW, P);
            blitRect(vLegsTop, rLX, 2, sitW, P);
            // Outline
            blitRect(vLegsTop - 1, lLX, 1, sitW, oP);
            blitRect(vLegsTop - 1, rLX, 1, sitW, oP);
            blitRect(vLegsTop, lLX - 1, 2, 1, oP);
            blitRect(vLegsTop, rLX + sitW, 2, 1, oP);
            blitRect(vLegsTop + 2, lLX, 1, sitW, oP);
            blitRect(vLegsTop + 2, rLX, 1, sitW, oP);
            // Single center separator (an even-width gap has no mirror pair)
            for (let r = vLegsTop; r < vLegsTop + 2; r++) {
                blit(r, vcx, oP);
            }
        } else if (pantsType === 'skirt') {
            // v2: 3-row flare + 1 calf row = same 4-row zone as trousers
            for (let row = 0; row < 3; row++) {
                const sw = bodyW + row; const sx = vcx - Math.floor(sw/2);
                blitRect(vLegsTop+row, sx, 1, sw, P);
                if (row === 0) { blit(vLegsTop+row, sx, PW); blit(vLegsTop+row, sx+sw-1, PW); }
                if (row === 2) blitRect(vLegsTop+row, sx+1, 1, sw-2, A);
                blit(vLegsTop+row, sx-1, oP); blit(vLegsTop+row, sx+sw, oP);
            }
            blitRect(vLegsTop-1, vcx-Math.floor(bodyW/2), 1, bodyW, oP);
            // calves under the hem
            blitRect(vLegsTop+3, lLX, 1, legW, S); blitRect(vLegsTop+3, rLX, 1, legW, S);
            blitRect(vLegsTop+3, lLX-1, 1, 1, oS); blitRect(vLegsTop+3, lLX+legW, 1, 1, oS);
            blitRect(vLegsTop+3, rLX-1, 1, 1, oS); blitRect(vLegsTop+3, rLX+legW, 1, 1, oS);
            blitRect(vLegsTop+2, lLX-1, 1, legW+2, oP); blitRect(vLegsTop+2, rLX-1, 1, legW+2, oP);
        } else if (pantsType === 'shorts') {
            // v2: 2 pants rows + 2 skin rows (same zone height)
            blitRect(vLegsTop, lLX, 2, legW, P);
            blitRect(vLegsTop, rLX, 2, legW, P);
            blitRect(vLegsTop+2, lLX, 2, legW, S);
            blitRect(vLegsTop+2, rLX, 2, legW, S);
            blit(vLegsTop, lLX, PW); blit(vLegsTop, rLX, PW);
            blit(vLegsTop+2, lLX, W); blit(vLegsTop+2, rLX, W);
            for (let r = vLegsTop; r < vLegsTop+2; r++) { blit(r, lLX-1, oP); blit(r, lLX+legW, oP); blit(r, rLX-1, oP); blit(r, rLX+legW, oP); }
            for (let r = vLegsTop+2; r < vLegsTop+4; r++) { blit(r, lLX-1, oS); blit(r, lLX+legW, oS); blit(r, rLX-1, oS); blit(r, rLX+legW, oS); }
            blitRect(vLegsTop-1, lLX, 1, legW, oP); blitRect(vLegsTop-1, rLX, 1, legW, oP);
        } else {
            // Walk extension overlaps the (fixed) boot tops instead of pushing
            // the boots down, so stride never changes total height.
            blitRect(vLegsTop, lLX, LEG_ROWS+lLeg, legW, P);
            blitRect(vLegsTop, rLX, LEG_ROWS+rLeg, legW, P);
            blit(vLegsTop, lLX, PW); blit(vLegsTop, rLX, PW);
            for (let r = vLegsTop; r < vLegsTop+LEG_ROWS+lLeg; r++) { blit(r, lLX-1, oP); blit(r, lLX+legW, oP); }
            for (let r = vLegsTop; r < vLegsTop+LEG_ROWS+rLeg; r++) { blit(r, rLX-1, oP); blit(r, rLX+legW, oP); }
            blitRect(vLegsTop-1, lLX, 1, legW, oP); blitRect(vLegsTop-1, rLX, 1, legW, oP);
            if (pantsType === 'cargo') {
                // v2: cargo pockets + cuffs (were palette-only)
                blitRect(vLegsTop+1, lLX, 2, legW, PD); blitRect(vLegsTop+1, rLX, 2, legW, PD);
                blit(vLegsTop+1, lLX, oP); blit(vLegsTop+1, rLX, oP);
                blitRect(vLegsTop+LEG_ROWS-1, lLX-1, 1, legW+2, PD);
                blitRect(vLegsTop+LEG_ROWS-1, rLX-1, 1, legW+2, PD);
            } else if (pantsType === 'suit') {
                // Formal trousers: pressed crease down each leg + a cuff.
                // Mirrored pairs (lLX+legW-1 <-> rLX+legW-1).
                for (let r = vLegsTop; r < vLegsTop + LEG_ROWS + lLeg; r++) blit(r, lLX + legW - 1, PO);
                for (let r = vLegsTop; r < vLegsTop + LEG_ROWS + rLeg; r++) blit(r, rLX + legW - 1, PO);
                blitRect(vLegsTop + LEG_ROWS - 1, lLX, 1, legW, PD);
                blitRect(vLegsTop + LEG_ROWS - 1, rLX, 1, legW, PD);
            }
        }
    } else {
        const wS = spec.legPhase === 1 ? 1 : spec.legPhase === 2 ? -1 : 0;
        const bLX = tX2 - wS; const fLX = tX2 + 2 + wS;
        // v2: fixed 4-row zone (lift shortens from the bottom on stride)
        const bPH = LEG_ROWS - (wS === 1 ? 1 : 0); const fPH = LEG_ROWS - (wS === -1 ? 1 : 0);
        if (isSitting) {
            // Sitting side — always draw legs extending to the right in canvas space.
            // For sit_left, the full-canvas horizontal flip at the end handles mirroring.
            const sitW = 6;
            blitRect(vLegsTop, tX2, 2, sitW, P);
            blitRect(vLegsTop - 1, tX2, 1, sitW, oP);
            blitRect(vLegsTop + 2, tX2, 1, sitW, oP);
            blitRect(vLegsTop, tX2 + sitW, 2, 1, oP);
        } else if (pantsType === 'skirt') {
            const sw = Math.ceil(tSideW * 0.9); const sX = tX2-1+wS;
            blitRect(vLegsTop, sX, 3, sw+2, P);
            blit(vLegsTop, sX, PW);
            // Side skirt accent
            blitRect(vLegsTop+2, sX+1, 1, sw, A);
            for (let r=vLegsTop; r<vLegsTop+3; r++) { blit(r, sX-1, oP); blit(r, sX+sw+2, oP); }
            blitRect(vLegsTop-1, sX, 1, sw+2, oP);
            blitRect(vLegsTop+3, sX+1, 1, sw, S);
            blitRect(vLegsTop+3, sX, 1, 1, oS); blitRect(vLegsTop+3, sX+sw+1, 1, 1, oS);
            blitRect(vLegsTop+2, sX-1, 1, sw+4, oP);
        } else if (pantsType === 'shorts') {
            blitRect(vLegsTop, bLX, 2, legW, P);
            blitRect(vLegsTop, fLX, 2, legW, P);
            blitRect(vLegsTop+2, bLX, 2, legW, S);
            blitRect(vLegsTop+2, fLX, 2, legW, S);
            blitRect(vLegsTop+3, bLX, 1, legW, S);
            blitRect(vLegsTop+3, fLX, 1, legW, S);
        } else {
            blitRect(vLegsTop, bLX, bPH, legW, PW);
            for (let r=vLegsTop; r<vLegsTop+bPH; r++) { blit(r, bLX-1, oP); blit(r, bLX+legW, oP); }
            blitRect(vLegsTop-1, bLX, 1, legW, oP);
            blitRect(vLegsTop, fLX, fPH, legW, P);
            for (let r=vLegsTop; r<vLegsTop+fPH; r++) { blit(r, fLX-1, oP); blit(r, fLX+legW, oP); }
            blitRect(vLegsTop-1, fLX, 1, legW, oP);
            if (pantsType === 'cargo') {
                blitRect(vLegsTop+1, bLX, 1, legW, PD); blitRect(vLegsTop+1, fLX, 1, legW, PD);
                blitRect(vLegsTop+LEG_ROWS-1, bLX-1, 1, legW+2, PD);
            } else if (pantsType === 'suit') {
                // crease runs down the forward (lit) leg only, plus a cuff
                for (let r = vLegsTop; r < vLegsTop + fPH; r++) blit(r, fLX, PO);
                blitRect(vLegsTop + fPH - 1, fLX-1, 1, legW+2, PD);
            }
        }
    }

    // v2 boots: fixed zone (3 shoe rows + 1 sole) for every footwear type —
    // silhouettes differ by detail, never by height.
    if (!isSide) {
        // v2: boots mirror the legs exactly (outer overhang both sides)
        const lLX = tX2 - 1; const rLX = tX2 + tSideW - legW;
        const lY = isSitting ? vLegsTop + 2 : BOOT_TOP;
        const rY = isSitting ? vLegsTop + 2 : BOOT_TOP;
        if (isSitting) {
            // Boots/feet for sitting front/back - Parallel alignment
            const shoeW = legW;
            blitRect(lY, lLX, 2, shoeW, BT);
            blitRect(lY-1, lLX, 1, shoeW, oB);
            blitRect(lY+2, lLX, 1, shoeW, oB);
            blitRect(lY, lLX-1, 2, 1, oB);
            blitRect(lY, lLX+shoeW, 2, 1, oB);

            blitRect(rY, rLX, 2, shoeW, BT);
            blitRect(rY-1, rLX, 1, shoeW, oB);
            blitRect(rY+2, rLX, 1, shoeW, oB);
            blitRect(rY, rLX-1, 2, 1, oB);
            blitRect(rY, rLX+shoeW, 2, 1, oB);
        } else if (bootsType === 'barefoot') {
            blitRect(lY, lLX, 3, legW+1, BT); blitRect(rY, rLX, 3, legW+1, BT);
            blit(lY, lLX, BTL); blit(rY, rLX+legW, BTL);
            blit(lY+1, lLX, oS); blit(lY+1, rLX+legW, oS);            // toe split
            blitRect(lY-1, lLX, 1, legW+1, oS); blitRect(rY-1, rLX, 1, legW+1, oS);
            blitRect(lY+3, lLX, 1, legW+1, oS); blitRect(rY+3, rLX, 1, legW+1, oS);
        } else if (bootsType === 'sandals') {
            blitRect(lY, lLX, 2, legW+1, S); blitRect(rY, rLX, 2, legW+1, S);
            blitRect(lY, lLX, 1, legW+1, BT); blitRect(rY, rLX, 1, legW+1, BT);       // straps
            blitRect(lY+2, lLX, 1, legW+1, BT); blitRect(rY+2, rLX, 1, legW+1, BT);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);   // sole
            blitRect(lY-1, lLX, 1, legW+1, oS); blitRect(rY-1, rLX, 1, legW+1, oS);
        } else if (bootsType === 'dress_shoes') {
            blitRect(lY, lLX, 3, legW+1, BT); blitRect(rY, rLX, 3, legW+1, BT);
            blitRect(lY, lLX, 1, legW+1, BTL); blitRect(rY, rLX, 1, legW+1, BTL);     // glossy top
            blit(lY+1, lLX, BTL); blit(rY+1, rLX+legW, BTL);
            blitRect(lY-1, lLX, 1, legW+1, oB); blitRect(rY-1, rLX, 1, legW+1, oB);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);
        } else if (bootsType === 'sneakers') {
            blitRect(lY, lLX, 3, legW+1, BT); blitRect(rY, rLX, 3, legW+1, BT);
            blit(lY+1, lLX+1, A); blit(rY+1, rLX+legW-1, A); // laces (mirrored)
            // NOTE: the third row MUST be drawn on both shoes - it used to be
            // left-only, which left a transparent band in the right sneaker
            // (read as a hole in the foot).
            blitRect(lY+2, lLX, 1, legW+1, BTW); blitRect(rY+2, rLX, 1, legW+1, BTW);
            blitRect(lY-1, lLX, 1, legW+1, oB); blitRect(rY-1, rLX, 1, legW+1, oB);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);
            // Toe caps use the BOOT highlight, not the outfit highlight —
            // touching the Top color must never repaint the footwear.
            blit(lY, lLX, BTL); blit(rY, rLX+legW, BTL);
        } else if (bootsType === 'heavy_boots') {
            blitRect(lY, lLX, 3, legW+1, BTW); blitRect(rY, rLX, 3, legW+1, BTW);
            blitRect(lY+1, lLX, 1, legW+1, A); blitRect(rY+1, rLX, 1, legW+1, A); // buckle strap
            blitRect(lY-1, lLX, 1, legW+1, oB); blitRect(rY-1, rLX, 1, legW+1, oB);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);
            blit(lY, lLX, BTL); blit(rY, rLX+legW, BTL);
        } else if (bootsType === 'heels') {
            blitRect(lY, lLX, 3, legW+1, BT); blitRect(rY, rLX, 3, legW+1, BT);
            blitRect(lY-1, lLX, 1, legW+1, oB); blitRect(rY-1, rLX, 1, legW+1, oB);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);
            // wedges on the outer halves (mirrored, no extra height)
            blitRect(lY+3, lLX, 1, 2, BT); blitRect(rY+3, rLX+legW-1, 1, 2, BT);
        } else {
            // boots (ankle): cuff stripe + sole. Cuff and toe cap are drawn on
            // BOTH shoes mirrored (they used to be left-only / inner-edge,
            // which read as a missing chunk on the right foot).
            blitRect(lY, lLX, 3, legW+1, BT); blitRect(rY, rLX, 3, legW+1, BT);
            blitRect(lY, lLX, 1, legW+1, BTW); blitRect(rY, rLX, 1, legW+1, BTW);
            blitRect(lY-1, lLX, 1, legW+1, oB); blitRect(rY-1, rLX, 1, legW+1, oB);
            blitRect(lY+3, lLX, 1, legW+1, oB); blitRect(rY+3, rLX, 1, legW+1, oB);
            blit(lY, lLX, BTL); blit(rY, rLX+legW, BTL);
        }
    } else {
          const wS  = spec.legPhase === 1 ? 1 : spec.legPhase === 2 ? -1 : 0;
          const bLX = tX2 - wS; const fLX = tX2+2+wS;
          const bY  = isSitting ? vLegsTop + 1 : BOOT_TOP - (wS === 1 ? 1 : 0);
          const fY  = isSitting ? vLegsTop + 1 : BOOT_TOP - (wS === -1 ? 1 : 0);
          if (isSitting) {
              // Same logic: always at the right tip; flip handles sit_left.
              const sitW = 6;
              const shoeX = tX2 + sitW;
              blitRect(fY, shoeX, 2, 2, BT);
              blitRect(fY - 1, shoeX, 1, 2, oB);
              blitRect(fY + 2, shoeX, 1, 2, oB);
              blitRect(fY, shoeX + 2, 2, 1, oB);
          } else if (bootsType === 'barefoot') {
              blitRect(bY, bLX, 3, legW+1, BTW);
              blitRect(fY, fLX, 3, legW+2, BT);
              blitRect(bY+3, bLX, 1, legW+1, oS);
              blitRect(fY+3, fLX, 1, legW+2, oS);
          } else if (bootsType === 'sandals') {
              blitRect(bY, bLX, 2, legW+1, S);
              blitRect(fY, fLX, 2, legW+2, S);
              blitRect(bY, bLX, 1, legW+1, BT); blitRect(fY, fLX, 1, legW+2, BT);
              blitRect(bY+3, bLX, 1, legW+1, oB); blitRect(fY+3, fLX, 1, legW+2, oB);
          } else if (bootsType === 'sneakers') {
              blitRect(bY, bLX, 2, legW+1, BTW); blitRect(fY, fLX, 2, legW+2, BT);
              blit(fY+1, fLX+1, A);
              blitRect(bY+2, bLX, 1, legW+1, BTW); blitRect(fY+2, fLX, 1, legW+2, BTW);
              blitRect(bY+3, bLX, 1, legW+1, oB); blitRect(fY+3, fLX, 1, legW+2, oB);
          } else {
              blitRect(bY, bLX, 3, legW+1, BTW);
              blitRect(fY, fLX, 3, legW+2, BT);
              blitRect(fY, fLX, 1, legW+2, BTW);
              if (bootsType === 'heavy_boots') { blitRect(fY+1, fLX, 1, legW+2, A); }
              blitRect(bY+3, bLX, 1, legW+1, oB);
              blitRect(fY+3, fLX, 1, legW+2, oB);
          }
    }

    // Very long hair: the strands that fall past the shoulders are drawn last
    // so the torso/arms (drawn earlier) cannot hide them.
    if (hairStyle === 'very_long') {
        const top = vHairTop + 4;
        const bot = vTorsoTop + 3;
        if (!isSide && !isBack) {
            for (let r = top; r <= bot; r++) {
                blit(r, vcx-6, oH); blit(r, vcx-5, H); blit(r, vcx-4, H);
                blit(r, vcx+3, H); blit(r, vcx+4, H); blit(r, vcx+5, oH);
            }
            blitRect(bot+1, vcx-5, 1, 2, oH); blitRect(bot+1, vcx+3, 1, 2, oH);
            blitRect(top, vcx-5, 1, 2, HL);
        } else if (isBack) {
            for (let r = top; r <= bot; r++) {
                blit(r, vcx-4, oH); blit(r, vcx-3, H); blit(r, vcx-2, H);
                blit(r, vcx+1, H); blit(r, vcx+2, H); blit(r, vcx+3, oH);
            }
            blitRect(bot+1, vcx-3, 1, 7, oH);
        } else {
            const hXs = vcx - 2;
            for (let r = top; r <= bot; r++) {
                blit(r, hXs-5, oH); blit(r, hXs-4, H); blit(r, hXs-3, H); blit(r, hXs-2, H);
            }
            blitRect(bot+1, hXs-4, 1, 3, oH);
        }
    }

    if (spec.direction === 'left') {
        const ent = Array.from(pixels.entries()); pixels.clear();
        const cCX = 32 + spec.bodyLean;
        for (const [k, c] of ent) {
            const [py, px] = k.split(',').map(Number);
            const flipX = 2 * cCX - px - 1;
            pixels.set(py + "," + flipX, c);
        }
    }

    // v2 glyphs: outlined, bubble thought, driftable via spec.glyphDX
    const eVR = vHairTop;
    const gdx = spec.glyphDX ?? 0;
    if (spec.zzz) {
        const ZC = '#bfe6ff';
        const zx = vcx + 2 + gdx, zy = eVR - 4 - gdx;
        blitRect(zy, zx, 1, 4, ZC); blit(zy-1, zx, oS); blit(zy-1, zx+3, oS);
        blit(zy, zx-1, oS); blit(zy, zx+4, oS);
        blit(zy+1, zx, oS); blit(zy+1, zx+1, oS); blit(zy+1, zx+2, ZC); blit(zy+1, zx+3, oS);
        blit(zy+2, zx, oS); blit(zy+2, zx+3, oS);
        blitRect(zy+3, zx, 1, 4, ZC);
        blit(zy+3, zx-1, oS); blit(zy+3, zx+4, oS);
        blit(zy+4, zx, oS); blit(zy+4, zx+3, oS);
    }
    if (spec.excl) {
        blitRect(eVR-4, vcx, 2, 1, A);
        blit(eVR-4, vcx-1, oS); blit(eVR-4, vcx+1, oS);
        blit(eVR-3, vcx-1, oS); blit(eVR-3, vcx+1, oS);
        blit(eVR-1, vcx, A);
        blit(eVR-1, vcx-1, oS); blit(eVR-1, vcx+1, oS);
    }
    if (spec.thought) {
        // bubble: two circles + tail (was a solid block)
        const tx = vcx + 2 + gdx, ty = eVR - 5 - gdx;
        blitRect(ty, tx, 3, 5, '#ffffff');
        blit(ty, tx, oS); blit(ty, tx+4, oS); blit(ty+2, tx, oS); blit(ty+2, tx+4, oS);
        blit(ty+3, tx+1, oS);
        blit(ty+4, tx, oS);
    }

    return pixels;
}

/**
 * One reusable 64x64 scratch surface for the blit path.
 *
 * Drawing a frame used to be ~1300 `fillRect` calls AND a `fillStyle` write per
 * pixel. A v3 frame is about 30% denser than v2, which is exactly where the
 * Mission Control Visual frame budget disappeared. The map is written into a
 * reused ImageData and blitted with ONE `drawImage`, so a frame costs a fixed
 * two canvas calls no matter how many pixels the body has.
 */
let blitCtx: CanvasRenderingContext2D | null = null;
let blitData: ImageData | null = null;

function blitSurface(): CanvasRenderingContext2D | null {
    if (blitCtx) return blitCtx;
    if (typeof document === 'undefined') return null; // offline harnesses: no DOM
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    blitCtx = ctx;
    blitData = ctx.createImageData(64, 64);
    return blitCtx;
}

/** `#rrggbb` / `#rgb` -> RGB triplet, cached (a frame uses ~20 distinct colors). */
const rgbCache = new Map<string, [number, number, number] | null>();

function hexToRgb(hex: string): [number, number, number] | null {
    const hit = rgbCache.get(hex);
    if (hit !== undefined) return hit;
    let out: [number, number, number] | null = null;
    if (/^#[0-9a-f]{6}$/i.test(hex)) {
        out = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    } else if (/^#[0-9a-f]{3}$/i.test(hex)) {
        out = [parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16), parseInt(hex[3] + hex[3], 16)];
    }
    if (rgbCache.size > 512) rgbCache.clear();
    rgbCache.set(hex, out);
    return out;
}

export function renderAvatarFrame(
    ctx: CanvasRenderingContext2D,
    anim: AnimationName,
    frame: number,
    palette: AvatarPalette,
    destX = 0, destY = 0, scale = 1,
) {
    const specs = FRAME_SPECS[anim];
    if (!specs) return;
    const idx = frame % specs.length;
    const spec = specs[idx];
    const pixels = composedFrame(spec, palette, `${anim}:${idx}`, anim, idx);
    // Lift only the painted body; the scene's floor shadow and tile stay put.
    destY -= (isJumpAnimation(anim) ? JUMP_LIFT[idx] : 0) * scale;

    const surface = blitSurface();
    if (surface && blitData) {
        const data = blitData.data;
        data.fill(0);
        pixels.forEach((color, key) => {
            const rgb = hexToRgb(color);
            if (!rgb) return;
            const comma = key.indexOf(',');
            const y = +key.slice(0, comma);
            const x = +key.slice(comma + 1);
            if (x < 0 || y < 0 || x > 63 || y > 63) return;
            const i = (y * 64 + x) * 4;
            data[i] = rgb[0];
            data[i + 1] = rgb[1];
            data[i + 2] = rgb[2];
            data[i + 3] = 255;
        });
        surface.putImageData(blitData, 0, 0);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(surface.canvas, 0, 0, 64, 64, destX, destY, 64 * scale, 64 * scale);
        ctx.restore();
        return;
    }

    // No DOM canvas (offline build/QA script): keep the pixel-exact fallback.
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    pixels.forEach((color, key) => {
        const [y, x] = key.split(',').map(Number);
        ctx.fillStyle = color;
        ctx.fillRect(destX + x * scale, destY + y * scale, scale, scale);
    });
    ctx.restore();
}

/**
 * Pixels of one frame as `'y,x'` -> hex, without touching a canvas.
 * Offline QA harnesses use it so they render exactly what the app renders.
 */
export function avatarFramePixels(anim: AnimationName, frame: number, palette: AvatarPalette): Map<string, string> {
    const specs = FRAME_SPECS[anim];
    const idx = frame % specs.length;
    return composedFrame(specs[idx], palette, `${anim}:${idx}`, anim, idx);
}

/** Darken a #rrggbb color by pct (0..1). Non-hex input passes through. */
export function shadeHex(hex: string, pct: number): string {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
    const n = parseInt(hex.slice(1), 16);
    const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * (1 - pct))));
    const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
    return '#' + r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0');
}

/** Lighten a #rrggbb color by pct (0..1). Non-hex input passes through. */
export function lightenHex(hex: string, pct: number): string {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
    const n = parseInt(hex.slice(1), 16);
    const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v + (255 - v) * pct)));
    const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
    return '#' + r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0');
}

export interface AnimationOpts {
    /** Start again even if this animation is already selected. */
    restart?: boolean;
    /** Called once when a non-looping animation reaches its last frame. */
    onFinish?: () => void;
    /** Automatically switch to this animation when a non-looping one ends. */
    autoReturn?: AnimationName;
}

export class AvatarAnimator {
    anim: AnimationName = 'idle';
    frame: number = 0;
    elapsed: number = 0;
    palette: AvatarPalette;
    private finishFired = false;
    private pendingFinish: (() => void) | null = null;
    private pendingReturn: AnimationName | null = null;

    constructor(palette: AvatarPalette) {
        this.palette = palette;
    }

    setAnimation(name: AnimationName, opts?: AnimationOpts) {
        if (this.anim === name && !opts?.restart && !opts?.onFinish && !opts?.autoReturn) return;
        this.anim = name;
        const def = ANIMATION_CATALOGUE.find(d => d.name === name);
        // v2: random start frame so idle crowds don't blink in sync.
        // Non-looping animations always start at frame 0 (a random start
        // past the last frame would freeze + never fire onFinish).
        this.frame = def && def.loop && def.frames > 1 ? Math.floor(Math.random() * def.frames) : 0;
        this.elapsed = 0;
        this.finishFired = false;
        this.pendingFinish = opts?.onFinish ?? null;
        this.pendingReturn = opts?.autoReturn ?? null;
    }

    update(dt: number) {
        const def = ANIMATION_CATALOGUE.find(d => d.name === this.anim)!;
        if (!def) return;
        this.elapsed += dt;
        const frameDuration = 1000 / def.fps;
        if (this.elapsed >= frameDuration) {
            this.elapsed -= frameDuration;
            if (def.loop) {
                this.frame = (this.frame + 1) % def.frames;
            } else if (this.frame < def.frames - 1) {
                this.frame += 1;
                if (this.frame >= def.frames - 1 && !this.finishFired) {
                    this.finishFired = true;
                    // v2: non-looping animations no longer freeze silently
                    if (this.pendingReturn) {
                        const next = this.pendingReturn;
                        this.pendingReturn = null;
                        const cb = this.pendingFinish;
                        this.pendingFinish = null;
                        this.setAnimation(next);
                        cb?.();
                    } else {
                        this.pendingFinish?.();
                        this.pendingFinish = null;
                    }
                }
            }
        }
    }

    draw(ctx: CanvasRenderingContext2D, destX = 0, destY = 0, scale = 1) {
        renderAvatarFrame(ctx, this.anim, this.frame, this.palette, destX, destY, scale);
    }
}

// v2: per-palette composed-frame cache (WeakMap: entries die with the palette
// object). Speeds up multi-card grids that redraw the same frames every tick.
const frameCache = new WeakMap<object, Map<string, Map<string, string>>>();

/** One #rrggbb colour -> its luminance, as a #rrggbb grey. Non-hex passes through. */
function toGrayHex(hex: string): string {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
    const n = parseInt(hex.slice(1), 16);
    const v = Math.round(0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255));
    const h = v.toString(16).padStart(2, '0');
    return `#${h}${h}${h}`;
}

/**
 * The `offline` state is a GRAYSCALE sprite, whichever painter drew it.
 *
 * Converted on the finished pixel map on purpose. The v2 painter used to gray
 * its base colours up front, which missed every colour it reads straight from
 * the palette (shirt, tie), and the v3 painter - the default look - ignored the
 * flag completely, so an "offline" person kept a coloured hat and skin on a dark
 * body and the state did not read as offline at all. One conversion over the
 * composed frame covers both painters and every colour source.
 */
function desaturateFrame(spec: FrameSpec, map: Map<string, string>): Map<string, string> {
    if (!spec.desat) return map;
    const out = new Map<string, string>();
    for (const [pos, color] of map) out.set(pos, toGrayHex(color));
    return out;
}

function composedFrame(
    spec: FrameSpec,
    palette: AvatarPalette,
    cacheKey: string,
    anim: string,
    frameIndex: number,
): Map<string, string> {
    let byPalette = frameCache.get(palette);
    if (!byPalette) {
        byPalette = new Map();
        frameCache.set(palette, byPalette);
    }
    const hit = byPalette.get(cacheKey);
    if (hit) return hit;
    // v3: same 64 px coordinate space as v2 (blit() already doubles the 32-cell
    // grid), so scenes, thumbnails and the feet offset keep working unchanged.
    if (palette.artVersion === 'v3') {
        const map = desaturateFrame(spec, composeV3(spec, palette, anim, frameIndex).toMap());
        byPalette.set(cacheKey, map);
        return map;
    }
    const pixels = desaturateFrame(spec, composeFrame(spec, palette));
    // Bound the per-palette cache (25 anims x few frames is plenty).
    if (byPalette.size > 400) byPalette.clear();
    byPalette.set(cacheKey, pixels);
    return pixels;
}

/**
 * Stable seed set (the first four presets). Kept separate from the full
 * DEFAULT_PALETTES list so appending new presets never remaps the fallback
 * avatar of existing agents.
 */
export const SEED_PALETTES: AvatarPalette[] = DEFAULT_PALETTES.slice(0, 4);

export function paletteFromSeed(seed: number): AvatarPalette {
    return SEED_PALETTES[Math.abs(seed) % SEED_PALETTES.length];
}

/**
 * v3 twin of a v2 preset: identical appearance, v3 painter.
 *
 * v3 is the DEFAULT look, so every fallback surface (an agent with no avatar,
 * an empty working-area seat, the Mission Control grid before the stored
 * palettes arrive) draws through this instead of a raw v2 preset - that was the
 * "v2 first, then it turns into v3" flash after a refresh.
 *
 * The v3 painter has no `default` part, so those names are normalised here;
 * every other selection survives untouched. Stored records are NEVER rewritten:
 * a palette without `artVersion` keeps the v2 painter, which is what keeps the
 * legacy avatars exactly as their owners saved them.
 */
export function toV3Preset(preset: AvatarPalette): AvatarPalette {
    const family = preset.bodyFamily ?? preset.gender;
    return {
        ...preset,
        artVersion: 'v3',
        bodyFamily: family,
        gender: family === 'robot' ? preset.gender : family,
        hairStyle: preset.hairStyle === 'default' ? 'medium' : preset.hairStyle,
        outfitTop: preset.outfitTop === 'default' ? 'shirt' : preset.outfitTop,
        pants: preset.pants === 'default' ? 'slim' : preset.pants,
        boots: preset.boots === 'default' ? 'sneakers' : preset.boots,
        eyeHighlightColor: preset.eyeHighlightColor ?? '#faf9fc',
        v3Parts: { version: 1 },
    };
}

/** The curated presets, drawn by the v3 painter. */
export const DEFAULT_PALETTES_V3: AvatarPalette[] = DEFAULT_PALETTES.map((p) => toV3Preset(p));

/** v3 twin of the stable seed palette (the fallback avatar of an agent with none). */
export function paletteFromSeedV3(seed: number): AvatarPalette {
    return toV3Preset(paletteFromSeed(seed));
}

/** Stable v3 fallback keyed by a name (an agent with no avatar assigned).
 *
 *  Spreads across ALL curated presets, not just the four seed palettes: the
 *  seed set exists to keep `paletteFromSeed` stable for legacy callers, and an
 *  agent name has no such history. Returns the module-level preset object, so
 *  repeated calls share one identity and never restart a canvas animation. */
export function paletteFromNameV3(name: string): AvatarPalette {
    // FNV-1a: near-identical names ("VCORE AI" vs "VCORE AI Butler") must land
    // on different presets, which the classic *31 hash does not guarantee.
    let hash = 0x811c9dc5;
    for (let i = 0; i < name.length; i++) {
        hash ^= name.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return DEFAULT_PALETTES_V3[(hash >>> 0) % DEFAULT_PALETTES_V3.length];
}

export function paletteFromPrompt(prompt: string): AvatarPalette {
    let hash = 0;
    for (let i = 0; i < prompt.length; i++) hash = (hash * 31 + prompt.charCodeAt(i)) | 0;
    return paletteFromSeed(Math.abs(hash));
}

export function hexFromPaletteEntry(palette: AvatarPalette, prompt: string): AvatarPalette {
    const base = paletteFromPrompt(prompt);
    return { ...base, ...palette };
}

export function renderAllFramesToSpritesheet(palette: AvatarPalette): HTMLCanvasElement {
    const COLS = 4;
    const ROWS = ANIMATION_CATALOGUE.length;
    const SIZE = 64;
    const canvas = document.createElement('canvas');
    canvas.width = COLS * SIZE;
    canvas.height = ROWS * SIZE;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ANIMATION_CATALOGUE.forEach((def, row) => {
        for (let f = 0; f < def.frames; f++) {
            renderAvatarFrame(ctx, def.name, f, palette, f * SIZE, row * SIZE, 1);
        }
    });
    return canvas;
}

/**
 * Returns the canvas-pixel offset from the sprite's destY to the bottom of the feet,
 * accounting for build/pants/boots. The blit() function doubles virtual rows (vr→vr*2),
 * so the result is already in the doubled coordinate space (multiply by avatarScale to get screen pixels).
 */
export function getAvatarFeetOffset(palette: AvatarPalette): number {
    // v3 draws straight onto the 64 cell grid: the sole sits on row 62.
    if (palette.artVersion === 'v3') return 62;
    // v2 fixed lower-body zones: 4 pants rows + 4 boot rows (3 shoe + 1 sole)
    // for EVERY pants/boots style, so total height never varies by style.
    // Virtual layout constants (match composeFrame):
    // vHairTop(6) + 2 = vFaceTop(8) + 5 = vNeck(13) + 1 = vTorsoTop(14) + 2 = vBeltRow(19) + 2 = vLegsTop(21)
    void palette;
    const vLegsTop = 21;
    // Multiply by 2 because blit() maps vr → canvas rows vr*2 and vr*2+1
    return (vLegsTop + 4 + 4) * 2;
}

export function buildAnimationsJson(palette: AvatarPalette) {
    return {
        frameSize: 64,
        spriteColumns: 4,
        palette,
        animations: ANIMATION_CATALOGUE.map((def, row) => ({
            name: def.name,
            row,
            frames: def.frames,
            fps: def.fps,
            loop: def.loop,
        })),
    };
}
