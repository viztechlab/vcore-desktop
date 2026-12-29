CREATE TABLE IF NOT EXISTS cowork_remote_jobs (
 id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
 remote TEXT NOT NULL REFERENCES cowork_remote_workspaces(id) ON DELETE CASCADE,
 folder TEXT NOT NULL, process TEXT NOT NULL, command TEXT NOT NULL, started INTEGER NOT NULL,
 result TEXT, delivered INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS remote_jobs_pending ON cowork_remote_jobs(delivered,thread);
