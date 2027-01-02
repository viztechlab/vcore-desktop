-- Track per-user ownership on AI backends and provider groups so HOST mode
-- users have private "My AI Backends" by default and can explicitly share
-- individual backends or provider groups via cowork_share_grants.
ALTER TABLE ai_backend_configs ADD COLUMN owner_user_id TEXT;
ALTER TABLE ai_provider_groups ADD COLUMN owner_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_backend_configs_owner ON ai_backend_configs(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_ai_provider_groups_owner ON ai_provider_groups(owner_user_id);
