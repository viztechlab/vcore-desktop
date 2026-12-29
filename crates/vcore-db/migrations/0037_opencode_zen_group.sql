-- Group default OpenCode Zen Free backends under one managed provider group
-- so a single OAuth sign-in (or API key) applies to all Zen Free models.
INSERT OR IGNORE INTO ai_provider_groups (
    id, name, provider_type, api_type, base_url, use_full_url,
    auth_mode, is_active, created_at, updated_at
)
SELECT
    'grp-opencode-zen-free',
    'OpenCode Zen (Free / Console)',
    'opencode_zen',
    'chat-completions',
    'https://opencode.ai/inference/openai/v1',
    0,
    'api_key',
    1,
    datetime('now'),
    datetime('now')
WHERE EXISTS (
    SELECT 1 FROM ai_backend_configs
    WHERE provider_type = 'opencode_zen'
      AND id LIKE 'zen-%-free'
      AND group_id IS NULL
);

UPDATE ai_backend_configs
SET group_id = 'grp-opencode-zen-free'
WHERE provider_type = 'opencode_zen'
  AND id LIKE 'zen-%-free'
  AND group_id IS NULL
  AND EXISTS (
      SELECT 1 FROM ai_provider_groups WHERE id = 'grp-opencode-zen-free'
  );
