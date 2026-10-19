import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { acquireBrowserProfileLock } from "../src/browser/lock.js";

const lockPath = resolve("data/test-browser-profile.lock");
const nestedLockPath = resolve("data/test-lock-dir/nested/browser-profile.lock");
mkdirSync(resolve("data"), { recursive: true });
afterEach(() => {
  try { rmSync(lockPath); } catch { /* already released */ }
  try { rmSync(resolve("data/test-lock-dir"), { recursive: true, force: true }); } catch { /* already removed */ }
});

describe("browser profile lock", () => {
  it("prevents another command in the same process from opening the profile", () => {
    const release = acquireBrowserProfileLock(lockPath);
    expect(() => acquireBrowserProfileLock(lockPath)).toThrow(/PID/);
    release();
    const reacquire = acquireBrowserProfileLock(lockPath);
    reacquire();
  });

  it("reclaims a malformed lock file instead of failing", () => {
    writeFileSync(lockPath, "not-json", { mode: 0o600 });
    const release = acquireBrowserProfileLock(lockPath);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    release();
  });

  it("reclaims a lock whose process no longer exists", () => {
    const child = spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
    expect(child.pid).toBeGreaterThan(0);
    writeFileSync(lockPath, JSON.stringify({ pid: child.pid, createdAt: new Date().toISOString() }), { mode: 0o600 });
    const release = acquireBrowserProfileLock(lockPath);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    release();
  });

  it("creates the lock directory when data/ does not exist yet", () => {
    rmSync(resolve("data/test-lock-dir"), { recursive: true, force: true });
    const release = acquireBrowserProfileLock(nestedLockPath);
    expect(existsSync(nestedLockPath)).toBe(true);
    release();
    expect(existsSync(nestedLockPath)).toBe(false);
  });
});
