-- OpenAI Codex models draw through the hosted `image_generation` tool, so the
-- Image Gen Tool gate belongs ON by default for every row on that provider.
-- Rows created before the capability preset knew this stayed OFF.
UPDATE ai_backend_configs
SET supports_image_gen = 1
WHERE provider_type = 'openai_codex' AND COALESCE(supports_image_gen, 0) = 0;
