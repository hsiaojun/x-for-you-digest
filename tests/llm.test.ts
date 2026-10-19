import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmConfig } from "../src/config.js";
import { CliHarnessProvider } from "../src/llm/cli-harness.js";
import { resolveProvider } from "../src/llm/index.js";
import { extractJson, redactSecrets } from "../src/llm/provider.js";

// 这里所有用例都不访问真实网络、不调用真实 codex：
// - CLI 后端用 node 本身当「假 harness」；
// - HTTP 后端用 vi.stubGlobal("fetch", ...) 拦截。

const NODE = process.execPath;

function llmConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    provider: "auto",
    model: "test-model",
    timeoutMs: 10_000,
    cliHarnesses: [],
    http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "http-model" },
    ...overrides,
  };
}

/** 可用的假 harness：用 node 执行 `-e` 脚本。 */
function fakeHarness(name: string, script: string, args?: string[]) {
  return { name, enabled: true, command: NODE, args: args ?? ["-e", script] };
}

const GONE = "definitely-not-a-real-command-for-tests";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.TEST_LLM_KEY;
});

describe("脱敏与 JSON 提取（接线检查）", () => {
  // 详细矩阵在 llm-provider.test.ts；这里只确保 enrich/weekly 依赖的两个 helper 行为不变。
  it("redactSecrets 抹掉 key 并限制长度", () => {
    expect(redactSecrets("sk-abcdefgh12345678")).toBe("[redacted]");
    expect(redactSecrets("api_key: supersecret123")).toContain("[redacted]");
    expect(redactSecrets("x".repeat(5000)).length).toBe(2000);
    expect(redactSecrets("普通文本")).toBe("普通文本");
  });

  it("extractJson 对代码块与裸 JSON 都可用，畸形输入返回 null", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson("没有 JSON")).toBeNull();
  });
});

describe("CliHarnessProvider", () => {
  it("走 stdin 传提示词，返回 stdout", async () => {
    const provider = new CliHarnessProvider({
      name: "fake",
      command: NODE,
      args: ["-e", "process.stdin.on('data', (d) => process.stdout.write('ECHO:' + d))"],
      model: "fake-model",
      timeoutMs: 10_000,
    });

    expect(await provider.available(), "node 一定存在").toBe(true);
    const response = await provider.complete({ prompt: "hello" });
    expect(response).toMatchObject({ ok: true, text: "ECHO:hello", provider: "fake", model: "fake-model" });
  });

  it("args 含 {prompt} 时提示词作为参数传入", async () => {
    const provider = new CliHarnessProvider({
      name: "fake",
      command: NODE,
      args: ["-e", "process.stdout.write('ARG:' + process.argv[1])", "{prompt}"],
      model: "fake-model",
      timeoutMs: 10_000,
    });

    const response = await provider.complete({ prompt: "hi there" });
    expect(response.ok).toBe(true);
    expect(response.text).toBe("ARG:hi there");
  });

  it("命令不存在时 available() 为 false，complete() 返回中文原因", async () => {
    const provider = new CliHarnessProvider({ name: "ghost", command: GONE, args: [], model: "m", timeoutMs: 2_000 });

    expect(await provider.available()).toBe(false);
    const response = await provider.complete({ prompt: "x" });
    expect(response.ok).toBe(false);
    expect(response.text).toBe("");
    expect(response.error).toContain("未找到命令");
  });

  it("非零退出码视为失败，并保留 stderr 到 detail", async () => {
    const provider = new CliHarnessProvider({
      name: "fail",
      command: NODE,
      args: ["-e", "process.stderr.write('boom'); process.exit(3)"],
      model: "m",
      timeoutMs: 10_000,
    });

    const response = await provider.complete({ prompt: "x" });
    expect(response.ok).toBe(false);
    expect(response.error).toContain("退出码 3");
    expect(response.detail).toContain("boom");
  });

  it("没有任何输出视为失败", async () => {
    const provider = new CliHarnessProvider({ name: "silent", command: NODE, args: ["-e", "process.exit(0)"], model: "m", timeoutMs: 10_000 });

    const response = await provider.complete({ prompt: "x" });
    expect(response.ok).toBe(false);
    expect(response.error).toContain("没有输出");
  });
});

describe("resolveProvider", () => {
  it("auto 模式按 cliHarnesses 顺序探测，选第一个可用的", async () => {
    const resolved = await resolveProvider(llmConfig({
      cliHarnesses: [
        { ...fakeHarness("ghost", ""), command: GONE },
        fakeHarness("second", "process.stdout.write('ok')"),
      ],
    }));

    expect(resolved.provider?.name, "跳过不可用的第一个").toBe("second");
    expect(resolved.reason).toContain("second");
  });

  it("auto 模式下全部不可用返回 null 且 reason 非空", async () => {
    const resolved = await resolveProvider(llmConfig({
      cliHarnesses: [{ ...fakeHarness("ghost", ""), command: GONE }],
      http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "m" },
    }));

    expect(resolved.provider).toBeNull();
    expect(resolved.reason.length).toBeGreaterThan(0);
    expect(resolved.reason).toContain("没有可用");
  });

  it("没有任何后端时返回 null", async () => {
    const resolved = await resolveProvider(llmConfig());
    expect(resolved.provider).toBeNull();
    expect(resolved.reason.length).toBeGreaterThan(0);
  });

  it("跳过 enabled=false 的 harness", async () => {
    const resolved = await resolveProvider(llmConfig({
      cliHarnesses: [{ ...fakeHarness("disabled", "process.stdout.write('no')"), enabled: false }],
    }));

    expect(resolved.provider).toBeNull();
  });

  it("显式指定 provider 时只探测这一个", async () => {
    const resolved = await resolveProvider(llmConfig({
      provider: "second",
      cliHarnesses: [
        { ...fakeHarness("ghost", ""), command: GONE },
        fakeHarness("second", "process.stdout.write('ok')"),
        fakeHarness("third", "process.stdout.write('ok')"),
      ],
    }));

    expect(resolved.provider?.name).toBe("second");
    expect(resolved.reason).toContain("second");
  });

  it("显式指定的 provider 不可用时返回 null 并说明原因", async () => {
    const resolved = await resolveProvider(llmConfig({
      provider: "ghost",
      cliHarnesses: [{ ...fakeHarness("ghost", ""), command: GONE }],
    }));

    expect(resolved.provider).toBeNull();
    expect(resolved.reason).toContain("ghost");
    expect(resolved.reason).toContain("不可用");
  });

  it("显式指定不存在的 name 时返回 null", async () => {
    const resolved = await resolveProvider(llmConfig({
      provider: "does-not-exist",
      cliHarnesses: [fakeHarness("real", "process.stdout.write('ok')")],
    }));

    expect(resolved.provider).toBeNull();
    expect(resolved.reason).toContain("does-not-exist");
    expect(resolved.reason).toContain("没有对应实现");
  });

  it("auto 下 harness 都不可用时退回 HTTP 后端", async () => {
    vi.stubEnv("TEST_LLM_KEY", "k");
    const resolved = await resolveProvider(llmConfig({
      cliHarnesses: [{ ...fakeHarness("ghost", ""), command: GONE }],
      http: { name: "http-test", enabled: true, baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKeyEnv: "TEST_LLM_KEY" },
    }));

    expect(resolved.provider?.name).toBe("http-test");
  });

  it("HTTP 后端缺少环境变量时不算可用", async () => {
    delete process.env.TEST_LLM_KEY;
    const resolved = await resolveProvider(llmConfig({
      http: { name: "http-test", enabled: true, baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKeyEnv: "TEST_LLM_KEY" },
    }));

    expect(resolved.provider).toBeNull();
  });

  it("显式指定 HTTP 后端时不需要 CLI harness", async () => {
    vi.stubEnv("TEST_LLM_KEY", "k");
    const resolved = await resolveProvider(llmConfig({
      provider: "http-test",
      http: { name: "http-test", enabled: true, baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKeyEnv: "TEST_LLM_KEY" },
    }));

    expect(resolved.provider?.name).toBe("http-test");
  });

  it("探测过程不发真实请求（HTTP 后端可用即可，不触发 fetch）", async () => {
    vi.stubEnv("TEST_LLM_KEY", "k");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await resolveProvider(llmConfig({
      http: { name: "http-test", enabled: true, baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKeyEnv: "TEST_LLM_KEY" },
    }));

    expect(fetchMock, "doctor 只探测可用性，不产生调用费用").not.toHaveBeenCalled();
  });
});
