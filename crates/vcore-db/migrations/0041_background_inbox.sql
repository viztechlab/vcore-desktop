CREATE TABLE IF NOT EXISTS cowork_background_inbox (
    thread_id TEXT PRIMARY KEY REFERENCES cowork_threads(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES cowork_messages(id) ON DELETE CASCADE,
    ticket TEXT NOT NULL
);
