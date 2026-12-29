CREATE TABLE channel_feed(seq INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT UNIQUE REFERENCES cowork_messages(id) ON DELETE CASCADE);
INSERT INTO channel_feed(message) SELECT id FROM cowork_messages WHERE thread_id IN (SELECT id FROM cowork_teams) AND status='sent' ORDER BY rowid;
CREATE TRIGGER channel_feed_INSERT AFTER INSERT ON cowork_messages
WHEN NEW.status='sent' AND NEW.sender_type IN ('user','assistant') AND NEW.thread_id IN (SELECT id FROM cowork_teams)
BEGIN
 INSERT OR IGNORE INTO channel_feed(message) VALUES(NEW.id);
END;
CREATE TRIGGER channel_feed_UPDATE AFTER UPDATE OF status ON cowork_messages
WHEN NEW.status='sent' AND NEW.sender_type IN ('user','assistant') AND NEW.thread_id IN (SELECT id FROM cowork_teams)
BEGIN
 INSERT OR IGNORE INTO channel_feed(message) VALUES(NEW.id);
END;
