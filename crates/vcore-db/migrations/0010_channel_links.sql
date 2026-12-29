CREATE TABLE channel_network (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),mode TEXT NOT NULL,port INTEGER NOT NULL,host TEXT,cert TEXT,secret TEXT
);
CREATE TABLE channel_members (
 id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES cowork_teams(id) ON DELETE CASCADE,
 name TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE, expires INTEGER, can_write INTEGER NOT NULL DEFAULT 0,
 joined TEXT, seen TEXT, avatar TEXT
);
CREATE TABLE channel_links (
 team TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE, host TEXT NOT NULL, cert TEXT NOT NULL,
 secret TEXT NOT NULL, member TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE channel_receipts (
 message TEXT PRIMARY KEY REFERENCES cowork_messages(id) ON DELETE CASCADE,
 team TEXT NOT NULL REFERENCES cowork_teams(id) ON DELETE CASCADE
);
CREATE TABLE channel_roster (
 team TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE, roster TEXT NOT NULL DEFAULT '[]',leader TEXT
);
CREATE TABLE channel_files (
 team TEXT NOT NULL REFERENCES cowork_teams(id) ON DELETE CASCADE, path TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(team,path)
);
CREATE TABLE channel_shares (
 team TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE, root TEXT NOT NULL
);
