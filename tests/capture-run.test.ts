import { describe, expect, it } from "vitest";
import { captureStatusFor, isLowYieldScroll, nextStaleCount, stopReasonFor, type CaptureLimits, type StopReason } from "../src/domain/capture-run.js";

const limits: CaptureLimits = { targetUniquePosts: 200, maxScrolls: 80, maxDurationMinutes: 10, staleScrollLimit: 8 };

describe("bounded capture state", () => {
  it("increments stale count without new IDs and resets it after discovery", () => {
    expect(nextStaleCount(2, false)).toBe(3);
    expect(nextStaleCount(7, true)).toBe(0);
  });
  it.each([
    [{ uniquePosts: 200, scrollCount: 0, elapsedMs: 0, staleScrolls: 0 }, "target_reached"],
    [{ uniquePosts: 10, scrollCount: 80, elapsedMs: 0, staleScrolls: 0 }, "max_scrolls"],
    [{ uniquePosts: 10, scrollCount: 0, elapsedMs: 600_000, staleScrolls: 0 }, "max_duration"],
    [{ uniquePosts: 10, scrollCount: 0, elapsedMs: 0, staleScrolls: 8 }, "stale_feed"],
  ] as const)("stops at limits", (state, expected) => {
    expect(stopReasonFor(state, limits)).toBe(expected);
  });
  it("does not stop based on global new count", () => {
    expect(stopReasonFor({ uniquePosts: 199, scrollCount: 2, elapsedMs: 1, staleScrolls: 0 }, limits)).toBeNull();
  });
});

describe("capture run status", () => {
  it.each([
    ["target_reached", "completed"],
    ["max_scrolls", "completed"],
    ["max_duration", "completed"],
    ["stale_feed", "completed"],
    ["login_required", "failed"],
    ["challenge", "failed"],
    ["rate_limited", "failed"],
    ["page_failure", "failed"],
    ["interrupted", "interrupted"],
  ] as const)("maps %s to %s", (stopReason: StopReason, expected) => {
    expect(captureStatusFor(stopReason)).toBe(expected);
  });
});

describe("low-yield scroll detection", () => {
  it("treats a scroll with at most the threshold of new ids as low yield", () => {
    expect(isLowYieldScroll(0, 1)).toBe(true);
    expect(isLowYieldScroll(1, 1)).toBe(true);
    expect(isLowYieldScroll(2, 1)).toBe(false);
    expect(isLowYieldScroll(0, 0)).toBe(true);
  });
});
