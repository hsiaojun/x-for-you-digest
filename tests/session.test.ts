import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { hasXAuthCookie } from "../src/browser/session.js";

const tempRoots: string[] = [];
function makeProfile(withAuthToken: boolean): string {
  const root = mkdtempSync(resolve(tmpdir(), "x-fyd-profile-"));
  tempRoots.push(root);
  const defaultDir = resolve(root, "Default");
  mkdirSync(defaultDir, { recursive: true });
  const db = new Database(resolve(defaultDir, "Cookies"));
  db.exec("CREATE TABLE cookies(host_key TEXT NOT NULL, name TEXT NOT NULL, value TEXT)");
  if (withAuthToken) {
    db.prepare("INSERT INTO cookies(host_key,name,value) VALUES(?,?,?)").run(".x.com", "auth_token", "redacted");
  }
  db.close();
  return root;
}
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("X login cookie probe", () => {
  it("detects an auth_token cookie without exposing its value", () => {
    expect(hasXAuthCookie(makeProfile(true))).toBe(true);
  });
  it("returns false for a guest-only profile", () => {
    expect(hasXAuthCookie(makeProfile(false))).toBe(false);
  });
  it("returns false when the profile has no Cookies database", () => {
    expect(hasXAuthCookie(resolve(tmpdir(), "x-fyd-missing-profile"))).toBe(false);
  });
});
