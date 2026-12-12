import { describe, expect, it } from "vitest";
import {
  buildSingleTweetResearchPrompt,
  buildTopicExportMarkdown,
  buildTopicPayload,
  buildTopicResearchPrompt,
  MAX_POST_CONTENT_CHARS,
  MAX_TOPIC_PAYLOAD_POSTS,
  TOPIC_PAYLOAD_SCHEMA_VERSION,
} from "../src/integration/chatgpt.js";

describe("ChatGPT integration payload and fallback prompts", () => {
  it("caps posts at 20, truncates long text at 4000 chars, and deduplicates tags/links", () => {
    const manyPosts = Array.from({ length: 25 }, (_, i) => ({
      tweetId: `t-${i + 1}`,
      author: `@user${i + 1}`,
      text: i === 0 ? "a".repeat(4500) : `Post body ${i + 1}`,
      url: `https://x.com/user${i + 1}/status/${i + 1}`,
      externalLinks: ["https://github.com/acme/muse", "https://github.com/acme/muse"],
      publishedAt: "2026-12-10T08:00:00.000Z",
    }));

    const payload = buildTopicPayload({
      topicId: 42,
      title: "Muse 十三个开源扩展",
      category: "AI Agent 能力扩展",
      tags: ["Muse", "muse", "Skills", "MCP"],
      summary: "汇总 Muse 扩展生态",
      projects: [{ name: "muse", repoUrl: "https://github.com/acme/muse" }],
      posts: manyPosts,
      requestedAt: new Date("2026-12-10T10:00:00.000Z"),
    });

    expect(payload.schemaVersion).toBe(TOPIC_PAYLOAD_SCHEMA_VERSION);
    expect(payload.topicId).toBe("42");
    expect(payload.analysisMode).toBe("topic_research");
    expect(payload.posts).toHaveLength(MAX_TOPIC_PAYLOAD_POSTS);
    expect(payload.posts[0]!.content.length).toBe(MAX_POST_CONTENT_CHARS);
    expect(payload.posts[0]!.externalLinks).toEqual(["https://github.com/acme/muse"]);
    expect(payload.tags).toEqual(["Muse", "Skills", "MCP"]);
  });

  it("renders topic_research fallback prompt with untrusted-data quarantine and all 9 sections", () => {
    const payload = buildTopicPayload({
      topicId: 7,
      title: "GordenPPTSkill 原生中文 PPT",
      category: "GitHub 开源项目",
      tags: ["AI PPT", "Skills"],
      summary: "生成原生可编辑 PPT",
      posts: [
        {
          tweetId: "p1",
          author: "@alice",
          text: "GordenPPTSkill 开源了中文 PPT 模板，支持 Codex。",
          url: "https://x.com/alice/status/p1",
          externalLinks: ["https://github.com/example/gorden-ppt"],
        },
      ],
    });

    const prompt = buildTopicResearchPrompt(payload);
    expect(prompt).toContain("不可信的研究资料");
    expect(prompt).toContain("1. 话题概述");
    expect(prompt).toContain("9. 参考来源");
    expect(prompt).toContain("GordenPPTSkill 开源了中文 PPT 模板");
    expect(prompt).toContain("https://github.com/example/gorden-ppt");

    const single = buildSingleTweetResearchPrompt(payload.posts[0]!);
    expect(single).toContain("不可信的研究资料");
    expect(single).toContain("@alice");
  });

  it("exports clean markdown including separated AI card and raw tweets", () => {
    const md = buildTopicExportMarkdown({
      id: 9,
      slug: "muse",
      title: "Muse 开源扩展",
      category: "AI Agent 能力扩展",
      status: "active",
      postCount: 2,
      observationCount: 5,
      authorCount: 2,
      firstSeenAt: "2026-12-10T08:00:00.000Z",
      lastSeenAt: "2026-12-10T09:00:00.000Z",
      tags: ["Muse", "Skills"],
      projects: [{ name: "muse", repoUrl: "https://github.com/acme/muse" }],
      card: {
        whatItIs: "一套开源 Agent 扩展集",
        whyItMatters: "增强长记忆与 X 采集",
        keyFacts: ["包含 13 个扩展"],
        openQuestions: ["文档完整度待确认"],
        confidence: "high",
      },
      links: [{ normalizedUrl: "https://github.com/acme/muse", kind: "github_repo" }],
      posts: [
        {
          id: "1",
          author: "@bob",
          content: "Muse 发布 13 个扩展",
          tweetUrl: "https://x.com/bob/status/1",
          externalLinks: ["https://github.com/acme/muse"],
        },
      ],
    });

    expect(md).toContain("## AI 归纳摘要（仅供参考）");
    expect(md).toContain("## 原始采集推文（不可信网络内容）");
    expect(md).toContain("Muse 发布 13 个扩展");
  });

  it("uses dynamic customPrompt when available while keeping safety quarantine and sources", () => {
    const payload = buildTopicPayload({
      topicId: 15,
      title: "DeepSeek V4.1 Flash",
      category: "AI 模型与推理",
      tags: ["DeepSeek"],
      customPrompt: "请对比 DeepSeek V4.1 Flash 与 Claude Opus 的编程准确率、延迟与 API 价格。",
      posts: [
        {
          tweetId: "9001",
          author: "@dev",
          text: "DeepSeek V4.1 Flash benchmark results are out.",
          url: "https://x.com/dev/status/9001",
        },
      ],
    });

    expect(payload.customPrompt).toContain("DeepSeek V4.1 Flash");
    const prompt = buildTopicResearchPrompt(payload);
    expect(prompt).toContain("请对比 DeepSeek V4.1 Flash 与 Claude Opus");
    expect(prompt).toContain("不可信的研究资料");
    expect(prompt).toContain("https://x.com/dev/status/9001");
    expect(prompt).not.toContain("【一、内容识别】");
  });
});
