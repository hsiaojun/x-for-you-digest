import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type BrowserContext } from "playwright";

export async function openPersistentContext(profilePath: string, headless: boolean): Promise<BrowserContext> {
  const absolute = resolve(profilePath);
  mkdirSync(absolute, { recursive: true, mode: 0o700 });
  try {
    return await chromium.launchPersistentContext(absolute, { headless });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Executable doesn't exist/i.test(message)) {
      throw new Error(
        `Playwright Chromium 未安装或版本与依赖不匹配。请先运行：\n  npx playwright install chromium\n期望路径：${chromium.executablePath()}`,
      );
    }
    throw error;
  }
}
