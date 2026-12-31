import { req } from '../lib/api';
import { useState, useEffect } from 'react';
import { Volume2 } from 'lucide-react';
import { isTauriDesktop } from '../lib/tauri';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';
import { queueDesktopPref } from '../lib/desktop-prefs';
import {
  NOTIFICATION_SOUND_OPTIONS,
  playNotificationSound,
  type NotificationSoundId,
} from '../lib/notification-sound';

const labels = {
  enabled: 'Enable desktop notifications',
  soundEnabled: 'Play notification sounds',
  teams: 'New Team messages',
  mentions: 'Mentions and task assignments',
  agents: 'Assistant finished',
  questions: 'Questions and permission requests',
  errors: 'Assistant errors',
  focused: 'Also notify while Cowork is focused',
  preview: 'Include message previews',
};

type SoundPrefs = {
  soundAgents: NotificationSoundId;
  soundQuestions: NotificationSoundId;
  soundErrors: NotificationSoundId;
  soundTeams: NotificationSoundId;
};

type NotifPrefs = Record<keyof typeof labels, boolean> & SoundPrefs;

const defaults: NotifPrefs = {
  enabled: true,
  soundEnabled: true,
  teams: true,
  mentions: true,
  agents: true,
  questions: true,
  errors: true,
  focused: false,
  preview: false,
  soundAgents: 'staplebops-01',
  soundQuestions: 'bip-bop-01',
  soundErrors: 'nope-01',
  soundTeams: 'alert-01',
};

const SOUND_ROWS: Array<{ key: keyof SoundPrefs; label: string }> = [
  { key: 'soundAgents', label: 'Assistant finished' },
  { key: 'soundQuestions', label: 'Questions & permissions' },
  { key: 'soundErrors', label: 'Assistant errors' },
  { key: 'soundTeams', label: 'Team messages & mentions' },
];

const key = 'vcore.notifications.v1';
function prefs(): NotifPrefs {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
  } catch {
    return defaults;
  }
}

function soundForKind(p: NotifPrefs, kind: keyof typeof labels): NotificationSoundId {
  if (kind === 'errors') return p.soundErrors;
  if (kind === 'questions') return p.soundQuestions;
  if (kind === 'teams' || kind === 'mentions') return p.soundTeams;
  return p.soundAgents;
}

async function show(title: string, body: string, target?: NotificationTarget) {
  if (isTauriDesktop())
    return window.__TAURI_INTERNALS__!.invoke('desktop_notification', {
      title,
      body,
      threadId: target?.threadId ?? null,
      roomId: target?.roomId ?? null,
    });
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted')
    throw new Error('Enable notifications for this app first.');
  const n = new Notification(title, { body });
  // Browser fallback: same contract as the Tauri toast - clicking focuses the
  // app and asks it to open the thread/room that produced the notification.
  n.onclick = () => {
    window.focus();
    if (target) window.dispatchEvent(new CustomEvent('vcore:notification-activate', { detail: target }));
    n.close();
  };
}

/** What the notification should open when clicked. */
export type NotificationTarget = {
  threadId?: string;
  roomId?: string;
};

export function notifyDesktop(
  kind: keyof typeof labels,
  title: string,
  body: string,
  target?: NotificationTarget,
) {
  const p = prefs();
  if (!p[kind]) return;
  if (localStorage.getItem('vcore.mail') === '1')
    void req('/api/notifications/send', {
      method: 'POST',
      body: JSON.stringify({
        kind,
        title,
        body: p.preview && body ? body : 'Open VCORE Cowork for details.',
      }),
    }).catch((e) => localStorage.setItem('vcore.mail.error', String(e)));
  if (!p.focused && document.hasFocus()) return;
  if (p.soundEnabled) playNotificationSound(soundForKind(p, kind));
  if (!p.enabled) return;
  void show(title, p.preview ? body : 'Open VCORE Cowork for details.', target).catch(() => {});
}

export function NotificationSettings() {
  const [options, set] = useState(prefs),
    [message, status] = useState('');
  useEffect(() => {
    const onPrefs = () => set(prefs());
    window.addEventListener('vcore:prefs-changed', onPrefs);
    return () => window.removeEventListener('vcore:prefs-changed', onPrefs);
  }, []);

  function updatePrefs(next: NotifPrefs) {
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
    queueDesktopPref('notifications', next);
  }

  async function test() {
    try {
      if (options.soundEnabled) playNotificationSound(options.soundAgents);
      if (!isTauriDesktop() && typeof Notification !== 'undefined' && Notification.permission === 'default')
        await Notification.requestPermission();
      await show('VCORE Cowork', 'Desktop notifications are ready.');
      status('Sent to the system notification center.');
    } catch (e) {
      status(String(e));
    }
  }
  return (
    <section className="space-y-3 text-xs">
      <h2 className="font-semibold text-base">Notifications</h2>
      <p className="text-[var(--text-muted)]">
        Applies to this device while Cowork is running. Message previews are hidden by default.
      </p>
      {Object.entries(labels).map(([name, label]) => (
        <div
          key={name}
          className="flex items-center justify-between border-b border-[var(--border-muted)] py-2.5"
        >
          <span>{label}</span>
          <Switch
            checked={Boolean(options[name as keyof typeof labels])}
            ariaLabel={label}
            onCheckedChange={(checked) => {
              const next = { ...options, [name]: checked };
              updatePrefs(next);
              if (name === 'enabled' && next.enabled) void test();
            }}
          />
        </div>
      ))}

      {options.soundEnabled && (
        <div className="pt-2 space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Sound effects
          </div>
          {SOUND_ROWS.map((row) => (
            <div
              key={row.key}
              className="flex items-center justify-between gap-3 border-b border-[var(--border-muted)] py-2"
            >
              <span className="truncate">{row.label}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <Combobox
                  size="sm"
                  className="w-44"
                  value={options[row.key]}
                  options={NOTIFICATION_SOUND_OPTIONS}
                  onChange={(val) => {
                    const id = val as NotificationSoundId;
                    updatePrefs({ ...options, [row.key]: id });
                    playNotificationSound(id);
                  }}
                />
                <button
                  type="button"
                  title="Preview sound"
                  aria-label={`Preview sound for ${row.label}`}
                  disabled={options[row.key] === 'none'}
                  onClick={() => playNotificationSound(options[row.key])}
                  className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)' }}
                >
                  <Volume2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={test}
          className="px-3 py-1.5 rounded-lg border font-medium hover:bg-[var(--bg-hover)] transition-colors"
          style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
        >
          Send test notification
        </button>
        {message && <span className="text-[var(--text-muted)]">{message}</span>}
      </div>
      <MailSettings />
    </section>
  );
}

const initial = {
  enabled: false,
  host: '',
  port: 465,
  tls: 'tls',
  user: '',
  password: '',
  from: '',
  to: '',
  saved: false,
};
function MailSettings() {
  const [data, set] = useState(initial),
    [note, status] = useState(localStorage.getItem('vcore.mail.error') || ''),
    [busy, wait] = useState(false);
  const path = '/api/notifications/mail';
  useEffect(() => {
    const loadMail = () => req<typeof initial>(path)
      .then((v) => set({ ...initial, ...v }))
      .catch((e) => status(String(e)));
    loadMail();
    const onPrefs = () => { void loadMail(); };
    window.addEventListener('vcore:prefs-changed', onPrefs);
    return () => window.removeEventListener('vcore:prefs-changed', onPrefs);
  }, []);
  async function save(test: boolean) {
    wait(true);
    try {
      const v = await req<typeof initial>(path, { method: 'POST', body: JSON.stringify(data) });
      set({ ...initial, ...v });
      localStorage.setItem('vcore.mail', v.enabled ? '1' : '0');
      queueDesktopPref('mailEnabled', v.enabled === true);
      if (test)
        await req('/api/notifications/send', {
          method: 'POST',
          body: JSON.stringify({
            kind: 'test',
            title: 'Email notifications',
            body: 'VCORE Cowork is connected to your SMTP server.',
          }),
        });
      localStorage.removeItem('vcore.mail.error');
      status(test ? 'Test accepted by the SMTP server.' : 'Email settings saved.');
    } catch (e) {
      status(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset disabled={busy} className="vc-channel space-y-3">
      <h3 className="text-base font-semibold">Email notifications</h3>
      <label>
        <input
          type="checkbox"
          checked={data.enabled}
          onChange={(e) => set({ ...data, enabled: e.target.checked })}
        />{' '}
        Send email for selected categories, even when desktop alerts are off
      </label>
      <div className="grid grid-cols-2 gap-3">
        {(['host', 'port', 'user', 'password', 'from', 'to'] as const).map((k, i) => (
          <label key={k} className="flex flex-col gap-1">
            {['SMTP host', 'Port', 'Username', 'App password', 'Sender address', 'Recipient address'][i]}
            <input
              type={k === 'password' ? 'password' : k === 'port' ? 'number' : 'text'}
              placeholder={k === 'password' && data.saved ? 'Saved · leave blank to keep' : ''}
              value={data[k]}
              onChange={(e) => set({ ...data, [k]: k === 'port' ? Number(e.target.value) : e.target.value })}
            />
          </label>
        ))}
      </div>
      <div className="vc-row">
        <Combobox
          value={data.tls}
          options={[
            { value: 'tls', label: 'TLS' },
            { value: 'starttls', label: 'STARTTLS' },
          ]}
          onChange={(v) => set({ ...data, tls: v, port: v === 'tls' ? 465 : 587 })}
          size="sm"
          ariaLabel="SMTP encryption"
        />
        <button onClick={() => save(false)}>Save email</button>
        <button disabled={!data.enabled} onClick={() => save(true)}>
          Save and send test
        </button>
      </div>
      <p>{note}</p>
    </fieldset>
  );
}
