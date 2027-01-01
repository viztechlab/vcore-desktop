ALTER TABLE ai_provider_groups ADD COLUMN agy_default_mode TEXT
    CHECK (agy_default_mode IN ('native', 'mcp', 'hybrid'));
