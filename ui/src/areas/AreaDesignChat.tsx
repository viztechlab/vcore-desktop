'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Grid3x3, ImagePlus, Sparkles, Undo2, X } from 'lucide-react';
import { vcoreApi, type ProviderDto } from '../lib/api';
import { design, undoDraft, preview, type DesignSession } from './design';
import { buildFloor, type FloorPlan } from './office-building';
import { drawZoneDebug } from './pixel-office-debug';
import { residentWalkMask } from './pixel-office-navigation';
import { findPath, renderScene, type SceneDescriptor } from './pixel-scene';
import { Combobox } from '../components/ui/Combobox';

type Preview = {
  revision: number;
  plan: FloorPlan;
  scene?: SceneDescriptor;
  issues?: string[];
  canUndo?: boolean;
};
type Props = {
  thread: DesignSession;
  base: SceneDescriptor;
  plan: FloorPlan;
  apply: (scene: SceneDescriptor) => void;
  close: () => void;
};

function previewFloor(base: SceneDescriptor, initial: FloorPlan, draft: Preview) {
  const next = draft.plan;
  if (next.blueprint) {
    const { seats: _count, ...studio } = next;
    const same = JSON.stringify(next.blueprint) === JSON.stringify(initial.blueprint);
    return { ...(same ? base : (draft.scene ?? base)), studio };
  }
  const rebuild =
    !base.designVersion ||
    (['seats', 'plan', 'terrace', 'mirror', 'openPlan', 'greenery'] as const).some(
      (key) => initial[key] !== next[key],
    );
  if (rebuild) return buildFloor(next);
  // Cosmetic edits retain painted desk anchors and the walk mask.
  const { seats: _seats, ...studio } = next;
  return { ...base, studio };
}

function checkAccess(scene: SceneDescriptor) {
  if (!scene.entrance) return 'Missing entrance. Choose a new floor plan.';
  const mask = residentWalkMask(scene);
  for (const [i, seat] of scene.agentSlots.entries()) {
    for (const [x, y] of [
      [seat.standX, seat.standY],
      [seat.deskX, seat.deskY],
    ]) {
      const end = findPath(mask, scene.entrance.x, scene.entrance.y, x, y).at(-1);
      if (end?.[0] !== x || end[1] !== y) return 'Desk ' + (i + 1) + ' is unreachable. Revise the layout.';
    }
  }
  return '';
}

const STARTER_PROMPTS = [
  'Design a rooftop garden office with solar panels',
  'Design a resort-style office with a swimming pool',
  'Keep this layout and add a Japanese tatami lounge',
  'Match my reference image',
  'Open studio for 8 desks with cafe & lounge',
];

function setThreadProvider(thread: Props['thread'], provider: string) {
  thread.provider = provider;
}

export default function AreaDesignChat({ thread, base, plan, apply, close }: Props) {
  const [draft, setDraft] = useState<Preview>(() => preview(thread));
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [frame, setFrame] = useState(0);
  const [showZones, setShowZones] = useState(false);

  const canvas = useRef<HTMLCanvasElement>(null);
  const [text, setText] = useState('');
  const [image, attach] = useState('');
  const [busy, working] = useState(false);
  const [activity, show] = useState('');
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [provider, select] = useState(thread.provider ?? '');
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void vcoreApi
      .listProviders()
      .then((all) => {
        const active = all.filter((p) => p.isActive);
        setProviders(active);
        select(thread.provider ?? active.find((p) => p.isDefault)?.id ?? active[0]?.id ?? '');
      })
      .catch((e) => setError(String(e)));
    return () => abort.current?.abort();
  }, [thread]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [busy, activity]);
  function reference(file?: File) {
    if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) return;
    const reader = new FileReader();
    reader.addEventListener('load', () => attach(String(reader.result)));
    reader.readAsDataURL(file);
  }
  async function send() {
    if (!text.trim() || busy || !provider) return;
    if (image && !providers.find((p) => p.id === provider)?.isVision) {
      setError('Choose a vision model to use this reference.');
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setThreadProvider(thread, provider);
    working(true);
    setError('');
    show('Planning');
    try {
      await design(
        thread,
        text.trim() + (image ? '\n![Reference](' + image + ')' : ''),
        controller.signal,
        (note) => {
          show(note);
          setDraft(preview(thread));
        },
      );
      if (!controller.signal.aborted) {
        setText('');
        attach('');
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e));
    } finally {
      working(false);
      show('');
    }
  }

  useEffect(() => {
    const timer = setInterval(() => setFrame((f) => (f + 1) % 4), 250);
    return () => clearInterval(timer);
  }, []);

  const scene = useMemo(() => previewFloor(base, plan, draft), [base, plan, draft]);
  const issueList = useMemo(() => {
    if (draft.issues?.length) return draft.issues;
    const accessIssue = checkAccess(scene);
    return accessIssue ? [accessIssue] : [];
  }, [draft, scene]);
  const issue = issueList[0] ?? '';

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    renderScene(ctx, scene, 0, 0, 2, frame);
    if (showZones) {
      const seats = scene.agentSlots.map((s) => ({ x: s.deskX, y: s.deskY, facing: s.facing }));
      const stands = scene.agentSlots.map((s) => ({ x: s.standX, y: s.standY }));
      const rests = scene.restZones.map((z) => ({
        x: z.x,
        y: z.y,
        facing: z.facing as 'up' | 'down' | 'left' | 'right' | undefined,
      }));
      const teamWork = (scene.teamWorkZones ?? []).map((z) => ({ x: z.x, y: z.y, facing: z.facing }));
      drawZoneDebug(ctx, scene, { zoom: 1, dpr: 1, panX: 0, panY: 0 }, seats, stands, rests, teamWork);
    }
  }, [scene, frame, showZones]);

  async function undo() {
    if (!draft.canUndo || undoing || busy) return;
    setUndoing(true);
    try {
      const next = undoDraft(thread);
      setDraft(next);
      setError('');
    } catch {
      setError('Could not undo the last edit.');
    } finally {
      setUndoing(false);
    }
  }

  async function accept() {
    setChecking(true);
    try {
      const latest = preview(thread);
      if (latest.revision !== draft.revision) {
        setDraft(latest);
        setError('The design changed. Review the new preview.');
        return;
      }
      apply(scene);
    } catch {
      setError('Could not confirm the latest revision.');
    } finally {
      setChecking(false);
    }
  }

  const hasPool = Boolean(scene.zones?.some((z) => z.surface === 'pool'));
  const restCount = scene.restZones.length;
  const teamCount = scene.teamWorkZones?.length ?? 0;

  return createPortal(
    <div
      className="wa-studio fixed inset-0 z-[10002] grid place-items-center bg-black/50 p-2 md:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Canvas design assistant"
    >
      <div className="flex h-[90dvh] w-full max-w-[1280px] flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
        <header className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-3">
          <Sparkles size={18} className="text-[var(--accent)]" />
          <strong className="text-sm">Canvas Studio / AI Assist</strong>
          <span className="ml-auto text-xs text-[var(--text-muted)]">Single area</span>
          <button
            onClick={close}
            aria-label="Close assistant"
            className="rounded-md p-1 hover:bg-[var(--surface-muted)]"
          >
            <X size={18} />
          </button>
        </header>
        <div className="grid min-h-0 flex-1 grid-rows-[42%_1fr] md:grid-cols-[42%_1fr] md:grid-rows-1">
          <aside className="flex min-h-0 flex-col gap-3 overflow-auto border-r border-[var(--line)] bg-[var(--surface-muted)] p-4">
            <div className="flex items-center justify-between gap-2 text-xs">
              <strong className="truncate">{draft.plan.name}</strong>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={undo}
                  disabled={!draft.canUndo || undoing || busy}
                  title="Undo last draft edit"
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--surface-muted)] disabled:opacity-40"
                >
                  <Undo2 size={12} /> Undo
                </button>
                <button
                  type="button"
                  onClick={() => setShowZones((v) => !v)}
                  aria-pressed={showZones}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--surface-muted)] aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--accent)]"
                >
                  <Grid3x3 size={12} /> Zones
                </button>
                <span className="text-[var(--text-muted)]">
                  {draft.revision ? 'Rev ' + draft.revision : 'Current'}
                </span>
              </div>
            </div>
            <canvas
              ref={canvas}
              width={scene.cols * 32}
              height={scene.rows * 32}
              className="max-h-[42vh] w-full shrink-0 rounded-lg bg-[var(--bg-code)] object-contain"
            />
            <div className="flex flex-wrap gap-1.5 text-[11px] capitalize">
              {[
                draft.plan.blueprint ? 'Free drawing' : draft.plan.plan,
                scene.cols + 'x' + scene.rows,
                scene.agentSlots.length + ' desks',
                restCount > 0 && restCount + ' rest',
                teamCount > 0 && teamCount + ' team',
                hasPool && 'Pool',
                draft.plan.theme,
                draft.plan.terrace && 'Terrace',
                draft.plan.openPlan && 'Open plan',
              ]
                .filter(Boolean)
                .map((label) => (
                  <span
                    key={String(label)}
                    className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5"
                  >
                    {label}
                  </span>
                ))}
            </div>
            <div role="status" className="flex items-start gap-2 text-xs">
              {error ? (
                <span className="flex items-center gap-1.5 text-[var(--warning)]">
                  <AlertTriangle size={14} className="shrink-0" /> {error}
                </span>
              ) : issueList.length ? (
                <div className="flex items-start gap-1.5 text-[var(--warning)]">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <div className="grid gap-0.5">
                    <strong>
                      {issueList.length} layout {issueList.length === 1 ? 'issue' : 'issues'}
                    </strong>
                    {issueList.slice(0, 2).map((msg) => (
                      <span key={msg}>{msg}</span>
                    ))}
                  </div>
                </div>
              ) : (
                <span className="flex items-center gap-1.5 text-[var(--success)]">
                  <Check size={15} className="shrink-0" /> Valid floor plan, all desks reachable
                </span>
              )}
            </div>
            <p className="m-0 flex gap-2 text-xs leading-relaxed text-[var(--text-muted)]">
              <ImagePlus size={16} className="shrink-0" /> Paste or attach a reference image in chat. Choose a
              vision-capable backend with image support.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_PROMPTS.map((promptText) => (
                <button
                  key={promptText}
                  className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-left text-xs hover:border-[var(--accent)]"
                  onClick={() => setText(promptText)}
                >
                  {promptText}
                </button>
              ))}
            </div>
            <button
              disabled={!draft.revision || !!issue || busy || checking}
              onClick={accept}
              className="wa-action-primary mt-auto rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-40"
            >
              Apply design
            </button>
            <small className="text-[11px] text-[var(--text-muted)]">
              Apply updates the editor draft. Save in Working Areas to publish.
            </small>
          </aside>
          <div className="min-h-0 min-w-0 flex flex-col gap-3 p-4 text-sm">
            <Combobox
              className="w-full"
              searchable
              searchPlaceholder="Search AI backends..."
              value={provider}
              disabled={busy || !providers.length}
              placeholder="Configure an AI backend in Settings"
              options={providers.map((p) => ({
                value: p.id,
                label: p.name,
                sublabel: p.modelId,
                badge: p.isVision ? 'vision' : undefined,
              }))}
              onChange={select}
            />
            <div className="min-h-0 flex-1 overflow-auto space-y-3">
              {!thread.messages.length && (
                <p className="text-[var(--text-muted)] mt-6">
                  Describe your ideal workspace. Include the number of desks, layout and atmosphere.
                </p>
              )}
              {(() => {
                const seen = new Map<string, number>();
                return thread.messages.map((m) => {
                  const sig = `${m.role}:${m.content.slice(0, 64)}:${m.content.length}`;
                  const count = (seen.get(sig) ?? 0) + 1;
                  seen.set(sig, count);
                  return (
                    <div
                      key={`${sig}:${count}`}
                      className={
                        'whitespace-pre-wrap break-words rounded-xl p-3 ' +
                        (m.role === 'user' ? 'ml-6 bg-[var(--accent-soft)]' : 'mr-6 bg-[var(--surface-muted)]')
                      }
                    >
                      {m.content.split('\n![Reference](')[0]}
                    </div>
                  );
                });
              })()}
              {busy && <div className="animate-pulse text-[var(--accent)]">{activity}...</div>}
              <div ref={bottom} />
            </div>
            {image && (
              <button onClick={() => attach('')} className="flex gap-2 items-center text-xs">
                <img alt="Reference" className="h-14 rounded" src={image} />
                Remove reference
              </button>
            )}
            <textarea
              disabled={busy}
              className="rounded-xl border bg-[var(--surface-muted)] p-3"
              rows={4}
              value={text}
              placeholder="Describe your design..."
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => reference(e.clipboardData.files[0])}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex justify-between items-center">
              <label className="cursor-pointer flex gap-2 items-center text-xs">
                <ImagePlus size={16} />
                Reference image
                <input
                  hidden
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    reference(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
              {busy ? (
                <button className="wa-btn" onClick={() => abort.current?.abort()}>
                  Stop
                </button>
              ) : (
                <button className="wa-btn wa-primary" disabled={!provider || !text.trim()} onClick={send}>
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
