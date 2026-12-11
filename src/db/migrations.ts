import type Database from "better-sqlite3";

const IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/;

function assertIdentifier(name: string): void {
  if (!IDENTIFIER_PATTERN.test(name)) {
    throw new Error(`非法的 SQL 标识符: ${name}`);
  }
}

export function hasColumn(db: Database.Database, table: string, column: string): boolean {
  assertIdentifier(table);
  assertIdentifier(column);
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

/** 幂等地向既有表追加列；列已存在时跳过。 */
export function ensureColumn(
  db: Database.Database,
  table: string,
  column: string,
  definition: string,
): boolean {
  assertIdentifier(table);
  assertIdentifier(column);
  if (hasColumn(db, table, column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

export function getSchemaVersion(db: Database.Database): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
    .get() as { version: number };
  return Number(row.version);
}

/**
 * 执行不可直接在 schema.sql 中幂等表达的增量迁移（如 ALTER TABLE ADD COLUMN）。
 */
export function runMigrations(db: Database.Database): void {
  const currentVersion = getSchemaVersion(db);
  const needsV6 = currentVersion < 6 || !hasColumn(db, "topic_marks", "dismissed_at");
  if (needsV6) {
    const migrateV6 = db.transaction(() => {
      ensureColumn(db, "topic_marks", "dismissed_at", "TEXT");
      db.prepare(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (6, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
      ).run();
    });
    migrateV6();
  }
  if (getSchemaVersion(db) < 7) {
    const migrateV7 = db.transaction(() => {
      db.prepare(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (7, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
      ).run();
    });
    migrateV7();
  }
}
