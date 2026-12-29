CREATE TABLE music_sessions (
  team TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}'
);
ALTER TABLE channel_assets ADD COLUMN music_info TEXT;
ALTER TABLE channel_assets ADD COLUMN music_cover TEXT;
ALTER TABLE channel_assets ADD COLUMN music_hash TEXT;
CREATE UNIQUE INDEX music_duplicates ON channel_assets(
  CASE WHEN global_music=1 THEN '' ELSE team END, music_hash
) WHERE music=1 AND complete=1 AND music_hash IS NOT NULL;
