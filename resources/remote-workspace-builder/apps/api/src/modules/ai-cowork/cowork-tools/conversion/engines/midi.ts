/**
 * MIDI -> JSON.
 *
 * A .mid is a binary event list, so "convert" means "make it readable": the
 * parsed tracks with absolute and delta times, note names and channel numbers.
 * From there the normal data engine takes it anywhere (yaml, csv, xlsx).
 *
 * No SYNTHESIS on purpose: rendering a MIDI file to audio needs a soundfont and
 * a synth (30+ MB), which is exactly the kind of heavy runtime that belongs on a
 * server as an opt-in, not in the client bundle.
 */
import { registerConverter } from '../graph';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function noteName(noteNumber: number): string {
    const octave = Math.floor(noteNumber / 12) - 1;
    return `${NOTE_NAMES[noteNumber % 12]}${octave}`;
}

/** Keep the musical fields a reader cares about; drop the parser's internals. */
function summarizeEvent(event: any, index: number): Record<string, unknown> {
    const out: Record<string, unknown> = {
        index,
        deltaTime: event.deltaTime,
        absoluteTime: event.absoluteTime,
        type: event.type,
    };
    if (event.channel !== undefined) out.channel = event.channel + 1;
    if (event.noteNumber !== undefined) {
        out.note = noteName(event.noteNumber);
        out.noteNumber = event.noteNumber;
    }
    if (event.velocity !== undefined) out.velocity = event.velocity;
    if (event.programNumber !== undefined) out.program = event.programNumber;
    if (event.controllerType !== undefined) {
        out.controllerType = event.controllerType;
        out.value = event.value;
    }
    if (event.text !== undefined) out.text = event.text;
    if (event.key !== undefined) out.key = event.key;
    if (event.meta !== undefined) out.meta = event.meta;
    return out;
}

function parseMidi(input: Buffer): unknown {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lib: any = require('midi-file');
    const parse = typeof lib?.parseMidi === 'function' ? lib.parseMidi : lib?.default?.parseMidi;
    if (typeof parse !== 'function') {
        throw new Error('The MIDI parser is not installed on this machine (npm install -w apps/api midi-file).');
    }
    const midi = parse(input);
    const header = midi?.header ?? {};
    const tracks: any[] = Array.isArray(midi?.tracks) ? midi.tracks : [];
    return {
        format: header.format,
        tracks: header.numTracks ?? tracks.length,
        ticksPerBeat: header.ticksPerBeat ?? header.timeDivision,
        trackData: tracks.map((events: any[], trackIndex: number) => ({
            track: trackIndex + 1,
            name: String(events.find((e) => e.type === 'trackName')?.text ?? `Track ${trackIndex + 1}`),
            events: events
                .filter((e) => e.type !== 'endOfTrack')
                .map((e, eventIndex) => summarizeEvent(e, eventIndex + 1)),
        })),
    };
}

registerConverter({
    id: 'midi',
    from: ['mid'],
    to: ['json'],
    run: async (input) => Buffer.from(JSON.stringify(parseMidi(input), null, 2) + '\n', 'utf8'),
});

/** The inverse: rebuild a Standard MIDI File from either JSON shape. */
function writeMidiBuffer(value: any): Buffer {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lib: any = require('midi-file');
    const write = typeof lib?.writeMidi === 'function' ? lib.writeMidi : lib?.default?.writeMidi;
    if (typeof write !== 'function') {
        throw new Error('The MIDI writer is not installed on this machine (npm install -w apps/api midi-file).');
    }

    // Accept the native midi-file shape ({header, tracks: [[events]]}) as-is, and
    // rebuild it from OUR readable shape ({trackData: [{events}]}) so that
    // mid -> json -> mid is a round trip and not a dead end.
    const tracks: any[][] = Array.isArray(value?.tracks) && Array.isArray(value.tracks[0])
        ? value.tracks
        : (value?.trackData ?? []).map((track: any) => (track?.events ?? []).map(toMidiEvent));

    for (const track of tracks) {
        if (!track.some((e) => e?.type === 'endOfTrack')) track.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
    }
    const header = {
        format: value?.header?.format ?? (tracks.length > 1 ? 1 : 0),
        numTracks: tracks.length,
        ticksPerBeat: value?.header?.ticksPerBeat ?? value?.ticksPerBeat ?? 480,
    };
    return Buffer.from(write({ header, tracks }));
}

/** Our summarized event (channel 1-based, `note`, `program`) -> midi-file. */
function toMidiEvent(event: any): Record<string, unknown> {
    const out: Record<string, unknown> = {
        deltaTime: Number(event?.deltaTime) || 0,
        type: event?.type,
    };
    if (event?.channel !== undefined) out.channel = Math.max(0, Number(event.channel) - 1);
    if (event?.noteNumber !== undefined) out.noteNumber = event.noteNumber;
    if (event?.velocity !== undefined) out.velocity = event.velocity;
    if (event?.program !== undefined) out.programNumber = event.program;
    if (event?.programNumber !== undefined) out.programNumber = event.programNumber;
    if (event?.controllerType !== undefined) out.controllerType = event.controllerType;
    if (event?.value !== undefined) out.value = event.value;
    if (event?.text !== undefined) out.text = event.text;
    if (event?.key !== undefined) out.key = event.key;
    // midi-file needs `meta: true` to route a meta event through the right writer.
    if (event?.meta === true) out.meta = true;
    else if (String(event?.type ?? '').match(/^(trackName|endOfTrack|setTempo|timeSignature|keySignature|lyrics|marker|text|copyright|instrumentName)$/)) out.meta = true;
    return out;
}

registerConverter({
    id: 'midi',
    from: ['json'],
    to: ['mid'],
    run: async (input) => writeMidiBuffer(JSON.parse(input.toString('utf8'))),
});
