-- Keep revision checks independent of the potentially large message body.
CREATE TABLE cowork_message_revisions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    message TEXT NOT NULL UNIQUE REFERENCES cowork_messages(id) ON DELETE CASCADE
);
INSERT INTO cowork_message_revisions(message) SELECT id FROM cowork_messages;
CREATE TRIGGER cowork_message_insert AFTER INSERT ON cowork_messages BEGIN
    DELETE FROM cowork_message_revisions WHERE message = NEW.id;
    INSERT INTO cowork_message_revisions(message) VALUES (NEW.id);
END;
CREATE TRIGGER cowork_message_update AFTER UPDATE ON cowork_messages BEGIN
    DELETE FROM cowork_message_revisions WHERE message = OLD.id;
    INSERT INTO cowork_message_revisions(message) VALUES (NEW.id);
END;
