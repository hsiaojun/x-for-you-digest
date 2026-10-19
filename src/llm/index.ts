/**
 * Provider 工厂：把配置翻译成一个可用的 LLM 后端。
 *
 * 选择顺序：
 * 1. `llm.provider` 为具体名字时，只探测该后端（按 `cliHarnesses[].name` 或
 *    `http.name` 匹配）；
 * 2. `llm.provider === "auto"`（默认）时，按配置顺序探测 CLI harness，再探测 HTTP；
 * 3. 都不可用 -> 返回 null（不抛异常），由调用方优雅降级。
 *
 * 注意：探测只做「命令是否存在且 --version 正常退出 / 环境变量是否齐全」，
 * 不发真实补全请求，所以 `npm run llm` 与 `npm run doctor` 可以安全调用、不产生费用。
 */

import type { LlmConfig } from "../config.js";
import type { LlmProvider } from "./provider.js";
import { CliHarnessProvider, codexCliOptions, type CliHarnessOptions } from "./cli-harness.js";
import { OpenAiCompatibleProvider } from "./openai-compatible.js";

export interface ProviderResolution {
  provider: LlmProvider | null;
  /** 选择该 provider 的理由，用于 CLI 展示和 doctor 输出。 */
  reason: string;
}

export async function resolveProvider(config: LlmConfig): Promise<ProviderResolution> {
  const candidates = buildCandidates(config);
  if (config.provider !== "auto") {
    const chosen = candidates.find((candidate) => candidate.name === config.provider);
    if (!chosen) {
      // 区分三种情况，避免把「已配置但被禁用」说成「名字写错了」。
      const known = knownBackendNames(config);
      const reason = known.includes(config.provider)
        ? `后端「${config.provider}」已在配置中，但处于禁用状态（enabled: false）`
        : `配置的 provider「${config.provider}」没有对应实现；已配置的后端：${known.join("、") || "无"}`;
      return { provider: null, reason };
    }
    const available = await chosen.available();
    return {
      provider: available ? chosen : null,
      reason: available ? `${chosen.name} 可用` : `${chosen.name} 不可用（命令或环境变量缺失）`,
    };
  }

  for (const candidate of candidates) {
    if (await candidate.available()) {
      return { provider: candidate, reason: `自动选择 ${candidate.name}` };
    }
  }
  return {
    provider: null,
    reason: "没有可用的 LLM 后端；卡片与综述会跳过。运行 npm run doctor 查看原因",
  };
}

/** 配置里出现过的所有后端名（含被禁用的），用于给出更准确的错误信息。 */
function knownBackendNames(config: LlmConfig): string[] {
  const names = config.cliHarnesses.map((harness) => harness.name);
  if (config.http.name) names.push(config.http.name);
  return [...new Set(names)];
}

function buildCandidates(config: LlmConfig): LlmProvider[] {
  const candidates: LlmProvider[] = [];

  for (const harness of config.cliHarnesses) {
    if (!harness.enabled) continue;
    const options: CliHarnessOptions = {
      name: harness.name,
      command: harness.command,
      args: harness.args,
      env: harness.env,
      model: harness.model ?? config.model,
      timeoutMs: harness.timeoutMs ?? config.timeoutMs,
    };
    candidates.push(new CliHarnessProvider(options));
  }

  const http = config.http;
  if (http.enabled) {
    candidates.push(
      new OpenAiCompatibleProvider({
        name: http.name,
        baseUrl: http.baseUrl,
        model: http.model ?? config.model,
        apiKeyEnv: http.apiKeyEnv,
        timeoutMs: http.timeoutMs ?? config.timeoutMs,
        temperature: http.temperature,
        maxTokens: http.maxTokens,
        headers: http.headers,
      }),
    );
  }

  return candidates;
}

/**
 * 配置里没有 `llm` 段时的兜底（等价旧行为：Codex 只读）。
 *
 * 三处调用方（cli / enrich / weekly）以前各自复制了一份，容易漂移；统一放这里。
 */
export function defaultLlmConfig(): LlmConfig {
  return {
    provider: "auto",
    model: "codex-default",
    timeoutMs: 180_000,
    cliHarnesses: [
      {
        name: "codex",
        command: "codex",
        args: ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "-"],
        enabled: true,
      },
    ],
    http: {
      name: "openai-compatible",
      enabled: false,
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKeyEnv: "DEEPSEEK_API_KEY",
    },
  };
}

export { codexCliOptions };
