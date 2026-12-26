-- All timestamps are epoch milliseconds.
CREATE TABLE shares (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('doc', 'page', 'file')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  -- 0 until the content is uploaded, and again while a delete is in progress. Never served while 0.
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  password_hash TEXT,
  password_salt TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES shares (id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('view', 'download', 'gate', 'unlock', 'unlock_failed')),
  -- Keyed hash of day + share + IP + user agent. The IP itself is never stored.
  visitor TEXT NOT NULL,
  country TEXT,
  referrer TEXT,
  device TEXT NOT NULL,
  browser TEXT NOT NULL,
  bot INTEGER NOT NULL CHECK (bot IN (0, 1))
);

CREATE INDEX events_by_share ON events (share_id, at);
