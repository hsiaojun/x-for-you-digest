/**
 * X Intel V2 REST API 路由模块。
 *
 * 所有接口均采用短连接访问 SQLite（open -> 查询 -> close），绝不在服务端操作用户 ChatGPT 会话，
 * `/api/settings/llm` 严格脱敏，绝不回传环境变量或 API Key 值。
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  InterestsConfigSchema,
  loadInterestsConfig,
  saveInterestsConfig,
  type AppConfig,
} from "../config.js";
import { openDatabase } from "../db/index.js";
import {
  Repository,
  type PostLinkRow,
  type ProjectRow,
  type TopicInterestRow,
  type TopicMarkRow,
  type TopicRow,
} from "../db/repository.js";
import type { InterestPriority } from "../domain/interest.js";
import type { TopicCard, TopicStatus } from "../domain/topic.js";
import {
  buildSingleTweetResearchPrompt,
  buildTopicExportMarkdown,
  buildTopicPayload,
  buildTopicResearchPrompt,
  type TopicAnalysisMode,
} from "../integration/chatgpt.js";
import { validateDate } from "../jobs/brief.js";
import { classifyAll } from "../jobs/classify.js";
import { generateDynamicResearchPrompt } from "../jobs/enrich.js";
import { defaultLlmConfig, resolveProvider } from "../llm/index.js";
import { localDateKey } from "../utils/time.js";

export interface V2RouterContext {
  config: AppConfig;
  interestsPath?: string;
  isCapturing: () => boolean;
  startCapture: () => Promise<unknown>;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
  sendText: (res: ServerResponse, status: number, body: string, contentType?: string) => void;
}

const TopicStatePatchSchema = z.object({
  read: z.boolean().optional(),
  favorite: z.boolean().optional(),
  dismissed: z.boolean().optional(),
});

const AnalyzeRequestSchema = z.object({
  mode: z.enum(["topic_research", "smart_analysis", "deep_tech"]).optional(),
});

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseTopicCardSafe(raw: string | null): TopicCard | null {
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as TopicCard;
  } catch {
    return null;
  }
}

function buildTopicListItem(
  row: TopicRow,
  interests: TopicInterestRow[],
  categoryNames: Map<string, string>,
  projects: ProjectRow[],
  links: PostLinkRow[],
  mark: TopicMarkRow | undefined,
  card: TopicCard | null,
) {
  const tags: string[] = [];
  const tagSeen = new Set<string>();
  for (const item of interests) {
    for (const tag of parseJsonStringArray(item.matched_tags_json)) {
      const k = tag.toLowerCase();
      if (!tagSeen.has(k)) {
        tagSeen.add(k);
        tags.push(tag);
      }
    }
  }
  const primary = interests.find((i) => i.is_primary === 1) ?? interests[0] ?? null;
  const highestPriority: InterestPriority = primary ? primary.priority : "C";
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    status: row.status,
    postCount: row.post_count,
    observationCount: row.observation_count,
    authorCount: row.author_count,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    discoveredOn: row.discovered_on,
    lastObservedOn: row.last_observed_on,
    hasCard: Boolean(card),
    summary: card?.whatItIs ?? row.summary ?? null,
    whyItMatters: card?.whyItMatters ?? null,
    confidence: card?.confidence ?? null,
    cardModel: row.card_model,
    legacyCategory: card?.category ?? "其他",
    primaryCategory: primary
      ? {
          id: primary.category_id,
          name: categoryNames.get(primary.category_id) ?? primary.category_id,
          priority: primary.priority,
          score: primary.score,
        }
      : null,
    priority: highestPriority,
    categories: interests.map((item) => ({
      id: item.category_id,
      name: categoryNames.get(item.category_id) ?? item.category_id,
      priority: item.priority,
      score: item.score,
      isPrimary: item.is_primary === 1,
    })),
    tags: tags.slice(0, 12),
    projects: projects.map((p) => ({ id: p.id, name: p.name, repoUrl: p.repo_url })),
    topLinks: links.slice(0, 4).map((l) => ({ normalizedUrl: l.normalized_url, kind: l.kind, domain: l.domain })),
    mark: {
      read: Boolean(mark?.read_at),
      favorite: Boolean(mark?.favorite_at),
      dismissed: Boolean(mark?.dismissed_at),
    },
  };
}

function readTopicDetailV2(config: AppConfig, interestsPath: string | undefined, topicId: number) {
  const interestsConfig = loadInterestsConfig(interestsPath);
  const categoryNames = new Map(interestsConfig.categories.map((c) => [c.id, c.name]));
  const db = openDatabase(config.databasePath);
  try {
    const repo = new Repository(db);
    const topic = repo.getTopic(topicId);
    if (!topic) return null;
    const card = parseTopicCardSafe(topic.card_json);
    const interests = repo.getTopicInterests(topicId);
    const entities = repo.getTopicEntities(topicId);
    const projects = repo.getTopicProjects(topicId);
    const links = repo.getTopicLinks(topicId);
    const rawPosts = repo.getTopicPosts(topicId, 50);
    const postLinksMap = repo.getPostLinksBatch(rawPosts.map((p) => p.tweet_id));

    const posts = rawPosts.map((post) => {
      const cached = repo.getTweetSummary(post.tweet_id);
      const postLinks = (postLinksMap.get(post.tweet_id) ?? []).map((l) => l.normalized_url);
      const media = repo.getPostMedia(post.tweet_id).map((m) => ({ url: m.url, kind: m.kind }));
      return {
        tweetId: post.tweet_id,
        author: post.author_handle ? `@${post.author_handle}` : post.author_name ?? null,
        text: post.text,
        url: post.canonical_url,
        seenCount: post.seen_count,
        publishedAt: post.published_at,
        externalLinks: postLinks,
        media,
        summary:
          cached && cached.summary
            ? { text: cached.summary, generatedAt: cached.generated_at, model: cached.model }
            : null,
      };
    });

    const relatedTopicsMap = new Map<number, { id: number; title: string; status: string; postCount: number }>();
    for (const project of projects) {
      for (const rel of repo.getProjectTopics(project.id)) {
        if (rel.id !== topicId && !relatedTopicsMap.has(rel.id)) {
          relatedTopicsMap.set(rel.id, {
            id: rel.id,
            title: rel.title,
            status: rel.status,
            postCount: rel.post_count,
          });
        }
      }
    }

    const mark = repo.getTopicMark(topicId);
    const baseItem = buildTopicListItem(topic, interests, categoryNames, projects, links, mark ?? undefined, card);

    return {
      ...baseItem,
      card,
      cardGeneratedAt: topic.card_generated_at,
      cardError: topic.card_error,
      entities: entities.map((e) => ({ entity: e.entity, kind: e.kind, weight: e.weight })),
      links: links.map((l) => ({
        url: l.url,
        normalizedUrl: l.normalized_url,
        domain: l.domain,
        kind: l.kind,
        repoKey: l.repo_key,
      })),
      relatedProjectTopics: [...relatedTopicsMap.values()],
      posts,
      authors: repo.getTopicAuthors(topicId),
      feedback: repo.getTopicFeedback(topicId),
    };
  } finally {
    db.close();
  }
}

/** 处理全部 V2 REST API 路由；若路径不属于 V2 API 则返回 false 交由后续逻辑。 */
export async function handleV2Api(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: V2RouterContext,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/dashboard") {
    const rawDate = url.searchParams.get("date")?.trim();
    const date = rawDate || localDateKey();
    try {
      validateDate(date);
    } catch (error) {
      ctx.sendJson(res, 400, { error: error instanceof Error ? error.message : "日期无效" });
      return true;
    }
    const interestsConfig = loadInterestsConfig(ctx.interestsPath);
    const categoryNames = new Map(interestsConfig.categories.map((c) => [c.id, c.name]));
    const db = openDatabase(ctx.config.databasePath);
    try {
      const stats = new Repository(db).getDashboardStats(date, ctx.config.excludePromotedFromDigest);
      ctx.sendJson(res, 200, {
        ...stats,
        categoryCounts: stats.categoryCounts.map((c) => ({
          ...c,
          name: categoryNames.get(c.categoryId) ?? c.categoryId,
        })),
      });
    } finally {
      db.close();
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/topics") {
    const rawDate = url.searchParams.get("date")?.trim() || undefined;
    if (rawDate) {
      try {
        validateDate(rawDate);
      } catch (error) {
        ctx.sendJson(res, 400, { error: error instanceof Error ? error.message : "日期无效" });
        return true;
      }
    }
    const categoryParam = url.searchParams.get("category")?.trim();
    const categoriesParam = url.searchParams.get("categories")?.trim();
    const categoryIds = [
      ...(categoryParam ? [categoryParam] : []),
      ...(categoriesParam ? categoriesParam.split(",").map((s) => s.trim()).filter(Boolean) : []),
    ];
    const priorityRaw = url.searchParams.get("priority")?.trim();
    const priority =
      priorityRaw === "S" || priorityRaw === "A" || priorityRaw === "B" || priorityRaw === "C"
        ? priorityRaw
        : undefined;
    const statusRaw = url.searchParams.get("status")?.trim();
    const status: TopicStatus | undefined =
      statusRaw === "active" || statusRaw === "quiet" || statusRaw === "dormant" ? statusRaw : undefined;
    const projectIdRaw = url.searchParams.get("projectId")?.trim();
    const projectId = projectIdRaw && /^\d+$/.test(projectIdRaw) ? Number(projectIdRaw) : undefined;
    const pageRaw = Number(url.searchParams.get("page") ?? "1");
    const pageSizeRaw = Number(url.searchParams.get("pageSize") ?? "24");

    const interestsConfig = loadInterestsConfig(ctx.interestsPath);
    const categoryNames = new Map(interestsConfig.categories.map((c) => [c.id, c.name]));
    const db = openDatabase(ctx.config.databasePath);
    try {
      const repo = new Repository(db);
      const queried = repo.queryTopicsV2({
        date: rawDate,
        categoryIds: categoryIds.length > 0 ? [...new Set(categoryIds)] : undefined,
        priority,
        status,
        onlyUnread: url.searchParams.get("onlyUnread") === "1",
        onlyFavorite: url.searchParams.get("onlyFavorite") === "1",
        includeDismissed: url.searchParams.get("includeDismissed") === "1",
        projectId,
        search: url.searchParams.get("q") ?? undefined,
        page: Number.isFinite(pageRaw) ? pageRaw : 1,
        pageSize: Number.isFinite(pageSizeRaw) ? pageSizeRaw : 24,
        excludePromoted: ctx.config.excludePromotedFromDigest,
      });
      const topicIds = queried.items.map((t) => t.id);
      const interestsMap = repo.getTopicInterestsBatch(topicIds);
      const marksMap = repo.getTopicMarks(topicIds);
      const items = queried.items.map((row) =>
        buildTopicListItem(
          row,
          interestsMap.get(row.id) ?? [],
          categoryNames,
          repo.getTopicProjects(row.id),
          repo.getTopicLinks(row.id),
          marksMap.get(row.id),
          parseTopicCardSafe(row.card_json),
        ),
      );
      ctx.sendJson(res, 200, {
        total: queried.total,
        page: queried.page,
        pageSize: queried.pageSize,
        items,
      });
    } finally {
      db.close();
    }
    return true;
  }

  const topicSubMatch = /^\/api\/topics\/(\d+)(?:\/(posts|export|analyze|state))?$/.exec(pathname);
  if (topicSubMatch) {
    const topicId = Number(topicSubMatch[1]);
    const sub = topicSubMatch[2] ?? null;

    if (method === "GET" && sub === null) {
      const detail = readTopicDetailV2(ctx.config, ctx.interestsPath, topicId);
      if (!detail) {
        ctx.sendJson(res, 404, { error: "话题不存在" });
        return true;
      }
      ctx.sendJson(res, 200, detail);
      return true;
    }

    if (method === "GET" && sub === "posts") {
      const detail = readTopicDetailV2(ctx.config, ctx.interestsPath, topicId);
      if (!detail) {
        ctx.sendJson(res, 404, { error: "话题不存在" });
        return true;
      }
      ctx.sendJson(res, 200, { topicId, posts: detail.posts });
      return true;
    }

    if (method === "GET" && sub === "export") {
      const detail = readTopicDetailV2(ctx.config, ctx.interestsPath, topicId);
      if (!detail) {
        ctx.sendJson(res, 404, { error: "话题不存在" });
        return true;
      }
      const format = url.searchParams.get("format");
      const posts = detail.posts.map((p) => ({
        id: p.tweetId,
        author: p.author ?? "未知作者",
        content: p.text ?? "（无正文）",
        tweetUrl: p.url,
        externalLinks: p.externalLinks,
        publishedAt: p.publishedAt ?? undefined,
      }));
      if (format === "markdown") {
        const md = buildTopicExportMarkdown({
          id: detail.id,
          slug: detail.slug,
          title: detail.title,
          category: detail.primaryCategory?.name ?? detail.legacyCategory,
          status: detail.status,
          postCount: detail.postCount,
          observationCount: detail.observationCount,
          authorCount: detail.authorCount,
          firstSeenAt: detail.firstSeenAt,
          lastSeenAt: detail.lastSeenAt,
          tags: detail.tags,
          projects: detail.projects.map((p) => ({ name: p.name, repoUrl: p.repoUrl ?? undefined })),
          card: detail.card,
          links: detail.links,
          posts,
        });
        ctx.sendText(res, 200, md, "text/markdown; charset=utf-8");
      } else {
        ctx.sendJson(res, 200, detail);
      }
      return true;
    }

    if (method === "POST" && sub === "analyze") {
      let body: Record<string, unknown>;
      try {
        body = await ctx.readJsonBody(req);
      } catch (error) {
        ctx.sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体无效" });
        return true;
      }
      const parsedBody = AnalyzeRequestSchema.safeParse(body);
      if (!parsedBody.success) {
        ctx.sendJson(res, 400, { error: "分析模式无效" });
        return true;
      }
      const detail = readTopicDetailV2(ctx.config, ctx.interestsPath, topicId);
      if (!detail) {
        ctx.sendJson(res, 404, { error: "话题不存在" });
        return true;
      }
      const mode: TopicAnalysisMode = parsedBody.data.mode ?? "topic_research";
      let customPrompt = detail.card?.researchPrompt ?? null;
      if (!customPrompt && mode === "topic_research") {
        const db = openDatabase(ctx.config.databasePath);
        try {
          customPrompt = await generateDynamicResearchPrompt(new Repository(db), ctx.config, topicId);
        } catch {
          customPrompt = null;
        } finally {
          db.close();
        }
      }
      const payload = buildTopicPayload({
        topicId: detail.id,
        title: detail.title,
        category: detail.primaryCategory?.name ?? detail.legacyCategory,
        tags: detail.tags,
        summary: detail.summary,
        projects: detail.projects.map((p) => ({ name: p.name, repoUrl: p.repoUrl })),
        posts: detail.posts.map((p) => ({
          tweetId: p.tweetId,
          author: p.author,
          text: p.text,
          url: p.url,
          externalLinks: p.externalLinks,
          publishedAt: p.publishedAt,
        })),
        analysisMode: mode,
        customPrompt,
      });
      const fallbackPrompt = buildTopicResearchPrompt(payload);
      const postFallbackPrompts = Object.fromEntries(
        payload.posts.map((p) => [p.id, buildSingleTweetResearchPrompt(p)]),
      );
      ctx.sendJson(res, 200, { payload, fallbackPrompt, postFallbackPrompts });
      return true;
    }

    if (method === "PATCH" && sub === "state") {
      let body: Record<string, unknown>;
      try {
        body = await ctx.readJsonBody(req);
      } catch (error) {
        ctx.sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体无效" });
        return true;
      }
      const parsed = TopicStatePatchSchema.safeParse(body);
      if (!parsed.success) {
        ctx.sendJson(res, 400, { error: "状态参数无效" });
        return true;
      }
      const db = openDatabase(ctx.config.databasePath);
      try {
        const repo = new Repository(db);
        if (!repo.getTopic(topicId)) {
          ctx.sendJson(res, 404, { error: "话题不存在" });
          return true;
        }
        if (parsed.data.read !== undefined) repo.setTopicRead(topicId, parsed.data.read);
        if (parsed.data.favorite !== undefined) repo.setTopicFavorite(topicId, parsed.data.favorite);
        if (parsed.data.dismissed !== undefined) repo.setTopicDismissed(topicId, parsed.data.dismissed);
        const mark = repo.getTopicMark(topicId);
        ctx.sendJson(res, 200, {
          ok: true,
          mark: {
            read: Boolean(mark?.read_at),
            favorite: Boolean(mark?.favorite_at),
            dismissed: Boolean(mark?.dismissed_at),
          },
        });
      } finally {
        db.close();
      }
      return true;
    }
  }

  if (method === "GET" && pathname === "/api/categories") {
    const interestsConfig = loadInterestsConfig(ctx.interestsPath);
    const includeDismissed = url.searchParams.get("includeDismissed") === "1";
    const db = openDatabase(ctx.config.databasePath);
    try {
      const counts = new Repository(db).getInterestCategoryCounts({
        excludePromoted: ctx.config.excludePromotedFromDigest,
        includeDismissed,
      });
      const countMap = new Map(counts.map((c) => [c.category_id, c]));
      ctx.sendJson(res, 200, {
        categories: interestsConfig.categories.map((cat) => {
          const stats = countMap.get(cat.id);
          return {
            id: cat.id,
            name: cat.name,
            priority: cat.priority,
            enabled: cat.enabled,
            topicCount: stats?.topic_count ?? 0,
            postCount: stats?.post_count ?? 0,
          };
        }),
      });
    } finally {
      db.close();
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/tags") {
    const limitRaw = Number(url.searchParams.get("limit") ?? "40");
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 40;
    const db = openDatabase(ctx.config.databasePath);
    try {
      ctx.sendJson(res, 200, { tags: new Repository(db).getTopTags(limit) });
    } finally {
      db.close();
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/search") {
    const q = (url.searchParams.get("q") ?? "").trim();
    const scope = url.searchParams.get("scope") ?? "all";
    const limitRaw = Number(url.searchParams.get("limit") ?? "25");
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 25;
    if (!q) {
      ctx.sendJson(res, 200, { query: "", topics: [], posts: [] });
      return true;
    }
    const interestsConfig = loadInterestsConfig(ctx.interestsPath);
    const categoryNames = new Map(interestsConfig.categories.map((c) => [c.id, c.name]));
    const db = openDatabase(ctx.config.databasePath);
    try {
      const repo = new Repository(db);
      const topicRows = scope === "posts" ? [] : repo.searchTopics(q, limit);
      const interestsMap = repo.getTopicInterestsBatch(topicRows.map((t) => t.id));
      const marksMap = repo.getTopicMarks(topicRows.map((t) => t.id));
      const topics = topicRows.map((row) =>
        buildTopicListItem(
          row,
          interestsMap.get(row.id) ?? [],
          categoryNames,
          repo.getTopicProjects(row.id),
          repo.getTopicLinks(row.id),
          marksMap.get(row.id),
          parseTopicCardSafe(row.card_json),
        ),
      );
      const posts =
        scope === "topics"
          ? []
          : repo.searchPosts(q, limit).map((post) => ({
              tweetId: post.tweetId,
              author: post.authorHandle ? `@${post.authorHandle}` : post.authorName ?? null,
              text: post.text,
              url: post.canonicalUrl,
              publishedAt: post.publishedAt,
              firstSeenAt: post.firstSeenAt,
              topicId: repo.getTopicIdForPost(post.tweetId),
            }));
      ctx.sendJson(res, 200, { query: q, topics, posts });
    } finally {
      db.close();
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/capture/runs") {
    const limitRaw = Number(url.searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
    const db = openDatabase(ctx.config.databasePath);
    try {
      ctx.sendJson(res, 200, { runs: new Repository(db).listCaptureRuns(limit) });
    } finally {
      db.close();
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/capture/start") {
    if (ctx.isCapturing()) {
      ctx.sendJson(res, 409, { error: "已有一次采集在进行中，请等它结束。" });
      return true;
    }
    try {
      const result = await ctx.startCapture();
      ctx.sendJson(res, 200, { ok: true, result });
    } catch (error) {
      ctx.sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/settings/interests") {
    ctx.sendJson(res, 200, loadInterestsConfig(ctx.interestsPath));
    return true;
  }

  if (method === "PUT" && pathname === "/api/settings/interests") {
    let body: Record<string, unknown>;
    try {
      body = await ctx.readJsonBody(req);
    } catch (error) {
      ctx.sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体无效" });
      return true;
    }
    const candidateConfig = body.config && typeof body.config === "object" ? body.config : body;
    const reclassify = body.reclassify === true;
    const parsed = InterestsConfigSchema.safeParse(candidateConfig);
    if (!parsed.success) {
      ctx.sendJson(res, 400, {
        error: `兴趣配置格式无效：${parsed.error.issues[0]?.message ?? "请检查必填字段"}`,
      });
      return true;
    }
    const saved = saveInterestsConfig(parsed.data, ctx.interestsPath);
    let classifyReport = null;
    if (reclassify) {
      const db = openDatabase(ctx.config.databasePath);
      try {
        classifyReport = classifyAll(new Repository(db), saved);
      } finally {
        db.close();
      }
    }
    ctx.sendJson(res, 200, { ok: true, config: saved, classifyReport });
    return true;
  }

  if (method === "GET" && pathname === "/api/settings/llm") {
    const llm = ctx.config.llm ?? defaultLlmConfig();
    const resolved = await resolveProvider(llm);
    // 严格脱敏：仅返回环境变量名及是否已设置布尔标志，绝不回传任何 Key 值或敏感 Header。
    ctx.sendJson(res, 200, {
      provider: llm.provider,
      model: llm.model,
      timeoutMs: llm.timeoutMs,
      resolved: {
        available: Boolean(resolved.provider),
        name: resolved.provider?.name ?? null,
        reason: resolved.reason,
      },
      cliHarnesses: llm.cliHarnesses.map((h) => ({
        name: h.name,
        enabled: h.enabled,
        command: h.command,
        model: h.model ?? null,
      })),
      http: {
        name: llm.http.name,
        enabled: llm.http.enabled,
        baseUrl: llm.http.baseUrl,
        model: llm.http.model,
        apiKeyEnv: llm.http.apiKeyEnv ?? null,
        apiKeyPresent: llm.http.apiKeyEnv ? Boolean(process.env[llm.http.apiKeyEnv]?.trim()) : true,
      },
    });
    return true;
  }

  return false;
}
