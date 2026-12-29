-- Standalone spaces have a media container but never a workspace or a Team thread.
ALTER TABLE cowork_teams ADD COLUMN studio_only INTEGER NOT NULL DEFAULT 0;
CREATE TABLE studio_rooms (
 id TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('GENERAL','NORMAL','TEAM')),
 owner TEXT NOT NULL,
 source TEXT UNIQUE REFERENCES cowork_threads(id) ON DELETE SET NULL,
 name TEXT NOT NULL,
 access TEXT NOT NULL DEFAULT 'INVITE_ONLY',
 password TEXT,
 archived INTEGER NOT NULL DEFAULT 0,
 layout TEXT NOT NULL DEFAULT '[]',
 revision INTEGER NOT NULL DEFAULT 1,
 state TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX studio_general ON studio_rooms(kind) WHERE kind='GENERAL';
CREATE TABLE studio_presence (
 room TEXT NOT NULL REFERENCES studio_rooms(id) ON DELETE CASCADE,
 member TEXT NOT NULL,
 seen INTEGER NOT NULL,
 detail TEXT NOT NULL,
 PRIMARY KEY(room,member)
);
CREATE TABLE studio_posts (
 room TEXT NOT NULL REFERENCES studio_rooms(id) ON DELETE CASCADE,
 author TEXT NOT NULL,
 body TEXT NOT NULL,
 sent TEXT NOT NULL
);
CREATE INDEX studio_history ON studio_posts(room,sent);
