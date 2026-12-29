-- Per-user hidden messages ("Delete for me" in DM & Team channels, WhatsApp parity)
CREATE TABLE IF NOT EXISTS cowork_message_hidden (
    message_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cowork_message_hidden_thread_user
    ON cowork_message_hidden(thread_id, user_id);
