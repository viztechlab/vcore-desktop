import { Loader2, Plug, RotateCcw, Sparkles, Wrench } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  AssistantDto,
  McpServerDto,
  SkillDto,
  ToolCatalogItem,
  vcoreApi,
} from '../lib/api';

export interface ThreadCapabilityOverrides {
  enabledSkills?: string[] | null;
  disabledSkills?: string[] | null;
  enabledMcpIds?: string[] | null;
  disabledMcpIds?: string[] | null;
  disabledTools?: string[] | null;
}

interface ThreadCapabilitiesTabProps {
  assistant: AssistantDto | null;
  overrides: ThreadCapabilityOverrides;
  onChangeOverrides: (patch: ThreadCapabilityOverrides) => void;
  onResetToDefault: () => void;
  hasThread: boolean;
  section?: CapabilitySection;
  onSectionChange?: (section: CapabilitySection) => void;
}

export type CapabilitySection = 'skills' | 'mcp' | 'tools';

export function ThreadCapabilitiesTab({
  assistant,
  overrides,
  onChangeOverrides,
  onResetToDefault,
  hasThread,
  section: controlledSection,
  onSectionChange,
}: ThreadCapabilitiesTabProps) {
  const [skills, setSkills] = useState<SkillDto[]>([]);
  const [mcps, setMcps] = useState<McpServerDto[]>([]);
  const [tools, setTools] = useState<ToolCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [localSection, setLocalSection] = useState<CapabilitySection>('skills');
  const section = controlledSection ?? localSection;
  const setSection = (next: CapabilitySection) => {
    setLocalSection(next);
    onSectionChange?.(next);
  };
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      vcoreApi.listSkills().catch(() => []),
      vcoreApi.listMcpServers().catch(() => []),
      vcoreApi.listToolsCatalog().catch(() => []),
    ])
      .then(([s, m, t]) => {
        if (!active) return;
        setSkills(s);
        setMcps(m);
        setTools(t);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const defaultSkills = useMemo(() => new Set(assistant?.defaultSkills ?? []), [assistant]);
  const defaultDisabledSkills = useMemo(() => new Set(assistant?.defaultDisabledSkills ?? []), [assistant]);
  const defaultMcpIds = useMemo(() => new Set(assistant?.defaultMcpIds ?? []), [assistant]);
  const defaultForbiddenTools = useMemo(
    () => new Set(assistant?.toolPolicy?.local?.forbidden ?? []),
    [assistant],
  );

  const enabledSkillsSet = useMemo(() => new Set(overrides.enabledSkills ?? []), [overrides.enabledSkills]);
  const disabledSkillsSet = useMemo(() => new Set(overrides.disabledSkills ?? []), [overrides.disabledSkills]);
  const enabledMcpsSet = useMemo(() => new Set(overrides.enabledMcpIds ?? []), [overrides.enabledMcpIds]);
  const disabledMcpsSet = useMemo(() => new Set(overrides.disabledMcpIds ?? []), [overrides.disabledMcpIds]);
  const disabledToolsSet = useMemo(() => new Set(overrides.disabledTools ?? []), [overrides.disabledTools]);

  const isSkillActive = (slug: string) => {
    if (disabledSkillsSet.has(slug)) return false;
    if (enabledSkillsSet.has(slug)) return true;
    if (defaultDisabledSkills.has(slug)) return false;
    return defaultSkills.has(slug);
  };

  const isMcpActive = (id: string) => {
    if (disabledMcpsSet.has(id)) return false;
    if (enabledMcpsSet.has(id)) return true;
    return defaultMcpIds.has(id);
  };

  const isToolActive = (name: string) => {
    if (overrides.disabledTools != null) {
      return !disabledToolsSet.has(name);
    }
    return !defaultForbiddenTools.has(name);
  };

  const hasCustomOverrides = Boolean(
    (overrides.enabledSkills && overrides.enabledSkills.length > 0) ||
      (overrides.disabledSkills && overrides.disabledSkills.length > 0) ||
      (overrides.enabledMcpIds && overrides.enabledMcpIds.length > 0) ||
      (overrides.disabledMcpIds && overrides.disabledMcpIds.length > 0) ||
      (overrides.disabledTools && overrides.disabledTools.length > 0),
  );

  const toggleSkill = (slug: string) => {
    const active = isSkillActive(slug);
    const nextEn = new Set(enabledSkillsSet);
    const nextDis = new Set(disabledSkillsSet);
    if (active) {
      nextEn.delete(slug);
      nextDis.add(slug);
    } else {
      nextDis.delete(slug);
      nextEn.add(slug);
    }
    onChangeOverrides({
      enabledSkills: nextEn.size > 0 ? Array.from(nextEn) : null,
      disabledSkills: nextDis.size > 0 ? Array.from(nextDis) : null,
    });
  };

  const toggleMcp = (id: string) => {
    const active = isMcpActive(id);
    const nextEn = new Set(enabledMcpsSet);
    const nextDis = new Set(disabledMcpsSet);
    if (active) {
      nextEn.delete(id);
      nextDis.add(id);
    } else {
      nextDis.delete(id);
      nextEn.add(id);
    }
    onChangeOverrides({
      enabledMcpIds: nextEn.size > 0 ? Array.from(nextEn) : null,
      disabledMcpIds: nextDis.size > 0 ? Array.from(nextDis) : null,
    });
  };

  const toggleTool = (name: string) => {
    const base = overrides.disabledTools != null ? new Set(overrides.disabledTools) : new Set(defaultForbiddenTools);
    if (base.has(name)) base.delete(name);
    else base.add(name);
    onChangeOverrides({
      disabledTools: base.size > 0 ? Array.from(base) : null,
    });
  };

  const q = search.trim().toLowerCase();
  const filteredSkills = skills.filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  const filteredMcps = mcps.filter((m) => !q || m.name.toLowerCase().includes(q) || m.transport.toLowerCase().includes(q));
  const filteredTools = tools.filter((t) => !q || t.name.toLowerCase().includes(q) || (t.category ?? '').toLowerCase().includes(q));

  return (
    <div className="space-y-3">
      {/* Scope info + Reset to default */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="px-2 py-0.5 rounded-full border font-medium shrink-0"
            style={{
              borderColor: hasCustomOverrides ? 'var(--brand-border)' : 'var(--border)',
              color: hasCustomOverrides ? 'var(--brand-text)' : 'var(--text-muted)',
              background: hasCustomOverrides ? 'var(--brand-soft)' : 'var(--bg-subtle)',
            }}
          >
            {hasCustomOverrides ? 'Custom for this thread' : 'Using assistant default'}
          </span>
          {!hasThread && (
            <span className="truncate" style={{ color: 'var(--text-dim)' }}>
              Applies to your new conversation
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onResetToDefault}
          disabled={!hasCustomOverrides}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
          style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          title="Reset tools, skills & MCP for this thread back to assistant defaults"
        >
          <RotateCcw size={11} /> Reset to default
        </button>
      </div>

      {/* Sub-tabs + Search */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex p-0.5 rounded-lg border text-[11px]" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
          {([
            ['skills', Sparkles, `Skills (${skills.length})`],
            ['mcp', Plug, `MCP (${mcps.length})`],
            ['tools', Wrench, `Tools (${tools.length})`],
          ] as const).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className="px-2.5 py-1 rounded-md inline-flex items-center gap-1.5 transition-colors"
              style={
                section === id
                  ? { background: 'var(--brand-soft)', color: 'var(--brand-text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }
                  : { color: 'var(--text-muted)' }
              }
            >
              <Icon size={11} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <input
          className="h-7 w-44 px-2.5 rounded-lg text-[11px] border outline-none"
          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
          placeholder={`Search ${section}…`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {/* List */}
      <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={14} className="animate-spin" /> Loading capabilities…
          </div>
        ) : section === 'skills' ? (
          filteredSkills.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-dim)' }}>No skills found.</div>
          ) : (
            filteredSkills.map((s) => {
              const active = isSkillActive(s.name);
              const isDef = defaultSkills.has(s.name) && !defaultDisabledSkills.has(s.name);
              return (
                <label
                  key={s.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                    background: active ? 'var(--brand-soft)' : 'var(--bg-subtle)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <span className="truncate">{s.name}</span>
                      {isDef && (
                        <span className="text-[9.5px] px-1.5 py-0 rounded-full border" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                          default
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] truncate" style={{ color: 'var(--text-dim)' }}>
                      {s.description || s.name}
                    </div>
                  </div>
                  <input type="checkbox" checked={active} onChange={() => toggleSkill(s.name)} className="shrink-0" style={{ accentColor: 'var(--brand)' }} />
                </label>
              );
            })
          )
        ) : section === 'mcp' ? (
          filteredMcps.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-dim)' }}>No MCP servers configured.</div>
          ) : (
            filteredMcps.map((m) => {
              const active = isMcpActive(m.id);
              const isDef = defaultMcpIds.has(m.id);
              return (
                <label
                  key={m.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                    background: active ? 'var(--brand-soft)' : 'var(--bg-subtle)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <span className="truncate">{m.name}</span>
                      <span className="text-[9.5px] uppercase px-1.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                        {m.transport}
                      </span>
                      {isDef && (
                        <span className="text-[9.5px] px-1.5 rounded-full border" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                          default
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] truncate font-mono" style={{ color: 'var(--text-dim)' }}>
                      {m.command || m.url || ''}
                    </div>
                  </div>
                  <input type="checkbox" checked={active} onChange={() => toggleMcp(m.id)} className="shrink-0" style={{ accentColor: 'var(--brand)' }} />
                </label>
              );
            })
          )
        ) : filteredTools.length === 0 ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-dim)' }}>No tools found.</div>
        ) : (
          filteredTools.map((t) => {
            const active = isToolActive(t.name);
            return (
              <label
                key={t.name}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{
                  borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                  background: active ? 'var(--brand-soft)' : 'var(--bg-subtle)',
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium font-mono">
                    <span className="truncate">{t.name}</span>
                    {t.category && (
                      <span className="text-[9.5px] px-1.5 rounded border font-sans" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                        {t.category}
                      </span>
                    )}
                  </div>
                  <div className="text-[10.5px] truncate" style={{ color: 'var(--text-dim)' }}>
                    {t.description}
                  </div>
                </div>
                <input type="checkbox" checked={active} onChange={() => toggleTool(t.name)} className="shrink-0" style={{ accentColor: 'var(--brand)' }} />
              </label>
            );
          })
        )}
      </div>
    </div>
  );
}
