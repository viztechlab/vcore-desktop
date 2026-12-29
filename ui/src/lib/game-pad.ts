/**
 * The room's gamepad reader - ONE mapping, used by the relay AND by the host.
 *
 * `Gamepad.buttons` follows the W3C "standard" layout (A, B, X, Y, bumpers,
 * triggers, Back, Start, sticks, D-pad) while libretro numbers its joypad ids
 * differently, so this table is the only translation in the whole path.
 *
 * A pad plugged into a GUEST's machine is captured by `useGameInput` and relayed
 * to the seat they hold; a pad plugged into the HOST's machine (or into a guest
 * who happens to run the core) is read here and applied to the same seat
 * locally. EmulatorJS can drive a pad too, but only after it is assigned per game
 * in its Control Settings menu - "plug it in and play" needs this path.
 */

/** W3C standard button index -> libretro joypad id. */
export const PAD_BUTTONS: Record<number, number> = {
    0: 0,   // A       -> B
    1: 8,   // B       -> A
    2: 1,   // X       -> Y
    3: 9,   // Y       -> X
    4: 10,  // LB      -> L
    5: 11,  // RB      -> R
    6: 12,  // LT      -> L2
    7: 13,  // RT      -> R2
    8: 2,   // Back    -> Select
    9: 3,   // Start   -> Start
    10: 14, // L3      -> L3
    11: 15, // R3      -> R3
    12: 4,  // D-pad up
    13: 5,  // D-pad down
    14: 6,  // D-pad left
    15: 7,  // D-pad right
};

/** A stick has to be pushed this far before it counts: drift would walk Mario. */
const AXIS_DEADZONE = 0.18;
/** 64 steps per axis, so a resting thumb does not ship 60 frames a second. */
const AXIS_STEP = 512;

export type PadFrame = { buttons: number; axes: number[] };

export const NO_PAD: PadFrame = { buttons: 0, axes: [0, 0, 0, 0] };

/** A pad the browser is willing to show us, as the picker lists it. */
export type PadInfo = { index: number; id: string; standard: boolean };

/**
 * Every connected pad, in `getGamepads()` order.
 *
 * Chrome hides a pad until a button has been pressed on it, so an empty list can
 * simply mean "press a button" - the room says exactly that instead of guessing.
 */
export function listGamePads(): Gamepad[] {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    return Array.from(pads).filter((pad): pad is Gamepad => !!pad?.connected);
}

export function listPads(): PadInfo[] {
    return listGamePads().map((pad) => ({ index: pad.index, id: pad.id, standard: pad.mapping === 'standard' }));
}

/**
 * Which pad a reader gets.
 *
 * An explicit choice wins. With NO choice ("Automatic") the pad somebody is
 * TOUCHING wins, then one that declares the W3C standard mapping, then the first
 * connected one. That order matters: a wheel or a flight stick sits earlier in
 * `getGamepads()` and, with plain "first connected", it silently took the seat -
 * which is exactly what makes an automatic seat look dead next to a manual pick
 * that works. The room's menus highlight this same pad, so the number on screen
 * and the pad in your hands cannot disagree.
 */
export function pickPad(connected: Gamepad[], preferredIndex: number | null = null): Gamepad | null {
    if (!connected.length) return null;
    if (preferredIndex !== null) {
        const chosen = connected.find((entry) => entry.index === preferredIndex);
        if (chosen) return chosen;
    }
    const touched = connected.find((pad) => pad.buttons.some((button) => !!button && (button.pressed || button.value > 0.5))
        || pad.axes.some((axis) => Math.abs(axis) > 0.35));
    return touched
        ?? connected.find((entry) => entry.mapping === 'standard')
        ?? connected[0];
}

function quantizeAxis(value: number): number {
    if (!Number.isFinite(value) || Math.abs(value) < AXIS_DEADZONE) return 0;
    const scaled = Math.max(-1, Math.min(1, value)) * 0x7fff;
    return Math.max(-0x7fff, Math.min(0x7fff, Math.round(scaled / AXIS_STEP) * AXIS_STEP));
}

/**
 * ONE connected pad, as a button mask plus four stick values.
 *
 * One port is one controller, so exactly one pad wins; a second pad on the same
 * machine would otherwise fight it for the same seat. The pad this browser
 * PICKED wins (`preferredIndex`, from the room's device picker), then one that
 * declares the W3C "standard" mapping, because `PAD_BUTTONS` is written against
 * it - a generic HID device (a wheel, a flight stick, a keyboard with a media
 * pad) often sits earlier in `getGamepads()` and would otherwise steal the seat
 * with indices that mean something else entirely.
 */
export function readPad(preferredIndex: number | null = null): PadFrame {
    const pad = pickPad(listGamePads(), preferredIndex);
    if (!pad) return NO_PAD;
    let buttons = 0;
    for (const [index, bit] of Object.entries(PAD_BUTTONS)) {
        const button = pad.buttons[Number(index)];
        const pressed = !!button && (typeof button === 'object' ? button.pressed || button.value > 0.5 : button > 0.5);
        if (pressed) buttons |= 1 << bit;
    }
    return {
        buttons,
        axes: [
            quantizeAxis(pad.axes[0] ?? 0),
            quantizeAxis(pad.axes[1] ?? 0),
            quantizeAxis(pad.axes[2] ?? 0),
            quantizeAxis(pad.axes[3] ?? 0),
        ],
    };
}

export function anyPadConnected(): boolean {
    return listPads().length > 0;
}

/** Friendly controller name matching Cowork web `gamePadLabel`. */
export function gamePadLabel(
    pad: { index: number; id: string },
    pads: { index: number; id: string }[],
): string {
    const base = pad.id.split('(')[0].replace(/\s+/g, ' ').trim() || 'Controller';
    const duplicates = pads.filter((entry) => entry.id === pad.id).length > 1;
    return duplicates ? `${base} [${pad.index + 1}]` : base;
}

/** True when any button is pressed or stick is deflected on a gamepad. */
export function padIsActive(index: number): boolean {
    const pad = listGamePads().find((p) => p.index === index);
    if (!pad) return false;
    return (
        pad.buttons.some((b) => !!b && (typeof b === 'object' ? b.pressed || b.value > 0.5 : b > 0.5)) ||
        pad.axes.some((a) => Math.abs(a) > 0.35)
    );
}

/** Do two pad frames say the same thing? Stops the poll loop from re-sending. */
export function samePad(a: PadFrame, b: PadFrame): boolean {
    return a.buttons === b.buttons && a.axes.every((value, index) => value === b.axes[index]);
}
