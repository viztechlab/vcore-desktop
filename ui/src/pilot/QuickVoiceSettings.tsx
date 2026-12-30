import { sortedCopy } from '../lib/array-order';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { VoiceIdleSetting } from '../components/VoiceIdle';
import { VoiceIOSettings } from '../components/VoiceIOSettings';
import { Combobox, type ComboboxOption } from '../components/ui/Combobox';
import { Switch } from '../components/ui/Switch';
import { getVoicePrefs, setVoicePrefs, VOICE_PREFS_EVENT, type VadSensitivity } from '../lib/voice-engine';
import { AUDIO_PREFS_EVENT, getAudioPrefs, listAudioDevices, setAudioPrefs, type AudioDeviceLists } from '../lib/audio-devices';
import { vcoreApi, type ProviderDto, type VoiceCapabilitiesDto } from '../lib/api';
import { pilotApi, type LocalVisionStatusDto, type PilotSettingsDto } from '../lib/pilot-api';

function Choice({ label, value, options, onChange, disabled, searchable }: {
  label: string; value: string; options: ComboboxOption[]; onChange: (value: string) => void; disabled?: boolean; searchable?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{label}</div>
      <Combobox className="w-full" size="sm" ariaLabel={label} value={value} options={options} searchable={searchable}
        disabled={disabled} onChange={onChange} />
    </div>
  );
}

const deviceOptions = (list: AudioDeviceLists['inputs']) => [
  { value: '', label: 'System default' },
  ...list.map(d => ({ value: d.deviceId, label: d.label })),
];

export function QuickVoiceSettings({ settings, update, active, native, belowBackend }: {
  settings: PilotSettingsDto; update: (patch: Partial<PilotSettingsDto>) => void;
  active: boolean; native: boolean; belowBackend?: ReactNode;
}) {
  const [prefs, setPrefs] = useState(getVoicePrefs);
  const [audio, setAudio] = useState(getAudioPrefs);
  const [devices, setDevices] = useState<AudioDeviceLists>();
  const [caps, setCaps] = useState<VoiceCapabilitiesDto>();
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [localModel, setLocalModel] = useState<LocalVisionStatusDto | null>(null);
  useEffect(() => {
    const sync = () => { setPrefs(getVoicePrefs()); setAudio(getAudioPrefs()); };
    const refresh = () => void listAudioDevices().then(setDevices).catch(() => {});
    refresh();
    void vcoreApi.getVoiceCapabilities().then(setCaps).catch(() => {});
    void vcoreApi.listProviders().then(setProviders).catch(() => {});
    void pilotApi.getLocalModelStatus().then(setLocalModel).catch(() => {});
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    window.addEventListener(VOICE_PREFS_EVENT, sync);
    window.addEventListener(AUDIO_PREFS_EVENT, sync);
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', refresh);
      window.removeEventListener(VOICE_PREFS_EVENT, sync);
      window.removeEventListener(AUDIO_PREFS_EVENT, sync);
    };
  }, []);
  const providerOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = [
      { value: '', label: 'Auto (Default AI Backend)', sublabel: 'Uses your workspace default vision backend' },
      {
        value: 'local:qwen3-vl-2b',
        label: 'On-Device - Qwen3-VL 2B',
        sublabel: 'Runs privately on this PC via llama-server',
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
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="font-medium">Interrupt when speaking</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Speak loudly or press Space while Pilot works or speaks.</div>
        </div>
        <Switch ariaLabel="Interrupt when speaking" checked={prefs.bargeIn} onCheckedChange={bargeIn => setVoicePrefs({ bargeIn })} />
      </div>
      {!native && (
        <div className="grid grid-cols-2 gap-2">
          <Choice label="Mic sensitivity" value={prefs.vadSensitivity}
            options={['Low', 'Medium', 'High'].map(label => ({ label, value: label.toLowerCase() }))}
            onChange={v => setVoicePrefs({ vadSensitivity: v as VadSensitivity })} />
          <Choice label="Send after silence" value={String(prefs.vadSilenceMs)}
            options={sortedCopy(new Set([600, 900, 1300, 1800, 2500, prefs.vadSilenceMs]), (a,b) => a-b)
              .map(ms => ({ label: ms / 1000 + ' s', value: String(ms) }))}
            onChange={v => setVoicePrefs({ vadSilenceMs: Number(v) })} />
          <div className="flex gap-2 justify-between items-center pt-4">
            Sound cues
            <Switch ariaLabel="Sound cues" checked={prefs.soundCues} onCheckedChange={soundCues => setVoicePrefs({ soundCues })} />
          </div>
        </div>
      )}
      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {native ? 'Native Realtime handles speech detection and voice playback.' : 'Continuous Voice shares these settings with Chat.'}
      </p>
      {!native && <VoiceIdleSetting minutes={prefs.idleMinutes} />}
      {!native && <VoiceIOSettings prefs={prefs} capabilities={caps} />}
      <div className="border-t pt-2 space-y-2" style={{ borderColor: 'var(--border)' }}>
        <div className="font-medium">{active ? 'End the session to change setup' : 'Conversation setup'}</div>
        <Choice label="AI Backend" disabled={active} value={settings.providerId ?? ''}
          options={providerOptions} searchable
          onChange={v => update({ providerId: v || null })} />
        {belowBackend}
        <div className="grid grid-cols-2 gap-2">
          <Choice label="Conversation Engine" disabled={active} value={settings.conversationEngine ?? 'auto'}
            options={[{ value: 'auto', label: 'Auto' }, { value: 'continuous', label: 'Continuous Voice' }, { value: 'native', label: 'Native Realtime' }]}
            onChange={v => update({ conversationEngine: v as PilotSettingsDto['conversationEngine'] })} />
          {settings.conversationEngine !== 'continuous' &&
            <Choice label="Live Screen Backend" disabled={active} value={settings.liveProviderId ?? ''}
              options={[{ value: '', label: 'Use vision backend' }, ...(caps?.liveBackends ?? []).map(p => ({ value: p.id, label: p.name, sublabel: p.providerType }))]}
              onChange={v => update({ liveProviderId: v || null })} />}
          {devices && <>
            <Choice label="Microphone" disabled={active} value={audio.inputId} options={deviceOptions(devices.inputs)}
              onChange={inputId => setAudioPrefs({ inputId })} />
            {devices.canSelectOutput && <Choice label="Speaker" disabled={active} value={audio.outputId} options={deviceOptions(devices.outputs)}
              onChange={outputId => setAudioPrefs({ outputId })} />}
          </>}
        </div>
      </div>
    </>
  );
}
