import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";
import type { ExtractedPost } from "../src/domain/post.js";
import { clusterTopics } from "../src/jobs/cluster.js";
import { createWeekly } from "../src/jobs/weekly.js";

// 综述会写 tmp/ 与 reports/。为了不污染工作区，用例里临时 chdir 到一个 mkdtemp 目录，
// 并把只读的 `src/`、`prompts/` 软链进去（openDatabase 和提示词都按 cwd 相对路径读取）。
// 数据库用绝对路径指向临时目录，绝不碰真实 data/。

const originalCwd = process.cwd();
const tempDirs: string[] = [];

/** 在临时目录里执行 body，结束后恢复 cwd 并删除临时目录。 */
async function inTempWorkspace(body: (dbPath: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "x-weekly-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "x.sqlite");
  // 只读依赖按原样软链进临时工作区，写入产物（tmp/、reports/）则留在临时目录里。
  for (const shared of ["src", "prompts"]) symlinkSync(join(originalCwd, shared), join(dir, shared), "dir");
  process.chdir(dir);
  try {
    await body(dbPath);
  } finally {
    process.chdir(originalCwd);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const ts = (date: string, time = "10:00:00"): string => new Date(`${date}T${time}`).toISOString();

const post = (tweetId: string, text: string, authorHandle = "author"): ExtractedPost => ({
  tweetId,
  authorHandle,
  authorName: authorHandle,
  text,
  canonicalUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
  publishedAt: null,
  isReply: false,
  isRepost: false,
  isQuote: false,
  isPromoted: false,
  hasImage: false,
  hasVideo: false,
});

const NODE = process.execPath;
const GONE = "definitely-not-a-real-command-for-tests";

function config(dbPath: string, llm: AppConfig["llm"]): AppConfig {
  return {
    targetUniquePosts: 200,
    maxScrolls: 80,
    maxDurationMinutes: 10,
    staleScrollLimit: 8,
    scrollViewportRatio: 0.82,
    waitAfterScrollMs: 0,
    headless: true,
    excludePromotedFromDigest: true,
    databasePath: dbPath,
    browserProfilePath: join(originalCwd, "data", "browser-profile"),
    llm,
  } as AppConfig;
}

const unavailableLlm = (): AppConfig["llm"] => ({
  provider: "auto",
  model: "test",
  timeoutMs: 2_000,
  cliHarnesses: [{ name: "ghost", enabled: true, command: GONE, args: [] }],
  http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
});

/** 在临时库里沉淀一个话题；必须在 inTempWorkspace 内调用。 */
function seedTopic(dbPath: string, startedAt = ts("2026-09-29")): void {
  const db = openDatabase(dbPath);
  try {
    const repo = new Repository(db);
    const runId = repo.createRun(startedAt);
    const posts = [
      post("1", "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。", "alice"),
      post("2", "GPT-5.2 supports 1M tokens now.", "bob"),
    ];
    posts.forEach((item, index) => repo.recordPost(runId, item, 0, index + 1, startedAt));
    repo.finishRun(runId, "completed", "target_reached", 1);
    clusterTopics(repo, runId, posts, new Date(startedAt));
  } finally {
    db.close();
  }
}

describe("createWeekly 的 reason 枚举", () => {
  it("窗口内没有话题时返回 no_topics，且不解析后端", async () => {
    await inTempWorkspace(async (dbPath) => {
      openDatabase(dbPath).close();
      const result = await createWeekly(config(dbPath, unavailableLlm()), { to: "2026-09-29" });

      expect(result.reason).toBe("no_topics");
      expect(result.topicCount).toBe(0);
      expect(result.reportPath).toBeNull();
      expect(result.provider, "没有话题时不会走到后端").toBeUndefined();
    });
  });

  it("有话题但没有可用后端时返回 llm_unavailable，并保留输入 JSON", async () => {
    await inTempWorkspace(async (dbPath) => {
      seedTopic(dbPath);
      const result = await createWeekly(config(dbPath, unavailableLlm()), { to: "2026-09-29" });

      expect(result.reason).toBe("llm_unavailable");
      expect(result.topicCount).toBe(1);
      expect(result.reportPath).toBeNull();
      expect(result.detail, "应给出可执行的原因").toBeTruthy();
      expect(result.inputPath, "输入 JSON 路径必须给出").toContain("review-");
    });
  });

  it("后端调用失败时返回 llm_failed，并带上错误原因", async () => {
    await inTempWorkspace(async (dbPath) => {
      seedTopic(dbPath);
      const llm: AppConfig["llm"] = {
        provider: "auto",
        model: "test-model",
        timeoutMs: 20_000,
        cliHarnesses: [{ name: "fail", enabled: true, command: NODE, args: ["-e", "process.exit(2)"] }],
        http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
      };
      const result = await createWeekly(config(dbPath, llm), { to: "2026-09-29" });

      expect(result.reason).toBe("llm_failed");
      expect(result.reportPath).toBeNull();
      expect(result.detail).toContain("退出码");
      expect(result.topicCount).toBe(1);
    });
  }, 30_000);

  it("后端成功时写报告并记录 provider / model", async () => {
    await inTempWorkspace(async (dbPath) => {
      seedTopic(dbPath);
      const llm: AppConfig["llm"] = {
        provider: "auto",
        model: "test-model",
        timeoutMs: 20_000,
        cliHarnesses: [{ name: "fake", enabled: true, command: NODE, args: ["-e", "process.stdout.write('# 周报\\n本周要点')"] }],
        http: { name: "http-test", enabled: false, baseUrl: "http://127.0.0.1:9/v1", model: "test" },
      };
      const result = await createWeekly(config(dbPath, llm), { to: "2026-09-29" });

      expect(result.reason).toBeUndefined();
      expect(result.reportPath).toBeTruthy();
      expect(result.provider).toBe("fake");
      expect(result.model).toBe("test-model");
    });
  }, 30_000);

  it("reason 不再出现旧的 codex_* 取值", async () => {
    await inTempWorkspace(async (dbPath) => {
      openDatabase(dbPath).close();
      const empty = await createWeekly(config(dbPath, unavailableLlm()), { to: "2026-09-29" });
      expect(empty.reason).not.toBe("codex_not_found");

      seedTopic(dbPath);
      const unavailable = await createWeekly(config(dbPath, unavailableLlm()), { to: "2026-09-29" });
      expect(unavailable.reason).not.toBe("codex_not_found");
      expect(["no_topics", "llm_unavailable", "llm_failed", undefined]).toContain(unavailable.reason);
    });
  });
});
