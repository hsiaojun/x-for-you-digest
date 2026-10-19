import type { Page } from "playwright";
import type { StopReason } from "../domain/capture-run.js";

const RESTRICTION_PATTERNS: Array<[StopReason, RegExp]> = [
  ["rate_limited", /rate limit|too many requests|请求过于频繁|达到频率限制/i],
  ["challenge", /captcha|verify your identity|authenticate your account|security challenge|challenge required|try again later|验证你的身份|身份验证|机器人验证|验证码/i],
  ["challenge", /access denied|account access limited|访问被拒绝|账号访问受限/i],
];

export async function detectStopCondition(page: Page): Promise<StopReason | "login_required" | null> {
  const url = page.url().toLowerCase();
  if (url.includes("/login") || url.includes("/i/flow/login")) return "login_required";
  // X 的登录/引导流程（如 /i/jf/onboarding?redirect_after_login=...）说明登录尚未真正完成。
  if (url.includes("/i/jf/onboarding") || url.includes("/i/flow/")) return "login_required";
  const body = (await page.locator("body").innerText().catch(() => "")).slice(0, 20_000);
  for (const [reason, pattern] of RESTRICTION_PATTERNS) if (pattern.test(body)) return reason;
  const hasArticles = await page.locator("article").count().catch(() => 0);
  const loginLink = await page.locator('a[href="/login"],a[href="/i/flow/login"]').count().catch(() => 0);
  if (!hasArticles && loginLink > 0) return "login_required";
  if (!hasArticles && /^(log in|sign in|登录|注册|加入)/im.test(body)) return "login_required";
  return null;
}

const FOR_YOU_LABELS: ReadonlySet<string> = new Set(["for you", "foryou", "为你推荐", "為你推薦"]);

/** X 不同语言/排版下标签文本可能带多余空白或不可见字符，先归一化再比较。 */
export function isForYouTabLabel(value: string): boolean {
  const normalized = value.replace(/[\s\u200b\u200c\u200d\ufeff]+/g, " ").trim().toLowerCase();
  return FOR_YOU_LABELS.has(normalized);
}

/**
 * X 是单页应用：domcontentloaded 只保证 HTML 解析完，不保证信息流（文章或时间线 tab）
 * 已经渲染。若在此之后立刻判定 page_failure，会把“还没渲染出来”误报成“页面坏了”。
 * 这里轮询等待时间线出现，超时（或页面崩溃）才判定失败。
 */
export async function waitForTimelineRender(page: Page, timeoutMs: number): Promise<boolean> {
  try {
    await page.waitForFunction(() => {
      return document.querySelectorAll("article").length > 0 || document.querySelectorAll('[role="tab"]').length > 0;
    }, undefined, { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export async function goToForYou(page: Page): Promise<boolean> {
  const tabs = page.locator('[role="tab"]');
  const count = await tabs.count();
  for (let i = 0; i < count; i++) {
    const tab = tabs.nth(i);
    const text = (await tab.innerText().catch(() => "")).trim();
    if (!isForYouTabLabel(text)) {
      const label = await tab.getAttribute("aria-label").catch(() => null);
      if (!isForYouTabLabel(label ?? "")) continue;
    }
    const selected = await tab.getAttribute("aria-selected");
    if (selected !== "true") await tab.click();
    return true;
  }
  return (await page.locator("article").count()) > 0;
}
