import { useEffect, useState } from 'react';
import { Download, FolderOpen, RotateCcw } from 'lucide-react';
import { isTauriDesktop } from '../lib/tauri';
import {
  getAskDownloadLocation,
  getDefaultDownloadDir,
  getDownloadDir,
  pickDownloadDirectory,
  setAskDownloadLocation,
  setDownloadDir,
} from '../lib/downloads';
import { queueDesktopPref } from '../lib/desktop-prefs';
import { toast } from '../lib/toast';
import { Switch } from './ui/Switch';

/**
 * Settings section for downloads: where files are saved, whether the native
 * Save As dialog asks first, and the system default folder. Stored per device
 * in localStorage and synced to desktop_prefs.
 */
export function DownloadSettings() {
  const [dir, setDir] = useState(() => getDownloadDir());
  const [ask, setAsk] = useState(() => getAskDownloadLocation());
  const [defaultDir, setDefaultDir] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getDefaultDownloadDir().then(setDefaultDir);
  }, []);

  useEffect(() => {
    const onPrefs = () => {
      setDir(getDownloadDir());
      setAsk(getAskDownloadLocation());
    };
    window.addEventListener('vcore:prefs-changed', onPrefs);
    return () => window.removeEventListener('vcore:prefs-changed', onPrefs);
  }, []);

  const update = (value: string, persist = true) => {
    setDir(value);
    setDownloadDir(value);
    if (persist) queueDesktopPref('downloadDir', value.trim());
  };

  const updateAsk = (next: boolean) => {
    setAsk(next);
    setAskDownloadLocation(next);
    queueDesktopPref('askDownloadLocation', next);
  };

  const browse = async () => {
    setBusy(true);
    try {
      const picked = await pickDownloadDirectory();
      if (picked) {
        update(picked);
        toast.success('Download folder updated', picked);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 text-xs">
      <div>
        <h2 className="text-base font-semibold tracking-tight flex items-center gap-1.5">
          <Download size={15} /> Downloads
        </h2>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {ask
            ? 'Every download opens the native Save As dialog immediately, starting in this folder, then confirms where the file landed.'
            : 'Downloads save directly into this folder without asking; duplicate names get a number instead of overwriting.'}
        </p>
      </div>
      <div
        className="p-4 rounded-xl border space-y-3"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="font-medium" style={{ color: 'var(--text)' }}>
              Ask where to save each download
            </div>
            <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {ask
                ? 'On: each download shows the native Save As dialog so you can pick the folder and file name.'
                : 'Off: files are written straight into the folder below (or system Downloads when empty) with the suggested name.'}
            </p>
          </div>
          <Switch
            checked={ask}
            onCheckedChange={updateAsk}
            ariaLabel="Ask where to save each download"
          />
        </div>
        <label className="block space-y-1.5">
          <span className="font-medium" style={{ color: 'var(--text)' }}>
            Download folder
          </span>
          <div className="flex items-center gap-2">
            <input
              className="flex-1 h-8 px-2.5 rounded-lg border font-mono outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={dir}
              placeholder={defaultDir || 'System Downloads folder'}
              onChange={(e) => update(e.target.value)}
              spellCheck={false}
            />
            {isTauriDesktop() && (
              <button
                type="button"
                disabled={busy}
                className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border)' }}
                onClick={() => void browse()}
              >
                <FolderOpen size={13} /> Browse…
              </button>
            )}
            <button
              type="button"
              className="h-8 px-2.5 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }}
              onClick={() => {
                update('');
                toast.info('Using the system Downloads folder');
              }}
            >
              <RotateCcw size={13} /> Default
            </button>
          </div>
        </label>
        <p style={{ color: 'var(--text-muted)' }}>
          {dir.trim() ? (
            <>
              {ask ? 'Save As dialogs start in' : 'Files are saved into'}{' '}
              <span className="font-mono">{dir.trim()}</span>.
            </>
          ) : (
            <>
              Leave empty to use the system Downloads folder
              {defaultDir ? (
                <>
                  {' '}
                  (<span className="font-mono">{defaultDir}</span>)
                </>
              ) : null}
              .
            </>
          )}
          {!isTauriDesktop() &&
            ' The native Save As dialog is available in the desktop app; this browser window uses its own download flow.'}
        </p>
      </div>
    </section>
  );
}
