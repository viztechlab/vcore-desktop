CREATE TABLE cowork_agent_worktrees (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    base TEXT NOT NULL,
    description TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    merged_at TEXT
);
CREATE INDEX cowork_agent_worktrees_thread ON cowork_agent_worktrees(thread_id, merged_at);
