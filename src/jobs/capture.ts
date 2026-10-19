import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { BrowserContext } from "playwright";
import type { AppConfig } from "../config.js";
import { openPersistentContext } from "../browser/context.js";
import { extractPosts } from "../browser/extractor.js";
import { acquireBrowserProfileLock } from "../browser/lock.js";
import { detectStopCondition, goToForYou } from "../browser/x-home.js";
import { scrollFeed } from "../browser/scroller.js";
import type { CaptureState, StopReason } from "../domain/capture-run.js";
import { captureStatusFor, nextStaleCount, stopReasonFor } from "../domain/capture-run.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { log } from "../utils/logger.js";

export interface CaptureResult { runId: number; status: "completed" | "failed" | "interrupted"; stopReason: StopReason; uniquePosts: number; globallyNewPosts: number; scrollCount: number }

export async function capture(config: AppConfig, overrides: Partial<Pick<AppConfig, "targetUniquePosts" | "maxScrolls" | "maxDurationMinutes">> = {}): Promise<CaptureResult> {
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
  const onInterrupt = (): void => { interrupted = true; };
  process.once("SIGINT", onInterrupt);
  try {
    context = await openPersistentContext(settings.browserProfilePath, settings.headless);
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto("https://x.com/home", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const gate = await detectStopCondition(page);
    if (gate) { stopReason = gate; finished = true; }
    else if (!await goToForYou(page)) { stopReason = "page_failure"; finished = true; }
    let staleScrolls = 0;

    while (!finished) {
      if (interrupted) { stopReason = "interrupted"; finished = true; break; }
      const pageStop = await detectStopCondition(page);
      if (pageStop) { stopReason = pageStop; finished = true; break; }
      let extracted;
      try { extracted = await extractPosts(page); }
      catch (error) { throw new Error(`读取当前信息流 DOM 失败：${errorMessage(error)}`); }
      let newInThisScroll = 0;
      for (const [position, post] of extracted.entries()) {
        const result = repository.recordPost(runId, post, scrollCount, position + 1);
        uniquePosts = result.uniquePosts;
        if (result.isNewGlobal) globallyNewPosts++;
        if (result.isNewInRun) newInThisScroll++;
      }
      staleScrolls = nextStaleCount(staleScrolls, newInThisScroll > 0);
      const state: CaptureState = { uniquePosts, scrollCount, elapsedMs: Date.now() - startedAt, staleScrolls };
      const reason = stopReasonFor(state, settings);
      log(`run=${runId} scroll=${scrollCount} visible=${extracted.length} new_run=${newInThisScroll} unique_run=${uniquePosts} new_global=${globallyNewPosts} stale=${staleScrolls} elapsed=${Math.floor(state.elapsedMs / 1000)}s`);
      if (reason) { stopReason = reason; finished = true; break; }
      await scrollFeed(page, settings.scrollViewportRatio);
      scrollCount++;
      await page.waitForTimeout(settings.waitAfterScrollMs);
    }
    const status = captureStatusFor(stopReason);
    repository.finishRun(runId, status, stopReason, scrollCount);
    const result = { runId, status, stopReason, uniquePosts, globallyNewPosts, scrollCount } as const;
    log(`run=${runId} status=${status} stop_reason=${stopReason} unique_posts=${uniquePosts} globally_new_posts=${globallyNewPosts} scroll_count=${scrollCount} elapsed=${Math.floor((Date.now() - startedAt) / 1000)}s`);
    return result;
  } catch (error) {
    const reason = interrupted ? "interrupted" : stopReason === "page_failure" ? "page_failure" : stopReason;
    repository.finishRun(runId, interrupted ? "interrupted" : "failed", reason, scrollCount, safeError(error));
    log(`run=${runId} status=${interrupted ? "interrupted" : "failed"} stop_reason=${reason} error=${safeError(error)}`);
    return { runId, status: interrupted ? "interrupted" : "failed", stopReason: reason, uniquePosts, globallyNewPosts, scrollCount };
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
