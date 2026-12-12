export type InterestPriority = "S" | "A" | "B" | "C";

export interface InterestCategoryConfig {
  id: string;
  name: string;
  priority: InterestPriority;
  enabled: boolean;
  keywords: string[];
  caseSensitiveKeywords: string[];
  aliases: string[];
  urlPatterns: string[];
  subtags: string[];
}

export interface InterestsConfig {
  version: 1;
  defaultLanguage: string;
  categories: InterestCategoryConfig[];
}

export interface CategorySummary {
  id: string;
  name: string;
  priority: InterestPriority;
  enabled: boolean;
  topicCount: number;
  postCount: number;
}

export interface DashboardData {
  date: string;
  uniquePosts: number;
  matchedPosts: number;
  topicCount: number;
  matchedTopicCount: number;
  newTopicCount: number;
  surgingTopicCount: number;
  unreadCount: number;
  favoriteCount: number;
  priorityCounts: Record<InterestPriority, number>;
  categoryCounts: Array<{
    categoryId: string;
    name: string;
    priority: InterestPriority;
    topicCount: number;
    postCount: number;
  }>;
}

export interface TopicMark {
  read: boolean;
  favorite: boolean;
  dismissed: boolean;
}

export interface TopicListItem {
  id: number;
  slug: string;
  title: string;
  status: "active" | "quiet" | "dormant";
  postCount: number;
  observationCount: number;
  authorCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  discoveredOn: string;
  lastObservedOn: string;
  hasCard: boolean;
  summary: string | null;
  whyItMatters: string | null;
  confidence: string | null;
  cardModel: string | null;
  legacyCategory: string;
  primaryCategory: {
    id: string;
    name: string;
    priority: InterestPriority;
    score: number;
  } | null;
  priority: InterestPriority;
  categories: Array<{
    id: string;
    name: string;
    priority: InterestPriority;
    score: number;
    isPrimary: boolean;
  }>;
  tags: string[];
  projects: Array<{ id: number; name: string; repoUrl: string | null }>;
  topLinks: Array<{ normalizedUrl: string; kind: string; domain: string }>;
  mark: TopicMark;
}

export interface TopicCardData {
  whatItIs: string;
  whyItMatters: string;
  keyFacts: string[];
  openQuestions: string[];
  category: string;
  confidence: "low" | "medium" | "high";
}

export interface TopicPostDetail {
  tweetId: string;
  author: string | null;
  text: string | null;
  url: string;
  seenCount: number;
  publishedAt: string | null;
  externalLinks: string[];
  media: Array<{ url: string; kind: string }>;
  summary: { text: string; generatedAt: string; model: string | null } | null;
}

export interface TopicDetail extends TopicListItem {
  card: TopicCardData | null;
  cardGeneratedAt: string | null;
  cardError: string | null;
  entities: Array<{ entity: string; kind: string; weight: number }>;
  links: Array<{
    url: string;
    normalizedUrl: string;
    domain: string;
    kind: string;
    repoKey: string | null;
  }>;
  relatedProjectTopics: Array<{ id: number; title: string; status: string; postCount: number }>;
  posts: TopicPostDetail[];
  authors: string[];
  feedback: { good: number; mixed: number };
}

export interface TopicPayloadProject {
  name: string;
  repoUrl?: string;
  homepageUrl?: string;
}

export interface TopicPayloadPost {
  id: string;
  author: string;
  content: string;
  tweetUrl: string;
  externalLinks: string[];
  publishedAt?: string;
}

export interface TopicPayload {
  schemaVersion: 1;
  topicId: string;
  title: string;
  category: string;
  tags: string[];
  summary: string;
  projects?: TopicPayloadProject[];
  posts: TopicPayloadPost[];
  analysisMode: "topic_research" | "smart_analysis" | "deep_tech";
  requestedAt: string;
}

export interface CaptureStatus {
  running: boolean;
  target: number;
  uniquePosts: number;
  scrollCount: number;
  elapsedMs: number;
  staleScrolls: number;
  phase?: "capture" | "enrich";
  enrichCurrent?: number;
  enrichTotal?: number;
  enrichTitle?: string | null;
}

export interface CaptureRunItem {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: "running" | "completed" | "failed" | "interrupted";
  scroll_count: number;
  unique_posts: number;
  globally_new_posts: number;
  stop_reason: string | null;
  error_message: string | null;
}

export interface LlmSettingsView {
  provider: string;
  model: string;
  timeoutMs: number;
  resolved: {
    available: boolean;
    name: string | null;
    reason: string;
  };
  cliHarnesses: Array<{
    name: string;
    enabled: boolean;
    command: string;
    model: string | null;
  }>;
  http: {
    name: string;
    enabled: boolean;
    baseUrl: string;
    model: string;
    apiKeyEnv: string | null;
    apiKeyPresent: boolean;
  };
}

export interface SearchPostItem {
  tweetId: string;
  author: string | null;
  text: string | null;
  url: string;
  publishedAt: string | null;
  firstSeenAt: string;
  topicId: number | null;
}

export type NavView =
  | "today"
  | "library"
  | "favorites"
  | "search"
  | "runs"
  | "settings";
