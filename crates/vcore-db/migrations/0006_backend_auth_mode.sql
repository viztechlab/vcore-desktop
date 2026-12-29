-- Auth mode support for AI backends and provider groups.
-- auth_mode: 'api_key' (existing behaviour) or 'oauth' (subscription sign-in).
-- oauth_json_encrypted holds the AES-256-GCM sealed OAuthCredential JSON;
-- oauth_account / oauth_expires_at are non-secret metadata for display.

ALTER TABLE ai_backend_configs ADD COLUMN auth_mode TEXT NOT NULL DEFAULT 'api_key';
ALTER TABLE ai_backend_configs ADD COLUMN oauth_json_encrypted TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN oauth_account TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN oauth_expires_at TEXT;

ALTER TABLE ai_provider_groups ADD COLUMN auth_mode TEXT NOT NULL DEFAULT 'api_key';
ALTER TABLE ai_provider_groups ADD COLUMN oauth_json_encrypted TEXT;
ALTER TABLE ai_provider_groups ADD COLUMN oauth_account TEXT;
ALTER TABLE ai_provider_groups ADD COLUMN oauth_expires_at TEXT;
