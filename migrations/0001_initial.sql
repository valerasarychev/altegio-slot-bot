CREATE TABLE conversations (
  chat_id TEXT PRIMARY KEY,
  step TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  label TEXT NOT NULL,
  booking_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'initializing'
    CHECK (status IN ('initializing', 'active', 'paused')),
  cutoff_slot TEXT,
  snapshot_json TEXT NOT NULL DEFAULT '[]',
  empty_initial INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  error_notified INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (chat_id, booking_url)
);

CREATE INDEX monitors_status_idx ON monitors(status);
CREATE INDEX monitors_chat_idx ON monitors(chat_id);
