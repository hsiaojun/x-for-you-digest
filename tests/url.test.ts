import { describe, expect, it } from "vitest";
import { canonicalStatusUrl, parseStatusUrl } from "../src/utils/url.js";

describe("status URL helpers", () => {
  it("extracts tweet id and canonical URL", () => {
    expect(parseStatusUrl("https://x.com/example/status/123456789")).toEqual({
      tweetId: "123456789", handle: "example", canonicalUrl: "https://x.com/example/status/123456789",
    });
  });
  it("normalizes query parameters", () => {
    expect(canonicalStatusUrl("https://twitter.com/example/status/123456789?s=20&t=abc"))
      .toBe("https://x.com/example/status/123456789");
  });
  it("rejects unrelated domains and malformed ids", () => {
    expect(parseStatusUrl("https://notx.com/user/status/123")).toBeNull();
    expect(parseStatusUrl("https://attacker.x.com/user/status/123")).toBeNull();
    expect(parseStatusUrl("https://x.com/user/status/nope")).toBeNull();
  });
});
