-- Existing uploads remain private to their channel.
ALTER TABLE channel_assets ADD COLUMN global_music INTEGER NOT NULL DEFAULT 0;
CREATE INDEX channel_global_music ON channel_assets(id) WHERE global_music=1;
