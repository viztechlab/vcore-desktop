import { useCommittedRef } from '../lib/use-committed-ref';
import { useEffect, useRef, useState } from 'react';
import { getVoicePrefs, setVoicePrefs, VOICE_PREFS_EVENT } from '../lib/voice-engine';
import { Combobox } from './ui/Combobox';

export function VoiceIdleSetting({ minutes }: { minutes: number }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div>
        <div className="font-medium">End voice after inactivity</div>
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Chat Voice Mode and Pilot Continuous Voice
        </div>
      </div>
      <Combobox ariaLabel="End voice after inactivity" className="w-32 shrink-0" size="sm" align="end"
        value={String(minutes)} options={[0, 1, 3, 5, 10, 15].map(n => ({
          value: String(n), label: n ? n + (n === 1 ? ' minute' : ' minutes') : 'Off',
        }))} onChange={v => setVoicePrefs({ idleMinutes: Number(v) })} />
    </div>
  );
}

// Hold expiry while classifying a possible utterance. Noise-only clips must not
// earn a new timeout. Accepted speech, agent work and playback reset the clock.
export function useVoiceIdle(mode: 'idle' | 'hold' | 'reset', onExpire: () => void) {
  const [minutes, setMinutes] = useState(() => getVoicePrefs().idleMinutes);
  const [seconds, setSeconds] = useState(0);
  const deadline = useRef(0);
  const expire = useCommittedRef(onExpire);
  const keep = () => { deadline.current = 0; setSeconds(0); };

  useEffect(() => {
    const sync = () => setMinutes(getVoicePrefs().idleMinutes);
    window.addEventListener(VOICE_PREFS_EVENT, sync);
    return () => window.removeEventListener(VOICE_PREFS_EVENT, sync);
  }, []);
  useEffect(() => { deadline.current = 0; }, [minutes]);
  const idleResetKey = `${minutes}|${mode}`;
  const [prevIdleResetKey, setPrevIdleResetKey] = useState(idleResetKey);
  if (prevIdleResetKey !== idleResetKey) {
    setPrevIdleResetKey(idleResetKey);
    if (!minutes || mode === 'reset' || mode === 'hold') setSeconds(0);
  }
  useEffect(() => {
    if (!minutes || mode === 'reset') { deadline.current = 0; return; }
    if (mode === 'hold') return;
    const check = () => {
      const now = Date.now();
      if (!deadline.current) deadline.current = now + minutes * 60000;
      const left = Math.ceil((deadline.current - now) / 1000);
      if (left <= 0) {
        keep();
        expire.current();
      } else setSeconds(left <= 15 ? left : 0);
    };
    const initTimer = window.setTimeout(check, 0);
    const timer = window.setInterval(check, 1000);
    return () => { window.clearTimeout(initTimer); window.clearInterval(timer); };
  }, [expire, mode, minutes]);

  return seconds ? (
    <button type="button" onClick={keep} className="text-xs font-medium underline underline-offset-2 whitespace-nowrap"
      style={{ color: 'var(--text)' }} title="Keep voice mode open">Stay connected ({seconds}s)</button>
  ) : null;
}
