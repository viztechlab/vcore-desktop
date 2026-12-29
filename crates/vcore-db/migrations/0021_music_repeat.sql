ALTER TABLE channel_player ADD COLUMN repeat_mode TEXT NOT NULL DEFAULT 'off'
    CHECK (repeat_mode IN ('off','one','all'));
