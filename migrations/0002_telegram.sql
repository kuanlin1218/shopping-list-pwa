ALTER TABLE devices ADD COLUMN channel TEXT NOT NULL DEFAULT 'webpush';

CREATE TABLE telegram_links (
  code_hash TEXT PRIMARY KEY,
  device_token TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX telegram_link_expiry ON telegram_links(expires_at);
