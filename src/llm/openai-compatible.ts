/**
 * OpenAI 兼容 HTTP provider。
 *
 * 覆盖绝大多数「用自己的 key / 本地模型」的场景：
 * - DeepSeek:      https://api.deepseek.com/v1      模型 deepseek-chat / deepseek-reasoner
 * - OpenAI:        https://api.openai.com/v1
 * - Ollama:        http://localhost:11434/v1        模型 qwen3、llama3 等
 * - LM Studio:     http://localhost:1234/v1
 * - 任意网关:       只要实现 POST /chat/completions
 *
 * 安全约束：
 * - 只发一次 chat/completions 请求，不挂工具、不传历史，模型无法产生副作用；
 * - API key 只从环境变量读取（配置里写变量名，不写值），绝不写入数据库或日志；
 * - 错误信息经过脱敏，避免把 key 回显到终端。
 */

import type { LlmProvider, LlmRequest, LlmResponse } from "./provider.js";
import { redactSecrets } from "./provider.js";

export interface OpenAiCompatibleOptions {
  name: string;
  baseUrl: string;
  model: string;
  /** 存放 API key 的环境变量名；为空表示不需要鉴权（本地模型常见）。 */
  apiKeyEnv?: string;
  timeoutMs: number;
  temperature?: number;
  maxTokens?: number;
  /** 额外请求头，例如某些网关需要特定 header。 */
  headers?: Record<string, string>;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;

  constructor(private readonly options: OpenAiCompatibleOptions) {
    this.name = options.name;
  }

  async available(): Promise<boolean> {
    if (!this.options.apiKeyEnv) return true;
    const value = process.env[this.options.apiKeyEnv];
    return typeof value === "string" && value.trim().length > 0;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const base = { provider: this.options.name, model: this.options.model };
    if (!(await this.available())) {
      return {
        ...base,
        ok: false,
        text: "",
        error: `缺少环境变量 ${this.options.apiKeyEnv}`,
      };
    }

    const url = `${this.options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(this.options.headers ?? {}),
    };
    const apiKey = this.options.apiKeyEnv ? process.env[this.options.apiKeyEnv] : undefined;
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    timer.unref?.();

    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: this.options.model,
          messages: [{ role: "user", content: request.prompt }],
          temperature: this.options.temperature ?? 0.2,
          max_tokens: this.options.maxTokens ?? 2000,
          stream: false,
        }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        return {
          ...base,
          ok: false,
          text: "",
          error: `HTTP ${response.status}`,
          detail: redactSecrets(body),
        };
      }

      const payload = (await response.json()) as {
        choices?: { message?: { content?: string | null } }[];
      };
      const text = payload.choices?.[0]?.message?.content ?? "";
      if (!text.trim()) {
        return { ...base, ok: false, text: "", error: "模型返回了空内容" };
      }
      return { ...base, ok: true, text };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = /aborted/i.test(message)
        ? `${this.options.name} 超过 ${Math.round(this.options.timeoutMs / 1000)} 秒未返回`
        : redactSecrets(message);
      return { ...base, ok: false, text: "", error: reason };
    } finally {
      clearTimeout(timer);
    }
  }
}
