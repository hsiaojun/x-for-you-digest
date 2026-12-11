/**
 * 外部链接规范化、项目识别与事件分面判定（纯函数，无 I/O）。
 *
 * 目标：
 *  1. 规范化 GitHub 仓库与官方文章 URL，作为高置信聚类锚点；
 *  2. 识别同一项目下的不同事件分面（发布 / 重大升级 / 安全漏洞 / 教程），
 *     防止把整个项目历史压缩成一张卡片，同时通过 projects 建立跨话题关联。
 */

export type LinkKind = "github_repo" | "official_doc" | "article" | "other";

export type EventFacet = "release" | "major_update" | "security" | "tutorial" | "general";

export interface NormalizedLink {
  url: string;
  normalizedUrl: string;
  domain: string;
  kind: LinkKind;
  repoKey: string | null;
  projectName: string | null;
  repoUrl: string | null;
}

export interface ExtractedEntity {
  entity: string;
  kind: "project" | "model" | "version" | "tool" | "concept";
  weight: number;
}

const INTERNAL_X_HOSTS = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "pic.twitter.com",
  "pic.x.com",
]);

const GITHUB_RESERVED_SEGMENTS = new Set([
  "topics",
  "explore",
  "trending",
  "search",
  "settings",
  "notifications",
  "orgs",
  "marketplace",
  "sponsors",
  "features",
  "pricing",
  "about",
  "login",
  "signup",
  "pulls",
  "issues",
  "collections",
  "events",
]);

const OFFICIAL_DOC_DOMAINS = new Set([
  "openai.com",
  "anthropic.com",
  "ai.google.dev",
  "aistudio.google.com",
  "deepmind.google",
  "blog.google",
  "modelcontextprotocol.io",
  "playwright.dev",
  "react.dev",
  "go.dev",
  "rust-lang.org",
  "cloudflare.com",
  "arxiv.org",
  "huggingface.co",
]);

const ARTICLE_DOMAINS = new Set([
  "substack.com",
  "medium.com",
  "dev.to",
  "zhihu.com",
  "mp.weixin.qq.com",
  "juejin.cn",
]);

const TRACKING_QUERY_PARAMS = new Set([
  "ref",
  "ref_src",
  "ref_url",
  "s",
  "t",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
]);

function stripTrackingParams(url: URL): void {
  const keys = [...url.searchParams.keys()];
  for (const key of keys) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) {
      url.searchParams.delete(key);
    }
  }
  url.hash = "";
}

function classifyNonGithubKind(domain: string, pathname: string): LinkKind {
  if (
    OFFICIAL_DOC_DOMAINS.has(domain) ||
    domain.startsWith("docs.") ||
    domain.startsWith("developer.") ||
    domain.startsWith("developers.")
  ) {
    return "official_doc";
  }
  if (ARTICLE_DOMAINS.has(domain) || /\/(?:blog|posts|articles|news|p)\//i.test(pathname)) {
    return "article";
  }
  return "other";
}

/** 规范化单条外部链接，并识别 GitHub 仓库与官方资料类型。 */
export function normalizeExternalUrl(raw: string): NormalizedLink | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const domain = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!domain || INTERNAL_X_HOSTS.has(domain)) return null;

    stripTrackingParams(parsed);
    parsed.hostname = domain;

    if (domain === "github.com") {
      const segments = parsed.pathname.split("/").filter(Boolean);
      const ownerRaw = segments[0];
      const repoRaw = segments[1];
      if (
        ownerRaw &&
        repoRaw &&
        !GITHUB_RESERVED_SEGMENTS.has(ownerRaw.toLowerCase()) &&
        !/^[.\s]+$/.test(repoRaw)
      ) {
        const owner = ownerRaw.toLowerCase();
        const cleanRepoName = repoRaw.replace(/\.git$/i, "");
        const repo = cleanRepoName.toLowerCase();
        if (repo) {
          const repoUrl = `https://github.com/${owner}/${repo}`;
          return {
            url: raw.trim(),
            normalizedUrl: repoUrl,
            domain,
            kind: "github_repo",
            repoKey: `github:${owner}/${repo}`,
            projectName: cleanRepoName,
            repoUrl,
          };
        }
      }
    }

    const cleanPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    const search = parsed.searchParams.toString();
    const normalizedUrl = `${parsed.protocol}//${domain}${cleanPath}${search ? `?${search}` : ""}`;
    return {
      url: raw.trim(),
      normalizedUrl,
      domain,
      kind: classifyNonGithubKind(domain, cleanPath),
      repoKey: null,
      projectName: null,
      repoUrl: null,
    };
  } catch {
    return null;
  }
}

/** 批量规范化外部链接并按 normalizedUrl 去重。 */
export function normalizeLinks(urls: readonly string[]): NormalizedLink[] {
  const byNorm = new Map<string, NormalizedLink>();
  for (const raw of urls) {
    const normalized = normalizeExternalUrl(raw);
    if (!normalized) continue;
    if (!byNorm.has(normalized.normalizedUrl)) {
      byNorm.set(normalized.normalizedUrl, normalized);
    }
  }
  return [...byNorm.values()];
}

/** 识别推文针对项目/事件的讨论分面，避免不同性质的大事件被混成一张卡片。 */
export function detectEventFacet(text: string | null | undefined, urls: readonly string[] = []): EventFacet {
  const body = text ?? "";
  const joinedUrls = urls.join(" ");
  if (
    /\b(cve-\d{4}-\d+|vulnerability|exploit|zero-day|0day|rce|xss|ssrf|breach|security\s+(?:advisory|patch|fix|flaw|issue))\b|安全漏洞|高危漏洞|漏洞预警|密钥泄露|安全公告|提权漏洞/i.test(
      body,
    ) ||
    /\/security\/advisories\//i.test(joinedUrls)
  ) {
    return "security";
  }
  if (
    /\b(major\s+(?:release|update|upgrade|rewrite)|breaking\s+change|architecture\s+redesign|complete\s+rewrite)\b|重大(?:更新|升级|版本|重构)|架构重构|大版本/i.test(
      body,
    )
  ) {
    return "major_update";
  }
  if (
    /\b(launch(?:ed|es|ing)?|open[- ]?sourc(?:ed|ing)|initial\s+release|first\s+release|introducing|announcing|just\s+released)\b|首次(?:发布|开源)|正式(?:发布|开源)|开源了|发布(?:了|新)/i.test(
      body,
    ) ||
    /\/releases\//i.test(joinedUrls)
  ) {
    return "release";
  }
  if (
    /\b(tutorial|walkthrough|how\s+to|hands[- ]?on|deep\s+dive|guide)\b|实测|体验|教程|上手|部署指南|评测/i.test(
      body,
    )
  ) {
    return "tutorial";
  }
  return "general";
}

/** 判定两个事件分面是否互斥（安全事件不混入普通发布/教程；首次发布不混入重大重构升级）。 */
export function facetsConflict(a: EventFacet, b: EventFacet): boolean {
  if ((a === "security") !== (b === "security")) return true;
  if ((a === "major_update" && b === "release") || (a === "release" && b === "major_update")) return true;
  return false;
}

/** 提取独立语义版本号（如 v1.0 / v2.0），用于同 GitHub 仓库下区分不同大版本话题。 */
export function extractStandaloneVersion(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = /\bv(\d+(?:\.\d+){0,2})\b/i.exec(text);
  const raw = match?.[1];
  if (!raw) return null;
  return raw.replace(/\.0+$/, "");
}

/** 从规范化链接与话题锚点抽取结构化实体，供 topic_entities 持久化与展示。 */
export function extractTopicEntities(
  links: ReadonlyArray<Pick<NormalizedLink, "kind" | "repoKey">>,
  anchors: ReadonlyMap<string, { term: string; weight: number; kind: string }>,
): ExtractedEntity[] {
  const entities = new Map<string, ExtractedEntity>();

  for (const link of links) {
    if (link.kind === "github_repo" && link.repoKey) {
      const display = link.repoKey.slice(7);
      entities.set(`project:${display}`, { entity: display, kind: "project", weight: 2.2 });
    }
  }

  for (const anchor of anchors.values()) {
    if (anchor.kind === "url" || anchor.term.startsWith("repo:") || anchor.term.startsWith("url:")) continue;
    if (anchor.kind === "quant") continue;
    const isVersion = /\d/.test(anchor.term) && anchor.kind === "latin";
    const kind: ExtractedEntity["kind"] = isVersion
      ? "version"
      : anchor.kind === "tag" || anchor.weight >= 1.3
        ? "tool"
        : "concept";
    const key = `${kind}:${anchor.term}`;
    const existing = entities.get(key);
    if (!existing || anchor.weight > existing.weight) {
      entities.set(key, { entity: anchor.term, kind, weight: Math.round(anchor.weight * 100) / 100 });
    }
  }

  return [...entities.values()].sort((a, b) => b.weight - a.weight || a.entity.localeCompare(b.entity)).slice(0, 20);
}
