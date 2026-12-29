CREATE TABLE pilot_tasks (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  thread TEXT NOT NULL REFERENCES cowork_threads(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  result TEXT,
  status TEXT NOT NULL,
  created TEXT NOT NULL,
  UNIQUE(owner, request_id)
);
CREATE INDEX pilot_tasks_recent ON pilot_tasks(owner, created DESC);
