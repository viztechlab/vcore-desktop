CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY); INSERT OR IGNORE INTO users VALUES('owner');
CREATE TABLE IF NOT EXISTS cowork_artifacts (
    id TEXT PRIMARY KEY NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    alias TEXT,
    title TEXT NOT NULL,
    description TEXT,
    kind TEXT NOT NULL DEFAULT 'html',
    entry TEXT NOT NULL DEFAULT 'index.html',
    scope TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    folder TEXT NOT NULL,
    created_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    data_entry INTEGER NOT NULL DEFAULT 0,
    public_enabled INTEGER NOT NULL DEFAULT 0,
    released_id TEXT,
    released_commit TEXT,
    released_hash TEXT,
    released_at TEXT,
    desired_state TEXT NOT NULL DEFAULT 'STOPPED',
    auto_start INTEGER NOT NULL DEFAULT 0,
    last_exit_code INTEGER,
    last_stop_reason TEXT,
    restart_count INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cowork_artifacts_alias ON cowork_artifacts(alias) WHERE alias IS NOT NULL;

CREATE TABLE IF NOT EXISTS cowork_artifact_aliases (
    alias TEXT PRIMARY KEY NOT NULL,
    artifact_id TEXT NOT NULL REFERENCES cowork_artifacts(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS cowork_share_grants (
    id TEXT PRIMARY KEY NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT,
    created_at TEXT NOT NULL
);