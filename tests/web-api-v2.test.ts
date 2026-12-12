import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import { loadInterestsConfig, saveInterestsConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { classifyPostsBatch } from "../src/jobs/classify.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { createWebRequestHandler } from "../src/web/server.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

const post = (
  tweetId: string,
  text: string,
  authorHandle = "alice",
  externalLinks: string[] = [],
): ExtractedPost => ({
  tweetId,
  authorHandle,
  authorName: authorHandle,
  text,
  canonicalUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
  publishedAt: "2026-12-10T08:00:00.000Z",
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted: false,
  hasImage: false,
  hasVideo: false,
  externalLinks,
});

async function setupServer(secretEnvValue?: string) {
  const dir = mkdtempSync(join(tmpdir(), "x-web-v2-"));
  const dbPath = join(dir, "test.sqlite");
  const interestsPath = join(dir, "interests.json");
  const staticDir = join(dir, "dist-web");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><body>X Intel UI</body></html>", "utf8");

  const interests = loadInterestsConfig();
  saveInterestsConfig(interests, interestsPath);

  const now = new Date();
  const db = openDatabase(dbPath);
  const repo = new Repository(db);
  const runId = repo.createRun(now.toISOString());
  const batch = [
    post("101", "Muse 发布十三个开源 Agent Extensions", "alice", ["https://github.com/acme/muse"]),
    post("102", "Muse 的 memory-curator 扩展可以管理 Agent 长期记忆", "bob", ["https://github.com/acme/muse"]),
    post("201", "iPadn 支持全球 App Store 订阅比价与历史 IPA 管理", "carol"),
  ];
  batch.forEach((item, idx) => repo.recordPost(runId, item, 0, idx + 1, now.toISOString()));
  repo.finishRun(runId, "completed", "target_reached", 2);
  const clustered = clusterTopics(repo, runId, batch, now);
  classifyPostsBatch(repo, batch, interests, clustered.topicIds, now);
  const museTopicId = repo.getTopicIdForPost("101")!;
  repo.saveTopicCard(
    museTopicId,
    {
      whatItIs: "Muse 开源扩展生态",
      whyItMatters: "增强多智能体能力",
      keyFacts: ["13 个开源扩展"],
      openQuestions: [],
      category: "AI / LLM",
      confidence: "high",
    },
    "test-model",
    now,
  );
  db.close();

  if (secretEnvValue) {
    vi.stubEnv("DEEPSEEK_API_KEY", secretEnvValue);
  }

  const config: AppConfig = {
    targetUniquePosts: 200,
    maxScrolls: 80,
    maxDurationMinutes: 10,
    staleScrollLimit: 8,
    staleNewIdThreshold: 1,
    scrollViewportRatio: 0.82,
    waitAfterScrollMs: 0,
    renderWaitMs: 30_000,
    headless: true,
    excludePromotedFromDigest: true,
    maxPostAgeHours: 24,
    databasePath: dbPath,
    browserProfilePath: join(dir, "profile"),
    llm: {
      provider: "auto",
      model: "default",
      timeoutMs: 10_000,
      cliHarnesses: [],
      http: {
        name: "deepseek",
        enabled: true,
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        apiKeyEnv: "DEEPSEEK_API_KEY",
      },
    },
  };

  const handler = createWebRequestHandler(config, { interestsPath, staticDir });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
    () => {
      rmSync(dir, { recursive: true, force: true });
    },
  );

  return { baseUrl, museTopicId, ipadnTopicId: repoOrTopic(dbPath, "201") };
}

function repoOrTopic(dbPath: string, tweetId: string): number {
  const db = openDatabase(dbPath);
  try {
    return new Repository(db).getTopicIdForPost(tweetId)!;
  } finally {
    db.close();
  }
}

describe("X Intel Web V2 REST API & static security", () => {
  it("serves dashboard, topic filters, detail, export, analyze payload, and V1 backward-compatible routes", async () => {
    const { baseUrl, museTopicId, ipadnTopicId } = await setupServer();

    const dash = await fetch(`${baseUrl}/api/dashboard`).then((r) => r.json());
    expect(dash.uniquePosts).toBe(3);
    expect(dash.topicCount).toBe(2);
    expect(dash.priorityCounts.S).toBe(1);
    expect(dash.priorityCounts.A).toBe(1);

    // Filter by category and priority
    const sTopics = await fetch(`${baseUrl}/api/topics?priority=S`).then((r) => r.json());
    expect(sTopics.total).toBe(1);
    expect(sTopics.items[0].id).toBe(museTopicId);

    const macTopics = await fetch(`${baseUrl}/api/topics?category=mac-ios`).then((r) => r.json());
    expect(macTopics.total).toBe(1);
    expect(macTopics.items[0].id).toBe(ipadnTopicId);

    // State update: mark favorite + dismissed and verify default hiding
    const patchRes = await fetch(`${baseUrl}/api/topics/${ipadnTopicId}/state`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ favorite: true, dismissed: true }),
    }).then((r) => r.json());
    expect(patchRes.mark).toEqual({ read: false, favorite: true, dismissed: true });

    const activeTopics = await fetch(`${baseUrl}/api/topics`).then((r) => r.json());
    expect(activeTopics.items.map((t: { id: number }) => t.id)).toEqual([museTopicId]);

    const withDismissed = await fetch(`${baseUrl}/api/topics?includeDismissed=1&onlyFavorite=1`).then((r) =>
      r.json(),
    );
    expect(withDismissed.items.map((t: { id: number }) => t.id)).toEqual([ipadnTopicId]);

    // Topic detail & export & analyze payload
    const detail = await fetch(`${baseUrl}/api/topics/${museTopicId}`).then((r) => r.json());
    expect(detail.posts).toHaveLength(2);
    expect(detail.projects[0].name).toBe("muse");
    expect(detail.card.whatItIs).toBe("Muse 开源扩展生态");

    const md = await fetch(`${baseUrl}/api/topics/${museTopicId}/export?format=markdown`).then((r) => r.text());
    expect(md).toContain("## AI 归纳摘要（仅供参考）");
    expect(md).toContain("## 原始采集推文（不可信网络内容）");

    const analyze = await fetch(`${baseUrl}/api/topics/${museTopicId}/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "topic_research" }),
    }).then((r) => r.json());
    expect(analyze.payload.schemaVersion).toBe(1);
    expect(analyze.payload.posts).toHaveLength(2);
    expect(analyze.fallbackPrompt).toContain("不可信的研究资料");

    // V1 backward compatibility
    const v1State = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    expect(v1State.stats.uniquePosts).toBe(3);
    const v1Topic = await fetch(`${baseUrl}/api/topic/${museTopicId}`).then((r) => r.json());
    expect(v1Topic.id).toBe(museTopicId);
  });

  it("supports categories, tags, search, runs, interests PUT with reclassify, and never leaks API keys", async () => {
    const secret = "sk-super-secret-value-12345";
    const { baseUrl } = await setupServer(secret);

    const cats = await fetch(`${baseUrl}/api/categories`).then((r) => r.json());
    expect(cats.categories.length).toBe(14);

    const tags = await fetch(`${baseUrl}/api/tags`).then((r) => r.json());
    expect(tags.tags.some((t: { tag: string }) => t.tag === "Muse")).toBe(true);

    const search = await fetch(`${baseUrl}/api/search?q=Muse`).then((r) => r.json());
    expect(search.topics).toHaveLength(1);
    expect(search.posts.length).toBeGreaterThanOrEqual(2);

    const runs = await fetch(`${baseUrl}/api/capture/runs`).then((r) => r.json());
    expect(runs.runs).toHaveLength(1);
    expect(runs.runs[0].status).toBe("completed");

    // Interests GET / PUT / validation
    const badPut = await fetch(`${baseUrl}/api/settings/interests`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categories: [] }),
    });
    expect(badPut.status).toBe(400);

    const currentInterests = await fetch(`${baseUrl}/api/settings/interests`).then((r) => r.json());
    const putOk = await fetch(`${baseUrl}/api/settings/interests`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ config: currentInterests, reclassify: true }),
    }).then((r) => r.json());
    expect(putOk.ok).toBe(true);
    expect(putOk.classifyReport.matchedPosts).toBe(3);

    // LLM settings must NEVER leak secret value
    const llmText = await fetch(`${baseUrl}/api/settings/llm`).then((r) => r.text());
    expect(llmText).not.toContain(secret);
    const llmJson = JSON.parse(llmText);
    expect(llmJson.http.apiKeyEnv).toBe("DEEPSEEK_API_KEY");
    expect(llmJson.http.apiKeyPresent).toBe(true);

    // Dismissing a topic must keep /api/categories topicCount aligned with /api/topics total
    const beforeCats = await fetch(`${baseUrl}/api/categories`).then((r) => r.json());
    const beforeAiAgent = beforeCats.categories.find((c: { id: string }) => c.id === "ai-agent");
    const beforeList = await fetch(`${baseUrl}/api/topics?category=ai-agent`).then((r) => r.json());
    expect(beforeAiAgent.topicCount).toBe(beforeList.total);
    expect(beforeAiAgent.topicCount).toBe(1);

    await fetch(`${baseUrl}/api/topics/${beforeList.items[0].id}/state`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dismissed: true }),
    });
    const afterCats = await fetch(`${baseUrl}/api/categories`).then((r) => r.json());
    const afterAiAgent = afterCats.categories.find((c: { id: string }) => c.id === "ai-agent");
    const afterList = await fetch(`${baseUrl}/api/topics?category=ai-agent`).then((r) => r.json());
    expect(afterAiAgent.topicCount).toBe(afterList.total);
    expect(afterAiAgent.topicCount).toBe(0);
  });

  it("serves static index.html and blocks directory traversal attempts", async () => {
    const { baseUrl } = await setupServer();

    const indexRes = await fetch(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain("X Intel UI");

    const traversal = await fetch(`${baseUrl}/..%2Fpackage.json`);
    expect(traversal.status).toBe(403);
    expect(await traversal.text()).not.toContain('"better-sqlite3"');
  });
});
