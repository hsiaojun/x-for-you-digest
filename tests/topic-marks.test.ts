import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { Repository } from "../src/db/repository.js";

const NOW = new Date("2026-10-19T10:00:00.000Z");

function seedTopic(repo: Repository, slug: string): number {
  return repo.createTopic({
    slug,
    title: "某话题",
    anchors: new Map([["gpt", { term: "gpt", weight: 1, kind: "latin" }]]),
    now: NOW,
  });
}

describe("topic marks", () => {
  it("marks a topic read and reports it in a batch", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const a = seedTopic(repo, "a");
    const b = seedTopic(repo, "b");

    repo.setTopicRead(a, true, NOW);
    const marks = repo.getTopicMarks([a, b]);
    expect(marks.get(a)?.read_at).toBeTruthy();
    expect(marks.get(a)?.favorite_at).toBeNull();
    expect(marks.has(b)).toBe(false);
    db.close();
  });

  it("keeps favorites and prunes the row when both flags are cleared", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const id = seedTopic(repo, "c");

    repo.setTopicFavorite(id, true, NOW);
    repo.setTopicRead(id, true, NOW);
    repo.setTopicRead(id, false, NOW);
    let mark = repo.getTopicMark(id);
    expect(mark?.read_at).toBeNull();
    expect(mark?.favorite_at).toBeTruthy();

    repo.setTopicFavorite(id, false, NOW);
    mark = repo.getTopicMark(id);
    expect(mark).toBeNull();
    db.close();
  });

  it("supports dismissed_at and keeps the row until read, favorite, and dismissed are all cleared", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    const id = seedTopic(repo, "d");

    repo.setTopicDismissed(id, true, NOW);
    let mark = repo.getTopicMark(id);
    expect(mark?.dismissed_at).toBeTruthy();
    expect(mark?.read_at).toBeNull();

    repo.setTopicRead(id, true, NOW);
    repo.setTopicRead(id, false, NOW);
    mark = repo.getTopicMark(id);
    expect(mark?.dismissed_at).toBeTruthy();

    repo.setTopicDismissed(id, false, NOW);
    expect(repo.getTopicMark(id)).toBeNull();
    db.close();
  });

  it("returns null / empty for unknown topics", () => {
    const db = openDatabase(":memory:");
    const repo = new Repository(db);
    expect(repo.getTopicMark(999)).toBeNull();
    expect(repo.getTopicMarks([]).size).toBe(0);
    db.close();
  });
});
