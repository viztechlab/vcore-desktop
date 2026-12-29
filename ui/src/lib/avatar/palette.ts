/**
 * Semantic palettes for the v3 painter.
 *
 * The approved art is drawn with NAMED colours ("ink", "hair", "shoe"...), so the
 * stored avatar palette only has to supply the hex behind each name. BASE below is
 * the exact reference palette the approved sheets were rendered with; passing it
 * through reproduces the reviewed art pixel for pixel.
 */

import type { SemPalette } from './pixel';

/** Reference human palette from the approved prototype. */
export const HUMAN_BASE: SemPalette = {
    ink: '#201715',
    hair: '#302b30',
    hairShade: '#211b20',
    hairLight: '#40363b',
    skin: '#ffd5b0',
    skinShade: '#edb185',
    white: '#faf9fc',
    clothShade: '#c4c3cb',
    pants: '#363541',
    pantsShade: '#26252f',
    shoe: '#2d272c',
    accent: '#3053ad',
    eye: '#30201b',
    eyeHighlight: '#faf9fc',
    iris: '#6b4326',
    blush: '#f68e89',
    mouth: '#cf646b',
    // Props. Named so a held object still resolves through the palette.
    cardboard: '#c98b52',
    cardboardDark: '#a86f3c',
    screen: '#39485a',
    screenLight: '#5b7391',
    // Prop LED pair (console buttons). Also present on the robot.
    blue: '#00bdf0',
    red: '#ff242e',
};

/** Reference robot palette from the approved prototype. */
export const ROBOT_BASE: SemPalette = {
    ink: '#17171f',
    white: '#faf9fc',
    shade: '#a3a3b0',
    dark: '#666674',
    metal: '#888895',
    blue: '#00bdf0',
    orange: '#ffa000',
    red: '#ff242e',
    cardboard: '#c98b52',
    cardboardDark: '#a86f3c',
    screen: '#39485a',
    screenLight: '#5b7391',
    clothShade: '#c4c3cb',
    // A robot has no skin or mouth, but the shared face code still names these slots.
    // They must resolve, otherwise a stroke turns magenta instead of failing loudly.
    skin: '#a3a3b0',
    skinShade: '#888895',
    eye: '#17171f',
    eyeHighlight: '#faf9fc',
    blush: '#ff242e',
    mouth: '#666674',
    accent: '#00bdf0',
};

/** The subset of the stored avatar palette the v3 painter reads. */
export interface V3Palette {
    eyeColor?: string;
    eyeHighlightColor?: string;
    skin: string;
    shadow?: string;
    highlight?: string;
    hair: string;
    outfit: string;
    pantsColor: string;
    bootsColor: string;
    accent: string;
    outline: string;
    bodyFamily?: 'male' | 'female' | 'robot';
    v3Parts?: { version: 1 };
    outfitTop?: string;
}

function clamp255(v: number): number {
    return Math.max(0, Math.min(255, Math.round(v)));
}

function parse(hex: string): [number, number, number] | null {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
    return '#' + [r, g, b].map((v) => clamp255(v).toString(16).padStart(2, '0')).join('');
}

/** Shade towards black. Non-hex input passes through. */
function darken(hex: string, pct: number): string {
    const c = parse(hex);
    if (!c) return hex;
    return toHex(c[0] * (1 - pct), c[1] * (1 - pct), c[2] * (1 - pct));
}

/** Shade towards white. Non-hex input passes through. */
function lighten(hex: string, pct: number): string {
    const c = parse(hex);
    if (!c) return hex;
    return toHex(c[0] + (255 - c[0]) * pct, c[1] + (255 - c[1]) * pct, c[2] + (255 - c[2]) * pct);
}

/**
 * Human palette for a stored avatar.
 *
 * Ratios are calibrated against HUMAN_BASE so the defaults land on the approved
 * colours: shadow -> skinShade, hair*2 shades, outfit -> shirt plus its shade.
 */
export function humanPalette(p: V3Palette): SemPalette {
    return {
        ...HUMAN_BASE,
        eye: p.eyeColor || HUMAN_BASE.eye,
        // Default eye highlights remain white and independent from outfit color.
        eyeHighlight: p.eyeHighlightColor || '#faf9fc',
        ink: p.outline,
        skin: p.skin,
        skinShade: p.shadow || darken(p.skin, 0.18),
        hair: p.hair,
        hairShade: darken(p.hair, 0.34),
        hairLight: lighten(p.hair, 0.07),
        white: p.v3Parts?.version === 1 && p.outfitTop === 'default' ? '#faf9fc' : p.outfit,
        clothShade: p.v3Parts?.version === 1 && p.outfitTop === 'default' ? '#c4c3cb' : darken(p.outfit, 0.22),
        pants: p.pantsColor,
        pantsShade: darken(p.pantsColor, 0.22),
        shoe: p.bootsColor,
        accent: p.accent,
    };
}

/**
 * Robot palette for a stored avatar: the shell is the outfit colour lightened, and
 * its greys are derived from it so a coloured chassis still reads as metal.
 */
export function robotPalette(p: V3Palette): SemPalette {
    const shell = lighten(p.outfit, 0.55);
    return {
        ...ROBOT_BASE,
        eye: p.eyeColor || ROBOT_BASE.eye,
        eyeHighlight: p.eyeHighlightColor || '#faf9fc',
        ink: p.outline,
        white: shell,
        shade: darken(shell, 0.35),
        metal: darken(shell, 0.45),
        dark: darken(shell, 0.59),
        blue: p.accent,
        // One editable accent swatch drives the robot's repeated warning lights too.
        red: p.accent,
        orange: p.accent,
    };
}
