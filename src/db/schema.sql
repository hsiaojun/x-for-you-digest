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

-- 每条话题的本地标记：是否已读、是否收藏、是否忽略。仅影响网页展示，不改变聚类与统计。
CREATE TABLE IF NOT EXISTS topic_marks (
  topic_id INTEGER PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  read_at TEXT,
  favorite_at TEXT
);

-- 个性化兴趣命中明细（v6 新增，支持一帖多分类）。
CREATE TABLE IF NOT EXISTS post_interests (
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  category_id TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('S', 'A', 'B', 'C')),
  score REAL NOT NULL DEFAULT 0,
  matched_tags_json TEXT NOT NULL DEFAULT '[]',
  matched_at TEXT NOT NULL,
  PRIMARY KEY (tweet_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_post_interests_cat ON post_interests(category_id, priority, score DESC);

-- 话题级兴趣聚合结果（v6 新增，从话题下所有推文重算）。
CREATE TABLE IF NOT EXISTS topic_interests (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('S', 'A', 'B', 'C')),
  score REAL NOT NULL DEFAULT 0,
  matched_tags_json TEXT NOT NULL DEFAULT '[]',
  is_primary INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (topic_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_topic_interests_cat ON topic_interests(category_id, is_primary, priority, score DESC);

-- 推文命中标签索引（v6 新增）。
CREATE TABLE IF NOT EXISTS post_tags (
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'interest' CHECK (source IN ('interest', 'entity', 'manual')),
  PRIMARY KEY (tweet_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_post_tags_tag ON post_tags(tag);

-- 推文外部链接（v7 新增：支持 GitHub 仓库与官方资料规范化）。
CREATE TABLE IF NOT EXISTS post_links (
  id INTEGER PRIMARY KEY,
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  domain TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('github_repo', 'official_doc', 'article', 'other')),
  repo_key TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tweet_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_post_links_tweet ON post_links(tweet_id);
CREATE INDEX IF NOT EXISTS idx_post_links_repo ON post_links(repo_key) WHERE repo_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_post_links_norm ON post_links(normalized_url);

-- 推文媒体 URL（v7 新增：只记链接，不下载二进制）。
CREATE TABLE IF NOT EXISTS post_media (
  id INTEGER PRIMARY KEY,
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  created_at TEXT NOT NULL,
  UNIQUE (tweet_id, url)
);
CREATE INDEX IF NOT EXISTS idx_post_media_tweet ON post_media(tweet_id);

-- 项目实体表（v7 新增：同一项目的不同事件保持独立话题，同时关联同一项目）。
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  project_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  repo_url TEXT,
  homepage_url TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 话题与项目多对多关联（v7 新增）。
CREATE TABLE IF NOT EXISTS topic_projects (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  relation TEXT NOT NULL DEFAULT 'primary' CHECK (relation IN ('primary', 'mentioned')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (topic_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_topic_projects_project ON topic_projects(project_id);

-- 话题级结构化实体索引（v7 新增）。
CREATE TABLE IF NOT EXISTS topic_entities (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'model', 'version', 'tool', 'concept')),
  weight REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (topic_id, entity)
);
CREATE INDEX IF NOT EXISTS idx_topic_entities_entity ON topic_entities(entity);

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
