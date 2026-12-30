import { useCallback, useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, Terminal, Trash2, X } from 'lucide-react';
import { vcoreApi, type SkillCommandInfo } from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';

interface DraftCommand {
  original: string | null;
  name: string;
  description: string;
  argumentHint: string;
  aliases: string;
  body: string;
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

function emptyDraft(): DraftCommand {
  return {
    original: null,
    name: '',
    description: '',
    argumentHint: '',
    aliases: '',
    body: '',
  };
}

/**
 * File-based skill commands (`commands/<name>.md`), Cowork web parity.
 * Users run them via `/<skill-slug> <command> [arguments]`.
 */
export function SkillCommandsSection({
  skillId,
  skillName,
  readOnly,
  onChanged,
}: {
  skillId: string;
  skillName: string;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const [items, setItems] = useState<SkillCommandInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<DraftCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SkillCommandInfo | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await vcoreApi.listSkillCommands(skillId, true);
      setItems(Array.isArray(rows) ? rows : []);
    } catch (e) {
      setItems([]);
      setError(e instanceof Error ? e.message : 'Failed to load commands.');
    } finally {
      setLoading(false);
    }
  }, [skillId]);

  useEffect(() => {
    const t = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  async function save() {
    if (!draft) return;
    const name = draft.name.trim().toLowerCase();
    if (!NAME_RE.test(name)) {
      setError('Command name must be lowercase letters, numbers and hyphens (e.g. "polish").');
      return;
    }
    if (!draft.body.trim()) {
      setError('The command needs a prompt template.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await vcoreApi.writeSkillCommand(skillId, {
        name,
        description: draft.description.trim(),
        argumentHint: draft.argumentHint.trim() || null,
        aliases: draft.aliases
          .split(',')
          .map((a) => a.trim().toLowerCase())
          .filter(Boolean),
        body: draft.body,
      });
      setNotice(draft.original ? `Updated /${skillName} ${name}` : `Created /${skillName} ${name}`);
      setDraft(null);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save command.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="rounded-xl border p-4 space-y-2.5 text-xs"
      style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">Commands</h3>
        <span
          className="px-2 py-px rounded-full text-[10px] font-mono"
          style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
        >
          {items.length}
        </span>
        {!readOnly && !draft && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setNotice(null);
              setDraft(emptyDraft());
            }}
            className="ml-auto h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)' }}
          >
            <Plus size={12} /> New command
          </button>
        )}
      </div>

      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        Each command is one file (
        <code className="px-1 py-px rounded font-mono text-[10.5px]" style={{ background: 'var(--bg-subtle)' }}>
          commands/&lt;name&gt;.md
        </code>
        ) inside the skill folder, versioned with the skill. Users run it by typing{' '}
        <code className="px-1 py-px rounded font-mono text-[10.5px]" style={{ background: 'var(--bg-subtle)' }}>
          /{skillName} &lt;command&gt; [arguments]
        </code>
        ; the body becomes the prompt, with{' '}
        <code className="px-1 py-px rounded font-mono text-[10.5px]" style={{ background: 'var(--bg-subtle)' }}>
          $ARGUMENTS
        </code>{' '}
        (all arguments) and{' '}
        <code className="px-1 py-px rounded font-mono text-[10.5px]" style={{ background: 'var(--bg-subtle)' }}>
          $1
        </code>
        ..
        <code className="px-1 py-px rounded font-mono text-[10.5px]" style={{ background: 'var(--bg-subtle)' }}>
          $9
        </code>{' '}
        (positional).
      </p>

      {error && (
        <div className="px-3 py-1.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--error)', color: 'var(--error)' }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="px-3 py-1.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--success)' }}>
          {notice}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <Loader2 size={13} className="animate-spin" /> Loading commands…
        </div>
      ) : items.length === 0 && !draft ? (
        <div
          className="rounded-lg border border-dashed px-3 py-3.5 text-[11px]"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          No commands yet. A command is a named prompt (e.g.{' '}
          <code className="px-1 py-px rounded font-mono" style={{ background: 'var(--bg-subtle)' }}>
            polish
          </code>
          ) that belongs to this skill.
        </div>
      ) : (
        <div className="space-y-1.5">
          {items.map((c) => (
            <div
              key={c.name}
              className="flex items-center gap-2 rounded-lg border px-2.5 py-2"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <Terminal size={13} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono font-medium text-[11.5px]">
                  /{skillName} {c.name}
                  {c.argumentHint && (
                    <span className="ml-1.5 font-normal" style={{ color: 'var(--text-dim)' }}>
                      {c.argumentHint}
                    </span>
                  )}
                </div>
                <div className="truncate text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  {c.description || 'No description.'}
                  {c.aliases.length > 0 ? ` · aliases: ${c.aliases.join(', ')}` : ''}
                </div>
              </div>
              {!readOnly && (
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    title="Edit command"
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                      setDraft({
                        original: c.name,
                        name: c.name,
                        description: c.description || '',
                        argumentHint: c.argumentHint || '',
                        aliases: c.aliases.join(', '),
                        body: c.body || '',
                      });
                    }}
                    className="h-6 w-6 rounded inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    title="Delete command"
                    onClick={() => setDeleteTarget(c)}
                    className="h-6 w-6 rounded inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--error)' }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {draft && (
        <div
          className="mt-2 rounded-xl border p-3.5 space-y-2.5"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[12px]">
              {draft.original ? `Edit /${skillName} ${draft.original}` : 'New command'}
            </span>
            <button
              type="button"
              onClick={() => setDraft(null)}
              title="Cancel"
              className="ml-auto h-6 w-6 rounded inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
            >
              <X size={13} />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <label className="space-y-1 block">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Name *</span>
              <input
                value={draft.name}
                disabled={Boolean(draft.original)}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="polish"
                className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none disabled:opacity-60"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Arg hint</span>
              <input
                value={draft.argumentHint}
                onChange={(e) => setDraft({ ...draft, argumentHint: e.target.value })}
                placeholder="[page or component]"
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              />
            </label>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <label className="space-y-1 block">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Description</span>
              <input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="What this command does (shown in / menu)"
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Aliases</span>
              <input
                value={draft.aliases}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                placeholder="finish, tighten (comma separated)"
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              />
            </label>
          </div>
          <label className="space-y-1 block">
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Prompt template *</span>
            <textarea
              rows={7}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              placeholder={`Polish $ARGUMENTS within the existing design system.\nRead .skills/${skillName}/SKILL.md before editing, then list the changes.`}
              className="w-full p-2.5 rounded-lg border font-mono text-[11px] outline-none resize-y"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setDraft(null)}
              className="h-7 px-3 rounded-lg border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void save()}
              className="h-7 px-3.5 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {busy && <Loader2 size={11} className="animate-spin" />}
              {draft.original ? 'Save command' : 'Create command'}
            </button>
          </div>
        </div>
      )}

      {deleteTarget && (
        <ConfirmDialog
          variant="danger"
          title={`Delete /${skillName} ${deleteTarget.name}?`}
          message="The command file is removed. The skill itself is not changed."
          confirmText="Delete command"
          onNo={() => setDeleteTarget(null)}
          onYes={async () => {
            await vcoreApi.deleteSkillCommand(skillId, deleteTarget.name);
            setDeleteTarget(null);
            setNotice(`Deleted /${skillName} ${deleteTarget.name}`);
            await load();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}
