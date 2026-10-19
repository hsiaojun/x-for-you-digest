import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { localDateKey } from "../src/utils/time.js";

/**
 * 固定时间戳，但按**本地时间**构造。
 *
 * 报告与话题都按本地日期分桶（`localDateKey` / `date(...,'localtime')`）。如果用例写死
 * `...Z` 的 UTC 时刻，跑在不同 TZ 的机器上会落到不同的本地日期，断言就失去确定性。
 * 这里统一用「本地墙上时间 -> ISO」，保证 localDateKey(ts("2026-09-29")) === "2026-09-29"。
 */
const ts = (date: string, time = "12:00:00"): string => new Date(`${date}T${time}`).toISOString();
const localDay = (iso: string): string => localDateKey(new Date(iso));


const db = openDatabase(":memory:");
const repo = new Repository(db);
afterEach(() => {
  db.exec(`
    DELETE FROM topic_events;
    DELETE FROM post_topics;
    DELETE FROM topic_anchors;
    DELETE FROM topics;
    DELETE FROM post_terms;
    DELETE FROM run_posts;
    DELETE FROM posts;
    DELETE FROM capture_runs;
  `);
});

const post = (tweetId: string, isPromoted = false): ExtractedPost => ({
  tweetId, authorHandle: "author", authorName: "Author", text: `post ${tweetId}`,
  canonicalUrl: `https://x.com/author/status/${tweetId}`, publishedAt: null,
  isReply: false, isRepost: false, isQuote: false, isPromoted, hasImage: false, hasVideo: false,
});

/**
 * 给帖子一段能聚成话题的正文；否则 clusterTopics 会因没有锚点跳过它。
 * 每条帖子的正文是真实语料里的不同事件，保证它们互不归并。
 */
const MODEL = "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。";
const AD = "限时优惠：机械键盘 8 折，今天下单立减 30%。";
const WEATHER = "上海今天下了很大的雨，出门记得带伞。";
const SPACEFLIGHT = "星舰第五次试飞成功，助推器被筷子夹住。";

const topicPost = (tweetId: string, text: string, isPromoted = false): ExtractedPost => ({
  ...post(tweetId, isPromoted),
  text,
});

/** 建 run -> 记帖子 -> 结束 run -> 聚类；返回 runId，供后续断言复用。 */
function captureRun(startedAt: string, posts: ExtractedPost[], status: "completed" | "failed" | "interrupted" = "completed", stopReason = "target_reached"): number {
  const runId = repo.createRun(startedAt);
  posts.forEach((item, index) => repo.recordPost(runId, item, 0, index + 1, startedAt));
  repo.finishRun(runId, status, stopReason as never, 1);
  clusterTopics(repo, runId, posts, new Date(startedAt));
  return runId;
}

describe("SQLite persistence", () => {
  it("deduplicates repeated posts within a run and maintains first position", () => {
    const run = repo.createRun(ts("2026-09-29", "10:00:00"));
    repo.recordPost(run, post("1"), 0, 1, ts("2026-09-29", "10:00:01"));
    repo.recordPost(run, post("1"), 1, 9, ts("2026-09-29", "10:00:02"));
    repo.recordPost(run, post("1"), 2, 9, ts("2026-09-29", "10:00:03"));
    const row = db.prepare("SELECT * FROM run_posts WHERE run_id=?").get(run) as Record<string, unknown>;
    expect(db.prepare("SELECT COUNT(*) n FROM run_posts").get()).toMatchObject({ n: 1 });
    expect(row).toMatchObject({ seen_count: 3, first_position: 1, first_scroll_index: 0 });
  });

  it("keeps one global post across runs and counts it as unique in each run", () => {
    const a = repo.createRun(ts("2026-09-29", "10:00:00"));
    const b = repo.createRun(ts("2026-09-29", "11:00:00"));
    expect(repo.recordPost(a, post("2"), 0, 1).isNewGlobal).toBe(true);
    expect(repo.recordPost(b, post("2"), 0, 1).isNewGlobal).toBe(false);
    expect(Number((db.prepare("SELECT COUNT(*) n FROM posts").get() as { n: number }).n)).toBe(1);
    expect(Number((db.prepare("SELECT COUNT(*) n FROM run_posts").get() as { n: number }).n)).toBe(2);
    expect((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
  });

  it("reports new-in-run only for the first sighting in that run", () => {
    const run = repo.createRun(ts("2026-09-29", "10:00:00"));
    const first = repo.recordPost(run, post("9"), 0, 1, ts("2026-09-29", "10:00:01"));
    const second = repo.recordPost(run, post("9"), 1, 5, ts("2026-09-29", "10:00:02"));
    expect(first.isNewInRun).toBe(true);
    expect(second.isNewInRun).toBe(false);
    expect(second.uniquePosts).toBe(1);
  });

  it("counts historical posts as unique in a new run and separates globally new counts", () => {
    const firstRun = repo.createRun(ts("2026-09-28", "10:00:00"));
    repo.recordPost(firstRun, post("3"), 0, 1, ts("2026-09-28", "10:00:01"));
    const secondRun = repo.createRun(ts("2026-09-29", "10:00:00"));
    const repeated = repo.recordPost(secondRun, post("3"), 0, 1, ts("2026-09-29", "10:00:01"));
    const fresh = repo.recordPost(secondRun, post("4"), 0, 2, ts("2026-09-29", "10:00:02"));
    expect(repeated.uniquePosts).toBe(1);
    expect(repeated.isNewGlobal).toBe(false);
    expect(fresh.uniquePosts).toBe(2);
    expect(fresh.isNewGlobal).toBe(true);
  });

  it("enforces foreign keys", () => {
    expect(() => db.prepare("INSERT INTO run_posts(run_id,tweet_id,first_position,first_scroll_index,first_seen_at,last_seen_at) VALUES (999,'missing',1,0,'a','a')").run()).toThrow();
  });

  it("excludes promoted content and scopes the daily brief to the local date", () => {
    // 当天：一条正常帖 + 一条推广帖，聚类后成为两个话题。
    captureRun(ts("2026-09-29", "10:00:00"), [topicPost("5", MODEL), topicPost("6", AD, true)]);
    // 昨天：另一条不相关帖子，不应混进 09-29 的简报。
    captureRun(ts("2026-09-28", "10:00:00"), [topicPost("7", WEATHER)]);

    const today = repo.getDailyBrief("2026-09-29", true);
    expect(today.stats.runCount, "只看当天的 run").toBe(1);
    expect(today.stats.uniquePosts, "uniquePosts 仍包含推广帖").toBe(2);
    expect(today.stats.promotedPosts).toBe(1);
    expect(today.stats.topicCount, "排除推广后只剩正常话题").toBe(1);
    expect(today.topics.every((topic) => topic.topPosts.every((item) => item.tweet_id !== "6"))).toBe(true);

    const yesterday = repo.getDailyBrief("2026-09-28", true);
    expect(yesterday.stats.runCount).toBe(1);
    expect(yesterday.stats.uniquePosts).toBe(1);
    expect(yesterday.topics[0]!.id).not.toBe(today.topics[0]!.id);
  });

  it("includes partial failed runs and excludes failed runs with no posts", () => {
    // 抓到帖子后失败：必须进入统计。
    captureRun(ts("2026-09-29", "12:00:00"), [topicPost("8", SPACEFLIGHT)], "failed", "page_failure");
    // 一帖都没抓到的 failed run：不得进入统计。
    const empty = repo.createRun(ts("2026-09-29", "13:00:00"));
    repo.finishRun(empty, "failed", "page_failure", 0, "page closed");

    const brief = repo.getDailyBrief("2026-09-29", true);
    expect(brief.stats.runCount, "空 failed run 被排除").toBe(1);
    expect(brief.stats.uniquePosts).toBe(1);
    expect(brief.topics.length).toBe(1);
    expect(brief.topics[0]!.topPosts.map((item) => item.tweet_id)).toEqual(["8"]);
    expect(brief.runs).toHaveLength(1);
    expect(brief.runs[0]).toMatchObject({ status: "failed", stop_reason: "page_failure" });
  });
});
