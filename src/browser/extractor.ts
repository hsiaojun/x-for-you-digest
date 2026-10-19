import type { Page } from "playwright";
import type { ExtractedPost } from "../domain/post.js";
import { parseStatusUrl } from "../utils/url.js";

export async function extractPosts(page: Page): Promise<ExtractedPost[]> {
  return page.locator("article").evaluateAll(extractArticleElements);
}

// This callback is serialized into the page by Playwright, so keep all selectors and logic local.
export function extractArticleElements(articles: Element[]): ExtractedPost[] {
  const output: ExtractedPost[] = [];
  const parseUrl = (raw: string): { tweetId: string; handle: string | null; canonicalUrl: string } | null => {
    try {
      const url = new URL(raw, "https://x.com");
      if (!new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com"]).has(url.hostname.toLowerCase())) return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const index = parts.findIndex((part) => part.toLowerCase() === "status");
      if (index < 1 || !/^\d+$/.test(parts[index + 1] ?? "")) return null;
      const handle = parts[index - 1] ?? null;
      const tweetId = parts[index + 1]!;
      return { tweetId, handle, canonicalUrl: `https://x.com/${handle}/status/${tweetId}` };
    } catch { return null; }
  };
  const seen = new Set<string>();
  for (const rawArticle of articles) {
    const article = rawArticle as HTMLElement;
    const time = article.querySelector("time");
    const timeAnchor = time?.closest<HTMLAnchorElement>('a[href*="/status/"]') ?? null;
    const anchors = Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'));
    const parsed = (timeAnchor ? parseUrl(timeAnchor.href) : null) ?? anchors.map((a) => parseUrl(a.href)).find(Boolean) ?? null;
    if (!parsed || seen.has(parsed.tweetId)) continue;
    seen.add(parsed.tweetId);
    const visibleText = (node: Element): string => ((node as HTMLElement).innerText || node.textContent || "").trim();
    const textNodes = Array.from(article.querySelectorAll<HTMLElement>('[data-testid="tweetText"]'));
    const fallbackText = visibleText(article).split("\n").filter((line) =>
      line.trim() && !/^(reply|repost|like|share|bookmark|promoted|推广|广告|回复|转发|喜欢)$/i.test(line.trim())
    ).join("\n").trim();
    const authorNodes = Array.from(article.querySelectorAll<HTMLElement>("[dir=auto]"));
    const authorName = authorNodes.map(visibleText).find((value) => value && !value.startsWith("@")) ?? null;
    const text = textNodes.map(visibleText).filter(Boolean).join("\n") || fallbackText || null;
    const bodyText = visibleText(article);
    output.push({
      ...parsed,
      authorHandle: parsed.handle,
      authorName,
      text,
      publishedAt: time?.getAttribute("datetime") ?? null,
      isReply: /replying to|回复了/i.test(bodyText),
      isRepost: /reposted|retweeted|转发了/i.test(bodyText.slice(0, 160)),
      isQuote: anchors.length > 1,
      isPromoted: /promoted|推广|广告/i.test(bodyText.slice(0, 300)),
      hasImage: article.querySelectorAll('img[src]').length > 1,
      hasVideo: article.querySelector("video") !== null,
    });
  }
  return output;
}

export function parsePostUrl(url: string) { return parseStatusUrl(url); }
