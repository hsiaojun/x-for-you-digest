import { describe, expect, it } from "vitest";
import { isStalePost, maxAgeMsFromHours, partitionByAge } from "../src/domain/post-age.js";

const NOW = Date.parse("2026-10-19T12:00:00.000Z");
const HOUR = 3_600_000;

describe("post age filter", () => {
  it("converts hours to milliseconds and treats non-positive as disabled", () => {
    expect(maxAgeMsFromHours(24)).toBe(24 * HOUR);
    expect(maxAgeMsFromHours(1.5)).toBe(1.5 * HOUR);
    expect(maxAgeMsFromHours(0)).toBe(0);
    expect(maxAgeMsFromHours(-1)).toBe(0);
  });

  it("keeps posts published inside the window", () => {
    const now = NOW;
    const maxAge = 24 * HOUR;
    expect(isStalePost({ publishedAt: "2026-10-19T11:59:59.000Z" }, maxAge, now)).toBe(false);
    expect(isStalePost({ publishedAt: "2026-10-18T12:00:00.000Z" }, maxAge, now)).toBe(false);
  });

  it("drops posts older than the window", () => {
    expect(isStalePost({ publishedAt: "2026-10-18T11:59:59.000Z" }, 24 * HOUR, NOW)).toBe(true);
    expect(isStalePost({ publishedAt: "2026-10-17T12:00:00.000Z" }, 24 * HOUR, NOW)).toBe(true);
  });

  it("keeps posts with a missing or unparseable timestamp rather than dropping data", () => {
    expect(isStalePost({ publishedAt: null }, 24 * HOUR, NOW)).toBe(false);
    expect(isStalePost({ publishedAt: "" }, 24 * HOUR, NOW)).toBe(false);
    expect(isStalePost({ publishedAt: "not-a-timestamp" }, 24 * HOUR, NOW)).toBe(false);
  });

  it("never treats a future publish time as stale (clock skew / pre-scheduled posts)", () => {
    expect(isStalePost({ publishedAt: "2026-10-19T13:00:00.000Z" }, 24 * HOUR, NOW)).toBe(false);
  });

  it("keeps everything when the filter is disabled", () => {
    expect(isStalePost({ publishedAt: "2020-01-01T00:00:00.000Z" }, 0, NOW)).toBe(false);
    expect(isStalePost({ publishedAt: "2020-01-01T00:00:00.000Z" }, Number.NaN, NOW)).toBe(false);
  });

  it("partitions a batch while preserving order", () => {
    const posts = [
      { tweetId: "fresh-1", publishedAt: "2026-10-19T11:00:00.000Z" },
      { tweetId: "stale-1", publishedAt: "2026-10-18T06:00:00.000Z" },
      { tweetId: "fresh-2", publishedAt: null },
      { tweetId: "stale-2", publishedAt: "2026-10-15T06:00:00.000Z" },
      { tweetId: "fresh-3", publishedAt: "2026-10-18T13:00:00.000Z" },
    ];
    const { fresh, stale } = partitionByAge(posts, 24 * HOUR, NOW);
    expect(fresh.map((p) => p.tweetId)).toEqual(["fresh-1", "fresh-2", "fresh-3"]);
    expect(stale.map((p) => p.tweetId)).toEqual(["stale-1", "stale-2"]);
  });

  it("returns an empty stale list for an empty batch", () => {
    expect(partitionByAge([], 24 * HOUR, NOW)).toEqual({ fresh: [], stale: [] });
  });
});
