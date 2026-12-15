-- Wait for each browser to sync its current list before resuming delivery.
ALTER TABLE devices ADD COLUMN webpush_ready INTEGER NOT NULL DEFAULT 0;
