import type { AppConfig } from "../config.js";
import { capture, type CaptureProgress, type CaptureResult } from "./capture.js";
import { enrichTopics, type EnrichReport } from "./enrich.js";
import { createDailyBrief, type BriefResult } from "./brief.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { localDateKey } from "../utils/time.js";

export interface DailyProgress extends CaptureProgress {
  phase?: "capture" | "enrich";
  enrichCurrent?: number;
  enrichTotal?: number;
  enrichTitle?: string;
}

export interface DailyResult {
  capture: CaptureResult;
  brief: BriefResult | null;
  enrich: EnrichReport | null;
}

/**
 * 每日流程：采集 → 沉淀 → 简报。
 *
 * 顺序有讲究：简报必须在 enrich 之后生成，否则当天新话题的卡片还是空的。
 * 但 enrich 失败不影响简报——简报有确定性兜底文案，每天必有一份可读产出。
 */
export async function runDaily(
  config: AppConfig,
  options: {
    date?: string;
    targetUniquePosts?: number;
    maxScrolls?: number;
    maxDurationMinutes?: number;
    skipEnrich?: boolean;
    enrichLimit?: number;
    /** 采集与归纳进度回调，供网页进度条使用。 */
    onProgress?: (progress: DailyProgress) => void;
  } = {},
): Promise<DailyResult> {
  let lastCaptureProgress: CaptureProgress = { uniquePosts: 0, scrollCount: 0, elapsedMs: 0, staleScrolls: 0 };
  const captureResult = await capture(config, options, {
    onProgress: (p) => {
      lastCaptureProgress = p;
      options.onProgress?.({ ...p, phase: "capture" });
    },
  });
  const date = options.date ?? localDateKey();

  let validPosts = 0;
  const db = openDatabase(config.databasePath);
  try {
    validPosts = Number(new Repository(db).getRun(captureResult.runId)?.unique_posts ?? 0);
  } finally {
    db.close();
  }
  if (validPosts === 0) return { capture: captureResult, brief: null, enrich: null };

  let enrich: EnrichReport | null = null;
  if (!options.skipEnrich) {
    const enrichDb = openDatabase(config.databasePath);
    try {
      enrich = await enrichTopics(new Repository(enrichDb), config, {
        topicIds: captureResult.topics.topicIds,
        limit: options.enrichLimit ?? 20,
        autoExpandInterests: true,
        onProgress: (info) => {
          options.onProgress?.({
            ...lastCaptureProgress,
            phase: "enrich",
            enrichCurrent: info.current,
            enrichTotal: info.total,
            enrichTitle: info.title,
          });
        },
      });
    } finally {
      enrichDb.close();
    }
  }

  const brief = createDailyBrief(config, date);
  return { capture: captureResult, brief, enrich };
}
