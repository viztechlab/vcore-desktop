-- Hy4 flash was renamed to Hy4.1 flash upstream (model id stays `hy4-flash-free`).
-- Update the untouched seeded backend display name so the model is searchable as
-- "Hy4.1 Flash" in the picker; a user-renamed backend keeps its custom name.
UPDATE ai_backend_configs
SET name = 'OpenCode Zen · Hy4.1 Flash (Free)',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'zen-hy4-flash-free'
  AND name = 'OpenCode Zen · Hy4 Flash (Free)';
