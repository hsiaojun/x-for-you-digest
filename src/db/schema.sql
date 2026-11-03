-- 话题沉淀模型。
--
-- 核心思想：posts 记录“看到过什么”，topics 记录“这件事是什么”。
-- 一条帖子只属于一个话题；同一件事会被反复推荐几十次，但只沉淀一张卡片。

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

-- 关键词倒排表：既是聚类锚点的来源，也是本地全文检索的索引。
-- 不用 FTS5（中文分词不可控），改为 (term, tweet_id) 倒排 + 跨帖 document frequency。
CREATE TABLE IF NOT EXISTS post_terms (
  term TEXT NOT NULL,
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  tf INTEGER NOT NULL,
  PRIMARY KEY (term, tweet_id)
);

-- 话题 = 沉淀单位。一件事被反复推荐几十次，也只存这一行。
CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  -- summary 由 LLM 生成（可能为空）；没有时用帖子原文兜底。
  summary TEXT,
  -- 结构化卡片 JSON：是什么 / 为什么值得看 / 关键事实 / 未解问题。
  card_json TEXT,
  card_generated_at TEXT,
  card_model TEXT,
  card_error TEXT,
  -- 状态：active（近期仍在被推荐）/ quiet（数天未出现）/ dormant（一周以上）。
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quiet', 'dormant')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  -- 累计被观察到的次数（跨 run 累加），是“这件事有多热”的核心指标。
  observation_count INTEGER NOT NULL DEFAULT 0,
  post_count INTEGER NOT NULL DEFAULT 0,
  author_count INTEGER NOT NULL DEFAULT 0,
  -- 首次沉淀与最近一次出现的本地日期，用于“今天新发现”的判定。
  discovered_on TEXT NOT NULL,
  last_observed_on TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 话题锚点：聚类时用词面匹配把新帖子挂到已有话题上。
CREATE TABLE IF NOT EXISTS topic_anchors (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  weight REAL NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (topic_id, term)
);

-- 帖子 -> 话题。一条帖子只归属一个话题；重新聚类时可改。
CREATE TABLE IF NOT EXISTS post_topics (
  tweet_id TEXT PRIMARY KEY REFERENCES posts(tweet_id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  method TEXT NOT NULL DEFAULT 'anchor' CHECK (method IN ('anchor', 'manual')),
  score REAL NOT NULL DEFAULT 0,
  assigned_at TEXT NOT NULL
);

-- 话题级事件流：新发现 / 重新活跃 / 正在发酵。
CREATE TABLE IF NOT EXISTS topic_events (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES capture_runs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('discovered', 'resurfaced', 'surging', 'quieted')),
  occurred_at TEXT NOT NULL,
  local_date TEXT NOT NULL,
  detail TEXT
);

-- 单条推文的评论区总结缓存（按需触发，见 src/jobs/tweet-summary.ts）。
-- 以 tweet_id 为主键：同一条推文只保留最新总结，重复点击不会重复抓取/调用模型。
CREATE TABLE IF NOT EXISTS tweet_summaries (
  tweet_id TEXT PRIMARY KEY REFERENCES posts(tweet_id) ON DELETE CASCADE,
  summary TEXT,
  reply_count INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  error TEXT,
  generated_at TEXT NOT NULL
);

-- 概念解释缓存（网页「划词解释」按需触发，见 src/jobs/explain.ts）。
-- 以规范化后的 term_key 为主键：同一个词条重复点击不再调用模型。
CREATE TABLE IF NOT EXISTS concept_notes (
  term_key TEXT PRIMARY KEY,
  term TEXT NOT NULL,
  explanation TEXT,
  model TEXT,
  error TEXT,
  generated_at TEXT NOT NULL
);

-- 话题反馈：用户对聚类质量的主观判断（good=归得对，mixed=太杂了），
-- 供后续拆分/阈值调整参考；只记录，不直接改变话题归属。
CREATE TABLE IF NOT EXISTS topic_feedback (
  id INTEGER PRIMARY KEY,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('good', 'mixed')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_topic_feedback_topic ON topic_feedback(topic_id);

-- 每条话题的本地标记：是否已读、是否收藏。仅影响网页展示，不改变聚类与统计。
CREATE TABLE IF NOT EXISTS topic_marks (
  topic_id INTEGER PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  read_at TEXT,
  favorite_at TEXT
);

-- 报告索引：日报 / 周报 / 专题都登记在这里，便于列出历史报告。
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('daily', 'weekly', 'topic')),
  subject TEXT NOT NULL,
  local_date TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);

CREATE INDEX IF NOT EXISTS idx_capture_runs_started_at ON capture_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_posts_first_seen_at ON posts(first_seen_at);
CREATE INDEX IF NOT EXISTS idx_run_posts_tweet_id ON run_posts(tweet_id);
CREATE INDEX IF NOT EXISTS idx_post_terms_tweet ON post_terms(tweet_id);
CREATE INDEX IF NOT EXISTS idx_topics_last_seen ON topics(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_topics_status ON topics(status, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_post_topics_topic ON post_topics(topic_id);
CREATE INDEX IF NOT EXISTS idx_topic_events_date ON topic_events(local_date);
CREATE INDEX IF NOT EXISTS idx_topic_events_topic ON topic_events(topic_id, occurred_at);

INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (4, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
