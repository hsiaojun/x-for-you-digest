import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";

const NOW = new Date("2026-10-19T10:00:00.000Z");

function post(tweetId: string, text: string): ExtractedPost {
  return {
    tweetId,
    authorHandle: "alice",
    authorName: "Alice",
    text,
    canonicalUrl: `https://x.com/alice/status/${tweetId}`,
    publishedAt: null,
    isReply: false,
    isRepost: false,
    isQuote: false,
    isPromoted: false,
    hasImage: false,
    hasVideo: false,
  };
}

/** 建一个话题并把给定帖子挂上去，返回话题 id。 */
function seedTopic(repo: Repository, runId: number, tweets: Array<[string, string]>): number {
  const topicId = repo.createTopic({
    slug: `topic-${tweets[0]?.[0] ?? "x"}`,
    title: "混合话题",
    anchors: new Map([["gpt", { term: "gpt", weight: 1, kind: "latin" }]]),
    now: NOW,
  });
  for (const [id, text] of tweets) {
    repo.recordPost(runId, post(id, text), 0, 1, NOW.toISOString());
    repo.assignPostToTopic(id, topicId, "anchor", 1, NOW);
  }
  return topicId;
}

describe("splitTopic", () => {
  it("moves the selected posts into a new topic and keeps the rest", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const runId = repo.createRun(NOW.toISOString());
    const topicId = seedTopic(repo, runId, [
      ["1", "GPT 新模型发布，参数更大。"],
      ["2", "今天天气不错，出门散步。"],
      ["3", "周末去爬山了，风景很好。"],
    ]);

    const result = repo.splitTopic(topicId, ["2", "3"], NOW);
    expect(result.moved).toBe(2);
    expect(result.newTopicId).toBeGreaterThan(0);

    const rows = db.prepare("SELECT tweet_id, topic_id FROM post_topics ORDER BY tweet_id").all() as Array<{
      tweet_id: string;
      topic_id: number;
    }>;
    const map = new Map(rows.map((row) => [row.tweet_id, row.topic_id]));
    expect(map.get("1")).toBe(topicId);
    expect(map.get("2")).toBe(result.newTopicId);
    expect(map.get("3")).toBe(result.newTopicId);

    // 原话题仍在（还有帖子），统计也被重算。
    expect(repo.getTopic(topicId)).not.toBeNull();
    expect(repo.getTopic(result.newTopicId)).not.toBeNull();
  });

  it("deletes the source topic when every post is split out", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const runId = repo.createRun(NOW.toISOString());
    const topicId = seedTopic(repo, runId, [
      ["1", "GPT 新模型发布。"],
      ["2", "另一个话题。"],
    ]);

    const result = repo.splitTopic(topicId, ["1", "2"], NOW);
    expect(result.moved).toBe(2);
    expect(repo.getTopic(topicId)).toBeNull();
    expect(repo.getTopic(result.newTopicId)).not.toBeNull();
  });

  it("ignores ids that do not belong to the topic", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const runId = repo.createRun(NOW.toISOString());
    const topicId = seedTopic(repo, runId, [["1", "GPT 新模型发布。"]]);

    const result = repo.splitTopic(topicId, ["999"], NOW);
    expect(result).toEqual({ newTopicId: 0, moved: 0 });
  });
});

describe("topic feedback", () => {
  it("counts good and mixed votes", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const runId = repo.createRun(NOW.toISOString());
    const topicId = seedTopic(repo, runId, [["1", "GPT 新模型发布。"]]);

    expect(repo.getTopicFeedback(topicId)).toEqual({ good: 0, mixed: 0 });
    repo.addTopicFeedback(topicId, "good", NOW);
    repo.addTopicFeedback(topicId, "mixed", NOW);
    repo.addTopicFeedback(topicId, "mixed", NOW);
    expect(repo.getTopicFeedback(topicId)).toEqual({ good: 1, mixed: 2 });
  });
});
