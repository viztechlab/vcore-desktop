import { useState } from 'react';
import { LogIn, RefreshCw, ShieldCheck, Unplug } from 'lucide-react';
import {
  AuthMode,
  PROVIDER_CATALOG,
  providerAuthModes,
  providerOAuthLabel,
  providerTypeLabel,
} from '../lib/providerCatalog';
import { OAuthSignInDialog } from './OAuthSignInDialog';
import { ProviderMark } from './ProviderMark';

interface AuthModeFieldsProps {
  providerType: string;
  authMode: AuthMode;
  onAuthModeChange: (mode: AuthMode) => void;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  onClearApiKey: () => void;
  clearApiKey: boolean;
  hasExistingKey: boolean;
  hasExistingOAuth?: boolean;
  oauthAccount?: string | null;
  oauthExpiresAt?: string | null;
  oauthAttemptId?: string | null;
  onOAuthAttemptChange: (
    attemptId: string | null,
    account?: string | null,
    expiresAt?: string | null,
  ) => void;
  onClearStoredOAuth?: () => void;
  serverOnline?: boolean;
  variant?: 'panel' | 'modal';
}

function formatExpiry(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Authentication mode picker: API key (existing behaviour) or OAuth sign-in for
 * providers that support subscription sign-in (Anthropic Claude Pro/Max,
 * OpenAI Codex / ChatGPT Plus/Pro, GitHub Copilot).
 */
export function AuthModeFields({
  providerType,
  authMode,
  onAuthModeChange,
  apiKey,
  onApiKeyChange,
  onClearApiKey,
  clearApiKey,
  hasExistingKey,
  hasExistingOAuth = false,
  oauthAccount,
  oauthExpiresAt,
  oauthAttemptId,
  onOAuthAttemptChange,
  onClearStoredOAuth,
  serverOnline = true,
}: AuthModeFieldsProps) {
  const modes = providerAuthModes(providerType);
  const supportsOAuth = modes.includes('oauth');
  const methodLabel = providerOAuthLabel(providerType) || 'OAuth';
  const catalogEntry = PROVIDER_CATALOG.find((p) => p.value === providerType);
  const keyOptional = catalogEntry?.keyOptional ?? false;
  const inputBg = 'var(--input-bg)';

  const [dialogOpen, setDialogOpen] = useState(false);
  const [attemptAccount, setAttemptAccount] = useState<string | null>(null);
  const [attemptExpiry, setAttemptExpiry] = useState<string | null>(null);

  const oauthResetKey = `${oauthAttemptId ?? ''}|${providerType}`;
  const [prevOauthResetKey, setPrevOauthResetKey] = useState(oauthResetKey);
  if (prevOauthResetKey !== oauthResetKey) {
    setPrevOauthResetKey(oauthResetKey);
    if (!oauthAttemptId) {
      setAttemptAccount(null);
      setAttemptExpiry(null);
    }
  }

  const connected = Boolean(oauthAttemptId || hasExistingOAuth);
  const accountLabel = attemptAccount || oauthAccount || null;
  const expiryLabel = formatExpiry(attemptExpiry || (oauthAttemptId ? null : oauthExpiresAt));

  const handleSignOut = () => {
    setAttemptAccount(null);
    setAttemptExpiry(null);
    if (oauthAttemptId) {
      onOAuthAttemptChange(null);
    }
    if (hasExistingOAuth) {
      onClearStoredOAuth?.();
    }
  };

  if (providerType === 'opencode_local') {
    return (
      <div
        className="rounded-lg border px-3 py-2 text-[11px]"
        style={{
          borderColor: 'var(--border)',
          background: 'var(--bg-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        Powered by the bundled local <code className="font-mono">opencode-cli</code> server - no API key required for OpenCode Free models.
      </div>
    );
  }

  const keyBlock = (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
          API Key{' '}
          {providerType === 'opencode_zen'
            ? '(Optional - shared free tier)'
            : providerType === 'opencode_go'
              ? '(Required - OpenCode Go subscription key)'
              : keyOptional
                ? '(Optional)'
                : '(AES-256-GCM)'}
        </span>
        {hasExistingKey && !clearApiKey && (
          <button
            type="button"
            className="text-[11px] hover:underline"
            style={{ color: 'var(--error)' }}
            onClick={onClearApiKey}
          >
            Clear saved key
          </button>
        )}
      </div>
      <input
        type="password"
        className="w-full h-8 px-2.5 rounded-lg border outline-none"
        style={{ background: inputBg, borderColor: 'var(--input-border)' }}
        placeholder={
          hasExistingKey && !clearApiKey
            ? 'Encrypted key saved (leave blank to keep)'
            : providerType === 'opencode_zen'
              ? 'Optional - blank uses the shared free tier (may hit 429)'
              : providerType === 'opencode_go'
                ? 'Paste your OpenCode Go API key'
                : 'sk-...'
        }
        value={apiKey}
        onChange={(e) => onApiKeyChange(e.target.value)}
      />
    </div>
  );

  if (!supportsOAuth) {
    return keyBlock;
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
          Authentication
        </span>
        <div
          role="tablist"
          aria-label="Authentication mode"
          className="inline-flex items-center gap-0.5 rounded-lg border p-0.5"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          {modes.map((mode) => {
            const active = authMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={active}
                className="h-6 rounded-md px-2 text-[10.5px] font-medium transition-colors"
                style={
                  active
                    ? { background: 'var(--bg-elevated)', color: 'var(--text)', boxShadow: 'var(--oc-elevation-button)' }
                    : { background: 'transparent', color: 'var(--text-muted)' }
                }
                onClick={() => onAuthModeChange(mode)}
              >
                {mode === 'oauth' ? 'OAuth' : 'API Key'}
              </button>
            );
          })}
        </div>
      </div>

      {authMode === 'oauth' ? (
        connected ? (
          <div
            className="rounded-lg border px-2.5 py-2 space-y-2"
            style={{
              borderColor: 'color-mix(in srgb, var(--success) 40%, transparent)',
              background: 'color-mix(in srgb, var(--success) 9%, transparent)',
            }}
          >
            <div className="flex items-start gap-2 min-w-0">
              <ShieldCheck size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--success)' }} />
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] font-medium" style={{ color: 'var(--text)' }}>
                  Signed in{accountLabel ? ` as ${accountLabel}` : ''}
                </div>
                <div className="truncate text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  {methodLabel} · OAuth{expiryLabel ? ` · token valid until ${expiryLabel}` : ' · renews automatically'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                onClick={() => setDialogOpen(true)}
              >
                <RefreshCw size={11} /> Reconnect
              </button>
              <button
                type="button"
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--error)' }}
                onClick={handleSignOut}
              >
                <Unplug size={11} /> Sign out
              </button>
            </div>
          </div>
        ) : (
          <div
            className="rounded-lg border px-2.5 py-2 space-y-2"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <div className="text-[10.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Use your {methodLabel} subscription instead of an API key. A browser window opens to finish sign-in.
            </div>
            <button
              type="button"
              className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-[11.5px] font-medium disabled:opacity-50"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              disabled={!serverOnline}
              onClick={() => setDialogOpen(true)}
            >
              <ProviderMark providerType={providerType} size={13} variant="plain" />
              <LogIn size={12} /> Sign in with {methodLabel}
            </button>
          </div>
        )
      ) : (
        keyBlock
      )}

      <OAuthSignInDialog
        open={dialogOpen}
        providerType={providerType}
        providerLabel={providerTypeLabel(providerType)}
        methodLabel={methodLabel}
        onClose={() => setDialogOpen(false)}
        onConnected={(attemptId, account, expiresAt) => {
          setAttemptAccount(account ?? null);
          setAttemptExpiry(expiresAt ?? null);
          onOAuthAttemptChange(attemptId, account ?? null, expiresAt ?? null);
          setDialogOpen(false);
        }}
      />
    </div>
  );
}
