-- Migrate OpenCode Zen default base URL from legacy /zen/v1 to OpenCode's current /inference/* endpoints.
UPDATE ai_backend_configs
SET base_url = 'https://opencode.ai/inference/openai/v1'
WHERE provider_type = 'opencode_zen'
  AND api_type IN ('chat-completions', 'responses')
  AND rtrim(base_url, '/') = 'https://opencode.ai/zen/v1';

UPDATE ai_backend_configs
SET base_url = 'https://opencode.ai/inference/anthropic/v1'
WHERE provider_type = 'opencode_zen'
  AND api_type = 'anthropic'
  AND rtrim(base_url, '/') = 'https://opencode.ai/zen/v1';
