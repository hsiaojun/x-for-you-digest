export interface ParsedStatusUrl {
  tweetId: string;
  handle: string | null;
  canonicalUrl: string;
}

export function parseStatusUrl(input: string): ParsedStatusUrl | null {
  try {
    const url = new URL(input, "https://x.com");
    if (!new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com"]).has(url.hostname.toLowerCase())) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const statusIndex = parts.findIndex((part) => part.toLowerCase() === "status");
    if (statusIndex < 1 || !/^\d+$/.test(parts[statusIndex + 1] ?? "")) return null;
    const handle = parts[statusIndex - 1] ?? null;
    const tweetId = parts[statusIndex + 1]!;
    return { tweetId, handle, canonicalUrl: `https://x.com/${handle}/status/${tweetId}` };
  } catch {
    return null;
  }
}

export function canonicalStatusUrl(input: string): string | null {
  return parseStatusUrl(input)?.canonicalUrl ?? null;
}
