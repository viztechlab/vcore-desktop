-- Muse Ember 1.1 supports native audio (WAV/MP3) in addition to image, PDF and video
-- (verified live on OpenCode Responses API with `input_audio.audio_url`).
UPDATE ai_backend_configs
SET supports_audio = 1
WHERE model_id IN ('muse-ember-1.1', 'muse-ember-1.1-free')
  AND supports_audio = 0
  AND audio_proxy_backend_id IS NULL;
