import { useState } from 'react';
import { changePerformance, releaseCaches, usePerformance, type Mode } from '../lib/performance-mode';
import { perfNative, isTauriDesktop } from '../lib/tauri';
import { Combobox } from './ui/Combobox';

export function PerformanceSettings() {
  const p = usePerformance();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof perfNative.report>>>(null);
  const [status, setStatus] = useState('');
  const mib = (n: number) => (n / 1048576).toFixed(1) + ' MiB';
  async function measure() {
    try {
      setRows(await perfNative.report());
      setStatus('Snapshot · ' + new Date().toLocaleTimeString());
    } catch {
      setStatus('Memory reporting requires a supported Windows runtime.');
    }
  }
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-dim)]">
        Performance
      </h3>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>Memory usage</strong>
          <Combobox
            value={p.mode}
            onChange={(mode) => changePerformance({ mode: mode as Mode })}
            options={[
              { value: 'Balanced', label: 'Balanced', sublabel: 'Reduce memory after 60 seconds away' },
              {
                value: 'Memory Saver',
                label: 'Memory Saver',
                sublabel: 'Reduce sooner and refresh badges less often',
              },
              {
                value: 'Performance',
                label: 'Performance',
                sublabel: 'Keep normal memory and refresh rates',
              },
            ]}
          />
        </div>
        {(
          [
            ['low', 'Reduce WebView memory when inactive'],
            ['animations', 'Pause hidden animations'],
            ['virtual', 'Virtualize long conversations'],
            ['polling', 'Adapt background badge updates'],
            ['previews', 'Release idle, clean previews'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex justify-between items-center gap-2">
            {label}
            <input
              type="checkbox"
              className="accent-[var(--accent)]"
              checked={p[key] && !(p.mode === 'Performance' && (key === 'low' || key === 'polling'))}
              disabled={p.mode === 'Performance' && (key === 'low' || key === 'polling')}
              onChange={(e) => changePerformance({ [key]: e.target.checked })}
            />
          </label>
        ))}
        <div className="pt-3 border-t border-[var(--border)] space-y-2">
          {rows && (
            <>
              <div className="flex justify-between font-medium">
                <span>Private working set {rows.some((r) => r.bytes === null) ? '(partial)' : ''}</span>
                {mib(rows.reduce((n, r) => n + (r.bytes || 0), 0))}
              </div>
              {rows.map((r) => (
                <div key={r.pid} className="flex justify-between text-[var(--text-muted)] tabular-nums">
                  <span>
                    {r.kind} · PID {r.pid}
                  </span>
                  {r.bytes === null ? 'Unavailable' : mib(r.bytes)}
                </div>
              ))}
              <p>
                Desktop and WebView2 processes reported by this runtime. Separate agents and task runners are
                excluded.
              </p>
            </>
          )}
          <div className="flex flex-wrap gap-3">
            {isTauriDesktop() && (
              <button className="hover:underline" onClick={measure}>
                Measure memory
              </button>
            )}
            <button
              className="hover:underline"
              onClick={() => {
                releaseCaches();
                setRows(null);
                setStatus('Display caches cleared. Active editors and media are preserved.');
              }}
            >
              Release unused caches
            </button>
          </div>
          <p aria-live="polite" className="text-[var(--text-muted)]">
            {status}
          </p>
        </div>
      </div>
    </section>
  );
}
