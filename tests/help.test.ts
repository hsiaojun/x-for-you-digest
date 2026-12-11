import { describe, it, expect } from "vitest";
import { RUN_SCRIPTS, renderRunHelp } from "../src/help.js";

describe("npm run help 命令清单", () => {
  it("覆盖 README 命令表里除 build/test/typecheck 外的全部命令", () => {
    const expected = [
      "npm run login",
      "npm run capture",
      "npm run daily",
      "npm run brief",
      "npm run enrich",
      "npm run review",
      "npm run topic -- <idOrSlug>",
      "npm run library",
      "npm run search -- <query>",
      "npm run merge -- <target> <sources...>",
      "npm run recluster",
      "npm run classify",
      "npm run doctor",
      "npm run stats",
      "npm run llm",
    ];
    for (const script of expected) {
      expect(RUN_SCRIPTS.some((entry) => entry.script === script), `缺少 ${script}`).toBe(true);
    }
  });

  it("每条命令都有非空的中文释义", () => {
    for (const entry of RUN_SCRIPTS) {
      expect(entry.script.length).toBeGreaterThan(0);
      expect(entry.meaning.trim().length).toBeGreaterThan(0);
    }
  });

  it("脚本名不重复", () => {
    const seen = new Set<string>();
    for (const entry of RUN_SCRIPTS) {
      expect(seen.has(entry.script)).toBe(false);
      seen.add(entry.script);
    }
  });

  it("renderRunHelp 包含每条命令与释义", () => {
    const text = renderRunHelp();
    for (const entry of RUN_SCRIPTS) {
      expect(text).toContain(entry.script);
      expect(text).toContain(entry.meaning);
    }
    expect(text).toContain("npm run help");
  });
});
