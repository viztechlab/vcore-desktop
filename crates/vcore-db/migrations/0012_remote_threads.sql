-- Retain the binding if a connection is removed. Never fall back to local execution.
CREATE TABLE remote_threads (
 thread TEXT PRIMARY KEY REFERENCES cowork_threads(id) ON DELETE CASCADE,
 remote TEXT NOT NULL, folder TEXT NOT NULL
);
