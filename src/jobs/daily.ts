import type { AppConfig } from "../config.js";
import { capture, type CaptureProgress, type CaptureResult } from "./capture.js";
import { enrichTopics, type EnrichReport } from "./enrich.js";
import { createDailyBrief, type BriefResult } from "./brief.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { localDateKey } from "../utils/time.js";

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
    /** 采集进度回调，供网页进度条使用。 */
    onProgress?: (progress: CaptureProgress) => void;
  } = {},
): Promise<DailyResult> {
  const captureResult = await capture(config, options, { onProgress: options.onProgress });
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
      });
    } finally {
      enrichDb.close();
    }
  }

  const brief = createDailyBrief(config, date);
  return { capture: captureResult, brief, enrich };
}
