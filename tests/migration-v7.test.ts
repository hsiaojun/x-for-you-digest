import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { getSchemaVersion } from "../src/db/migrations.js";
import { Repository } from "../src/db/repository.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("SQLite v5 -> v7 incremental migration", () => {
  it("creates all v7 tables safely on existing v5 DB and preserves existing rows idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "x-mig-v7-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "x.sqlite");

    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE posts (
        tweet_id TEXT PRIMARY KEY, author_handle TEXT, author_name TEXT, text TEXT,
        canonical_url TEXT NOT NULL, published_at TEXT,
        is_reply INTEGER NOT NULL DEFAULT 0, is_repost INTEGER NOT NULL DEFAULT 0,
        is_quote INTEGER NOT NULL DEFAULT 0, is_promoted INTEGER NOT NULL DEFAULT 0,
        has_image INTEGER NOT NULL DEFAULT 0, has_video INTEGER NOT NULL DEFAULT 0,
        first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE capture_runs (
        id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT,
        status TEXT NOT NULL, scroll_count INTEGER NOT NULL DEFAULT 0,
        unique_posts INTEGER NOT NULL DEFAULT 0, globally_new_posts INTEGER NOT NULL DEFAULT 0,
        stop_reason TEXT, error_message TEXT
      );
      CREATE TABLE run_posts (
        run_id INTEGER NOT NULL, tweet_id TEXT NOT NULL,
        first_position INTEGER NOT NULL, first_scroll_index INTEGER NOT NULL,
        first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (run_id, tweet_id)
      );
      CREATE TABLE post_terms (term TEXT NOT NULL, tweet_id TEXT NOT NULL, tf INTEGER NOT NULL, PRIMARY KEY (term, tweet_id));
      CREATE TABLE topics (
        id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT,
        card_json TEXT, card_generated_at TEXT, card_model TEXT, card_error TEXT,
        status TEXT NOT NULL DEFAULT 'active', first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
        observation_count INTEGER NOT NULL DEFAULT 0, post_count INTEGER NOT NULL DEFAULT 0,
        author_count INTEGER NOT NULL DEFAULT 0, discovered_on TEXT NOT NULL,
        last_observed_on TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE topic_anchors (topic_id INTEGER NOT NULL, term TEXT NOT NULL, weight REAL NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (topic_id, term));
      CREATE TABLE post_topics (tweet_id TEXT PRIMARY KEY, topic_id INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'anchor', score REAL NOT NULL DEFAULT 0, assigned_at TEXT NOT NULL);
      CREATE TABLE topic_events (id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL, run_id INTEGER, kind TEXT NOT NULL, occurred_at TEXT NOT NULL, local_date TEXT NOT NULL, detail TEXT);
      CREATE TABLE tweet_summaries (tweet_id TEXT PRIMARY KEY, summary TEXT, reply_count INTEGER NOT NULL DEFAULT 0, model TEXT, error TEXT, generated_at TEXT NOT NULL);
      CREATE TABLE concept_notes (term_key TEXT PRIMARY KEY, term TEXT NOT NULL, explanation TEXT, model TEXT, error TEXT, generated_at TEXT NOT NULL);
      CREATE TABLE topic_feedback (id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE topic_marks (topic_id INTEGER PRIMARY KEY, read_at TEXT, favorite_at TEXT);
      CREATE TABLE reports (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, local_date TEXT NOT NULL, path TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (kind, subject));

      INSERT INTO schema_migrations(version, applied_at) VALUES (5, '2026-11-01T00:00:00.000Z');
      INSERT INTO posts(tweet_id,author_handle,author_name,text,canonical_url,first_seen_at,last_seen_at,created_at,updated_at)
        VALUES ('p-old','alice','Alice','Check https://github.com/acme/demo','https://x.com/alice/status/1','2026-11-01T10:00:00.000Z','2026-11-01T10:00:00.000Z','2026-11-01T10:00:00.000Z','2026-11-01T10:00:00.000Z');
    `);
    raw.close();

    const db1 = openDatabase(dbPath);
    expect(getSchemaVersion(db1)).toBe(7);
    const tables = (
      db1.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining(["post_links", "post_media", "projects", "topic_projects", "topic_entities"]),
    );
    expect(db1.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db1.pragma("foreign_key_check")).toEqual([]);
    db1.close();

    const db2 = openDatabase(dbPath);
    expect(getSchemaVersion(db2)).toBe(7);
    expect(new Repository(db2).getPost("p-old")?.text).toContain("github.com/acme/demo");
    db2.close();
  });
});
