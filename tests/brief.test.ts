import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";
import type { TopicCard } from "../src/domain/topic.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { renderDailyBrief, renderTopicDetail } from "../src/reports/markdown.js";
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

const post = (tweetId: string, text: string, authorHandle = "author", isPromoted = false): ExtractedPost => ({
  tweetId,
  authorHandle,
  authorName: authorHandle,
  text,
  canonicalUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
  publishedAt: null,
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted,
  hasImage: false,
  hasVideo: false,
});

const at = (iso: string): Date => new Date(iso);

/** 建 run -> 记帖子（可指定每条看到几次）-> 结束 run -> 聚类。 */
function capture(startedAt: string, posts: ExtractedPost[], seen = 1, status: "completed" | "failed" | "interrupted" = "completed", stopReason = "target_reached"): void {
  const runId = repo.createRun(startedAt);
  posts.forEach((item, index) => {
    for (let count = 0; count < seen; count++) repo.recordPost(runId, item, count, index + 1, startedAt);
  });
  repo.finishRun(runId, status, stopReason as never, 1);
  clusterTopics(repo, runId, posts, at(startedAt));
}

const MODEL = (id: string, author = "alice") => post(id, `OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。第 ${id} 次看到。`, author);
const WEATHER = (id: string, author = "bob") => post(id, "上海今天下了很大的雨，出门记得带伞。", author);

describe("getDailyBrief 统计", () => {
  it("按话题组织：uniquePosts / topicCount / newTopicCount / repeatRatio", () => {
    // 4 条帖子归并成 2 个话题，全部是当天首次沉淀。
    capture(ts("2026-09-29", "10:00:00"), [
      MODEL("1", "alice"),
      post("2", "GPT-5.2 supports 1M tokens now.", "bob"),
      WEATHER("3", "carol"),
      WEATHER("4", "dave"),
    ]);

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(brief.date).toBe("2026-09-29");
    expect(brief.stats.runCount).toBe(1);
    expect(brief.stats.uniquePosts, "uniquePosts 数的是帖子").toBe(4);
    expect(brief.stats.topicCount, "topicCount 数的是沉淀后的话题").toBe(2);
    expect(brief.stats.newTopicCount, "两个话题都是当天新发现").toBe(2);
    expect(brief.stats.repeatRatio, "4 条帖子 / 2 个话题 = 2").toBe(2);
    expect(brief.topics.length).toBe(2);
  });

  it("repeatRatio 保留两位小数，反映「刷了很多次」的重复度", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1"), post("2", "GPT-5.2 supports 1M tokens now.", "bob"), WEATHER("3")]);

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(brief.stats.uniquePosts).toBe(3);
    expect(brief.stats.topicCount).toBe(2);
    expect(brief.stats.repeatRatio, "3 / 2 = 1.5").toBe(1.5);
  });

  it("没有数据时统计全为零", () => {
    const brief = repo.getDailyBrief("2026-01-01", true);
    expect(brief.stats).toMatchObject({
      runCount: 0,
      uniquePosts: 0,
      topicCount: 0,
      newTopicCount: 0,
      resurfacedTopicCount: 0,
      surgingTopicCount: 0,
      repeatRatio: 0,
    });
    expect(brief.topics).toEqual([]);
    expect(brief.recurring).toEqual([]);
  });

  it("只统计当天 run，昨天的数据不混进来", () => {
    capture(ts("2026-09-28", "10:00:00"), [WEATHER("1")]);
    capture(ts("2026-09-29", "10:00:00"), [MODEL("2")]);

    const today = repo.getDailyBrief("2026-09-29", false);
    expect(today.stats.runCount).toBe(1);
    expect(today.stats.uniquePosts).toBe(1);
    expect(today.stats.topicCount).toBe(1);
    expect(today.topics[0]!.postCount).toBe(1);

    const yesterday = repo.getDailyBrief("2026-09-28", false);
    expect(yesterday.stats.runCount).toBe(1);
    expect(yesterday.stats.uniquePosts).toBe(1);
    expect(yesterday.topics[0]!.id).not.toBe(today.topics[0]!.id);
  });

  it("重复被推荐的帖子进 recurring，observationCount 大于 postCount", () => {
    const item = MODEL("1");
    capture(ts("2026-09-29", "10:00:00"), [item], 2);
    capture(ts("2026-09-29", "11:00:00"), [item], 2);

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(brief.stats.uniquePosts, "同一帖子跨 run 只算一次").toBe(1);
    expect(brief.stats.topicCount).toBe(1);
    expect(brief.topics[0]!.postCount).toBe(1);
    expect(brief.topics[0]!.observationCount, "两次 run 各看到 2 次").toBe(4);
    expect(brief.recurring.map((topic) => topic.id), "帖子少但反复推荐 = 重复信号").toEqual([brief.topics[0]!.id]);
  });

  it("excludePromoted 只保留有非推广帖的话题", () => {
    capture(ts("2026-09-29", "10:00:00"), [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice"),
      post("2", "sponsored weather umbrella sale today", "ad", true),
    ]);

    const withPromoted = repo.getDailyBrief("2026-09-29", false);
    expect(withPromoted.stats.topicCount, "默认包含推广话题").toBe(2);
    expect(withPromoted.stats.promotedPosts).toBe(1);

    const withoutPromoted = repo.getDailyBrief("2026-09-29", true);
    expect(withoutPromoted.stats.topicCount, "排除推广后只剩正常话题").toBe(1);
    expect(withoutPromoted.topics.every((topic) => topic.topPosts.every((item) => item.tweet_id !== "2"))).toBe(true);
  });

  it("failed 且 0 帖的 run 不进入统计，有帖子的 failed / interrupted run 进入统计", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    // failed 且一帖都没抓到：不得出现在报告统计里。
    const emptyFailed = repo.createRun(ts("2026-09-29", "11:00:00"));
    repo.finishRun(emptyFailed, "failed", "page_failure", 0, "page closed");
    // interrupted 但抓到了帖子：必须进入统计。
    capture(ts("2026-09-29", "12:00:00"), [WEATHER("2", "carol")], 1, "interrupted", "interrupted");

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(brief.stats.runCount, "空 failed run 被排除").toBe(2);
    expect(brief.stats.uniquePosts).toBe(2);
    expect(brief.stats.topicCount).toBe(2);
    expect(brief.runs.map((run) => run.status).sort()).toEqual(["completed", "interrupted"]);
    expect(brief.runs.some((run) => run.stop_reason === "page_failure"), "page_failure 不应出现").toBe(false);
  });
});

describe("renderDailyBrief", () => {
  it("包含概况表与「今天新发现」章节", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1"), WEATHER("2")]);

    const markdown = renderDailyBrief(repo.getDailyBrief("2026-09-29", false));
    expect(markdown).toContain("# X For You 简报 — 2026-09-29");
    expect(markdown).toContain("## 今日概况");
    expect(markdown).toContain("| 采集次数 | 1 |");
    expect(markdown).toContain("| 看到的帖子 | 2 条 |");
    expect(markdown).toContain("| 归并后的话题 | 2 个 |");
    expect(markdown).toContain("| 今天新发现 | 2 个 |");
    expect(markdown).toContain("## 今天新发现");
  });

  it("近 7 天有数据时才渲染「过去 7 天」", () => {
    capture(ts("2026-09-28", "10:00:00"), [WEATHER("1")]);
    capture(ts("2026-09-29", "10:00:00"), [MODEL("2")]);

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(Object.keys(brief.previous7Days).length, "固定 7 天窗口").toBe(7);
    expect(brief.previous7Days["2026-09-28"]).toBe(1);

    const markdown = renderDailyBrief(brief);
    expect(markdown).toContain("## 过去 7 天");
    expect(markdown).toContain("| 2026-09-28 | 1 |");
  });

  it("近 7 天都没有数据时不渲染「过去 7 天」", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const markdown = renderDailyBrief(repo.getDailyBrief("2026-09-29", false));
    expect(markdown).not.toContain("## 过去 7 天");
  });

  it("反复被推荐的话题出现在「反复被推荐」章节", () => {
    // 前一天沉淀，今天同一条帖子被推 3 次 -> surging 且不是新话题。
    capture(ts("2026-09-28", "10:00:00"), [MODEL("1")]);
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")], 3);

    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(brief.stats.surgingTopicCount).toBe(1);
    expect(brief.stats.newTopicCount, "今天不是新发现").toBe(0);

    const markdown = renderDailyBrief(brief);
    expect(markdown).toContain("## 反复被推荐");
    expect(markdown).toContain("## 重复信号");
    expect(markdown, "没有新话题时不该出现新发现章节").not.toContain("## 今天新发现");
    expect(markdown, "应显示当天被推荐次数").toContain("今日被推 3 次");
  });

  it("沉寂后重新出现的话题出现在「重新活跃」章节", () => {
    capture(ts("2026-09-01", "20:00:00"), [MODEL("1")]);
    // 用本地 20:00 而不是 02:00：isResurfacedToday 目前拿 UTC 零点比较 occurred_at，
    // 东八区凌晨的事件会落在 UTC 前一天而被漏掉（已单独上报为缺陷）。这里避开该窗口，
    // 让用例断言「正确语义」而不是被缺陷绑架。
    capture(ts("2026-09-09", "20:00:00"), [post("2", "GPT-5.2 的 1M tokens 上下文真香。", "bob")]);

    const brief = repo.getDailyBrief("2026-09-09", false);
    expect(brief.stats.resurfacedTopicCount).toBe(1);

    const markdown = renderDailyBrief(brief);
    expect(markdown).toContain("## 重新活跃");
    expect(markdown).toContain("| 重新活跃 | 1 个 |");
  });

  it("没有话题时给出可读提示而不是空白", () => {
    const markdown = renderDailyBrief(repo.getDailyBrief("2026-01-01", true));
    expect(markdown).toContain("# X For You 简报 — 2026-01-01");
    expect(markdown).toContain("## 今日概况");
    expect(markdown).toContain("今天还没有有效采集数据");
    for (const section of ["## 今天新发现", "## 反复被推荐", "## 重新活跃", "## 重复信号"]) {
      expect(markdown, `空简报不应出现 ${section}`).not.toContain(section);
    }
  });

  it("话题没有卡片时给出 enrich 提示，仍然可读", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const markdown = renderDailyBrief(repo.getDailyBrief("2026-09-29", false));

    expect(markdown).toContain("npm run enrich");
    expect(markdown).toContain("https://x.com/alice/status/1");
  });

  it("有卡片时渲染卡片内容而不是提示", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const topicId = repo.listTopics({ limit: 1 })[0]!.id;
    repo.saveTopicCard(
      topicId,
      {
        whatItIs: "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。",
        whyItMatters: "长上下文让整库检索变得可行。",
        keyFacts: ["上下文 1M tokens"],
        openQuestions: ["价格是否上调"],
        category: "AI / LLM",
        confidence: "high",
      },
      "codex-default",
      at(ts("2026-09-29", "11:00:00")),
    );

    const markdown = renderDailyBrief(repo.getDailyBrief("2026-09-29", false));
    expect(markdown).toContain("**是什么**：OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    expect(markdown).toContain("**为什么值得看**：长上下文让整库检索变得可行。");
    expect(markdown).toContain("- 上下文 1M tokens");
    expect(markdown).toContain("**待确认**：价格是否上调");
  });

  it("渲染是确定性的：同一份数据两次渲染完全一致", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1"), WEATHER("2")]);
    const brief = repo.getDailyBrief("2026-09-29", false);
    expect(renderDailyBrief(brief)).toBe(renderDailyBrief(repo.getDailyBrief("2026-09-29", false)));
  });
});

describe("renderTopicDetail", () => {
  const card: TopicCard = {
    whatItIs: "OpenAI 发布 GPT-5.2。",
    whyItMatters: "上下文窗口翻倍。",
    keyFacts: ["上下文 1M tokens", "价格不变"],
    openQuestions: ["限流规则是否调整"],
    category: "AI / LLM",
    confidence: "medium",
  };

  it("没有卡片时也能渲染，并提示如何生成卡片", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1"), post("2", "GPT-5.2 supports 1M tokens now.", "bob")]);
    const topic = repo.listTopics({ limit: 1 })[0]!;

    const markdown = renderTopicDetail(topic, repo.getTopicPosts(topic.id), repo.getTopicAuthors(topic.id));
    expect(markdown).toContain(`# ${topic.title}`);
    expect(markdown).toContain(`\`${topic.slug}\``);
    expect(markdown).toContain("| 累计被推荐 | 2 次 |");
    expect(markdown).toContain("| 相关帖子 | 2 条 |");
    expect(markdown).toContain("卡片尚未生成");
    expect(markdown).toContain("## 相关帖子");
    expect(markdown).toContain("@alice");
    expect(markdown).toContain("@bob");
  });

  it("有卡片时渲染 是什么 / 为什么值得看 / 关键事实 / 待确认", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const topicId = repo.listTopics({ limit: 1 })[0]!.id;
    repo.saveTopicCard(topicId, card, "codex-default", at(ts("2026-09-29", "11:00:00")));

    const topic = repo.getTopic(topicId)!;
    const markdown = renderTopicDetail(topic, repo.getTopicPosts(topicId), repo.getTopicAuthors(topicId));
    expect(markdown).toContain("## 是什么");
    expect(markdown).toContain("OpenAI 发布 GPT-5.2。");
    expect(markdown).toContain("## 为什么值得看");
    expect(markdown).toContain("## 关键事实");
    expect(markdown).toContain("- 上下文 1M tokens");
    expect(markdown).toContain("## 待确认");
    expect(markdown).toContain("分类：AI / LLM");
    expect(markdown).toContain("可信度：medium");
    expect(markdown, "有卡片时不应再提示生成").not.toContain("卡片尚未生成");
  });

  it("卡片损坏时降级到摘要/提示，不抛错", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const topicId = repo.listTopics({ limit: 1 })[0]!.id;
    db.prepare("UPDATE topics SET card_json=? WHERE id=?").run("{not json", topicId);

    const topic = repo.getTopic(topicId)!;
    const markdown = renderTopicDetail(topic, repo.getTopicPosts(topicId), repo.getTopicAuthors(topicId));
    expect(markdown).toContain(`# ${topic.title}`);
    expect(markdown).toContain("卡片尚未生成");
  });

  it("没有相关帖子时仍能渲染标题与统计", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1")]);
    const topic = repo.listTopics({ limit: 1 })[0]!;

    const markdown = renderTopicDetail(topic, [], []);
    expect(markdown).toContain(`# ${topic.title}`);
    expect(markdown).toContain("| 累计被推荐 | 1 次 |");
    expect(markdown).not.toContain("## 相关帖子");
    expect(markdown).not.toContain("主要作者");
  });

  it("同一话题两次渲染完全一致", () => {
    capture(ts("2026-09-29", "10:00:00"), [MODEL("1"), post("2", "GPT-5.2 supports 1M tokens now.", "bob")]);
    const topicId = repo.listTopics({ limit: 1 })[0]!.id;
    repo.saveTopicCard(topicId, card, "codex-default", at(ts("2026-09-29", "11:00:00")));

    const topic = repo.getTopic(topicId)!;
    const render = (): string => renderTopicDetail(topic, repo.getTopicPosts(topicId), repo.getTopicAuthors(topicId));
    expect(render()).toBe(render());
  });
});
