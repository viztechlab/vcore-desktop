-- Per-user favorite games and save state screenshot thumbnails.
CREATE TABLE IF NOT EXISTS arcade_user_favorites (
    owner TEXT NOT NULL,
    game TEXT NOT NULL,
    added INTEGER NOT NULL,
    PRIMARY KEY (owner, game)
);

ALTER TABLE arcade_user_states ADD COLUMN thumb TEXT;
