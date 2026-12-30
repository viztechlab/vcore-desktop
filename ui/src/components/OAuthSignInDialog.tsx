import { useCommittedRef } from '../lib/use-committed-ref';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle, Check, Copy, ExternalLink, Loader2, ShieldCheck, X,
} from 'lucide-react';
import { OAuthStartResult, vcoreApi } from '../lib/api';
import { isTauriDesktop, nativeBrowser } from '../lib/tauri';
import { ProviderMark } from './ProviderMark';

interface OAuthSignInDialogProps {
  open: boolean;
  providerType: string;
  providerLabel: string;
  methodLabel: string;
  onClose: () => void;
  onConnected: (attemptId: string, account?: string | null, expiresAt?: string | null) => void;
}

function openSignInUrl(url: string) {
  if (!url) return;
  if (isTauriDesktop()) {
    void nativeBrowser.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function OAuthSignInDialog({
  open,
  providerType,
  providerLabel,
  methodLabel,
  onClose,
  onConnected,
}: OAuthSignInDialogProps) {
  const [start, setStart] = useState<OAuthStartResult | null>(null);
  const [starting, setStarting] = useState(true);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  const attemptIdRef = useRef<string | null>(null);
  const completedRef = useRef(false);
  const onConnectedRef = useCommittedRef(onConnected);
  const onCloseRef = useCommittedRef(onClose);

  const handleCancel = useCallback(() => {
    const id = attemptIdRef.current;
    if (id && !completedRef.current) {
      void vcoreApi.oauthCancel(id).catch(() => undefined);
    }
    attemptIdRef.current = null;
    onCloseRef.current();
  }, [onCloseRef]);

  const oauthKey = `${open ? 1 : 0}|${providerType}`;
  const [prevOauthKey, setPrevOauthKey] = useState('');
  if (prevOauthKey !== oauthKey) {
    setPrevOauthKey(oauthKey);
    if (open) {
      setStart(null);
      setStarting(true);
      setComplete(false);
      setError(null);
      setCodeInput('');
      setCopied(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: number | null = null;
    let polling = false;
    attemptIdRef.current = null;
    completedRef.current = false;

    const finish = (attemptId: string, account?: string | null, expiresAt?: string | null) => {
      if (completedRef.current || disposed) return;
      completedRef.current = true;
      setComplete(true);
      onConnectedRef.current(attemptId, account ?? null, expiresAt ?? null);
    };

    vcoreApi
      .oauthStart(providerType)
      .then((res) => {
        if (disposed) {
          void vcoreApi.oauthCancel(res.attemptId).catch(() => undefined);
          return;
        }
        attemptIdRef.current = res.attemptId;
        setStart(res);
        setStarting(false);
        if (res.url) openSignInUrl(res.url);
        if (res.mode === 'auto' || res.mode === 'poll') {
          const interval = res.mode === 'poll' ? Math.max(3000, res.intervalMs || 5000) : 1500;
          const tick = async () => {
            if (disposed || polling || completedRef.current) return;
            polling = true;
            try {
              const st = await vcoreApi.oauthStatus(res.attemptId);
              if (disposed) return;
              if (st.status === 'complete') {
                finish(res.attemptId, st.oauthAccount, st.oauthExpiresAt);
                return;
              }
              if (st.status === 'failed') {
                setError(st.message || 'OAuth sign-in failed.');
                return;
              }
            } catch {
              // transient network issue: keep polling
            } finally {
              polling = false;
            }
            if (!disposed && !completedRef.current) {
              timer = window.setTimeout(tick, interval);
            }
          };
          timer = window.setTimeout(tick, interval);
        }
      })
      .catch((e) => {
        if (disposed) return;
        setStarting(false);
        setError(e instanceof Error ? e.message : 'Could not start OAuth sign-in.');
      });

    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      const id = attemptIdRef.current;
      if (id && !completedRef.current) {
        void vcoreApi.oauthCancel(id).catch(() => undefined);
      }
      attemptIdRef.current = null;
    };
  }, [onConnectedRef, open, providerType]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleCancel();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, handleCancel]);

  if (!open) return null;

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const submitCode = async () => {
    const id = attemptIdRef.current;
    const code = codeInput.trim();
    if (!id || !code || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const st = await vcoreApi.oauthSubmitCode(id, code);
      if (st.status === 'complete') {
        completedRef.current = true;
        setComplete(true);
        onConnectedRef.current(id, st.oauthAccount ?? null, st.oauthExpiresAt ?? null);
      } else if (st.status === 'failed') {
        setError(st.message || 'OAuth sign-in failed. Check the code and try again.');
      } else {
        setError('Still waiting for authorization. Finish signing in, then paste the code again.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not submit the code.');
    } finally {
      setSubmitting(false);
    }
  };

  const failed = Boolean(error) && !complete;
  const isDeviceFlow = start?.mode === 'poll';
  const isCodeFlow = start?.mode === 'code';
  const canPaste = Boolean(start?.paste) || isCodeFlow;
  const showWaiting = !complete && !failed && !starting;

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
      style={{ background: 'rgba(0, 0, 0, 0.55)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Sign in with ${methodLabel}`}
        className="w-full max-w-[27rem] rounded-2xl border overflow-hidden oc-surface-floating"
        style={{ borderColor: 'var(--oc-edge-strong)' }}
      >
        <div
          className="flex items-center gap-2.5 px-4 py-3 border-b"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <ProviderMark providerType={providerType} size={30} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold">Sign in with {methodLabel}</div>
            <div className="truncate text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
              {providerLabel} · OAuth
            </div>
          </div>
          <button
            type="button"
            className="rounded-md p-1 hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            title="Close"
            aria-label="Close"
            onClick={handleCancel}
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4 text-xs" style={{ background: 'var(--bg)' }}>
          {starting && (
            <div className="flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={14} className="animate-spin" /> Preparing sign-in…
            </div>
          )}

          {start && (
            <>
              <p className="leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {start.instructions}
              </p>

              {isDeviceFlow && start.userCode && (
                <div
                  className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                >
                  <span className="font-mono text-[17px] font-semibold tracking-wider" style={{ color: 'var(--text)' }}>
                    {start.userCode}
                  </span>
                  <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                    onClick={() => copyText(start.userCode || '')}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    {copied ? 'Copied' : 'Copy code'}
                  </button>
                </div>
              )}

              {start.url && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-medium"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                    onClick={() => openSignInUrl(start.url)}
                  >
                    <ExternalLink size={13} /> Open sign-in page
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    title="Copy sign-in link"
                    onClick={() => copyText(start.url)}
                  >
                    <Copy size={12} />
                  </button>
                </div>
              )}

              {canPaste && !complete && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    {isCodeFlow ? 'Authorization code' : 'Redirect URL or code (if the browser did not return automatically)'}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      className="h-8 min-w-0 flex-1 rounded-lg border px-2.5 font-mono text-[11px] outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      placeholder={isCodeFlow ? 'Paste code (e.g. abc123#state)' : 'Paste http://localhost:1455/auth/callback?code=…'}
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitCode();
                      }}
                      disabled={submitting}
                    />
                    <button
                      type="button"
                      className="inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[11px] font-medium disabled:opacity-50"
                      style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      onClick={() => void submitCode()}
                      disabled={submitting || !codeInput.trim()}
                    >
                      {submitting ? <Loader2 size={12} className="animate-spin" /> : null}
                      Connect
                    </button>
                  </div>
                </div>
              )}

              {complete ? (
                <div
                  className="flex items-center gap-2 rounded-lg border px-3 py-2.5"
                  style={{
                    borderColor: 'color-mix(in srgb, var(--success) 45%, transparent)',
                    background: 'color-mix(in srgb, var(--success) 12%, transparent)',
                    color: 'var(--success)',
                  }}
                >
                  <ShieldCheck size={15} /> Signed in. You can close this window.
                </div>
              ) : failed ? (
                <div
                  className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11px]"
                  style={{
                    borderColor: 'color-mix(in srgb, var(--error) 45%, transparent)',
                    background: 'color-mix(in srgb, var(--error) 10%, transparent)',
                    color: 'var(--error)',
                  }}
                >
                  <AlertCircle size={14} className="mt-px shrink-0" />
                  <span className="break-words">{error}</span>
                </div>
              ) : showWaiting && (start.mode === 'auto' || start.mode === 'poll') ? (
                <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={13} className="animate-spin" />
                  {isDeviceFlow ? 'Waiting for GitHub authorization…' : 'Waiting for the browser sign-in to finish…'}
                </div>
              ) : null}
            </>
          )}

          {failed && !start && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11px]"
              style={{
                borderColor: 'color-mix(in srgb, var(--error) 45%, transparent)',
                background: 'color-mix(in srgb, var(--error) 10%, transparent)',
                color: 'var(--error)',
              }}
            >
              <AlertCircle size={14} className="mt-px shrink-0" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

        <div
          className="flex items-center justify-end gap-2 border-t px-4 py-3"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            className="h-8 rounded-lg border px-3 text-xs hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            onClick={handleCancel}
          >
            {complete ? 'Done' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
