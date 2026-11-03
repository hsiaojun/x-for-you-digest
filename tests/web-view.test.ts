import { describe, expect, it } from "vitest";
import type { BriefTopic, DailyBrief, TopicPostRow } from "../src/db/repository.js";
import type { TopicCard } from "../src/domain/topic.js";
import { buildDigestSummary, buildResearchLinks, buildStateView, categorizeTopic, isSignificant } from "../src/web/view.js";

function post(overrides: Partial<TopicPostRow> = {}): TopicPostRow {
  return {
    tweet_id: "1",
    canonical_url: "https://x.com/a/status/1",
    author_handle: "a",
    author_name: "A",
    text: "hello",
    published_at: "2026-10-19T00:00:00.000Z",
    seen_count: 1,
    first_seen_at: "2026-10-19T01:00:00.000Z",
    ...overrides,
  };
}

function card(overrides: Partial<TopicCard> = {}): TopicCard {
  return {
    whatItIs: "是什么",
    whyItMatters: "为什么",
    keyFacts: ["事实一"],
    openQuestions: [],
    category: "AI / LLM",
    confidence: "medium",
    ...overrides,
  };
}

function topic(overrides: Partial<BriefTopic> = {}): BriefTopic {
  return {
    id: 1,
    slug: "t-1",
    title: "某话题",
    summary: null,
    card: null,
    status: "active",
    observationCount: 5,
    postCount: 3,
    authorCount: 2,
    firstSeenAt: "2026-10-19T00:00:00.000Z",
    lastSeenAt: "2026-10-19T06:00:00.000Z",
    observedInWindow: 2,
    isNewToday: false,
    isResurfacedToday: false,
    isSurgingToday: false,
    topPosts: [post()],
    topAuthors: ["a"],
    ...overrides,
  };
}

function brief(topics: BriefTopic[]): DailyBrief {
  return {
    date: "2026-10-19",
    stats: {
      runCount: 1,
      uniquePosts: 100,
      globallyNewPosts: 40,
      promotedPosts: 0,
      topicCount: topics.length,
      newTopicCount: 2,
      resurfacedTopicCount: 1,
      surgingTopicCount: 1,
      repeatRatio: 2.5,
    },
    runs: [],
    topics,
    recurring: [],
    previous7Days: {},
  };
}

describe("categorizeTopic", () => {
  it("prefers a card category that is in the known list", () => {
    expect(categorizeTopic(topic({ card: card({ category: "航天" }) }))).toBe("航天");
  });

  it("ignores an unknown card category and falls back to keywords", () => {
    const value = topic({ card: card({ category: "自定义分类" }), title: "SpaceX 星舰又一次试飞" });
    expect(categorizeTopic(value)).toBe("航天");
  });

  it("classifies uncarded topics by keyword and defaults to 其他", () => {
    expect(categorizeTopic(topic({ title: "OpenAI 发布新模型 gpt-5.2" }))).toBe("AI / LLM");
    expect(categorizeTopic(topic({ title: "完全无关的一句话" }))).toBe("其他");
  });
});

describe("isSignificant", () => {
  it("keeps carded, multi-post, or highly recommended topics", () => {
    expect(isSignificant({ ...baseView(), hasCard: true, postCount: 1, observationCount: 1 })).toBe(true);
    expect(isSignificant({ ...baseView(), hasCard: false, postCount: 2, observationCount: 1 })).toBe(true);
    expect(isSignificant({ ...baseView(), hasCard: false, postCount: 1, observationCount: 20 })).toBe(true);
    expect(isSignificant({ ...baseView(), hasCard: false, postCount: 1, observationCount: 3 })).toBe(false);
  });
});

function baseView() {
  return {
    id: 1,
    slug: "t",
    title: "t",
    category: "其他",
    postCount: 1,
    observationCount: 1,
    observedInWindow: 0,
    hasCard: false,
    isNewToday: false,
    isSurgingToday: false,
    isRead: false,
    isFavorite: false,
    whatItIs: null,
    whyItMatters: null,
    confidence: null,
    posts: [],
  };
}

describe("buildStateView", () => {
  it("groups significant topics by category and folds the long tail into loose", () => {
    const data = brief([
      topic({ id: 1, title: "OpenAI 新模型", card: card({ category: "AI / LLM" }), observationCount: 100 }),
      topic({ id: 2, title: "SpaceX 星舰", card: card({ category: "航天" }), observationCount: 80 }),
      topic({ id: 3, title: "另一条 AI 新闻", card: null, observationCount: 30 }),
      topic({ id: 4, title: "零散单帖", card: null, postCount: 1, observationCount: 3 }),
    ]);

    const state = buildStateView(data, "2026-10-19");

    expect(state.date).toBe("2026-10-19");
    expect(state.categories.map((category) => category.name)).toEqual(["AI / LLM", "航天"]);
    expect(state.categories[0]?.topicCount).toBe(2);
    expect(state.categories[0]?.topics.map((item) => item.id)).toEqual([1, 3]);
    expect(state.loose.map((item) => item.id)).toEqual([4]);
    expect(state.stats.looseCount).toBe(1);
    expect(state.stats.categoryCount).toBe(2);
    expect(state.digest).toContain("100 条帖子");
    expect(state.digest).toContain("1 条零散单帖");
  });

  it("sorts categories by the canonical order, not alphabetically", () => {
    const state = buildStateView(
      brief([
        topic({ id: 1, card: card({ category: "航天" }), observationCount: 10 }),
        topic({ id: 2, card: card({ category: "AI / LLM" }), observationCount: 10 }),
      ]),
      "2026-10-19",
    );
    expect(state.categories.map((category) => category.name)).toEqual(["AI / LLM", "航天"]);
  });
});

describe("buildDigestSummary", () => {
  it("handles an empty day", () => {
    const emptyBrief = brief([]);
    emptyBrief.stats.uniquePosts = 0;
    const empty = buildStateView(emptyBrief, "2026-10-19");
    expect(empty.digest).toContain("还没有有效采集数据");
  });

  it("reports counts and hottest topics", () => {
    const state = buildStateView(
      brief([topic({ id: 1, title: "热门话题", card: card(), observationCount: 99 })]),
      "2026-10-19",
    );
    expect(state.digest).toContain("热门话题");
    expect(state.digest).toContain("被推 99 次");
  });
});

describe("buildResearchLinks", () => {
  it("returns deep links that carry the query", () => {
    const links = buildResearchLinks("agent skill");
    expect(links.map((l) => l.label)).toEqual(["ChatGPT", "谷歌", "Perplexity", "Gemini"]);
    expect(links[0]!.url).toBe("https://chatgpt.com/?q=agent%20skill");
    expect(links[1]!.url).toBe("https://www.google.com/search?q=agent%20skill");
    expect(links[2]!.url).toBe("https://www.perplexity.ai/search?q=agent%20skill");
    expect(links[3]!.url).toBe("https://gemini.google.com/app");
  });

  it("returns no links for an empty query", () => {
    expect(buildResearchLinks("   ")).toEqual([]);
  });
});

describe("marks", () => {
  it("applies read/favorite flags from the marks map", () => {
    const state = buildStateView(
      brief([topic({ id: 1 }), topic({ id: 2, slug: "t-2", title: "另一个话题" })]),
      "2026-10-19",
      new Map([[1, { read: true, favorite: true }]]),
    );
    const all = state.categories.flatMap((c) => c.topics);
    const t1 = all.find((t) => t.id === 1)!;
    const t2 = all.find((t) => t.id === 2)!;
    expect(t1.isRead).toBe(true);
    expect(t1.isFavorite).toBe(true);
    expect(t2.isRead).toBe(false);
    expect(t2.isFavorite).toBe(false);
  });

  it("defaults to unread when no marks are given", () => {
    const state = buildStateView(brief([topic({ id: 5 })]), "2026-10-19");
    const t = state.categories.flatMap((c) => c.topics).find((x) => x.id === 5)!;
    expect(t.isRead).toBe(false);
    expect(t.isFavorite).toBe(false);
  });
});
