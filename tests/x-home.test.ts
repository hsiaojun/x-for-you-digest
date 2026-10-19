import { describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { detectStopCondition, goToForYou, isForYouTabLabel, waitForTimelineRender } from "../src/browser/x-home.js";

function pageAt(url: string): Page {
  // Only the URL is needed; these paths return before any DOM access.
  return { url: () => url } as unknown as Page;
}

interface FakeTab { text: string; label?: string; selected?: string }

function fakePage(tabs: FakeTab[], articleCount: number): Page {
  const locator = (selector: string) => {
    if (selector === '[role="tab"]') {
      return {
        count: async () => tabs.length,
        nth: (index: number) => ({
          innerText: async () => tabs[index]!.text,
          getAttribute: async (name: string) => {
            if (name === "aria-selected") return tabs[index]!.selected ?? null;
            if (name === "aria-label") return tabs[index]!.label ?? null;
            return null;
          },
          click: async () => { tabs[index]!.selected = "true"; },
        }),
      };
    }
    if (selector === "article") return { count: async () => articleCount };
    throw new Error(`unexpected selector: ${selector}`);
  };
  return { locator } as unknown as Page;
}

describe("X stop-condition URL detection", () => {
  it("treats the login flow as login_required", async () => {
    expect(await detectStopCondition(pageAt("https://x.com/i/flow/login"))).toBe("login_required");
    expect(await detectStopCondition(pageAt("https://x.com/login"))).toBe("login_required");
  });
  it("treats X's onboarding / login journey as login_required", async () => {
    expect(await detectStopCondition(
      pageAt("https://x.com/i/jf/onboarding/web?redirect_after_login=%2Fhome&mode=login#/s/knowledge_check"),
    )).toBe("login_required");
  });
});

describe("For You tab selection", () => {
  it("normalizes whitespace, case and locale variants", () => {
    expect(isForYouTabLabel("For you")).toBe(true);
    expect(isForYouTabLabel(" For  you\n")).toBe(true);
    expect(isForYouTabLabel("为你推荐")).toBe(true);
    expect(isForYouTabLabel("為你推薦")).toBe(true);
    expect(isForYouTabLabel("Following")).toBe(false);
    expect(isForYouTabLabel("关注")).toBe(false);
    expect(isForYouTabLabel("")).toBe(false);
  });

  it("clicks the For you tab when it is not selected", async () => {
    const tabs: FakeTab[] = [
      { text: "Following", selected: "true" },
      { text: "For you", selected: "false" },
    ];
    expect(await goToForYou(fakePage(tabs, 0))).toBe(true);
    expect(tabs[1]!.selected).toBe("true");
  });

  it("does not click when For you is already selected", async () => {
    const tabs: FakeTab[] = [{ text: "For you", selected: "true" }];
    expect(await goToForYou(fakePage(tabs, 0))).toBe(true);
    expect(tabs[0]!.selected).toBe("true");
  });

  it("uses aria-label when the tab text is empty", async () => {
    const tabs: FakeTab[] = [{ text: "", label: "For you", selected: "false" }];
    expect(await goToForYou(fakePage(tabs, 0))).toBe(true);
    expect(tabs[0]!.selected).toBe("true");
  });

  it("falls back to existing articles when no For you tab is found", async () => {
    expect(await goToForYou(fakePage([{ text: "Following" }], 3))).toBe(true);
    expect(await goToForYou(fakePage([{ text: "Following" }], 0))).toBe(false);
  });
});

describe("timeline render wait (SPA race guard)", () => {
  it("resolves true when waitForFunction returns without throwing", async () => {
    const page = {
      waitForFunction: async () => { /* resolves when timeline is present */ },
    } as unknown as Page;
    expect(await waitForTimelineRender(page, 1000)).toBe(true);
  });

  it("returns false when the timeline never renders within the timeout", async () => {
    const page = {
      waitForFunction: async () => { throw new Error("timeout"); },
    } as unknown as Page;
    expect(await waitForTimelineRender(page, 1)).toBe(false);
  });
});
