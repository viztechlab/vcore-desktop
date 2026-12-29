import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Blocks, Bot, MessageSquare, Sparkles, Wrench, X } from 'lucide-react';
import { vcoreApi, type AssistantDto, type McpServerDto, type SkillDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

export interface AssistantProfileCardProps {
  assistant: AssistantDto;
  onNewChat?: (assistantCode: string) => void;
  onClose: () => void;
}

/**
 * Discord-style assistant profile modal with Skills, MCP servers, and Tool policy details.
 */
export function AssistantProfileCard({ assistant, onNewChat, onClose }: AssistantProfileCardProps) {
  const backdrop = useBackdropDismiss(onClose);
  const [skills, setSkills] = useState<SkillDto[]>([]);
  const [mcps, setMcps] = useState<McpServerDto[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  useEffect(() => {
    let live = true;
    void vcoreApi.listSkills(false).then((rows) => { if (live) setSkills(rows); }).catch(() => {});
    void vcoreApi.listMcpServers().then((rows) => { if (live) setMcps(rows); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const skillLabels = useMemo(() => {
    const refs = assistant.defaultSkills ?? [];
    if (!refs.length) return [];
    const byId = new Map(skills.map((s) => [s.id, s.name]));
    const byName = new Map(skills.map((s) => [s.name.toLowerCase(), s.name]));
    return refs.map((r) => byId.get(r) || byName.get(r.toLowerCase()) || r).filter(Boolean);
  }, [assistant.defaultSkills, skills]);

  const mcpLabels = useMemo(() => {
    const refs = assistant.defaultMcpIds ?? [];
    if (!refs.length) return [];
    const byId = new Map(mcps.map((m) => [m.id, m.name]));
    return refs.map((r) => byId.get(r) || r).filter(Boolean);
  }, [assistant.defaultMcpIds, mcps]);

  const toolSummary = useMemo(() => {
    const tp = assistant.toolPolicy;
    if (!tp) return { active: [] as string[], searchable: [] as string[], forbidden: [] as string[] };
    const uniq = (arr: string[]) => Array.from(new Set(arr.filter(Boolean)));
    return {
      active: uniq([...(tp.local?.active ?? []), ...(tp.remote?.active ?? [])]),
      searchable: uniq([...(tp.local?.searchable ?? []), ...(tp.remote?.searchable ?? [])]),
      forbidden: uniq([...(tp.local?.forbidden ?? []), ...(tp.remote?.forbidden ?? [])]),
    };
  }, [assistant.toolPolicy]);

  if (typeof document === 'undefined') return null;

  const prompts = (assistant.defaultPrompts ?? []).filter((p) => p.trim()).slice(0, 4);
  const hasTools = toolSummary.active.length > 0 || toolSummary.searchable.length > 0 || toolSummary.forbidden.length > 0;

  return createPortal(
    <div
      data-assistant-profile-card
      className="fixed inset-0 z-[1050] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(2px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${assistant.name} assistant details`}
        onClick={(e) => e.stopPropagation()}
        className="w-[420px] max-w-full max-h-[88vh] flex flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div
          className="h-16 shrink-0 border-b"
          style={{
            background: 'linear-gradient(135deg, var(--bg-elevated) 0%, var(--bg-subtle) 100%)',
            borderColor: 'var(--border)',
          }}
        />
        <div className="-mt-10 px-5 pb-5 overflow-y-auto min-h-0 flex-1">
          <div className="flex items-end gap-3">
            {assistant.avatar ? (
              <img
                src={assistant.avatar}
                alt={assistant.name}
                className="w-20 h-20 rounded-2xl object-cover shrink-0"
                style={{ border: '4px solid var(--bg-popover)' }}
              />
            ) : (
              <div
                className="w-20 h-20 rounded-2xl flex items-center justify-center shrink-0"
                style={{
                  background: 'var(--bg-elevated)',
                  border: '4px solid var(--bg-popover)',
                  color: 'var(--text-muted)',
                }}
              >
                <Bot size={34} />
              </div>
            )}
            <span
              className="mb-1.5 ml-auto shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
            >
              {assistant.isOfficial || assistant.assistantType === 'BUILTIN' ? 'Built-in' : 'Custom'}
            </span>
          </div>

          <div className="mt-2.5 flex items-baseline gap-2 min-w-0">
            <span className="min-w-0 flex-1 truncate text-[16px] font-semibold">
              {assistant.name}
            </span>
            {assistant.category && (
              <span className="shrink-0 text-[11px]" style={{ color: 'var(--text-dim)' }}>
                {assistant.category}
              </span>
            )}
          </div>

          <div className="mt-0.5 truncate text-[12px] font-mono" style={{ color: 'var(--text-muted)' }}>
            @{assistant.code}
          </div>

          {assistant.description && (
            <p className="mt-2.5 text-[12px] leading-[18px]" style={{ color: 'var(--text-muted)' }}>
              {assistant.description}
            </p>
          )}

          {/* Capabilities: Skills, MCP, Tools */}
          <div className="mt-3.5 pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--border)' }}>
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                <Sparkles size={11} />
                <span>Skills</span>
                <span className="font-mono" style={{ color: 'var(--text-dim)' }}>{skillLabels.length}</span>
              </div>
              {skillLabels.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {skillLabels.map((name) => (
                    <span
                      key={name}
                      className="rounded-md border px-2 py-0.5 text-[11px] font-mono"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                    >
                      /{name.replace(/^\//, '')}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>None attached</div>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                <Blocks size={11} />
                <span>MCP Servers</span>
                <span className="font-mono" style={{ color: 'var(--text-dim)' }}>{mcpLabels.length}</span>
              </div>
              {mcpLabels.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {mcpLabels.map((name) => (
                    <span
                      key={name}
                      className="rounded-md border px-2 py-0.5 text-[11px]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                    >
                      {name}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>None attached</div>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                <Wrench size={11} />
                <span>Tools</span>
              </div>
              {hasTools ? (
                <div className="space-y-1.5">
                  {toolSummary.active.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {toolSummary.active.slice(0, 16).map((t) => (
                        <span
                          key={`a-${t}`}
                          className="rounded-md border px-1.5 py-0.5 text-[10.5px] font-mono"
                          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                        >
                          {t}
                        </span>
                      ))}
                      {toolSummary.active.length > 16 && (
                        <span className="text-[10.5px] px-1 py-0.5" style={{ color: 'var(--text-dim)' }}>
                          +{toolSummary.active.length - 16} more
                        </span>
                      )}
                    </div>
                  )}
                  {toolSummary.searchable.length > 0 && (
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      On-demand: <span className="font-mono">{toolSummary.searchable.slice(0, 8).join(', ')}{toolSummary.searchable.length > 8 ? ` +${toolSummary.searchable.length - 8}` : ''}</span>
                    </div>
                  )}
                  {toolSummary.forbidden.length > 0 && (
                    <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                      Disabled: <span className="font-mono">{toolSummary.forbidden.slice(0, 8).join(', ')}{toolSummary.forbidden.length > 8 ? ` +${toolSummary.forbidden.length - 8}` : ''}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>Default built-in tool policy</div>
              )}
            </div>
          </div>

          {prompts.length > 0 && (
            <div className="mt-3.5 pt-3 border-t" style={{ borderColor: 'var(--border)' }}>
              <div className="text-[10px] font-semibold uppercase tracking-wider mb-1.5" style={{ color: 'var(--text-muted)' }}>
                Try asking
              </div>
              <ul className="space-y-1">
                {prompts.map((p) => (
                  <li
                    key={p}
                    className="truncate rounded-md border px-2.5 py-1.5 text-[11px]"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    title={p}
                  >
                    &ldquo;{p}&rdquo;
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-4 pt-3 border-t flex w-full justify-end gap-2" style={{ borderColor: 'var(--border)' }}>
            {onNewChat && (
              <button
                type="button"
                onClick={() => {
                  onNewChat(assistant.code);
                  onClose();
                }}
                className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-medium transition-opacity hover:opacity-90"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', border: 'none' }}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                New chat
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex items-center gap-1.5 rounded-lg border bg-transparent px-3.5 py-1.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            >
              <X className="h-3.5 w-3.5" />
              Close
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
