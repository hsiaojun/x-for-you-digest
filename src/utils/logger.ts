import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { localDateKey } from "./time.js";

export function log(message: string): void {
  const line = `[${new Date().toLocaleTimeString()}] ${message}`;
  console.log(line);
  // 日志文件按本地日期切分，避免 UTC 日期在夜间导致文件名与本地日期不一致。
  const file = resolve("logs", `digest-${localDateKey()}.log`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${line}\n`, { mode: 0o600 });
}
