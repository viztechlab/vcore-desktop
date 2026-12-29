-- VCORE Pilot local workflows (saved command sequences with optional {{param}} slots).
CREATE TABLE IF NOT EXISTS cowork_pilot_workflows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    steps_json TEXT NOT NULL,
    fields_json TEXT NOT NULL DEFAULT '[]',
    uses_states INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
