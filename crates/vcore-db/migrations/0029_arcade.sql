CREATE TABLE arcade_roots (
    scope TEXT PRIMARY KEY,
    roms TEXT NOT NULL,
    bios TEXT NOT NULL
);
CREATE TABLE arcade_battery (
    room TEXT NOT NULL REFERENCES studio_rooms(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    revision INTEGER NOT NULL,
    filename TEXT NOT NULL,
    payload BLOB NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (room,game)
);
