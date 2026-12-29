-- Provider connection groups (1 API key / base URL -> many models),
-- while keeping standalone 1-1 `ai_backend_configs` rows (group_id IS NULL) intact.

CREATE TABLE IF NOT EXISTS ai_provider_groups (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    api_type TEXT NOT NULL DEFAULT 'chat-completions',
    base_url TEXT,
    use_full_url INTEGER NOT NULL DEFAULT 0,
    api_key_encrypted TEXT,
    custom_headers_json TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

ALTER TABLE ai_backend_configs ADD COLUMN group_id TEXT REFERENCES ai_provider_groups(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_ai_backend_configs_group_id
    ON ai_backend_configs(group_id)
    WHERE group_id IS NOT NULL;
