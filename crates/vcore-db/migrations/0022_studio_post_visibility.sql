-- Private per-user @mention Q&A inside shared non-team rooms (e.g. General).
-- NULL = visible to everyone in the room; non-NULL = visible only to that member id.
ALTER TABLE studio_posts ADD COLUMN visible_to TEXT;
CREATE INDEX IF NOT EXISTS studio_history_vis ON studio_posts(room, visible_to, sent);
