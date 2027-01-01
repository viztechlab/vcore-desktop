import { useState } from 'react';
import type { AgentCheckout, MergeResult, BenchmarkResult, ProviderDto } from '../lib/api';
import { isCliAgentProvider } from '../lib/providerCatalog';

export interface Lab {
  models: Pick<ProviderDto, 'id' | 'name' | 'modelId' | 'providerType'>[];
  list: () => Promise<AgentCheckout[]>;
  merge: (ids: string[], digest?: string) => Promise<MergeResult>;
  benchmark: (ids: string[], prompt: string, expected: string) => Promise<BenchmarkResult[]>;
}
export function money(value?: number | null) {
  return value == null
    ? 'Cost unavailable'
    : value > 0 && value < 0.000001
      ? '<$0.000001'
      : '$' + value.toFixed(6);
}
const field =
  'min-w-0 w-full rounded-md border border-[var(--border-muted)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]';
const button =
  'rounded-md border border-[var(--border-muted)] px-2 py-1.5 hover:bg-[var(--bg)] disabled:opacity-50';
const hint = 'text-[var(--text-muted)]';
const summary = 'cursor-pointer font-medium';
const ratesFields = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
type Rate = { model: string } & Partial<Record<(typeof ratesFields)[number], number>>;
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id];
}

export function AgentLab({
  lab,
  section,
  local,
  settings,
  save,
  running,
  review,
}: {
  section: string;
  lab: Lab;
  local: boolean;
  settings: Record<string, unknown>;
  save: (patch: Record<string, unknown>) => Promise<void>;
  running: boolean;
  review: () => void;
}) {
  const [trees, setTrees] = useState<AgentCheckout[]>();
  const [ids, setIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<MergeResult>();
  const [models, setModels] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [expected, setExpected] = useState('');
  const [results, setResults] = useState<BenchmarkResult[]>([]);
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const direct = lab.models.filter((m) => m.providerType !== 'opencode_local' && !isCliAgentProvider(m.providerType));
  const selected = direct.filter((m) => models.includes(m.id)).map((m) => m.id);
  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setStatus('');
    try {
      await fn();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  function refresh() {
    void run('Loading checkouts', async () => {
      setPreview(undefined);
      setIds([]);
      setTrees(await lab.list());
    });
  }
  function merge(digest?: string) {
    void run(digest ? 'Applying changes' : 'Checking for conflicts', async () => {
      setPreview(undefined);
      const result = await lab.merge(ids, digest);
      setPreview(result);
      if (result.applied) {
        setTrees(trees?.filter((t) => !ids.includes(t.id)));
        setIds([]);
      }
    });
  }
  return (
    <>
      <div hidden={section !== 'Git'}>
        {local && (
          <details
            onToggle={(e) => {
              if (e.currentTarget.open && !trees && !busy) refresh();
            }}
          >
            <summary className={summary}>Review subagents</summary>
            <fieldset disabled={!!busy || running} className="my-2 min-w-0 space-y-2">
              <p className={hint}>
                Select up to 12 checkouts. Overlapping files require separate review. Applying leaves changes
                unstaged and keeps the checkouts.
              </p>
              {running && <p>Wait for the active run to finish.</p>}
              {trees?.length === 0 && <p>No pending checkouts.</p>}
              {trees?.map((t) => (
                <label key={t.id} className="block break-words">
                  <input
                    type="checkbox"
                    checked={ids.includes(t.id)}
                    disabled={ids.length >= 12 && !ids.includes(t.id)}
                    onChange={() => {
                      setPreview(undefined);
                      setIds(toggle(ids, t.id));
                    }}
                  />{' '}
                  {t.description}
                  <span className={'block break-all ' + hint}>
                    {t.base.slice(0, 8)} · {t.path}
                  </span>
                </label>
              ))}
              <div className="flex flex-wrap gap-1">
                <button className={button} onClick={refresh}>
                  Refresh list
                </button>
                <button className={button} disabled={!ids.length} onClick={() => merge()}>
                  Preview merge
                </button>
              </div>
              {preview && (
                <div className="space-y-2 break-all">
                  <p>
                    {preview.applied ? 'Applied' : 'Changed'} · {preview.files.join(', ')}
                  </p>
                  {preview.applied ? (
                    <button className={button} onClick={review}>
                      Open Git changes
                    </button>
                  ) : (
                    <>
                      <pre className="max-h-72 overflow-auto whitespace-pre rounded bg-[var(--bg)] p-2">
                        {preview.patch}
                      </pre>
                      {preview.digest && (
                        <button className={button} onClick={() => merge(preview.digest)}>
                          Apply reviewed changes
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </fieldset>
          </details>
        )}
      </div>
      <div hidden={section !== 'Lab'}>
        <details>
          <summary className={summary}>Model benchmark</summary>
          <fieldset className="my-2 min-w-0 space-y-2" disabled={!!busy} onChange={() => setResults([])}>
            <p className={hint}>
              Send this prompt to 2-4 enabled API models without chat history or tools. Each request may incur
              charges.
            </p>
            {direct.length < 2 && <p>Enable at least two API models in Settings.</p>}
            {direct.map((m) => (
              <label className="block break-all" key={m.id}>
                <input
                  type="checkbox"
                  checked={models.includes(m.id)}
                  disabled={selected.length >= 4 && !models.includes(m.id)}
                  onChange={() => setModels(toggle(models, m.id))}
                />{' '}
                {m.name} · {m.modelId}
              </label>
            ))}
            <textarea
              className={field}
              rows={3}
              placeholder="Benchmark prompt"
              aria-label="Benchmark prompt"
              maxLength={8000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <input
              className={field}
              placeholder="Expected text (optional, case-sensitive)"
              aria-label="Expected text"
              maxLength={512}
              value={expected}
              onChange={(e) => setExpected(e.target.value)}
            />
            <button
              className={button}
              disabled={selected.length < 2 || !prompt.trim()}
              onClick={() =>
                void run('Comparing models', async () => {
                  setResults([]);
                  setResults(await lab.benchmark(selected, prompt, expected));
                })
              }
            >
              Run benchmark
            </button>
          </fieldset>
          {results.map((r) => (
            <article className="my-2 break-words rounded-md bg-[var(--bg)] p-2" key={r.id}>
              <strong>
                {r.name} · {r.model}
              </strong>
              <p>
                {r.durationMs} ms · {money(r.usd)}
              </p>
              {r.usage && (
                <p>
                  {r.usage.inputTokens} in / {r.usage.outputTokens} out
                </p>
              )}
              {r.matched != null && <p>{r.matched ? 'Match' : 'No match'}</p>}
              <p className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">{r.error ?? r.answer}</p>
            </article>
          ))}
        </details>
      </div>
      <div hidden={section !== 'Overrides'}>
        <ModelRates models={lab.models} settings={settings} save={save} />
      </div>
      {(busy || status) && section !== 'Run' && section !== 'History' && (
        <p role="status" className="break-words">
          {busy || status}
        </p>
      )}
    </>
  );
}

export function ModelRates({
  models,
  settings,
  save,
}: {
  models: Lab['models'];
  settings: Record<string, unknown>;
  save: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const rates = (settings.modelRates ?? {}) as Record<string, Rate>;
  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setStatus('');
    try {
      await fn();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      <details>
        <summary className={summary}>Model rates</summary>
        <p className={hint}>
          USD per million tokens for future runs and benchmarks. Blank cache rates use the input rate. Clear all
          fields to remove a rate.
        </p>
        <form
          className="my-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void run('Saving rates', async () => {
              const next = { ...rates };
              for (const m of models) {
                const rate: Rate = { model: m.modelId };
                for (const k of ratesFields) {
                  const value = data.get(m.id + '-' + k);
                  if (value !== '' && value != null) rate[k] = Number(value);
                }
                if (Object.keys(rate).length === 1) delete next[m.id];
                else if (rate.input == null || rate.output == null)
                  throw new Error('Enter both input and output rates for ' + m.name + '.');
                else next[m.id] = rate;
              }
              if (Object.keys(next).length > 128) throw new Error('Save up to 128 rates.');
              await save({ modelRates: next });
              setStatus('Model rates saved.');
            });
          }}
        >
          {models.map((m) => (
            <fieldset key={m.id + m.modelId} disabled={!!busy} className="grid min-w-0 grid-cols-2 gap-1">
              <legend className="break-all font-medium">
                {m.name} · {m.modelId}
              </legend>
              {ratesFields.map((k, i) => (
                <label key={k}>
                  {['Input', 'Output', 'Cache read', 'Cache write'][i]}
                  <input
                    className={field}
                    type="number"
                    step="any"
                    min={0}
                    max={1000000}
                    name={m.id + '-' + k}
                    defaultValue={rates[m.id]?.model === m.modelId ? rates[m.id][k] : undefined}
                  />
                </label>
              ))}
            </fieldset>
          ))}
          <button className={button} disabled={!!busy || !models.length}>
            Save rates
          </button>
        </form>
      </details>
      {(busy || status) && <p role="status">{busy || status}</p>}
    </>
  );
}
