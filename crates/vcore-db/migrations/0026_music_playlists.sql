ALTER TABLE channel_assets ADD COLUMN music_mood TEXT;
ALTER TABLE channel_player ADD COLUMN shuffle INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_player ADD COLUMN playlist TEXT NOT NULL DEFAULT 'all';
