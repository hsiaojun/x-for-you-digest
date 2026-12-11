import { describe, expect, it } from "vitest";
import type { AppConfig } from "../src/config.js";
import { loadInterestsConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import { detectEventFacet, facetsConflict, normalizeExternalUrl } from "../src/domain/entity.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { classifyPostsBatch } from "../src/jobs/classify.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { enrichTopics } from "../src/jobs/enrich.js";

const post = (
  tweetId: string,
  text: string,
  authorHandle = "author",
  externalLinks: string[] = [],
): ExtractedPost => ({
  tweetId,
  authorHandle,
  authorName: authorHandle,
  text,
  canonicalUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
  publishedAt: "2026-12-10T09:00:00.000Z",
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted: false,
  hasImage: false,
  hasVideo: false,
  externalLinks,
});

function runBatch(repo: Repository, batch: ExtractedPost[], now: Date) {
  const runId = repo.createRun(now.toISOString());
  for (const [idx, item] of batch.entries()) {
    repo.recordPost(runId, item, 0, idx + 1, now.toISOString());
  }
  const cluster = clusterTopics(repo, runId, batch, now);
  repo.finishRun(runId, "completed", "target_reached", 1);
  return { runId, cluster };
}

describe("URL normalization and event facet detection", () => {
  it("normalizes GitHub repository URLs and strips tracking params", () => {
    const a = normalizeExternalUrl("https://www.github.com/Acme/SuperTool/releases/tag/v1.0?utm_source=x#top");
    expect(a).toMatchObject({
      kind: "github_repo",
      repoKey: "github:acme/supertool",
      normalizedUrl: "https://github.com/acme/supertool",
      projectName: "SuperTool",
    });

    const b = normalizeExternalUrl("https://github.com/acme/supertool/issues/42?ref=feed");
    expect(b?.normalizedUrl).toBe(a?.normalizedUrl);
    expect(normalizeExternalUrl("https://x.com/user/status/123")).toBeNull();
    expect(normalizeExternalUrl("https://openai.com/index/codex?utm_medium=social")?.kind).toBe("official_doc");
  });

  it("detects event facets and guards conflicting release vs major_update vs security", () => {
    expect(detectEventFacet("OpenAI 发布了安全漏洞预警 CVE-2026-1234")).toBe("security");
    expect(detectEventFacet("重大架构重构升级，v2.0 breaking change")).toBe("major_update");
    expect(detectEventFacet("Just open-sourced our new CLI tool")).toBe("release");
    expect(detectEventFacet("实测上手教程与配置指南")).toBe("tutorial");

    expect(facetsConflict("security", "release")).toBe(true);
    expect(facetsConflict("release", "major_update")).toBe(true);
    expect(facetsConflict("release", "tutorial")).toBe(false);
  });
});

describe("V2.0 entity & project-aware clustering regressions", () => {
  it("clusters Muse 3-post extension ecosystem story into one topic", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");

    runBatch(
      repo,
      [
        post("m1", "Muse 发布十三个开源能力扩展，包含记忆管理和信息读取。", "alice"),
        post("m2", "Muse 的 memory-curator 扩展可以管理 Agent 长期记忆。", "bob"),
        post("m3", "体验 Muse 新推出的 X Post Reader 扩展，非常顺手。", "carol"),
      ],
      now,
    );

    expect(repo.listTopics()).toHaveLength(1);
    const topicId = repo.getTopicIdForPost("m1")!;
    expect(repo.getTopicIdForPost("m2")).toBe(topicId);
    expect(repo.getTopicIdForPost("m3")).toBe(topicId);
    expect(repo.getTopicEntities(topicId).some((e) => e.entity === "muse")).toBe(true);
    db.close();
  });

  it("clusters GordenPPTSkill release and hands-on review posts into one topic", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");

    runBatch(
      repo,
      [
        post("g1", "GordenPPTSkill 开源中文 PPT 模板。", "alice"),
        post("g2", "实测 GordenPPTSkill 生成原生可编辑 PPT。", "bob"),
      ],
      now,
    );

    expect(repo.listTopics()).toHaveLength(1);
    expect(repo.getTopicIdForPost("g1")).toBe(repo.getTopicIdForPost("g2"));
    db.close();
  });

  it("merges cross-language posts sharing the same GitHub repository URL and links a project", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");

    runBatch(
      repo,
      [
        post("r1", "推荐一个超好用的本地工具", "alice", ["https://github.com/acme/nebula-cli?utm_source=x"]),
        post("r2", "Just tested this neat utility today", "bob", ["https://github.com/Acme/nebula-cli/releases"]),
      ],
      now,
    );

    expect(repo.listTopics()).toHaveLength(1);
    const topicId = repo.getTopicIdForPost("r1")!;
    expect(repo.getTopicIdForPost("r2")).toBe(topicId);

    const projects = repo.getTopicProjects(topicId);
    expect(projects).toHaveLength(1);
    expect(projects[0]?.project_key).toBe("github:acme/nebula-cli");
    db.close();
  });

  it("keeps different versions (v1.0 vs v2.0) and security alerts of the same GitHub repo as separate topics linked to one project", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");

    runBatch(
      repo,
      [
        post("v1", "Acme Toolkit v1.0 首次开源发布", "alice", ["https://github.com/acme/toolkit"]),
        post("v2", "Acme Toolkit v2.0 重大架构重构升级发布", "bob", ["https://github.com/acme/toolkit"]),
        post("sec", "紧急安全漏洞预警：Acme Toolkit 发现高危 RCE 漏洞 CVE-2026-9999", "carol", [
          "https://github.com/acme/toolkit/security/advisories/GHSA-1",
        ]),
      ],
      now,
    );

    const t1 = repo.getTopicIdForPost("v1")!;
    const t2 = repo.getTopicIdForPost("v2")!;
    const t3 = repo.getTopicIdForPost("sec")!;
    expect(new Set([t1, t2, t3]).size).toBe(3);

    const project = repo.getProjectByKey("github:acme/toolkit");
    expect(project).not.toBeNull();
    const linkedTopics = repo.getProjectTopics(project!.id);
    expect(linkedTopics.map((t) => t.id).sort()).toEqual([t1, t2, t3].sort());
    db.close();
  });

  it("never merges unrelated stories that only share a broad platform term like ChatGPT or OpenAI", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");

    runBatch(
      repo,
      [
        post("c1", "ChatGPT 推出 Dots 独立邮箱系统处理日常邮件"),
        post("c2", "ChatGPT 上线多语种实时语音会议同传模式"),
      ],
      now,
    );

    expect(repo.listTopics()).toHaveLength(2);
    expect(repo.getTopicIdForPost("c1")).not.toBe(repo.getTopicIdForPost("c2"));
    db.close();
  });

  it("prioritizes S-tier interest topics during enrichTopics when limit is constrained", async () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const now = new Date("2026-12-10T10:00:00.000Z");
    const interests = loadInterestsConfig();

    const lowBatch = [
      post("low1", "星舰第五次试飞助推器回收画面太震撼了", "alice"),
      post("low2", "星舰第五次试飞回收现场高清摄影", "bob"),
    ];
    const highBatch = [
      post("hi1", "OpenAI Codex 新增 Agent Skills 与多智能体支持", "carol"),
      post("hi2", "OpenAI Codex Skills 实测体验分享", "dave"),
    ];
    const r1 = runBatch(repo, lowBatch, now);
    const r2 = runBatch(repo, highBatch, now);
    classifyPostsBatch(repo, [...lowBatch, ...highBatch], interests, [...r1.cluster.topicIds, ...r2.cluster.topicIds], now);

    const highTopicId = repo.getTopicIdForPost("hi1")!;
    const card = {
      whatItIs: "OpenAI Codex Skills 能力更新",
      whyItMatters: "提升智能体开发效率",
      keyFacts: ["支持 Skills"],
      openQuestions: [],
      category: "AI / LLM",
      confidence: "high",
    };
    const cfg: AppConfig = {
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
      databasePath: ":memory:",
      browserProfilePath: "data/browser-profile",
      llm: {
        provider: "auto",
        model: "test-model",
        timeoutMs: 20_000,
        cliHarnesses: [
          {
            name: "fake",
            enabled: true,
            command: process.execPath,
            args: ["-e", `process.stdout.write(${JSON.stringify(JSON.stringify(card))})`],
          },
        ],
        http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
      },
    };

    const report = await enrichTopics(repo, cfg, { limit: 1, minPosts: 2, now });
    expect(report.updated).toBe(1);
    expect(report.outcomes[0]?.topicId).toBe(highTopicId);
    db.close();
  }, 30_000);
});
