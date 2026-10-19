import { Command } from "commander";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "./config.js";
import { manualLogin } from "./browser/login.js";
import { hasXAuthCookie } from "./browser/session.js";
import type { StopReason } from "./domain/capture-run.js";
import { capture } from "./jobs/capture.js";
import { createDigest } from "./jobs/digest.js";
import { runDaily } from "./jobs/daily.js";
import { openDatabase } from "./db/index.js";
import { Repository } from "./db/repository.js";
import { localDateKey } from "./utils/time.js";

const program = new Command();
program.name("x-for-you-digest").description("只读采集 X For You 推荐流并生成本地日报").showHelpAfterError();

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
function dateOption(command: Command) { return command.option("--date <YYYY-MM-DD>", "日报日期，按本地时区分桶"); }

program.command("login").description("打开专用浏览器，由本人手工登录 X").action(async () => {
  try {
    await manualLogin(loadConfig().browserProfilePath);
  } catch (error) {
    console.error(`[错误] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
});

captureOptions(program.command("capture").description("有限量读取 For You 推荐流")).action(async (options) => {
  const config = loadConfig();
  const result = await capture(config, runOverrides(options));
  console.log(JSON.stringify(result, null, 2));
  reportStopHint(result.stopReason);
  if (result.status === "failed") process.exitCode = 1;
});

dateOption(program.command("digest").description("仅从 SQLite 为指定本地日期生成日报")).action(async (options) => {
  const result = await createDigest(loadConfig(), options.date ?? localDateKey());
  if (result.reportPath) console.log(`日报已写入：${result.reportPath}`);
});

dateOption(captureOptions(program.command("daily").description("采集一次并为当天有效数据生成日报"))).action(async (options) => {
  const result = await runDaily(loadConfig(), { ...runOverrides(options), date: options.date });
  console.log(`采集结束：${result.capture.stopReason}`);
  if (result.digest?.reportPath) console.log(`日报已写入：${result.digest.reportPath}`);
  reportStopHint(result.capture.stopReason);
  if (result.capture.status === "failed") process.exitCode = 1;
});

function reportStopHint(reason: StopReason): void {
  if (reason === "login_required") {
    console.error("未能读取 For You：X 未登录或登录状态已失效。请先运行 npm run login 完成登录，再重试。");
  } else if (reason === "challenge") {
    console.error("X 返回了验证/挑战页面，本次采集已停止。请本人在浏览器中检查账号状态；工具不会绕过验证或自动重试。");
  } else if (reason === "rate_limited") {
    console.error("X 返回限流提示，本次采集已停止。请稍后再试；工具不会重试或绕过限制。");
  }
}

program.command("doctor").description("检查本地运行环境并初始化 SQLite").action(() => doctor());
program.command("stats").description("显示本地采集统计").action(() => stats());

function doctor(): void {
  const config = loadConfig();
  let failed = false;
  const check = (name: string, ok: boolean, detail: string): void => {
    console.log(`${ok ? "[通过]" : "[注意]"} ${name}: ${detail}`);
    if (!ok && !["Codex CLI", "专用浏览器 Profile", "Playwright Chromium", "X 登录状态"].includes(name)) failed = true;
  };
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  check("Node.js", nodeMajor >= 20, `${process.versions.node}${nodeMajor >= 20 ? "" : "（需要 20 或更新版本）"}`);
  try { awaitableRequirePlaywright(); check("Playwright", true, "可导入"); } catch { check("Playwright", false, "依赖不可用，请 npm install"); }
  try {
    const { chromium } = awaitableRequirePlaywright();
    const executable = chromium.executablePath();
    check("Playwright Chromium", existsSync(executable), existsSync(executable) ? "浏览器文件存在" : "未安装；运行 npx playwright install chromium");
  } catch { check("Playwright Chromium", false, "Playwright 不可用"); }
  const dataDir = resolve("data");
  try { mkdirSync(dataDir, { recursive: true }); accessSync(dataDir, constants.W_OK); check("data 目录", true, "可写"); }
  catch { check("data 目录", false, "不可写"); }
  try { const db = openDatabase(config.databasePath); db.prepare("SELECT 1").get(); db.close(); check("SQLite", true, `${config.databasePath} 可打开且 schema 已初始化`); }
  catch (error) { check("SQLite", false, error instanceof Error ? error.message : String(error)); }
  check("Codex CLI", Boolean(spawnSync("codex", ["--version"], { encoding: "utf8" }).status === 0), "使用本机 Codex 登录状态生成日报");
  try { mkdirSync(resolve(config.browserProfilePath), { recursive: true, mode: 0o700 }); check("专用浏览器 Profile", true, config.browserProfilePath); }
  catch { check("专用浏览器 Profile", false, "目录不可创建"); }
  const loggedIn = hasXAuthCookie(config.browserProfilePath);
  check("X 登录状态", loggedIn, loggedIn
    ? "专用 Profile 中已有登录 Cookie"
    : "未检测到登录 Cookie；运行 npm run login 完成登录（只做本地 Cookie 检查，不访问 X）");
  if (failed) process.exitCode = 1;
}

function awaitableRequirePlaywright() {
  // Static import is intentionally avoided in doctor so the failure can be reported in the checklist.
  return playwrightModule;
}
import * as playwrightModule from "playwright";

function stats(): void {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  try {
    const data = new Repository(db).getStats();
    console.log(`数据库累计 Post：${data.totalPosts}\n累计 capture run：${data.totalRuns}`);
    console.log("最近采集：");
    for (const run of data.recentRuns) console.log(`  ${run.started_at} ${run.status} posts=${run.unique_posts} stop=${run.stop_reason ?? "-"}`);
    console.log("高频作者：");
    for (const author of data.topAuthors) console.log(`  @${author.author_handle ?? "unknown"}: ${author.count}`);
    console.log("Stop reason：");
    for (const reason of data.stopReasons) console.log(`  ${reason.stop_reason}: ${reason.count}`);
  } finally { db.close(); }
}

await program.parseAsync(process.argv);
