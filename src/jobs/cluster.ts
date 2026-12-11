/**
 * 话题沉淀的核心编排：把新采集到的帖子归入话题，并维护话题卡片。
 *
 * 分两步，且两步可以独立失败：
 * 1. clusterTopics() —— 纯确定性（无 LLM、无网络），每次 capture 后立即执行。
 *    没有它，帖子只是躺在数据库里；有了它，“同一件事被推了 40 次”才变成一个数字。
 * 2. enrich.ts —— 调用本地 Codex 把话题的多条帖子归纳成一张卡片。
 *    失败只记录 card_error，话题本身依然可用（标题来自词面锚点）。
 */

import type { ExtractedPost } from "../domain/post.js";
import type { Anchor, MatchCandidate, TopicAnchors } from "../domain/topic.js";
import {
  buildAnchors,
  fallbackTitle,
  lifecycleEventFor,
  matchTopic,
  mergeAnchors,
  SURGE_MIN_OBSERVATIONS,
  topicSlug,
  versionsFrom,
} from "../domain/topic.js";
import { extractTermDetail, type ProperNouns, type StrongTerms, type TermFrequency } from "../domain/terms.js";
import {
  detectEventFacet,
  extractStandaloneVersion,
  extractTopicEntities,
  normalizeLinks,
  type EventFacet,
} from "../domain/entity.js";
import { extractUrlsFromText } from "../domain/interest.js";
import type { Repository } from "../db/repository.js";

export interface ClusterResult {
  /** 本次新归属到话题的帖子数。 */
  assigned: number;
  newTopics: number;
  updatedTopics: number;
  discovered: number;
  resurfaced: number;
  surging: number;
  topicIds: number[];
}

/**
 * 把一批帖子写进话题模型。
 *
 * - 只处理“尚未归属话题”的帖子，重复运行不会重复计数；
 * - 话题锚点随每次归属而扩充，所以同一件事的后续转述更容易挂上去；
 * - observation_count 由 Repository 依据 run_posts 重新聚合，不做增量相加。
 */
export function clusterTopics(
  repository: Repository,
  runId: number | null,
  posts: ExtractedPost[],
  now = new Date(),
  options: { emitEvents?: boolean; preserveDiscoveryDate?: boolean } = {},
): ClusterResult {
  const emitEvents = options.emitEvents ?? true;
  const preserveDiscoveryDate = options.preserveDiscoveryDate ?? false;
  const result: ClusterResult = {
    assigned: 0,
    newTopics: 0,
    updatedTopics: 0,
    discovered: 0,
    resurfaced: 0,
    surging: 0,
    topicIds: [],
  };
  if (posts.length === 0) return result;

  // 先把本批帖子的关键词写进倒排表，聚类语料才包含这批新词。
  const frequencies = new Map<string, TermFrequency>();
  const strongTerms = new Map<string, StrongTerms>();
  const properNounMap = new Map<string, ProperNouns>();
  for (const post of posts) {
    const detail = extractTermDetail(post.text);
    frequencies.set(post.tweetId, detail.frequency);
    strongTerms.set(post.tweetId, detail.strong);
    properNounMap.set(post.tweetId, detail.properNouns);
    repository.savePostTerms(post.tweetId, detail.frequency);
  }
  const corpus = repository.getCorpusStats();

  // 候选话题一次载入内存，避免每条帖子都扫一遍数据库；新建的话题也立即进入候选池。
  const candidates = new Map<
    number,
    { anchors: Map<string, Anchor>; versions: Map<string, string>; facet: EventFacet }
  >();
  for (const topic of repository.getTopicCandidates(200)) {
    const anchors = repository.getTopicAnchors(topic.id);
    const versions = versionsFrom(anchors);
    const topicLinks = repository.getTopicLinks(topic.id);
    const topicPosts = repository.getTopicPosts(topic.id, 8);
    const topicUrls = topicLinks.map((l) => l.url);
    let facet: EventFacet = "general";
    const facetRank: Record<EventFacet, number> = {
      security: 4,
      major_update: 3,
      release: 2,
      tutorial: 1,
      general: 0,
    };
    for (const tp of topicPosts) {
      const f = detectEventFacet(tp.text, topicUrls);
      if (facetRank[f] > facetRank[facet]) facet = f;
      const ver = extractStandaloneVersion(tp.text);
      if (ver) {
        for (const link of topicLinks) {
          if (link.kind === "github_repo" && link.repo_key && !versions.has(link.repo_key)) {
            versions.set(link.repo_key, ver);
          }
        }
      }
    }
    candidates.set(topic.id, { anchors, versions, facet });
  }
  const takenSlugs = repository.getTopicSlugs();

  const topicIds = new Set<number>();
  const touched = new Map<number, { observed: number; posts: number }>();

  for (const post of posts) {
    const existingTopicId = repository.getTopicIdForPost(post.tweetId);

    // 已归属的帖子不再参与匹配，但**必须**刷新话题热度。
    // 这正是本工具的核心场景：同一批帖子每天被反复推荐，如果跳过它们，
    // “被推荐次数”和“最近出现时间”就永远停在第一次，话题会假装自己已经沉寂。
    if (existingTopicId !== null) {
      const entry = touched.get(existingTopicId) ?? { observed: 0, posts: 0 };
      if (runId !== null) entry.observed += repository.getPostSeenCount(runId, post.tweetId);
      touched.set(existingTopicId, entry);
      topicIds.add(existingTopicId);
      continue;
    }

    const storedLinks = repository.getPostLinks(post.tweetId).map((l) => l.url);
    const normalizedLinks = normalizeLinks([
      ...(post.externalLinks ?? []),
      ...extractUrlsFromText(post.text),
      ...storedLinks,
    ]);
    if (normalizedLinks.length > 0) {
      repository.savePostLinks(post.tweetId, normalizedLinks, now);
    }

    const facet = detectEventFacet(post.text, normalizedLinks.map((l) => l.url));
    const frequency = frequencies.get(post.tweetId) ?? new Map();
    const post_anchors = buildAnchors(frequency, corpus, strongTerms.get(post.tweetId), properNounMap.get(post.tweetId));
    post_anchors.facet = facet;

    for (const link of normalizedLinks) {
      if (link.kind === "github_repo" && link.repoKey) {
        const repoAnchor = `repo:${link.repoKey.slice(7)}`;
        post_anchors.anchors.set(repoAnchor, { term: repoAnchor, weight: 2.2, kind: "url" });
      } else if (link.kind === "official_doc" || link.kind === "article") {
        const urlAnchor = `url:${link.normalizedUrl}`;
        post_anchors.anchors.set(urlAnchor, { term: urlAnchor, weight: 2.0, kind: "url" });
      }
    }
    const standaloneVer = extractStandaloneVersion(post.text);
    if (standaloneVer) {
      for (const link of normalizedLinks) {
        if (link.kind === "github_repo" && link.repoKey && !post_anchors.versions.has(link.repoKey)) {
          post_anchors.versions.set(link.repoKey, standaloneVer);
        }
      }
    }

    if (post_anchors.anchors.size === 0) continue; // 无正文/无特征：留给人工或后续补爬

    const matchCandidates: MatchCandidate[] = [...candidates.entries()].map(([topicId, value]) => ({
      topicId,
      anchors: value.anchors,
      facet: value.facet,
      versions: value.versions,
    }));
    const match = matchTopic(post_anchors, matchCandidates);

    // 生命周期必须在写入之前判定：createTopic 会立刻把 last_seen_at 设成 now，
    // 之后再看就永远是“刚见过”，永远判不出 discovered。
    const previous = match.topicId === null ? null : repository.getTopicLifecycle(match.topicId);

    let topicId = match.topicId;
    if (topicId === null) {
      const slug = topicSlug(post_anchors.anchors, takenSlugs);
      takenSlugs.add(slug);
      topicId = repository.createTopic({
        slug,
        title: fallbackTitle(post_anchors.anchors, post.authorHandle),
        anchors: post_anchors.anchors,
        now,
      });
      candidates.set(topicId, {
        anchors: new Map(post_anchors.anchors),
        versions: new Map(post_anchors.versions),
        facet,
      });
      result.newTopics++;
    } else {
      const existing = candidates.get(topicId)!;
      mergeAnchors(existing.anchors, post_anchors.anchors);
      existing.versions = versionsFrom(existing.anchors);
      for (const [stem, ver] of post_anchors.versions) {
        if (!existing.versions.has(stem)) existing.versions.set(stem, ver);
      }
      if (existing.facet === "general" && facet !== "general") {
        existing.facet = facet;
      }
      repository.saveTopicAnchors(topicId, existing.anchors);
      result.updatedTopics++;
    }

    repository.assignPostToTopic(post.tweetId, topicId, "anchor", match.score, now);
    for (const link of normalizedLinks) {
      if (link.kind === "github_repo" && link.repoKey) {
        const projectId = repository.upsertProject(
          {
            projectKey: link.repoKey,
            name: link.projectName ?? link.repoKey.slice(7),
            repoUrl: link.repoUrl,
          },
          now,
        );
        repository.linkTopicProject(topicId, projectId, "primary", now);
      }
    }
    result.assigned++;
    topicIds.add(topicId);

    if (emitEvents) {
      const event = lifecycleEventFor(previous, now);
      if (event === "discovered") {
        repository.recordTopicEvent(topicId, runId, event, now, "首次出现在推荐流");
        result.discovered++;
      } else if (event === "resurfaced") {
        repository.recordTopicEvent(topicId, runId, event, now, "沉寂后重新出现在推荐流");
        result.resurfaced++;
      }
    }

    const entry = touched.get(topicId) ?? { observed: 0, posts: 0 };
    if (runId !== null) entry.observed += repository.getPostSeenCount(runId, post.tweetId);
    entry.posts += 1;
    touched.set(topicId, entry);
  }

  // 统计与事件必须基于本轮触及的话题重新聚合，避免重复统计。
  for (const [topicId, entry] of touched) {
    // 标题按“话题内有多少条帖子共享这个词”重排：比词权重更能代表这堆帖子在讲什么。
    repository.retitleTopic(topicId);
    const stats = repository.refreshTopicStats(topicId, now);
    repository.saveTopicEntities(
      topicId,
      extractTopicEntities(
        repository.getTopicLinks(topicId).map((link) => ({ kind: link.kind, repoKey: link.repo_key })),
        repository.getTopicAnchors(topicId),
      ),
    );
    if (emitEvents && runId !== null) {
      // 幂等：同一次 run 里重复调用 clusterTopics 不应重复记 surging。
      if (entry.observed >= SURGE_MIN_OBSERVATIONS && repository.markSurgingOnce(topicId, runId, now, entry.observed)) {
        result.surging++;
      }
      if (stats.status === "dormant") {
        repository.recordTopicEvent(topicId, runId, "quieted", now, "连续一周未再出现");
      }
    }
    if (preserveDiscoveryDate) {
      // 重建时话题是“重新被发现”的假象：把发现时间回填成该话题最早帖子的首次观察时间。
      const earliest = repository.getEarliestPostSeen(topicId);
      if (earliest) repository.backdateTopicDiscovery(topicId, earliest);
    }
    topicIds.add(topicId);
  }
  result.topicIds = [...topicIds].sort((a, b) => a - b);
  return result;
}

/** LLM 输入：一个话题 + 它的多条代表性帖子（让模型看到同一件事的多种说法）。 */
export interface TopicEnrichmentInput {
  topicId: number;
  slug: string;
  title: string;
  observationCount: number;
  postCount: number;
  authorCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  anchors: string[];
  externalLinks: string[];
  projects: Array<{ name: string; repoUrl: string | null }>;
  posts: {
    tweetId: string;
    canonicalUrl: string;
    authorHandle: string | null;
    text: string;
    publishedAt: string | null;
    seenCount: number;
  }[];
}

export function buildEnrichmentInput(repository: Repository, topicId: number, postLimit = 8): TopicEnrichmentInput | null {
  const topic = repository.getTopic(topicId);
  if (!topic) return null;
  const posts = repository.getTopicPosts(topicId, postLimit).map((row) => ({
    tweetId: row.tweet_id,
    canonicalUrl: row.canonical_url,
    authorHandle: row.author_handle,
    text: row.text ?? "",
    publishedAt: row.published_at,
    seenCount: row.seen_count,
  }));
  if (posts.length === 0) return null;
  const anchors: Anchor[] = [...repository.getTopicAnchors(topicId).values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 12);
  const externalLinks = repository.getTopicLinks(topicId).slice(0, 8).map((link) => link.normalized_url);
  const projects = repository
    .getTopicProjects(topicId)
    .map((proj) => ({ name: proj.name, repoUrl: proj.repo_url }));
  return {
    topicId,
    slug: topic.slug,
    title: topic.title,
    observationCount: topic.observation_count,
    postCount: topic.post_count,
    authorCount: topic.author_count,
    firstSeenAt: topic.first_seen_at,
    lastSeenAt: topic.last_seen_at,
    anchors: anchors.map((anchor) => anchor.term),
    externalLinks,
    projects,
    posts,
  };
}

/** 判断话题是否值得花一次 LLM 调用：帖子太少或已被归纳过则跳过。 */
export function shouldEnrich(
  repository: Repository,
  topicId: number,
  options: { force: boolean; minPosts: number; staleAfterHours: number; now?: Date },
): boolean {
  const topic = repository.getTopic(topicId);
  if (!topic) return false;
  if (options.force) return true;
  if (topic.card_json) {
    if (topic.card_generated_at === null) return true;
    const ageHours = ((options.now ?? new Date()).getTime() - new Date(topic.card_generated_at).getTime()) / 3_600_000;
    // 卡片未过期且帖子没有明显增长时不再重复调用。
    const grewSinceCard = topic.updated_at > topic.card_generated_at;
    return ageHours > options.staleAfterHours && grewSinceCard;
  }
  return topic.post_count >= options.minPosts;
}
