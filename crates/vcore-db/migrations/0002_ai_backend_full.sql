-- Full DPCORE AI Backend fields: code, active flag, comments, default instruction,
-- granular thinking_level, and multimodal proxy backend routing columns.

ALTER TABLE ai_backend_configs ADD COLUMN code TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_backend_configs ADD COLUMN default_instruction TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN comments TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN thinking_level TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN vision_proxy_backend_id TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN pdf_proxy_backend_id TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN audio_proxy_backend_id TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN video_proxy_backend_id TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN image_gen_proxy_backend_id TEXT;
ALTER TABLE ai_backend_configs ADD COLUMN video_gen_proxy_backend_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_backend_configs_code
    ON ai_backend_configs(code)
    WHERE code IS NOT NULL;
