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

  it("extracts external links, resolved t.co display links, and media URLs while skipping X/avatar noise", () => {
    const statusAnchor = { href: "https://x.com/dev/status/987654321" } as HTMLAnchorElement;
    const tcoAnchor = {
      href: "https://t.co/abc123",
      innerText: "github.com/acme/muse-extensions",
      textContent: "github.com/acme/muse-extensions",
    } as HTMLAnchorElement;
    const directDocAnchor = {
      href: "https://openai.com/index/codex-skills/?utm_source=x",
      innerText: "OpenAI Blog",
      textContent: "OpenAI Blog",
    } as HTMLAnchorElement;
    const avatarImg = { src: "https://pbs.twimg.com/profile_images/123/avatar.jpg" } as HTMLImageElement;
    const mediaImg = { src: "https://pbs.twimg.com/media/AbCdEf.jpg?format=jpg" } as HTMLImageElement;
    const time = {
      getAttribute: (name: string) => (name === "datetime" ? "2026-12-10T08:00:00.000Z" : null),
      closest: () => statusAnchor,
    } as unknown as HTMLTimeElement;
    const text = {
      innerText: "Check https://docs.modelcontextprotocol.io/spec for details.",
      textContent: "Check https://docs.modelcontextprotocol.io/spec for details.",
    } as HTMLElement;
    const article = {
      innerText: "Dev\n@dev\nCheck https://docs.modelcontextprotocol.io/spec for details.",
      textContent: "Dev @dev Check https://docs.modelcontextprotocol.io/spec for details.",
      querySelector: (selector: string) => (selector === "time" ? time : null),
      querySelectorAll: (selector: string) => {
        if (selector === 'a[href*="/status/"]') return [statusAnchor];
        if (selector === "a[href]") return [statusAnchor, tcoAnchor, directDocAnchor];
        if (selector === '[data-testid="tweetText"]') return [text];
        if (selector === "[dir=auto]") return [];
        if (selector === "img[src]") return [avatarImg, mediaImg];
        if (selector === "video[poster]") return [];
        return [];
      },
    } as unknown as Element;

    const posts = extractArticleElements([article]);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.externalLinks).toEqual([
      "https://github.com/acme/muse-extensions",
      "https://openai.com/index/codex-skills/?utm_source=x",
      "https://docs.modelcontextprotocol.io/spec",
    ]);
    expect(posts[0]!.mediaUrls).toEqual(["https://pbs.twimg.com/media/AbCdEf.jpg?format=jpg"]);
  });
});
