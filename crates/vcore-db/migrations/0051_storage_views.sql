-- Only files detached by this database qualify for collection.
CREATE TABLE channel_file_gc(hash TEXT PRIMARY KEY, detached_at INTEGER NOT NULL);
CREATE TRIGGER channel_asset_detached AFTER DELETE ON channel_asset_parts
WHEN OLD.blob_hash IS NOT NULL BEGIN
    INSERT INTO channel_file_gc(hash,detached_at) VALUES(OLD.blob_hash,unixepoch())
    ON CONFLICT(hash) DO UPDATE SET detached_at=excluded.detached_at;
END;

-- Each harness step is cumulative. Aggregate only the newest snapshot of a run.
CREATE VIEW cowork_run_totals AS
WITH steps AS (
 SELECT thread_id, json_extract(metadata_json,'$.harness.runId') AS run_id,
        json_extract(metadata_json,'$.harness.usage') AS usage,
        row_number() OVER (PARTITION BY thread_id,json_extract(metadata_json,'$.harness.runId')
            ORDER BY created_at DESC,rowid DESC) AS rank
 FROM cowork_messages WHERE sender_type='assistant' AND deleted_at IS NULL
 AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json,'$.harness.runId')='text' ELSE 0 END
)
SELECT thread_id,run_id, json_extract(usage,'$.tokens') AS tokens,
 json_extract(usage,'$.calls') AS calls,json_extract(usage,'$.cost.usd') AS usd
FROM steps WHERE rank=1;
