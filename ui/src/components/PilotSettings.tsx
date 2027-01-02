import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Cpu,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import { vcoreApi, type ProviderDto, type ThinkingProfileDto } from '../lib/api';
import { effortFor, effortLabel, profileFor } from '../lib/thinking';
import {
  pilotApi,
  pilotWindows,
  type AskBeforePolicy,
  type LocalVisionStatusDto,
  type LocalWhisperStatusDto,
  type PilotDiagnosticProbeDto,
  type PilotDisplayDto,
  type PilotSettingsDto,
  type PilotWorkflowDto,
} from '../lib/pilot-api';
import { toast } from '../lib/toast';
import { Combobox, type ComboboxOption } from './ui/Combobox';
import { importPilotInput } from '../lib/voice-engine';
import { WhisperModels } from './WhisperModels';
import { Switch } from './ui/Switch';

interface PilotSettingsProps {
  providers: ProviderDto[];
  onOpenPilot?: () => void;
  onOpenAudio: () => void;
}

const ASK_BEFORE_OPTIONS: Array<{ value: AskBeforePolicy; label: string; hint: string }> = [
  { value: 'matters', label: 'When it matters', hint: 'Ask before payments, deletes, sending tasks, terminal commands, or screen mismatches' },
  { value: 'all', label: 'Every action', hint: 'Review every click, keystroke, and scroll before running' },
  { value: 'never', label: 'Never', hint: 'Fully hands-free: auto-sends VCORE tasks and auto-continues on screen changes (password fields stay manual)' },
];

const OFFLINE_COMMANDS: Array<{ cmd: string; desc: string }> = [
  { cmd: 'show numbers', desc: 'Overlay clickable 1-48 badges on visible controls' },
  { cmd: 'click 4', desc: 'Click numbered badge #4' },
  { cmd: 'point to Save', desc: 'Highlight and point to a control by name' },
  { cmd: 'open downloads', desc: 'Open allowlisted folder or app locally' },
  { cmd: 'scroll down', desc: 'Scroll at cursor (follow up with "a little more")' },
  { cmd: 'use this window', desc: 'Lock actions to the active window only' },
  { cmd: 'learn workflow <name>', desc: 'Record reusable local workflow steps' },
  { cmd: 'record 5s', desc: 'Capture a silent screen clip into Videos/' },
];

async function runPilotWorkflowByName(name: string) {
  try {
    if (pilotWindows.isNativeAvailable()) {
      await pilotWindows.openBar();
    }
    await pilotApi.run(name);
    toast.info(`Running workflow "${name}"…`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : 'Failed to run workflow');
  }
}

export function PilotSettings({ providers, onOpenPilot, onOpenAudio }: PilotSettingsProps) {
  const [settings, setSettings] = useState<PilotSettingsDto | null>(null);
  useEffect(() => {
    const channel = new BroadcastChannel('vcore-pilot-access');
    channel.addEventListener('message', () => void pilotApi.getSettings().then(res => setSettings(res.settings)).catch(() => {}));
    return () => channel.close();
  }, []);
  const [whisper, setWhisper] = useState<LocalWhisperStatusDto | null>(null);
  const [localModel, setLocalModel] = useState<LocalVisionStatusDto | null>(null);
  const [displays, setDisplays] = useState<PilotDisplayDto[]>([]);
  const [workflows, setWorkflows] = useState<PilotWorkflowDto[]>([]);
  const [thinkingProfiles, setThinkingProfiles] = useState<ThinkingProfileDto[]>([]);
  const [probes, setProbes] = useState<PilotDiagnosticProbeDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [installingLocalModel, setInstallingLocalModel] = useState(false);
  const [removingLocalModel, setRemovingLocalModel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [instructionsDraft, setInstructionsDraft] = useState('');
  const [newWfOpen, setNewWfOpen] = useState(false);
  const [newWfName, setNewWfName] = useState('');
  const [newWfSteps, setNewWfSteps] = useState('');
  const [savingWf, setSavingWf] = useState(false);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [cfg, wfs, tps] = await Promise.all([
        pilotApi.getSettings(),
        pilotApi.listWorkflows().catch(() => ({ workflows: [] })),
        vcoreApi.listThinkingProfiles().catch(() => [] as ThinkingProfileDto[]),
      ]);
      setSettings(cfg.settings);
      setInstructionsDraft(cfg.settings.customInstructions || '');
      importPilotInput(cfg.settings.voiceMode, cfg.settings.voiceLanguage);
      setWhisper(cfg.whisper);
      setLocalModel(cfg.localModel ?? null);
      setDisplays(cfg.displays || []);
      setWorkflows(wfs.workflows || []);
      setThinkingProfiles(tps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load VCORE Pilot settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => { void loadAll(); }, 0);
    return () => window.clearTimeout(t);
  }, [loadAll]);

  // Poll on-device vision model download progress while downloading.
  useEffect(() => {
    if (!installingLocalModel && !localModel?.downloading) return;
    const timer = window.setInterval(() => {
      void pilotApi
        .getLocalModelStatus()
        .then((st) => {
          setLocalModel(st);
          if (!st.downloading) {
            setInstallingLocalModel(false);
            if (st.installed) {
              toast.success('On-device Qwen3-VL 2B vision model is ready.');
            } else if (st.lastError) {
              toast.error(st.lastError);
            }
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [installingLocalModel, localModel?.downloading]);

  const patchSettings = useCallback(
    async (patch: Partial<PilotSettingsDto>) => {
      if (!settings) return;
      const next: PilotSettingsDto = { ...settings, ...patch };
      setSettings(next);
      setSaving(true);
      try {
        const res = patch.allowVcoreSystem !== undefined
          ? await pilotApi.saveAccess(next) : await pilotApi.saveSettings(next);
        setSettings(res.settings);
      } catch (err) {
        setSettings(settings);
        toast.error(err instanceof Error ? err.message : 'Failed to save Pilot settings');
      } finally {
        setSaving(false);
      }
    },
    [settings],
  );

  const providerOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = [
      { value: '', label: 'Auto (Default Vision Backend)', sublabel: 'Uses your workspace default AI backend' },
      {
        value: 'local:qwen3-vl-2b',
        label: 'On-Device - Qwen3-VL 2B (Offline)',
        sublabel: localModel?.installed
          ? 'Runs privately on this PC via llama-server (0 API cost)'
          : 'Optional ~1.9 GB download below for 100% offline vision',
        badge: localModel?.installed ? 'Offline Ready' : 'Download',
      },
    ];
    for (const p of providers) {
      if (!p.isActive || p.providerType === 'orchestrator' || (!p.isVision && !p.visionProxyBackendId)) continue;
      opts.push({
        value: p.id,
        label: p.name,
        sublabel: `${p.providerType} · ${p.modelId}`,
        badge: p.visionProxyBackendId ? 'Vision proxy' : 'Vision',
      });
    }
    return opts;
  }, [providers, localModel?.installed]);

  const selectedProviderId = settings?.providerId;
  const activePilotBackend = useMemo(() => {
    const eligible = providers.filter(
      (p) => p.isActive && p.providerType !== 'orchestrator' && (p.isVision || Boolean(p.visionProxyBackendId)),
    );
    if (selectedProviderId === '__vcore_pilot_local_vision__') return null;
    if (selectedProviderId) {
      return eligible.find((p) => p.id === selectedProviderId) ?? null;
    }
    return eligible[0] ?? null;
  }, [providers, selectedProviderId]);

  const activeThinkingProfile = useMemo(
    () => (activePilotBackend ? profileFor(activePilotBackend, thinkingProfiles) : undefined),
    [activePilotBackend, thinkingProfiles],
  );

  const thinkingOptions = useMemo<ComboboxOption[]>(() => {
    if (!activeThinkingProfile || activeThinkingProfile.levels.length === 0) return [];
    const modelDef = effortFor(activeThinkingProfile, activePilotBackend?.thinkingLevel);
    return [
      {
        value: '',
        label: modelDef ? `Model default (${effortLabel(modelDef)})` : 'Model default',
        sublabel: activeThinkingProfile.name || 'Use backend default',
      },
      ...activeThinkingProfile.levels.map((lvl) => ({
        value: lvl,
        label: effortLabel(lvl),
        sublabel:
          lvl === 'off' || lvl === 'none'
            ? 'Fastest - disables reasoning'
            : lvl === 'minimal' || lvl === 'low'
              ? 'Light, snappy planning'
              : lvl === 'medium'
                ? 'Balanced reasoning'
                : 'Deeper multi-step reasoning',
      })),
    ];
  }, [activeThinkingProfile, activePilotBackend?.thinkingLevel]);

  const displayOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = [
      { value: '', label: 'Active display (Auto)', sublabel: 'Follows the monitor containing your pointer' },
    ];
    for (const d of displays) {
      opts.push({
        value: d.id,
        label: d.name + (d.isPrimary ? ' (Primary)' : ''),
        sublabel: `${d.bounds.width}×${d.bounds.height} · ${Math.round((d.scaleFactor || 1) * 100)}% scale`,
      });
    }
    return opts;
  }, [displays]);

  async function handleRunDiagnostics() {
    setChecking(true);
    try {
      const res = await pilotApi.runDiagnostics();
      setProbes(res.probes || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Computer Check failed');
    } finally {
      setChecking(false);
    }
  }

  async function handleInstallLocalModel() {
    setInstallingLocalModel(true);
    try {
      const st = await pilotApi.installLocalModel();
      setLocalModel(st);
      if (!st.downloading) {
        setInstallingLocalModel(false);
        if (st.installed) toast.success('On-device Qwen3-VL 2B vision model is ready.');
        else if (st.lastError) toast.error(st.lastError);
      }
    } catch (err) {
      setInstallingLocalModel(false);
      toast.error(err instanceof Error ? err.message : 'Failed to start local model download');
    }
  }

  async function handleCancelLocalModel() {
    try {
      const st = await pilotApi.cancelLocalModelInstall();
      setLocalModel(st);
      setInstallingLocalModel(false);
      toast.info('Local model download cancelled.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to cancel download');
    }
  }

  async function handleRemoveLocalModel() {
    setRemovingLocalModel(true);
    try {
      const st = await pilotApi.removeLocalModel();
      setLocalModel(st);
      if (settings?.providerId === 'local:qwen3-vl-2b') {
        await patchSettings({ providerId: null });
      }
      toast.success('Removed on-device Qwen3-VL 2B model files.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove local model');
    } finally {
      setRemovingLocalModel(false);
    }
  }

  async function handleSaveWorkflow() {
    const name = newWfName.trim();
    const steps = newWfSteps
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name || steps.length === 0) {
      toast.error('Enter a workflow name and at least one step.');
      return;
    }
    setSavingWf(true);
    try {
      await pilotApi.saveWorkflow(name, steps);
      const list = await pilotApi.listWorkflows();
      setWorkflows(list.workflows || []);
      setNewWfName('');
      setNewWfSteps('');
      setNewWfOpen(false);
      toast.success(`Saved workflow "${name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save workflow');
    } finally {
      setSavingWf(false);
    }
  }

  async function handleDeleteWorkflow(name: string) {
    try {
      await pilotApi.deleteWorkflow(name);
      setWorkflows((prev) => prev.filter((w) => w.name !== name));
      toast.success(`Deleted workflow "${name}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete workflow');
    }
  }

  const handleRunWorkflow = runPilotWorkflowByName;

  function handleLaunchPilot() {
    if (onOpenPilot) {
      onOpenPilot();
    } else if (pilotWindows.isNativeAvailable()) {
      void pilotWindows.openBar();
    }
  }

  if (loading) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
        <Loader2 size={14} className="animate-spin" /> Loading VCORE Pilot settings…
      </div>
    );
  }

  if (error || !settings) {
    return (
      <div className="space-y-3 text-xs">
        <div
          className="p-4 rounded-xl border flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <span style={{ color: 'var(--error)' }}>{error || 'VCORE Pilot is unavailable.'}</span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="h-7 px-3 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)' }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const cardStyle = {
    background: 'var(--bg-subtle)',
    borderColor: 'var(--border)',
  };
  const dividerStyle = {
    borderColor: 'var(--border-muted)',
  };

  return (
    <div className="space-y-6 text-xs pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight">VCORE Pilot</h2>
            <span
              className="px-1.5 py-0.5 rounded-md border font-mono text-[10px]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)', background: 'var(--bg-subtle)' }}
            >
              {!settings.shortcut || settings.shortcut === 'Ctrl+Space' ? 'Ctrl+Shift+Space' : settings.shortcut}
            </span>
            {saving && (
              <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                Saving…
              </span>
            )}
          </div>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Always-on-top desktop copilot that sees your screen, clicks and types on demand, draws visual overlays, and runs local workflows.
          </p>
        </div>
        <button
          type="button"
          onClick={handleLaunchPilot}
          className="h-8 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium transition-colors shrink-0 cursor-pointer"
          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
        >
          <Compass size={13} />
          <span>Open VCORE Pilot</span>
        </button>
      </div>

      {/* Section 1: AI & Live Conversation */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          AI &amp; Live Conversation
        </div>
        <div className="rounded-xl border divide-y" style={{ ...cardStyle, ...dividerStyle }}>
          <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Vision &amp; Control Backend</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Model used to inspect screenshots and plan mouse/keyboard actions. Local commands never leave your machine.
              </div>
            </div>
            <div className="w-full sm:w-64 shrink-0">
              <Combobox
                className="w-full"
                value={settings.providerId ?? ''}
                options={providerOptions}
                searchable
                searchPlaceholder="Search backends…"
                size="sm"
                align="end"
                ariaLabel="Vision & Control Backend"
                onChange={(val) => {
                  const nextId = val || null;
                  const nextProv = nextId
                    ? providers.find((p) => p.id === nextId)
                    : providers.find((p) => p.isActive && p.providerType !== 'orchestrator' && (p.isVision || Boolean(p.visionProxyBackendId)));
                  const nextProf = nextProv ? profileFor(nextProv, thinkingProfiles) : undefined;
                  const curLevel = settings.thinkingLevel ?? '';
                  const keepLevel = curLevel && nextProf?.levels.includes(curLevel);
                  void patchSettings({ providerId: nextId, ...(keepLevel ? {} : { thinkingLevel: '' }) });
                }}
              />
            </div>
          </div>

          {activeThinkingProfile && thinkingOptions.length > 0 && (
            <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-[12.5px]">AI thinking level</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Reasoning effort for <strong>{activePilotBackend?.name}</strong> ({activeThinkingProfile.name}). Lower is faster for clicks; higher helps complex tasks.
                </div>
              </div>
              <div className="w-full sm:w-64 shrink-0">
                <Combobox
                  className="w-full"
                  size="sm"
                  align="end"
                  ariaLabel="AI thinking level"
                  value={
                    settings.thinkingLevel && activeThinkingProfile.levels.includes(settings.thinkingLevel)
                      ? settings.thinkingLevel
                      : ''
                  }
                  onChange={(v) => void patchSettings({ thinkingLevel: v })}
                  options={thinkingOptions}
                />
              </div>
            </div>
          )}

          <div className="p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="font-medium text-[12.5px]">Conversation Engine</div>
              <div className="w-64 max-w-full">
                <Combobox className="w-full" size="sm" align="end" ariaLabel="Conversation Engine"
                  value={settings.conversationEngine ?? 'auto'}
                  options={[
                    { value: 'auto', label: 'Auto', sublabel: 'Use realtime when supported, otherwise Continuous Voice' },
                    { value: 'continuous', label: 'Continuous Voice', sublabel: 'Chat voice settings and on-demand screenshots' },
                    { value: 'native', label: 'Native Realtime', sublabel: 'Gemini Live or OpenAI Realtime' },
                  ]}
                  onChange={value => void patchSettings({ conversationEngine: value as PilotSettingsDto['conversationEngine'] })}
                />
              </div>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Start Conversation in the Pilot bar to talk hands-free. Continuous Voice uses Chat’s microphone, speech detection, transcription and voice playback settings. Screenshots go to your vision backend or its configured vision proxy when needed.
            </p>
            {settings.conversationEngine !== 'continuous' && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="font-medium text-[12.5px]">Live Screen Backend</div>
                  <div className="w-64 max-w-full">
                    <Combobox className="w-full" size="sm" align="end" searchable ariaLabel="Live Screen Backend"
                      value={settings.liveProviderId ?? ''}
                      options={[
                        { value: '', label: 'Use Vision & Control Backend' },
                        ...providers.filter(p => p.isActive && p.hasApiKey && p.authMode === 'api_key' && ['openai', 'gemini'].includes(p.providerType))
                          .map(p => ({ value: p.id, label: p.name, sublabel: p.providerType === 'gemini' ? 'Gemini Live' : 'OpenAI Realtime' })),
                      ]}
                      onChange={value => void patchSettings({ liveProviderId: value || null })}
                    />
                  </div>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Add an OpenAI or Gemini API key in Settings → AI Backends. Native Realtime sends microphone audio and screen frames to this provider. Gemini receives periodic frames. OpenAI receives frames with requests and action results. One Window Only requires Continuous Voice.
                </p>
              </>
            )}
          </div>

          {/* Optional On-Device Vision Model (OpenSky on-device.js parity) */}
          <div className="p-3.5 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-[12.5px] inline-flex items-center gap-1.5">
                    <Cpu size={13} /> On-Device Vision Model (Optional, ~1.9 GB)
                  </span>
                  {localModel?.installed ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                      style={{ background: 'rgba(129, 201, 149, 0.14)', color: 'var(--success)' }}
                    >
                      <CheckCircle2 size={10} /> Ready{localModel.running ? ' · Running' : ''}
                    </span>
                  ) : localModel?.downloading || installingLocalModel ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                      style={{ background: 'var(--bg-active)', color: 'var(--text)' }}
                    >
                      <Loader2 size={10} className="animate-spin" />
                      {typeof localModel?.downloadProgress === 'number'
                        ? `${Math.round(localModel.downloadProgress * 100)}%`
                        : 'Downloading…'}
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px]"
                      style={{ background: 'var(--bg-active)', color: 'var(--text-muted)' }}
                    >
                      Optional · Not installed
                    </span>
                  )}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  OpenSky on-device mode: downloads <code className="font-mono text-[10.5px]">llama-server.exe</code> +{' '}
                  <code className="font-mono text-[10.5px]">Qwen3-VL-2B-Instruct (Q4_K_M)</code> (~1.93 GB, needs ≥8 GB RAM) to run screen vision 100% privately without any cloud API key.
                </div>
                {localModel?.dir && (
                  <div className="text-[10.5px] font-mono truncate" style={{ color: 'var(--text-dim)' }} title={localModel.dir}>
                    {localModel.dir}
                  </div>
                )}
                {localModel?.lastError && (
                  <div className="text-[11px]" style={{ color: 'var(--error)' }}>
                    {localModel.lastError}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {localModel?.downloading || installingLocalModel ? (
                  <button
                    type="button"
                    onClick={() => void handleCancelLocalModel()}
                    className="h-8 px-3 rounded-lg border inline-flex items-center gap-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    <X size={13} />
                    <span>Cancel</span>
                  </button>
                ) : localModel?.installed ? (
                  <>
                    {settings.providerId !== 'local:qwen3-vl-2b' && (
                      <button
                        type="button"
                        onClick={() => void patchSettings({ providerId: 'local:qwen3-vl-2b' })}
                        className="h-8 px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer"
                        style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      >
                        Use Offline Model
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={removingLocalModel}
                      onClick={() => void handleRemoveLocalModel()}
                      className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1 text-xs hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                      style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                      title="Delete ~1.9 GB local model files"
                    >
                      <Trash2 size={12} />
                      <span>{removingLocalModel ? 'Removing…' : 'Remove'}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleInstallLocalModel()}
                    className="h-8 px-3 rounded-lg border inline-flex items-center gap-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)', color: 'var(--text)' }}
                  >
                    <Download size={13} />
                    <span>Download (~1.9 GB)</span>
                  </button>
                )}
              </div>
            </div>

            {(localModel?.downloading || installingLocalModel) && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{localModel?.downloadStage || 'Downloading model files…'}</span>
                  <span className="font-mono tabular-nums">
                    {((localModel?.downloadedBytes ?? 0) / 1e9).toFixed(2)} / {((localModel?.totalBytes ?? 1_926_804_800) / 1e9).toFixed(2)} GB
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--bg)' }}>
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.max(2, Math.min(100, Math.round((localModel?.downloadProgress ?? 0.02) * 100)))}%`,
                      background: 'var(--accent)',
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section 2: Voice & Local Whisper */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Voice &amp; Local Whisper
        </div>
        <div className="rounded-xl border divide-y" style={{ ...cardStyle, ...dividerStyle }}>
          <div className="p-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-[12.5px]">Shared voice input and output</div>
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Speak Command and Continuous Voice use Chat’s transcription, language, microphone, speaker and voice output settings. Native Realtime uses the provider’s live voice.
              </p>
            </div>
            <button type="button" className="shrink-0 rounded-lg border px-3 py-1.5 text-xs hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }} onClick={onOpenAudio}>Voice &amp; Audio ↗</button>
          </div>
          <div className="p-3.5 flex items-center justify-between gap-4">
            <span className="font-medium text-[12.5px]">Enable microphone in Pilot</span>
            <Switch checked={settings.voiceMode !== 'off'} ariaLabel="Enable microphone in Pilot"
              onCheckedChange={enabled => void patchSettings({ voiceMode: enabled ? 'vcore-stt' : 'off' })} />
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Auto-start Live Conversation when Pilot opens</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Start Live Conversation immediately when you press {!settings.shortcut || settings.shortcut === 'Ctrl+Space' ? 'Ctrl+Shift+Space' : settings.shortcut}.
              </div>
            </div>
            <Switch
              checked={settings.listenOnOpen}
              ariaLabel="Auto-start Live Conversation when Pilot opens"
              onCheckedChange={(checked) => void patchSettings({ listenOnOpen: checked })}
            />
          </div>

          <div className="p-3.5">
            <WhisperModels status={whisper} onChange={setWhisper} />
          </div>
        </div>
      </section>

      {/* Section 3: Safety, Approvals & Display */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Safety, Approvals &amp; Display
        </div>
        <div className="rounded-xl border divide-y" style={{ ...cardStyle, ...dividerStyle }}>
          <div className="p-3.5 space-y-2.5">
            <div>
              <div className="font-medium text-[12.5px]">Ask before acting</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {ASK_BEFORE_OPTIONS.find((o) => o.value === settings.askBefore)?.hint}
              </div>
            </div>
            <div
              className="inline-flex rounded-lg border p-0.5 gap-0.5"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              {ASK_BEFORE_OPTIONS.map((opt) => {
                const active = settings.askBefore === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void patchSettings({ askBefore: opt.value })}
                    className="h-7 px-3 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer"
                    style={
                      active
                        ? { background: 'var(--bg-active)', color: 'var(--text)' }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Voice confirmations</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Approve actions, continue paused runs, send VCORE tasks, or cancel prompts by voice without clicking.
              </div>
            </div>
            <Switch
              checked={settings.voiceConfirmations ?? true}
              ariaLabel="Voice confirmations"
              onCheckedChange={(checked) => void patchSettings({ voiceConfirmations: checked })}
            />
          </div>

          <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Display to share</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Pin screenshots and overlay annotations to a specific monitor or follow your active cursor display.
              </div>
            </div>
            <div className="w-full sm:w-64 shrink-0">
              <Combobox
                className="w-full"
                value={settings.pinnedDisplayId ?? ''}
                options={displayOptions}
                size="sm"
                align="end"
                ariaLabel="Display to share"
                onChange={(val) => void patchSettings({ pinnedDisplayId: val || null })}
              />
            </div>
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">One window only</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Require &ldquo;use this window&rdquo; before sharing. Only native buttons, plain text and navigation keys are available. Live and recording are disabled.
              </div>
            </div>
            <Switch
              checked={settings.oneWindowOnly}
              ariaLabel="One window only"
              onCheckedChange={(checked) => void patchSettings({ oneWindowOnly: checked })}
            />
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Allow Access to VCORE System</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Let Pilot suggest agent tasks, reuse private helper threads and work in a thread you choose. Review before sending. Turning this off leaves existing tasks in Chat.
              </div>
            </div>
            <Switch checked={settings.allowVcoreSystem} ariaLabel="Allow Access to VCORE System"
              onCheckedChange={allowVcoreSystem => void patchSettings({ allowVcoreSystem })} />
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Share button names (Windows UI Automation)</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Improves click accuracy by sharing visible button labels and bounds. Password inputs and text field values are always skipped.
              </div>
            </div>
            <Switch
              checked={settings.shareButtonNames}
              ariaLabel="Share button names"
              onCheckedChange={(checked) => void patchSettings({ shareButtonNames: checked })}
            />
          </div>

          <div className="p-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Slower mouse pointer</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Move the overlay pointer smoothly before clicking so every action is easy to follow or interrupt.
              </div>
            </div>
            <Switch
              checked={settings.slowerMouse}
              ariaLabel="Slower mouse pointer"
              onCheckedChange={(checked) => void patchSettings({ slowerMouse: checked })}
            />
          </div>

          <div className="p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px]">Max steps before pause</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                How many agent rounds Pilot runs before pausing to ask &ldquo;Carry on&rdquo;.
              </div>
            </div>
            <Combobox
              size="sm"
              align="end"
              className="w-44 shrink-0"
              ariaLabel="Max steps before pause"
              value={String(settings.maxSteps ?? 50)}
              onChange={(v) => void patchSettings({ maxSteps: Number(v) })}
              options={[
                { value: '20', label: '20 steps', sublabel: 'Short tasks' },
                { value: '35', label: '35 steps', sublabel: 'Medium tasks' },
                { value: '50', label: '50 steps (Default)', sublabel: 'Balanced' },
                { value: '75', label: '75 steps', sublabel: 'Long workflows' },
                { value: '100', label: '100 steps', sublabel: 'Extended' },
                { value: '150', label: '150 steps', sublabel: 'Very long' },
                { value: '0', label: 'No limit (∞)', sublabel: 'Run until done or stopped (Esc)' },
              ]}
            />
          </div>

          <div className="p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-medium text-[12.5px]">Custom instructions</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Optional guidelines appended to VCORE Pilot&apos;s system prompt (up to 3,000 characters).
                </div>
              </div>
              {instructionsDraft !== (settings.customInstructions || '') && (
                <button
                  type="button"
                  onClick={() => void patchSettings({ customInstructions: instructionsDraft.slice(0, 3000) })}
                  className="h-7 px-2.5 rounded-lg text-[11px] font-medium cursor-pointer"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  Save instructions
                </button>
              )}
            </div>
            <textarea
              value={instructionsDraft}
              onChange={(e) => setInstructionsDraft(e.target.value.slice(0, 3000))}
              onBlur={() => {
                if (instructionsDraft !== (settings.customInstructions || '')) {
                  void patchSettings({ customInstructions: instructionsDraft.slice(0, 3000) });
                }
              }}
              rows={3}
              placeholder="e.g. Always reply concisely in Indonesian. Never close browser tabs without asking."
              className="w-full rounded-lg border px-3 py-2 text-xs resize-y"
            />
          </div>
        </div>
      </section>

      {/* Section 4: Saved Local Workflows & Offline Commands */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
            Local Workflows &amp; Instant Commands
          </div>
          <button
            type="button"
            onClick={() => setNewWfOpen((v) => !v)}
            className="h-6 px-2 rounded-md border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <Plus size={11} /> New workflow
          </button>
        </div>

        <div className="rounded-xl border divide-y" style={{ ...cardStyle, ...dividerStyle }}>
          {newWfOpen && (
            <div className="p-3.5 space-y-2.5" style={{ background: 'var(--bg-elevated)' }}>
              <div className="font-medium text-[12px]">Create Local Workflow</div>
              <input
                type="text"
                value={newWfName}
                onChange={(e) => setNewWfName(e.target.value)}
                placeholder="Workflow name (e.g. open morning tools)"
                className="w-full h-8 px-2.5 rounded-lg border text-xs"
              />
              <textarea
                value={newWfSteps}
                onChange={(e) => setNewWfSteps(e.target.value)}
                rows={4}
                placeholder={'One command per line (supports {{param}} placeholders):\nopen downloads\npress ctrl+l\ntype {{query}}\npress enter'}
                className="w-full px-2.5 py-2 rounded-lg border text-xs font-mono"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewWfOpen(false)}
                  className="h-7 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingWf}
                  onClick={() => void handleSaveWorkflow()}
                  className="h-7 px-3 rounded-lg text-[11px] font-medium disabled:opacity-50"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  {savingWf ? 'Saving…' : 'Save workflow'}
                </button>
              </div>
            </div>
          )}

          {workflows.length === 0 ? (
            <div className="p-4 flex items-center gap-2.5" style={{ color: 'var(--text-muted)' }}>
              <Workflow size={15} className="shrink-0 opacity-70" />
              <span>
                No local workflows saved yet. Create one above or say{' '}
                <code className="font-mono text-[11px]" style={{ color: 'var(--text)' }}>
                  learn workflow &lt;name&gt;
                </code>{' '}
                in VCORE Pilot.
              </span>
            </div>
          ) : (
            workflows.map((wf) => (
              <div key={wf.id} className="p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-[12.5px]">{wf.name}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{ background: 'var(--bg-active)', color: 'var(--text-muted)' }}
                    >
                      {wf.steps.length} step{wf.steps.length === 1 ? '' : 's'}
                    </span>
                    {wf.fields.map((f) => (
                      <span
                        key={f}
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono border"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      >
                        {`{{${f}}}`}
                      </span>
                    ))}
                  </div>
                  <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-dim)' }}>
                    {wf.steps.join(' → ')}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleRunWorkflow(wf.name)}
                    title={`Run "${wf.name}"`}
                    className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <Play size={11} /> Run
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteWorkflow(wf.name)}
                    title={`Delete "${wf.name}"`}
                    className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))
          )}

          {/* Built-in zero-LLM command reference */}
          <div className="p-3.5 space-y-2">
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Built-in offline commands (run locally in &lt;10 ms, zero AI cost)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {OFFLINE_COMMANDS.map((item) => (
                <div
                  key={item.cmd}
                  className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2"
                  style={{ borderColor: 'var(--border-muted)', background: 'var(--bg)' }}
                >
                  <code className="font-mono text-[11px] shrink-0" style={{ color: 'var(--text)' }}>
                    {item.cmd}
                  </code>
                  <span className="text-[10.5px] truncate text-right" style={{ color: 'var(--text-dim)' }} title={item.desc}>
                    {item.desc}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Section 5: Computer Check Diagnostics */}
      <section className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider px-0.5" style={{ color: 'var(--text-dim)' }}>
          Diagnostics
        </div>
        <div className="rounded-xl border divide-y" style={{ ...cardStyle, ...dividerStyle }}>
          <div className="p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-[12.5px] flex items-center gap-1.5">
                <ShieldCheck size={14} /> Computer Check
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Runs 5 local probes (Display/DPI, Screen Capture, UI Automation, Pointer, Voice/Whisper) without sending any data off-device.
              </div>
            </div>
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleRunDiagnostics()}
              className="h-8 px-3 rounded-lg border inline-flex items-center gap-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0 cursor-pointer"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)', color: 'var(--text)' }}
            >
              {checking ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>Run Computer Check</span>
            </button>
          </div>

          {probes && (
            <div className="p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {probes.map((p) => (
                <div
                  key={p.id}
                  className="p-2.5 rounded-lg border flex items-start gap-2.5"
                  style={{ borderColor: 'var(--border-muted)', background: 'var(--bg)' }}
                >
                  {p.ok ? (
                    <CheckCircle2 size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--success)' }} />
                  ) : (
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-[12px]">{p.label}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {p.detail}
                    </div>
                    {p.hint && (
                      <div className="text-[10.5px] flex items-center gap-1" style={{ color: 'var(--warning)' }}>
                        <ExternalLink size={10} className="shrink-0" />
                        <span>{p.hint}</span>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
