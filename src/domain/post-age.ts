/**
 * 采集时的“陈帖”过滤。
 *
 * 为什么需要它：X 的 For You 信息流并不是严格按时间排序的。往下滚得深了，
 * 它会回溯到昨天甚至上周的帖子——同一个故事被推了几十次，陈帖也会被反复推。
 * 结果是「昨天发布、今天才第一次看到」的帖子被当成今天的新发现沉淀成话题，
 * 简报里于是混进了一批旧闻。
 *
 * 判据用帖子的 `published_at`（X 自己渲染的发布时间），不用 `first_seen_at`：
 * 后者是“我看到它的时刻”，永远等于采集时刻，过滤不了任何东西。
 *
 * 这里的函数必须保持纯粹（无 I/O、无时钟）：`now` 由调用方传入，测试才能钉住行为。
 */

/** 发布时间缺失或无法解析时不视为陈帖——宁可留下，也不凭空丢数据。 */
export interface PostAge {
  publishedAt: string | null;
}

export function isStalePost(post: PostAge, maxAgeMs: number, now: number): boolean {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return false;
  if (!post.publishedAt) return false;
  const published = Date.parse(post.publishedAt);
  if (Number.isNaN(published)) return false;
  // 时钟偏差或 X 提前排到未来时间的帖子不算陈帖。
  if (published > now) return false;
  return now - published > maxAgeMs;
}

/**
 * 把一批帖子分成「要保留」与「太旧被跳过」两份。
 * 保持原顺序，调用方只需遍历保留的那份。
 */
export function partitionByAge<T extends PostAge>(
  posts: readonly T[],
  maxAgeMs: number,
  now: number,
): { fresh: T[]; stale: T[] } {
  const fresh: T[] = [];
  const stale: T[] = [];
  for (const post of posts) {
    if (isStalePost(post, maxAgeMs, now)) stale.push(post);
    else fresh.push(post);
  }
  return { fresh, stale };
}

/** 配置里写小时，内部统一换成毫秒；非正数表示关闭过滤。 */
export function maxAgeMsFromHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.round(hours * 3_600_000);
}
