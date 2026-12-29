-- Per-user arcade saves and recently played history (replaces room-scoped storage).
CREATE TABLE IF NOT EXISTS arcade_user_battery (
    owner TEXT NOT NULL,
    game TEXT NOT NULL,
    revision INTEGER NOT NULL,
    filename TEXT NOT NULL,
    payload BLOB NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (owner, game)
);

CREATE TABLE IF NOT EXISTS arcade_user_states (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    game TEXT NOT NULL,
    core TEXT NOT NULL,
    rom_name TEXT NOT NULL,
    title TEXT NOT NULL,
    slot TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    payload BLOB NOT NULL,
    size INTEGER NOT NULL,
    updated INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arcade_user_states_owner_game
    ON arcade_user_states(owner, game, updated DESC);

CREATE TABLE IF NOT EXISTS arcade_user_recent (
    owner TEXT NOT NULL,
    game TEXT NOT NULL,
    system TEXT NOT NULL,
    title TEXT NOT NULL,
    played INTEGER NOT NULL,
    PRIMARY KEY (owner, game)
);
