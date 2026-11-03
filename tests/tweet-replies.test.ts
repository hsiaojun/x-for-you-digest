import { describe, expect, it } from "vitest";
import type { ExtractedPost } from "../src/domain/post.js";
import { repliesFromPosts } from "../src/browser/tweet-replies.js";

function post(overrides: Partial<ExtractedPost> = {}): ExtractedPost {
  return {
    tweetId: "1",
    authorHandle: "alice",
    authorName: "Alice",
    text: "a reply",
    canonicalUrl: "https://x.com/alice/status/1",
    publishedAt: null,
    isReply: true,
    isRepost: false,
    isQuote: false,
    isPromoted: false,
    hasImage: false,
    hasVideo: false,
    ...overrides,
  };
}

describe("repliesFromPosts", () => {
  it("drops the focal tweet itself and keeps the replies", () => {
    const replies = repliesFromPosts(
      [
        post({ tweetId: "100", text: "原帖正文" }),
        post({ tweetId: "200", text: "第一条回复" }),
        post({ tweetId: "300", text: "第二条回复" }),
      ],
      "100",
    );
    expect(replies.map((reply) => reply.tweetId)).toEqual(["200", "300"]);
  });

  it("skips empty text and deduplicates repeated tweet ids", () => {
    const replies = repliesFromPosts(
      [
        post({ tweetId: "200", text: "   " }),
        post({ tweetId: "300", text: "有用的回复" }),
        post({ tweetId: "300", text: "重复出现的同一条" }),
      ],
      "100",
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ tweetId: "300", text: "有用的回复" });
  });

  it("maps author and link fields through", () => {
    const replies = repliesFromPosts([post({ tweetId: "9", authorHandle: "bob", text: "hi" })], "1");
    expect(replies[0]).toMatchObject({
      tweetId: "9",
      authorHandle: "bob",
      canonicalUrl: "https://x.com/alice/status/1",
    });
  });
});
