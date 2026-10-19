import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { SURGE_MIN_OBSERVATIONS } from "../src/domain/topic.js";
import { clusterTopics } from "../src/jobs/cluster.js";


const db = openDatabase(":memory:");
const repo = new Repository(db);

// 每个用例都从空库开始：话题 id 会从 1 递增，断言才能保持确定性。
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

/** 固定时间戳 + 固定正文的帖子构造器：不使用真实时钟。 */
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

const AT = ts("2026-09-29", "10:00:00");
const at = (iso: string): Date => new Date(iso);

interface RunOptions {
  /** 每条帖子在本 run 内被看到几次（用于制造 surging）。 */
  seen?: number;
  status?: "completed" | "failed" | "interrupted";
  stopReason?: string;
}

/** 建 run -> 记帖子 -> 结束 run -> 聚类。返回 runId 与聚类结果。 */
function capture(
  startedAt: string,
  posts: ExtractedPost[],
  options: RunOptions = {},
): { runId: number; result: ReturnType<typeof clusterTopics> } {
  const runId = repo.createRun(startedAt);
  posts.forEach((item, index) => {
    for (let seen = 0; seen < (options.seen ?? 1); seen++) {
      repo.recordPost(runId, item, seen, index + 1, startedAt);
    }
  });
  repo.finishRun(runId, options.status ?? "completed", (options.stopReason ?? "target_reached") as never, 1);
  return { runId, result: clusterTopics(repo, runId, posts, at(startedAt)) };
}

function topicOf(tweetId: string): number | null {
  return repo.getTopicIdForPost(tweetId);
}

function topicCount(): number {
  return Number((db.prepare("SELECT COUNT(*) AS n FROM topics").get() as { n: number }).n);
}

function events(kind?: string): { topic_id: number; kind: string; local_date: string }[] {
  return kind
    ? (db.prepare("SELECT topic_id,kind,local_date FROM topic_events WHERE kind=? ORDER BY id").all(kind) as { topic_id: number; kind: string; local_date: string }[])
    : (db.prepare("SELECT topic_id,kind,local_date FROM topic_events ORDER BY id").all() as { topic_id: number; kind: string; local_date: string }[]);
}

describe("同一件事的不同说法归并到同一话题", () => {
  it("原文 / 转述 / 翻译共享锚点，只沉淀一个话题", () => {
    const posts = [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice"),
      post("2", "GPT-5.2 is now available in the API, it supports 1M tokens of context.", "bob"),
      post("3", "刚看到有人转述：OpenAI 的 GPT-5.2 支持 1M tokens，上下文窗口很大。", "carol"),
    ];
    const { result } = capture(AT, posts);

    expect(topicCount(), "三种说法必须归并成一个话题").toBe(1);
    expect(new Set(posts.map((item) => topicOf(item.tweetId))).size, "三条帖子应指向同一话题").toBe(1);
    expect(result.newTopics).toBe(1);
    expect(result.updatedTopics, "后两条是并入已有话题").toBe(2);
    expect(result.assigned, "三条帖子都应有归属").toBe(3);

    const topic = repo.getTopic(topicOf("1")!)!;
    expect(topic.post_count, "post_count 数的是不同帖子").toBe(3);
    expect(topic.observation_count, "每个帖子各被看到一次").toBe(3);
    expect(topic.author_count, "三条帖子来自三个作者").toBe(3);
  });

  it("中文原文与中文转述也能归并", () => {
    const posts = [
      post("1", "星舰第五次试飞成功，助推器被筷子夹住。"),
      post("2", "星舰第五次试飞成功，助推器被机械臂夹住了。"),
    ];
    capture(AT, posts);
    expect(topicCount(), "同义中文表述应归并").toBe(1);
    expect(topicOf("1")).toBe(topicOf("2"));
  });

  it("重复聚类不会把同一话题拆开", () => {
    const posts = [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。")];
    const { runId } = capture(AT, posts);
    clusterTopics(repo, runId, posts, at(AT));
    expect(topicCount()).toBe(1);
    expect(topicOf("1")).not.toBeNull();
  });
});

describe("不同型号 / 版本不合并", () => {
  it("gpt-5.1 与 gpt-5.2 必须是两个话题", () => {
    const posts = [
      post("1", "OpenAI 发布 GPT-5.1，上下文 1M tokens。"),
      post("2", "OpenAI 发布 GPT-5.2，上下文 1M tokens。"),
    ];
    capture(AT, posts);

    expect(topicCount(), "两个版本号不能合并成一个话题").toBe(2);
    expect(topicOf("1")).not.toBe(topicOf("2"));
    for (const item of posts) {
      const topic = repo.getTopic(topicOf(item.tweetId)!)!;
      expect(topic.post_count).toBe(1);
    }
  });

  it("qwen3 与 deepseek v4 是两个话题", () => {
    const posts = [
      post("1", "qwen3 在开源榜单上超过了很多模型。"),
      post("2", "deepseek v4 即将发布，参数规模 235B。"),
    ];
    capture(AT, posts);

    expect(topicCount(), "两个不同模型不能合并").toBe(2);
    expect(topicOf("1")).not.toBe(topicOf("2"));
  });

  it("跨 run 先后出现的两个版本仍然分属不同话题", () => {
    capture(AT, [post("1", "OpenAI 发布 GPT-5.1，上下文 1M tokens。")]);
    capture(ts("2026-09-29", "11:00:00"), [post("2", "OpenAI 发布 GPT-5.2，上下文 1M tokens。")]);

    expect(topicCount()).toBe(2);
    expect(topicOf("1")).not.toBe(topicOf("2"));
  });
});

describe("不相关帖子各自成话题", () => {
  it("天气与模型发布互不干扰", () => {
    const posts = [
      post("1", "上海今天天气很好，适合出门散步。"),
      post("2", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。"),
    ];
    const { result } = capture(AT, posts);

    expect(topicCount(), "两条不相关的帖子必须各自成话题").toBe(2);
    expect(result.newTopics).toBe(2);
    expect(topicOf("1")).not.toBe(topicOf("2"));
  });

  it("同一天的两条不同天气帖也不该合并到模型话题上", () => {
    const posts = [
      post("1", "上海今天天气很好，适合出门散步。"),
      post("2", "北京明天会有大到暴雨，注意出行安全。"),
      post("3", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。"),
    ];
    capture(AT, posts);

    expect(topicOf("3")).not.toBe(topicOf("1"));
    expect(topicOf("3")).not.toBe(topicOf("2"));
    expect(topicCount(), "三条互不相关的帖子至少分成两个以上话题").toBeGreaterThanOrEqual(2);
  });
});

describe("幂等性", () => {
  it("同一批次重复聚类不重复计数", () => {
    const posts = [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。"),
      post("2", "上海今天天气很好，适合出门散步。"),
    ];
    const { runId, result: first } = capture(AT, posts);
    expect(first.assigned).toBe(2);

    const before = repo.getDailyBrief(localDay(AT), false);
    const second = clusterTopics(repo, runId, posts, at(AT));
    const after = repo.getDailyBrief(localDay(AT), false);

    expect(second.assigned, "已归属的帖子不会被重复分配").toBe(0);
    expect(second.newTopics, "不会凭空新建话题").toBe(0);
    expect(second.discovered, "不会重复发 discovered 事件").toBe(0);
    expect(topicCount(), "话题数量不变").toBe(2);
    expect(after.stats.topicCount).toBe(before.stats.topicCount);
    expect(after.stats.uniquePosts).toBe(before.stats.uniquePosts);
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM post_topics").get() as { n: number }).n), "一条帖子只属于一个话题").toBe(2);
  });

  it("同一条帖子在一个 run 内被看到多次，post_count 仍为 1", () => {
    const item = post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    capture(AT, [item], { seen: 5 });

    const topic = repo.getTopic(topicOf("1")!)!;
    expect(topic.post_count, "post_count 是不同帖子数").toBe(1);
    expect(topic.observation_count, "observation_count 是观察次数").toBe(5);
  });

  it("重复聚类不会重复写 surging 事件", () => {
    const item = post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    const { runId, result } = capture(AT, [item], { seen: SURGE_MIN_OBSERVATIONS });
    expect(result.surging).toBe(1);

    const again = clusterTopics(repo, runId, [item], at(AT));
    expect(again.surging, "同一个 run 对同一个话题只记一次 surging").toBe(0);
    expect(events("surging").length).toBe(1);
  });
});

describe("observation_count 跨 run 累加", () => {
  it("同一条帖子连推三天、每次 seen=2，observation_count=6 而 post_count=1", () => {
    const item = post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    const days = [ts("2026-09-29", "10:00:00"), ts("2026-09-30", "10:00:00"), ts("2026-10-01", "10:00:00")];
    const snapshots: { observation: number; postCount: number; lastSeen: string }[] = [];

    for (const day of days) {
      capture(day, [item], { seen: 2 });
      const topic = repo.getTopic(topicOf("1")!)!;
      snapshots.push({ observation: topic.observation_count, postCount: topic.post_count, lastSeen: topic.last_seen_at });
    }

    // 每天被推荐 2 次 -> 累计 2 / 4 / 6；帖子始终只有 1 条。
    expect(snapshots.map((snapshot) => snapshot.observation)).toEqual([2, 4, 6]);
    expect(snapshots.map((snapshot) => snapshot.postCount), "post_count 不因重复推荐增长").toEqual([1, 1, 1]);
    expect(snapshots.map((snapshot) => snapshot.lastSeen), "last_seen_at 每天刷新").toEqual(days);
    expect(topicCount(), "三天里只沉淀出一个话题").toBe(1);
    expect(events("discovered").length, "只有首次出现算 discovered").toBe(1);
  });

  it("observation_count 恒等于该话题所有帖子的 run_posts.seen_count 之和", () => {
    const posts = [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice"),
      post("2", "GPT-5.2 is now available with 1M tokens of context.", "bob"),
    ];
    capture(AT, posts, { seen: 2 });
    capture(ts("2026-09-30", "10:00:00"), [posts[0]!], { seen: 3 });

    const topic = repo.getTopic(topicOf("1")!)!;
    const expected = Number(
      (db
        .prepare(`SELECT COALESCE(SUM(rp.seen_count),0) AS n FROM post_topics pt
                  JOIN run_posts rp ON rp.tweet_id = pt.tweet_id
                  WHERE pt.topic_id = ?`)
        .get(topic.id) as { n: number }).n,
    );
    expect(expected, "本用例里 2 条帖子各 2 次 + 1 条再 3 次").toBe(7);
    expect(topic.observation_count, "observation_count 必须是底表聚合的结果").toBe(expected);
    expect(topic.post_count).toBe(2);
    expect(topicOf("2")).toBe(topic.id);
  });

  it("新出现的相关帖子并入已有话题，post_count 与 observation_count 同步增长", () => {
    capture(AT, [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice")]);
    const first = repo.getTopic(topicOf("1")!)!;
    expect(first.post_count).toBe(1);
    expect(first.observation_count).toBe(1);

    capture(ts("2026-09-30", "10:00:00"), [
      post("2", "GPT-5.2 的 1M tokens 上下文真的很夸张。", "bob"),
      post("3", "GPT-5.2 supports 1M tokens now.", "carol"),
    ]);

    expect(topicCount(), "相关帖子不应另起话题").toBe(1);
    const merged = repo.getTopic(first.id)!;
    expect(merged.post_count).toBe(3);
    expect(merged.observation_count).toBe(3);
    expect(events("discovered").length, "话题没有被重新发现").toBe(1);
  });
});

describe("生命周期事件", () => {
  it("首次出现写 discovered", () => {
    const { result } = capture(AT, [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。")]);

    expect(result.discovered).toBe(1);
    expect(result.resurfaced).toBe(0);
    expect(events("discovered").length).toBe(1);
    expect(events("discovered")[0]!.local_date).toBe(localDay(AT));
    expect(events("resurfaced").length).toBe(0);
  });

  it("沉寂后再次出现写 resurfaced", () => {
    capture(ts("2026-09-01", "10:00:00"), [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。")]);
    expect(events("discovered").length).toBe(1);

    // 8 天后重新出现：超过 quiet 阈值（48h），不再是 active。
    const { result } = capture(ts("2026-09-09", "10:00:00"), [
      post("2", "GPT-5.2 的 1M tokens 上下文真香。", "bob"),
    ]);

    expect(result.resurfaced).toBe(1);
    expect(result.discovered, "已经存在的话题不算新发现").toBe(0);
    const resurfaced = events("resurfaced");
    expect(resurfaced.length).toBe(1);
    expect(resurfaced[0]!.local_date).toBe(localDay(ts("2026-09-09", "10:00:00")));
    expect(topicCount(), "重新出现的话题仍然是同一个").toBe(1);
  });

  it("持续活跃的话题再次出现不写 resurfaced", () => {
    capture(ts("2026-09-29", "10:00:00"), [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。")]);
    // 24 小时后仍是 active。
    const { result } = capture(ts("2026-09-30", "10:00:00"), [
      post("2", "GPT-5.2 的 1M tokens 上下文真香。", "bob"),
    ]);

    expect(result.resurfaced, "仍在活跃期内不算重新活跃").toBe(0);
    expect(events("resurfaced").length).toBe(0);
  });

  it("当天被观察 >= 3 次产生 surging 事件", () => {
    const item = post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    const { result } = capture(AT, [item], { seen: SURGE_MIN_OBSERVATIONS });

    expect(SURGE_MIN_OBSERVATIONS, "阈值为 3").toBe(3);
    expect(result.surging).toBe(1);
    const surging = events("surging");
    expect(surging.length).toBe(1);
    expect(surging[0]!.local_date).toBe(localDay(AT));

    const brief = repo.getDailyBrief(localDay(AT), false);
    expect(brief.stats.surgingTopicCount).toBe(1);
    expect(brief.topics[0]!.isSurgingToday).toBe(true);
  });

  it("观察次数不足时不产生 surging 事件", () => {
    const { result } = capture(AT, [post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。")], { seen: 2 });

    expect(result.surging).toBe(0);
    expect(events("surging").length).toBe(0);
    const brief = repo.getDailyBrief(localDay(AT), false);
    expect(brief.stats.surgingTopicCount).toBe(0);
    expect(brief.topics[0]!.isSurgingToday).toBe(false);
  });

  it("跨天累计的观察次数不会单独制造 surging（surging 按 run 计）", () => {
    const item = post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    capture(ts("2026-09-29", "10:00:00"), [item], { seen: 2 });
    expect(events("surging").length, "第一天只有 2 次，不触发").toBe(0);

    capture(ts("2026-09-30", "10:00:00"), [item], { seen: 2 });
    const topic = repo.getTopic(topicOf("1")!)!;
    expect(topic.observation_count, "累计已达 4 次").toBe(4);
    expect(events("surging").length, "第二天本 run 只有 2 次，仍不触发").toBe(0);
  });
});

describe("手动合并后继续按锚点归并", () => {
  it("合并两个话题后，两种语言的同义新帖都归入同一个话题", () => {
    capture(AT, [
      post("1", "Starship completes its fifth flight, booster caught by the tower.", "alice"),
      post("2", "星舰第五次试飞成功，助推器被筷子夹住。", "bob"),
    ]);
    expect(topicCount(), "跨语言表述无法自动合并，先各自成话题").toBe(2);

    const english = topicOf("1")!;
    const chinese = topicOf("2")!;
    expect(english).not.toBe(chinese);

    const moved = repo.mergeTopics(english, [chinese], at(AT));
    expect(moved, "被合并话题的帖子应全部迁入目标").toBe(1);
    expect(topicOf("2")).toBe(english);
    expect(topicCount(), "源话题被删除").toBe(1);

    const merged = repo.getTopic(english)!;
    expect(merged.post_count).toBe(2);
    expect(repo.getTopic(chinese), "源话题已不存在").toBeNull();

    // 合并后锚点已扩充：再来的英文/中文同义帖都要挂到同一个话题上。
    capture(ts("2026-09-30", "10:00:00"), [
      post("3", "Starship's fifth flight succeeded and the booster was caught.", "carol"),
      post("4", "星舰第五次试飞成功，助推器被机械臂夹住。", "dave"),
    ]);

    expect(topicCount(), "合并后不应再裂开成新话题").toBe(1);
    expect(topicOf("3")).toBe(english);
    expect(topicOf("4")).toBe(english);
    expect(repo.getTopic(english)!.post_count).toBe(4);
  });
});

describe("resetClusters", () => {
  it("清空话题归属后可以重新聚类，帖子与观察记录保留", () => {
    const posts = [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。"),
      post("2", "上海今天天气很好，适合出门散步。"),
    ];
    const { runId } = capture(AT, posts);
    expect(topicCount()).toBe(2);
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM run_posts").get() as { n: number }).n)).toBe(2);

    repo.resetClusters(false);
    expect(topicCount()).toBe(0);
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM post_topics").get() as { n: number }).n)).toBe(0);
    expect(events().length).toBe(0);
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM posts").get() as { n: number }).n), "帖子保留").toBe(2);
    expect(Number((db.prepare("SELECT COUNT(*) AS n FROM run_posts").get() as { n: number }).n), "观察记录保留").toBe(2);

    const redo = clusterTopics(repo, runId, posts, at(AT));
    expect(redo.assigned).toBe(2);
    expect(topicCount()).toBe(2);
  });
});
