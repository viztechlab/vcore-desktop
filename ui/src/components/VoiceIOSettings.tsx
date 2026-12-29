import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { vcoreApi, type EdgeVoiceDto, type VoiceCapabilitiesDto } from '../lib/api';
import { listSystemVoices, OPENAI_TTS_VOICES, setVoicePrefs, VOICE_LANGUAGE_OPTIONS, type VoicePrefs } from '../lib/voice-engine';
import { Combobox } from './ui/Combobox';

export function VoiceIOSettings({ prefs, capabilities, children }: {
  prefs: VoicePrefs;
  capabilities?: VoiceCapabilitiesDto | null;
  children?: ReactNode;
}) {
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>(() => listSystemVoices());
  const [edgeVoices, setEdgeVoices] = useState<EdgeVoiceDto[]>([]);
  useEffect(() => {
    const loadVoices = () => setSystemVoices(listSystemVoices());
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    }
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
      }
    };
  }, []);
  useEffect(() => {
    if (prefs.ttsEngine !== 'edge_neural') return;
    void vcoreApi
      .getEdgeTtsVoices()
      .then((list) => {
        if (Array.isArray(list)) setEdgeVoices(list);
      })
      .catch(() => undefined);
  }, [prefs.ttsEngine]);

  const sttBackendOptions = useMemo(
    () => [
      { value: '', label: 'Auto (best audio backend)' },
      ...(capabilities?.sttBackends ?? []).map((b) => ({
        value: b.id,
        label: b.name,
        sublabel: `${b.modelId} · ${b.mode}`,
      })),
    ],
    [capabilities],
  );
  const installedLocalVoices = useMemo(
    () => (capabilities?.localTts?.voices ?? []).filter((v) => v.installed),
    [capabilities?.localTts?.voices],
  );
  const edgeVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches reply language)' },
      ...edgeVoices.map((v) => ({
        value: v.shortName,
        label: v.friendlyName,
        sublabel: `${v.locale}${v.gender ? ` · ${v.gender}` : ''}`,
      })),
    ],
    [edgeVoices],
  );
  const localVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches reply language)' },
      ...installedLocalVoices.map((v) => ({
        value: v.id,
        label: v.label,
        sublabel: `${v.language} · Offline`,
      })),
    ],
    [installedLocalVoices],
  );
  const systemVoiceOptions = useMemo(
    () => [
      { value: '', label: 'Auto (matches language)' },
      ...(prefs.ttsEngine === 'auto' ? installedLocalVoices : []).map((v) => ({
        value: `local:${v.id}`,
        label: v.label,
        sublabel: `${v.language} · Offline Neural`,
        group: 'Downloaded Offline Voices',
      })),
      ...systemVoices.slice(0, 80).map((v) => ({
        value: v.voiceURI,
        label: v.name.replace(/Microsoft |Google /g, ''),
        sublabel: v.lang,
        group: installedLocalVoices.length > 0 ? 'System Voices' : undefined,
      })),
    ],
    [installedLocalVoices, systemVoices, prefs.ttsEngine],
  );

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Language</div>
          <Combobox
            size="sm"
            className="w-full"
            searchable
            ariaLabel="Language"
            value={prefs.language}
            options={VOICE_LANGUAGE_OPTIONS}
            onChange={(v) => setVoicePrefs({ language: v })}
          />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>STT Engine</div>
          <Combobox
            size="sm"
            className="w-full"
            ariaLabel="Speech-to-Text engine"
            value={prefs.sttEngine}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'local_whisper', label: 'Local Whisper' },
              { value: 'backend', label: 'AI Backend' },
              { value: 'browser', label: 'Browser Speech' },
            ]}
            onChange={(v) => setVoicePrefs({ sttEngine: v as VoicePrefs['sttEngine'] })}
          />
        </div>
      </div>

      {children}
      {prefs.sttEngine !== 'browser' && prefs.sttEngine !== 'local_whisper' && sttBackendOptions.length > 1 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Transcription model</div>
          <Combobox
            size="sm"
            className="w-full"
            searchable
            value={prefs.sttBackendId}
            options={sttBackendOptions}
            onChange={(v) => setVoicePrefs({ sttBackendId: v })}
          />
        </div>
      )}

      {prefs.ttsEngine === 'backend' && Boolean(capabilities?.ttsBackends.length) && (
        <Combobox size="sm" className="w-full" ariaLabel="TTS backend" value={prefs.ttsBackendId}
          options={[{ value: '', label: 'Auto (TTS backend)' }, ...(capabilities?.ttsBackends ?? []).map(b => ({ value: b.id, label: b.name }))]}
          onChange={ttsBackendId => setVoicePrefs({ ttsBackendId })} />
      )}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Voice output</div>
          <Combobox
            size="sm"
            className="w-full"
            ariaLabel="Voice output engine"
            value={prefs.ttsEngine}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'edge_neural', label: 'Edge Neural (Free)' },
              { value: 'kokoro', label: 'Kokoro 82M (Offline)' },
              { value: 'local_piper', label: 'Offline Neural (Piper)' },
              { value: 'system', label: 'System Voices' },
              { value: 'backend', label: 'AI Voice (TTS)' },
            ]}
            onChange={(v) => setVoicePrefs({ ttsEngine: v as VoicePrefs['ttsEngine'] })}
          />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Speed</div>
          <Combobox
            size="sm"
            className="w-full"
            value={String(prefs.ttsSpeed)}
            options={[
              { value: '0.85', label: '0.85×' },
              { value: '1', label: '1.0× (Normal)' },
              { value: '1.15', label: '1.15×' },
              { value: '1.3', label: '1.3× (Fast)' },
            ]}
            onChange={(v) => setVoicePrefs({ ttsSpeed: Number(v) || 1.0 })}
          />
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
          {prefs.ttsEngine === 'backend'
            ? 'AI Voice'
            : prefs.ttsEngine === 'edge_neural'
              ? 'Edge Neural Voice'
              : prefs.ttsEngine === 'kokoro'
                ? 'Kokoro 82M Voice'
                : prefs.ttsEngine === 'local_piper'
                  ? 'Offline Neural Voice'
                  : 'Speaker Voice'}
        </div>
        {prefs.ttsEngine === 'edge_neural' ? (
          <Combobox
            size="sm"
            className="w-full"
            searchable
            searchPlaceholder="Search language or voice…"
            value={prefs.ttsEdgeVoice}
            options={edgeVoiceOptions}
            onChange={(v) => setVoicePrefs({ ttsEdgeVoice: v })}
          />
        ) : prefs.ttsEngine === 'kokoro' ? (
          <Combobox
            size="sm"
            className="w-full"
            searchable
            searchPlaceholder="Search Kokoro voice…"
            value={prefs.ttsKokoroVoice}
            options={(capabilities?.kokoroTts?.voices ?? []).map((v) => ({
              value: v.id,
              label: v.label,
              sublabel: `${v.language} · ${v.gender}`,
            }))}
            onChange={(v) => setVoicePrefs({ ttsKokoroVoice: v })}
          />
        ) : prefs.ttsEngine === 'local_piper' ? (
          <Combobox
            size="sm"
            className="w-full"
            searchable
            value={prefs.ttsLocalVoice}
            options={localVoiceOptions}
            onChange={(v) => setVoicePrefs({ ttsLocalVoice: v })}
          />
        ) : prefs.ttsEngine === 'backend' ? (
          <Combobox
            size="sm"
            className="w-full"
            value={prefs.ttsBackendVoice}
            options={OPENAI_TTS_VOICES}
            onChange={(v) => setVoicePrefs({ ttsBackendVoice: v })}
          />
        ) : (
          <Combobox
            size="sm"
            className="w-full"
            searchable
            value={prefs.ttsEngine === 'auto' && prefs.ttsLocalVoice ? `local:${prefs.ttsLocalVoice}` : prefs.ttsVoice}
            options={systemVoiceOptions}
            onChange={(v) => {
              if (v.startsWith('local:')) {
                setVoicePrefs({ ttsLocalVoice: v.slice('local:'.length), ttsVoice: '' });
              } else {
                setVoicePrefs({ ttsLocalVoice: '', ttsVoice: v });
              }
            }}
          />
        )}
      </div>

    </>
  );
}
