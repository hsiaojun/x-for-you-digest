import { describe, expect, it } from "vitest";
import { extractArticleElements } from "../src/browser/extractor.js";

describe("rendered article extraction", () => {
  it("extracts identity, text, author, time and media from an offline DOM fixture", () => {
    const anchor = {
      href: "https://x.com/example/status/123456789?s=20",
    } as HTMLAnchorElement;
    const time = {
      getAttribute: (name: string) => name === "datetime" ? "2026-09-29T10:00:00.000Z" : null,
      closest: () => anchor,
    } as unknown as HTMLTimeElement;
    const text = { innerText: "An offline fixture post", textContent: "An offline fixture post" } as HTMLElement;
    const author = { innerText: "Example Author", textContent: "Example Author" } as HTMLElement;
    const handle = { innerText: "@example", textContent: "@example" } as HTMLElement;
    const article = {
      innerText: "An offline fixture post\nExample Author\n@example\nnow",
      textContent: "An offline fixture post Example Author @example now",
      querySelector: (selector: string) => selector === "time" ? time : selector === "video" ? {} : null,
      querySelectorAll: (selector: string) => {
        if (selector === 'a[href*="/status/"]') return [anchor];
        if (selector === '[data-testid="tweetText"]') return [text];
        if (selector === "[dir=auto]") return [author, handle];
        if (selector === 'img[src]') return [{}, {}];
        return [];
      },
    } as unknown as Element;
    const posts = extractArticleElements([article]);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      tweetId: "123456789", authorHandle: "example", authorName: "Example Author",
      text: "An offline fixture post", canonicalUrl: "https://x.com/example/status/123456789",
      publishedAt: "2026-09-29T10:00:00.000Z", hasImage: true, hasVideo: true,
    });
  });
});
