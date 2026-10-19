/**
 * 简报任务：读 SQLite → 渲染 Markdown → 写文件 + 登记到 reports 表。
 *
 * 与旧 digest 的区别：以话题为组织单位，确定性渲染，不依赖 LLM。
 * 这样“每天必有一份可读产出”是硬保证，LLM 只是增强项。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AppConfig } from "../config.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import { renderDailyBrief } from "../reports/markdown.js";
import { localDateKey } from "../utils/time.js";

export interface BriefResult {
  date: string;
  path: string;
  topicCount: number;
  newTopicCount: number;
}

export function createDailyBrief(config: AppConfig, date = localDateKey()): BriefResult {
  validateDate(date);
  const db = openDatabase(config.databasePath);
  let brief;
  try {
    const repository = new Repository(db);
    brief = repository.getDailyBrief(date, config.excludePromotedFromDigest);
  } finally {
    db.close();
  }
  const markdown = renderDailyBrief(brief);
  const path = resolve("reports", date.slice(0, 4), date.slice(5, 7), `${date}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${markdown}\n`, { mode: 0o600 });

  const db2 = openDatabase(config.databasePath);
  try {
    new Repository(db2).recordReport("daily", date, date, path);
  } finally {
    db2.close();
  }
  return { date, path, topicCount: brief.stats.topicCount, newTopicCount: brief.stats.newTopicCount };
}

export function validateDate(date: string): void {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error("日期必须是有效的 YYYY-MM-DD 日期。");
  }
}
