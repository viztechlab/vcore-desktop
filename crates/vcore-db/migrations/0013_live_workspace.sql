ALTER TABLE channel_members ADD COLUMN can_execute INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_roster ADD COLUMN owner_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_roster ADD COLUMN leader_slot INTEGER;
ALTER TABLE channel_links ADD COLUMN agent_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_shares ADD COLUMN agent_only INTEGER NOT NULL DEFAULT 0;
CREATE TABLE desktop_smtp(singleton INTEGER PRIMARY KEY CHECK(singleton=1),config TEXT NOT NULL,secret TEXT);
