CREATE TABLE channel_assets (
    id TEXT PRIMARY KEY,
    team TEXT NOT NULL REFERENCES cowork_teams(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    music INTEGER NOT NULL,
    payload BLOB NOT NULL
);
CREATE INDEX channel_asset_team ON channel_assets(team,music,id);
CREATE TABLE channel_player (
    team TEXT PRIMARY KEY REFERENCES cowork_teams(id) ON DELETE CASCADE,
    track TEXT REFERENCES channel_assets(id) ON DELETE SET NULL,
    position REAL NOT NULL DEFAULT 0,
    playing INTEGER NOT NULL DEFAULT 0,
    anchor INTEGER NOT NULL DEFAULT 0
);
