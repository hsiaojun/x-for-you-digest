import Database from "better-sqlite3";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { runMigrations } from "./migrations.js";

export function openDatabase(path = "data/x.sqlite"): Database.Database {
  const absolutePath = path === ":memory:" ? path : resolve(path);
  if (absolutePath !== ":memory:") mkdirSync(dirname(absolutePath), { recursive: true });
  const db = new Database(absolutePath);
  if (absolutePath !== ":memory:") chmodSync(absolutePath, 0o600);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  const schema = readFileSync(resolve("src/db/schema.sql"), "utf8");
  db.exec(schema);
  runMigrations(db);
  return db;
}
