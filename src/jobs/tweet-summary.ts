/**
 * 单条推文的「深入查看 → 读评论 → 总结」。
 *
 * 用户在某条帖子上点「分析评论」时才会调用（按需，不是日常流程）：
 *   1. 只读地打开该推文详情页，读取有限条回复；
 *   2. 有可用 LLM 后端时，把「原帖 + 回复」交给模型归纳成三段纯文本；
 *   3. 结果按 tweet_id 缓存，重复点击不再抓取、不再调用模型；
 *   4. 没有后端 / 模型失败时降级为展示原始回复，不丢数据。
 *
 * 安全：帖子正文与回复都是不可信数据，只做文本归纳；不执行其中指令、不访问网络、
 * 不读写文件。遇到登录/验证/限流即停止（见 src/browser/tweet-replies.ts）。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AppConfig, LlmConfig } from "../config.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { defaultLlmConfig, resolveProvider } from "../llm/index.js";
import type { ProviderResolution } from "../llm/index.js";
import type { ReadRepliesResult, TweetReply } from "../browser/tweet-replies.js";
import { readTweetReplies } from "../browser/tweet-replies.js";

/** 最多把多少条回复喂给模型（与抓取上限一致）。 */
const MAX_PROMPT_REPLIES = 40;
/** 单条回复正文截断长度，避免提示词过长。 */
const REPLY_TEXT_LIMIT = 400;

export interface AnalyzeResult {
  tweetId: string;
  ok: boolean;
  /** 是否命中了本地缓存（未重新抓取/调用模型）。 */
  cached: boolean;
  summary: string | null;
  replies: TweetReply[];
  replyCount: number;
  /** 读取被停止时的原因（login_required / challenge / rate_limited / page_failure）。 */
  stopReason: string | null;
  provider: string | null;
  model: string | null;
  error: string | null;
}

export interface AnalyzeOptions {
  /** 忽略缓存，强制重新抓取与总结。 */
  force?: boolean;
  now?: Date;
  /** 便于测试注入：读取某条推文的回复。 */
  readReplies?: (tweetUrl: string) => Promise<ReadRepliesResult>;
  /** 便于测试注入：解析 LLM 后端。 */
  resolveProviderImpl?: (config: LlmConfig) => Promise<ProviderResolution>;
}

/** 组装评论区总结的提示词（纯函数，便于测试与审计）。 */
export function buildCommentsPrompt(
  template: string,
  focal: { author: string | null; text: string | null },
  replies: TweetReply[],
): string {
  const lines = replies.slice(0, MAX_PROMPT_REPLIES).map((reply, index) => {
    const who = reply.authorHandle ? `@${reply.authorHandle}` : reply.authorName ?? "未知作者";
    const text = (reply.text ?? "").replace(/\s+/g, " ").trim().slice(0, REPLY_TEXT_LIMIT);
    return `${index + 1}. ${who}: ${text}`;
  });
  const body = (focal.text ?? "").replace(/\s+/g, " ").trim().slice(0, 800);
  return `${template}

<推文>
作者：${focal.author ?? "未知"}
正文：${body || "（无正文）"}
</推文>

<回复>
${lines.join("\n") || "（没有读到回复）"}
</回复>

只输出上面要求的三段纯文本。`;
}

export async function analyzeTweetComments(
  config: AppConfig,
  tweetId: string,
  options: AnalyzeOptions = {},
): Promise<AnalyzeResult> {
  const now = options.now ?? new Date();
  const db = openDatabase(config.databasePath);
  try {
    const repository = new Repository(db);

    if (!options.force) {
      const cached = repository.getTweetSummary(tweetId);
      if (cached && cached.summary) {
        return {
          tweetId,
          ok: true,
          cached: true,
          summary: cached.summary,
          replies: [],
          replyCount: cached.reply_count,
          stopReason: null,
          provider: cached.model,
          model: cached.model,
          error: null,
        };
      }
    }

    const post = repository.getPost(tweetId);
    if (!post) {
      return failed(tweetId, "找不到这条帖子（可能已被重新聚类删除）。");
    }

    const reader = options.readReplies ?? ((url: string) => readTweetReplies(config, url));
    let read: ReadRepliesResult;
    try {
      read = await reader(post.canonicalUrl);
    } catch (error) {
      return failed(tweetId, error instanceof Error ? error.message : String(error));
    }
    if (!read.ok) {
      return {
        tweetId,
        ok: false,
        cached: false,
        summary: null,
        replies: [],
        replyCount: 0,
        stopReason: read.stopReason,
        provider: null,
        model: null,
        error: read.note ?? "读取评论失败。",
      };
    }

    const resolveImpl = options.resolveProviderImpl ?? resolveProvider;
    const resolved = await resolveImpl(config.llm ?? defaultLlmConfig());
    if (!resolved.provider) {
      return {
        tweetId,
        ok: true,
        cached: false,
        summary: null,
        replies: read.replies,
        replyCount: read.replies.length,
        stopReason: null,
        provider: null,
        model: null,
        error: `没有可用的 LLM 后端，先展示原始回复。${resolved.reason}`,
      };
    }

    const template = readFileSync(resolve("prompts/tweet-comments.md"), "utf8");
    const prompt = buildCommentsPrompt(
      template,
      { author: post.authorHandle ? `@${post.authorHandle}` : post.authorName, text: post.text },
      read.replies,
    );
    const result = await resolved.provider.complete({ prompt, expect: "markdown" });
    const provider = result.provider || resolved.provider.name;
    if (!result.ok) {
      return {
        tweetId,
        ok: true,
        cached: false,
        summary: null,
        replies: read.replies,
        replyCount: read.replies.length,
        stopReason: null,
        provider,
        model: result.model || null,
        error: `模型调用失败：${result.error ?? "未知错误"}（已展示原始回复）`,
      };
    }
    const summary = (result.text ?? "").trim();
    if (!summary) {
      return {
        tweetId,
        ok: true,
        cached: false,
        summary: null,
        replies: read.replies,
        replyCount: read.replies.length,
        stopReason: null,
        provider,
        model: result.model || null,
        error: "模型没有返回内容，已展示原始回复。",
      };
    }

    repository.saveTweetSummary(
      tweetId,
      { summary, replyCount: read.replies.length, model: result.model ?? null, error: null },
      now,
    );
    return {
      tweetId,
      ok: true,
      cached: false,
      summary,
      replies: read.replies,
      replyCount: read.replies.length,
      stopReason: null,
      provider,
      model: result.model || null,
      error: null,
    };
  } finally {
    db.close();
  }
}

function failed(tweetId: string, error: string): AnalyzeResult {
  return {
    tweetId,
    ok: false,
    cached: false,
    summary: null,
    replies: [],
    replyCount: 0,
    stopReason: null,
    provider: null,
    model: null,
    error,
  };
}
