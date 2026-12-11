/**
 * 兴趣标签分类任务：把推文按 config/interests.json 匹配分类与标签，并聚合到所属话题。
 *
 * 设计约束：
 *  - 未命中任何兴趣分类的推文依然全量保存在 posts 表中，绝不丢弃；
 *  - 不改动 topics.id、topics.card_json、topic_marks 或 capture_runs。
 */

import type { Repository } from "../db/repository.js";
import { normalizeLinks } from "../domain/entity.js";
import {
  classifyPost,
  extractUrlsFromText,
  PRIORITY_RANK,
  type InterestsConfig,
  type InterestPriority,
} from "../domain/interest.js";
import type { ExtractedPost } from "../domain/post.js";

export interface ClassifyBatchResult {
  totalPosts: number;
  matchedPosts: number;
  unmatchedPosts: number;
  refreshedTopics: number;
}

export interface ClassifyAllResult {
  totalPosts: number;
  matchedPosts: number;
  unmatchedPosts: number;
  totalTopics: number;
  matchedTopics: number;
  categoryCounts: Array<{
    categoryId: string;
    name: string;
    priority: InterestPriority;
    postCount: number;
    topicCount: number;
  }>;
}

function classifyAndPersistPost(
  repository: Repository,
  post: ExtractedPost,
  interestsConfig: InterestsConfig,
  now: Date,
  backfillProjects: boolean,
): boolean {
  if (backfillProjects) {
    const textLinks = normalizeLinks(extractUrlsFromText(post.text));
    if (textLinks.length > 0) {
      repository.savePostLinks(post.tweetId, textLinks, now);
      const topicId = repository.getTopicIdForPost(post.tweetId);
      if (topicId !== null) {
        for (const link of textLinks) {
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
      }
    }
  }
  const storedLinks = repository.getPostLinks(post.tweetId).map((link) => link.url);
  const result = classifyPost(
    {
      text: post.text,
      authorHandle: post.authorHandle,
      urls: [...(post.externalLinks ?? []), ...storedLinks],
    },
    interestsConfig,
  );
  repository.savePostInterests(post.tweetId, result, now);
  return result.matches.length > 0;
}

/** 对一批新采集的推文打标，并刷新受影响话题的兴趣聚合结果。 */
export function classifyPostsBatch(
  repository: Repository,
  posts: ReadonlyArray<ExtractedPost>,
  interestsConfig: InterestsConfig,
  topicIds: ReadonlyArray<number> = [],
  now = new Date(),
): ClassifyBatchResult {
  let matchedPosts = 0;
  let unmatchedPosts = 0;

  for (const post of posts) {
    if (classifyAndPersistPost(repository, post, interestsConfig, now, false)) matchedPosts++;
    else unmatchedPosts++;
  }

  const uniqueTopicIds = [...new Set(topicIds)].filter((id) => Number.isInteger(id));
  for (const topicId of uniqueTopicIds) {
    repository.refreshTopicInterests(topicId, now);
  }

  return {
    totalPosts: posts.length,
    matchedPosts,
    unmatchedPosts,
    refreshedTopics: uniqueTopicIds.length,
  };
}

/** 对本地 SQLite 中的全部历史推文与话题重新执行兴趣匹配与聚合。 */
export function classifyAll(
  repository: Repository,
  interestsConfig: InterestsConfig,
  now = new Date(),
): ClassifyAllResult {
  const posts = repository.getAllPosts();
  let matchedPosts = 0;
  let unmatchedPosts = 0;

  for (const post of posts) {
    if (classifyAndPersistPost(repository, post, interestsConfig, now, true)) matchedPosts++;
    else unmatchedPosts++;
  }

  const topicIds = repository.listAllTopicIds();
  let matchedTopics = 0;
  for (const topicId of topicIds) {
    const aggregated = repository.refreshTopicInterests(topicId, now);
    if (aggregated.length > 0) matchedTopics++;
  }

  const nameById = new Map(interestsConfig.categories.map((cat) => [cat.id, cat.name]));
  const rawCounts = repository.getInterestCategoryCounts();
  const categoryCounts = rawCounts
    .map((row) => ({
      categoryId: row.category_id,
      name: nameById.get(row.category_id) ?? row.category_id,
      priority: row.priority,
      postCount: row.post_count,
      topicCount: row.topic_count,
    }))
    .sort(
      (a, b) =>
        PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] ||
        b.topicCount - a.topicCount ||
        b.postCount - a.postCount ||
        a.categoryId.localeCompare(b.categoryId),
    );

  return {
    totalPosts: posts.length,
    matchedPosts,
    unmatchedPosts,
    totalTopics: topicIds.length,
    matchedTopics,
    categoryCounts,
  };
}
