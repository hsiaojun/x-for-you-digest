/**
 * 只读地打开一条推文的详情页，读取它的回复（评论）。
 *
 * 这是「深入查看与总结」的浏览器层：用户在某条帖子上点「分析评论」时才会调用，
 * 不属于日常采集流程。严格只读：不点赞、不回复、不转发、不关注；遇到登录/验证/限流
 * 立即停止并返回原因，绝不自动重试或绕过。
 *
 * 复用采集阶段解析 article 的同一套逻辑（extractor.ts），避免详情页再维护一份选择器。
 */

import type { BrowserContext, Page } from "playwright";
import type { AppConfig } from "../config.js";
import type { ExtractedPost } from "../domain/post.js";
import type { StopReason } from "../domain/capture-run.js";
import { parseStatusUrl } from "../utils/url.js";
import { openPersistentContext } from "./context.js";
import { acquireBrowserProfileLock } from "./lock.js";
import { extractArticleElements } from "./extractor.js";
import { detectStopCondition, waitForTimelineRender } from "./x-home.js";
import { scrollFeed } from "./scroller.js";

export interface TweetReply {
  tweetId: string;
  authorHandle: string | null;
  authorName: string | null;
  text: string;
  canonicalUrl: string;
  publishedAt: string | null;
}

export interface ReadRepliesResult {
  ok: boolean;
  /** 非 ok 时的停止原因：login_required / challenge / rate_limited / page_failure。 */
  stopReason: StopReason | "login_required" | null;
  replies: TweetReply[];
  note: string | null;
}

export interface ReadRepliesOptions {
  maxReplies?: number;
  maxScrolls?: number;
  waitMs?: number;
  renderWaitMs?: number;
}

/** 从详情页解析出的全部帖子中，剔除“主帖”本身，只留下回复（纯函数，便于测试）。 */
export function repliesFromPosts(posts: ExtractedPost[], focalTweetId: string): TweetReply[] {
  const seen = new Set<string>([focalTweetId]);
  const replies: TweetReply[] = [];
  for (const post of posts) {
    if (seen.has(post.tweetId)) continue;
    seen.add(post.tweetId);
    const text = (post.text ?? "").trim();
    if (!text) continue;
    replies.push({
      tweetId: post.tweetId,
      authorHandle: post.authorHandle,
      authorName: post.authorName,
      text,
      canonicalUrl: post.canonicalUrl,
      publishedAt: post.publishedAt,
    });
  }
  return replies;
}

/**
 * 打开推文详情页并按需滚动，读取有限条回复。
 * 会占用浏览器 Profile 锁（与采集互斥），结束时释放并关闭上下文。
 */
export async function readTweetReplies(
  config: Pick<AppConfig, "browserProfilePath" | "headless">,
  tweetUrl: string,
  options: ReadRepliesOptions = {},
): Promise<ReadRepliesResult> {
  const maxReplies = options.maxReplies ?? 50;
  const maxScrolls = options.maxScrolls ?? 3;
  const waitMs = options.waitMs ?? 1200;
  const renderWaitMs = options.renderWaitMs ?? 30_000;
  const parsed = parseStatusUrl(tweetUrl);
  if (!parsed) {
    return { ok: false, stopReason: "page_failure", replies: [], note: "这不是一条有效的推文链接。" };
  }

  const releaseLock = acquireBrowserProfileLock();
  let context: BrowserContext | null = null;
  try {
    context = await openPersistentContext(config.browserProfilePath, config.headless);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(parsed.canonicalUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await waitForTimelineRender(page, renderWaitMs);

    const gate = await detectStopCondition(page);
    if (gate) {
      return { ok: false, stopReason: gate, replies: [], note: stopNote(gate) };
    }

    const byId = new Map<string, TweetReply>();
    for (let scroll = 0; scroll <= maxScrolls; scroll += 1) {
      const posts = await page.locator("article").evaluateAll(extractArticleElements).catch(() => [] as ExtractedPost[]);
      for (const reply of repliesFromPosts(posts, parsed.tweetId)) byId.set(reply.tweetId, reply);
      if (byId.size >= maxReplies) break;
      if (scroll === maxScrolls) break;
      const midGate = await detectStopCondition(page);
      if (midGate) break;
      await scrollFeed(page, 0.9);
      await page.waitForTimeout(waitMs);
    }

    const replies = [...byId.values()].slice(0, maxReplies);
    return {
      ok: true,
      stopReason: null,
      replies,
      note: replies.length === 0 ? "没有读取到回复（可能该推文没有回复，或回复区未加载）。" : null,
    };
  } finally {
    await closeContext(context);
    releaseLock();
  }
}

async function closeContext(context: BrowserContext | null): Promise<void> {
  if (!context) return;
  try {
    await context.close();
  } catch {
    /* 保留原始读取结果，关闭失败不影响 */
  }
}

function stopNote(reason: StopReason | "login_required"): string {
  switch (reason) {
    case "login_required":
      return "需要登录：请先在终端运行 npm run login 完成登录后再试。";
    case "challenge":
      return "遇到 X 的身份验证/挑战页，已按要求停止（不绕过验证）。";
    case "rate_limited":
      return "X 提示请求过于频繁，已停止，请稍后再试。";
    default:
      return "页面加载失败，稍后再试。";
  }
}
