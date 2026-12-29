-- Sync built-in OpenCode Zen free backends with the current OpenChamber /
-- OpenCode Zen free catalogue (https://opencode.ai/zen/v1/models, free = $0).
--
-- Fresh databases get the full list from `crates/vcore-db/src/seed.rs` AFTER
-- migrations run; every statement here is guarded by the presence of an
-- original seeded row, so on a fresh database this file is a no-op.
-- Existing databases are upgraded idempotently and custom user backends are
-- never touched.

-- Refresh metadata on the original seeded rows.
UPDATE ai_backend_configs SET
    name = 'OpenCode Zen · DeepSeek V4.1 Flash 1214 (Free)',
    model_id = 'deepseek-v4.1-flash-free',
    is_vision = 1,
    supports_pdf = 0,
    supports_audio = 0,
    supports_video = 0,
    max_tokens = 8192,
    context_window = 200000,
    fallback_backend_ids_json = '["zen-muse-ember-free","zen-mimo-free","zen-big-pickle-free"]',
    comments = 'Default free OpenCode Zen model (works without API key; add key in Settings to raise rate limits).',
    is_active = 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'zen-deepseek-free'
  AND EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

UPDATE ai_backend_configs SET
    name = 'OpenCode Zen · MiMo-V2.6-Flash (Free)',
    model_id = 'mimo-v2.6-flash-free',
    is_vision = 1,
    supports_audio = 1,
    supports_video = 1,
    max_tokens = 8192,
    context_window = 200000,
    comments = 'Free multimodal (text, image, audio, video) model via OpenCode Zen.',
    is_active = 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'zen-mimo-free'
  AND EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

UPDATE ai_backend_configs SET
    name = 'OpenCode Zen · Big Pickle (Free)',
    model_id = 'big-pickle',
    is_vision = 0,
    max_tokens = 8192,
    context_window = 200000,
    fallback_backend_ids_json = '["zen-mimo-free","zen-deepseek-free"]',
    comments = 'Free reasoning model via OpenCode Zen (no API key required).',
    is_active = 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'zen-big-pickle-free'
  AND EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

-- Add the rest of the free OpenCode Zen catalogue.
INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-muse-ember-free', 'opencode-zen-muse-ember', 'OpenCode Zen · Muse Ember 1.1 (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'muse-ember-1.1-free',
    1, 1, 0, 1, 0, 8192, 1048576, 0.2, 1, 120000,
    NULL, 'Free long-context multimodal model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-subq-savant-free', 'opencode-zen-subq-savant', 'OpenCode Zen · SubQ Savant 1.4 (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'subq-savant-1.4-free',
    1, 1, 0, 0, 0, 8192, 4194304, 0.2, 1, 120000,
    NULL, 'Free 4M-context multimodal model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-flint-free', 'opencode-zen-flint', 'OpenCode Zen · Flint 1.1 (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'flint-v1.1-free',
    0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
    NULL, 'Free text model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-hy4-flash-free', 'opencode-zen-hy4-flash', 'OpenCode Zen · Hy4 Flash (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'hy4-flash-free',
    1, 0, 0, 0, 0, 8192, 1048576, 0.2, 1, 120000,
    NULL, 'Free 1M-context vision model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-iceman-free', 'opencode-zen-iceman', 'OpenCode Zen · Iceman (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'iceman-free',
    0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
    NULL, 'Free text model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-nemotron-super-vl-free', 'opencode-zen-nemotron-super-vl', 'OpenCode Zen · Nemotron 3.5 Super VL (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'nemotron-3.5-super-vl-free',
    1, 0, 0, 0, 0, 8192, 1048576, 0.2, 1, 120000,
    NULL, 'Free Nemotron vision-language model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

INSERT OR IGNORE INTO ai_backend_configs (
    id, code, name, provider_type, api_type, base_url, use_full_url, model_id,
    is_vision, supports_pdf, supports_audio, supports_video, supports_image_gen,
    max_tokens, context_window, temperature, retry_count, timeout_ms,
    fallback_backend_ids_json, comments, is_active, is_default, created_at, updated_at
)
SELECT
    'zen-nemotron-lightning-free', 'opencode-zen-nemotron-lightning', 'OpenCode Zen · Nemotron 3.5 Lightning (Free)',
    'opencode_zen', 'chat-completions', 'https://opencode.ai/zen/v1', 0, 'nemotron-3.5-lightning-free',
    0, 0, 0, 0, 0, 8192, 262144, 0.2, 1, 120000,
    NULL, 'Free fast text model via OpenCode Zen.',
    1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

-- OpenChamber parity: DeepSeek V4.1 Flash 1214 Free is the default Zen free
-- model. Only move the default when the current one is one of our seeded free
-- rows (a user-selected custom default is preserved).
UPDATE ai_backend_configs
SET is_default = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE is_default = 1
  AND id IN ('zen-big-pickle-free', 'zen-mimo-free', 'zen-deepseek-free')
  AND EXISTS (SELECT 1 FROM ai_backend_configs WHERE id = 'zen-big-pickle-free');

UPDATE ai_backend_configs
SET is_default = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'zen-deepseek-free'
  AND NOT EXISTS (SELECT 1 FROM ai_backend_configs WHERE is_default = 1);
