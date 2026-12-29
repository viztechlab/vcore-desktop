/**
 * v3 avatar painter entry point.
 *
 * The art lives in `human.ts` / `robot.ts` (base sprites), `motion.ts` (four-direction
 * walk cycle) and `poses.ts` (sit, work, carry, gestures, face states), all derived
 * from the approved prototype and its generated pose references. This module only
 * adapts the app's frame spec and stored palette onto that code.
 */

import type { Pixel } from './pixel';
import { humanPalette, robotPalette, type V3Palette } from './palette';
import { walk, mirror, NEUTRAL_PHASE, type Family, type WalkDirection } from './motion';
import { applyFace, applyPose, type PoseId } from './poses';
import { applyEquipment } from './equipment';
import { applyParts } from './parts';
import { closeRasterGaps } from './coverage';
import type { AvatarPalette } from '../pixel-avatar';

/** The frame fields the v3 painter reads. A superset (FrameSpec) is fine. */
export interface V3FrameSpec {
    direction: 'front' | 'back' | 'left' | 'right';
    legPhase: number;
    headOffset: number;
    bodyLean?: number;
    eyeOpen?: boolean;
    mouthState?: 'normal' | 'open' | 'happy' | 'sleeping';
    dizzy?: boolean;
    desat?: boolean;
}

export interface V3PaletteInput extends V3Palette {
    /** Legacy field, used when `bodyFamily` is absent. */
    gender?: 'male' | 'female';
}

/** Animations that own a real four-phase stride. */
const STRIDE = /walk|rushing|carry/;

/** Animations that need a body pose rather than the neutral stance. */
const POSES: Record<string, PoseId> = {
    sit: 'sit',
    sleeping: 'sleeping',
    working: 'working',
    operate: 'operate',
    carry: 'carry',
    wave: 'wave',
    celebrate: 'celebrate',
    alert: 'alert',
    thinking: 'thinking',
    point: 'point',
};

const DIRECTIONS: Record<string, 'front' | 'back' | 'left' | 'right'> = {
    carry_down: 'front',
    carry_up: 'back',
    carry_left: 'left',
    carry_right: 'right',
};

function poseFor(anim: string): PoseId | undefined {
    const key = anim.startsWith('carry') ? 'carry' : anim.split('_')[0];
    return POSES[key];
}

/**
 * Draw one frame.
 *
 * `anim` and `frame` select the stride phase: the approved cycle has four distinct
 * poses, while FrameSpec only stores three `legPhase` values (the two passing poses
 * collide there), so the cycle is driven by the frame index for stride animations and
 * by the neutral phase everywhere else.
 */
export function composeV3(
    spec: V3FrameSpec,
    pal: V3PaletteInput,
    anim: string,
    frame: number,
): Pixel {
    const fullPalette = pal as AvatarPalette;
    const family: Family = fullPalette.bodyFamily ?? fullPalette.gender ?? 'male';
    let direction: WalkDirection;
    if (DIRECTIONS[anim]) direction = DIRECTIONS[anim] === 'front' ? 'down' : DIRECTIONS[anim] === 'back' ? 'up' : DIRECTIONS[anim];
    else if (spec.direction === 'front') direction = 'down';
    else if (spec.direction === 'back') direction = 'up';
    else direction = spec.direction;

    const stride = STRIDE.test(anim);
    const airborne = anim.startsWith('jump_') && frame >= 2 && frame <= 4;
    const phase = stride ? Math.abs(frame) % 4 : airborne ? 0 : NEUTRAL_PHASE;
    // The approved walk bobs the whole body on the passing frames, and the stored
    // spec carries exactly the same value there. Sitting and sleeping reuse it as a
    // settle: the seated legs are drawn after the shift, so the feet stay planted.
    const bob = spec.headOffset;
    const pose = poseFor(anim);
    const view: 'front' | 'back' | 'side' = direction === 'up' ? 'back' : direction === 'left' || direction === 'right' ? 'side' : 'front';

    // Side poses are drawn facing right and mirrored at the end, so the left view
    // costs no extra art (same rule the prototype uses for the walk cycle).
    const equipment = fullPalette;
    const mirrorView = view === 'side' && direction === 'left' && (pose === 'sit' || pose === 'point' || pose === 'carry');
    const buildDir: WalkDirection = mirrorView ? 'right' : direction;

    const sem = family === 'robot' ? robotPalette(pal) : humanPalette(pal);
    const symmetricBody = family !== 'robot' && equipment.v3Parts?.version === 1;
    const p = walk(family, buildDir, phase, sem, bob, symmetricBody);
    if (family !== 'robot' && equipment.v3Parts?.version === 1 && view === 'front') {
        // The approved head carries an internal jaw-shadow stroke. Custom heads
        // omit it; keep the same flat lower face when Default hair is selected.
        // Normalize before lean/poses so the edit follows the head displacement
        // and never recolors a hand, beard or equipment overlay afterward.
        for (let y = 33 + bob; y <= 36 + bob; y++) {
            for (let x = 23; x <= 40; x++) {
                const i = y * 64 + x;
                if (p.cells[i] === 'skinShade') p.cells[i] = 'skin';
            }
        }
    }
    // Off-balance states (error, rushing) sway sideways instead of bobbing.
    const lean = stride ? 0 : Math.sign(spec.bodyLean ?? 0);
    if (lean) p.shift(lean, 0);
    const face = {
        eyeOpen: direction === 'up' ? true : spec.eyeOpen,
        mouth: direction === 'up' ? undefined : spec.mouthState,
        dizzy: direction === 'up' ? false : spec.dizzy,
        desat: spec.desat,
    };
    if (pose) {
        applyPose(p, family, sem, pose, frame, view, face);
    } else if (spec.eyeOpen === false || spec.dizzy || spec.desat || spec.mouthState !== 'normal') {
        applyFace(p, family, sem, face, view);
    }
    // Keep each v3 body family on its authored reference artwork for Default parts.
    // Only humans opt into the corresponding equipment renderer after a selection.
    const customizedHuman = family !== 'robot' && equipment.v3Parts?.version === 1 && (
        equipment.hairStyle !== 'default' || equipment.outfitTop !== 'default' ||
        equipment.pants !== 'default' || equipment.boots !== 'default' || equipment.belt === 'belt' ||
        equipment.hairAccessory !== 'none' || equipment.faceAccessory !== 'none' ||
        !!equipment.headwear && equipment.headwear !== 'none' || !!equipment.facialHair && equipment.facialHair !== 'none' ||
        !!equipment.gloves && equipment.gloves !== 'none' || !!equipment.scarf && equipment.scarf !== 'none' ||
        !!equipment.badge && equipment.badge !== 'none'
    );
    if (customizedHuman) {
        // A female skirt hides the leg articulation. Build a matching trouser
        // guide through the same motion/pose path, not inferred from skirt pixels.
        let trouserGuide: Pixel | undefined;
        if (family === 'female' && equipment.pants !== 'default' && equipment.pants !== 'skirt') {
            trouserGuide = walk('male', buildDir, phase, sem, bob, symmetricBody);
            if (lean) trouserGuide.shift(lean, 0);
            if (pose) applyPose(trouserGuide, 'male', sem, pose, frame, view, face);
            if (equipment.pants === 'shorts') {
                // Exposed shins keep the female family's authored articulation.
                // Only the covered hip/thigh needs a trouser guide. Copy after
                // posing so a lifted foot or carry stride stays in phase.
                for (let y = 55; y < 64; y++) {
                    for (let x = 0; x < 64; x++) {
                        const i = y * 64 + x;
                        const c = p.cells[i];
                        trouserGuide.cells[i] = c;
                    }
                }
            }
        }
        // The authored female bob occludes the neck/shoulder. Short custom hair
        // needs the same posed anatomy underneath, not transparent hair holes.
        const profileGuide = family === 'female' && view === 'side' && equipment.hairStyle !== 'default'
            ? trouserGuide ?? walk('male', buildDir, phase, sem, bob, symmetricBody) : undefined;
        if (profileGuide && profileGuide !== trouserGuide) {
            if (lean) profileGuide.shift(lean, 0);
            if (pose) applyPose(profileGuide, 'male', sem, pose, frame, view, face);
        }
        applyParts(p, equipment, view, false, bob, buildDir === 'left', trouserGuide, profileGuide);
        applyEquipment(p, equipment, view, { bob, lean, left: buildDir === 'left' });
    }
    // Coverage belongs to the final human frame, not a selected part. Run after
    // Default restoration AND equipment, even when all four parts are Default.
    // Legacy v3, v2 and robot artwork stay on their existing render paths.
    if (family !== 'robot' && equipment.v3Parts?.version === 1) closeRasterGaps(p);
    return mirrorView ? mirror(p) : p;
}
