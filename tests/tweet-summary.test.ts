import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { LlmProvider } from "../src/llm/provider.js";
import type { ReadRepliesResult } from "../src/browser/tweet-replies.js";
import { analyzeTweetComments, buildCommentsPrompt } from "../src/jobs/tweet-summary.js";

// 全部使用临时文件数据库 + 注入的假读取器/假后端：不打开浏览器，不访问网络。

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "x-tweet-summary-"));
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
    scrollViewportRatio: 0.82,
    waitAfterScrollMs: 0,
    headless: true,
    excludePromotedFromDigest: true,
    databasePath,
    browserProfilePath: "data/browser-profile",
  } as AppConfig;
}

function seedPost(databasePath: string): void {
  const db = openDatabase(databasePath);
  try {
    const repo = new Repository(db);
    const post: ExtractedPost = {
      tweetId: "1001",
      authorHandle: "alice",
      authorName: "Alice",
      text: "OpenAI 发布了新模型。",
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
  } finally {
    db.close();
  }
}

const replies: ReadRepliesResult = {
  ok: true,
  stopReason: null,
  replies: [
    {
      tweetId: "2002",
      authorHandle: "bob",
      authorName: "Bob",
      text: "同意，参数提升明显。",
      canonicalUrl: "https://x.com/bob/status/2002",
      publishedAt: null,
    },
  ],
  note: null,
};

function stubProvider(text: string): LlmProvider {
  return {
    name: "stub",
    available: async () => true,
    complete: async () => ({ ok: true, text, provider: "stub", model: "stub-model" }),
  };
}

describe("buildCommentsPrompt", () => {
  it("includes the focal post and numbered replies", () => {
    const prompt = buildCommentsPrompt("模板", { author: "@alice", text: "原帖" }, replies.replies);
    expect(prompt).toContain("@alice");
    expect(prompt).toContain("1. @bob: 同意，参数提升明显。");
  });
});

describe("analyzeTweetComments", () => {
  it("degrades to raw replies when no LLM backend is available", async () => {
    const databasePath = makeDbPath();
    seedPost(databasePath);
    const result = await analyzeTweetComments(config(databasePath), "1001", {
      now: NOW,
      readReplies: async () => replies,
      resolveProviderImpl: async () => ({ provider: null, reason: "没有可用后端" }),
    });
    expect(result.ok).toBe(true);
    expect(result.summary).toBeNull();
    expect(result.replies).toHaveLength(1);
    expect(result.error).toContain("没有可用的 LLM 后端");
  });

  it("summarizes, caches, and returns the cache on the second call", async () => {
    const databasePath = makeDbPath();
    seedPost(databasePath);
    const readReplies = vi.fn(async () => replies);
    const summaryText = "主要观点：大家在讨论新模型。\n争议点：无\n值得一读：@bob 提到参数提升。";

    const first = await analyzeTweetComments(config(databasePath), "1001", {
      now: NOW,
      readReplies,
      resolveProviderImpl: async () => ({ provider: stubProvider(summaryText), reason: "stub" }),
    });
    expect(first.ok).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.summary).toContain("主要观点");
    expect(readReplies).toHaveBeenCalledTimes(1);

    const second = await analyzeTweetComments(config(databasePath), "1001", {
      now: NOW,
      readReplies,
      resolveProviderImpl: async () => ({ provider: stubProvider("不该被调用"), reason: "stub" }),
    });
    expect(second.cached).toBe(true);
    expect(second.summary).toBe(summaryText);
    expect(readReplies).toHaveBeenCalledTimes(1);

    const db = openDatabase(databasePath);
    try {
      const row = new Repository(db).getTweetSummary("1001");
      expect(row?.summary).toBe(summaryText);
      expect(row?.reply_count).toBe(1);
      expect(row?.model).toBe("stub-model");
    } finally {
      db.close();
    }
  });

  it("reports a stop reason when the page requires login", async () => {
    const databasePath = makeDbPath();
    seedPost(databasePath);
    const result = await analyzeTweetComments(config(databasePath), "1001", {
      now: NOW,
      readReplies: async () => ({ ok: false, stopReason: "login_required", replies: [], note: "需要登录" }),
      resolveProviderImpl: async () => ({ provider: stubProvider("x"), reason: "stub" }),
    });
    expect(result.ok).toBe(false);
    expect(result.stopReason).toBe("login_required");
    expect(result.error).toBe("需要登录");
  });

  it("fails cleanly for an unknown tweet id", async () => {
    const databasePath = makeDbPath();
    seedPost(databasePath);
    const result = await analyzeTweetComments(config(databasePath), "9999", {
      now: NOW,
      readReplies: async () => replies,
      resolveProviderImpl: async () => ({ provider: stubProvider("x"), reason: "stub" }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("找不到这条帖子");
  });
});
