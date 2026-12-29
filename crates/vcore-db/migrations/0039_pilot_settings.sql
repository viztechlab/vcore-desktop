-- 0038 shipped workflows without the preferences store used by Pilot.
CREATE TABLE IF NOT EXISTS cowork_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
);
