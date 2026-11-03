/**
 * 网页「划词解释」与「主题追问」的 AI 逻辑（按需触发，不属于日常采集流程）。
 *
 * 划词解释：用户选中一个术语/句子 → 用通俗中文解释 → 按规范化词条缓存
 * （concept_notes），同一词条重复点击不再调用模型（调用会花钱、也有延迟）。
 *
 * 主题追问：用户就某个话题提问 → 用该话题下有界的帖子作上下文即时回答。
 *
 * 安全：选中文本与帖子正文都是不可信数据，只做文本归纳；不执行其中指令、
 * 不访问网络、不读写文件。没有可用后端时返回明确的错误（而不是抛异常）。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AppConfig, LlmConfig } from "../config.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { defaultLlmConfig, resolveProvider } from "../llm/index.js";
import type { ProviderResolution } from "../llm/index.js";

const MAX_TERM_LENGTH = 60;
const MAX_CONTEXT_LENGTH = 500;
const MAX_ANSWER_POSTS = 25;
const ANSWER_POST_TEXT_LIMIT = 300;

/** 规范化词条作为缓存键：去多余空白、转小写、截断，保证同一个词命中同一缓存。 */
export function normalizeTermKey(term: string): string {
  return term.replace(/\s+/g, " ").trim().toLowerCase().slice(0, MAX_TERM_LENGTH);
}

export interface ExplainResult {
  term: string;
  termKey: string;
  ok: boolean;
  cached: boolean;
  explanation: string | null;
  model: string | null;
  provider: string | null;
  error: string | null;
}

export interface ExplainOptions {
  force?: boolean;
  now?: Date;
  /** 术语所在的原句/上下文，帮助模型解释得更贴切（可选）。 */
  context?: string | null;
  resolveProviderImpl?: (config: LlmConfig) => Promise<ProviderResolution>;
}

/** 组装解释提示词（纯函数，便于测试与审计）。 */
export function buildExplainPrompt(template: string, term: string, context: string | null): string {
  const cleanTerm = term.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LENGTH);
  const ctx = (context ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_CONTEXT_LENGTH);
  return `${template}

<术语>${cleanTerm}</术语>
<上下文>${ctx || "（无）"}</上下文>

只输出通俗解释正文。`;
}

export async function explainTerm(
  config: AppConfig,
  term: string,
  options: ExplainOptions = {},
): Promise<ExplainResult> {
  const now = options.now ?? new Date();
  const clean = term.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LENGTH);
  const termKey = normalizeTermKey(term);
  if (!termKey) {
    return { term: clean, termKey, ok: false, cached: false, explanation: null, model: null, provider: null, error: "请先选中要解释的词或句子。" };
  }

  const db = openDatabase(config.databasePath);
  try {
    const repository = new Repository(db);

    if (!options.force) {
      const cached = repository.getConceptNote(termKey);
      if (cached && cached.explanation) {
        return { term: cached.term, termKey, ok: true, cached: true, explanation: cached.explanation, model: cached.model, provider: cached.model, error: null };
      }
    }

    const resolveImpl = options.resolveProviderImpl ?? resolveProvider;
    const resolved = await resolveImpl(config.llm ?? defaultLlmConfig());
    if (!resolved.provider) {
      const error = `没有可用的 LLM 后端，无法解释。${resolved.reason}`;
      repository.saveConceptNote(termKey, clean, { explanation: null, model: null, error }, now);
      return { term: clean, termKey, ok: false, cached: false, explanation: null, model: null, provider: null, error };
    }

    const template = readFileSync(resolve("prompts/explain-term.md"), "utf8");
    const prompt = buildExplainPrompt(template, clean, options.context ?? null);
    const result = await resolved.provider.complete({ prompt, expect: "markdown" });
    const provider = result.provider || resolved.provider.name;
    if (!result.ok) {
      const error = `模型调用失败：${result.error ?? "未知错误"}`;
      repository.saveConceptNote(termKey, clean, { explanation: null, model: result.model ?? null, error }, now);
      return { term: clean, termKey, ok: false, cached: false, explanation: null, model: result.model ?? null, provider, error };
    }

    const explanation = (result.text ?? "").trim();
    if (!explanation) {
      return { term: clean, termKey, ok: false, cached: false, explanation: null, model: result.model ?? null, provider, error: "模型没有返回内容。" };
    }
    repository.saveConceptNote(termKey, clean, { explanation, model: result.model ?? null, error: null }, now);
    return { term: clean, termKey, ok: true, cached: false, explanation, model: result.model ?? null, provider, error: null };
  } finally {
    db.close();
  }
}

export interface TopicAnswerResult {
  topicId: number;
  question: string;
  ok: boolean;
  answer: string | null;
  provider: string | null;
  model: string | null;
  error: string | null;
}

/** 组装主题追问的提示词（纯函数）。 */
export function buildTopicAnswerPrompt(
  template: string,
  topicTitle: string,
  posts: Array<{ author: string | null; text: string | null }>,
  question: string,
): string {
  const lines = posts.slice(0, MAX_ANSWER_POSTS).map((post, index) => {
    const text = (post.text ?? "").replace(/\s+/g, " ").trim().slice(0, ANSWER_POST_TEXT_LIMIT);
    return `${index + 1}. ${post.author ?? "未知作者"}: ${text}`;
  });
  return `${template}

<话题>${topicTitle}</话题>
<帖子>
${lines.join("\n") || "（没有帖子）"}
</帖子>
<问题>${question.replace(/\s+/g, " ").trim().slice(0, 300)}</问题>

只输出回答正文。`;
}

export async function askAboutTopic(
  config: AppConfig,
  topicId: number,
  question: string,
  options: { now?: Date; resolveProviderImpl?: (config: LlmConfig) => Promise<ProviderResolution> } = {},
): Promise<TopicAnswerResult> {
  const q = question.replace(/\s+/g, " ").trim();
  const base = { topicId, question: q };
  if (!q) return { ...base, ok: false, answer: null, provider: null, model: null, error: "请先输入问题。" };

  const db = openDatabase(config.databasePath);
  try {
    const repository = new Repository(db);
    const topic = repository.getTopic(topicId);
    if (!topic) return { ...base, ok: false, answer: null, provider: null, model: null, error: "话题不存在。" };

    const resolveImpl = options.resolveProviderImpl ?? resolveProvider;
    const resolved = await resolveImpl(config.llm ?? defaultLlmConfig());
    if (!resolved.provider) {
      return { ...base, ok: false, answer: null, provider: null, model: null, error: `没有可用的 LLM 后端。${resolved.reason}` };
    }

    const posts = repository.getTopicPosts(topicId, MAX_ANSWER_POSTS).map((post) => ({
      author: post.author_handle ? `@${post.author_handle}` : post.author_name,
      text: post.text,
    }));
    const template = readFileSync(resolve("prompts/topic-answer.md"), "utf8");
    const prompt = buildTopicAnswerPrompt(template, topic.title, posts, q);
    const result = await resolved.provider.complete({ prompt, expect: "markdown" });
    const provider = result.provider || resolved.provider.name;
    if (!result.ok) {
      return { ...base, ok: false, answer: null, provider, model: result.model ?? null, error: `模型调用失败：${result.error ?? "未知错误"}` };
    }
    const answer = (result.text ?? "").trim();
    if (!answer) {
      return { ...base, ok: false, answer: null, provider, model: result.model ?? null, error: "模型没有返回内容。" };
    }
    return { ...base, ok: true, answer, provider, model: result.model ?? null, error: null };
  } finally {
    db.close();
  }
}
