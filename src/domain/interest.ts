/**
 * 个性化兴趣分类与相关性评分引擎（纯函数，无 I/O）。
 *
 * 依据 config/interests.json（缺失时回退内置默认配置）对单条推文与聚合话题进行
 * 多标签分类打分：
 *  - 一条推文/一个话题允许同时命中多个兴趣分类；
 *  - 未命中任何兴趣的内容评为最高优先级 C，全量留存本地库，绝不丢弃；
 *  - 英文词带边界保护，Go/MIT 等易误伤词单独做大小写与语境保护。
 */

import { z } from "zod";

export const InterestPrioritySchema = z.enum(["S", "A", "B", "C"]);
export type InterestPriority = z.infer<typeof InterestPrioritySchema>;

export const InterestCategorySchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  priority: InterestPrioritySchema,
  enabled: z.boolean().default(true),
  keywords: z.array(z.string().min(1)).default([]),
  caseSensitiveKeywords: z.array(z.string().min(1)).default([]),
  aliases: z.array(z.string().min(1)).default([]),
  urlPatterns: z.array(z.string().min(1)).default([]),
  subtags: z.array(z.string().min(1)).default([]),
});

export type InterestCategory = z.infer<typeof InterestCategorySchema>;

export const InterestsConfigSchema = z.object({
  version: z.literal(1).default(1),
  defaultLanguage: z.string().min(1).default("zh-CN"),
  categories: z.array(InterestCategorySchema).min(1),
});

export type InterestsConfig = z.infer<typeof InterestsConfigSchema>;

export const PRIORITY_RANK: Record<InterestPriority, number> = {
  S: 4,
  A: 3,
  B: 2,
  C: 1,
};

const BASE_PRIORITY_SCORE: Record<InterestPriority, number> = {
  S: 25,
  A: 15,
  B: 8,
  C: 0,
};

export const DEFAULT_INTERESTS_CONFIG: InterestsConfig = {
  version: 1,
  defaultLanguage: "zh-CN",
  categories: [
    {
      id: "openai",
      name: "OpenAI 生态",
      priority: "S",
      enabled: true,
      keywords: ["OpenAI", "ChatGPT", "GPT", "Codex", "Dots", "Astra", "Spaces", "Skills", "MCP", "o3", "o4", "Sora"],
      caseSensitiveKeywords: [],
      aliases: ["ChatGPT Dots", "独立邮箱", "多智能体调度", "AI 编程助手", "旺财"],
      urlPatterns: ["openai.com", "chatgpt.com"],
      subtags: ["ChatGPT", "Codex", "Dots", "Astra", "Skills", "MCP", "Spaces"],
    },
    {
      id: "google-ai",
      name: "Google AI 生态",
      priority: "S",
      enabled: true,
      keywords: ["Gemini", "Gemini CLI", "AI Studio", "Antigravity", "Google AI Pro", "DeepMind", "Veo", "NotebookLM", "Vertex AI", "Stitch"],
      caseSensitiveKeywords: [],
      aliases: ["Google AI", "谷歌 AI", "Gemini Pro"],
      urlPatterns: ["aistudio.google.com", "ai.google.dev", "deepmind.google", "gemini.google.com"],
      subtags: ["Gemini", "Gemini CLI", "AI Studio", "Antigravity", "Google AI Pro"],
    },
    {
      id: "ai-coding",
      name: "AI 编程工具",
      priority: "S",
      enabled: true,
      keywords: ["Claude Code", "Cursor", "OpenClaw", "Muse", "AI Coding", "WorkBuddy", "Alma", "herdr", "Windsurf", "Cline", "Aider", "Codex CLI", "Vibe Coding"],
      caseSensitiveKeywords: [],
      aliases: ["AI 编程", "代码助手", "远程控制", "多模型协同"],
      urlPatterns: ["cursor.com", "claude.ai/code"],
      subtags: ["Claude Code", "Cursor", "OpenClaw", "Muse", "Alma", "WorkBuddy"],
    },
    {
      id: "github-oss",
      name: "GitHub 开源项目",
      priority: "S",
      enabled: true,
      keywords: ["GitHub", "Open Source", "开源项目", "Self-hosted", "Apache", "开源", "MIT License"],
      caseSensitiveKeywords: ["MIT"],
      aliases: ["开源工具", "开源扩展", "自托管", "开源模板"],
      urlPatterns: ["github.com"],
      subtags: ["GitHub", "Open Source", "Self-hosted"],
    },
    {
      id: "ai-agent",
      name: "AI Agent 能力扩展",
      priority: "S",
      enabled: true,
      keywords: ["Multi-Agent", "Subagent", "Agent Skills", "Agent Extensions", "Memory", "Workflow", "Harness", "Agent Reach", "MCP", "AI Agent", "智能体", "memory-curator"],
      caseSensitiveKeywords: [],
      aliases: ["长期记忆", "Agent 扩展", "能力扩展", "邮件自动化", "任务调度"],
      urlPatterns: ["modelcontextprotocol.io"],
      subtags: ["Multi-Agent", "Subagent", "Agent Skills", "Memory", "Workflow", "Harness", "MCP"],
    },
    {
      id: "llm-inference",
      name: "AI 模型与推理",
      priority: "A",
      enabled: true,
      keywords: ["LLM", "DeepSeek", "Qwen", "Claude", "Token", "Benchmark", "Inference", "Magpie", "Fallback", "vLLM", "Ollama", "LM Studio", "Llama", "Grok", "GLM", "Kimi", "MiniMax", "Reasoning"],
      caseSensitiveKeywords: [],
      aliases: ["模型代理", "大模型", "推理", "多模型路由", "上下文窗口"],
      urlPatterns: ["huggingface.co", "arxiv.org", "deepseek.com", "anthropic.com"],
      subtags: ["LLM", "DeepSeek", "Qwen", "Claude", "Benchmark", "Inference", "Fallback"],
    },
    {
      id: "ai-productivity",
      name: "AI 效率工具",
      priority: "A",
      enabled: true,
      keywords: ["AI PPT", "AI 绘图", "知识管理", "文档生成", "自动化办公", "Diagram Design", "GordenPPTSkill", "Lieflat", "Less AI Tone", "Mermaid", "SVG", "Excalidraw", "PPT", "Notion", "Obsidian"],
      caseSensitiveKeywords: [],
      aliases: ["技术架构绘图", "架构图", "AI 写作优化", "去 AI 味", "原生可编辑 PPT", "矢量图"],
      urlPatterns: ["notion.so", "excalidraw.com"],
      subtags: ["AI PPT", "AI 绘图", "架构图", "写作优化", "知识管理"],
    },
    {
      id: "software-dev",
      name: "软件开发技术",
      priority: "A",
      enabled: true,
      keywords: ["Golang", "Go语言", "Go 语言", "Python", "TypeScript", "Rust", "Docker", "Redis", "SQLite", "Kubernetes", "PostgreSQL", "React", "Vue", "Vite", "Tailwind", "Liquid Glass", "后端架构", "微服务", "前端组件"],
      caseSensitiveKeywords: ["Go"],
      aliases: ["UI 组件库", "架构设计", "系统设计", "并发", "数据库", "组件库"],
      urlPatterns: ["go.dev", "rust-lang.org", "typescriptlang.org", "react.dev"],
      subtags: ["Go", "Python", "TypeScript", "Rust", "Docker", "Redis", "UI", "后端架构"],
    },
    {
      id: "infra-network",
      name: "网络与数字基础设施",
      priority: "A",
      enabled: true,
      keywords: ["VPS", "Cloudflare", "OpenWrt", "代理", "域名", "免费托管", "CloudCone", "Workers", "Tunnel", "Nginx", "Tailscale", "WireGuard", "DNS", "CDN", "Homelab", "NAS"],
      caseSensitiveKeywords: [],
      aliases: ["VPS 优惠", "云服务器", "内网穿透", "软路由", "数字基础设施"],
      urlPatterns: ["cloudflare.com", "workers.dev", "cloudcone.com"],
      subtags: ["VPS", "Cloudflare", "OpenWrt", "域名", "免费托管"],
    },
    {
      id: "scraping",
      name: "信息采集技术",
      priority: "A",
      enabled: true,
      keywords: ["Playwright", "Scrapling", "爬虫", "OCR", "RSS", "Browser Agent", "Puppeteer", "Firecrawl", "Crawl4AI", "X Post Reader", "Web Scraping"],
      caseSensitiveKeywords: [],
      aliases: ["网页抓取", "信息采集", "采集工具", "反爬", "浏览器自动化"],
      urlPatterns: ["playwright.dev"],
      subtags: ["Playwright", "Scrapling", "网页抓取", "OCR", "RSS", "Browser Agent"],
    },
    {
      id: "mac-ios",
      name: "Mac 与 iOS 实用工具",
      priority: "A",
      enabled: true,
      keywords: ["macOS", "iPhone", "iPad", "Homebrew", "浏览器扩展", "iPadn", "侧载", "IPA", "App Store", "TestFlight", "Swift", "Xcode", "Apple Silicon", "Mac M1", "Raycast", "Chrome Extension"],
      caseSensitiveKeywords: [],
      aliases: ["iOS 应用", "订阅比价", "苹果生态", "效率插件", "iOS 实用工具"],
      urlPatterns: ["apps.apple.com", "testflight.apple.com", "brew.sh"],
      subtags: ["macOS", "iOS", "IPA", "App Store", "TestFlight", "Homebrew", "浏览器扩展"],
    },
    {
      id: "free-deals",
      name: "免费资源与优惠",
      priority: "A",
      enabled: true,
      keywords: ["免费 API", "免费 Token", "AI 会员优惠", "免费 VPS", "免费域名", "免费额度", "Free Tier", "Promo", "折扣", "白嫖", "限免", "优惠码"],
      caseSensitiveKeywords: [],
      aliases: ["免费算力", "学生优惠", "促销", "性价比 VPS", "免费套餐", "VPS 优惠"],
      urlPatterns: [],
      subtags: ["免费 API", "免费 Token", "免费额度", "VPS 优惠", "限免"],
    },
    {
      id: "robotics",
      name: "机器人软件技术",
      priority: "A",
      enabled: true,
      keywords: ["ROS2", "ROS", "SLAM", "机器人导航", "点云", "地图", "传感器标定", "Nav2", "LiDAR", "Gazebo", "Isaac Sim", "MoveIt", "具身智能", "VLA"],
      caseSensitiveKeywords: [],
      aliases: ["激光雷达", "建图", "定位导航", "机器人", "路径规划"],
      urlPatterns: ["ros.org", "gazebosim.org"],
      subtags: ["ROS2", "SLAM", "点云", "传感器标定", "机器人导航"],
    },
    {
      id: "learning",
      name: "学习与生产力",
      priority: "B",
      enabled: true,
      keywords: ["英语学习", "开源教育工具", "学习方法", "Anki", "费曼学习法", "阅读笔记", "生产力", "知识库"],
      caseSensitiveKeywords: [],
      aliases: ["背单词", "学习工具", "个人成长", "效率方法"],
      urlPatterns: [],
      subtags: ["英语学习", "学习方法", "生产力"],
    },
  ],
};

export interface PostClassificationInput {
  text: string | null | undefined;
  authorHandle?: string | null;
  urls?: readonly string[];
}

export interface PostInterestMatch {
  categoryId: string;
  categoryName: string;
  priority: InterestPriority;
  score: number;
  matchedTags: string[];
}

export interface PostClassificationResult {
  matches: PostInterestMatch[];
  tags: string[];
  primaryCategoryId: string | null;
  highestPriority: InterestPriority;
}

export interface TopicInterestAggregate {
  categoryId: string;
  priority: InterestPriority;
  score: number;
  matchedTags: string[];
  matchedPosts: number;
  isPrimary: boolean;
}

const ASCII_WORD_CHAR = /^[A-Za-z0-9]$/;
const GO_PROSE_FOLLOWERS =
  "(?:to|for|with|and|or|on|in|out|up|down|back|ahead|through|from|into|by|at|away|home|get|see|check|try|read|make|do|be|fast|far|big|home|live|viral)";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 从推文正文中提取 URL，剥离尾部常见标点符号。 */
export function extractUrlsFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>()[\]"'`,]+/gi) ?? [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)]+$/, "");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    urls.push(cleaned);
  }
  return urls;
}

function buildTermRegex(term: string, caseSensitive: boolean): RegExp {
  const trimmed = term.trim();
  const parts = trimmed.split(/\s+/).filter(Boolean);
  let pattern = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (i > 0) {
      const prev = parts[i - 1]!;
      const prevEnd = prev.charAt(prev.length - 1);
      const currStart = part.charAt(0);
      pattern += ASCII_WORD_CHAR.test(prevEnd) && ASCII_WORD_CHAR.test(currStart) ? "\\s+" : "\\s*";
    }
    pattern += escapeRegex(part);
  }
  const firstChar = trimmed.charAt(0);
  const lastChar = trimmed.charAt(trimmed.length - 1);
  if (ASCII_WORD_CHAR.test(firstChar)) pattern = `(?<![A-Za-z0-9_])${pattern}`;
  if (ASCII_WORD_CHAR.test(lastChar)) pattern = `${pattern}(?![A-Za-z0-9_])`;
  if (caseSensitive && trimmed === "Go") {
    pattern = `${pattern}(?!\\s+${GO_PROSE_FOLLOWERS}\\b)`;
  }
  return new RegExp(pattern, caseSensitive ? "" : "i");
}

/** 判断文本是否命中词条；对英文词带边界保护，对 Go 做自然语言动词排查。 */
export function termMatchesText(text: string, term: string, caseSensitive = false): boolean {
  const trimmed = term.trim();
  if (!trimmed || !text) return false;
  return buildTermRegex(trimmed, caseSensitive).test(text);
}

function urlMatchesPattern(urls: readonly string[], pattern: string): boolean {
  const needle = pattern.trim().toLowerCase();
  if (!needle) return false;
  return urls.some((url) => url.toLowerCase().includes(needle));
}

function collectMatchedTerms(
  text: string,
  terms: readonly string[],
  caseSensitive: boolean,
): string[] {
  const hit: string[] = [];
  for (const term of terms) {
    if (termMatchesText(text, term, caseSensitive)) hit.push(term);
  }
  return hit;
}

/** 对单条推文执行多分类兴趣匹配与相关性评分。 */
export function classifyPost(
  input: PostClassificationInput,
  config: InterestsConfig,
): PostClassificationResult {
  const text = input.text ?? "";
  const combinedUrls = [...new Set([...(input.urls ?? []), ...extractUrlsFromText(text)])];
  const matches: PostInterestMatch[] = [];
  const allTags = new Set<string>();

  for (const category of config.categories) {
    if (!category.enabled) continue;

    const caseSensitiveSet = new Set(category.caseSensitiveKeywords.map((t) => t.toLowerCase()));
    const matchedUrls = category.urlPatterns.filter((p) => urlMatchesPattern(combinedUrls, p));
    const matchedKeywords = [
      ...collectMatchedTerms(text, category.keywords, false),
      ...collectMatchedTerms(text, category.caseSensitiveKeywords, true),
    ];
    const matchedAliases = collectMatchedTerms(text, category.aliases, false);
    const matchedSubtags = [
      ...collectMatchedTerms(
        text,
        category.subtags.filter((t) => !caseSensitiveSet.has(t.toLowerCase())),
        false,
      ),
      ...collectMatchedTerms(
        text,
        category.subtags.filter((t) => caseSensitiveSet.has(t.toLowerCase())),
        true,
      ),
    ];

    const seenInCat = new Set<string>();
    const addUnique = (items: readonly string[]): string[] => {
      const out: string[] = [];
      for (const item of items) {
        const key = item.toLowerCase();
        if (seenInCat.has(key)) continue;
        seenInCat.add(key);
        out.push(item);
      }
      return out;
    };

    const uniqueKeywords = addUnique(matchedKeywords);
    const uniqueAliases = addUnique(matchedAliases);
    const uniqueSubtags = addUnique(matchedSubtags);
    const uniqueUrls = addUnique(matchedUrls);

    const totalHits = uniqueKeywords.length + uniqueAliases.length + uniqueSubtags.length + uniqueUrls.length;
    if (totalHits === 0) continue;

    const basePriority = BASE_PRIORITY_SCORE[category.priority];
    const urlScore = Math.min(60, uniqueUrls.length * 45);
    const kwScore = uniqueKeywords.length > 0 ? Math.min(65, 30 + (uniqueKeywords.length - 1) * 12) : 0;
    const aliasScore = uniqueAliases.length > 0 ? Math.min(45, 25 + (uniqueAliases.length - 1) * 10) : 0;
    const subtagScore = uniqueSubtags.length > 0 ? Math.min(35, 20 + (uniqueSubtags.length - 1) * 8) : 0;
    const score = Math.min(100, basePriority + urlScore + kwScore + aliasScore + subtagScore);

    const matchedTags = [...uniqueKeywords, ...uniqueAliases, ...uniqueSubtags, ...uniqueUrls];
    for (const tag of matchedTags) allTags.add(tag);

    matches.push({
      categoryId: category.id,
      categoryName: category.name,
      priority: category.priority,
      score,
      matchedTags,
    });
  }

  matches.sort(
    (a, b) =>
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
      b.score - a.score ||
      b.matchedTags.length - a.matchedTags.length ||
      a.categoryId.localeCompare(b.categoryId),
  );

  return {
    matches,
    tags: [...allTags],
    primaryCategoryId: matches[0]?.categoryId ?? null,
    highestPriority: matches[0]?.priority ?? "C",
  };
}

/** 把话题下各条推文的兴趣命中结果聚合为话题级分类与主分类（过滤偶发提及的噪音分类）。 */
export function aggregateTopicInterests(
  postMatchesList: ReadonlyArray<ReadonlyArray<Pick<PostInterestMatch, "categoryId" | "priority" | "score" | "matchedTags">>>,
): TopicInterestAggregate[] {
  const totalPosts = postMatchesList.length;
  const buckets = new Map<
    string,
    {
      priority: InterestPriority;
      matchedPosts: number;
      maxScore: number;
      sumScore: number;
      tags: Map<string, { label: string; count: number }>;
    }
  >();

  for (const postMatches of postMatchesList) {
    for (const match of postMatches) {
      let bucket = buckets.get(match.categoryId);
      if (!bucket) {
        bucket = {
          priority: match.priority,
          matchedPosts: 0,
          maxScore: 0,
          sumScore: 0,
          tags: new Map(),
        };
        buckets.set(match.categoryId, bucket);
      } else if (PRIORITY_RANK[match.priority] > PRIORITY_RANK[bucket.priority]) {
        bucket.priority = match.priority;
      }
      bucket.matchedPosts += 1;
      bucket.maxScore = Math.max(bucket.maxScore, match.score);
      bucket.sumScore += match.score;
      for (const tag of match.matchedTags) {
        const key = tag.toLowerCase();
        const existingTag = bucket.tags.get(key);
        if (existingTag) {
          existingTag.count += 1;
        } else {
          bucket.tags.set(key, { label: tag, count: 1 });
        }
      }
    }
  }

  const aggregated: TopicInterestAggregate[] = [];
  for (const [categoryId, bucket] of buckets) {
    const avgScore = bucket.sumScore / bucket.matchedPosts;
    const bonus = Math.min(15, (bucket.matchedPosts - 1) * 5);
    const score = Math.min(100, Math.round((bucket.maxScore * 0.7 + avgScore * 0.3 + bonus) * 10) / 10);
    const sortedTags = [...bucket.tags.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .map((item) => item.label);
    aggregated.push({
      categoryId,
      priority: bucket.priority,
      score,
      matchedTags: sortedTags,
      matchedPosts: bucket.matchedPosts,
      isPrimary: false,
    });
  }

  // 主分类由多数推文讨论的主题决定，避免极少数帖子顺带提及的高优先级词篡位。
  aggregated.sort(
    (a, b) =>
      b.matchedPosts - a.matchedPosts ||
      b.score - a.score ||
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
      a.categoryId.localeCompare(b.categoryId),
  );

  const minSecondaryPosts =
    totalPosts >= 4 ? Math.max(2, Math.ceil(totalPosts * 0.2)) : totalPosts === 3 ? 2 : 1;

  const filtered = aggregated.filter((item, idx) => idx === 0 || item.matchedPosts >= minSecondaryPosts);
  if (filtered[0]) filtered[0].isPrimary = true;
  return filtered;
}
