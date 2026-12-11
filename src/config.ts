import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  DEFAULT_INTERESTS_CONFIG,
  InterestsConfigSchema,
  type InterestsConfig,
} from "./domain/interest.js";

const CliHarnessSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  command: z.string().min(1),
  /** argv 模板。含 `{prompt}` 时提示词作为参数传入，否则走 stdin。 */
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  model: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
});

const HttpSchema = z.object({
  name: z.string().min(1).default("openai-compatible"),
  enabled: z.boolean().default(false),
  baseUrl: z.string().min(1),
  model: z.string().min(1),
  /** API key 只从环境变量读取；配置里写变量名，绝不写值。 */
  apiKeyEnv: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export const LlmSchema = z.object({
  /** auto = 按顺序探测；也可显式指定某个 harness/http 的 name。 */
  provider: z.string().min(1).default("auto"),
  model: z.string().min(1).default("default"),
  timeoutMs: z.number().int().positive().default(180_000),
  cliHarnesses: z.array(CliHarnessSchema).default([]),
  http: HttpSchema,
});

export type LlmConfig = z.infer<typeof LlmSchema>;
export type CliHarnessConfig = z.infer<typeof CliHarnessSchema>;
export type HttpLlmConfig = z.infer<typeof HttpSchema>;

const ConfigSchema = z.object({
  targetUniquePosts: z.number().int().positive(),
  maxScrolls: z.number().int().positive(),
  maxDurationMinutes: z.number().positive(),
  staleScrollLimit: z.number().int().positive(),
  /**
   * 自适应停止：单轮新增全局帖子数 <= 该值即视为“低产轮”，
   * 连续 staleScrollLimit 个低产轮就停（复用 stale_feed 停止原因）。
   * 默认 0 等于旧行为（只有完全无新增才算 stale）；设为 1 可避免“每轮只挤出一条、
   * 却硬滚到 maxScrolls”的浪费。
   */
  staleNewIdThreshold: z.number().int().nonnegative().default(0),
  scrollViewportRatio: z.number().positive().max(1),
  waitAfterScrollMs: z.number().int().nonnegative(),
  /** 进入主页后等待信息流（文章或时间线 tab）渲染的超时，单位毫秒。给 X 单页应用留出启动时间。 */
  renderWaitMs: z.number().int().positive().default(30_000),
  headless: z.boolean(),
  excludePromotedFromDigest: z.boolean(),
  /**
   * 只保留发布时间在此窗口内的帖子（单位小时）；0 表示关闭过滤。
   * For You 信息流会回溯到几天前的帖子，不设上限时「昨天发布、今天才看到」
   * 的内容会被当成今天的新发现沉淀成话题。判据用帖子的 published_at。
   */
  maxPostAgeHours: z.number().nonnegative().default(24),
  databasePath: z.string().min(1),
  browserProfilePath: z.string().min(1),
  /**
   * LLM 后端配置。项目不绑定任何 agent harness：Codex 只是默认预设之一，
   * 也可以用 DeepSeek / OpenAI 兼容 HTTP、Ollama、LM Studio 或任意本地 CLI。
   */
  llm: LlmSchema.optional(),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const path = resolve("config/default.json");
  const base: unknown = JSON.parse(readFileSync(path, "utf8"));
  return ConfigSchema.parse({ ...base as object, ...overrides });
}

/** 读取兴趣配置；文件缺失时回退到内置默认配置。 */
export function loadInterestsConfig(path = "config/interests.json"): InterestsConfig {
  const resolved = resolve(path);
  if (!existsSync(resolved)) return DEFAULT_INTERESTS_CONFIG;
  const raw: unknown = JSON.parse(readFileSync(resolved, "utf8"));
  return InterestsConfigSchema.parse(raw);
}

/** 校验并原子写入兴趣配置，避免并发写入产生半截 JSON。 */
export function saveInterestsConfig(config: InterestsConfig, path = "config/interests.json"): InterestsConfig {
  const parsed = InterestsConfigSchema.parse(config);
  const resolved = resolve(path);
  mkdirSync(dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, resolved);
  return parsed;
}

export { ConfigSchema, CliHarnessSchema, HttpSchema, InterestsConfigSchema };
export type { InterestsConfig };
