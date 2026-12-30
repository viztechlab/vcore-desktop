import { useCommittedRef } from '../lib/use-committed-ref';
import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, Trash2 } from 'lucide-react';
import { pilotApi, type LocalWhisperStatusDto } from '../lib/pilot-api';
import { toast } from '../lib/toast';

export function WhisperModels({ status, onChange }: {
  status?: LocalWhisperStatusDto | null;
  onChange: (status: LocalWhisperStatusDto) => void;
}) {
  const [installingWhisper, setInstallingWhisper] = useState(false);
  const update = useCommittedRef(onChange);
  useEffect(() => {
    if (!installingWhisper && !status?.downloading) return;
    const timer = window.setInterval(() => {
      void pilotApi
        .getWhisperStatus()
        .then((st) => {
          update.current(st);
          if (!st.downloading) {
            setInstallingWhisper(false);
            if (st.installed && !st.lastError) toast.success('Local Whisper is ready for Record Audio & Voice Mode.');
            else if (st.lastError) toast.error(st.lastError);
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [update, installingWhisper, status?.downloading]);

  async function handleInstallLocalWhisper(modelId?: string) {
    setInstallingWhisper(true);
    try {
      const st = await pilotApi.installWhisper(modelId);
      update.current(st);
      if (!st.downloading) {
        setInstallingWhisper(false);
        if (st.installed && !st.lastError) toast.success('Local Whisper model installed and active.');
        else if (st.lastError) toast.error(st.lastError);
      }
    } catch (e) {
      setInstallingWhisper(false);
      toast.error(e instanceof Error ? e.message : 'Failed to download Local Whisper');
    }
  }

  async function handleSelectLocalWhisperModel(modelId: string) {
    try {
      const st = await pilotApi.selectWhisperModel(modelId);
      update.current(st);
      toast.success(`Switched Local Whisper to ${st.modelName}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to switch Whisper model');
    }
  }

  async function handleRemoveLocalWhisperModel(modelId: string) {
    try {
      const st = await pilotApi.removeWhisperModel(modelId);
      update.current(st);
      toast.success('Whisper model removed.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to remove Whisper model');
    }
  }

  return (
          <div
            className="sm:col-span-2 px-3 py-2.5 rounded-lg border space-y-2.5"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 font-medium flex-wrap" style={{ color: 'var(--text)' }}>
                  <span>Local Whisper Offline STT</span>
                  {status?.installed && (
                    <span className="inline-flex items-center gap-1 text-[10.5px]" style={{ color: 'var(--success)' }}>
                      <CheckCircle2 size={11} /> Active: {status.modelName}
                    </span>
                  )}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Shared by Chat and Pilot. Runs offline. For Indonesian &amp; Auto-detect, <strong>Small Multilingual (~190 MB)</strong> or <strong>Large v3 Turbo</strong> is recommended.
                </div>
              </div>
              {!(status?.models && status.models.length > 0) && (
                <button
                  type="button"
                  disabled={installingWhisper || Boolean(status?.downloading)}
                  onClick={() => void handleInstallLocalWhisper()}
                  className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0 cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                >
                  {installingWhisper || status?.downloading ? (
                    <>
                      <Loader2 size={11} className="animate-spin" />
                      <span>
                        Downloading
                        {typeof status?.downloadProgress === 'number'
                          ? ` ${Math.round(status.downloadProgress * 100)}%`
                          : '…'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download size={11} />
                      <span>Download (~190 MB)</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {status?.models && status.models.length > 0 && (
              <div className="space-y-1.5">
                {status.models.map((m) => {
                  const isDownloadingThis =
                    Boolean(status?.downloading) &&
                    status?.downloadingModelId === m.id;
                  const anyDownloading = installingWhisper || Boolean(status?.downloading);
                  return (
                    <div
                      key={m.id}
                      className="px-2.5 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2"
                      style={{
                        borderColor: m.active ? 'var(--border-strong)' : 'var(--border-muted)',
                        background: m.active ? 'var(--bg-subtle)' : 'transparent',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-medium text-[11.5px]" style={{ color: 'var(--text)' }}>
                            {m.label}
                          </span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                            ~{m.sizeMb} MB
                          </span>
                          {m.active && (
                            <span
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                              style={{ background: 'var(--bg-hover)', color: 'var(--success)' }}
                            >
                              <CheckCircle2 size={10} /> Active
                            </span>
                          )}
                          {!m.active && m.installed && (
                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              Downloaded
                            </span>
                          )}
                        </div>
                        <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {m.description}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isDownloadingThis ? (
                          <span className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                            <Loader2 size={11} className="animate-spin" />
                            <span>
                              {typeof status?.downloadProgress === 'number'
                                ? `${Math.round(status.downloadProgress * 100)}%`
                                : 'Downloading…'}
                            </span>
                          </span>
                        ) : m.installed ? (
                          <>
                            {!m.active && (
                              <button
                                type="button"
                                disabled={anyDownloading}
                                onClick={() => void handleSelectLocalWhisperModel(m.id)}
                                className="h-7 px-2.5 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                                style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                              >
                                Use
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={anyDownloading}
                              onClick={() => void handleRemoveLocalWhisperModel(m.id)}
                              className="h-7 w-7 rounded-lg border inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                              title={`Remove ${m.fileName}`}
                              aria-label={`Remove ${m.label}`}
                            >
                              <Trash2 size={11} />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={anyDownloading}
                            onClick={() => void handleInstallLocalWhisper(m.id)}
                            className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                          >
                            <Download size={11} />
                            <span>Download</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

  );
}
