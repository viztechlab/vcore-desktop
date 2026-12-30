import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, FileAudio, Loader2, Settings2, X } from 'lucide-react';
import type { VoiceCapabilitiesDto } from '../lib/api';
import {
  BrowserSpeechSession,
  WavAudioCapture,
  formatDurationClock,
  getVoicePrefs,
  playVoiceCue,
  transcribeRecording,
  type CapturedWavResult,
} from '../lib/voice-engine';

interface AudioRecordBarProps {
  activeProviderId?: string;
  capabilities: VoiceCapabilitiesDto | null;
  canAttachAudio: boolean;
  onTranscribed: (text: string, autoSend: boolean) => void;
  onAttachAudio?: (file: File) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
}

const WAVE_BAR_COUNT = 44;

/**
 * Antigravity-style inline composer audio recorder:
 * - Real-time scrolling amplitude waveform bars + tabular timer
 * - Optional live interim transcript preview
 * - Cancel (Esc), Attach raw WAV, or Confirm & Transcribe (Enter)
 */
export function AudioRecordBar({
  activeProviderId,
  capabilities,
  canAttachAudio,
  onTranscribed,
  onAttachAudio,
  onOpenSettings,
  onClose,
}: AudioRecordBarProps) {
  const [phase, setPhase] = useState<'starting' | 'recording' | 'transcribing' | 'error'>('starting');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [interimText, setInterimText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [savedClip, setSavedClip] = useState<CapturedWavResult | null>(null);

  const captureRef = useRef<WavAudioCapture | null>(null);
  const browserSttRef = useRef<BrowserSpeechSession | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const historyRef = useRef<number[]>(Array.from({ length: WAVE_BAR_COUNT }, () => 0.06));
  const rafRef = useRef<number>(0);
  const lastSampleAtRef = useRef<number>(0);
  const closedRef = useRef(false);

  const cleanupStreams = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    browserSttRef.current?.abort();
    browserSttRef.current = null;
    captureRef.current?.close();
    captureRef.current = null;
  }, []);

  // Start microphone capture immediately on mount
  useEffect(() => {
    closedRef.current = false;
    let active = true;

    const boot = async () => {
      try {
        const cap = new WavAudioCapture();
        await cap.start({ immediateCapture: true });
        if (!active || closedRef.current) {
          cap.close();
          return;
        }
        captureRef.current = cap;
        setPhase('recording');
        void playVoiceCue('start');

        // Run browser speech recognition in parallel for live interim captions (silently ignored if unavailable)
        const prefs = getVoicePrefs();
        if (prefs.sttEngine !== 'backend') {
          const stt = new BrowserSpeechSession();
          const ok = stt.start({
            language: prefs.language || undefined,
            onUpdate: (full) => {
              if (active) setInterimText(full);
            },
          });
          if (ok) browserSttRef.current = stt;
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(
          /notallowed|permission|denied/i.test(msg)
            ? 'Microphone permission denied. Allow microphone access in your OS/browser settings.'
            : msg || 'Could not access microphone.',
        );
        setPhase('error');
      }
    };

    void boot();

    return () => {
      active = false;
      closedRef.current = true;
      cleanupStreams();
    };
  }, [cleanupStreams]);

  // 60fps scrolling waveform bars + elapsed clock
  useEffect(() => {
    if (phase !== 'recording') return;

    const tick = (now: number) => {
      const cap = captureRef.current;
      if (!cap) return;

      setElapsedMs(cap.getElapsedMs());

      // Push a new scrolling bar every ~55ms for crisp Antigravity waveform motion
      if (now - lastSampleAtRef.current >= 55) {
        lastSampleAtRef.current = now;
        const level = cap.getLevel();
        const shaped = Math.min(1, Math.max(0.06, Math.pow(level, 0.72)));
        const hist = historyRef.current;
        hist.push(shaped);
        if (hist.length > WAVE_BAR_COUNT) hist.shift();
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(1, Math.round(rect.width * dpr));
        const h = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, w, h);
          const style = getComputedStyle(canvas);
          const barColor = style.color || '#e4e4e7';
          const hist = historyRef.current;
          const gap = 2.5 * dpr;
          const barW = Math.max(2 * dpr, (w - gap * (WAVE_BAR_COUNT - 1)) / WAVE_BAR_COUNT);
          const midY = h / 2;

          for (let i = 0; i < hist.length; i++) {
            const amp = hist[i];
            const barH = Math.max(3 * dpr, amp * (h - 4 * dpr));
            const x = i * (barW + gap);
            const y = midY - barH / 2;
            const alpha = 0.35 + (i / hist.length) * 0.65;
            ctx.globalAlpha = Math.min(1, alpha * (0.5 + amp * 0.6));
            ctx.fillStyle = barColor;
            ctx.beginPath();
            const r = Math.min(barW / 2, barH / 2);
            ctx.roundRect(x, y, barW, barH, r);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [phase]);

  const handleCancel = useCallback(() => {
    cleanupStreams();
    void playVoiceCue('stop');
    onClose();
  }, [cleanupStreams, onClose]);

  const makeClipFile = (clip: CapturedWavResult): File => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(11, 19);
    return new File([clip.blob], `voice-recording-${stamp}.wav`, { type: 'audio/wav' });
  };

  const handleAttachRaw = useCallback(async () => {
    if (!onAttachAudio) return;
    let clip = savedClip;
    if (!clip && captureRef.current) {
      browserSttRef.current?.abort();
      browserSttRef.current = null;
      clip = await captureRef.current.stopAndEncode();
      captureRef.current = null;
    }
    if (clip) {
      onAttachAudio(makeClipFile(clip));
      void playVoiceCue('send');
    }
    onClose();
  }, [onAttachAudio, onClose, savedClip]);

  const handleConfirm = useCallback(async () => {
    if (phase !== 'recording' || !captureRef.current) return;
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const browserTranscript = browserSttRef.current?.stop() ?? '';
    browserSttRef.current = null;

    setPhase('transcribing');
    const clip = await captureRef.current.stopAndEncode();
    captureRef.current = null;

    if (!clip || clip.durationMs < 220) {
      setErrorMsg('Recording was too short. Hold or speak a little longer.');
      setPhase('error');
      return;
    }
    setSavedClip(clip);

    try {
      const result = await transcribeRecording({
        wavBase64: clip.base64,
        browserTranscript,
        activeProviderId,
        capabilities,
      });
      if (closedRef.current) return;
      if (!result.text) {
        setErrorMsg('No speech detected in the recording.');
        setPhase('error');
        return;
      }
      void playVoiceCue('send');
      onTranscribed(result.text, getVoicePrefs().autoSendRecord);
      onClose();
    } catch (err) {
      if (closedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  }, [activeProviderId, capabilities, onClose, onTranscribed, phase]);

  // Keyboard shortcuts while recording: Esc = cancel, Enter = stop & transcribe
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
      } else if (e.key === 'Enter' && !e.shiftKey && phase === 'recording') {
        e.preventDefault();
        e.stopPropagation();
        void handleConfirm();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleCancel, handleConfirm, phase]);

  if (phase === 'error') {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
        style={{
          borderColor: 'color-mix(in srgb, var(--error) 40%, var(--border))',
          background: 'color-mix(in srgb, var(--error) 7%, var(--bg))',
          color: 'var(--text)',
        }}
        role="alert"
      >
        <div className="min-w-0 flex-1 text-[11.5px] leading-snug" style={{ color: 'var(--error)' }}>
          {errorMsg}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {savedClip && canAttachAudio && onAttachAudio && (
            <button
              type="button"
              onClick={() => void handleAttachRaw()}
              className="h-7 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)', color: 'var(--text)' }}
              title="Attach the recorded WAV audio directly to your message"
            >
              <FileAudio size={12} />
              <span>Attach audio</span>
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="h-7 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
            >
              <Settings2 size={12} />
              <span>Settings</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCancel}
            className="h-7 w-7 rounded-full flex items-center justify-center border hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            aria-label="Dismiss"
            title="Dismiss"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-1.5 rounded-xl border px-3 py-2"
      style={{
        borderColor: 'var(--border-strong)',
        background: 'var(--bg)',
      }}
    >
      <div className="flex items-center gap-2.5">
        {phase === 'transcribing' || phase === 'starting' ? (
          <div className="flex items-center gap-2 min-w-0 flex-1 h-7 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={14} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate font-medium">
              {phase === 'starting' ? 'Opening microphone…' : 'Transcribing audio…'}
            </span>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className="w-2 h-2 rounded-full animate-pulse"
                style={{ background: '#ef4444' }}
                aria-hidden="true"
              />
              <span
                className="font-mono text-[11.5px] font-medium tabular-nums select-none w-9"
                style={{ color: 'var(--text)' }}
              >
                {formatDurationClock(elapsedMs)}
              </span>
            </div>

            <div className="flex-1 min-w-[80px] h-7 flex items-center overflow-hidden">
              <canvas
                ref={canvasRef}
                className="w-full h-7 block"
                style={{ color: 'var(--text)' }}
                aria-hidden="true"
              />
            </div>
          </>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          {phase === 'recording' && canAttachAudio && onAttachAudio && (
            <button
              type="button"
              onClick={() => void handleAttachRaw()}
              className="h-7 w-7 rounded-full flex items-center justify-center border hover:bg-[var(--bg-hover)] transition-colors"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              title="Attach raw WAV audio to message instead of transcribing"
              aria-label="Attach audio clip"
            >
              <FileAudio size={13} />
            </button>
          )}

          <button
            type="button"
            onClick={handleCancel}
            className="h-7 w-7 rounded-full flex items-center justify-center border hover:bg-[var(--bg-hover)] transition-colors"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            title="Cancel recording (Esc)"
            aria-label="Cancel recording"
          >
            <X size={13} />
          </button>

          <button
            type="button"
            disabled={phase !== 'recording'}
            onClick={() => void handleConfirm()}
            className="h-7 w-7 rounded-full flex items-center justify-center transition-colors disabled:opacity-40"
            style={{
              background: 'var(--btn-primary-bg)',
              color: 'var(--btn-primary-fg)',
            }}
            title="Stop & transcribe (Enter)"
            aria-label="Stop and transcribe"
          >
            <Check size={14} />
          </button>
        </div>
      </div>

      {phase === 'recording' && interimText && (
        <div
          className="text-[11.5px] leading-snug line-clamp-2 px-0.5"
          style={{ color: 'var(--text-muted)' }}
        >
          {interimText}
        </div>
      )}
    </div>
  );
}
