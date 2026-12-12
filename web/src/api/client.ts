import type {
  CaptureRunItem,
  CaptureStatus,
  CategorySummary,
  DashboardData,
  InterestsConfig,
  LlmSettingsView,
  SearchPostItem,
  TopicDetail,
  TopicListItem,
  TopicMark,
  TopicPayload,
} from "../types";

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      const text = await res.text().catch(() => "");
      if (text) message = text;
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

/** 仅允许安全 HTTP/HTTPS 外部链接，防止 javascript: 等危险协议注入。 */
export function safeExternalHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* 降级 */
  }
  return false;
}

export function fetchDashboard(date?: string): Promise<DashboardData> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : "";
  return apiFetch<DashboardData>(`/api/dashboard${qs}`);
}

export function fetchTopics(params: {
  date?: string;
  category?: string;
  categories?: string[];
  priority?: string;
  status?: string;
  onlyUnread?: boolean;
  onlyFavorite?: boolean;
  includeDismissed?: boolean;
  projectId?: number;
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ total: number; page: number; pageSize: number; items: TopicListItem[] }> {
  const sp = new URLSearchParams();
  if (params.date) sp.set("date", params.date);
  if (params.category) sp.set("category", params.category);
  if (params.categories?.length) sp.set("categories", params.categories.join(","));
  if (params.priority) sp.set("priority", params.priority);
  if (params.status) sp.set("status", params.status);
  if (params.onlyUnread) sp.set("onlyUnread", "1");
  if (params.onlyFavorite) sp.set("onlyFavorite", "1");
  if (params.includeDismissed) sp.set("includeDismissed", "1");
  if (params.projectId !== undefined) sp.set("projectId", String(params.projectId));
  if (params.q) sp.set("q", params.q);
  if (params.page) sp.set("page", String(params.page));
  if (params.pageSize) sp.set("pageSize", String(params.pageSize));
  const query = sp.toString();
  return apiFetch(`/api/topics${query ? `?${query}` : ""}`);
}

export function fetchTopicDetail(id: number): Promise<TopicDetail> {
  return apiFetch<TopicDetail>(`/api/topics/${id}`);
}

export function patchTopicState(
  id: number,
  state: Partial<TopicMark>,
): Promise<{ ok: boolean; mark: TopicMark }> {
  return apiFetch(`/api/topics/${id}/state`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(state),
  });
}

export function analyzeTopicPayload(
  id: number,
  mode: "topic_research" | "smart_analysis" | "deep_tech" = "topic_research",
): Promise<{
  payload: TopicPayload;
  fallbackPrompt: string;
  postFallbackPrompts: Record<string, string>;
}> {
  return apiFetch(`/api/topics/${id}/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode }),
  });
}

export async function exportTopicMarkdown(id: number): Promise<string> {
  const res = await fetch(`/api/topics/${id}/export?format=markdown`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export function fetchCategories(includeDismissed = false): Promise<{ categories: CategorySummary[] }> {
  return apiFetch(`/api/categories${includeDismissed ? "?includeDismissed=1" : ""}`);
}

export function searchLocal(
  q: string,
  scope: "all" | "topics" | "posts" = "all",
): Promise<{ query: string; topics: TopicListItem[]; posts: SearchPostItem[] }> {
  return apiFetch(`/api/search?q=${encodeURIComponent(q)}&scope=${scope}`);
}

export function fetchCaptureRuns(): Promise<{ runs: CaptureRunItem[] }> {
  return apiFetch(`/api/capture/runs`);
}

export interface StartCaptureResult {
  capture?: {
    status?: "running" | "completed" | "failed" | "interrupted";
    stopReason?: string;
    errorMessage?: string | null;
    uniquePosts?: number;
    globallyNewPosts?: number;
  };
}

export function startCapture(): Promise<{ ok: boolean; result: StartCaptureResult }> {
  return apiFetch(`/api/capture/start`, { method: "POST" });
}

export function fetchCaptureStatus(): Promise<CaptureStatus> {
  return apiFetch(`/api/capture/status`);
}

export function fetchDailySummary(date?: string): Promise<{ date: string; summary: string }> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : "";
  return apiFetch(`/api/summary${qs}`, { method: "POST" });
}

export function fetchInterestsSettings(): Promise<InterestsConfig> {
  return apiFetch(`/api/settings/interests`);
}

export function saveInterestsSettings(
  config: InterestsConfig,
  reclassify: boolean,
): Promise<{ ok: boolean; config: InterestsConfig; classifyReport: { matchedPosts: number; matchedTopics: number } | null }> {
  return apiFetch(`/api/settings/interests`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ config, reclassify }),
  });
}

export function fetchLlmSettings(): Promise<LlmSettingsView> {
  return apiFetch(`/api/settings/llm`);
}

export function sendTopicFeedback(
  id: number,
  kind: "good" | "mixed",
): Promise<{ ok: boolean; feedback: { good: number; mixed: number } }> {
  return apiFetch(`/api/topic/${id}/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  });
}

export function splitTopicPosts(
  id: number,
  tweetIds: string[],
): Promise<{ ok: boolean; newTopicId: number; moved: number }> {
  return apiFetch(`/api/topic/${id}/split`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tweetIds }),
  });
}

export function askTopicQuestion(
  id: number,
  question: string,
): Promise<{ answer: string | null; error: string | null }> {
  return apiFetch(`/api/topic/${id}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
  });
}

export function analyzeTweetReplies(
  tweetId: string,
  force = false,
): Promise<{
  summary: string | null;
  error: string | null;
  cached?: boolean;
  replies: Array<{ authorHandle: string | null; authorName: string | null; text: string; canonicalUrl: string | null }>;
}> {
  return apiFetch(`/api/tweet/${encodeURIComponent(tweetId)}/analyze${force ? "?force=1" : ""}`, {
    method: "POST",
  });
}

export function explainSelectedTerm(
  term: string,
): Promise<{ explanation: string | null; error: string | null; cached?: boolean }> {
  return apiFetch(`/api/explain`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ term }),
  });
}

export function fetchResearchLinks(
  q: string,
): Promise<{ links: Array<{ label: string; url: string }> }> {
  return apiFetch(`/api/research-links?q=${encodeURIComponent(q)}`);
}
