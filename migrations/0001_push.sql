CREATE TABLE devices (
  token TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  subscription TEXT NOT NULL
);

CREATE TABLE reminders (
  device TEXT NOT NULL REFERENCES devices(token) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  due_label TEXT NOT NULL,
  send_at INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device,id)
);

CREATE INDEX reminder_due ON reminders(delivered,retry_at);
