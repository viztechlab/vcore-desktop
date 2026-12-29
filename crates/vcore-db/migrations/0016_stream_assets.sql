ALTER TABLE channel_assets ADD COLUMN complete INTEGER NOT NULL DEFAULT 1;
ALTER TABLE channel_assets ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_assets ADD COLUMN touched INTEGER NOT NULL DEFAULT 0;
UPDATE channel_assets SET bytes=length(payload);
CREATE TABLE channel_asset_parts (
    asset TEXT NOT NULL REFERENCES channel_assets(id) ON DELETE CASCADE,
    start INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY(asset,start)
) WITHOUT ROWID;
CREATE INDEX channel_pending_assets ON channel_assets(touched) WHERE complete=0;
