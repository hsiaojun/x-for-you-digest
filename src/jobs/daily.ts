import type { AppConfig } from "../config.js";
import { capture, type CaptureResult } from "./capture.js";
import { createDigest, type DigestResult } from "./digest.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { localDateKey } from "../utils/time.js";

export interface DailyResult { capture: CaptureResult; digest: DigestResult | null }

export async function runDaily(config: AppConfig, options: { date?: string; targetUniquePosts?: number; maxScrolls?: number; maxDurationMinutes?: number } = {}): Promise<DailyResult> {
  const captureResult = await capture(config, options);
  const db = openDatabase(config.databasePath);
  let validPosts = 0;
  try {
    const run = new Repository(db).getRun(captureResult.runId);
    validPosts = Number(run?.unique_posts ?? 0);
  } finally { db.close(); }
  const date = options.date ?? localDateKey();
  const digest = validPosts > 0 ? await createDigest(config, date) : null;
  return { capture: captureResult, digest };
}
