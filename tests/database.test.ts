import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";

const db = openDatabase(":memory:");
const repo = new Repository(db);
afterEach(() => { db.exec("DELETE FROM run_posts; DELETE FROM posts; DELETE FROM capture_runs;"); });

const post = (tweetId: string, isPromoted = false): ExtractedPost => ({
  tweetId, authorHandle: "author", authorName: "Author", text: `post ${tweetId}`,
  canonicalUrl: `https://x.com/author/status/${tweetId}`, publishedAt: null,
  isReply: false, isRepost: false, isQuote: false, isPromoted, hasImage: false, hasVideo: false,
});

describe("SQLite persistence", () => {
  it("deduplicates repeated posts within a run and maintains first position", () => {
    const run = repo.createRun("2026-09-29T10:00:00.000Z");
    repo.recordPost(run, post("1"), 0, 1, "2026-09-29T10:00:01.000Z");
    repo.recordPost(run, post("1"), 1, 9, "2026-09-29T10:00:02.000Z");
    repo.recordPost(run, post("1"), 2, 9, "2026-09-29T10:00:03.000Z");
    const row = db.prepare("SELECT * FROM run_posts WHERE run_id=?").get(run) as Record<string, unknown>;
    expect(db.prepare("SELECT COUNT(*) n FROM run_posts").get()).toMatchObject({ n: 1 });
    expect(row).toMatchObject({ seen_count: 3, first_position: 1, first_scroll_index: 0 });
  });

  it("keeps one global post across runs and counts it as unique in each run", () => {
    const a = repo.createRun("2026-09-29T10:00:00.000Z");
    const b = repo.createRun("2026-09-29T11:00:00.000Z");
    expect(repo.recordPost(a, post("2"), 0, 1).isNewGlobal).toBe(true);
    expect(repo.recordPost(b, post("2"), 0, 1).isNewGlobal).toBe(false);
    expect(Number((db.prepare("SELECT COUNT(*) n FROM posts").get() as { n: number }).n)).toBe(1);
    expect(Number((db.prepare("SELECT COUNT(*) n FROM run_posts").get() as { n: number }).n)).toBe(2);
    expect((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
  });

  it("reports new-in-run only for the first sighting in that run", () => {
    const run = repo.createRun("2026-09-29T10:00:00.000Z");
    const first = repo.recordPost(run, post("9"), 0, 1, "2026-09-29T10:00:01.000Z");
    const second = repo.recordPost(run, post("9"), 1, 5, "2026-09-29T10:00:02.000Z");
    expect(first.isNewInRun).toBe(true);
    expect(second.isNewInRun).toBe(false);
    expect(second.uniquePosts).toBe(1);
  });

  it("counts historical posts as unique in a new run and separates globally new counts", () => {
    const firstRun = repo.createRun("2026-09-28T10:00:00.000Z");
    repo.recordPost(firstRun, post("3"), 0, 1, "2026-09-28T10:00:01.000Z");
    const secondRun = repo.createRun("2026-09-29T10:00:00.000Z");
    const repeated = repo.recordPost(secondRun, post("3"), 0, 1, "2026-09-29T10:00:01.000Z");
    const fresh = repo.recordPost(secondRun, post("4"), 0, 2, "2026-09-29T10:00:02.000Z");
    expect(repeated.uniquePosts).toBe(1);
    expect(repeated.isNewGlobal).toBe(false);
    expect(fresh.uniquePosts).toBe(2);
    expect(fresh.isNewGlobal).toBe(true);
  });

  it("enforces foreign keys", () => {
    expect(() => db.prepare("INSERT INTO run_posts(run_id,tweet_id,first_position,first_scroll_index,first_seen_at,last_seen_at) VALUES (999,'missing',1,0,'a','a')").run()).toThrow();
  });

  it("excludes promoted content and scopes digest input to the local date", () => {
    const today = repo.createRun("2026-09-29T10:00:00.000Z");
    repo.recordPost(today, post("5"), 0, 1, "2026-09-29T10:00:01.000Z");
    repo.recordPost(today, post("6", true), 0, 2, "2026-09-29T10:00:02.000Z");
    repo.finishRun(today, "completed", "target_reached", 2);
    const yesterday = repo.createRun("2026-09-28T10:00:00.000Z");
    repo.recordPost(yesterday, post("7"), 0, 1, "2026-09-28T10:00:01.000Z");
    repo.finishRun(yesterday, "completed", "target_reached", 1);
    const digest = repo.getDigestInput("2026-09-29", true);
    expect(digest.posts.map((p) => p.tweetId)).toEqual(["5"]);
    expect(digest.captureStats).toMatchObject({ runCount: 1, uniquePosts: 2, promotedPosts: 1 });
  });

  it("includes partial failed runs with saved posts in the daily digest", () => {
    const partial = repo.createRun("2026-09-29T12:00:00.000Z");
    repo.recordPost(partial, post("8"), 0, 1, "2026-09-29T12:00:01.000Z");
    repo.finishRun(partial, "failed", "page_failure", 1, "page closed");
    const digest = repo.getDigestInput("2026-09-29", true);
    expect(digest.captureStats.runCount).toBe(1);
    expect(digest.posts.map((item) => item.tweetId)).toEqual(["8"]);
    expect(digest.runs[0]).toMatchObject({ status: "failed", stopReason: "page_failure" });
  });
});
