import { describe, expect, it } from "vitest";
import {
  compareTermKind,
  extractTermDetail,
  extractTerms,
  isVersionLike,
  normalizePostText,
  termKind,
  type TermKind,
} from "../src/domain/terms.js";

/** 与实现无关的“确定性排序”断言：同分同类的词必须落到同一个顺序上。 */
function orderedTerms(frequency: Map<string, number>): string[] {
  return [...frequency.entries()]
    .map(([term, weight]) => ({ term, weight, kind: termKind(term) }))
    .sort((a, b) => b.weight - a.weight || compareTermKind(a.kind, b.kind) || a.term.localeCompare(b.term))
    .map((entry) => entry.term);
}

describe("关键词抽取", () => {
  it("抽出英文专名、版本号、数量单位与标签", () => {
    const terms = extractTerms("OpenAI 发布 GPT-5.2，上下文 1M tokens。#AI @openai 100 万");
    expect(terms.get("openai"), "英文专名应保留为小写词").toBeGreaterThan(0);
    expect(terms.get("gpt-5.2"), "版本号应作为一个整体词").toBeGreaterThan(0);
    expect(terms.get("tokens")).toBeGreaterThan(0);
    expect(terms.get("1m"), "「1M」应归一化为数量单位").toBeGreaterThan(0);
    expect(terms.get("100万"), "「100 万」应归一化为数量单位").toBeGreaterThan(0);
    expect(terms.get("#ai"), "话题标签应保留 # 前缀").toBeGreaterThan(0);
    expect(terms.get("@openai"), "提及标签应保留 @ 前缀").toBeGreaterThan(0);
  });

  it("中文没有分词器时仍能抽出专名级字组", () => {
    const terms = extractTerms("星舰第五次试飞成功，助推器被筷子夹住。");
    expect(terms.get("星舰"), "「星舰」是整段中文串，应被当作完整词").toBeGreaterThan(0);
    expect(terms.get("助推器"), "三字专名应被抽出").toBeGreaterThan(0);
  });

  it("同一份正文重复抽取得到完全相同的结果", () => {
    const text = "OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。";
    expect([...extractTerms(text).entries()]).toEqual([...extractTerms(text).entries()]);
    expect([...extractTermDetail(text).strong]).toEqual([...extractTermDetail(text).strong]);
  });

  it("按词形给出正确的词类", () => {
    expect(termKind("gpt-5.2")).toBe("latin");
    expect(termKind("qwen3")).toBe("latin");
    expect(termKind("1m")).toBe("quant");
    expect(termKind("100万")).toBe("quant");
    expect(termKind("30%")).toBe("quant");
    expect(termKind("#ai")).toBe("tag");
    expect(termKind("@openai")).toBe("tag");
    expect(termKind("星舰")).toBe("cjk");
  });

  it("区分型号词与纯数量单位", () => {
    expect(isVersionLike("gpt-5.2")).toBe(true);
    expect(isVersionLike("qwen3")).toBe(true);
    expect(isVersionLike("deepseek")).toBe(false);
    expect(isVersionLike("1m"), "数量单位不是型号").toBe(false);
    expect(isVersionLike("100万")).toBe(false);
  });

  it("空正文不产生关键词", () => {
    expect(extractTerms(null).size).toBe(0);
    expect(extractTerms(undefined).size).toBe(0);
    expect(extractTerms("").size).toBe(0);
    expect(extractTerms("   ").size).toBe(0);
  });
});

describe("链接剔除", () => {
  it("纯链接正文不产生任何关键词", () => {
    expect(extractTerms("https://example.com/article/12345").size).toBe(0);
    expect(extractTerms("https://t.co/abc123").size).toBe(0);
    expect(extractTerms("https://t.co/abc123 https://example.com/x?y=1").size).toBe(0);
  });

  it("正文里的链接被剔除，但周围文字仍保留", () => {
    const terms = extractTerms("查看 https://t.co/abc123");
    expect(terms.get("查看")).toBeGreaterThan(0);
    for (const leftover of ["https", "http", "t.co", "tco", "abc123", "example", "com", "www"]) {
      expect(terms.has(leftover), `链接残片 ${leftover} 不应成为关键词`).toBe(false);
    }
  });

  it("归一化去掉链接与零宽字符并统一小写", () => {
    const normalized = normalizePostText("Look https://t.co/abc123\u200b and WWW");
    expect(normalized).not.toContain("https");
    expect(normalized).not.toContain("abc123");
    expect(normalized).not.toContain("\u200b");
    expect(normalized).toBe(normalized.toLowerCase());
    expect(normalized).toContain("look");
    expect(normalized).toContain("www");
  });
});

describe("停用词", () => {
  it("纯停用词正文不产生关键词", () => {
    expect(extractTerms("发布 已经 我们 这个 还是 可以").size).toBe(0);
    expect(extractTerms("the and of to is are").size).toBe(0);
  });

  it("停用词不会混进关键词列表", () => {
    const terms = extractTerms("OpenAI 已经发布 GPT-5.2，我们觉得很强大。");
    expect(terms.get("openai")).toBeGreaterThan(0);
    expect(terms.has("已经"), "「已经」是停用词").toBe(false);
    expect(terms.has("发布"), "「发布」是停用词").toBe(false);
    expect(terms.has("我们"), "「我们」是停用词").toBe(false);
    expect(terms.has("the")).toBe(false);
  });

  it("结构化词与字组碎片被区分开", () => {
    const detail = extractTermDetail("星舰第五次试飞成功。");
    expect(detail.strong.has("星舰"), "完整词应进入强词集合").toBe(true);
    expect(detail.frequency.get("星舰")).toBeGreaterThan(0);
    // 强词集合是词频表的子集：不会凭空造出词。
    for (const term of detail.strong) expect(detail.frequency.has(term), `${term} 必须在词频表里`).toBe(true);
  });
});

describe("词类排序（同分时的确定性）", () => {
  it("词类顺序固定为 tag -> quant -> latin -> cjk", () => {
    const kinds: TermKind[] = ["tag", "quant", "latin", "cjk"];
    for (let i = 0; i < kinds.length - 1; i++) {
      expect(compareTermKind(kinds[i]!, kinds[i + 1]!), `${kinds[i]} 应排在 ${kinds[i + 1]} 之前`).toBeLessThan(0);
    }
    expect(compareTermKind("cjk", "tag")).toBeGreaterThan(0);
    expect(compareTermKind("latin", "latin")).toBe(0);
  });

  it("同分时排序结果与插入顺序无关", () => {
    const forward = new Map<string, number>([
      ["星舰", 1],
      ["openai", 1],
      ["100万", 1],
      ["#ai", 1],
      ["zzz", 1],
      ["aaa", 1],
    ]);
    const backward = new Map<string, number>([
      ["aaa", 1],
      ["zzz", 1],
      ["#ai", 1],
      ["100万", 1],
      ["openai", 1],
      ["星舰", 1],
    ]);
    expect(orderedTerms(forward)).toEqual(orderedTerms(backward));
  });

  it("同分时先按词类、再按字典序", () => {
    const ordered = orderedTerms(new Map<string, number>([
      ["星舰", 1],
      ["openai", 1],
      ["100万", 1],
      ["#ai", 1],
      ["zzz", 1],
      ["aaa", 1],
    ]));
    expect(ordered).toEqual(["#ai", "100万", "aaa", "openai", "zzz", "星舰"]);
  });

  it("分高的排在前面", () => {
    expect(orderedTerms(new Map([["c", 1], ["b", 3], ["a", 3]]))).toEqual(["a", "b", "c"]);
  });

  it("真实正文的排序结果稳定，数量单位最靠前", () => {
    const frequency = extractTerms("OpenAI 发布 GPT-5.2，上下文提升到 1M tokens。");
    expect(orderedTerms(frequency)).toEqual(orderedTerms(frequency));
    expect(orderedTerms(frequency)[0]).toBe("1m");
  });
});
