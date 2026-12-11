import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { BrowserContext } from "playwright";
import type { AppConfig } from "../config.js";
import { loadInterestsConfig } from "../config.js";
import { openPersistentContext } from "../browser/context.js";
import { extractPosts } from "../browser/extractor.js";
import { acquireBrowserProfileLock } from "../browser/lock.js";
import { detectStopCondition, goToForYou, waitForTimelineRender } from "../browser/x-home.js";
import { scrollFeed } from "../browser/scroller.js";
import type { CaptureState, StopReason } from "../domain/capture-run.js";
import { captureStatusFor, isLowYieldScroll, nextStaleCount, stopReasonFor } from "../domain/capture-run.js";
import type { ExtractedPost } from "../domain/post.js";
import { maxAgeMsFromHours, partitionByAge } from "../domain/post-age.js";
import type { ClusterResult } from "./cluster.js";
import { clusterTopics } from "./cluster.js";
import { classifyPostsBatch } from "./classify.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { log } from "../utils/logger.js";

export interface CaptureResult {
  runId: number;
  status: "completed" | "failed" | "interrupted";
  stopReason: StopReason;
  uniquePosts: number;
  globallyNewPosts: number;
  scrollCount: number;
  /** 因发布时间过旧而被跳过的帖子总数（不写库，只计数）。 */
  skippedStalePosts: number;
  topics: ClusterResult;
}

/** 采集进度快照，供网页进度条轮询（只在服务端内存里，不落库）。 */
export interface CaptureProgress {
  uniquePosts: number;
  scrollCount: number;
  elapsedMs: number;
  staleScrolls: number;
}

export interface CaptureHooks {
  /** 每轮滚动后回调一次，用于网页实时进度条。 */
  onProgress?: (progress: CaptureProgress) => void;
}

export async function capture(
  config: AppConfig,
  overrides: Partial<Pick<AppConfig, "targetUniquePosts" | "maxScrolls" | "maxDurationMinutes">> = {},
  hooks: CaptureHooks = {},
): Promise<CaptureResult> {
  const settings = { ...config, ...overrides };
  mkdirSync(dirname(resolve(settings.databasePath)), { recursive: true });
  mkdirSync(resolve(settings.browserProfilePath), { recursive: true, mode: 0o700 });
  const releaseLock = acquireBrowserProfileLock();
  const db = openDatabase(settings.databasePath);
  const repository = new Repository(db);
  const runId = repository.createRun();
  const startedAt = Date.now();
  let context: BrowserContext | null = null;
  let scrollCount = 0;
  let interrupted = false;
  let finished = false;
  let stopReason: StopReason = "page_failure";
  let uniquePosts = 0;
  let globallyNewPosts = 0;
  let skippedStalePosts = 0;
  // For You 会回溯到几天前的帖子；不设上限时「昨天发布、今天才看到」的内容
  // 会被当成今天的新发现沉淀成话题，简报里混进一批旧闻。
  const maxPostAgeMs = maxAgeMsFromHours(settings.maxPostAgeHours);
  const interestsConfig = loadInterestsConfig();

  // 话题归并是“采集的一部分”，不是采集后的独立步骤：
  // Ctrl+C 中断时，已经看到的帖子也必须沉淀成话题，否则这批数据就白看了。
  const topics: ClusterResult = { assigned: 0, newTopics: 0, updatedTopics: 0, discovered: 0, resurfaced: 0, surging: 0, topicIds: [] };
  const clusterBatch = (posts: ExtractedPost[]): void => {
    if (posts.length === 0) return;
    let batchTopicIds: number[] = [];
    try {
      const result = clusterTopics(repository, runId, posts);
      topics.assigned += result.assigned;
      topics.newTopics += result.newTopics;
      topics.updatedTopics += result.updatedTopics;
      topics.discovered += result.discovered;
      topics.resurfaced += result.resurfaced;
      topics.surging += result.surging;
      batchTopicIds = result.topicIds;
      for (const id of result.topicIds) if (!topics.topicIds.includes(id)) topics.topicIds.push(id);
    } catch (error) {
      // 聚类失败不能让已采集的帖子丢失：记录后继续采集。
      log(`run=${runId} 话题归并失败：${safeError(error)}`);
    }
    try {
      classifyPostsBatch(repository, posts, interestsConfig, batchTopicIds);
    } catch (error) {
      // 兴趣打标失败同样不能中断采集流程。
      log(`run=${runId} 兴趣分类失败：${safeError(error)}`);
    }
  };

  const onInterrupt = (): void => { interrupted = true; };
  process.once("SIGINT", onInterrupt);
  try {
    context = await openPersistentContext(settings.browserProfilePath, settings.headless);
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const gate = await detectStopCondition(page);
    if (gate) { stopReason = gate; finished = true; }
    else {
      // X 是单页应用：goto(domcontentloaded) 回来时信息流常常还没挂上 DOM。
      // 先等时间线渲染，超时再复查是不是被踢到登录/挑战屏——否则会把“渲染慢”误报成 page_failure。
      if (!await waitForTimelineRender(page, settings.renderWaitMs)) {
        const retryGate = await detectStopCondition(page);
        if (retryGate) { stopReason = retryGate; finished = true; }
        else if (!await goToForYou(page)) { stopReason = "page_failure"; finished = true; }
      }
    }
    let staleScrolls = 0;
    hooks.onProgress?.({ uniquePosts, scrollCount, elapsedMs: 0, staleScrolls: 0 });

    while (!finished) {
      if (interrupted) { stopReason = "interrupted"; finished = true; break; }
      const pageStop = await detectStopCondition(page);
      if (pageStop) { stopReason = pageStop; finished = true; break; }
      let extracted;
      try { extracted = await extractPosts(page); }
      catch (error) { throw new Error(`读取当前信息流 DOM 失败：${errorMessage(error)}`); }
      const { fresh, stale } = partitionByAge(extracted, maxPostAgeMs, Date.now());
      skippedStalePosts += stale.length;
      let newInThisScroll = 0;
      for (const [position, post] of fresh.entries()) {
        const result = repository.recordPost(runId, post, scrollCount, position + 1);
        uniquePosts = result.uniquePosts;
        if (result.isNewGlobal) globallyNewPosts++;
        if (result.isNewInRun) newInThisScroll++;
      }
      clusterBatch(fresh);
      // 自适应停止：该轮新增 <= staleNewIdThreshold 时算“低产轮”，连续多轮低产即停。
      staleScrolls = nextStaleCount(staleScrolls, !isLowYieldScroll(newInThisScroll, settings.staleNewIdThreshold));
      const state: CaptureState = { uniquePosts, scrollCount, elapsedMs: Date.now() - startedAt, staleScrolls };
      hooks.onProgress?.({ ...state });
      const reason = stopReasonFor(state, settings);
      log(`run=${runId} scroll=${scrollCount} visible=${extracted.length} kept=${fresh.length} skipped_stale=${stale.length} new_run=${newInThisScroll} unique_run=${uniquePosts} new_global=${globallyNewPosts} stale=${staleScrolls} elapsed=${Math.floor(state.elapsedMs / 1000)}s`);
      if (reason) { stopReason = reason; finished = true; break; }
      await scrollFeed(page, settings.scrollViewportRatio);
      scrollCount++;
      await page.waitForTimeout(settings.waitAfterScrollMs);
    }
    const status = captureStatusFor(stopReason);
    repository.finishRun(runId, status, stopReason, scrollCount);
    const result = { runId, status, stopReason, uniquePosts, globallyNewPosts, scrollCount, skippedStalePosts, topics } as const;
    log(`run=${runId} status=${status} stop_reason=${stopReason} unique_posts=${uniquePosts} globally_new_posts=${globallyNewPosts} skipped_stale_posts=${skippedStalePosts} scroll_count=${scrollCount} topics=${topics.topicIds.length} new_topics=${topics.newTopics} elapsed=${Math.floor((Date.now() - startedAt) / 1000)}s`);
    return result;
  } catch (error) {
    const reason = interrupted ? "interrupted" : stopReason === "page_failure" ? "page_failure" : stopReason;
    repository.finishRun(runId, interrupted ? "interrupted" : "failed", reason, scrollCount, safeError(error));
    log(`run=${runId} status=${interrupted ? "interrupted" : "failed"} stop_reason=${reason} error=${safeError(error)}`);
    return { runId, status: interrupted ? "interrupted" : "failed", stopReason: reason, uniquePosts, globallyNewPosts, scrollCount, skippedStalePosts, topics };
  } finally {
    process.removeListener("SIGINT", onInterrupt);
    await closeContext(context);
    db.close();
    releaseLock();
  }
}

async function closeContext(context: BrowserContext | null): Promise<void> {
  if (!context) return;
  try { await context.close(); } catch { /* retain original capture outcome */ }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function safeError(error: unknown): string { return errorMessage(error).replace(/(cookie|token|authorization|password|session)[^\s]*/gi, "[redacted]").slice(0, 500); }
