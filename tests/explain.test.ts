import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { LlmProvider } from "../src/llm/provider.js";
import {
  askAboutTopic,
  buildExplainPrompt,
  buildTopicAnswerPrompt,
  explainTerm,
  normalizeTermKey,
} from "../src/jobs/explain.js";

// 全部使用临时文件数据库 + 注入的假后端：不访问网络，不调用真实模型。

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "x-explain-"));
  tempDirs.push(dir);
  return join(dir, "x.sqlite");
}

const NOW = new Date("2026-10-19T10:00:00.000Z");

function config(databasePath: string): AppConfig {
  return {
    targetUniquePosts: 200,
    maxScrolls: 80,
    maxDurationMinutes: 10,
    staleScrollLimit: 8,
    staleNewIdThreshold: 1,
    scrollViewportRatio: 0.82,
    waitAfterScrollMs: 0,
    headless: true,
    excludePromotedFromDigest: true,
    databasePath,
    browserProfilePath: "data/browser-profile",
  } as AppConfig;
}

function stubProvider(text: string): LlmProvider {
  return {
    name: "stub",
    available: async () => true,
    complete: async () => ({ ok: true, text, provider: "stub", model: "stub-model" }),
  };
}

/** 建一个带一条帖子的话题，供「主题追问」使用。 */
function seedTopic(databasePath: string): number {
  const db = openDatabase(databasePath);
  try {
    const repo = new Repository(db);
    const post: ExtractedPost = {
      tweetId: "1001",
      authorHandle: "alice",
      authorName: "Alice",
      text: "OpenAI 发布了新模型，上下文提升到 1M tokens。",
      canonicalUrl: "https://x.com/alice/status/1001",
      publishedAt: null,
      isReply: false,
      isRepost: false,
      isQuote: false,
      isPromoted: false,
      hasImage: false,
      hasVideo: false,
    };
    const runId = repo.createRun(NOW.toISOString());
    repo.recordPost(runId, post, 0, 1, NOW.toISOString());
    const topicId = repo.createTopic({
      slug: "ai-gpt",
      title: "GPT 新模型",
      anchors: new Map([["gpt", { term: "gpt", weight: 1, kind: "latin" }]]),
      now: NOW,
    });
    repo.assignPostToTopic("1001", topicId, "anchor", 1, NOW);
    return topicId;
  } finally {
    db.close();
  }
}

describe("normalizeTermKey", () => {
  it("collapses whitespace, lowercases and truncates", () => {
    expect(normalizeTermKey("  Agent   Skill ")).toBe("agent skill");
    expect(normalizeTermKey("x".repeat(200)).length).toBe(60);
  });
});

describe("buildExplainPrompt", () => {
  it("wraps the term and context in delimiters and quarantines them as data", () => {
    const prompt = buildExplainPrompt("模板", "Agent Skill", "这段话提到了 Agent Skill。");
    expect(prompt).toContain("<术语>Agent Skill</术语>");
    expect(prompt).toContain("<上下文>这段话提到了 Agent Skill。</上下文>");
    expect(prompt).toContain("只输出通俗解释正文");
  });

  it("marks missing context explicitly", () => {
    expect(buildExplainPrompt("模板", "Grok", null)).toContain("<上下文>（无）</上下文>");
  });
});

describe("explainTerm", () => {
  it("reports a clear error when no LLM backend is available", async () => {
    const databasePath = makeDbPath();
    const result = await explainTerm(config(databasePath), "Agent Skill", {
      now: NOW,
      resolveProviderImpl: async () => ({ provider: null, reason: "没有配置" }),
    });
    expect(result.ok).toBe(false);
    expect(result.cached).toBe(false);
    expect(result.error).toContain("没有可用的 LLM 后端");
  });

  it("explains and caches, returning the cache on the second call", async () => {
    const databasePath = makeDbPath();
    const first = await explainTerm(config(databasePath), "Agent  Skill", {
      now: NOW,
      resolveProviderImpl: async () => ({ provider: stubProvider("这是一种让模型调用工具的能力。"), reason: "stub" }),
    });
    expect(first.ok).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.explanation).toContain("让模型调用工具");

    const complete = vi.fn(async () => ({ ok: true, text: "不该被调用", provider: "stub", model: "stub-model" }));
    const second = await explainTerm(config(databasePath), "agent skill", {
      now: NOW,
      resolveProviderImpl: async () => ({ provider: { name: "stub", available: async () => true, complete }, reason: "stub" }),
    });
    expect(second.cached).toBe(true);
    expect(second.explanation).toBe("这是一种让模型调用工具的能力。");
    expect(complete).not.toHaveBeenCalled();

    const db = openDatabase(databasePath);
    try {
      const row = new Repository(db).getConceptNote("agent skill");
      expect(row?.explanation).toBe("这是一种让模型调用工具的能力。");
      expect(row?.model).toBe("stub-model");
    } finally {
      db.close();
    }
  });

  it("rejects an empty term without calling a backend", async () => {
    const databasePath = makeDbPath();
    const result = await explainTerm(config(databasePath), "   ", { now: NOW });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("请先选中");
  });
});

describe("buildTopicAnswerPrompt", () => {
  it("numbers posts and includes the question", () => {
    const prompt = buildTopicAnswerPrompt("模板", "GPT 新模型", [{ author: "@alice", text: "参数提升明显" }], "大家在吵什么？");
    expect(prompt).toContain("<话题>GPT 新模型</话题>");
    expect(prompt).toContain("1. @alice: 参数提升明显");
    expect(prompt).toContain("<问题>大家在吵什么？</问题>");
  });
});

describe("askAboutTopic", () => {
  it("fails cleanly for an unknown topic", async () => {
    const databasePath = makeDbPath();
    const result = await askAboutTopic(config(databasePath), 999, "这是什么？", { now: NOW });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("话题不存在");
  });

  it("reports a clear error when no backend is available", async () => {
    const databasePath = makeDbPath();
    const topicId = seedTopic(databasePath);
    const result = await askAboutTopic(config(databasePath), topicId, "这是什么？", {
      now: NOW,
      resolveProviderImpl: async () => ({ provider: null, reason: "没有配置" }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("没有可用的 LLM 后端");
  });

  it("answers with the topic posts as context", async () => {
    const databasePath = makeDbPath();
    const topicId = seedTopic(databasePath);
    const result = await askAboutTopic(config(databasePath), topicId, "重点是什么？", {
      now: NOW,
      resolveProviderImpl: async () => ({ provider: stubProvider("重点是新模型上下文更大。"), reason: "stub" }),
    });
    expect(result.ok).toBe(true);
    expect(result.answer).toContain("上下文更大");
    expect(result.model).toBe("stub-model");
  });
});
