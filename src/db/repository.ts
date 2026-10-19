import type Database from "better-sqlite3";
import type { ExtractedPost, StoredPost } from "../domain/post.js";
import type { CaptureStatus, StopReason } from "../domain/capture-run.js";
import { nowIso, dateKeyForIso, addLocalDays } from "../utils/time.js";

export interface RunPostResult { isNewGlobal: boolean; isNewInRun: boolean; uniquePosts: number }

export class Repository {
  constructor(private readonly db: Database.Database) {}

  createRun(startedAt = nowIso()): number {
    return Number(this.db.prepare("INSERT INTO capture_runs(started_at,status) VALUES (?, 'running')").run(startedAt).lastInsertRowid);
  }

  recordPost(runId: number, post: ExtractedPost, scrollIndex: number, position: number, seenAt = nowIso()): RunPostResult {
    const existing = this.db.prepare("SELECT tweet_id FROM posts WHERE tweet_id = ?").get(post.tweetId);
    const isNewGlobal = !existing;
    let isNewInRun = false;
    const tx = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO posts(
        tweet_id,author_handle,author_name,text,canonical_url,published_at,is_reply,is_repost,is_quote,
        is_promoted,has_image,has_video,first_seen_at,last_seen_at,created_at,updated_at
      ) VALUES (@tweetId,@authorHandle,@authorName,@text,@canonicalUrl,@publishedAt,@isReply,@isRepost,@isQuote,
        @isPromoted,@hasImage,@hasVideo,@seenAt,@seenAt,@seenAt,@seenAt)
      ON CONFLICT(tweet_id) DO UPDATE SET
        author_handle=COALESCE(excluded.author_handle,posts.author_handle),
        author_name=COALESCE(excluded.author_name,posts.author_name),
        text=COALESCE(excluded.text,posts.text), canonical_url=excluded.canonical_url,
        published_at=COALESCE(excluded.published_at,posts.published_at),
        is_reply=excluded.is_reply,is_repost=excluded.is_repost,is_quote=excluded.is_quote,
        is_promoted=excluded.is_promoted,has_image=excluded.has_image,has_video=excluded.has_video,
        last_seen_at=excluded.last_seen_at,updated_at=excluded.updated_at`).run({
        ...post, seenAt,
        isReply: Number(post.isReply), isRepost: Number(post.isRepost), isQuote: Number(post.isQuote),
        isPromoted: Number(post.isPromoted), hasImage: Number(post.hasImage), hasVideo: Number(post.hasVideo),
      });
      const prior = this.db.prepare("SELECT seen_count FROM run_posts WHERE run_id=? AND tweet_id=?").get(runId, post.tweetId) as { seen_count: number } | undefined;
      isNewInRun = !prior;
      if (!prior) {
        this.db.prepare(`INSERT INTO run_posts(run_id,tweet_id,first_position,first_scroll_index,first_seen_at,last_seen_at)
          VALUES(?,?,?,?,?,?)`).run(runId, post.tweetId, position, scrollIndex, seenAt, seenAt);
      } else {
        this.db.prepare("UPDATE run_posts SET seen_count=seen_count+1,last_seen_at=? WHERE run_id=? AND tweet_id=?")
          .run(seenAt, runId, post.tweetId);
      }
    });
    tx();
    const counts = this.db.prepare("SELECT COUNT(*) AS unique_posts FROM run_posts WHERE run_id=?").get(runId) as { unique_posts: number };
    return { isNewGlobal, isNewInRun, uniquePosts: counts.unique_posts };
  }

  finishRun(id: number, status: CaptureStatus, stopReason: StopReason | null, scrollCount: number, errorMessage: string | null = null): void {
    this.db.prepare(`UPDATE capture_runs SET finished_at=?,status=?,stop_reason=?,scroll_count=?,
      unique_posts=(SELECT COUNT(*) FROM run_posts WHERE run_id=?),
      globally_new_posts=(SELECT COUNT(*) FROM run_posts rp JOIN posts p USING(tweet_id) WHERE rp.run_id=? AND p.first_seen_at >= (SELECT started_at FROM capture_runs WHERE id=?)),
      error_message=? WHERE id=?`).run(nowIso(), status, stopReason, scrollCount, id, id, id, errorMessage, id);
  }

  getRun(id: number): Record<string, unknown> | undefined {
    return this.db.prepare("SELECT * FROM capture_runs WHERE id=?").get(id) as Record<string, unknown> | undefined;
  }

  getDigestInput(date: string, excludePromoted: boolean): DigestInput {
    const validRunFilter = "(status='completed' OR (status IN ('interrupted','failed') AND unique_posts>0))";
    const runs = this.db.prepare(`SELECT * FROM capture_runs WHERE ${validRunFilter} AND date(started_at,'localtime')=? ORDER BY started_at`).all(date) as RunRow[];
    const runIds = runs.map((r) => r.id);
    const allPosts: DigestPost[] = runIds.length === 0 ? [] : (this.db.prepare(`
      SELECT p.*, SUM(rp.seen_count) AS daily_seen_count
      FROM run_posts rp JOIN posts p USING(tweet_id)
      WHERE rp.run_id IN (${runIds.map(() => "?").join(",")})
      GROUP BY p.tweet_id ORDER BY MIN(rp.first_seen_at)
    `).all(...runIds) as Record<string, unknown>[]).map(mapDigestPost);
    const promotedPosts = allPosts.filter((p) => p.isPromoted).length;
    const includedPosts = excludePromoted ? allPosts.filter((p) => !p.isPromoted) : allPosts;
    const globallyNewPosts = allPosts.filter((p) => dateKeyForIso(p.firstSeenAt) === date).length;
    const sevenDays: Record<string, number> = {};
    for (let offset = 7; offset >= 1; offset--) {
      const key = addLocalDays(date, -offset);
      const dayRuns = this.db.prepare(`SELECT id FROM capture_runs WHERE ${validRunFilter} AND date(started_at,'localtime')=?`).all(key) as { id: number }[];
      const ids = dayRuns.map((r) => r.id);
      sevenDays[key] = ids.length ? Number((this.db.prepare(`SELECT COUNT(DISTINCT tweet_id) AS n FROM run_posts WHERE run_id IN (${ids.map(() => "?").join(",")})`).get(...ids) as { n: number }).n) : 0;
    }
    return {
      date,
      captureStats: { runCount: runs.length, uniquePosts: allPosts.length, globallyNewPosts, promotedPosts },
      posts: includedPosts,
      previous7Days: sevenDays,
      runs: runs.map((run) => ({ status: run.status, stopReason: run.stop_reason, uniquePosts: run.unique_posts })),
    };
  }

  getStats(): { totalPosts: number; totalRuns: number; recentRuns: RunRow[]; topAuthors: { author_handle: string; count: number }[]; stopReasons: { stop_reason: string; count: number }[] } {
    return {
      totalPosts: (this.db.prepare("SELECT COUNT(*) n FROM posts").get() as { n: number }).n,
      totalRuns: (this.db.prepare("SELECT COUNT(*) n FROM capture_runs").get() as { n: number }).n,
      recentRuns: this.db.prepare("SELECT * FROM capture_runs ORDER BY started_at DESC LIMIT 7").all() as RunRow[],
      topAuthors: this.db.prepare("SELECT p.author_handle,COUNT(DISTINCT rp.tweet_id) count FROM run_posts rp JOIN posts p USING(tweet_id) GROUP BY p.author_handle ORDER BY count DESC LIMIT 10").all() as { author_handle: string; count: number }[],
      stopReasons: this.db.prepare("SELECT stop_reason,COUNT(*) count FROM capture_runs WHERE stop_reason IS NOT NULL GROUP BY stop_reason ORDER BY count DESC").all() as { stop_reason: string; count: number }[],
    };
  }
}

interface RunRow { id: number; status: string; stop_reason: string | null; unique_posts: number; started_at: string; [key: string]: unknown }
export interface DigestPost extends StoredPost { isPromoted: boolean }
export interface DigestInput {
  date: string;
  captureStats: { runCount: number; uniquePosts: number; globallyNewPosts: number; promotedPosts: number };
  posts: DigestPost[];
  previous7Days: Record<string, number>;
  runs: { status: string; stopReason: string | null; uniquePosts: number }[];
}

function mapDigestPost(row: Record<string, unknown>): DigestPost {
  return {
    tweetId: String(row.tweet_id), authorHandle: row.author_handle as string | null, authorName: row.author_name as string | null,
    text: row.text as string | null, canonicalUrl: String(row.canonical_url), publishedAt: row.published_at as string | null,
    isReply: Boolean(row.is_reply), isRepost: Boolean(row.is_repost), isQuote: Boolean(row.is_quote), isPromoted: Boolean(row.is_promoted),
    hasImage: Boolean(row.has_image), hasVideo: Boolean(row.has_video), firstSeenAt: String(row.first_seen_at), lastSeenAt: String(row.last_seen_at),
    dailySeenCount: Number(row.daily_seen_count ?? 1),
  };
}
