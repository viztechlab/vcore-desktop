ALTER TABLE channel_asset_parts ADD COLUMN blob_hash TEXT;
CREATE INDEX idx_asset_blob_hash ON channel_asset_parts(blob_hash) WHERE blob_hash IS NOT NULL;
