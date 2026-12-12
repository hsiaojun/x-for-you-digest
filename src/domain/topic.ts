/**
 * 话题（topic）的纯逻辑：锚点抽取、聚类判定、新鲜度状态、生命周期事件。
 *
 * 设计前提：X 的 For You 会把同一条信息在一天里推给你几十次，且每次的表述
 * 都不一样（原文、转述、翻译、评论）。因此“一条帖子 = 一条记录”没有沉淀价值，
 * 必须把帖子归并到持久的话题上，让话题成为沉淀单位。
 *
 * 这里所有函数都不碰 I/O，便于用固定语料做回归测试。
 */

import type { ProperNouns, StrongTerms, TermFrequency } from "./terms.js";
import { isVersionLike, termKind } from "./terms.js";
import { facetsConflict, type EventFacet } from "./entity.js";

export type TopicStatus = "active" | "quiet" | "dormant";

export type TopicEventKind = "discovered" | "resurfaced" | "surging" | "quieted";

/** 帖子如何被归入话题。anchor=词面匹配；manual=人工指定。 */
export type AssignmentMethod = "anchor" | "manual";

export interface Anchor {
  term: string;
  weight: number;
  kind: "tag" | "quant" | "latin" | "cjk" | "url";
}

export interface TopicAnchors {
  anchors: Map<string, Anchor>;
  /** 型号主干 -> 版本，如 gpt -> 5.2。用于阻止 gpt-5.1 与 gpt-5.2 被合并。 */
  versions: Map<string, string>;
  /** 话题当前讨论的事件分面，用于阻止同一项目的安全漏洞与发布说明混入同一话题。 */
  facet?: EventFacet;
}

/** 聚类用到的语料统计。由 Repository 从 post_terms 聚合得到，随采集增量更新。 */
export interface CorpusStats {
  documentCount: number;
  documentFrequency: Map<string, number>;
}

/** 判定某词是否罕见到了“能代表一个实体”的程度。 */
/**
 * 能达到该权重的锚点视为“实体”（专名走 idf*0.8 且下限 0.9，再乘 tf 放大）。
 * 普通英文词在中文/小语料里通常拿不到这个量级；数量单位另有单独分支处理。
 */
const ENTITY_WEIGHT_THRESHOLD = 1.3;
const MIN_IDF_FOR_LATIN = 0.55;
const MIN_IDF_FOR_CJK = 0.8;

/**
 * 泛平台/泛行业品牌词：共享它们只意味着“属于同一大领域”，不能单独作为话题合并依据。
 */
const BROAD_PLATFORM_TERMS = new Set([
  "openai",
  "chatgpt",
  "google",
  "github",
  "apple",
  "microsoft",
  "meta",
  "amazon",
  "twitter",
  "ai",
  "api",
  "app",
  "code",
  "dev",
  "llm",
  "model",
  "models",
  "agent",
  "agents",
  "coding",
  "opensource",
  "python",
  "javascript",
  "typescript",
  "docker",
  "linux",
  "macos",
  "ios",
  "android",
  "vps",
]);

export function isBroadPlatformTerm(term: string): boolean {
  return BROAD_PLATFORM_TERMS.has(term.toLowerCase());
}

/**
 * 归一化 IDF（0–1，跨语料规模可比）。
 *
 * 为什么必须归一化：固定阈值在语料规模变化时会失效。N=2 时朴素 IDF 让所有词都是
 * 1.41，什么锚点都选不出来（冷启动全废）；N=5000 时阈值又过于宽松。
 * 这里用 BM25 平滑后除以“最罕见词”的得分（df=1），让 `df=1` 恒为 1.0、
 * 越常见越趋近 0，于是阈值可以写成与规模无关的固定比例。
 *
 * 为什么要加伪文档：小语料上的 df 统计不可信。N=2 时两条都不相关的帖子只要共享
 * 一个词，该词 df 就等于 N，IDF 归零，于是「Claude 新版本…」和「Claude 加了…」
 * 反而因为都提到 Claude 而连不上——越该合并的实体越被惩罚。加 PSEUDO_DOCS 条
 * 伪文档相当于「样本太小时先别急着下结论」，让 df 接近 N 的词仍有中等权重；
 * 语料变大后伪文档的影响可以忽略，大语料上的区分度完全保留。
 */
const PSEUDO_DOCS = 4;

export function idfOf(corpus: CorpusStats, term: string): number {
  const n = corpus.documentCount;
  if (n <= 0) return 1;
  const df = corpus.documentFrequency.get(term) ?? 0;
  const effectiveN = n + PSEUDO_DOCS;
  const score = Math.log(1 + (effectiveN - df + 0.5) / (df + 0.5));
  const maxScore = Math.log(1 + (effectiveN - 1 + 0.5) / 1.5);
  return maxScore > 0 ? Math.min(1, score / maxScore) : 1;
}

function versionParts(term: string): { stem: string; version: string } | null {
  if (!isVersionLike(term)) return null;
  const stem = term.replace(/[\d.\-_+].*$/, "");
  const version = term.slice(stem.length).replace(/^[.\-_+]/, "");
  return stem.length >= 2 && version ? { stem, version } : null;
}

/**
 * 从帖子的词频里挑出“能锁定话题”的锚点。
 *
 * 过滤逻辑刻意保守——宁可新建一个话题，也不要把两条不相关的帖子合并：
 * - 标签、数量单位、型号/版本词：天然是实体，直接当锚点；
 * - 普通英文词：要求足够罕见，否则 "ai"、"code" 会把所有帖子连成一片；
 * - 中文词：没有分词器，只有极罕见的字组才可能是专名，阈值更高。
 */
export function buildAnchors(
  frequency: TermFrequency,
  corpus: CorpusStats,
  strong: StrongTerms = new Set(),
  properNouns: ProperNouns = new Set(),
): TopicAnchors {
  const anchors = new Map<string, Anchor>();
  const versions = new Map<string, string>();
  for (const [term, tf] of frequency) {
    const kind = termKind(term);
    const idf = idfOf(corpus, term);
    let weight = 0;

    // 权重尺度统一在 0–1，方向是：
    //   专名 / 型号 / 标签 > 结构化的中文实词 > 罕见英文词 > 数量单位
    // 判断“是不是实体”优先用**词形证据**（大小写、标签符号、版本号），
    // 其次才用 IDF。原因：IDF 在语料小或某实体被反复提及时会失效，
    // 而那恰好是“这两条讲的是同一件事”的最强证据。
    // 实体标记不落库（避免加列/迁移），匹配时由 term 词形 + 权重重新推导。
    if (kind === "tag") weight = Math.max(idf, 0.95);
    else if (isVersionLike(term)) weight = Math.max(idf, 0.9);
    else if (properNouns.has(term)) weight = Math.max(idf * 0.8, 0.9);
    else if (kind === "quant") weight = Math.max(idf * 0.9, 0.8);
    else if (kind === "latin") {
      if (idf >= MIN_IDF_FOR_LATIN) weight = idf;
    } else if (idf >= MIN_IDF_FOR_CJK) weight = Math.max(idf - 0.2, 0.55);
    // 中文的完整词/切片不靠 IDF 判定：同一专名在多条相关帖子里反复出现时
    // df 上升、IDF 下降，会“越重复越连不上”，而重复恰恰是同一件事的证据。
    else if (strong.has(term)) weight = 0.95;

    if (weight <= 0) continue;
    anchors.set(term, { term, weight: weight * (1 + Math.log(tf)), kind });
    const parts = versionParts(term);
    if (parts) {
      const prior = versions.get(parts.stem);
      // 同一帖里出现多个版本（对比贴）时保留字典序较小者，保证结果确定性。
      versions.set(parts.stem, prior !== undefined && prior < parts.version ? prior : parts.version);
    }
  }
  return { anchors, versions };
}

/** 从任意锚点集合推导版本表，用于比较已存话题。 */
export function versionsFrom(anchors: Map<string, Anchor>): Map<string, string> {
  const versions = new Map<string, string>();
  for (const term of anchors.keys()) {
    const parts = versionParts(term);
    if (!parts) continue;
    const prior = versions.get(parts.stem);
    versions.set(parts.stem, prior !== undefined && prior < parts.version ? prior : parts.version);
  }
  return versions;
}

export interface MatchCandidate {
  topicId: number;
  anchors: Map<string, Anchor>;
  facet?: EventFacet;
  versions?: Map<string, string>;
}

export interface MatchResult {
  topicId: number | null;
  score: number;
  shared: string[];
  reason: "matched" | "no_candidate" | "version_conflict" | "facet_conflict" | "below_threshold";
}

/**
 * 判定一条帖子应归入哪个候选话题。
 *
 * 阈值取“一个强锚点”或“两个中等锚点”两种形态：转述类帖子常常只共享一个专名，
 * 只按数量卡会漏；分数相同则取 topicId 较小的（先建立的话题优先），保证确定性。
 */
export function matchTopic(post: TopicAnchors, candidates: MatchCandidate[]): MatchResult {
  let best: MatchResult = { topicId: null, score: 0, shared: [], reason: "no_candidate" };
  let sawConflict = false;
  let sawFacetConflict = false;
  const postVersions = post.versions;
  for (const candidate of candidates) {
    const candidateVersions = versionsFrom(candidate.anchors);
    if (candidate.versions) {
      for (const [stem, ver] of candidate.versions) {
        if (!candidateVersions.has(stem)) candidateVersions.set(stem, ver);
      }
    }
    let conflict = false;
    for (const [stem, version] of postVersions) {
      const other = candidateVersions.get(stem);
      if (other !== undefined && other !== version) conflict = true;
    }
    if (conflict) {
      sawConflict = true;
      continue;
    }
    const shared: string[] = [];
    let score = 0;
    let entityHits = 0;
    let quantHits = 0;
    for (const [term, anchor] of post.anchors) {
      const other = candidate.anchors.get(term);
      if (!other) continue;
      shared.push(term);
      const pairWeight = Math.min(anchor.weight, other.weight);
      score += pairWeight;
      if (anchor.kind === "quant") { quantHits++; continue; }
      if (anchor.kind === "url") {
        entityHits++;
        continue;
      }
      if (isBroadPlatformTerm(term)) continue;
      if (anchor.kind === "tag" || isVersionLike(term) || pairWeight >= ENTITY_WEIGHT_THRESHOLD) entityHits++;
    }
    if (shared.length === 0) continue;
    if (post.facet && candidate.facet && facetsConflict(post.facet, candidate.facet)) {
      sawFacetConflict = true;
      continue;
    }
    // 合并条件必须有一个实体锚点。仅有普通词或数量单位重合不算：
    // 「Claude 支持 1M tokens 上下文」和「Gemini 支持 1M tokens 上下文」共享
    // 1m / tokens / context / supports，但它们显然是两件事。
    const accepted = entityHits >= 1 && score >= 0.9;
    if (!accepted) {
      if (best.topicId === null && score > best.score) {
        best = { topicId: null, score, shared, reason: "below_threshold" };
      }
      continue;
    }
    if (score > best.score || (score === best.score && best.topicId !== null && candidate.topicId < best.topicId)) {
      best = { topicId: candidate.topicId, score, shared, reason: "matched" };
    }
  }
  if (best.topicId === null && best.reason === "no_candidate") {
    if (sawConflict) best.reason = "version_conflict";
    else if (sawFacetConflict) best.reason = "facet_conflict";
  }
  return best;
}

/** 合并锚点：话题锚点随新帖子扩充，不会因单条帖子而丢失旧锚点；超过上限时按权重裁剪。 */
export function mergeAnchors(current: Map<string, Anchor>, incoming: Map<string, Anchor>, cap = 80): Map<string, Anchor> {
  for (const [term, anchor] of incoming) {
    const existing = current.get(term);
    if (!existing) current.set(term, anchor);
    else if (anchor.weight > existing.weight) current.set(term, { ...existing, weight: anchor.weight });
  }
  if (current.size > cap) {
    const kept = [...current.values()].sort((a, b) => b.weight - a.weight).slice(0, cap);
    current.clear();
    for (const anchor of kept) current.set(anchor.term, anchor);
  }
  return current;
}

/** 兜底标题：优先展示词面锚点，无词面锚点时用规范化仓库名或作者兜底。 */
export function fallbackTitle(anchors: Map<string, Anchor>, authorHandle: string | null): string {
  const nonUrl = [...anchors.values()]
    .filter((a) => a.kind !== "url" && !a.term.startsWith("url:") && !a.term.startsWith("repo:"))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map((a) => a.term);
  if (nonUrl.length > 0) return nonUrl.join(" · ");
  const repoAnchor = [...anchors.values()].find((a) => a.term.startsWith("repo:"));
  if (repoAnchor) return repoAnchor.term.slice(5);
  return authorHandle ? `@${authorHandle} 的帖子` : "未命名话题";
}

/** 话题 slug：优先用版本号/专名，保证同一话题重复聚类时得到同一个 slug。 */
export function topicSlug(anchors: Map<string, Anchor>, taken: Set<string>): string {
  const ranked = [...anchors.values()]
    .filter((a) => !a.term.startsWith("url:"))
    .sort((a, b) => b.weight - a.weight);
  const preferred =
    ranked.find((a) => (a.kind === "latin" || a.kind === "tag") && !a.term.startsWith("repo:")) ?? ranked[0];
  const rawTerm = preferred?.term.startsWith("repo:") ? preferred.term.slice(5) : preferred?.term;
  const base =
    (rawTerm ?? "topic")
      .replace(/^[@#$]/, "")
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "topic";
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix <= 9999; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export interface StatusThresholds {
  /** 超过多久没被再观察到就从 active 变 quiet。 */
  quietAfterHours: number;
  /** 超过多久没被再观察到就从 quiet 变 dormant。 */
  dormantAfterHours: number;
}

export const DEFAULT_STATUS_THRESHOLDS: StatusThresholds = { quietAfterHours: 48, dormantAfterHours: 24 * 7 };

/** 话题新鲜度。只由“最后一次被看到的时间”决定，不依赖运行时刻的巧合。 */
export function statusFor(lastSeenIso: string, now: Date, thresholds = DEFAULT_STATUS_THRESHOLDS): TopicStatus {
  const lastSeen = new Date(lastSeenIso).getTime();
  if (!Number.isFinite(lastSeen)) return "dormant";
  const ageHours = (now.getTime() - lastSeen) / 3_600_000;
  if (ageHours <= thresholds.quietAfterHours) return "active";
  if (ageHours <= thresholds.dormantAfterHours) return "quiet";
  return "dormant";
}

/**
 * 生命周期事件：一条话题在本次采集里算“新发现”还是“重新活跃”。
 * 这是用户最关心的两个信号，必须确定性可复现。
 */
export function lifecycleEventFor(
  previous: { lastSeenAt: string } | null,
  now: Date,
  thresholds = DEFAULT_STATUS_THRESHOLDS,
): TopicEventKind | null {
  if (!previous) return "discovered";
  const previousStatus = statusFor(previous.lastSeenAt, now, thresholds);
  return previousStatus === "active" ? null : "resurfaced";
}

/** 一次采集内对同一话题的观察次数达到该阈值即视为“正在发酵”。 */
export const SURGE_MIN_OBSERVATIONS = 3;

/** 话题卡片：由 LLM 从多条帖子里归纳，是“这件事是什么”的沉淀结果。 */
export interface TopicCard {
  /** 一句话说明这是什么。 */
  whatItIs: string;
  /** 为什么值得关注 / 对读者有什么意义。 */
  whyItMatters: string;
  /** 可核验的关键事实。 */
  keyFacts: string[];
  /** 尚不清楚、需要后续观察的点。 */
  openQuestions: string[];
  /** 主题分类，沿用日报的分类词表。 */
  category: string;
  /** 归纳可信度：帖子少或互相矛盾时为 low。 */
  confidence: "low" | "medium" | "high";
  /** LLM 推荐归属的兴趣分类 ID 或新分类名称（用于动态扩展分类）。 */
  suggestedCategories?: string[];
  /** LLM 提炼的动态技术标签（用于动态扩展关键词库）。 */
  suggestedTags?: string[];
  /** LLM 针对该话题量身定制的 ChatGPT 深度研究提示词。 */
  researchPrompt?: string;
}

export const TOPIC_CATEGORIES = [
  "AI / LLM",
  "软件开发",
  "科技",
  "航天",
  "财经 / 商业",
  "科学",
  "时事",
  "娱乐",
  "生活",
  "其他",
] as const;

/** 宽松解析 LLM 返回的卡片 JSON：字段缺失/类型不对时降级，而不是整份报告失败。 */
export function parseTopicCard(raw: unknown): TopicCard | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const text = (input: unknown): string => (typeof input === "string" ? input.trim() : "");
  const list = (input: unknown): string[] =>
    Array.isArray(input) ? input.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean) : [];
  const whatItIs = text(value.whatItIs);
  if (!whatItIs) return null;
  const confidence = value.confidence === "high" || value.confidence === "medium" ? value.confidence : "low";
  const category = (TOPIC_CATEGORIES as readonly string[]).includes(text(value.category)) ? text(value.category) : "其他";
  const suggestedCategories = list(value.suggestedCategories).slice(0, 4);
  const suggestedTags = list(value.suggestedTags).slice(0, 6);
  const researchPrompt = text(value.researchPrompt).slice(0, 3000);
  return {
    whatItIs,
    whyItMatters: text(value.whyItMatters),
    keyFacts: list(value.keyFacts),
    openQuestions: list(value.openQuestions),
    category,
    confidence,
    ...(suggestedCategories.length > 0 ? { suggestedCategories } : {}),
    ...(suggestedTags.length > 0 ? { suggestedTags } : {}),
    ...(researchPrompt ? { researchPrompt } : {}),
  };
}
