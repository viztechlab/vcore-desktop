ALTER TABLE channel_members ADD COLUMN can_use INTEGER NOT NULL DEFAULT 0;
UPDATE channel_members SET can_use = 1 WHERE can_write = 1 OR can_execute = 1;
