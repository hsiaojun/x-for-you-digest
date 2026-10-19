import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const ConfigSchema = z.object({
  targetUniquePosts: z.number().int().positive(),
  maxScrolls: z.number().int().positive(),
  maxDurationMinutes: z.number().positive(),
  staleScrollLimit: z.number().int().positive(),
  scrollViewportRatio: z.number().positive().max(1),
  waitAfterScrollMs: z.number().int().nonnegative(),
  headless: z.boolean(),
  excludePromotedFromDigest: z.boolean(),
  databasePath: z.string().min(1),
  browserProfilePath: z.string().min(1),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const path = resolve("config/default.json");
  const base: unknown = JSON.parse(readFileSync(path, "utf8"));
  return ConfigSchema.parse({ ...base as object, ...overrides });
}
