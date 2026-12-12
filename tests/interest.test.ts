import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadInterestsConfig, saveInterestsConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import { aggregateTopicInterests, classifyPost, DEFAULT_INTERESTS_CONFIG } from "../src/domain/interest.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { classifyAll } from "../src/jobs/classify.js";
import { applyDynamicInterestsFromCard } from "../src/jobs/enrich.js";
import { clusterTopics } from "../src/jobs/cluster.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const makePost = (tweetId: string, text: string): ExtractedPost => ({
  tweetId,
  authorHandle: "tester",
  authorName: "Tester",
  text,
  canonicalUrl: `https://x.com/tester/status/${tweetId}`,
  publishedAt: "2026-12-10T09:00:00.000Z",
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted: false,
  hasImage: false,
  hasVideo: false,
});

describe("interest configuration", () => {
  it("loads config/interests.json with all 14 categories and priority distribution", () => {
    const config = loadInterestsConfig();
    expect(config.version).toBe(1);
    expect(config.categories).toHaveLength(14);
    const byPriority = config.categories.reduce<Record<string, number>>((acc, item) => {
      acc[item.priority] = (acc[item.priority] ?? 0) + 1;
      return acc;
    }, {});
    expect(byPriority).toEqual({ S: 5, A: 8, B: 1 });
  });

  it("falls back to DEFAULT_INTERESTS_CONFIG when file is missing and supports atomic save", () => {
    const dir = mkdtempSync(join(tmpdir(), "x-interests-"));
    tempDirs.push(dir);
    const missingPath = join(dir, "missing.json");
    expect(loadInterestsConfig(missingPath)).toEqual(DEFAULT_INTERESTS_CONFIG);

    const savedPath = join(dir, "interests.json");
    const customized = {
      ...DEFAULT_INTERESTS_CONFIG,
      categories: DEFAULT_INTERESTS_CONFIG.categories.map((cat) =>
        cat.id === "learning" ? { ...cat, enabled: false } : cat,
      ),
    };
    saveInterestsConfig(customized, savedPath);
    const reloaded = loadInterestsConfig(savedPath);
    expect(reloaded.categories.find((c) => c.id === "learning")?.enabled).toBe(false);
  });
});

describe("13 benchmark interest classification samples", () => {
  const config = loadInterestsConfig();

  const samples: Array<{
    name: string;
    text: string;
    urls?: string[];
    expectedCategories: string[];
    expectedTags: string[];
  }> = [
    {
      name: "1. Muse 十三个开源扩展",
      text: "Muse 发布十三个开源 Agent Extensions，包含 memory-curator 和 X Post Reader，项目已开源到 GitHub。",
      expectedCategories: ["ai-agent", "ai-coding", "github-oss"],
      expectedTags: ["Muse", "Agent Extensions", "memory-curator"],
    },
    {
      name: "2. Diagram Design",
      text: "Diagram Design：用 AI 生成专业技术架构绘图与 SVG 矢量图。",
      expectedCategories: ["ai-productivity"],
      expectedTags: ["Diagram Design", "技术架构绘图"],
    },
    {
      name: "3. GordenPPTSkill",
      text: "GordenPPTSkill 开源了中文原生可编辑 AI PPT Skills 模板 https://github.com/example/gorden-ppt",
      expectedCategories: ["github-oss", "ai-productivity"],
      expectedTags: ["GordenPPTSkill", "AI PPT", "github.com"],
    },
    {
      name: "4. Lieflat Less AI Tone",
      text: "Lieflat Less AI Tone 开源项目：一键优化提示词，实现 AI 写作优化、去 AI 味。",
      expectedCategories: ["github-oss", "ai-productivity"],
      expectedTags: ["Lieflat", "Less AI Tone", "AI 写作优化"],
    },
    {
      name: "5. Magpie",
      text: "Magpie 是一款本地 LLM 模型代理工具，支持多模型路由与自动 Fallback。",
      expectedCategories: ["llm-inference"],
      expectedTags: ["Magpie", "Fallback", "模型代理"],
    },
    {
      name: "6. Alma / herdr",
      text: "Alma 与 herdr 组合支持多模型协同和远程控制 AI 编程会话。",
      expectedCategories: ["ai-coding"],
      expectedTags: ["Alma", "herdr", "远程控制"],
    },
    {
      name: "7. Agent Reach",
      text: "Agent Reach 帮 AI Agent 扩展信息采集和联网抓取能力。",
      expectedCategories: ["ai-agent", "scraping"],
      expectedTags: ["Agent Reach", "信息采集"],
    },
    {
      name: "8. Scrapling",
      text: "Scrapling 是一个高性能开源网页抓取与爬虫库，GitHub 上非常火。",
      expectedCategories: ["scraping", "github-oss"],
      expectedTags: ["Scrapling", "网页抓取"],
    },
    {
      name: "9. iPadn",
      text: "iPadn 支持全球 App Store 订阅比价、历史 IPA 版本下载与 TestFlight 管理。",
      expectedCategories: ["mac-ios"],
      expectedTags: ["iPadn", "IPA", "App Store"],
    },
    {
      name: "10. ChatGPT Dots 独立邮箱",
      text: "ChatGPT Dots 上线独立邮箱功能，支持自动分派邮件自动化与任务调度。",
      expectedCategories: ["openai", "ai-agent"],
      expectedTags: ["ChatGPT", "Dots", "邮件自动化"],
    },
    {
      name: "11. Liquid Glass 组件库",
      text: "分享一个高还原度的 Liquid Glass 前端组件库，适合现代 UI 开发。",
      expectedCategories: ["software-dev"],
      expectedTags: ["Liquid Glass", "前端组件", "UI"],
    },
    {
      name: "12. WorkBuddy",
      text: "WorkBuddy 这款 AI Coding 编程助手最近放出了免费额度活动。",
      expectedCategories: ["ai-coding", "free-deals"],
      expectedTags: ["WorkBuddy", "免费额度"],
    },
    {
      name: "13. CloudCone",
      text: "CloudCone 黑五促销：洛杉矶节点 VPS 优惠套餐补货。",
      expectedCategories: ["infra-network", "free-deals"],
      expectedTags: ["CloudCone", "VPS 优惠"],
    },
  ];

  for (const sample of samples) {
    it(`classifies ${sample.name}`, () => {
      const res = classifyPost({ text: sample.text, urls: sample.urls }, config);
      const matchedIds = res.matches.map((m) => m.categoryId);
      for (const expectedId of sample.expectedCategories) {
        expect(matchedIds, `missing category ${expectedId}`).toContain(expectedId);
      }
      for (const expectedTag of sample.expectedTags) {
        expect(res.tags, `missing tag ${expectedTag}`).toContain(expectedTag);
      }
    });
  }

  it("supports multi-category hits and avoids false positives on prose words like go/submit", () => {
    const multi = classifyPost(
      { text: "OpenAI Codex 开源了新的 Agent Skills 仓库 https://github.com/openai/skills" },
      config,
    );
    expect(multi.matches.map((m) => m.categoryId)).toEqual(
      expect.arrayContaining(["openai", "github-oss", "ai-agent"]),
    );
    expect(multi.highestPriority).toBe("S");

    const noise = classifyPost(
      { text: "Let's go grab lunch and submit the report before heading home." },
      config,
    );
    expect(noise.matches).toHaveLength(0);
    expect(noise.highestPriority).toBe("C");

    const golang = classifyPost(
      { text: "Using Go 1.24 with Redis for high-concurrency backend services." },
      config,
    );
    expect(golang.matches.map((m) => m.categoryId)).toContain("software-dev");
    expect(golang.tags).toContain("Go");
  });
});

describe("SQLite interest persistence, classifyAll, merge and split sync", () => {
  it("preserves unmatched posts and syncs topic_interests across classifyAll, merge, and split", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const config = loadInterestsConfig();
    const now = new Date("2026-12-10T10:00:00.000Z");

    const runId = repo.createRun(now.toISOString());
    const posts: ExtractedPost[] = [
      makePost("p1", "Muse 发布十三个开源 Agent Extensions https://github.com/example/muse"),
      makePost("p2", "Muse 的 memory-curator 扩展支持长期记忆治理"),
      makePost("p3", "今天上海天气真不错，出门散步喝咖啡。"),
      makePost("p4", "GordenPPTSkill 开源原生中文 AI PPT 模板"),
    ];
    posts.forEach((p, idx) => repo.recordPost(runId, p, 0, idx + 1, now.toISOString()));
    repo.finishRun(runId, "completed", "target_reached", 1);
    clusterTopics(repo, runId, posts, now);

    const report = classifyAll(repo, config, now);
    expect(report.totalPosts).toBe(4);
    expect(report.matchedPosts).toBe(3);
    expect(report.unmatchedPosts).toBe(1);
    // Unmatched post must remain intact in posts table.
    expect(repo.getPost("p3")?.text).toContain("咖啡");
    expect(repo.getPostInterests("p3")).toHaveLength(0);

    const p1TopicId = repo.getTopicIdForPost("p1")!;
    const p2TopicId = repo.getTopicIdForPost("p2")!;
    expect(p1TopicId).toBe(p2TopicId);

    const topicInterests = repo.getTopicInterests(p1TopicId);
    expect(topicInterests.length).toBeGreaterThan(0);
    expect(topicInterests[0]?.is_primary).toBe(1);

    // Split p2 out into a new topic and verify both topics refresh topic_interests.
    const splitRes = repo.splitTopic(p1TopicId, ["p2"], now);
    expect(splitRes.moved).toBe(1);
    expect(repo.getTopicInterests(splitRes.newTopicId).length).toBeGreaterThan(0);

    // Merge split topic back and verify target retains aggregated interests.
    const merged = repo.mergeTopics(p1TopicId, [splitRes.newTopicId], now);
    expect(merged).toBe(1);
    expect(repo.getTopicInterests(p1TopicId).length).toBeGreaterThan(0);

    db.close();
  });

  it("filters incidental mentions from secondary categories and prioritizes majority category", () => {
    const config = loadInterestsConfig();
    const postMatches = [
      classifyPost({ text: "DeepSeek V4.1 Flash 1017 released on DeepSeek API" }, config).matches,
      classifyPost({ text: "DeepSeek V4.1 benchmark results and token pricing" }, config).matches,
      classifyPost({ text: "Testing DeepSeek V4.1 via Ollama Cloud" }, config).matches,
      classifyPost({ text: "DeepSeek 1017 latency drops significantly in coding benchmarks" }, config).matches,
      classifyPost({ text: "DeepSeek 1017 compared with Gemini in one side test" }, config).matches,
    ];

    const aggregated = aggregateTopicInterests(postMatches);
    expect(aggregated.length).toBe(1);
    expect(aggregated[0]?.categoryId).toBe("llm-inference");
    expect(aggregated[0]?.isPrimary).toBe(true);
    expect(aggregated[0]?.matchedTags[0]).toBe("DeepSeek");
  });

  it("dynamically expands categories and keywords into isolated interests config from LLM card", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-11T12:00:00.000Z");
    const dir = mkdtempSync(join(tmpdir(), "x-dyn-interests-"));
    tempDirs.push(dir);
    const interestsPath = join(dir, "interests.json");
    const config = loadInterestsConfig();
    saveInterestsConfig(config, interestsPath);

    const runId = repo.createRun(now.toISOString());
    const posts = [makePost("dyn1", "A brand new AI RedTeam framework just launched")];
    repo.recordPost(runId, posts[0]!, 0, 1, now.toISOString());
    repo.finishRun(runId, "completed", "target_reached", 1);
    clusterTopics(repo, runId, posts, now);
    const topicId = repo.getTopicIdForPost("dyn1")!;

    applyDynamicInterestsFromCard(
      repo,
      config,
      topicId,
      {
        whatItIs: "开源 AI 安全红队评测框架",
        whyItMatters: "",
        keyFacts: [],
        openQuestions: [],
        category: "AI / LLM",
        confidence: "medium",
        suggestedCategories: ["AI 安全与红队"],
        suggestedTags: ["RedTeamKit", "PromptGuard"],
      },
      now,
      { persist: true, interestsPath },
    );

    const reloaded = loadInterestsConfig(interestsPath);
    const addedCat = reloaded.categories.find((c) => c.name === "AI 安全与红队");
    expect(addedCat).toBeDefined();
    expect(addedCat?.keywords).toEqual(expect.arrayContaining(["RedTeamKit", "PromptGuard"]));
    expect(repo.getTopicInterests(topicId).some((row) => row.category_id === addedCat?.id)).toBe(true);

    db.close();
  });
});
