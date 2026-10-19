/**
 * LLM 后端的统一接口。
 *
 * 项目不绑定任何一家 agent harness：Codex CLI 只是其中一种实现，同样可以使用
 * DeepSeek、OpenAI 兼容的 HTTP 服务、Ollama、LM Studio，或任意能把提示词
 * 送到模型并把文本拿回来的本地 CLI。
 *
 * 约束（来自 AGENTS.md）：这些调用只接收**不可信的帖子文本**，只能做文本归纳；
 * 不允许让模型执行工具、访问网络或读写文件。所以：
 * - CLI 后端默认以只读沙箱运行；
 * - HTTP 后端只发一次补全请求，不挂工具、不传会话历史。
 */

export interface LlmRequest {
  /** 完整提示词（已包含隔离后的不可信数据）。 */
  prompt: string;
  /** 期望模型产出的形状，仅用于提示实现方该如何取正文。 */
  expect?: "json" | "markdown";
}

export interface LlmResponse {
  ok: boolean;
  text: string;
  /** 实际使用的 provider/model，写入数据库便于追溯卡片来源。 */
  provider: string;
  model: string;
  /** ok=false 时的简短中文原因（面向用户，不含堆栈）。 */
  error?: string;
  /** 详细诊断信息（写入日志，不直接展示）。 */
  detail?: string;
}

export interface LlmProvider {
  readonly name: string;
  /** 该后端是否可用（例如 CLI 是否存在、必要环境变量是否齐全）。 */
  available(): Promise<boolean>;
  /** 执行一次纯文本补全。实现方不得重试，重试由上层按策略决定。 */
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/** 便于在错误信息里屏蔽可能被带出的敏感片段。 */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})/g, "[redacted]")
    .replace(/\b((?:api[_-]?key|token|authorization|password|secret)\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .slice(0, 2000);
}

/**
 * 从模型输出里宽松提取 JSON 对象。
 *
 * 各家模型都可能把 JSON 包在 ```json 代码块里，或在前后加一句解释；
 * 这里只做「找出最外层花括号」的容错，不做修复——修复失败由调用方降级。
 */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
