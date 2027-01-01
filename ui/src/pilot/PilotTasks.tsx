import { useCommittedRef } from '../lib/use-committed-ref';
import { useEffect, useRef, useState } from 'react';
import { Combobox } from '../components/ui/Combobox';
import { Switch } from '../components/ui/Switch';
import { pilotSystem, pilotWindows, type PilotStateDto } from '../lib/pilot-api';

type Target = {
  id: string; title: string; helper: boolean; topic?: string; revision: string;
  project?: string; workspace?: string; settings: Record<string, string>; lastMessageAt?: string;
};
type Catalog = { owner: string; targets: Target[]; last?: string };
type Proposal = { epoch: number; original?: string; prompt: string; target: string; kind: 'thread' | 'helper' };
type Task = { id: string; thread: string; title: string; answer?: string; created: string; status: string };
const terminal = (t: Task) => ['failed', 'completed', 'cancelled', 'interrupted'].includes(t.status);
const norm = (s?: string) => s?.trim().replace(/\s+/g, ' ').toLowerCase();
const contextKey = (owner: string) => 'vcore.pilot.context.' + owner;
const visible = (owner: string) => localStorage.getItem('vcore.pilot.visible.' + owner);
const button = 'px-2 py-1 rounded-md border border-[var(--border)] hover:bg-[var(--bg-hover)] disabled:opacity-40';
const primary = { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' };
const options = (targets: Target[]) => targets.map(t => ({
  value: t.id, label: t.title || 'Untitled', badge: t.helper ? 'Pilot' : undefined,
  sublabel: [t.project, t.settings.assistantCode, t.lastMessageAt && new Date(t.lastMessageAt).toLocaleString(), t.id.slice(-6)].filter(Boolean).join(' · '),
}));

export function chooseTarget(c: Catalog, p: Proposal, context: string, current: string | null) {
  if (p.kind === 'thread' && p.target) {
    const exact = c.targets.filter(t => norm(t.title) === norm(p.target) || t.id === p.target);
    return exact.length === 1 ? exact[0].id : '';
  }
  if (context) {
    const id = context === 'follow' ? current : context;
    return c.targets.find(t => t.id === id)?.id ?? '';
  }
  if (p.kind === 'thread') return c.targets.find(t => t.id === current)?.id ?? '';
  if (norm(p.target) === 'continue') return c.last || '';
  const existing = c.targets.find(t => t.helper && norm(t.topic) === norm(p.target || 'General'));
  return existing?.id ?? 'helper';
}

type Turn = { at: number; request: string; reply: string };
function historyFor(key: string): Turn[] {
  try { return JSON.parse(localStorage.getItem(key) || '[]') as Turn[]; }
  catch { return []; }
}

export type PilotTaskActivity = {
  activeCount: number;
  activeTitle?: string;
  activeThread?: string;
  completed?: { id: string; thread: string; title: string; status: string };
  dismissCompleted: () => void;
  signal: string;
};

// Keep monitoring independent of the task drawer. Never send task results into
// the desktop model or speak private content while another app is active.
export function usePilotTaskActivity(
  enabled: boolean,
  state: PilotStateDto | null,
  announce: (text: string) => void,
): PilotTaskActivity {
  const [activeCount, setActiveCount] = useState(0);
  const [activeTitle, setActiveTitle] = useState<string | undefined>(undefined);
  const [activeThread, setActiveThread] = useState<string | undefined>(undefined);
  const [completed, setCompleted] = useState<{ id: string; thread: string; title: string; status: string } | undefined>(undefined);
  const [signal, setSignal] = useState('');
  const owner = useRef('');
  const voice = useCommittedRef(announce);
  const lastTurn = useRef(-1);
  const [prevEnabled, setPrevEnabled] = useState(enabled);
  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled);
    if (!enabled) {
      setActiveCount(0);
      setActiveTitle(undefined);
      setActiveThread(undefined);
      setCompleted(undefined);
      setSignal('');
    }
  }
  useEffect(() => {
    if (!enabled) {
      owner.current = '';
      return;
    }
    let disposed = false;
    let timer = 0;
    let generation = 0;
    let active = new Set<string>();
    const sync = async (event?: Event) => {
      const seq = ++generation;
      clearTimeout(timer);
      const added = (event as CustomEvent<string> | undefined)?.detail;
      if (added) {
        active.add(added);
        setCompleted(undefined);
      }
      try {
        const snapshot = await pilotSystem<{ owner: string; items: Task[] }>({ op: 'activity' });
        if (disposed || seq !== generation) return;
        if (owner.current && owner.current !== snapshot.owner) active.clear();
        owner.current = snapshot.owner;
        const done = snapshot.items.filter(t => active.has(t.id) && terminal(t));
        const running = snapshot.items.filter(t => !terminal(t));
        active = new Set(running.map(t => t.id));
        const message = done.length > 1 ? 'VCORE tasks finished.' : done.length ? 'VCORE task ' + done[0].status + '.' : '';
        if (message && localStorage.getItem(contextKey(snapshot.owner) + '.notify') === '1') voice.current(message);
        setActiveCount(running.length);
        setActiveTitle(running[0]?.title);
        setActiveThread(running[0]?.thread);
        if (done.length > 0) {
          const top = done[0];
          setCompleted({ id: top.id, thread: top.thread, title: top.title || 'VCORE task', status: top.status });
        }
        setSignal(running.length ? running.length + ' active' : message);
      } catch {
        if (!disposed) {
          owner.current = '';
          setActiveCount(0);
          setActiveTitle(undefined);
          setActiveThread(undefined);
          setSignal('');
        }
      }
      if (!disposed && seq === generation && active.size) timer = window.setTimeout(sync, 2100);
    };
    const reset = (e: StorageEvent) => {
      if (!e.key || e.key === 'vcore.accessToken') { active.clear(); owner.current = ''; setCompleted(undefined); void sync(); }
    };
    void sync();
    window.addEventListener('pilot-job-submitted', sync);
    window.addEventListener('storage', reset);
    return () => {
      disposed = true; clearTimeout(timer);
      window.removeEventListener('pilot-job-submitted', sync);
      window.removeEventListener('storage', reset);
    };
  }, [voice, enabled]);
  useEffect(() => {
    if (!enabled || !owner.current || !state?.lastRequest || state.liveActive ||
        state.status !== 'reply' || !state.replyText || state.epoch === lastTurn.current) return;
    lastTurn.current = state.epoch;
    const key = contextKey(owner.current) + '.history';
    if (localStorage.getItem(key + '.enabled') !== '1') return;
    const entry = { at: Date.now(), request: state.lastRequest.slice(0, 1500), reply: state.replyText.slice(0, 3000) };
    try { localStorage.setItem(key, JSON.stringify([entry, ...historyFor(key)].slice(0, 40))); } catch { /* best effort */ }
  }, [enabled, state]);
  return {
    activeCount,
    activeTitle,
    activeThread,
    completed,
    dismissCompleted: () => setCompleted(undefined),
    signal,
  };
}

export function PilotTasks({ review, draft, epoch, onClose, onSent }: {
  review: number; draft: string; epoch?: number; onClose: () => void;
  onSent: () => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>({ owner: '', targets: [] });
  const [tasks, setTasks] = useState<Task[]>([]);
  const [context, setContext] = useState('');
  const [selected, setSelected] = useState('');
  const [prompt, setPrompt] = useState('');
  const [topic, setTopic] = useState('General');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [image, setImage] = useState('');
  const [check, setCheck] = useState<{ id: string; title: string; prompt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notify, setNotify] = useState(false);
  const request = useRef(crypto.randomUUID());
  const pending = useRef(false);
  const followed = useRef<string | null>(null);
  const previous = useRef<Task[]>([]);
  const [history, setHistory] = useState<Turn[]>([]);
  const [remember, setRemember] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const historyKey = contextKey(catalog.owner) + '.history';
  const renew = () => { request.current = crypto.randomUUID(); };
  const helper = selected === 'helper';
  const target = helper
    ? catalog.targets.find(t => t.helper && norm(t.topic) === norm(topic))
    : catalog.targets.find(t => t.id === selected);
  const clear = () => { setImage(''); setProposal(null); setError(''); renew(); };
  const refresh = async () => {
    const items = await pilotSystem<Task[]>({ op: 'tasks' });

    previous.current = items;
    setTasks(items);
  };

  useEffect(() => {
    let disposed = false;
    const init = async () => {
      const c = await pilotSystem<Catalog>({ op: 'targets' });
      if (disposed) return;
      const incoming = await pilotSystem<typeof check>({ op: 'check' });
      if (disposed) return;
      setImage('');
      setCheck(incoming);
      if (incoming) return;
      const mode = localStorage.getItem(contextKey(c.owner)) || '';
      setCatalog(c);
      setContext(mode);
      const key = contextKey(c.owner) + '.history';
      setRemember(localStorage.getItem(key + '.enabled') === '1');
      setHistory(historyFor(key));
      setNotify(localStorage.getItem(contextKey(c.owner) + '.notify') === '1');
      const p = review ? await pilotSystem<Proposal | null>({ op: 'proposal' }) : null;
      if (disposed) return;
      const resolved: Proposal | null = p ?? (draft.trim() ? { kind: 'helper', target: 'General', prompt: draft, epoch: -1 } : null);
      if (resolved) {
        followed.current = visible(c.owner);
        setSelected(chooseTarget(c, resolved, mode, followed.current));
        setProposal(resolved);
        setTopic(resolved.kind === 'helper' && norm(resolved.target) !== 'continue' && resolved.target || 'General');
        setPrompt(resolved.prompt);
        setError('');
        renew();
      }
    };
    void init().catch(e => setError(String(e)));
    return () => { disposed = true; };
  }, [review, draft]);

  const onCloseRef = useCommittedRef(onClose);
  const refreshRef = useCommittedRef(refresh);
  useEffect(() => {
    if (!catalog.owner) return;
    const accountChanged = (event: StorageEvent) => {
      if (!event.key || event.key === 'vcore.accessToken') onCloseRef.current();
    };
    window.addEventListener('storage', accountChanged);
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      try { await refreshRef.current(); } catch (e) { if (!stopped) setError(String(e)); }
      if (!stopped) timer = window.setTimeout(tick, previous.current.some(t => !terminal(t)) ? 1800 : 12000);
    };
    void tick();
    return () => {
      window.removeEventListener('storage', accountChanged);
      stopped = true; clearTimeout(timer);
    };
  }, [catalog.owner, notify, onCloseRef, refreshRef]);

  const send = async () => {
    if (!proposal || pending.current) return;
    if (context === 'follow' && visible(catalog.owner) !== followed.current) {
      setError('Active thread changed. Choose the target again.');
      setSelected('');
      followed.current = visible(catalog.owner);
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const receipt = await pilotSystem<{ id: string }>({ op: 'submit', epoch: proposal.epoch < 0 ? undefined : proposal.epoch, owner: catalog.owner, request: request.current, prompt, image,
        topic: helper ? topic : '', thread: target?.id || '', revision: target?.revision || '' });
      window.dispatchEvent(new CustomEvent('pilot-job-submitted', { detail: receipt.id }));
      clear();
      onSent();
      await refresh();
      setCatalog(await pilotSystem<Catalog>({ op: 'targets' }));
    } catch (e) { setError(String(e)); } finally { pending.current = false; setBusy(false); }
  };
  const capture = <div className="space-y-1">
    <button className={button} disabled={busy} onClick={() => {
      if (image) { setImage(''); renew(); return; }
      setBusy(true);
      void pilotSystem<string>({ op: 'preview' }).then(url => { setImage(url); renew(); })
        .catch(e => setError(String(e))).finally(() => setBusy(false));
    }}>{image ? 'Remove screenshot' : 'Preview shared screen'}</button>
    {image && <>
      <img src={image} alt="Screen preview" className="max-h-40 w-full object-contain" />
      <p className="text-amber-500">{check ? 'Share this frame with Pilot vision and return observations to Chat.' : 'This image will be saved in the target conversation when you send.'}</p>
    </>}
  </div>;
  const answer = async (allow: boolean, captured?: string) => {
    if (!check || busy) return;
    setBusy(true);
    try {
      await pilotSystem({ op: 'answer', id: check.id, image: allow ? (captured ?? image) : '' });
      setCheck(null);
      setImage('');
      onClose();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!check) return;
    const onVoice = (ev: Event) => {
      const raw = String((ev as CustomEvent<string>).detail || '').trim().toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
      if (!raw || busy) return;
      const yes = ['yes', 'yeah', 'ok', 'okay', 'oke', 'ya', 'iya', 'share', 'bagikan', 'allow', 'izinkan', 'kirim', 'send', 'lanjut', 'gas', 'confirm', 'approve'];
      const no = ['no', 'nope', 'decline', 'deny', 'cancel', 'tolak', 'batal', 'jangan', 'tidak', 'stop', 'close', 'tutup'];
      if (yes.includes(raw)) {
        setBusy(true);
        const submitCheck = image
          ? pilotSystem({ op: 'answer', id: check.id, image })
          : pilotSystem<string>({ op: 'preview' }).then((url) =>
              pilotSystem({ op: 'answer', id: check.id, image: url }),
            );
        void submitCheck
          .then(() => { setCheck(null); setImage(''); onClose(); })
          .catch((e) => setError(String(e)))
          .finally(() => setBusy(false));
      } else if (no.includes(raw)) {
        setBusy(true);
        void pilotSystem({ op: 'answer', id: check.id, image: '' })
          .then(() => { setCheck(null); setImage(''); onClose(); })
          .catch((e) => setError(String(e)))
          .finally(() => setBusy(false));
      }
    };
    window.addEventListener('pilot-voice-transcript', onVoice);
    return () => window.removeEventListener('pilot-voice-transcript', onVoice);
  }, [check, busy, image, onClose]);
  useEffect(() => {
    if (!proposal) return;
    if (pilotWindows.isNativeAvailable()) void pilotWindows.focusBar();
    const t = window.setTimeout(() => {
      const el = promptRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 50);
    return () => window.clearTimeout(t);
  }, [proposal]);

  const stale = proposal && proposal.epoch >= 0 && epoch !== undefined && epoch > proposal.epoch;
  const canSend = Boolean(proposal && !busy && !stale && prompt.trim() && (target || (helper && topic.trim())));
  return <section
    onKeyDown={(e) => {
      if (!proposal || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        clear();
        if (review) onClose();
      }
    }}
    className="border-t border-[var(--border)] p-3 text-xs space-y-2 overflow-y-auto min-h-0" style={{ maxHeight: 396 }}>
    <div className="flex items-center justify-between">
      <strong>{check ? 'Visual check requested' : proposal ? 'Review VCORE task' : 'VCORE tasks'}</strong>
      <button className={button} disabled={busy} onClick={() => check ? void answer(false) : onClose()}>Close</button>
    </div>
    {error && <p role="alert" className="text-amber-500">{error}</p>}
    {check ? <>
      <strong>{check.title}</strong><p>{check.prompt}</p>
      {capture}
      <div className="flex gap-2">
        <button className={button} disabled={busy} onClick={() => void answer(false)}>Decline</button>
        <button className={button} style={primary} disabled={!image || busy} onClick={() => void answer(true)}>Share for verification</button>
      </div>
    </> : proposal ? <>
      {proposal.original && proposal.original !== prompt && <p className="opacity-70 line-clamp-2">{proposal.original}</p>}
      {proposal.kind === 'thread' && !target && <p className="text-amber-500">Select the intended thread {proposal.target}.</p>}
      <Combobox size="sm" searchable value={selected} placeholder="Choose a thread" options={[
        { value: 'helper', label: 'Pilot helper', sublabel: 'Reuse by topic or create a private thread' }, ...options(catalog.targets),
      ]} onChange={id => { setSelected(id); renew(); }} />
      {helper && <div className="text-[11px]">{target ? 'Reuse ' + target.title : 'Create a private helper for this topic'}</div>}
      {helper && <input aria-label="Helper topic" className="w-full p-2 rounded bg-[var(--bg-subtle)]" maxLength={80}
        value={topic} onChange={e => { setTopic(e.target.value); renew(); }} />}
      {(target || helper) && <div className="text-[11px] opacity-80 break-words">
        {target?.project || 'Personal'} · {target?.workspace || 'Private workspace'} · {target?.settings.assistantCode || 'vcore-ai'} · {target?.settings.modelId || 'Default model'} · {target?.settings.permissionMode || 'ask'}
      </div>}
      <textarea
        ref={promptRef}
        aria-label="Task instructions"
        rows={4}
        className="resize-none w-full rounded p-2 bg-[var(--bg-subtle)]"
        value={prompt}
        onChange={e => { setPrompt(e.target.value); renew(); }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing && !e.repeat) {
            e.preventDefault();
            if (canSend) void send();
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            clear();
            if (review) onClose();
          }
        }}
      />
      {capture}
      {stale && <p>Request expired. Start a new task.</p>}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] opacity-60">Enter to send · Shift+Enter newline · Esc cancel</span>
        <div className="flex items-center gap-2 shrink-0">
          <button disabled={busy} className={button} onClick={() => { clear(); if (review) onClose(); }}>
            Cancel <kbd className="text-[10px] opacity-60 font-mono ml-0.5">Esc</kbd>
          </button>
          <button className={button} style={primary} disabled={!canSend}
            onClick={() => void send()}>
            {busy ? 'Sending…' : <>Send task <kbd className="text-[10px] opacity-75 font-mono ml-0.5">↵</kbd></>}
          </button>
        </div>
      </div>
    </> : <>
      <Combobox size="sm" searchable value={context || 'auto'} options={[
        { value: 'auto', label: 'Independent', sublabel: 'Let Pilot choose when to use a helper' },
        { value: 'follow', label: 'Follow Active Thread' },
        ...options(catalog.targets).map((t) => Object.assign({}, t, { group: 'Pin a thread' })),
      ]} onChange={id => {
        const mode = id === 'auto' ? '' : id;
        localStorage.setItem(contextKey(catalog.owner), mode);
        setContext(mode);
      }} />
      <div className="flex items-center justify-between">Announce completion in Conversation
        <Switch checked={notify} ariaLabel="Announce task completion" onCheckedChange={v => {
          setNotify(v); localStorage.setItem(contextKey(catalog.owner) + '.notify', v ? '1' : '0');
        }} />
      </div>
      <button className={button} style={primary} onClick={() => {
        const p: Proposal = { kind: 'helper', target: 'General', prompt: '', epoch: -1 };
        followed.current = visible(catalog.owner);
        setProposal(p); setSelected(chooseTarget(catalog, p, context, followed.current)); setPrompt(''); setTopic('General'); renew();
      }}>New task</button>
      <details>
        <summary className="cursor-pointer">Pilot history · {history.length}</summary>
        <div className="flex items-center justify-between my-2">
          Keep the last 40 text replies on this device
          <Switch checked={remember} ariaLabel="Save Pilot history" onCheckedChange={v => {
            setRemember(v); localStorage.setItem(historyKey + '.enabled', v ? '1' : '0');
          }} />
        </div>
        {history.length > 0 && <button className={button} onClick={() => {
          localStorage.removeItem(historyKey); setHistory([]);
        }}>Clear history</button>}
        {history.map((turn, index) => <div key={turn.at} className="py-2 break-words">
          <strong>{turn.request}</strong><p>{turn.reply}</p>
          <button className={button} onClick={() => {
            const rows = history.filter((_, i) => i !== index);
            localStorage.setItem(historyKey, JSON.stringify(rows)); setHistory(rows);
          }}>Delete entry</button>
        </div>)}
      </details>
      {tasks.length === 0 && <p className="opacity-70">No background tasks yet.</p>}
    </>}
    {!check && !proposal && tasks.map(t => <article className="rounded-lg p-2 bg-[var(--bg-subtle)] space-y-1" key={t.id}>
      <div className="flex gap-2 justify-between"><strong className="truncate">{t.title}</strong><span>{t.status.replace('_', ' ')}</span></div>
      <div className="opacity-65">{new Date(t.created).toLocaleString()}</div>
      {t.answer && <p className="line-clamp-3 break-words">{t.answer}</p>}
      <div className="flex gap-2">
        <button className={button} onClick={() => void pilotSystem({ op: 'open', thread: t.thread }).catch(e => setError(String(e)))}>
          {t.status.startsWith('waiting') ? 'Review in Chat' : 'Open thread'}
        </button>
        {!terminal(t) && <button className={button} disabled={t.status === 'cancelling'}
          onClick={() => void pilotSystem({ op: 'cancel', id: t.id }).then(refresh).catch(e => setError(String(e)))}>Stop task</button>}
      </div>
    </article>)}
  </section>;
}
