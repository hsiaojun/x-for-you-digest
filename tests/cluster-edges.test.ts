import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import type { ExtractedPost } from "../src/domain/post.js";

/**
 * 聚类边界用例回归。
 *
 * 这里的每个用例都对应一个真实发生过的缺陷，改动锚点/阈值/匹配规则时必须保持通过：
 * 1. 纯数量单位不能让两件事合并（Claude 1M vs Gemini 1M）。
 * 2. 同一专名的不同说法必须合并（即使专名在语料里已变成高频词）。
 * 3. 「重新活跃」统计必须按本地日期，不能被 UTC 零点截断。
 */

const post = (tweetId: string, text: string, authorHandle = "author"): ExtractedPost => ({
  tweetId,
  authorHandle,
  authorName: authorHandle,
  text,
  canonicalUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
  publishedAt: null,
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted: false,
  hasImage: false,
  hasVideo: false,
});

function runBatch(repository: Repository, batch: ExtractedPost[], at: Date) {
  const runId = repository.createRun(at.toISOString());
  for (const [position, item] of batch.entries()) {
    repository.recordPost(runId, item, 0, position + 1, at.toISOString());
  }
  const result = clusterTopics(repository, runId, batch, at);
  repository.finishRun(runId, "completed", "target_reached", 1);
  return { runId, result };
}

describe("数量单位不足以判定同一件事", () => {
  it("共享 1M tokens 的两个不同模型必须是两个话题", () => {
    const db = openDatabase(":memory:");
    try {
      const repository = new Repository(db);
      const at = new Date("2026-10-19T02:00:00.000Z");
      runBatch(
        repository,
        [
          post("1", "Claude new version supports 1M tokens context window"),
          post("2", "Gemini now also supports 1M tokens context window"),
        ],
        at,
      );

      const topics = repository.listTopics();
      expect(topics).toHaveLength(2);
      // 两条帖子不能落在同一个话题里。
      expect(repository.getTopicIdForPost("1")).not.toBe(repository.getTopicIdForPost("2"));
    } finally {
      db.close();
    }
  });

  it("但共享同一专名时仍然合并", () => {
    const db = openDatabase(":memory:");
    try {
      const repository = new Repository(db);
      const at = new Date("2026-10-19T02:00:00.000Z");
      runBatch(
        repository,
        [
          post("1", "Claude new version supports 1M tokens context window"),
          post("2", "Claude adds 1M token context support in the new release"),
        ],
        at,
      );

      expect(repository.listTopics()).toHaveLength(1);
      expect(repository.getTopicIdForPost("1")).toBe(repository.getTopicIdForPost("2"));
    } finally {
      db.close();
    }
  });

  it("句首普通词不会被当成专名（Today / New 之类）", () => {
    const db = openDatabase(":memory:");
    try {
      const repository = new Repository(db);
      const at = new Date("2026-10-19T02:00:00.000Z");
      runBatch(
        repository,
        [
          post("1", "Today I tried a new laptop and it was fast"),
          post("2", "Today I walked to the park and it was quiet"),
        ],
        at,
      );
      expect(repository.listTopics()).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});

describe("resurfaced 统计使用本地日期", () => {
  it("本地凌晨发生的事件也计入当天（不被 UTC 零点截断）", () => {
    const db = openDatabase(":memory:");
    try {
      const repository = new Repository(db);
      // 本地时间 2026-09-09 02:00；在东八区对应 UTC 前一天 18:00。
      // 这正是之前用 `${date}T00:00:00Z` 比较 occurred_at 时会漏掉的窗口。
      const at = new Date(2026, 8, 9, 2, 0, 0);
      const { runId } = runBatch(repository, [post("1", "Starship completes 12th test flight")], at);

      // 人为制造一条“重新活跃”事件，模拟沉寂后再次出现。
      const topicId = repository.getTopicIdForPost("1")!;
      repository.recordTopicEvent(topicId, runId, "resurfaced", at, "沉寂后重新出现");

      const brief = repository.getDailyBrief("2026-09-09", true);
      const topic = brief.topics.find((item) => item.id === topicId);
      expect(topic).toBeDefined();
      expect(topic!.isResurfacedToday).toBe(true);
      expect(brief.stats.resurfacedTopicCount).toBe(1);
    } finally {
      db.close();
    }
  });
});
