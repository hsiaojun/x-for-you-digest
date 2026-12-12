import { Command } from "commander";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig, loadInterestsConfig } from "./config.js";
import { manualLogin } from "./browser/login.js";
import { hasXAuthCookie } from "./browser/session.js";
import type { StopReason } from "./domain/capture-run.js";
import { capture } from "./jobs/capture.js";
import { classifyAll } from "./jobs/classify.js";
import { runDaily } from "./jobs/daily.js";
import { enrichTopics } from "./jobs/enrich.js";
import { createDailyBrief } from "./jobs/brief.js";
import { createWeekly } from "./jobs/weekly.js";
import { clusterTopics } from "./jobs/cluster.js";
import { openDatabase } from "./db/index.js";
import { Repository } from "./db/repository.js";
import { renderTopicDetail } from "./reports/markdown.js";
import { localDateKey } from "./utils/time.js";
import { defaultLlmConfig, resolveProvider } from "./llm/index.js";
import type { LlmConfig } from "./config.js";
import { renderRunHelp } from "./help.js";
import { startWeb } from "./web/server.js";

const program = new Command();
program.name("x-for-you-digest").description("把 X For You 推荐流沉淀成本地话题库，并产出中文简报").showHelpAfterError();

function captureOptions(command: Command) {
  return command
    .option("--target <count>", "本次采集的唯一帖子目标")
    .option("--max-scrolls <count>", "最大滚动次数")
    .option("--max-duration <minutes>", "最大采集时长（分钟）");
}
function numeric(value: string | undefined, option: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${option} 必须是正数。`);
  return parsed;
}
function positiveInteger(value: string | undefined, option: string): number | undefined {
  const parsed = numeric(value, option);
  if (parsed !== undefined && !Number.isInteger(parsed)) throw new Error(`${option} 必须是正整数。`);
  return parsed;
}
function runOverrides(options: { target?: string; maxScrolls?: string; maxDuration?: string }) {
  return {
    targetUniquePosts: positiveInteger(options.target, "--target"),
    maxScrolls: positiveInteger(options.maxScrolls, "--max-scrolls"),
    maxDurationMinutes: numeric(options.maxDuration, "--max-duration"),
  };
}
function dateOption(command: Command) { return command.option("--date <YYYY-MM-DD>", "报告日期，按本地时区分桶"); }
function withDb<T>(work: (repository: Repository) => T): T {
  const db = openDatabase(loadConfig().databasePath);
  try { return work(new Repository(db)); } finally { db.close(); }
}

program.command("login").description("打开专用浏览器，由本人手工登录 X").action(async () => {
  try {
    await manualLogin(loadConfig().browserProfilePath);
  } catch (error) {
    console.error(`[错误] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
});

captureOptions(program.command("capture").description("有限量读取 For You，并把帖子归并进话题库")).action(async (options) => {
  const result = await capture(loadConfig(), runOverrides(options));
  console.log(JSON.stringify(result, null, 2));
  reportStopHint(result.stopReason);
  if (result.status === "failed") process.exitCode = 1;
});

dateOption(program.command("brief").description("从话题库渲染当天的中文简报（不访问 X，不需要 LLM）")).action((options) => {
  const result = createDailyBrief(loadConfig(), options.date ?? localDateKey());
  if (result.topicCount === 0) {
    console.log(`简报已写入：${result.path}（当天还没有有效采集数据）`);
  } else {
    console.log(`简报已写入：${result.path}（${result.topicCount} 个话题，其中 ${result.newTopicCount} 个是新发现）`);
  }
});

program
  .command("enrich")
  .description("用本地 Codex 把话题归纳成卡片（是什么 / 为什么值得看 / 关键事实）")
  .option("--topic <id>", "只归纳指定话题 id，可重复", (value: string, previous: string[] = []) => [...previous, value], [] as string[])
  .option("--limit <count>", "本次最多归纳多少个话题", "20")
  .option("--min-posts <count>", "少于该帖子数的话题不归纳", "2")
  .option("--stale-hours <hours>", "卡片超过多少小时且话题有新帖时重新归纳", "24")
  .option("--force", "忽略已有卡片，强制重新归纳")
  .option("--dry-run", "只把提示词写到 tmp/，不调用 Codex")
  .action(async (options) => {
    const config = loadConfig();
    const db = openDatabase(config.databasePath);
    try {
      const report = await enrichTopics(new Repository(db), config, {
        topicIds: options.topic.length > 0 ? options.topic.map((id: string) => Number(id)) : undefined,
        limit: Number(options.limit),
        minPosts: Number(options.minPosts),
        staleAfterHours: Number(options.staleHours),
        force: Boolean(options.force),
        dryRun: Boolean(options.dryRun),
        autoExpandInterests: !options.dryRun,
      });
      for (const outcome of report.outcomes) {
        const suffix = outcome.reason ? `（${outcome.reason}）` : "";
        console.log(`[${outcome.status}] #${outcome.topicId} ${outcome.title}${suffix}`);
      }
      console.log(`归纳完成：更新 ${report.updated}，跳过 ${report.skipped}，失败 ${report.failed}`);
      if (report.usedProvider) console.log(`后端：${report.usedProvider}（${report.usedModel}）`);
      if (report.unavailableReason) console.log(`没有可用后端：${report.unavailableReason}`);
      if (report.dryRunInputDir) console.log(`提示词已写入：${report.dryRunInputDir}`);
    } finally {
      db.close();
    }
  });

program
  .command("review")
  .description("用本地 Codex 生成区间综述（默认最近 7 天）")
  .option("--days <count>", "回溯天数", "7")
  .option("--to <YYYY-MM-DD>", "窗口结束日期，默认今天")
  .action(async (options) => {
    const result = await createWeekly(loadConfig(), { days: Number(options.days), to: options.to ?? localDateKey() });
    if (result.reportPath) console.log(`综述已写入：${result.reportPath}（${result.topicCount} 个话题，由 ${result.provider}/${result.model} 生成）`);
    else if (result.reason === "no_topics") console.log("该窗口内没有话题数据，先运行 npm run capture。");
    else if (result.reason === "llm_unavailable") {
      console.log(`综述输入已写入：${result.inputPath}\n没有可用的 LLM 后端：${result.detail ?? ""}\n运行 npm run llm 查看如何配置。`);
    } else if (result.reason === "llm_failed") {
      console.log(`综述输入已写入：${result.inputPath}\n综述生成失败（${result.detail ?? "详见 logs/"}）。修好后可重新运行：npm run review -- --to ${result.to}`);
      process.exitCode = 1;
    }
  });

program
  .command("topic <idOrSlug>")
  .description("查看一个话题的完整卡片、时间线与相关帖子")
  .action((idOrSlug: string) => {
    const detail = withDb((repository) => {
      const topic = /^\d+$/.test(idOrSlug) ? repository.getTopic(Number(idOrSlug)) : repository.getTopicBySlug(idOrSlug);
      return topic ? { topic, posts: repository.getTopicPosts(topic.id, 10), authors: repository.getTopicAuthors(topic.id) } : null;
    });
    if (!detail) {
      console.error(`未找到话题：${idOrSlug}`);
      process.exitCode = 1;
      return;
    }
    console.log(renderTopicDetail(detail.topic, detail.posts, detail.authors));
  });

program
  .command("library")
  .description("列出话题库（默认按最近活跃排序）")
  .option("--status <status>", "active / quiet / dormant")
  .option("--days <count>", "只看最近 N 天出现过的话题")
  .option("--limit <count>", "最多显示多少个", "30")
  .action((options) => {
    const topics = withDb((repository) =>
      repository.listTopics({
        status: options.status,
        sinceDays: options.days ? Number(options.days) : undefined,
        limit: Number(options.limit),
      }),
    );
    if (topics.length === 0) {
      console.log("话题库还是空的。先运行 npm run capture。");
      return;
    }
    console.log("ID   状态     帖子  推荐  首次发现     最近出现     话题");
    for (const topic of topics) {
      const card = topic.card_json ? "✓" : " ";
      console.log(
        `${String(topic.id).padEnd(4)} ${topic.status.padEnd(8)} ${String(topic.post_count).padStart(4)} ${String(topic.observation_count).padStart(5)}  ${topic.discovered_on}  ${topic.last_observed_on}  ${card} ${topic.title}`,
      );
    }
  });

program
  .command("search <query>")
  .description("在本地话题库里检索历史内容（不访问 X）")
  .option("--limit <count>", "最多返回多少条帖子", "20")
  .action((query: string, options) => {
    const results = withDb((repository) => repository.searchPosts(query, Number(options.limit)));
    if (results.length === 0) {
      console.log(`没有找到与「${query}」相关的历史帖子。`);
      return;
    }
    for (const post of results) {
      const author = post.authorHandle ? `@${post.authorHandle}` : "未知作者";
      const flat = (post.text ?? "（无正文）").replace(/\s+/g, " ").slice(0, 140);
      console.log(`${author} · ${post.firstSeenAt.slice(0, 10)}\n  ${flat}\n  ${post.canonicalUrl}`);
    }
  });

program
  .command("merge <target> <sources...>")
  .description("手动合并话题（例如中英文把同一件事拆成了两个话题），合并后自动学习")
  .action((target: string, sources: string[]) => {
    const resolved = withDb((repository) => {
      const lookup = (idOrSlug: string) =>
        /^\d+$/.test(idOrSlug) ? repository.getTopic(Number(idOrSlug)) : repository.getTopicBySlug(idOrSlug);
      const targetTopic = lookup(target);
      if (!targetTopic) return { error: `未找到目标话题：${target}` } as const;
      const sourceIds: number[] = [];
      for (const source of sources) {
        const topic = lookup(source);
        if (!topic) return { error: `未找到源话题：${source}` } as const;
        sourceIds.push(topic.id);
      }
      const moved = repository.mergeTopics(targetTopic.id, sourceIds);
      const merged = repository.getTopic(targetTopic.id);
      return { moved, title: merged?.title ?? targetTopic.title, posts: merged?.post_count ?? 0 } as const;
    });
    if ("error" in resolved) {
      console.error(resolved.error);
      process.exitCode = 1;
      return;
    }
    console.log(`已合并：${resolved.moved} 条帖子迁移，话题现在有 ${resolved.posts} 条帖子、标题「${resolved.title}」`);
  });

program
  .command("recluster")
  .description("清空话题归属并重新聚类（帖子本身不删除）")
  .option("--rebuild-terms", "同时重建关键词倒排表")
  .action((options) => {
    const config = loadConfig();
    const db = openDatabase(config.databasePath);
    try {
      const repository = new Repository(db);
      repository.resetClusters(Boolean(options.rebuildTerms));
      const posts = repository.getAllPosts();
      // 重建不是一次采集：不写 capture_runs、不写生命周期事件，并回填发现日期，
      // 否则统计和「今天新发现」会被这次维护操作污染。
      const result = clusterTopics(repository, null, posts, new Date(), {
        emitEvents: false,
        preserveDiscoveryDate: true,
      });
      console.log(`重新聚类完成：${posts.length} 条帖子 → ${result.topicIds.length} 个话题（新归属 ${result.assigned} 条）`);
      if (options.rebuildTerms) console.log("关键词倒排表已一并重建。");
      console.log("话题卡片已在重建中丢弃，需要时运行：npm run enrich -- --force");
    } finally {
      db.close();
    }
  });

program
  .command("classify")
  .description("按个性化兴趣配置对全部历史推文与话题重新分类打标（不访问 X，不改话题卡片）")
  .action(() => {
    const config = loadConfig();
    const interestsConfig = loadInterestsConfig();
    const db = openDatabase(config.databasePath);
    try {
      const report = classifyAll(new Repository(db), interestsConfig);
      console.log(
        `兴趣分类完成：共 ${report.totalPosts} 条推文（命中 ${report.matchedPosts} 条，未命中保留 ${report.unmatchedPosts} 条），` +
          `覆盖 ${report.matchedTopics}/${report.totalTopics} 个话题。`,
      );
      if (report.categoryCounts.length > 0) {
        console.log("\n分类命中分布：");
        for (const item of report.categoryCounts) {
          console.log(
            `  [${item.priority}] ${item.name} (${item.categoryId}): ${item.topicCount} 个话题 · ${item.postCount} 条推文`,
          );
        }
      }
    } finally {
      db.close();
    }
  });

dateOption(captureOptions(program.command("daily").description("采集 → 归并话题 → 生成卡片 → 渲染当天简报"))).action(async (options) => {
  const result = await runDaily(loadConfig(), { ...runOverrides(options), date: options.date });
  console.log(`采集结束：${result.capture.stopReason}`);
  if (result.capture.skippedStalePosts > 0) {
    console.log(`旧帖过滤：跳过 ${result.capture.skippedStalePosts} 条发布时间超过 ${loadConfig().maxPostAgeHours} 小时的帖子`);
  }
  const topics = result.capture.topics;
  console.log(`话题归并：${topics.topicIds.length} 个话题（新增 ${topics.newTopics}，重新活跃 ${topics.resurfaced}）`);
  if (result.enrich) console.log(`卡片归纳：更新 ${result.enrich.updated}，跳过 ${result.enrich.skipped}，失败 ${result.enrich.failed}`);
  if (result.brief) console.log(`简报已写入：${result.brief.path}`);
  reportStopHint(result.capture.stopReason);
  if (result.capture.status === "failed") process.exitCode = 1;
});

program
  .command("web")
  .description("启动本地网页版：点按钮采集、按类浏览、查看原始链接与汇总")
  .option("--port <port>", "监听端口（默认 4317；被占用会自动往后找）")
  .option("--no-open", "启动后不自动打开浏览器")
  .action(async (options: { port?: string; open?: boolean }) => {
    try {
      const port = options.port ? positiveInteger(options.port, "--port") : undefined;
      await startWeb({ port, open: options.open !== false });
    } catch (error) {
      console.error(`[错误] ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });

program
  .command("llm")
  .description("显示当前 LLM 后端配置与可用性（不产生任何模型调用）")
  .action(async () => {
    const config = loadConfig();
    const llm = config.llm;
    if (!llm) {
      console.log("配置中没有 llm 段，将使用内置的 Codex 预设（等价旧行为）。");
    } else {
      console.log(`provider 设置：${llm.provider}`);
      console.log(`默认模型：${llm.model}　超时：${Math.round(llm.timeoutMs / 1000)} 秒`);
      console.log("\nCLI harness：");
      if (llm.cliHarnesses.length === 0) console.log("  （无）");
      for (const harness of llm.cliHarnesses) {
        const flag = harness.enabled ? "启用" : "停用";
        console.log(`  [${flag}] ${harness.name}: ${harness.command} ${harness.args.join(" ")}`);
      }
      console.log("\nHTTP 后端：");
      const http = llm.http;
      const flag = http.enabled ? "启用" : "停用";
      console.log(`  [${flag}] ${http.name}: ${http.baseUrl}　模型 ${http.model}${http.apiKeyEnv ? `　key 来自 $${http.apiKeyEnv}` : "　无需 key"}`);
      if (http.apiKeyEnv && http.enabled) {
        const present = Boolean(process.env[http.apiKeyEnv]?.trim());
        console.log(`  环境变量 ${http.apiKeyEnv}：${present ? "已设置" : "未设置"}`);
      }
    }
    const resolved = await resolveProvider(llm ?? defaultLlmConfig());
    console.log(`\n结论：${resolved.provider ? `将使用 ${resolved.provider.name}` : "没有可用后端"}（${resolved.reason}）`);
  });

program.command("doctor").description("检查本地运行环境并初始化 SQLite").action(() => doctor());
program.command("stats").description("显示本地采集与话题库统计").action(() => stats());

program.command("help").description("列出本项目的 npm run 命令及中文释义").action(() => console.log(renderRunHelp()));

function reportStopHint(reason: StopReason): void {
  if (reason === "login_required") {
    console.error("未能读取 For You：X 未登录或登录状态已失效。请先运行 npm run login 完成登录，再重试。");
  } else if (reason === "challenge") {
    console.error("X 返回了验证/挑战页面，本次采集已停止。请本人在浏览器中检查账号状态；工具不会绕过验证或自动重试。");
  } else if (reason === "rate_limited") {
    console.error("X 返回限流提示，本次采集已停止。请稍后再试；工具不会重试或绕过限制。");
  }
}

function doctor(): void {
  const config = loadConfig();
  let failed = false;
  const check = (name: string, ok: boolean, detail: string): void => {
    console.log(`${ok ? "[通过]" : "[注意]"} ${name}: ${detail}`);
    if (!ok && !["LLM 后端", "专用浏览器 Profile", "Playwright Chromium", "X 登录状态"].includes(name)) failed = true;
  };
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  check("Node.js", nodeMajor >= 20, `${process.versions.node}${nodeMajor >= 20 ? "" : "（需要 20 或更新版本）"}`);
  try { playwrightModule; check("Playwright", true, "可导入"); } catch { check("Playwright", false, "依赖不可用，请 npm install"); }
  try {
    const executable = playwrightModule.chromium.executablePath();
    check("Playwright Chromium", existsSync(executable), existsSync(executable) ? "浏览器文件存在" : "未安装；运行 npx playwright install chromium");
  } catch { check("Playwright Chromium", false, "Playwright 不可用"); }
  const dataDir = resolve("data");
  try { mkdirSync(dataDir, { recursive: true }); accessSync(dataDir, constants.W_OK); check("data 目录", true, "可写"); }
  catch { check("data 目录", false, "不可写"); }
  try { const db = openDatabase(config.databasePath); db.prepare("SELECT 1").get(); db.close(); check("SQLite", true, `${config.databasePath} 可打开且 schema 已初始化`); }
  catch (error) { check("SQLite", false, error instanceof Error ? error.message : String(error)); }
  const llmConfig = loadConfig().llm ?? defaultLlmConfig();
  const anyCli = llmConfig.cliHarnesses.filter((harness) => harness.enabled);
  const cliStatus = anyCli.map((harness) => {
    const ok = spawnSync(harness.command, ["--version"], { encoding: "utf8" }).status === 0;
    return `${harness.name}${ok ? " 可用" : " 不可用"}`;
  });
  const httpReady = llmConfig.http.enabled && (!llmConfig.http.apiKeyEnv || Boolean(process.env[llmConfig.http.apiKeyEnv]?.trim()));
  check(
    "LLM 后端",
    anyCli.length > 0 || httpReady,
    [...cliStatus, llmConfig.http.enabled ? `${llmConfig.http.name}${httpReady ? " 已配置" : " 缺少 key"}` : null]
      .filter(Boolean)
      .join("；") || "未配置任何后端；运行 npm run llm 查看",
  );
  try { mkdirSync(resolve(config.browserProfilePath), { recursive: true, mode: 0o700 }); check("专用浏览器 Profile", true, config.browserProfilePath); }
  catch { check("专用浏览器 Profile", false, "目录不可创建"); }
  const loggedIn = hasXAuthCookie(config.browserProfilePath);
  check("X 登录状态", loggedIn, loggedIn
    ? "专用 Profile 中已有登录 Cookie"
    : "未检测到登录 Cookie；运行 npm run login 完成登录（只做本地 Cookie 检查，不访问 X）");
  if (failed) process.exitCode = 1;
}
import * as playwrightModule from "playwright";

function stats(): void {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  try {
    const data = new Repository(db).getStats();
    console.log(`数据库累计 Post：${data.totalPosts}\n累计 capture run：${data.totalRuns}`);
    console.log(`话题库：${data.totalTopics} 个话题（${data.activeTopics} 个近期活跃）`);
    if (data.totalTopics > 0) {
      // 用 observation_count 求和算真实平均：它统计的是“被推荐次数”，不是帖子数。
      const average = data.totalObservations / data.totalTopics;
      console.log(`平均每个话题被推荐：${average.toFixed(1)} 次（累计 ${data.totalObservations} 次 / ${data.totalTopics} 个话题）`);
    }
    console.log("最近采集：");
    for (const run of data.recentRuns) console.log(`  ${run.started_at} ${run.status} posts=${run.unique_posts} stop=${run.stop_reason ?? "-"}`);
    console.log("高频作者：");
    for (const author of data.topAuthors) console.log(`  @${author.author_handle ?? "unknown"}: ${author.count}`);
    console.log("Stop reason：");
    for (const reason of data.stopReasons) console.log(`  ${reason.stop_reason}: ${reason.count}`);
  } finally { db.close(); }
}

await program.parseAsync(process.argv);
