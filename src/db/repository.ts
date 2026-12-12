import type Database from "better-sqlite3";
import type { ExtractedPost, StoredPost } from "../domain/post.js";
import type { CaptureStatus, StopReason } from "../domain/capture-run.js";
import type { Anchor, CorpusStats, TopicCard, TopicEventKind, TopicStatus } from "../domain/topic.js";
import { statusFor } from "../domain/topic.js";
import type { TermFrequency } from "../domain/terms.js";
import {
  aggregateTopicInterests,
  extractUrlsFromText,
  type InterestPriority,
  type PostClassificationResult,
  type TopicInterestAggregate,
} from "../domain/interest.js";
import {
  normalizeLinks,
  type ExtractedEntity,
  type LinkKind,
  type NormalizedLink,
} from "../domain/entity.js";
import { nowIso, dateKeyForIso, addLocalDays, localDateKey } from "../utils/time.js";

export interface RunPostResult { isNewGlobal: boolean; isNewInRun: boolean; uniquePosts: number }

export interface TopicRow {
  id: number;
  slug: string;
  title: string;
  summary: string | null;
  card_json: string | null;
  card_generated_at: string | null;
  card_model: string | null;
  card_error: string | null;
  status: TopicStatus;
  first_seen_at: string;
  last_seen_at: string;
  observation_count: number;
  post_count: number;
  author_count: number;
  discovered_on: string;
  last_observed_on: string;
  created_at: string;
  updated_at: string;
}

export interface TopicPostRow {
  tweet_id: string;
  canonical_url: string;
  author_handle: string | null;
  author_name: string | null;
  text: string | null;
  published_at: string | null;
  seen_count: number;
  first_seen_at: string;
}

/** 单条推文评论区总结的缓存行（按需分析，见 jobs/tweet-summary.ts）。 */
export interface TweetSummaryRow {
  tweet_id: string;
  summary: string | null;
  reply_count: number;
  model: string | null;
  error: string | null;
  generated_at: string;
}

/** 术语解释缓存行（网页「划词解释」，见 jobs/explain.ts）。 */
export interface ConceptNoteRow {
  term_key: string;
  term: string;
  explanation: string | null;
  model: string | null;
  error: string | null;
  generated_at: string;
}

/** 话题反馈计数（👍/👎）。 */
export interface TopicFeedbackCount {
  good: number;
  mixed: number;
}

/** 话题的本地标记（已读 / 收藏 / 忽略），仅用于网页展示。 */
export interface TopicMarkRow {
  topic_id: number;
  read_at: string | null;
  favorite_at: string | null;
  dismissed_at: string | null;
}

export interface PostInterestRow {
  tweet_id: string;
  category_id: string;
  priority: InterestPriority;
  score: number;
  matched_tags_json: string;
  matched_at: string;
}

export interface TopicInterestRow {
  topic_id: number;
  category_id: string;
  priority: InterestPriority;
  score: number;
  matched_tags_json: string;
  is_primary: number;
  updated_at: string;
}

export interface PostLinkRow {
  id: number;
  tweet_id: string;
  url: string;
  normalized_url: string;
  domain: string;
  kind: LinkKind;
  repo_key: string | null;
  created_at: string;
}

export interface PostMediaRow {
  id: number;
  tweet_id: string;
  url: string;
  kind: "image" | "video";
  created_at: string;
}

export interface ProjectRow {
  id: number;
  project_key: string;
  name: string;
  repo_url: string | null;
  homepage_url: string | null;
  first_seen_at: string;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

export interface TopicEntityRow {
  topic_id: number;
  entity: string;
  kind: ExtractedEntity["kind"];
  weight: number;
}

export interface TopicQueryOptions {
  date?: string;
  categoryIds?: string[];
  priority?: InterestPriority;
  status?: TopicStatus;
  onlyUnread?: boolean;
  onlyFavorite?: boolean;
  includeDismissed?: boolean;
  projectId?: number;
  search?: string;
  page?: number;
  pageSize?: number;
  excludePromoted?: boolean;
}

export interface TopicQueryResult {
  total: number;
  page: number;
  pageSize: number;
  items: TopicRow[];
}

export interface DashboardStats {
  date: string;
  uniquePosts: number;
  matchedPosts: number;
  topicCount: number;
  matchedTopicCount: number;
  newTopicCount: number;
  surgingTopicCount: number;
  unreadCount: number;
  favoriteCount: number;
  priorityCounts: Record<InterestPriority, number>;
  categoryCounts: Array<{ categoryId: string; priority: InterestPriority; topicCount: number; postCount: number }>;
}

export interface BriefTopic {
  id: number;
  slug: string;
  title: string;
  summary: string | null;
  card: TopicCard | null;
  status: TopicStatus;
  observationCount: number;
  postCount: number;
  authorCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** 当天（或报告窗口内）被观察到的次数。 */
  observedInWindow: number;
  /** 当天是否首次沉淀。 */
  isNewToday: boolean;
  /** 当天是否从 quiet/dormant 状态重新出现。 */
  isResurfacedToday: boolean;
  /** 当天是否正在发酵（单日被反复推荐）。 */
  isSurgingToday: boolean;
  topPosts: TopicPostRow[];
  topAuthors: string[];
}

export interface DailyBrief {
  date: string;
  stats: {
    runCount: number;
    uniquePosts: number;
    globallyNewPosts: number;
    promotedPosts: number;
    topicCount: number;
    newTopicCount: number;
    resurfacedTopicCount: number;
    surgingTopicCount: number;
    /** 重复率：同一话题被反复推荐的强度，帮助理解“刷了几十次”到底多重复。 */
    repeatRatio: number;
  };
  runs: RunRow[];
  topics: BriefTopic[];
  recurring: BriefTopic[];
  previous7Days: Record<string, number>;
}

export class Repository {
  constructor(private readonly db: Database.Database) {}

  // ---------------------------------------------------------------------------
  // 采集 run 与帖子
  // ---------------------------------------------------------------------------

  createRun(startedAt = nowIso()): number {
    return Number(this.db.prepare("INSERT INTO capture_runs(started_at,status) VALUES (?, 'running')").run(startedAt).lastInsertRowid);
  }

  recordPost(runId: number, post: ExtractedPost, scrollIndex: number, position: number, seenAt = nowIso()): RunPostResult {
    const existing = this.db.prepare("SELECT tweet_id FROM posts WHERE tweet_id = ?").get(post.tweetId);
    const isNewGlobal = !existing;
    let isNewInRun = false;
    const tx = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO posts(
        tweet_id,author_handle,author_name,text,canonical_url,published_at,is_reply,is_repost,is_quote,
        is_promoted,has_image,has_video,first_seen_at,last_seen_at,created_at,updated_at
      ) VALUES (@tweetId,@authorHandle,@authorName,@text,@canonicalUrl,@publishedAt,@isReply,@isRepost,@isQuote,
        @isPromoted,@hasImage,@hasVideo,@seenAt,@seenAt,@seenAt,@seenAt)
      ON CONFLICT(tweet_id) DO UPDATE SET
        author_handle=COALESCE(excluded.author_handle,posts.author_handle),
        author_name=COALESCE(excluded.author_name,posts.author_name),
        text=COALESCE(excluded.text,posts.text), canonical_url=excluded.canonical_url,
        published_at=COALESCE(excluded.published_at,posts.published_at),
        is_reply=excluded.is_reply,is_repost=excluded.is_repost,is_quote=excluded.is_quote,
        is_promoted=excluded.is_promoted,has_image=excluded.has_image,has_video=excluded.has_video,
        last_seen_at=excluded.last_seen_at,updated_at=excluded.updated_at`).run({
        ...post, seenAt,
        isReply: Number(post.isReply), isRepost: Number(post.isRepost), isQuote: Number(post.isQuote),
        isPromoted: Number(post.isPromoted), hasImage: Number(post.hasImage), hasVideo: Number(post.hasVideo),
      });
      const prior = this.db.prepare("SELECT seen_count FROM run_posts WHERE run_id=? AND tweet_id=?").get(runId, post.tweetId) as { seen_count: number } | undefined;
      isNewInRun = !prior;
      if (!prior) {
        this.db.prepare(`INSERT INTO run_posts(run_id,tweet_id,first_position,first_scroll_index,first_seen_at,last_seen_at)
          VALUES(?,?,?,?,?,?)`).run(runId, post.tweetId, position, scrollIndex, seenAt, seenAt);
      } else {
        this.db.prepare("UPDATE run_posts SET seen_count=seen_count+1,last_seen_at=? WHERE run_id=? AND tweet_id=?")
          .run(seenAt, runId, post.tweetId);
      }
    });
    tx();
    const links = normalizeLinks([...(post.externalLinks ?? []), ...extractUrlsFromText(post.text)]);
    if (links.length > 0) this.savePostLinks(post.tweetId, links, new Date(seenAt));
    if (post.mediaUrls && post.mediaUrls.length > 0) {
      this.savePostMedia(post.tweetId, post.mediaUrls, post.hasVideo ? "video" : "image", new Date(seenAt));
    }
    const counts = this.db.prepare("SELECT COUNT(*) AS unique_posts FROM run_posts WHERE run_id=?").get(runId) as { unique_posts: number };
    return { isNewGlobal, isNewInRun, uniquePosts: counts.unique_posts };
  }

  finishRun(id: number, status: CaptureStatus, stopReason: StopReason | null, scrollCount: number, errorMessage: string | null = null): void {
    this.db.prepare(`UPDATE capture_runs SET finished_at=?,status=?,stop_reason=?,scroll_count=?,
      unique_posts=(SELECT COUNT(*) FROM run_posts WHERE run_id=?),
      globally_new_posts=(SELECT COUNT(*) FROM run_posts rp JOIN posts p USING(tweet_id) WHERE rp.run_id=? AND p.first_seen_at >= (SELECT started_at FROM capture_runs WHERE id=?)),
      error_message=? WHERE id=?`).run(nowIso(), status, stopReason, scrollCount, id, id, id, errorMessage, id);
  }

  getRun(id: number): Record<string, unknown> | undefined {
    return this.db.prepare("SELECT * FROM capture_runs WHERE id=?").get(id) as Record<string, unknown> | undefined;
  }

  getPostSeenCount(runId: number, tweetId: string): number {
    const row = this.db.prepare("SELECT seen_count FROM run_posts WHERE run_id=? AND tweet_id=?").get(runId, tweetId) as { seen_count: number } | undefined;
    return row?.seen_count ?? 0;
  }

  // ---------------------------------------------------------------------------
  // 关键词倒排（聚类语料 + 本地检索）
  // ---------------------------------------------------------------------------

  savePostTerms(tweetId: string, frequency: TermFrequency): void {
    const insert = this.db.prepare("INSERT INTO post_terms(term,tweet_id,tf) VALUES(?,?,?) ON CONFLICT(term,tweet_id) DO UPDATE SET tf=excluded.tf");
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM post_terms WHERE tweet_id=?").run(tweetId);
      for (const [term, tf] of frequency) insert.run(term, tweetId, tf);
    });
    tx();
  }

  /** 跨帖语料统计。IDF 依赖它，所以先有语料才谈得上“一个词有多罕见”。 */
  getCorpusStats(): CorpusStats {
    const documentCount = Number((this.db.prepare("SELECT COUNT(*) AS n FROM posts").get() as { n: number }).n);
    const rows = this.db.prepare("SELECT term, COUNT(*) AS df FROM post_terms GROUP BY term").all() as { term: string; df: number }[];
    const documentFrequency = new Map<string, number>();
    for (const row of rows) documentFrequency.set(row.term, row.df);
    return { documentCount, documentFrequency };
  }

  /** 本地全文检索：按关键词命中帖子，按 IDF 权重评分，不联网、不依赖 FTS 分词。 */
  searchPosts(query: string, limit = 20): StoredPost[] {
    // 中文整句不能当成一个词去查（倒排表里存的是 2–4 字切片），
    // 所以把连续中文串再切成 2 字与 3 字词，这样「GPT-5.2 的上下文多长」也能命中。
    const terms = new Set<string>();
    for (const chunk of query.toLowerCase().match(/[\u4e00-\u9fa5]+|[a-z][a-z0-9.\-_+]*|\d+(?:\.\d+)?[a-z%]*/g) ?? []) {
      if (/[\u4e00-\u9fa5]/.test(chunk)) {
        if (chunk.length <= 4) terms.add(chunk);
        for (let i = 0; i + 2 <= chunk.length; i++) terms.add(chunk.slice(i, i + 2));
      } else if (chunk.length >= 2) {
        terms.add(chunk);
      }
    }
    if (terms.size === 0) return [];
    const corpus = this.getCorpusStats();
    const score = new Map<string, number>();
    for (const term of terms) {
      const idf = Math.log((corpus.documentCount + 1) / ((corpus.documentFrequency.get(term) ?? 0) + 1)) + 1;
      const rows = this.db.prepare("SELECT tweet_id, tf FROM post_terms WHERE term=?").all(term) as { tweet_id: string; tf: number }[];
      for (const row of rows) score.set(row.tweet_id, (score.get(row.tweet_id) ?? 0) + idf * (1 + Math.log(row.tf)));
    }
    const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
    return ranked.map(([tweetId]) => this.getPost(tweetId)).filter((post): post is StoredPost => post !== null);
  }

  getPost(tweetId: string): StoredPost | null {
    const row = this.db.prepare("SELECT * FROM posts WHERE tweet_id=?").get(tweetId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      tweetId: String(row.tweet_id),
      authorHandle: row.author_handle as string | null,
      authorName: row.author_name as string | null,
      text: row.text as string | null,
      canonicalUrl: String(row.canonical_url),
      publishedAt: row.published_at as string | null,
      isReply: Boolean(row.is_reply),
      isRepost: Boolean(row.is_repost),
      isQuote: Boolean(row.is_quote),
      isPromoted: Boolean(row.is_promoted),
      hasImage: Boolean(row.has_image),
      hasVideo: Boolean(row.has_video),
      firstSeenAt: String(row.first_seen_at),
      lastSeenAt: String(row.last_seen_at),
    };
  }

  // ---------------------------------------------------------------------------
  // 话题
  // ---------------------------------------------------------------------------

  getTopicIdForPost(tweetId: string): number | null {
    const row = this.db.prepare("SELECT topic_id FROM post_topics WHERE tweet_id=?").get(tweetId) as { topic_id: number } | undefined;
    return row?.topic_id ?? null;
  }

  getTopic(id: number): TopicRow | null {
    return (this.db.prepare("SELECT * FROM topics WHERE id=?").get(id) as TopicRow | undefined) ?? null;
  }

  getTopicBySlug(slug: string): TopicRow | null {
    return (this.db.prepare("SELECT * FROM topics WHERE slug=?").get(slug) as TopicRow | undefined) ?? null;
  }

  /** 聚类候选：最近活跃的话题优先，避免与很久以前的话题误合并。 */
  getTopicCandidates(limit = 200): { id: number; slug: string; last_seen_at: string }[] {
    return this.db
      .prepare("SELECT id, slug, last_seen_at FROM topics WHERE status != 'dormant' ORDER BY last_seen_at DESC LIMIT ?")
      .all(limit) as { id: number; slug: string; last_seen_at: string }[];
  }

  getTopicSlugs(): Set<string> {
    const rows = this.db.prepare("SELECT slug FROM topics").all() as { slug: string }[];
    return new Set(rows.map((row) => row.slug));
  }

  getTopicAnchors(topicId: number): Map<string, Anchor> {
    const rows = this.db.prepare("SELECT term, weight, kind FROM topic_anchors WHERE topic_id=?").all(topicId) as Anchor[];
    return new Map(rows.map((row) => [row.term, row]));
  }

  saveTopicAnchors(topicId: number, anchors: Map<string, Anchor>): void {
    const insert = this.db.prepare("INSERT INTO topic_anchors(topic_id,term,weight,kind) VALUES(?,?,?,?) ON CONFLICT(topic_id,term) DO UPDATE SET weight=excluded.weight");
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM topic_anchors WHERE topic_id=?").run(topicId);
      for (const anchor of anchors.values()) insert.run(topicId, anchor.term, anchor.weight, anchor.kind);
    });
    tx();
  }

  createTopic(input: { slug: string; title: string; anchors: Map<string, Anchor>; now: Date }): number {
    const iso = input.now.toISOString();
    const day = localDateKey(input.now);
    const id = Number(
      this.db
        .prepare(`INSERT INTO topics(slug,title,status,first_seen_at,last_seen_at,discovered_on,last_observed_on,created_at,updated_at)
          VALUES(?,?,'active',?,?,?,?,?,?)`)
        .run(input.slug, input.title, iso, iso, day, day, iso, iso).lastInsertRowid,
    );
    this.saveTopicAnchors(id, input.anchors);
    return id;
  }

  assignPostToTopic(tweetId: string, topicId: number, method: "anchor" | "manual", score: number, now = new Date()): void {
    this.db
      .prepare(`INSERT INTO post_topics(tweet_id,topic_id,method,score,assigned_at) VALUES(?,?,?,?,?)
        ON CONFLICT(tweet_id) DO UPDATE SET topic_id=excluded.topic_id,method=excluded.method,score=excluded.score,assigned_at=excluded.assigned_at`)
      .run(tweetId, topicId, method, score, now.toISOString());
  }

  /** 话题内最早一条帖子的首次观察时间，用于重建时回填发现日期。 */
  getEarliestPostSeen(topicId: number): string | null {
    const row = this.db
      .prepare(`SELECT MIN(p.first_seen_at) AS first FROM post_topics pt
                JOIN posts p ON p.tweet_id = pt.tweet_id WHERE pt.topic_id=?`)
      .get(topicId) as { first: string | null } | undefined;
    return row?.first ?? null;
  }

  /**
   * 把话题的“发现时间”回填到最早观察时间。
   *
   * 只在 recluster 重建时使用：重建会让所有话题看起来都是刚刚发现的，
   * 从而污染简报的「今天新发现」。注意 last_seen_at 不回填——那是真实观察时间。
   */
  backdateTopicDiscovery(topicId: number, firstSeenAt: string): void {
    this.db
      .prepare("UPDATE topics SET first_seen_at=?, discovered_on=? WHERE id=?")
      .run(firstSeenAt, localDateKey(new Date(firstSeenAt)), topicId);
  }

  /**
   * 幂等记录“正在发酵”事件：同一个 run 对同一个话题只写一次。
   * 返回 true 表示本次是新写入，调用方据此计数。
   */
  markSurgingOnce(topicId: number, runId: number, now: Date, observed: number): boolean {
    const existing = this.db
      .prepare("SELECT id FROM topic_events WHERE topic_id=? AND run_id=? AND kind='surging' LIMIT 1")
      .get(topicId, runId) as { id: number } | undefined;
    if (existing) return false;
    this.recordTopicEvent(topicId, runId, "surging", now, `本轮被推荐 ${observed} 次`);
    return true;
  }

  getTopicLifecycle(topicId: number): { lastSeenAt: string } | null {
    const row = this.db.prepare("SELECT last_seen_at FROM topics WHERE id=?").get(topicId) as { last_seen_at: string } | undefined;
    return row ? { lastSeenAt: row.last_seen_at } : null;
  }

  /**
   * 重算话题标题。
   *
   * 标题质量直接决定沉淀库能不能读，而单条帖子的“最强词”往往是噪声
   * （"supports"、"completes"）。改用**话题内文档频率**排序：一个词出现在越多
   * 相关帖子里，就越可能是这件事的名字；再优先选实体型词（标签/型号/专名）。
   */
  retitleTopic(topicId: number): void {
    const topic = this.getTopic(topicId);
    if (!topic) return;

    // 中文没有分词器，二元字组会切出“一次”“不错”这类碎片，不适合当标题。
    // 因此标题优先用实体型词（标签/型号/专名/数量），没有就退回代表性帖子的首句。
    const rows = this.db
      .prepare(`SELECT t.term AS term, COUNT(DISTINCT t.tweet_id) AS df, SUM(t.tf) AS tf, MAX(ta.weight) AS weight
                FROM post_topics pt
                JOIN post_terms t ON t.tweet_id = pt.tweet_id
                JOIN topic_anchors ta ON ta.topic_id = pt.topic_id AND ta.term = t.term
                WHERE pt.topic_id = ? AND ta.kind != 'url' AND t.term NOT LIKE 'url:%' AND t.term NOT LIKE 'repo:%'
                GROUP BY t.term
                ORDER BY df DESC, weight DESC, t.term ASC
                LIMIT 20`)
      .all(topicId) as { term: string; df: number; tf: number; weight: number }[];
    if (rows.length === 0) return;

    const isEntityTerm = (term: string): boolean => /^[@#$]/.test(term) || /[a-z0-9]/.test(term);
    // 只有“多帖共享”的实体词才配当标题：df=1 的英文词往往是 "completes"、"supports"
    // 这类叙述性动词，拼出来的标题毫无信息量。
    const entities = rows
      .filter((row) => isEntityTerm(row.term) && row.df >= 2)
      .sort((a, b) => b.df - a.df || b.weight - a.weight || b.tf - a.tf || a.term.localeCompare(b.term))
      .slice(0, 3)
      .map((row) => row.term);

    let title = entities.join(" · ");
    if (!title) {
      // 纯中文话题：用被推荐最多的那条帖子的首句，比字组碎片可读得多。
      const representative = this.db
        .prepare(`SELECT p.text AS text FROM post_topics pt
                  JOIN posts p ON p.tweet_id = pt.tweet_id
                  LEFT JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
                  WHERE pt.topic_id = ?
                  GROUP BY p.tweet_id
                  ORDER BY COALESCE(SUM(rp.seen_count),0) DESC, p.first_seen_at ASC
                  LIMIT 1`)
        .get(topicId) as { text: string | null } | undefined;
      title = firstSentence(representative?.text ?? "") || topic.title;
    }
    if (title && title !== topic.title) {
      this.db.prepare("UPDATE topics SET title=?,updated_at=? WHERE id=?").run(title, nowIso(), topicId);
    }
  }

  /**
   * 重新聚合话题的统计字段。全部从底表算，保证可以随时重算而不会漂移。
   * observation_count 是“同一话题被推荐的总次数”，跨 run 累加 run_posts.seen_count。
   */
  refreshTopicStats(topicId: number, now = new Date()): { status: TopicStatus; observationCount: number; postCount: number } {
    const aggregate = this.db
      .prepare(`SELECT COUNT(DISTINCT pt.tweet_id) AS post_count,
                       COUNT(DISTINCT p.author_handle) AS author_count,
                       COALESCE(SUM(rp.seen_count), 0) AS observation_count,
                       MIN(p.first_seen_at) AS first_seen,
                       MAX(rp.last_seen_at) AS last_seen
                FROM post_topics pt
                JOIN posts p ON p.tweet_id = pt.tweet_id
                LEFT JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
                WHERE pt.topic_id = ?`)
      .get(topicId) as { post_count: number; author_count: number; observation_count: number; first_seen: string | null; last_seen: string | null };
    const lastSeen = aggregate.last_seen ?? now.toISOString();
    const status = statusFor(lastSeen, now);
    this.db
      .prepare(`UPDATE topics SET observation_count=?,post_count=?,author_count=?,first_seen_at=COALESCE(?,first_seen_at),
        last_seen_at=?,last_observed_on=?,status=?,updated_at=? WHERE id=?`)
      .run(
        Number(aggregate.observation_count),
        Number(aggregate.post_count),
        Number(aggregate.author_count),
        aggregate.first_seen,
        lastSeen,
        localDateKey(new Date(lastSeen)),
        status,
        now.toISOString(),
        topicId,
      );
    return { status, observationCount: Number(aggregate.observation_count), postCount: Number(aggregate.post_count) };
  }

  /** 把卡片写入话题；失败时记录 card_error 而不是丢掉话题。 */
  saveTopicCard(topicId: number, card: TopicCard | null, model: string, now = new Date(), error: string | null = null): void {
    if (card) {
      this.db
        .prepare("UPDATE topics SET card_json=?,card_generated_at=?,card_model=?,card_error=NULL,summary=?,updated_at=? WHERE id=?")
        .run(JSON.stringify(card), now.toISOString(), model, card.whatItIs, now.toISOString(), topicId);
    } else {
      this.db.prepare("UPDATE topics SET card_error=?,card_model=?,updated_at=? WHERE id=?").run(error ?? "unknown", model, now.toISOString(), topicId);
    }
  }

  recordTopicEvent(topicId: number, runId: number | null, kind: TopicEventKind, at: Date, detail: string | null = null): void {
    this.db
      .prepare("INSERT INTO topic_events(topic_id,run_id,kind,occurred_at,local_date,detail) VALUES(?,?,?,?,?,?)")
      .run(topicId, runId, kind, at.toISOString(), localDateKey(at), detail);
  }

  getTopicPosts(topicId: number, limit = 10): TopicPostRow[] {
    return this.db
      .prepare(`SELECT p.tweet_id,p.canonical_url,p.author_handle,p.author_name,p.text,p.published_at,
                       COALESCE(SUM(rp.seen_count),0) AS seen_count, MIN(p.first_seen_at) AS first_seen_at
                FROM post_topics pt JOIN posts p ON p.tweet_id = pt.tweet_id
                LEFT JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
                WHERE pt.topic_id = ?
                GROUP BY p.tweet_id ORDER BY seen_count DESC, p.first_seen_at ASC LIMIT ?`)
      .all(topicId, limit) as TopicPostRow[];
  }

  getTopicAuthors(topicId: number): string[] {
    const rows = this.db
      .prepare(`SELECT p.author_handle, COUNT(DISTINCT p.tweet_id) AS n FROM post_topics pt
                JOIN posts p ON p.tweet_id = pt.tweet_id
                WHERE pt.topic_id = ? AND p.author_handle IS NOT NULL
                GROUP BY p.author_handle ORDER BY n DESC, p.author_handle ASC LIMIT 5`)
      .all(topicId) as { author_handle: string; n: number }[];
    return rows.map((row) => row.author_handle);
  }

  listTopics(options: { status?: TopicStatus; limit?: number; sinceDays?: number } = {}): TopicRow[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.status) { clauses.push("status=?"); params.push(options.status); }
    if (options.sinceDays !== undefined) {
      clauses.push("last_seen_at >= ?");
      params.push(new Date(Date.now() - options.sinceDays * 86_400_000).toISOString());
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT * FROM topics ${where} ORDER BY last_seen_at DESC LIMIT ?`)
      .all(...params, options.limit ?? 40) as TopicRow[];
  }

  // ---------------------------------------------------------------------------
  // 报告数据
  // ---------------------------------------------------------------------------

  /**
   * 日报数据：以“话题”为组织单位，而不是逐条帖子。
   * 这是本工具和普通抓取脚本的根本区别——同样刷了 40 次，沉淀下来的是 1 张卡片。
   */
  getDailyBrief(date: string, excludePromoted: boolean): DailyBrief {
    const validRunFilter = "(status='completed' OR (status IN ('interrupted','failed') AND unique_posts>0))";
    const runs = this.db
      .prepare(`SELECT * FROM capture_runs WHERE ${validRunFilter} AND date(started_at,'localtime')=? ORDER BY started_at`)
      .all(date) as RunRow[];
    const runIds = runs.map((run) => run.id);
    const placeholders = runIds.map(() => "?").join(",");

    const stats = {
      runCount: runs.length,
      uniquePosts: runIds.length
        ? Number((this.db.prepare(`SELECT COUNT(DISTINCT tweet_id) AS n FROM run_posts WHERE run_id IN (${placeholders})`).get(...runIds) as { n: number }).n)
        : 0,
      globallyNewPosts: runIds.length
        ? Number((this.db.prepare(
            `SELECT COUNT(DISTINCT p.tweet_id) AS n FROM run_posts rp JOIN posts p USING(tweet_id)
             WHERE rp.run_id IN (${placeholders}) AND date(p.first_seen_at,'localtime')=?`,
          ).get(...runIds, date) as { n: number }).n)
        : 0,
      promotedPosts: runIds.length
        ? Number((this.db.prepare(`SELECT COUNT(DISTINCT rp.tweet_id) AS n FROM run_posts rp JOIN posts p USING(tweet_id) WHERE rp.run_id IN (${placeholders}) AND p.is_promoted=1`).get(...runIds) as { n: number }).n)
        : 0,
      topicCount: 0,
      newTopicCount: 0,
      resurfacedTopicCount: 0,
      surgingTopicCount: 0,
      repeatRatio: 0,
    };

    const topicRows = runIds.length
      ? (this.db
          .prepare(`SELECT DISTINCT t.* FROM topics t
                    JOIN post_topics pt ON pt.topic_id = t.id
                    JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
                    WHERE rp.run_id IN (${placeholders})
                    ORDER BY t.last_seen_at DESC`)
          .all(...runIds) as TopicRow[])
      : [];

    const topics: BriefTopic[] = topicRows.map((row) => this.toBriefTopic(row, runIds, date, excludePromoted));
    const visible = topics.filter((topic) => topic.postCount > 0 && (excludePromoted ? topic.topPosts.length > 0 : true));

    stats.topicCount = visible.length;
    stats.newTopicCount = visible.filter((topic) => topic.isNewToday).length;
    stats.resurfacedTopicCount = visible.filter((topic) => topic.isResurfacedToday).length;
    stats.surgingTopicCount = visible.filter((topic) => topic.isSurgingToday).length;
    stats.repeatRatio = visible.length === 0 ? 0 : Number((stats.uniquePosts / visible.length).toFixed(2));

    const previous7Days: Record<string, number> = {};
    for (let offset = 7; offset >= 1; offset--) {
      const key = addLocalDays(date, -offset);
      const dayRuns = this.db
        .prepare(`SELECT id FROM capture_runs WHERE ${validRunFilter} AND date(started_at,'localtime')=?`)
        .all(key) as { id: number }[];
      const ids = dayRuns.map((run) => run.id);
      previous7Days[key] = ids.length
        ? Number((this.db.prepare(`SELECT COUNT(DISTINCT tweet_id) AS n FROM run_posts WHERE run_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as { n: number }).n)
        : 0;
    }

    return {
      date,
      stats,
      runs: runs.map((run) => ({ ...run })),
      topics: visible,
      recurring: visible.filter((topic) => topic.observationCount > topic.postCount),
      previous7Days,
    };
  }

  private toBriefTopic(row: TopicRow, runIds: number[], date: string, excludePromoted: boolean): BriefTopic {
    const placeholders = runIds.map(() => "?").join(",");
    const observedInWindow = runIds.length
      ? Number(
          (this.db
            .prepare(`SELECT COALESCE(SUM(rp.seen_count),0) AS n FROM run_posts rp
                      JOIN post_topics pt ON pt.tweet_id = rp.tweet_id
                      WHERE pt.topic_id=? AND rp.run_id IN (${placeholders})`)
            .get(row.id, ...runIds) as { n: number }).n,
        )
      : 0;

    const promotedClause = excludePromoted ? "AND p.is_promoted = 0" : "";
    const posts = this.db
      .prepare(`SELECT p.tweet_id,p.canonical_url,p.author_handle,p.author_name,p.text,p.published_at,
                       COALESCE(SUM(rp.seen_count),0) AS seen_count, MIN(p.first_seen_at) AS first_seen_at
                FROM post_topics pt JOIN posts p ON p.tweet_id = pt.tweet_id
                LEFT JOIN run_posts rp ON rp.tweet_id = pt.tweet_id AND rp.run_id IN (${placeholders})
                WHERE pt.topic_id=? ${promotedClause}
                GROUP BY p.tweet_id
                HAVING COALESCE(SUM(rp.seen_count),0) > 0 OR ? = 1
                ORDER BY seen_count DESC, p.first_seen_at ASC LIMIT 3`)
      .all(...runIds, row.id, excludePromoted ? 0 : 1) as TopicPostRow[];

    const card = parseCard(row.card_json);
    // 事件表已存了本地日期，直接按 local_date 比对即可。
    // 之前用 UTC 零点比较 occurred_at，在东八区会漏掉本地 00:00–08:00 的事件。
    const wasQuiet = this.db
      .prepare("SELECT COUNT(*) AS n FROM topic_events WHERE topic_id=? AND kind='resurfaced' AND local_date=?")
      .get(row.id, date) as { n: number };
    const surgingToday = this.db
      .prepare("SELECT COUNT(*) AS n FROM topic_events WHERE topic_id=? AND kind='surging' AND local_date=?")
      .get(row.id, date) as { n: number };

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      card,
      status: row.status,
      observationCount: row.observation_count,
      postCount: row.post_count,
      authorCount: row.author_count,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      observedInWindow,
      isNewToday: row.discovered_on === date,
      isResurfacedToday: Number(wasQuiet.n) > 0,
      isSurgingToday: Number(surgingToday.n) > 0,
      topPosts: posts,
      topAuthors: this.getTopicAuthors(row.id),
    };
  }

  /**
   * 区间综述数据：把 [from, to] 内被观察到的所有话题聚合在一起。
   * 与日报的区别是“跨天去重”——同一话题在 7 天里被推 200 次也只算一个话题。
   */
  getWindowReview(from: string, to: string, excludePromoted: boolean): WindowReview {
    const runRows = this.db
      .prepare(`SELECT * FROM capture_runs
                WHERE (status='completed' OR (status IN ('interrupted','failed') AND unique_posts>0))
                  AND date(started_at,'localtime') BETWEEN ? AND ? ORDER BY started_at`)
      .all(from, to) as RunRow[];
    const runIds = runRows.map((run) => run.id);
    const placeholders = runIds.map(() => "?").join(",");

    const totalPosts = runIds.length
      ? Number((this.db.prepare(`SELECT COUNT(DISTINCT tweet_id) AS n FROM run_posts WHERE run_id IN (${placeholders})`).get(...runIds) as { n: number }).n)
      : 0;

    const topicRows = runIds.length
      ? (this.db
          .prepare(`SELECT DISTINCT t.* FROM topics t
                    JOIN post_topics pt ON pt.topic_id=t.id
                    JOIN run_posts rp ON rp.tweet_id=pt.tweet_id
                    WHERE rp.run_id IN (${placeholders})
                    ORDER BY t.observation_count DESC, t.last_seen_at DESC`)
          .all(...runIds) as TopicRow[])
      : [];

    const topics = topicRows.map((row) => {
      const windowSeen = Number(
        (this.db
          .prepare(`SELECT COALESCE(SUM(rp.seen_count),0) AS n FROM run_posts rp
                    JOIN post_topics pt ON pt.tweet_id=rp.tweet_id
                    WHERE pt.topic_id=? AND rp.run_id IN (${placeholders})`)
          .get(row.id, ...runIds) as { n: number }).n,
      );
      const events = this.db
        .prepare("SELECT kind, local_date FROM topic_events WHERE topic_id=? AND local_date BETWEEN ? AND ?")
        .all(row.id, from, to) as { kind: string; local_date: string }[];
      return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        card: parseCard(row.card_json),
        summary: row.summary,
        status: row.status,
        observationCount: row.observation_count,
        windowObservations: windowSeen,
        postCount: row.post_count,
        authorCount: row.author_count,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        isNew: events.some((event) => event.kind === "discovered"),
        resurfaced: events.some((event) => event.kind === "resurfaced"),
        surging: events.some((event) => event.kind === "surging"),
        topPosts: this.getTopicPosts(row.id, 2).map((post) => ({
          authorHandle: post.author_handle,
          canonicalUrl: post.canonical_url,
          text: post.text,
          seenCount: post.seen_count,
        })),
      };
    });

    return {
      from,
      to,
      stats: {
        runCount: runRows.length,
        uniquePosts: totalPosts,
        topicCount: topics.length,
        newTopics: topics.filter((topic) => topic.isNew).length,
        resurfacedTopics: topics.filter((topic) => topic.resurfaced).length,
        avgObservationsPerTopic: topics.length ? Number((topics.reduce((sum, topic) => sum + topic.windowObservations, 0) / topics.length).toFixed(2)) : 0,
      },
      topics: excludePromoted ? topics.filter((topic) => topic.topPosts.length > 0) : topics,
    };
  }

  getStats(): {
    totalPosts: number;
    totalRuns: number;
    totalTopics: number;
    activeTopics: number;
    /** 话题被推荐次数的总和（跨 run 累加），用来算真实平均值。 */
    totalObservations: number;
    recentRuns: RunRow[];
    topAuthors: { author_handle: string | null; count: number }[];
    stopReasons: { stop_reason: string; count: number }[];
  } {
    return {
      totalPosts: (this.db.prepare("SELECT COUNT(*) n FROM posts").get() as { n: number }).n,
      totalRuns: (this.db.prepare("SELECT COUNT(*) n FROM capture_runs").get() as { n: number }).n,
      totalTopics: (this.db.prepare("SELECT COUNT(*) n FROM topics").get() as { n: number }).n,
      activeTopics: (this.db.prepare("SELECT COUNT(*) n FROM topics WHERE status='active'").get() as { n: number }).n,
      totalObservations: (this.db.prepare("SELECT COALESCE(SUM(observation_count),0) n FROM topics").get() as { n: number }).n,
      recentRuns: this.db.prepare("SELECT * FROM capture_runs ORDER BY started_at DESC LIMIT 7").all() as RunRow[],
      topAuthors: this.db.prepare("SELECT p.author_handle,COUNT(DISTINCT rp.tweet_id) count FROM run_posts rp JOIN posts p USING(tweet_id) GROUP BY p.author_handle ORDER BY count DESC LIMIT 10").all() as { author_handle: string | null; count: number }[],
      stopReasons: this.db.prepare("SELECT stop_reason,COUNT(*) count FROM capture_runs WHERE stop_reason IS NOT NULL GROUP BY stop_reason ORDER BY count DESC").all() as { stop_reason: string; count: number }[],
    };
  }

  // ---------------------------------------------------------------------------
  // 维护操作
  // ---------------------------------------------------------------------------

  /**
   * 合并话题：把 sourceIds 的帖子与锚点并入 targetId，然后删除源话题。
   *
   * 存在的理由：确定性聚类只认词面，跨语言（"Starship" vs "星舰"）无法自动合并。
   * 与其硬编码双语词典，不如让用户手动合并一次——锚点合并后，以后两条语言线
   * 的帖子都会自动挂到同一个话题上，等于从一次纠正里学习。
   */
  mergeTopics(targetId: number, sourceIds: number[], now = new Date()): number {
    if (this.getTopic(targetId) === null) return 0;
    const sources = [...new Set(sourceIds)].filter((id) => id !== targetId && this.getTopic(id) !== null);
    if (!sources.length) return 0;
    let moved = 0;
    const tx = this.db.transaction(() => {
      for (const sourceId of sources) {
        const result = this.db
          .prepare("UPDATE post_topics SET topic_id=?, method='manual', assigned_at=? WHERE topic_id=?")
          .run(targetId, now.toISOString(), sourceId);
        moved += result.changes;
        // 源话题的锚点全部并入目标，未来两种表述都能命中。
        this.db
          .prepare(`INSERT INTO topic_anchors(topic_id,term,weight,kind)
                    SELECT ?, term, weight, kind FROM topic_anchors WHERE topic_id=?
                    ON CONFLICT(topic_id,term) DO UPDATE SET weight=MAX(topic_anchors.weight, excluded.weight)`)
          .run(targetId, sourceId);
        this.db.prepare("UPDATE topic_events SET topic_id=? WHERE topic_id=?").run(targetId, sourceId);
        this.db
          .prepare(
            `INSERT OR IGNORE INTO topic_projects(topic_id, project_id, relation, created_at)
             SELECT ?, project_id, relation, created_at FROM topic_projects WHERE topic_id=?`,
          )
          .run(targetId, sourceId);
        this.db.prepare("DELETE FROM topic_anchors WHERE topic_id=?").run(sourceId);
        this.db.prepare("DELETE FROM topics WHERE id=?").run(sourceId);
      }
    });
    tx();
    this.retitleTopic(targetId);
    this.refreshTopicStats(targetId, now);
    this.refreshTopicInterests(targetId, now);
    this.db
      .prepare("INSERT INTO topic_events(topic_id,run_id,kind,occurred_at,local_date,detail) VALUES(?,NULL,'discovered',?,?,?)")
      .run(targetId, now.toISOString(), localDateKey(now), `手动合并了 ${sources.length} 个话题`);
    return moved;
  }

  /** 清空话题归属，用于算法调整后重新聚类。帖子、run、历史观察全部保留。 */
  resetClusters(rebuildTerms: boolean): void {
    const tx = this.db.transaction(() => {
      this.db.exec("DELETE FROM topic_events; DELETE FROM post_topics; DELETE FROM topic_anchors; DELETE FROM topics;");
      if (rebuildTerms) this.db.exec("DELETE FROM post_terms;");
    });
    tx();
  }

  getAllPosts(): ExtractedPost[] {
    const rows = this.db.prepare("SELECT * FROM posts ORDER BY first_seen_at").all() as Record<string, unknown>[];
    return rows.map((row) => ({
      tweetId: String(row.tweet_id),
      authorHandle: row.author_handle as string | null,
      authorName: row.author_name as string | null,
      text: row.text as string | null,
      canonicalUrl: String(row.canonical_url),
      publishedAt: row.published_at as string | null,
      isReply: Boolean(row.is_reply),
      isRepost: Boolean(row.is_repost),
      isQuote: Boolean(row.is_quote),
      isPromoted: Boolean(row.is_promoted),
      hasImage: Boolean(row.has_image),
      hasVideo: Boolean(row.has_video),
    }));
  }

  recordReport(kind: "daily" | "weekly" | "topic", subject: string, date: string, path: string, now = new Date()): void {
    this.db
      .prepare(`INSERT INTO reports(kind,subject,local_date,path,created_at) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,subject) DO UPDATE SET path=excluded.path,local_date=excluded.local_date,created_at=excluded.created_at`)
      .run(kind, subject, date, path, now.toISOString());
  }

  listReports(limit = 20): { kind: string; subject: string; local_date: string; path: string }[] {
    return this.db.prepare("SELECT kind,subject,local_date,path FROM reports ORDER BY created_at DESC LIMIT ?").all(limit) as {
      kind: string; subject: string; local_date: string; path: string;
    }[];
  }

  // ---------------------------------------------------------------------------
  // 单条推文的评论区总结（按需）
  // ---------------------------------------------------------------------------

  getTweetSummary(tweetId: string): TweetSummaryRow | null {
    return (
      this.db.prepare("SELECT * FROM tweet_summaries WHERE tweet_id=?").get(tweetId) as TweetSummaryRow | undefined
    ) ?? null;
  }

  /** 写入/更新一条推文的评论总结；同一 tweet_id 只保留最新一份。 */
  saveTweetSummary(
    tweetId: string,
    input: { summary: string | null; replyCount: number; model: string | null; error: string | null },
    now = new Date(),
  ): void {
    this.db
      .prepare(`INSERT INTO tweet_summaries(tweet_id,summary,reply_count,model,error,generated_at)
        VALUES(?,?,?,?,?,?)
        ON CONFLICT(tweet_id) DO UPDATE SET summary=excluded.summary,reply_count=excluded.reply_count,
          model=excluded.model,error=excluded.error,generated_at=excluded.generated_at`)
      .run(tweetId, input.summary, input.replyCount, input.model, input.error, now.toISOString());
  }

  // ---------------------------------------------------------------------------
  // 划词解释缓存
  // ---------------------------------------------------------------------------

  getConceptNote(termKey: string): ConceptNoteRow | null {
    return (
      this.db.prepare("SELECT * FROM concept_notes WHERE term_key=?").get(termKey) as ConceptNoteRow | undefined
    ) ?? null;
  }

  /** 写入/更新一条术语解释；同一 term_key 只保留最新一份。 */
  saveConceptNote(
    termKey: string,
    term: string,
    input: { explanation: string | null; model: string | null; error: string | null },
    now = new Date(),
  ): void {
    this.db
      .prepare(`INSERT INTO concept_notes(term_key,term,explanation,model,error,generated_at)
        VALUES(?,?,?,?,?,?)
        ON CONFLICT(term_key) DO UPDATE SET term=excluded.term,explanation=excluded.explanation,
          model=excluded.model,error=excluded.error,generated_at=excluded.generated_at`)
      .run(termKey, term, input.explanation, input.model, input.error, now.toISOString());
  }

  // ---------------------------------------------------------------------------
  // 话题反馈
  // ---------------------------------------------------------------------------

  addTopicFeedback(topicId: number, kind: "good" | "mixed", now = new Date()): void {
    this.db
      .prepare("INSERT INTO topic_feedback(topic_id,kind,created_at) VALUES(?,?,?)")
      .run(topicId, kind, now.toISOString());
  }

  getTopicFeedback(topicId: number): TopicFeedbackCount {
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(CASE WHEN kind='good' THEN 1 ELSE 0 END),0) AS good,
                       COALESCE(SUM(CASE WHEN kind='mixed' THEN 1 ELSE 0 END),0) AS mixed
                FROM topic_feedback WHERE topic_id=?`)
      .get(topicId) as { good: number; mixed: number };
    return { good: Number(row.good), mixed: Number(row.mixed) };
  }

  // ---------------------------------------------------------------------------
  // 话题标记（已读 / 收藏）
  // ---------------------------------------------------------------------------

  /** 批量取话题标记，供一次渲染整页时避免 N 次查询。 */
  getTopicMarks(topicIds: number[]): Map<number, TopicMarkRow> {
    const result = new Map<number, TopicMarkRow>();
    const ids = [...new Set(topicIds)].filter((id) => Number.isInteger(id));
    if (ids.length === 0) return result;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT topic_id, read_at, favorite_at, dismissed_at FROM topic_marks WHERE topic_id IN (${placeholders})`)
      .all(...ids) as TopicMarkRow[];
    for (const row of rows) result.set(row.topic_id, row);
    return result;
  }

  getTopicMark(topicId: number): TopicMarkRow | null {
    return (
      (this.db.prepare("SELECT topic_id, read_at, favorite_at, dismissed_at FROM topic_marks WHERE topic_id=?").get(topicId) as
        | TopicMarkRow
        | undefined) ?? null
    );
  }

  setTopicRead(topicId: number, read: boolean, now = new Date()): void {
    if (read) {
      this.db
        .prepare(
          `INSERT INTO topic_marks(topic_id, read_at) VALUES(?,?)
           ON CONFLICT(topic_id) DO UPDATE SET read_at=excluded.read_at`,
        )
        .run(topicId, now.toISOString());
    } else {
      this.db.prepare("UPDATE topic_marks SET read_at=NULL WHERE topic_id=?").run(topicId);
      this.pruneEmptyMark(topicId);
    }
  }

  setTopicFavorite(topicId: number, favorite: boolean, now = new Date()): void {
    if (favorite) {
      this.db
        .prepare(
          `INSERT INTO topic_marks(topic_id, favorite_at) VALUES(?,?)
           ON CONFLICT(topic_id) DO UPDATE SET favorite_at=excluded.favorite_at`,
        )
        .run(topicId, now.toISOString());
    } else {
      this.db.prepare("UPDATE topic_marks SET favorite_at=NULL WHERE topic_id=?").run(topicId);
      this.pruneEmptyMark(topicId);
    }
  }

  setTopicDismissed(topicId: number, dismissed: boolean, now = new Date()): void {
    if (dismissed) {
      this.db
        .prepare(
          `INSERT INTO topic_marks(topic_id, dismissed_at) VALUES(?,?)
           ON CONFLICT(topic_id) DO UPDATE SET dismissed_at=excluded.dismissed_at`,
        )
        .run(topicId, now.toISOString());
    } else {
      this.db.prepare("UPDATE topic_marks SET dismissed_at=NULL WHERE topic_id=?").run(topicId);
      this.pruneEmptyMark(topicId);
    }
  }

  /** 全部标记都清空后删除行，保持表精简。 */
  private pruneEmptyMark(topicId: number): void {
    this.db
      .prepare("DELETE FROM topic_marks WHERE topic_id=? AND read_at IS NULL AND favorite_at IS NULL AND dismissed_at IS NULL")
      .run(topicId);
  }

  // ---------------------------------------------------------------------------
  // 个性化兴趣标签与分类聚合（v6）
  // ---------------------------------------------------------------------------

  savePostInterests(tweetId: string, result: PostClassificationResult, now = new Date()): void {
    const matchedAt = now.toISOString();
    const insertInterest = this.db.prepare(
      `INSERT INTO post_interests(tweet_id,category_id,priority,score,matched_tags_json,matched_at)
       VALUES(?,?,?,?,?,?)`,
    );
    const insertTag = this.db.prepare(
      "INSERT OR IGNORE INTO post_tags(tweet_id,tag,source) VALUES(?,?,'interest')",
    );
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM post_interests WHERE tweet_id=?").run(tweetId);
      for (const match of result.matches) {
        insertInterest.run(
          tweetId,
          match.categoryId,
          match.priority,
          match.score,
          JSON.stringify(match.matchedTags),
          matchedAt,
        );
      }
      this.db.prepare("DELETE FROM post_tags WHERE tweet_id=? AND source='interest'").run(tweetId);
      for (const tag of result.tags) insertTag.run(tweetId, tag);
    });
    tx();
  }

  getPostInterests(tweetId: string): PostInterestRow[] {
    return this.db
      .prepare("SELECT * FROM post_interests WHERE tweet_id=? ORDER BY score DESC, category_id ASC")
      .all(tweetId) as PostInterestRow[];
  }

  getPostInterestsBatch(tweetIds: string[]): Map<string, PostInterestRow[]> {
    const result = new Map<string, PostInterestRow[]>();
    const ids = [...new Set(tweetIds)].filter((id) => id.length > 0);
    if (ids.length === 0) return result;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM post_interests WHERE tweet_id IN (${placeholders}) ORDER BY score DESC, category_id ASC`)
      .all(...ids) as PostInterestRow[];
    for (const row of rows) {
      const bucket = result.get(row.tweet_id) ?? [];
      bucket.push(row);
      result.set(row.tweet_id, bucket);
    }
    return result;
  }

  getPostTags(tweetId: string): string[] {
    const rows = this.db
      .prepare("SELECT tag FROM post_tags WHERE tweet_id=? ORDER BY tag ASC")
      .all(tweetId) as Array<{ tag: string }>;
    return rows.map((row) => row.tag);
  }

  saveTopicInterests(topicId: number, items: TopicInterestAggregate[], now = new Date()): void {
    const updatedAt = now.toISOString();
    const insert = this.db.prepare(
      `INSERT INTO topic_interests(topic_id,category_id,priority,score,matched_tags_json,is_primary,updated_at)
       VALUES(?,?,?,?,?,?,?)`,
    );
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM topic_interests WHERE topic_id=?").run(topicId);
      for (const item of items) {
        insert.run(
          topicId,
          item.categoryId,
          item.priority,
          item.score,
          JSON.stringify(item.matchedTags),
          item.isPrimary ? 1 : 0,
          updatedAt,
        );
      }
    });
    tx();
  }

  getTopicInterests(topicId: number): TopicInterestRow[] {
    return this.db
      .prepare("SELECT * FROM topic_interests WHERE topic_id=? ORDER BY is_primary DESC, score DESC, category_id ASC")
      .all(topicId) as TopicInterestRow[];
  }

  getTopicInterestsBatch(topicIds: number[]): Map<number, TopicInterestRow[]> {
    const result = new Map<number, TopicInterestRow[]>();
    const ids = [...new Set(topicIds)].filter((id) => Number.isInteger(id));
    if (ids.length === 0) return result;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT * FROM topic_interests WHERE topic_id IN (${placeholders})
         ORDER BY is_primary DESC, score DESC, category_id ASC`,
      )
      .all(...ids) as TopicInterestRow[];
    for (const row of rows) {
      const bucket = result.get(row.topic_id) ?? [];
      bucket.push(row);
      result.set(row.topic_id, bucket);
    }
    return result;
  }

  /** 基于话题下所有推文的兴趣命中结果重新聚合 topic_interests。 */
  refreshTopicInterests(topicId: number, now = new Date()): TopicInterestAggregate[] {
    const postRows = this.db
      .prepare("SELECT tweet_id FROM post_topics WHERE topic_id=?")
      .all(topicId) as Array<{ tweet_id: string }>;
    if (postRows.length === 0) {
      this.saveTopicInterests(topicId, [], now);
      return [];
    }
    const byPost = this.getPostInterestsBatch(postRows.map((row) => row.tweet_id));
    const postMatchesList = postRows.map((row) =>
      (byPost.get(row.tweet_id) ?? []).map((item) => {
        let matchedTags: string[] = [];
        try {
          const parsed: unknown = JSON.parse(item.matched_tags_json);
          if (Array.isArray(parsed)) {
            matchedTags = parsed.filter((t): t is string => typeof t === "string");
          }
        } catch {
          matchedTags = [];
        }
        return {
          categoryId: item.category_id,
          priority: item.priority,
          score: item.score,
          matchedTags,
        };
      }),
    );
    const aggregated = aggregateTopicInterests(postMatchesList);
    this.saveTopicInterests(topicId, aggregated, now);
    return aggregated;
  }

  listAllTopicIds(): number[] {
    const rows = this.db.prepare("SELECT id FROM topics ORDER BY id ASC").all() as Array<{ id: number }>;
    return rows.map((row) => Number(row.id));
  }

  getInterestCategoryCounts(
    options: { excludePromoted?: boolean; includeDismissed?: boolean } = {},
  ): Array<{
    category_id: string;
    priority: InterestPriority;
    topic_count: number;
    post_count: number;
  }> {
    const topicClauses: string[] = [];
    if (options.excludePromoted !== false) {
      topicClauses.push(
        "EXISTS (SELECT 1 FROM post_topics pt JOIN posts p ON p.tweet_id = pt.tweet_id WHERE pt.topic_id = t.id AND p.is_promoted = 0)",
      );
    }
    if (!options.includeDismissed) {
      topicClauses.push(
        "NOT EXISTS (SELECT 1 FROM topic_marks tm WHERE tm.topic_id = t.id AND tm.dismissed_at IS NOT NULL)",
      );
    }
    const topicWhere = topicClauses.length > 0 ? `WHERE ${topicClauses.join(" AND ")}` : "";
    const topicRows = this.db
      .prepare(
        `SELECT ti.category_id, MAX(ti.priority) AS priority, COUNT(DISTINCT ti.topic_id) AS topic_count
         FROM topic_interests ti
         JOIN topics t ON t.id = ti.topic_id
         ${topicWhere}
         GROUP BY ti.category_id`,
      )
      .all() as Array<{ category_id: string; priority: InterestPriority; topic_count: number }>;
    const postRows = this.db
      .prepare(
        `SELECT category_id, priority, COUNT(*) AS post_count
         FROM post_interests
         GROUP BY category_id`,
      )
      .all() as Array<{ category_id: string; priority: InterestPriority; post_count: number }>;
    const map = new Map<
      string,
      { category_id: string; priority: InterestPriority; topic_count: number; post_count: number }
    >();
    for (const row of postRows) {
      map.set(row.category_id, {
        category_id: row.category_id,
        priority: row.priority,
        topic_count: 0,
        post_count: Number(row.post_count),
      });
    }
    for (const row of topicRows) {
      const existing = map.get(row.category_id);
      if (existing) existing.topic_count = Number(row.topic_count);
      else {
        map.set(row.category_id, {
          category_id: row.category_id,
          priority: row.priority,
          topic_count: Number(row.topic_count),
          post_count: 0,
        });
      }
    }
    return [...map.values()];
  }

  // ---------------------------------------------------------------------------
  // 外部链接、媒体、项目与实体索引（v7）
  // ---------------------------------------------------------------------------

  savePostLinks(tweetId: string, links: readonly NormalizedLink[], now = new Date()): void {
    if (links.length === 0) return;
    const createdAt = now.toISOString();
    const insert = this.db.prepare(
      `INSERT INTO post_links(tweet_id, url, normalized_url, domain, kind, repo_key, created_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(tweet_id, normalized_url) DO UPDATE SET
         kind=excluded.kind,
         repo_key=COALESCE(excluded.repo_key, post_links.repo_key)`,
    );
    const tx = this.db.transaction(() => {
      for (const link of links) {
        insert.run(tweetId, link.url, link.normalizedUrl, link.domain, link.kind, link.repoKey, createdAt);
      }
    });
    tx();
  }

  getPostLinks(tweetId: string): PostLinkRow[] {
    return this.db
      .prepare("SELECT * FROM post_links WHERE tweet_id=? ORDER BY id ASC")
      .all(tweetId) as PostLinkRow[];
  }

  getPostLinksBatch(tweetIds: string[]): Map<string, PostLinkRow[]> {
    const result = new Map<string, PostLinkRow[]>();
    const ids = [...new Set(tweetIds)].filter((id) => id.length > 0);
    if (ids.length === 0) return result;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM post_links WHERE tweet_id IN (${placeholders}) ORDER BY id ASC`)
      .all(...ids) as PostLinkRow[];
    for (const row of rows) {
      const bucket = result.get(row.tweet_id) ?? [];
      bucket.push(row);
      result.set(row.tweet_id, bucket);
    }
    return result;
  }

  getTopicLinks(topicId: number): PostLinkRow[] {
    return this.db
      .prepare(
        `SELECT pl.* FROM post_links pl
         JOIN post_topics pt ON pt.tweet_id = pl.tweet_id
         WHERE pt.topic_id = ?
         GROUP BY pl.normalized_url
         ORDER BY MIN(pl.id) ASC`,
      )
      .all(topicId) as PostLinkRow[];
  }

  savePostMedia(
    tweetId: string,
    mediaUrls: readonly string[],
    kind: "image" | "video" = "image",
    now = new Date(),
  ): void {
    if (mediaUrls.length === 0) return;
    const createdAt = now.toISOString();
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO post_media(tweet_id, url, kind, created_at) VALUES(?,?,?,?)",
    );
    const tx = this.db.transaction(() => {
      for (const url of mediaUrls) insert.run(tweetId, url, kind, createdAt);
    });
    tx();
  }

  getPostMedia(tweetId: string): PostMediaRow[] {
    return this.db
      .prepare("SELECT * FROM post_media WHERE tweet_id=? ORDER BY id ASC")
      .all(tweetId) as PostMediaRow[];
  }

  upsertProject(
    input: { projectKey: string; name: string; repoUrl?: string | null; homepageUrl?: string | null },
    now = new Date(),
  ): number {
    const iso = now.toISOString();
    this.db
      .prepare(
        `INSERT INTO projects(project_key, name, repo_url, homepage_url, first_seen_at, last_seen_at, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?)
         ON CONFLICT(project_key) DO UPDATE SET
           name=COALESCE(NULLIF(excluded.name,''), projects.name),
           repo_url=COALESCE(excluded.repo_url, projects.repo_url),
           homepage_url=COALESCE(excluded.homepage_url, projects.homepage_url),
           last_seen_at=CASE WHEN excluded.last_seen_at > projects.last_seen_at THEN excluded.last_seen_at ELSE projects.last_seen_at END,
           updated_at=excluded.updated_at`,
      )
      .run(
        input.projectKey,
        input.name,
        input.repoUrl ?? null,
        input.homepageUrl ?? null,
        iso,
        iso,
        iso,
        iso,
      );
    const row = this.db
      .prepare("SELECT id FROM projects WHERE project_key=?")
      .get(input.projectKey) as { id: number };
    return Number(row.id);
  }

  linkTopicProject(
    topicId: number,
    projectId: number,
    relation: "primary" | "mentioned" = "primary",
    now = new Date(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO topic_projects(topic_id, project_id, relation, created_at) VALUES(?,?,?,?)
         ON CONFLICT(topic_id, project_id) DO UPDATE SET
           relation=CASE WHEN excluded.relation='primary' THEN 'primary' ELSE topic_projects.relation END`,
      )
      .run(topicId, projectId, relation, now.toISOString());
  }

  getTopicProjects(topicId: number): ProjectRow[] {
    return this.db
      .prepare(
        `SELECT p.* FROM projects p
         JOIN topic_projects tp ON tp.project_id = p.id
         WHERE tp.topic_id = ?
         ORDER BY CASE tp.relation WHEN 'primary' THEN 0 ELSE 1 END, p.id ASC`,
      )
      .all(topicId) as ProjectRow[];
  }

  getProjectTopics(projectId: number): TopicRow[] {
    return this.db
      .prepare(
        `SELECT t.* FROM topics t
         JOIN topic_projects tp ON tp.topic_id = t.id
         WHERE tp.project_id = ?
         ORDER BY t.last_seen_at DESC, t.id ASC`,
      )
      .all(projectId) as TopicRow[];
  }

  getProjectByKey(projectKey: string): ProjectRow | null {
    return (
      (this.db.prepare("SELECT * FROM projects WHERE project_key=?").get(projectKey) as ProjectRow | undefined) ??
      null
    );
  }

  saveTopicEntities(topicId: number, entities: readonly ExtractedEntity[]): void {
    const insert = this.db.prepare(
      "INSERT INTO topic_entities(topic_id, entity, kind, weight) VALUES(?,?,?,?)",
    );
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM topic_entities WHERE topic_id=?").run(topicId);
      for (const item of entities) insert.run(topicId, item.entity, item.kind, item.weight);
    });
    tx();
  }

  getTopicEntities(topicId: number): TopicEntityRow[] {
    return this.db
      .prepare("SELECT * FROM topic_entities WHERE topic_id=? ORDER BY weight DESC, entity ASC")
      .all(topicId) as TopicEntityRow[];
  }

  // ---------------------------------------------------------------------------
  // V2 Web 平台多维查询、统计与搜索
  // ---------------------------------------------------------------------------

  queryTopicsV2(options: TopicQueryOptions = {}): TopicQueryResult {
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize ?? 24)));
    const clauses: string[] = ["t.post_count > 0"];
    const params: unknown[] = [];

    if (options.excludePromoted !== false) {
      clauses.push(
        "EXISTS (SELECT 1 FROM post_topics pt JOIN posts p ON p.tweet_id = pt.tweet_id WHERE pt.topic_id = t.id AND p.is_promoted = 0)",
      );
    }

    if (options.date) {
      clauses.push(
        `EXISTS (
           SELECT 1 FROM post_topics pt
           JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
           JOIN capture_runs cr ON cr.id = rp.run_id
           WHERE pt.topic_id = t.id
             AND (cr.status='completed' OR (cr.status IN ('interrupted','failed') AND cr.unique_posts > 0))
             AND date(cr.started_at, 'localtime') = ?
         )`,
      );
      params.push(options.date);
    }

    if (options.categoryIds && options.categoryIds.length > 0) {
      const ph = options.categoryIds.map(() => "?").join(",");
      clauses.push(
        `EXISTS (SELECT 1 FROM topic_interests ti WHERE ti.topic_id = t.id AND ti.category_id IN (${ph}))`,
      );
      params.push(...options.categoryIds);
    }

    if (options.priority) {
      if (options.priority === "C") {
        clauses.push(
          "NOT EXISTS (SELECT 1 FROM topic_interests ti WHERE ti.topic_id = t.id AND ti.priority IN ('S','A','B'))",
        );
      } else {
        clauses.push("EXISTS (SELECT 1 FROM topic_interests ti WHERE ti.topic_id = t.id AND ti.priority = ?)");
        params.push(options.priority);
      }
    }

    if (options.status) {
      clauses.push("t.status = ?");
      params.push(options.status);
    }

    if (options.onlyUnread) {
      clauses.push(
        "NOT EXISTS (SELECT 1 FROM topic_marks tm WHERE tm.topic_id = t.id AND tm.read_at IS NOT NULL)",
      );
    }

    if (options.onlyFavorite) {
      clauses.push(
        "EXISTS (SELECT 1 FROM topic_marks tm WHERE tm.topic_id = t.id AND tm.favorite_at IS NOT NULL)",
      );
    }

    if (!options.includeDismissed) {
      clauses.push(
        "NOT EXISTS (SELECT 1 FROM topic_marks tm WHERE tm.topic_id = t.id AND tm.dismissed_at IS NOT NULL)",
      );
    }

    if (options.projectId !== undefined) {
      clauses.push("EXISTS (SELECT 1 FROM topic_projects tp WHERE tp.topic_id = t.id AND tp.project_id = ?)");
      params.push(options.projectId);
    }

    const query = options.search?.trim();
    if (query) {
      const matchedPostIds = this.searchPosts(query, 200).map((p) => p.tweetId);
      const like = `%${query.toLowerCase()}%`;
      if (matchedPostIds.length > 0) {
        const ph = matchedPostIds.map(() => "?").join(",");
        clauses.push(
          `(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.summary, '')) LIKE ? OR EXISTS (SELECT 1 FROM post_topics pt WHERE pt.topic_id = t.id AND pt.tweet_id IN (${ph})))`,
        );
        params.push(like, like, ...matchedPostIds);
      } else {
        clauses.push("(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.summary, '')) LIKE ?)");
        params.push(like, like);
      }
    }

    const where = `WHERE ${clauses.join(" AND ")}`;
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM topics t ${where}`).get(...params) as { n: number }).n,
    );

    const priorityExpr = `COALESCE((SELECT MAX(CASE ti.priority WHEN 'S' THEN 4 WHEN 'A' THEN 3 WHEN 'B' THEN 2 ELSE 1 END) FROM topic_interests ti WHERE ti.topic_id = t.id), 1)`;
    const offset = (page - 1) * pageSize;
    const items = this.db
      .prepare(
        `SELECT t.* FROM topics t ${where}
         ORDER BY ${priorityExpr} DESC, t.observation_count DESC, t.last_seen_at DESC, t.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as TopicRow[];

    return { total, page, pageSize, items };
  }

  getDashboardStats(date: string, excludePromoted: boolean): DashboardStats {
    const brief = this.getDailyBrief(date, excludePromoted);
    const validRunFilter = "(status='completed' OR (status IN ('interrupted','failed') AND unique_posts>0))";
    const runs = this.db
      .prepare(`SELECT id FROM capture_runs WHERE ${validRunFilter} AND date(started_at,'localtime')=?`)
      .all(date) as Array<{ id: number }>;
    const runIds = runs.map((r) => r.id);
    let matchedPosts = 0;
    if (runIds.length > 0) {
      const ph = runIds.map(() => "?").join(",");
      matchedPosts = Number(
        (
          this.db
            .prepare(
              `SELECT COUNT(DISTINCT rp.tweet_id) AS n FROM run_posts rp
               JOIN post_interests pi ON pi.tweet_id = rp.tweet_id
               WHERE rp.run_id IN (${ph}) AND pi.priority IN ('S','A','B')`,
            )
            .get(...runIds) as { n: number }
        ).n,
      );
    }

    const topicIds = brief.topics.map((t) => t.id);
    const interestsMap = this.getTopicInterestsBatch(topicIds);
    const marksMap = this.getTopicMarks(topicIds);

    const priorityCounts: Record<InterestPriority, number> = { S: 0, A: 0, B: 0, C: 0 };
    const categoryBuckets = new Map<
      string,
      { categoryId: string; priority: InterestPriority; topicCount: number; postCount: number }
    >();
    let matchedTopicCount = 0;
    let unreadCount = 0;
    let favoriteCount = 0;

    for (const topic of brief.topics) {
      const mark = marksMap.get(topic.id);
      if (!mark?.read_at) unreadCount++;
      if (mark?.favorite_at) favoriteCount++;
      const ints = interestsMap.get(topic.id) ?? [];
      if (ints.length === 0) {
        priorityCounts.C += 1;
        continue;
      }
      matchedTopicCount++;
      const top = ints[0]!;
      priorityCounts[top.priority] += 1;
      for (const item of ints) {
        const existing = categoryBuckets.get(item.category_id);
        if (existing) {
          existing.topicCount += 1;
          existing.postCount += topic.postCount;
        } else {
          categoryBuckets.set(item.category_id, {
            categoryId: item.category_id,
            priority: item.priority,
            topicCount: 1,
            postCount: topic.postCount,
          });
        }
      }
    }

    return {
      date,
      uniquePosts: brief.stats.uniquePosts,
      matchedPosts,
      topicCount: brief.stats.topicCount,
      matchedTopicCount,
      newTopicCount: brief.stats.newTopicCount,
      surgingTopicCount: brief.stats.surgingTopicCount,
      unreadCount,
      favoriteCount,
      priorityCounts,
      categoryCounts: [...categoryBuckets.values()],
    };
  }

  listCaptureRuns(limit = 50): RunRow[] {
    return this.db
      .prepare("SELECT * FROM capture_runs ORDER BY started_at DESC, id DESC LIMIT ?")
      .all(limit) as RunRow[];
  }

  getTopTags(limit = 40): Array<{ tag: string; postCount: number }> {
    const rows = this.db
      .prepare(
        `SELECT tag, COUNT(DISTINCT tweet_id) AS post_count
         FROM post_tags
         GROUP BY tag
         ORDER BY post_count DESC, tag ASC
         LIMIT ?`,
      )
      .all(limit) as Array<{ tag: string; post_count: number }>;
    return rows.map((r) => ({ tag: r.tag, postCount: Number(r.post_count) }));
  }

  searchTopics(query: string, limit = 30): TopicRow[] {
    return this.queryTopicsV2({ search: query, includeDismissed: true, page: 1, pageSize: limit }).items;
  }

  /**
   * 拆分话题：把 selected 中的帖子从 topicId 移到同一批帖子组成的新话题。
   *
   * 与 merge 互补：merge 解决“同一件事被拆成多条”，split 解决“多个故事被聚进一条”
   * （例如 `ai·deepseek·api` 里混进了生活内容）。拆分后：
   *   - 新话题继承这些帖子里“源话题已有锚点”的交集，未来同话题帖子可继续命中；
   *   - 原、新话题都重算统计与标题；
   *   - 若把原话题的帖子全部拆走，则删除空壳原话题。
   * 返回新话题 id 与移动的帖子数（失败时 newTopicId=0）。
   */
  splitTopic(topicId: number, tweetIds: string[], now = new Date()): { newTopicId: number; moved: number } {
    const topic = this.getTopic(topicId);
    if (!topic) return { newTopicId: 0, moved: 0 };
    const ids = [...new Set(tweetIds)].filter((id) => {
      const row = this.db.prepare("SELECT topic_id FROM post_topics WHERE tweet_id=?").get(id) as
        | { topic_id: number }
        | undefined;
      return row !== undefined && row.topic_id === topicId;
    });
    if (!ids.length) return { newTopicId: 0, moved: 0 };

    const iso = now.toISOString();
    const day = localDateKey(now);
    const first = ids[0] ?? "";
    const representative = this.db.prepare("SELECT text FROM posts WHERE tweet_id=?").get(first) as
      | { text: string | null }
      | undefined;
    const title = firstSentence(representative?.text ?? "") || `${topic.title}（拆分）`;

    let newTopicId = 0;
    const tx = this.db.transaction(() => {
      // slug 需全局唯一：带时间戳，避免与既有话题同名。
      const slug = `split-${topicId}-${now.getTime().toString(36)}`;
      newTopicId = Number(
        this.db
          .prepare(`INSERT INTO topics(slug,title,status,first_seen_at,last_seen_at,discovered_on,last_observed_on,created_at,updated_at)
            VALUES(?,?,'active',?,?,?,?,?,?)`)
          .run(slug, title, iso, iso, day, day, iso, iso).lastInsertRowid,
      );
      const update = this.db.prepare("UPDATE post_topics SET topic_id=?, method='manual', assigned_at=? WHERE tweet_id=?");
      for (const id of ids) update.run(newTopicId, iso, id);
    });
    tx();

    // 新话题继承源话题锚点中、被这些帖子实际用到的那些词，保证后续可继续命中。
    this.db
      .prepare(`INSERT INTO topic_anchors(topic_id,term,weight,kind)
                SELECT ?, t.term, MAX(ta.weight), ta.kind FROM post_topics pt
                JOIN post_terms t ON t.tweet_id = pt.tweet_id
                JOIN topic_anchors ta ON ta.topic_id = ? AND ta.term = t.term
                WHERE pt.topic_id = ? GROUP BY t.term
                ON CONFLICT(topic_id,term) DO UPDATE SET weight=MAX(topic_anchors.weight, excluded.weight)`)
      .run(newTopicId, topicId, newTopicId);

    const remaining = Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM post_topics WHERE topic_id=?").get(topicId) as { n: number }).n,
    );
    if (remaining === 0) {
      // 全部帖子被拆走：原话题变成空壳，直接删除（锚点/事件随外键级联删除）。
      this.db.prepare("DELETE FROM topics WHERE id=?").run(topicId);
    } else {
      this.refreshTopicStats(topicId, now);
      this.retitleTopic(topicId);
      this.refreshTopicInterests(topicId, now);
    }
    this.refreshTopicStats(newTopicId, now);
    this.retitleTopic(newTopicId);
    this.refreshTopicInterests(newTopicId, now);
    this.db
      .prepare("INSERT INTO topic_events(topic_id,run_id,kind,occurred_at,local_date,detail) VALUES(?,NULL,'discovered',?,?,?)")
      .run(newTopicId, iso, day, `从话题 #${topicId} 拆分出 ${ids.length} 条帖子`);
    return { newTopicId, moved: ids.length };
  }
}

/** 取帖子首句作为兜底标题；超长时截断，保证表格/列表里不换行炸开。 */
function firstSentence(text: string, limit = 28): string {
  const flat = text.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const cut = flat.split(/[。！？\n]|[.!?](?=\s|$)/).map((part) => part.trim()).find(Boolean) ?? flat;
  return cut.length <= limit ? cut : `${cut.slice(0, limit)}…`;
}

function parseCard(raw: string | null): TopicCard | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as TopicCard;
    return parsed && typeof parsed.whatItIs === "string" ? parsed : null;
  } catch {
    return null;
  }
}

interface RunRow { id: number; status: string; stop_reason: string | null; unique_posts: number; started_at: string; [key: string]: unknown }
export { dateKeyForIso };

export interface WindowReviewTopic {
  id: number;
  slug: string;
  title: string;
  card: TopicCard | null;
  summary: string | null;
  status: TopicStatus;
  observationCount: number;
  windowObservations: number;
  postCount: number;
  authorCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  isNew: boolean;
  resurfaced: boolean;
  surging: boolean;
  topPosts: { authorHandle: string | null; canonicalUrl: string; text: string | null; seenCount: number }[];
}

export interface WindowReview {
  from: string;
  to: string;
  stats: {
    runCount: number;
    uniquePosts: number;
    topicCount: number;
    newTopics: number;
    resurfacedTopics: number;
    avgObservationsPerTopic: number;
  };
  topics: WindowReviewTopic[];
}
