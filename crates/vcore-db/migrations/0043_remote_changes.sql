CREATE TABLE cowork_remote_changes (
    seq INTEGER PRIMARY KEY,
    message TEXT NOT NULL REFERENCES cowork_messages(id) ON DELETE CASCADE,
    remote TEXT NOT NULL REFERENCES cowork_remote_workspaces(id) ON DELETE CASCADE,
    folder TEXT NOT NULL,
    changes TEXT NOT NULL
);
CREATE INDEX cowork_remote_changes_message ON cowork_remote_changes(message);
