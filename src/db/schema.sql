CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  tweet_id TEXT PRIMARY KEY,
  author_handle TEXT,
  author_name TEXT,
  text TEXT,
  canonical_url TEXT NOT NULL,
  published_at TEXT,
  is_reply INTEGER NOT NULL DEFAULT 0,
  is_repost INTEGER NOT NULL DEFAULT 0,
  is_quote INTEGER NOT NULL DEFAULT 0,
  is_promoted INTEGER NOT NULL DEFAULT 0,
  has_image INTEGER NOT NULL DEFAULT 0,
  has_video INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS capture_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'interrupted')),
  scroll_count INTEGER NOT NULL DEFAULT 0,
  unique_posts INTEGER NOT NULL DEFAULT 0,
  globally_new_posts INTEGER NOT NULL DEFAULT 0,
  stop_reason TEXT,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS run_posts (
  run_id INTEGER NOT NULL REFERENCES capture_runs(id) ON DELETE RESTRICT,
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE RESTRICT,
  first_position INTEGER NOT NULL,
  first_scroll_index INTEGER NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  seen_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (run_id, tweet_id)
);

CREATE INDEX IF NOT EXISTS idx_capture_runs_started_at ON capture_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_posts_first_seen_at ON posts(first_seen_at);
CREATE INDEX IF NOT EXISTS idx_run_posts_tweet_id ON run_posts(tweet_id);

INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
