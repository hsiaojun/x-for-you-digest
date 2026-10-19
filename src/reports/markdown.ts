/**
 * 简报渲染：把 DailyBrief 渲染成中文 Markdown。
 *
 * 刻意不用 LLM。日报的价值在“稳定、可核查、离线可读”，排版交给确定性代码，
 * 只有需要归纳的部分（话题卡片）才交给 Codex。这样即使 Codex 不可用，
 * 每天仍然有一份可读的简报。
 */

import type { BriefTopic, DailyBrief } from "../db/repository.js";

export function renderDailyBrief(brief: DailyBrief): string {
  const lines: string[] = [];
  lines.push(`# X For You 简报 — ${brief.date}`, "");

  const { stats } = brief;
  lines.push("## 今日概况", "");
  lines.push("| 指标 | 数值 |");
  lines.push("|---|---|");
  lines.push(`| 采集次数 | ${stats.runCount} |`);
  lines.push(`| 看到的帖子 | ${stats.uniquePosts} 条 |`);
  lines.push(`| 归并后的话题 | ${stats.topicCount} 个 |`);
  lines.push(`| 平均每话题被推荐 | ${stats.repeatRatio} 次 |`);
  lines.push(`| 今天新发现 | ${stats.newTopicCount} 个 |`);
  lines.push(`| 重新活跃 | ${stats.resurfacedTopicCount} 个 |`);
  lines.push(`| 正在发酵 | ${stats.surgingTopicCount} 个 |`);
  lines.push("");

  if (stats.topicCount === 0) {
    lines.push("今天还没有有效采集数据。运行 `npm run daily` 采集一次。", "");
    return lines.join("\n");
  }

  const newTopics = brief.topics.filter((topic) => topic.isNewToday);
  const resurfaced = brief.topics.filter((topic) => topic.isResurfacedToday && !topic.isNewToday);
  const surging = brief.topics.filter((topic) => topic.isSurgingToday && !topic.isNewToday && !topic.isResurfacedToday);
  const rest = brief.topics.filter((topic) => !topic.isNewToday && !topic.isResurfacedToday && !topic.isSurgingToday);

  if (newTopics.length > 0) {
    lines.push("## 今天新发现", "");
    for (const topic of newTopics) lines.push(...renderTopicBlock(topic), "");
  }
  if (surging.length > 0) {
    lines.push("## 反复被推荐", "");
    lines.push("同一件事在今天的推荐流里反复出现，说明算法认为它相关——不代表它重要。", "");
    for (const topic of surging) lines.push(...renderTopicBlock(topic), "");
  }
  if (resurfaced.length > 0) {
    lines.push("## 重新活跃", "");
    for (const topic of resurfaced) lines.push(...renderTopicBlock(topic), "");
  }
  if (rest.length > 0) {
    lines.push("## 其它仍在更新", "");
    for (const topic of rest) lines.push(...renderTopicBlock(topic, { compact: true }), "");
  }

  if (brief.recurring.length > 0) {
    lines.push("## 重复信号", "");
    lines.push("这些话题的帖子数量不多，但被反复推荐，重复度很高：", "");
    lines.push("| 话题 | 帖子数 | 累计被推荐 |");
    lines.push("|---|---|---|");
    for (const topic of [...brief.recurring].sort((a, b) => b.observationCount - a.observationCount).slice(0, 10)) {
      lines.push(`| ${escapeCell(topic.title)} | ${topic.postCount} | ${topic.observationCount} |`);
    }
    lines.push("");
  }

  const trend = Object.entries(brief.previous7Days).filter(([, count]) => count > 0);
  if (trend.length > 0) {
    lines.push("## 过去 7 天", "");
    lines.push("| 日期 | 唯一帖子数 |");
    lines.push("|---|---|");
    for (const [date, count] of trend) lines.push(`| ${date} | ${count} |`);
    lines.push("");
  }

  if (brief.runs.length > 0) {
    const abnormal = brief.runs.filter((run) => run.status !== "completed");
    if (abnormal.length > 0) {
      lines.push("## 采集异常", "");
      for (const run of abnormal) {
        lines.push(`- \`${run.stop_reason ?? "unknown"}\`（${run.status}，${run.unique_posts} 条帖子）`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

function renderTopicBlock(topic: BriefTopic, options: { compact?: boolean } = {}): string[] {
  const lines: string[] = [];
  const flags: string[] = [];
  if (topic.isNewToday) flags.push("新");
  if (topic.isSurgingToday) flags.push(`今日被推 ${topic.observedInWindow} 次`);
  else if (topic.observedInWindow > 1) flags.push(`今日 ${topic.observedInWindow} 次`);
  const suffix = flags.length > 0 ? `　<sub>${flags.join(" · ")}</sub>` : "";
  lines.push(`### ${topic.title}${suffix}`);

  if (topic.card) {
    lines.push("");
    lines.push(`**是什么**：${topic.card.whatItIs}`);
    if (topic.card.whyItMatters) lines.push(`**为什么值得看**：${topic.card.whyItMatters}`);
    if (topic.card.keyFacts.length > 0) {
      lines.push("");
      for (const fact of topic.card.keyFacts) lines.push(`- ${fact}`);
    }
    if (topic.card.openQuestions.length > 0 && !options.compact) {
      lines.push("");
      lines.push(`**待确认**：${topic.card.openQuestions.join("；")}`);
    }
  } else if (topic.summary) {
    lines.push("");
    lines.push(topic.summary);
  } else {
    lines.push("");
    lines.push("_卡片尚未生成，运行 `npm run enrich` 归纳这个话题。_");
  }

  if (topic.topPosts.length > 0) {
    lines.push("");
    for (const post of topic.topPosts.slice(0, options.compact ? 1 : 3)) {
      const author = post.author_handle ? `@${post.author_handle}` : "未知作者";
      const excerpt = shorten(post.text, options.compact ? 60 : 100);
      lines.push(`- ${author}：${excerpt}${post.seen_count > 1 ? `（看到 ${post.seen_count} 次）` : ""} [链接](${post.canonical_url})`);
    }
  }
  if (!options.compact && topic.topAuthors.length > 1) {
    lines.push("");
    lines.push(`主要作者：${topic.topAuthors.map((handle) => `@${handle}`).join("、")}`);
  }
  return lines;
}

function shorten(text: string | null, limit: number): string {
  if (!text) return "（无正文）";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/**
 * 单个话题的详情页：终端直接可读，或重定向成 .md 保存。
 * 刻意包含时间线——用户想确认“这件事是今天新出的，还是上周就刷到过”。
 */
export function renderTopicDetail(
  topic: {
    id: number;
    slug: string;
    title: string;
    summary: string | null;
    card_json: string | null;
    status: string;
    first_seen_at: string;
    last_seen_at: string;
    observation_count: number;
    post_count: number;
    author_count: number;
    discovered_on: string;
    last_observed_on: string;
  },
  posts: {
    tweet_id: string;
    canonical_url: string;
    author_handle: string | null;
    text: string | null;
    published_at: string | null;
    seen_count: number;
    first_seen_at: string;
  }[],
  authors: string[],
): string {
  const lines: string[] = [];
  lines.push(`# ${topic.title}`, "");
  lines.push(`> 话题 #${topic.id} · \`${topic.slug}\` · 状态 ${topic.status}`, "");
  lines.push("| 字段 | 值 |");
  lines.push("|---|---|");
  lines.push(`| 首次出现 | ${topic.first_seen_at.slice(0, 10)}（${topic.discovered_on}） |`);
  lines.push(`| 最近出现 | ${topic.last_seen_at.slice(0, 10)} |`);
  lines.push(`| 累计被推荐 | ${topic.observation_count} 次 |`);
  lines.push(`| 相关帖子 | ${topic.post_count} 条 |`);
  lines.push(`| 涉及作者 | ${topic.author_count} 位 |`);
  if (authors.length > 0) lines.push(`| 主要作者 | ${authors.map((handle) => `@${handle}`).join("、")} |`);
  lines.push("");

  let card: { whatItIs: string; whyItMatters: string; keyFacts: string[]; openQuestions: string[]; category: string; confidence: string } | null = null;
  if (topic.card_json) {
    try { card = JSON.parse(topic.card_json); } catch { card = null; }
  }
  if (card) {
    lines.push("## 是什么", "", card.whatItIs, "");
    if (card.whyItMatters) lines.push("## 为什么值得看", "", card.whyItMatters, "");
    if (card.keyFacts.length > 0) {
      lines.push("## 关键事实", "");
      for (const fact of card.keyFacts) lines.push(`- ${fact}`);
      lines.push("");
    }
    if (card.openQuestions.length > 0) {
      lines.push("## 待确认", "");
      for (const question of card.openQuestions) lines.push(`- ${question}`);
      lines.push("");
    }
    lines.push(`分类：${card.category}　可信度：${card.confidence}`, "");
  } else if (topic.summary) {
    lines.push("## 摘要", "", topic.summary, "");
  } else {
    lines.push("_卡片尚未生成。运行 `npm run enrich -- --topic " + topic.id + "` 归纳这个话题。_", "");
  }

  if (posts.length > 0) {
    lines.push("## 相关帖子", "");
    for (const post of posts) {
      const author = post.author_handle ? `@${post.author_handle}` : "未知作者";
      const when = post.published_at?.slice(0, 10) ?? post.first_seen_at.slice(0, 10);
      lines.push(`### ${author} · ${when}${post.seen_count > 1 ? ` · 看到 ${post.seen_count} 次` : ""}`, "");
      lines.push(shorten(post.text, 400), "");
      lines.push(`[原帖](${post.canonical_url})`, "");
    }
  }
  return lines.join("\n");
}
