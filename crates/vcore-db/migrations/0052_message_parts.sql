-- Keep write targets and foreign keys stable. Read bodies through cowork_transcript.
CREATE TABLE cowork_message_parts(
 message TEXT NOT NULL REFERENCES cowork_messages(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(message,kind,ordinal)
) WITHOUT ROWID;

CREATE VIEW cowork_transcript AS SELECT m.rowid AS rowid,m.id,m.thread_id,m.sender_type,
 m.sender_id,m.sender_name,m.avatar,
 coalesce((SELECT data FROM cowork_message_parts WHERE message=m.id AND kind='text'),m.content) AS content,
 m.content_type,
 CASE WHEN m.attachments_json='[]' THEN (SELECT json_group_array(json(data) ORDER BY ordinal)
  FROM cowork_message_parts WHERE message=m.id AND kind='attachment') ELSE m.attachments_json END AS attachments_json,
 CASE WHEN m.tool_calls_json='[]' THEN (SELECT json_group_array(json(data) ORDER BY ordinal)
  FROM cowork_message_parts WHERE message=m.id AND kind='tool') ELSE m.tool_calls_json END AS tool_calls_json,
 CASE WHEN json_valid(m.metadata_json) AND instr(m.metadata_json,'"_partThought"')>0 THEN
  coalesce((SELECT json_set(json_remove(m.metadata_json,'$._partThought'),
   '$.'||json_extract(m.metadata_json,'$._partThought'),json(data))
   FROM cowork_message_parts WHERE message=m.id AND kind='reasoning'),m.metadata_json)
  ELSE m.metadata_json END AS metadata_json,
 m.usage_json,m.reply_to_id,m.forwarded_from_json,m.status,m.error_message,
 m.visible_to_user_id,m.edited_at,m.deleted_at,m.created_at FROM cowork_messages m;

DROP TRIGGER cowork_search_index;
CREATE TRIGGER cowork_search_index AFTER INSERT ON cowork_message_revisions BEGIN
 INSERT INTO cowork_message_search(rowid,body)
 SELECT NEW.revision,content FROM cowork_transcript WHERE id=NEW.message AND deleted_at IS NULL AND content!='';
END;

-- During the internal reset OLD contains the submitted value. Explicit clears
-- from an already normalized header must still delete the corresponding parts.
CREATE TRIGGER parts_text AFTER UPDATE OF content ON cowork_messages
WHEN NEW.content!='' OR OLD.content='' BEGIN
 -- An explicit clear has no header reset. A revision trigger may have
 -- already indexed the previous text before this trigger runs.
 DELETE FROM cowork_message_search WHERE NEW.content='' AND rowid=(
  SELECT revision FROM cowork_message_revisions WHERE message=NEW.id);
 DELETE FROM cowork_message_parts WHERE message=NEW.id AND kind='text';
 INSERT INTO cowork_message_parts SELECT NEW.id,'text',0,NEW.content WHERE NEW.content!='';
 UPDATE cowork_messages SET content='' WHERE id=NEW.id AND NEW.content!='';
END;

CREATE TRIGGER parts_attachment AFTER UPDATE OF attachments_json ON cowork_messages
WHEN NEW.attachments_json IS NOT '[]' OR OLD.attachments_json IS '[]' BEGIN
 DELETE FROM cowork_message_parts WHERE message=NEW.id AND kind='attachment';
 INSERT INTO cowork_message_parts
 SELECT NEW.id,'attachment',key,NEW.attachments_json->key
 FROM json_each(CASE WHEN json_valid(NEW.attachments_json) THEN
  CASE WHEN json_type(NEW.attachments_json)='array' THEN NEW.attachments_json END END);
 UPDATE cowork_messages SET attachments_json='[]' WHERE id=NEW.id AND EXISTS(
  SELECT 1 FROM cowork_message_parts WHERE message=NEW.id AND kind='attachment');
END;

CREATE TRIGGER parts_tool AFTER UPDATE OF tool_calls_json ON cowork_messages
WHEN NEW.tool_calls_json IS NOT '[]' OR OLD.tool_calls_json IS '[]' BEGIN
 DELETE FROM cowork_message_parts WHERE message=NEW.id AND kind='tool';
 INSERT INTO cowork_message_parts
 SELECT NEW.id,'tool',key,NEW.tool_calls_json->key
 FROM json_each(CASE WHEN json_valid(NEW.tool_calls_json) THEN
  CASE WHEN json_type(NEW.tool_calls_json)='array' THEN NEW.tool_calls_json END END);
 UPDATE cowork_messages SET tool_calls_json='[]' WHERE id=NEW.id AND EXISTS(
  SELECT 1 FROM cowork_message_parts WHERE message=NEW.id AND kind='tool');
END;

CREATE TRIGGER parts_reasoning AFTER UPDATE OF metadata_json ON cowork_messages
WHEN CASE WHEN json_valid(NEW.metadata_json) THEN json_type(NEW.metadata_json,'$._partThought') IS NULL ELSE 1 END BEGIN
 DELETE FROM cowork_message_parts WHERE message=NEW.id AND kind='reasoning';
 INSERT INTO cowork_message_parts
 SELECT NEW.id,'reasoning',0,coalesce(value_json->'_thoughtZ1',value_json->'thinking')
 FROM (SELECT CASE WHEN json_valid(NEW.metadata_json) THEN NEW.metadata_json END AS value_json)
 WHERE json_type(value_json,'$._thoughtZ1') IS NOT NULL OR json_type(value_json,'$.thinking') IS NOT NULL;
 UPDATE cowork_messages SET metadata_json=json_set(
  json_remove(metadata_json,CASE WHEN json_type(metadata_json,'$._thoughtZ1') IS NULL THEN '$.thinking' ELSE '$._thoughtZ1' END),
  '$._partThought',CASE WHEN json_type(metadata_json,'$._thoughtZ1') IS NULL THEN 'thinking' ELSE '_thoughtZ1' END)
 WHERE id=NEW.id AND EXISTS(SELECT 1 FROM cowork_message_parts WHERE message=NEW.id AND kind='reasoning');
END;

CREATE TRIGGER parts_create AFTER INSERT ON cowork_messages BEGIN
 UPDATE cowork_messages SET content=NEW.content,attachments_json=NEW.attachments_json,
 tool_calls_json=NEW.tool_calls_json,metadata_json=NEW.metadata_json WHERE id=NEW.id;
END;

-- The logical messages and search terms do not change during the backfill.
DROP TRIGGER cowork_message_update;
UPDATE cowork_messages SET content=content,attachments_json=attachments_json,
 tool_calls_json=tool_calls_json,metadata_json=metadata_json;

CREATE TRIGGER cowork_message_update AFTER UPDATE ON cowork_messages BEGIN
 DELETE FROM cowork_message_revisions WHERE message=OLD.id;
 INSERT INTO cowork_message_revisions(message) VALUES(NEW.id);
END;
