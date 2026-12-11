# X For You Digest V2.0 数据库增量迁移设计（DATABASE-MIGRATION-V2）

> 版本：V2.0-draft（Phase 1 设计评审稿）  
> 目标数据库：`data/x.sqlite`（WAL 模式，`better-sqlite3`）

---

## 1. 现状基线（Schema v5）

通过只读检查本地 `data/x.sqlite`（12 MB）与 [schema.sql](file:///Users/hsiaojun/Downloads/AI/x-for-you-digest/src/db/schema.sql)，当前已存在 14 张表且历史数据已形成真实沉淀：

| 类别 | 现有表 | 实库基线规模（v5） | 说明 |
|---|---|---|---|
| 核心采集 | `posts`, `capture_runs`, `run_posts` | **1,286 条推文**，**8 次采集** | `tweet_id` 为全局主键，观察历史不可重写 |
| 话题聚类 | `topics`, `topic_anchors`, `post_topics`, `topic_events`, `post_terms` | **455 个话题** | 含卡片 JSON、生命周期事件与倒排索引 |
| Web 交互 | `tweet_summaries`, `concept_notes`, `topic_feedback`, `topic_marks` | 保留 | 按需缓存与本地已读/收藏标记 |
| 元数据 | `reports`, `schema_migrations` | `max(version) = 5` | 报告索引与迁移版本号 |

**硬性原则**：V2.0 必须采用**纯增量迁移（v5 → v6 → v7）**，严禁删除、清空或重建已积累的 `posts`、`run_posts`、`topics`、`topic_marks`、`tweet_summaries`、`concept_notes`、`reports` 与 `capture_runs`。

---

## 2. 迁移架构与幂等性工程约束

> [!WARNING]
> **审计发现的关键工程约束（必须遵守）**  
> 当前 [src/db/index.ts](file:///Users/hsiaojun/Downloads/AI/x-for-you-digest/src/db/index.ts#L13-L14) 在每次 `openDatabase()` 时都会执行整份 `src/db/schema.sql`。  
> 新表可用 `CREATE TABLE IF NOT EXISTS` 保持幂等；但 SQLite 的 `ALTER TABLE ... ADD COLUMN` **不支持 `IF NOT EXISTS`**，若直接写入 `schema.sql`，第二次打开数据库会立即因 `duplicate column name` 报错崩溃！

因此引入版本化迁移模块 `src/db/migrations.ts`：
1. `openDatabase()` 先执行幂等的 `schema.sql`（创建基础表与新表结构）。
2. 紧接着调用 `runMigrations(db)`：
   - 查询 `SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations`；
   - 按 `version < 6`、`version < 7` 顺序在单个 SQLite 事务内执行增量列变更与回填；
   - 提供通用幂等辅助函数 `ensureColumn(db, tableName, columnName, columnDef)`：先查 `PRAGMA table_info(tableName)`，仅当列不存在时才执行 `ALTER TABLE`；
   - 写入 `INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)`。
3. **测试要求**：对新建内存库（`:memory:`）与复制自 v5 的样本库均需支持多次重复调用 `openDatabase()`，做到 100% 幂等。

---

## 3. Migration v6：个性化兴趣体系与忽略状态（Phase 2）

### 3.1 新增数据表与索引（可幂等写入 `schema.sql`）

```sql
-- 推文 -> 兴趣分类命中明细（支持一帖多分类）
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

-- 话题 -> 兴趣分类聚合结果（从话题下所有推文重算，不漂移）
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

-- 推文命中标签索引（供标签云、多维筛选与设置校验）
CREATE TABLE IF NOT EXISTS post_tags (
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'interest' CHECK (source IN ('interest', 'entity', 'manual')),
  PRIMARY KEY (tweet_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_post_tags_tag ON post_tags(tag);
```

### 3.2 既有表列扩展（必须在 `src/db/migrations.ts` 内幂等执行）
- 为 `topic_marks` 增加忽略时间字段：
  - `ensureColumn(db, "topic_marks", "dismissed_at", "TEXT")`
- 同步更新 `Repository.pruneEmptyMark(topicId)`：只有当 `read_at IS NULL AND favorite_at IS NULL AND dismissed_at IS NULL` 时才删除空标记行，避免误删「已忽略」状态。
- 登记版本：`schema_migrations.version = 6`。

---

## 4. Migration v7：外链、媒体、项目与实体关联（Phase 3）

### 4.1 新增数据表与索引

```sql
-- 推文提取的外部链接（含 GitHub 仓库与官方资料规范化结果）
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

-- 推文媒体 URL（图片/视频海报，不下载二进制文件）
CREATE TABLE IF NOT EXISTS post_media (
  id INTEGER PRIMARY KEY,
  tweet_id TEXT NOT NULL REFERENCES posts(tweet_id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  created_at TEXT NOT NULL,
  UNIQUE (tweet_id, url)
);
CREATE INDEX IF NOT EXISTS idx_post_media_tweet ON post_media(tweet_id);

-- 独立项目实体表：允许同一项目下的不同版本/安全事件保留独立 Topic，又可互相关联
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

-- 话题与项目多对多关联
CREATE TABLE IF NOT EXISTS topic_projects (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  relation TEXT NOT NULL DEFAULT 'primary' CHECK (relation IN ('primary', 'mentioned')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (topic_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_topic_projects_project ON topic_projects(project_id);

-- 话题级结构化实体索引（技术名词、版本号、产品名）
CREATE TABLE IF NOT EXISTS topic_entities (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'model', 'version', 'tool', 'concept')),
  weight REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (topic_id, entity)
);
CREATE INDEX IF NOT EXISTS idx_topic_entities_entity ON topic_entities(entity);
```

- 登记版本：`schema_migrations.version = 7`。

---

## 5. 历史数据回填策略（只增不改）

升级完成后，对已有 1,286 条推文与 455 个话题执行安全回填：
1. **Phase 2（`npm run classify`）**：读取所有 `posts` 与已有的 `post_links`，运行确定性兴趣分类器写入 `post_interests` 与 `post_tags`，再按话题聚合更新 `topic_interests`。**绝不修改 `topics.id`、`topics.card_json`、`topic_marks` 或历史 `capture_runs`**。
2. **Phase 3（可选回填任务）**：扫描现有 `posts.text` 中尚未剥离的公开 `https://` 链接，抽取并规范化写入 `post_links`、`projects` 与 `topic_projects`，同样不强制重置已有话题 ID 与卡片。仅当用户显式评估新聚类效果时，才自主运行 `npm run recluster`。

---

## 6. 备份、升级验证与回滚 SOP

### 6.1 升级前强制备份
执行任何实库迁移前，先停止 `npm run web` 与所有 CLI 任务，并使用 SQLite 在线备份命令生成独立快照（绝不直接 `cp` 正在写入的 WAL 库）：

```bash
sqlite3 data/x.sqlite ".backup 'data/x.sqlite.bak-v5-20261210'"
ls -lh data/x.sqlite*
```

### 6.2 升级后验证检查 SQL
```sql
PRAGMA integrity_check;
PRAGMA foreign_key_check;
SELECT MAX(version) AS schema_version FROM schema_migrations;
SELECT
  (SELECT COUNT(*) FROM posts) AS posts_count,
  (SELECT COUNT(*) FROM topics) AS topics_count,
  (SELECT COUNT(*) FROM capture_runs) AS runs_count,
  (SELECT COUNT(*) FROM topic_marks) AS marks_count;
```
**通过标准**：`integrity_check = ok`、`foreign_key_check` 返回空集、`posts_count >= 1286`、`topics_count >= 455`、`runs_count >= 8`。

### 6.3 失败回滚步骤
1. 停止 `npm run web` 与全部相关进程。
2. 移走或删除异常的 `data/x.sqlite`、`data/x.sqlite-wal`、`data/x.sqlite-shm`。
3. 恢复备份：`cp data/x.sqlite.bak-v5-20261210 data/x.sqlite && chmod 600 data/x.sqlite`。
4. 如需代码回退，执行 `git checkout main` 并重新 `npm run build`。
