import { afterEach, describe, expect, it, vi } from "vitest";
import { extractJson, redactSecrets } from "../src/llm/provider.js";
import { OpenAiCompatibleProvider } from "../src/llm/openai-compatible.js";
import { resolveProvider } from "../src/llm/index.js";
import type { LlmConfig } from "../src/config.js";

/**
 * LLM 后端是「可插拔」的，所以这里只测协议边界：
 * - provider 选择逻辑（auto 探测 / 显式指定 / 全不可用）
 * - OpenAI 兼容后端的请求形状与失败降级
 * - 敏感信息脱敏
 * 不发起任何真实网络请求，也不调用任何真实的 agent CLI。
 */

const baseConfig = (overrides: Partial<LlmConfig> = {}): LlmConfig => ({
  provider: "auto",
  model: "default",
  timeoutMs: 5_000,
  cliHarnesses: [],
  http: { name: "test-http", enabled: false, baseUrl: "http://127.0.0.1:1/v1", model: "m" },
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("resolveProvider", () => {
  it("没有可用后端时返回 null 并给出原因", async () => {
    const resolved = await resolveProvider(baseConfig());
    expect(resolved.provider).toBeNull();
    expect(resolved.reason.length).toBeGreaterThan(0);
  });

  it("显式指定不存在的 provider 时返回 null 而不是回退到 auto", async () => {
    const resolved = await resolveProvider(baseConfig({ provider: "nope" }));
    expect(resolved.provider).toBeNull();
    expect(resolved.reason).toContain("nope");
  });

  it("HTTP 后端需要 apiKey 环境变量才算可用", async () => {
    const config = baseConfig({
      http: {
        name: "deepseek",
        enabled: true,
        baseUrl: "http://127.0.0.1:1/v1",
        model: "deepseek-chat",
        apiKeyEnv: "TEST_DEEPSEEK_KEY",
      },
    });

    vi.stubEnv("TEST_DEEPSEEK_KEY", "");
    expect((await resolveProvider(config)).provider).toBeNull();

    vi.stubEnv("TEST_DEEPSEEK_KEY", "sk-test");
    const resolved = await resolveProvider(config);
    expect(resolved.provider?.name).toBe("deepseek");
  });

  it("不需要 key 的本地模型（Ollama 之类）可直接可用", async () => {
    const config = baseConfig({
      http: { name: "ollama", enabled: true, baseUrl: "http://localhost:11434/v1", model: "qwen3" },
    });
    expect((await resolveProvider(config)).provider?.name).toBe("ollama");
  });
});

describe("OpenAiCompatibleProvider", () => {
  const provider = (apiKeyEnv?: string) =>
    new OpenAiCompatibleProvider({
      name: "test-http",
      baseUrl: "http://local.test/v1/",
      model: "deepseek-chat",
      apiKeyEnv,
      timeoutMs: 5_000,
    });

  it("发送单次补全请求，不挂工具、不传历史", async () => {
    const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), { status: 200 });
    });

    const result = await provider().complete({ prompt: "总结这段内容", expect: "json" });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("hello");
    expect(result.provider).toBe("test-http");
    expect(result.model).toBe("deepseek-chat");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://local.test/v1/chat/completions");
    const body = calls[0]!.body as { model: string; messages: unknown[]; tools?: unknown };
    expect(body.model).toBe("deepseek-chat");
    expect(body.messages).toEqual([{ role: "user", content: "总结这段内容" }]);
    // 不得挂载工具：模型不能借此产生副作用。
    expect(body.tools).toBeUndefined();
    // 不得携带 authorization。
    expect(calls[0]!.headers.authorization).toBeUndefined();
  });

  it("有 key 时放在 Authorization 头里，且只出现一次", async () => {
    vi.stubEnv("TEST_KEY", "sk-secret-value");
    let headers: Record<string, string> = {};
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      headers = init.headers as Record<string, string>;
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    });

    await provider("TEST_KEY").complete({ prompt: "x" });
    expect(headers.authorization).toBe("Bearer sk-secret-value");
  });

  it("HTTP 错误降级为 ok=false，并保留响应体供排查", async () => {
    vi.stubGlobal("fetch", async () => new Response("rate limited", { status: 429 }));
    const result = await provider().complete({ prompt: "x" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("429");
    expect(result.detail).toContain("rate limited");
  });

  it("模型返回空内容时判为失败而不是写入空卡片", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), { status: 200 }));
    const result = await provider().complete({ prompt: "x" });
    expect(result.ok).toBe(false);
  });

  it("网络异常时给出可读原因，不抛出", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("ECONNREFUSED"); });
    const result = await provider().complete({ prompt: "x" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("ECONNREFUSED");
  });

  it("缺少 key 环境变量时直接失败，不发出请求", async () => {
    let called = false;
    vi.stubGlobal("fetch", async () => { called = true; return new Response("{}"); });
    vi.stubEnv("MISSING_KEY", "");
    const result = await provider("MISSING_KEY").complete({ prompt: "x" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("MISSING_KEY");
    expect(called).toBe(false);
  });
});

describe("redactSecrets", () => {
  it("屏蔽常见密钥形态", () => {
    const text = "key sk-abcdef123456 token=abc123 api_key: xyz password=hunter2";
    const redacted = redactSecrets(text);
    expect(redacted).not.toContain("sk-abcdef123456");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).toContain("[redacted]");
  });

  it("限制长度，避免把整段响应写进数据库", () => {
    expect(redactSecrets("x".repeat(5000)).length).toBeLessThanOrEqual(2000);
  });
});

describe("extractJson", () => {
  it("能从代码块里取出 JSON", () => {
    const value = extractJson('说明文字\n```json\n{"whatItIs":"某事物"}\n```\n结尾');
    expect(value).toEqual({ whatItIs: "某事物" });
  });

  it("能从夹带解释的文本里取出 JSON", () => {
    expect(extractJson('好的，结果如下：{"a":1} 希望有帮助')).toEqual({ a: 1 });
  });

  it("无法解析时返回 null，由调用方降级", () => {
    expect(extractJson("完全没有 JSON")).toBeNull();
  });
});
