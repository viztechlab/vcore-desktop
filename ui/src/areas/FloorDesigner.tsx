'use client';

import { useState } from 'react';
import AreaDesignChat from './AreaDesignChat';
import { Layers, Sparkles } from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';

import { useToast } from './StudioContext';
import { buildFloor, standardPlan, themes, type FloorPlan } from './office-building';
import {createDraft, type DesignSession} from './design';
import type { SceneDescriptor } from './pixel-scene';


const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-muted)] disabled:opacity-50';

export function FloorDesigner({ floors, index, replace }: {
    floors: SceneDescriptor[];
    index: number;
    replace: (next: SceneDescriptor[], active: number, reset?: boolean) => void;
}) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [session, setSession] = useState<{ thread: DesignSession; base: SceneDescriptor; plan: FloorPlan; applied?: SceneDescriptor } | null>(null);
    const toast = useToast();
    const floor = floors[index];
    const count = floors.reduce((n, f) => n + f.agentSlots.length, 0);
    const seats = floor.agentSlots.length;
    const defaults = standardPlan(index, seats);
    const plan = floor.studio ?? { name: defaults.name, theme: 'harbor', mirror: false, terrace: false, openPlan: false };
    function update(next: SceneDescriptor) {
        replace(floors.map((f, i) => i === index ? next : f), index);
    }
    async function start() {
        if (busy) return;
        if (session && (session.base === floor || session.applied === floor)) {
            setOpen(true);
            return;
        }
        setBusy(true);
        try {
            const base: FloorPlan = { ...defaults, ...plan, seats, plan: floor.studio?.blueprint ? 'free' : seats < 3 ? 'classic' : plan.plan ?? 'classic' };
            const thread = createDraft(base);
            setSession({ thread, base: floor, plan: base });
            setOpen(true);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not open the design assistant.');
        } finally { setBusy(false); }
    }
    return <div className="grid min-w-0 gap-3.5">
        <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                <Layers size={14} /> {count} {count === 1 ? 'seat' : 'seats'}
            </span>
            <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent)] transition-colors hover:border-[var(--accent)] disabled:opacity-50"
                onClick={start}
                disabled={busy || (seats > 10 && !floor.studio?.blueprint)}
                title={seats > 10 && !floor.studio?.blueprint ? 'Canvas generation supports up to 10 desks.' : 'Design with chat or an image reference'}
            >
                <Sparkles size={13} /> {busy ? 'Opening...' : 'AI Assist'}
            </button>
        </div>
        {open && session && (session.base === floor || session.applied === floor) && <AreaDesignChat {...session}
            close={() => setOpen(false)} apply={next => {
                setOpen(false);
                setSession({ ...session, applied: next });
                replace([next], 0, true);
            }} />}

        <div className="grid gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">Lighting theme</span>
            <div className="grid grid-cols-2 gap-1.5">
                {themes.map(theme => {
                    const activeTheme = theme === (floor.studio?.theme ?? 'harbor');
                    return (
                        <button
                            key={theme}
                            type="button"
                            aria-pressed={activeTheme}
                            className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs capitalize transition-colors ${activeTheme
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text)]'
                                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'}`}
                            onClick={() => update({ ...floor, studio: { ...plan, theme } })}
                        >
                            <span
                                className="size-2.5 shrink-0 rounded-full ring-1 ring-black/15"
                                style={{ background: { harbor: '#5787aa', grove: '#70a789', dusk: '#b16583', midnight: '#32365e' }[theme] }}
                            />
                            {theme}
                        </button>
                    );
                })}
            </div>
        </div>

        {floor.studio?.blueprint ? (
            <div className="grid gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <strong className="font-semibold text-[var(--text)]">Free drawing</strong>
                    <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                        {floor.cols} x {floor.rows} · {(floor.zones?.length ?? 0) > 0 ? `${floor.zones!.length} zones` : `${seats} desks`}
                    </span>
                </div>
                <label className="grid gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <span>Flooring finish</span>
                    <Combobox
                        className="w-full"
                        value={plan.finish ?? 'mixed'}
                        options={[
                            { value: 'mixed', label: 'Mixed (oak + slate)' },
                            { value: 'oak', label: 'Warm oak' },
                            { value: 'carpet', label: 'Studio carpet' },
                        ]}
                        onChange={value => update({ ...floor, studio: { ...plan, finish: value as 'mixed' | 'oak' | 'carpet' } })}
                    />
                </label>
                <p className="m-0 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    Use AI Assist to revise walls, doors, zones, or furniture. Zone brushes remain available on the preview.
                </p>
                <button type="button" className={button + ' justify-self-start'}
                    onClick={() => update(buildFloor(standardPlan(index, Math.min(10, Math.max(1, seats)))))}>
                    Reset to preset
                </button>
            </div>
        ) : (
            <div className="grid gap-2.5">
                <label className="grid gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <span>Floor plan</span>
                    <Combobox
                        className="w-full"
                        value={plan.plan ?? 'classic'}
                        disabled={seats > 10}
                        options={[
                            { value: 'classic', label: 'Classic / private offices' },
                            { value: 'atrium', label: 'Atrium / twin studios', disabled: seats < 3 },
                            { value: 'resort', label: 'Resort / poolside villa' },
                            { value: 'rooftop', label: 'Rooftop / sky garden' },
                            { value: 'zen', label: 'Japanese / zen studio' },
                            { value: 'loft', label: 'Creative / cafe loft' },
                        ]}
                        onChange={value => {
                            const nextPlan = value as 'classic' | 'atrium' | 'resort' | 'rooftop' | 'zen' | 'loft';
                            update(buildFloor({ ...plan, seats, plan: nextPlan }));
                        }}
                    />
                </label>
                <label className="grid gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <span>Desks in this area</span>
                    <Combobox
                        className="w-full"
                        value={String(seats)}
                        options={[
                            ...(seats > 10 ? [{ value: String(seats), label: `${seats} painted` }] : []),
                            ...Array.from({ length: Math.min(10, 100 - count + seats) }, (_, i) => ({
                                value: String(i + 1),
                                label: String(i + 1),
                            })),
                        ]}
                        onChange={value => update(buildFloor({ ...plan, seats: Number(value) }))}
                    />
                </label>
                <p className="m-0 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    Switching plan or desk count rebuilds this floor. Use AI Assist for custom layouts.
                </p>
            </div>
        )}
    </div>;
}
