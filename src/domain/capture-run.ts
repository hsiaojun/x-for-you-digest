export type CaptureStatus = "running" | "completed" | "failed" | "interrupted";
export type StopReason =
  | "target_reached" | "max_scrolls" | "max_duration" | "stale_feed"
  | "login_required" | "challenge" | "rate_limited" | "page_failure" | "interrupted";

export interface CaptureRun {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: CaptureStatus;
  scrollCount: number;
  uniquePosts: number;
  globallyNewPosts: number;
  stopReason: StopReason | null;
  errorMessage: string | null;
}

export interface CaptureLimits {
  targetUniquePosts: number;
  maxScrolls: number;
  maxDurationMinutes: number;
  staleScrollLimit: number;
}

export interface CaptureState {
  uniquePosts: number;
  scrollCount: number;
  elapsedMs: number;
  staleScrolls: number;
}

export function stopReasonFor(state: CaptureState, limits: CaptureLimits): StopReason | null {
  if (state.uniquePosts >= limits.targetUniquePosts) return "target_reached";
  if (state.scrollCount >= limits.maxScrolls) return "max_scrolls";
  if (state.elapsedMs >= limits.maxDurationMinutes * 60_000) return "max_duration";
  if (state.staleScrolls >= limits.staleScrollLimit) return "stale_feed";
  return null;
}

export function nextStaleCount(previous: number, foundNewIds: boolean): number {
  return foundNewIds ? 0 : previous + 1;
}

const NORMAL_STOP_REASONS: ReadonlySet<StopReason> = new Set([
  "target_reached", "max_scrolls", "max_duration", "stale_feed",
]);

/**
 * 只有达到采集上限/自然 stale 才算 completed；登录失效、挑战、限流、页面失败都属于 failed。
 * run 状态会写入 capture_runs，并影响 capture 命令的退出码。
 */
export function captureStatusFor(stopReason: StopReason): Exclude<CaptureStatus, "running"> {
  if (stopReason === "interrupted") return "interrupted";
  return NORMAL_STOP_REASONS.has(stopReason) ? "completed" : "failed";
}
