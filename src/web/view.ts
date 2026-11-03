/**
 * 网页版的视图模型：把 DailyBrief（话题库当天快照）整理成“按类分组”的结构，
 * 供本地网页渲染。纯函数、无 I/O，方便单测。
 *
 * 归类策略：
 *  - 有卡片（LLM 已归纳）的话题，优先用卡片里的 category（来自 TOPIC_CATEGORIES）。
 *  - 没有卡片的话题，用标题/摘要/帖子文本做一个确定性的关键词兜底分类，
 *    保证“每条帖子都能落到某个类里”，不依赖 LLM 是否可用。
 *  - 单帖、无卡片、累计被推很少的“零散单帖”不进入主分类，折叠到 loose 里，
 *    避免把 200 多条噪声平铺在主视图上。
 *
 * 注意：这里的分类只用于“展示归类”，不参与聚类、不影响话题归属与合并。
 */

import type { BriefTopic, DailyBrief } from "../db/repository.js";
import { TOPIC_CATEGORIES } from "../domain/topic.js";

export interface PostView {
  tweetId: string;
  author: string | null;
  text: string | null;
  url: string;
  seenCount: number;
  publishedAt: string | null;
}

export interface TopicMarkView {
  read: boolean;
  favorite: boolean;
}

export interface TopicView {
  id: number;
  slug: string;
  title: string;
  category: string;
  postCount: number;
  observationCount: number;
  observedInWindow: number;
  hasCard: boolean;
  isNewToday: boolean;
  isSurgingToday: boolean;
  isRead: boolean;
  isFavorite: boolean;
  whatItIs: string | null;
  whyItMatters: string | null;
  confidence: string | null;
  posts: PostView[];
}

export interface CategoryView {
  name: string;
  topicCount: number;
  observation: number;
  topics: TopicView[];
}

export interface StateView {
  date: string;
  stats: {
    uniquePosts: number;
    topicCount: number;
    categoryCount: number;
    newTopicCount: number;
    surgingTopicCount: number;
    looseCount: number;
  };
  categories: CategoryView[];
  loose: TopicView[];
  digest: string;
}

/** 展示用兜底分类规则，按顺序匹配，先命中先得。仅用于无卡片话题。 */
const CATEGORY_HINTS: ReadonlyArray<readonly [string, RegExp]> = [
  ["AI / LLM", /\b(ai|llm|gpt|claude|gemini|deepseek|qwen|llama|ollama|openai|anthropic|model|agent|prompt|token|embedding|transformer)\b|模型|智能体|大模型|推理/i],
  ["航天", /\b(spacex|starship|rocket|nasa|falcon|starlink|launch|orbit)\b|火箭|星舰|航天|卫星/i],
  ["软件开发", /\b(code|coding|sdk|api|github|git|bug|developer|npm|rust|python|typescript|javascript|framework|database|server|deploy)\b|编程|开发|代码|框架/i],
  ["科技", /\b(apple|iphone|mac|google|microsoft|windows|android|chip|gpu|cpu|hardware|tesla)\b|芯片|手机|硬件|苹果|特斯拉/i],
  ["财经 / 商业", /\b(stock|market|crypto|bitcoin|btc|eth|finance|business|funding|ipo|revenue|economy)\b|股票|股市|加密|经济|商业|融资|营收/i],
  ["科学", /\b(research|study|science|paper|physics|biology)\b|研究|科学|论文|物理|生物/i],
  ["时事", /\b(news|politics|government|election|war|protest|policy)\b|新闻|政治|政府|选举|战争|抗议/i],
  ["娱乐", /\b(movie|film|music|game|gaming|celebrity|netflix|anime)\b|电影|音乐|游戏|明星|娱乐|动漫/i],
  ["生活", /\b(health|food|travel|recipe|fitness)\b|健康|美食|旅行|生活|养生/i],
];

const KNOWN_CATEGORIES: ReadonlySet<string> = new Set<string>(TOPIC_CATEGORIES as readonly string[]);

/** 卡片里的 category 只有在词表内才采信，否则交给兜底规则。 */
function cardCategory(topic: BriefTopic): string | null {
  const raw = topic.card?.category?.trim();
  return raw && KNOWN_CATEGORIES.has(raw) ? raw : null;
}

export function categorizeTopic(topic: BriefTopic): string {
  const fromCard = cardCategory(topic);
  if (fromCard) return fromCard;
  const haystack = [topic.title, topic.summary ?? "", ...topic.topPosts.map((post) => post.text ?? "")].join(" ");
  for (const [name, pattern] of CATEGORY_HINTS) if (pattern.test(haystack)) return name;
  return "其他";
}

/** 是否进入主分类（否则折叠进“零散单帖”）。 */
export function isSignificant(topic: TopicView): boolean {
  return topic.hasCard || topic.postCount >= 2 || topic.observationCount >= 20;
}

function byObservationDesc(a: TopicView, b: TopicView): number {
  if (b.observationCount !== a.observationCount) return b.observationCount - a.observationCount;
  if (b.postCount !== a.postCount) return b.postCount - a.postCount;
  return a.id - b.id;
}

function categoryRank(name: string): number {
  const index = (TOPIC_CATEGORIES as readonly string[]).indexOf(name);
  return index === -1 ? TOPIC_CATEGORIES.length : index;
}

export function toTopicView(topic: BriefTopic, mark?: TopicMarkView): TopicView {
  return {
    id: topic.id,
    slug: topic.slug,
    title: topic.title,
    category: categorizeTopic(topic),
    postCount: topic.postCount,
    observationCount: topic.observationCount,
    observedInWindow: topic.observedInWindow,
    hasCard: Boolean(topic.card),
    isNewToday: topic.isNewToday,
    isSurgingToday: topic.isSurgingToday,
    isRead: mark?.read ?? false,
    isFavorite: mark?.favorite ?? false,
    whatItIs: topic.card?.whatItIs ?? topic.summary ?? null,
    whyItMatters: topic.card?.whyItMatters ?? null,
    confidence: topic.card?.confidence ?? null,
    posts: topic.topPosts.map((post) => ({
      tweetId: post.tweet_id,
      author: post.author_handle ? `@${post.author_handle}` : post.author_name ?? null,
      text: post.text,
      url: post.canonical_url,
      seenCount: post.seen_count,
      publishedAt: post.published_at,
    })),
  };
}

export function buildStateView(
  brief: DailyBrief,
  date: string,
  marks?: Map<number, TopicMarkView>,
): StateView {
  const views = brief.topics.map((topic) => toTopicView(topic, marks?.get(topic.id)));
  const significant = views.filter(isSignificant);
  const loose = views.filter((topic) => !isSignificant(topic)).sort(byObservationDesc);

  const grouped = new Map<string, TopicView[]>();
  for (const topic of significant) {
    const bucket = grouped.get(topic.category) ?? [];
    bucket.push(topic);
    grouped.set(topic.category, bucket);
  }

  const categories: CategoryView[] = [...grouped.entries()]
    .map(([name, topics]) => ({
      name,
      topicCount: topics.length,
      observation: topics.reduce((sum, topic) => sum + topic.observationCount, 0),
      topics: [...topics].sort(byObservationDesc),
    }))
    .sort((a, b) => {
      const rank = categoryRank(a.name) - categoryRank(b.name);
      return rank !== 0 ? rank : b.observation - a.observation;
    });

  const state: StateView = {
    date,
    stats: {
      uniquePosts: brief.stats.uniquePosts,
      topicCount: brief.stats.topicCount,
      categoryCount: categories.length,
      newTopicCount: brief.stats.newTopicCount,
      surgingTopicCount: brief.stats.surgingTopicCount,
      looseCount: loose.length,
    },
    categories,
    loose,
    digest: "",
  };
  state.digest = buildDigestSummary(state);
  return state;
}

/** 确定性“今日汇总”文案：不依赖 LLM，保证随时可读。 */
export function buildDigestSummary(state: Omit<StateView, "digest"> | StateView): string {  const lines: string[] = [];
  const { stats } = state;
  if (stats.uniquePosts === 0 && stats.topicCount === 0) {
    return "今天还没有有效采集数据。点「开始采集」先跑一次。";
  }
  lines.push(
    `今天刷到 ${stats.uniquePosts} 条帖子，归并为 ${stats.topicCount} 个话题、${stats.categoryCount} 类` +
      (stats.looseCount > 0 ? `（另有 ${stats.looseCount} 条零散单帖已折叠）` : "") +
      "。",
  );
  if (state.categories.length > 0) {
    const overview = state.categories
      .slice(0, 6)
      .map((category) => `${category.name} ${category.topicCount}`)
      .join(" · ");
    lines.push(`主要类别：${overview}。`);
  }
  const hottest = state.categories
    .flatMap((category) => category.topics)
    .sort(byObservationDesc)
    .slice(0, 3);
  if (hottest.length > 0) {
    lines.push(`最值得关注：${hottest.map((topic) => `《${topic.title}》（被推 ${topic.observationCount} 次）`).join("、")}。`);
  }
  return lines.join("\n");
}

/**
 * 生成「一键外搜」的深链接：把用户选中的词/话题标题递给你已登录的
 * ChatGPT / 谷歌 / Perplexity / Gemini。
 *
 * 程序只负责“把问题递过去”，绝不自动化这些站点的任何操作（不登录、不抓取、
 * 不绕过防护），因此这里只有纯 URL 拼接，没有任何网络请求。
 */
export interface ResearchLink {
  label: string;
  url: string;
}

export function buildResearchLinks(query: string): ResearchLink[] {
  const q = query.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!q) return [];
  const enc = encodeURIComponent(q);
  return [
    { label: "ChatGPT", url: `https://chatgpt.com/?q=${enc}` },
    { label: "谷歌", url: `https://www.google.com/search?q=${enc}` },
    { label: "Perplexity", url: `https://www.perplexity.ai/search?q=${enc}` },
    { label: "Gemini", url: "https://gemini.google.com/app" },
  ];
}
