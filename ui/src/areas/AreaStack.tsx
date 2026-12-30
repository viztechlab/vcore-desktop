'use client';

import { ArrowDown, ArrowUp, Layers, Plus, Trash2 } from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';

type Choice = { id: string; name: string; capacity: number; sceneJson?: string };
export function isSingleArea(area: Choice) {
    try { return !area.sceneJson || !JSON.parse(area.sceneJson).upperFloors?.length; }
    catch { return false; }
}

export function AreaStack({ options, value, change }: {
    options: Choice[];
    value: string[];
    change: (ids: string[]) => void;
}) {
    const total = value.reduce((sum, id) => sum + (options.find(o => o.id === id)?.capacity ?? 0), 0);
    function swap(index: number, other: number) {
        const ids = value.slice();
        [ids[index], ids[other]] = [ids[other], ids[index]];
        change(ids);
    }
    const btn = 'inline-flex cursor-pointer items-center justify-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] p-1.5 text-xs text-[var(--text)] transition-colors hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-35';
    return <div className="grid min-w-0 gap-2.5">
        <div className="flex items-center justify-between text-xs font-semibold">
            <span className="flex items-center gap-1.5 text-[var(--text)]"><Layers size={14} /> {value.length} floors</span>
            <span className={`tabular-nums ${total > 100 ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`}>{total} / 100 seats</span>
        </div>
        <div className="grid gap-1.5">
            {(() => {
                const seen = new Map<string, number>();
                return value.map((id, i) => {
                    const count = (seen.get(id) ?? 0) + 1;
                    seen.set(id, count);
                    return <div key={`${id}::${count}`} className="flex items-center gap-1">
                        <span className="w-6 shrink-0 text-center font-mono text-[11px] font-semibold text-[var(--text-muted)]">{i + 1}F</span>
                        <Combobox
                            className="min-w-0 flex-1"
                            searchable
                            searchPlaceholder="Search areas..."
                            value={id}
                            ariaLabel={'Area for floor ' + (i + 1)}
                            placeholder="Choose an area"
                            options={[
                                { value: '', label: 'Choose an area' },
                                ...options.map(o => ({ value: o.id, label: `${o.name} (${o.capacity} seats)` })),
                            ]}
                            onChange={next => change(value.map((old, j) => j === i ? next : old))}
                        />
                        <button type="button" className={btn} disabled={!i} title="Move floor up" aria-label="Move floor up" onClick={() => swap(i, i - 1)}><ArrowUp size={12} /></button>
                        <button type="button" className={btn} disabled={i === value.length - 1} title="Move floor down" aria-label="Move floor down" onClick={() => swap(i, i + 1)}><ArrowDown size={12} /></button>
                        <button type="button" className={btn} disabled={value.length <= 2} title="Remove floor" aria-label="Remove floor" onClick={() => change(value.filter((_, j) => i !== j))}><Trash2 size={12} /></button>
                    </div>;
                });
            })()}
        </div>
        <button type="button" className={btn + ' py-1.5 font-medium'} disabled={value.length >= 10 || total >= 100} onClick={() => change([...value, ''])}><Plus size={13} /> Add floor</button>
        <p className="m-0 text-[11px] leading-relaxed text-[var(--text-muted)]">Each floor copies a saved single area. Later edits to the originals stay separate.</p>
    </div>;
}
