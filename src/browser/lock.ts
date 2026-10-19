import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

interface LockRecord { pid: number; createdAt: string }

export function acquireBrowserProfileLock(path = "data/browser-profile.lock"): () => void {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });
  const acquire = (): number => openSync(absolute, "wx", 0o600);
  let fd: number;
  try {
    fd = acquire();
  } catch {
    let existing: LockRecord | null = null;
    try { existing = JSON.parse(readFileSync(absolute, "utf8")) as LockRecord; } catch { /* malformed lock is handled as stale */ }
    let alive = false;
    if (existing && Number.isInteger(existing.pid)) {
      try { process.kill(existing.pid, 0); alive = true; } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EPERM") alive = true;
      }
    }
    if (alive) {
      const createdAt = existing?.createdAt ?? "未知时间";
      throw new Error(
        `已有浏览器 Profile 进程运行中（PID ${existing!.pid}，锁创建于 ${createdAt}），拒绝并发打开。\n` +
        "请先关闭该浏览器窗口 / 结束那个命令；如果确认没有浏览器在运行，可删除 data/browser-profile.lock 后重试。",
      );
    }
    try { unlinkSync(absolute); } catch {
      if (existsSync(absolute)) {
        throw new Error("浏览器 Profile 锁存在且无法回收；请确认没有其他进程后删除 data/browser-profile.lock 再试。");
      }
    }
    try { fd = acquire(); } catch { throw new Error("另一个命令正在打开浏览器 Profile，请稍后重试。"); }
  }
  writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() } satisfies LockRecord));
  closeSync(fd);
  return () => { try { unlinkSync(absolute); } catch { /* lock may already have been removed */ } };
}
