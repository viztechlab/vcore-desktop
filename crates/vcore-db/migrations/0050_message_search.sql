-- Stable revision keys survive VACUUM. Keep terms only, never another message body.
CREATE VIRTUAL TABLE cowork_message_search USING fts5(body, content='', contentless_delete=1, detail=none);
INSERT INTO cowork_message_search(rowid,body)
SELECT r.revision,m.content FROM cowork_message_revisions r JOIN cowork_messages m ON m.id=r.message
WHERE m.deleted_at IS NULL AND m.content!='';
CREATE TRIGGER cowork_search_index AFTER INSERT ON cowork_message_revisions BEGIN
    INSERT INTO cowork_message_search(rowid,body)
    SELECT NEW.revision,content FROM cowork_messages WHERE id=NEW.message AND deleted_at IS NULL AND content!='';
END;
CREATE TRIGGER cowork_search_remove BEFORE DELETE ON cowork_message_revisions BEGIN
    DELETE FROM cowork_message_search WHERE rowid=OLD.revision;
END;
