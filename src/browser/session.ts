import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 只检查专用 Profile 中是否存在 X 的登录 Cookie（auth_token），不读取、不打印任何 Cookie 值。
 * 浏览器未运行时才能可靠读取；读取失败按“未登录”处理，不影响后续流程。
 */
export function hasXAuthCookie(profilePath: string): boolean {
  const cookiesPath = resolve(profilePath, "Default", "Cookies");
  if (!existsSync(cookiesPath)) return false;
  let db: Database.Database | null = null;
  try {
    db = new Database(cookiesPath, { readonly: true, fileMustExist: true });
    const row = db.prepare(
      "SELECT 1 AS found FROM cookies WHERE name = 'auth_token' AND host_key IN ('x.com', '.x.com') LIMIT 1",
    ).get() as { found: number } | undefined;
    return Boolean(row);
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch { /* read-only probe, close best-effort */ }
  }
}
