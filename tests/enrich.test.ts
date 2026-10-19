import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { AppConfig } from "../src/config.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { parseTopicCard } from "../src/domain/topic.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { enrichTopics } from "../src/jobs/enrich.js";

// 全部使用 :memory: + 假 CLI harness（node -e）。不发网络请求、不调用真实 codex。

const db = openDatabase(":memory:");
const repo = new Repository(db);

beforeEach(() => {
  // 每个用例都从空库开始。
  expect(Number((db.prepare("SELECT COUNT(*) AS n FROM topics").get() as { n: number }).n)).toBe(0);
});

/** 按本地墙上时间构造固定时间戳（报告按本地日期分桶）。 */
const ts = (date: string, time = "10:00:00"): string => new Date(`${date}T${time}`).toISOString();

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

/** 一个含 2 条相关帖子的话题（enrich 的默认 minPosts 是 2）。 */
function seedTopic(startedAt = ts("2026-09-29")): number {
  const runId = repo.createRun(startedAt);
  const posts = [
    post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice"),
    post("2", "GPT-5.2 supports 1M tokens now, available in the API.", "bob"),
  ];
  posts.forEach((item, index) => repo.recordPost(runId, item, 0, index + 1, startedAt));
  repo.finishRun(runId, "completed", "target_reached", 1);
  clusterTopics(repo, runId, posts, new Date(startedAt));
  return repo.listTopics({ limit: 1 })[0]!.id;
}

const NODE = process.execPath;
const GONE = "definitely-not-a-real-command-for-tests";

function config(llm: AppConfig["llm"]): AppConfig {
  return {
    targetUniquePosts: 200,
    maxScrolls: 80,
    maxDurationMinutes: 10,
    staleScrollLimit: 8,
    scrollViewportRatio: 0.82,
    waitAfterScrollMs: 0,
    headless: true,
    excludePromotedFromDigest: true,
    databasePath: ":memory:",
    browserProfilePath: "data/browser-profile",
    llm,
  } as AppConfig;
}

/** 显式指定一个不存在的命令，确保 resolveProvider 一定选不到后端。 */
function unavailableConfig(): AppConfig["llm"] {
  return {
    provider: "auto",
    model: "test",
    timeoutMs: 2_000,
    cliHarnesses: [{ name: "ghost", enabled: true, command: GONE, args: [] }],
    http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
  };
}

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

describe("enrichTopics：没有可用 LLM 后端时优雅降级", () => {
  it("不抛异常，每个话题记为 failed 并写入 card_error，话题仍可读", async () => {
    const topicId = seedTopic();
    const before = repo.getTopic(topicId)!;

    const report = await enrichTopics(repo, config(unavailableConfig()), { topicIds: [topicId], force: true, now: new Date(ts("2026-09-29")) });

    expect(report.failed).toBe(1);
    expect(report.updated).toBe(0);
    expect(report.unavailableReason, "应给出可执行的原因").toBeTruthy();
    expect(report.usedProvider).toBeNull();

    const after = repo.getTopic(topicId)!;
    expect(after.card_json).toBeNull();
    expect(after.card_error, "失败原因写入 card_error").toBe(report.unavailableReason);
    expect(after.card_model).toBe("none");
    // 数据不丢：话题本身、标题、统计都还在。
    expect(after.title).toBe(before.title);
    expect(after.post_count).toBe(2);
    expect(after.observation_count).toBe(2);
  });

  it("outcome 标记 failed 并带原因", async () => {
    const topicId = seedTopic();
    const report = await enrichTopics(repo, config(unavailableConfig()), { topicIds: [topicId], force: true, now: new Date(ts("2026-09-29")) });

    expect(report.outcomes).toHaveLength(1);
    expect(report.outcomes[0]).toMatchObject({ topicId, status: "failed" });
    expect(report.outcomes[0]!.reason).toBeTruthy();
  });

  it("多个话题各自记失败，不会只失败一个", async () => {
    const first = seedTopic();
    // 第二个话题：另一件事。
    const startedAt = ts("2026-09-29", "11:00:00");
    const runId = repo.createRun(startedAt);
    const posts = [
      post("3", "星舰第五次试飞成功，助推器被筷子夹住。", "carol"),
      post("4", "星舰第五次试飞成功，助推器被机械臂夹住了。", "dave"),
    ];
    posts.forEach((item, index) => repo.recordPost(runId, item, 0, index + 1, startedAt));
    repo.finishRun(runId, "completed", "target_reached", 1);
    clusterTopics(repo, runId, posts, new Date(startedAt));
    const second = repo.listTopics({ limit: 5 }).map((topic) => topic.id).find((id) => id !== first)!;

    const report = await enrichTopics(repo, config(unavailableConfig()), { topicIds: [first, second], force: true, now: new Date(startedAt) });
    expect(report.failed).toBe(2);
    expect(report.outcomes.map((outcome) => outcome.status)).toEqual(["failed", "failed"]);
    for (const topicId of [first, second]) expect(repo.getTopic(topicId)!.card_error).toBeTruthy();
  });

  it("没有可归纳的话题时直接返回空报告，不解析后端", async () => {
    const report = await enrichTopics(repo, config(unavailableConfig()), { now: new Date(ts("2026-09-29")) });
    expect(report.outcomes).toEqual([]);
    expect(report.failed).toBe(0);
    expect(report.unavailableReason).toBeNull();
  });
});

describe("enrichTopics：有后端时写入卡片", () => {
  it("假 CLI 返回合法卡片 JSON 时写入 card_json / card_model", async () => {
    const topicId = seedTopic();
    const card = {
      whatItIs: "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。",
      whyItMatters: "长上下文让整库检索可行。",
      keyFacts: ["上下文 1M tokens"],
      openQuestions: ["价格是否上调"],
      category: "AI / LLM",
      confidence: "medium",
    };
    const script = `process.stdout.write(${JSON.stringify(JSON.stringify(card))})`;
    const llm: AppConfig["llm"] = {
      provider: "auto",
      model: "test-model",
      timeoutMs: 20_000,
      cliHarnesses: [{ name: "fake", enabled: true, command: NODE, args: ["-e", script] }],
      http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
    };

    const report = await enrichTopics(repo, config(llm), { topicIds: [topicId], force: true, now: new Date(ts("2026-09-29")) });

    expect(report.updated).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.usedProvider).toBe("fake");
    expect(report.unavailableReason).toBeNull();

    const topic = repo.getTopic(topicId)!;
    expect(topic.card_error).toBeNull();
    expect(topic.card_model).toBe("test-model");
    expect(JSON.parse(topic.card_json!)).toMatchObject({ whatItIs: card.whatItIs, confidence: "medium" });
    expect(topic.summary, "summary 用 whatItIs 兜底").toBe(card.whatItIs);
  }, 30_000);

  it("假 CLI 返回非卡片 JSON 时记为 failed，并保留可读错误", async () => {
    const topicId = seedTopic();
    const llm: AppConfig["llm"] = {
      provider: "auto",
      model: "test-model",
      timeoutMs: 20_000,
      cliHarnesses: [{ name: "fake", enabled: true, command: NODE, args: ["-e", "process.stdout.write('not json at all')"] }],
      http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
    };

    const report = await enrichTopics(repo, config(llm), { topicIds: [topicId], force: true, now: new Date(ts("2026-09-29")) });

    expect(report.failed).toBe(1);
    expect(report.updated).toBe(0);
    const topic = repo.getTopic(topicId)!;
    expect(topic.card_json).toBeNull();
    expect(topic.card_error).toContain("卡片 JSON");
  }, 30_000);

  it("后端命令失败时记为 failed，原因为 CLI 退出码", async () => {
    const topicId = seedTopic();
    const llm: AppConfig["llm"] = {
      provider: "auto",
      model: "test-model",
      timeoutMs: 20_000,
      cliHarnesses: [{ name: "fail", enabled: true, command: NODE, args: ["-e", "process.exit(2)"] }],
      http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
    };

    const report = await enrichTopics(repo, config(llm), { topicIds: [topicId], force: true, now: new Date(ts("2026-09-29")) });

    expect(report.failed).toBe(1);
    expect(repo.getTopic(topicId)!.card_error).toContain("退出码");
  }, 30_000);
});

describe("parseTopicCard 对畸形输入的降级", () => {
  it("非对象或缺少 whatItIs 时返回 null", () => {
    expect(parseTopicCard(null)).toBeNull();
    expect(parseTopicCard(undefined)).toBeNull();
    expect(parseTopicCard("string")).toBeNull();
    expect(parseTopicCard(42)).toBeNull();
    expect(parseTopicCard({})).toBeNull();
    expect(parseTopicCard({ whatItIs: "   " })).toBeNull();
    expect(parseTopicCard({ whatItIs: 123 })).toBeNull();
  });

  it("字段类型不对时降级到默认值，而不是整份失败", () => {
    const card = parseTopicCard({
      whatItIs: "  某个事件  ",
      whyItMatters: 123,
      keyFacts: ["事实一", 42, "  事实二  ", ""],
      openQuestions: "不是数组",
      category: "不存在的分类",
      confidence: "ultra",
    });
    expect(card).not.toBeNull();
    expect(card!.whatItIs, "首尾空白被去掉").toBe("某个事件");
    expect(card!.whyItMatters, "非字符串降级为空").toBe("");
    expect(card!.keyFacts, "只保留非空字符串").toEqual(["事实一", "事实二"]);
    expect(card!.openQuestions).toEqual([]);
    expect(card!.category, "未知分类降级为其他").toBe("其他");
    expect(card!.confidence, "未知可信度降级为 low").toBe("low");
  });

  it("接受合法分类与可信度", () => {
    expect(parseTopicCard({ whatItIs: "x", category: "航天", confidence: "high" })).toMatchObject({ category: "航天", confidence: "high" });
    expect(parseTopicCard({ whatItIs: "x", category: "AI / LLM", confidence: "medium" })).toMatchObject({ category: "AI / LLM" });
  });
});

describe("enrich 的 shouldEnrich 门槛", () => {
  it("帖子太少的话题默认不会被归纳（minPosts=2）", async () => {
    const startedAt = ts("2026-09-29");
    const runId = repo.createRun(startedAt);
    const single = post("9", "只有一个帖子的话题，OpenAI 发布 GPT-5.2。");
    repo.recordPost(runId, single, 0, 1, startedAt);
    repo.finishRun(runId, "completed", "target_reached", 1);
    clusterTopics(repo, runId, [single], new Date(startedAt));

    const report = await enrichTopics(repo, config(unavailableConfig()), { now: new Date(startedAt) });
    expect(report.outcomes, "默认不满足 minPosts，不进入归纳").toEqual([]);
  });
});

