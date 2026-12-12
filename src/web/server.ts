/**
 * 本地网页版服务：把 CLI 的能力包一层 HTTP，浏览器里点按钮即可用。
 *
 * 只监听 127.0.0.1（本机），不对外暴露；无鉴权、无跨域，仅本机单用户使用。
 * 路由：
 *   GET  /                  单页 HTML
 *   GET  /api/state?date=   当天归类视图（分类 + 零散 + 汇总文案）
 *   GET  /api/topic/:id     单个话题详情（卡片 + 相关帖子 + 原始链接 + 反馈计数）
 *   GET  /api/capture/status 当前采集进度（供进度条轮询）
 *   GET  /api/research-links?q=  一键外搜的深链接（纯 URL 拼接，不发网络请求）
 *   POST /api/capture       触发一次「采集 → 归纳 → 简报」（会弹出浏览器窗口）
 *   POST /api/tweet/:id/analyze  深入读取该推文的评论并总结（按需，只读）
 *   POST /api/explain       划词解释（按词条缓存）
 *   POST /api/topic/:id/split    把选中的帖子拆成一个新话题
 *   POST /api/topic/:id/feedback 记录话题反馈（good/mixed）
 *   POST /api/topic/:id/ask      就某个话题追问
 *   POST /api/topic/:id/read     标记已读/未读（body.value: boolean）
 *   POST /api/topic/:id/favorite 收藏/取消收藏（body.value: boolean）
 *   POST /api/summary?date= 生成确定性今日汇总文案
 *
 * 所有数据库访问都用短连接（open → 用 → close），与 CLI 任务保持一致，
 * 避免长连接和 WAL 下多进程读写互相阻塞。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { AppConfig } from "../config.js";
import { loadConfig } from "../config.js";
import { openDatabase } from "../db/index.js";
import { Repository } from "../db/repository.js";
import type { TopicCard } from "../domain/topic.js";
import { runDaily, type DailyProgress } from "../jobs/daily.js";
import { analyzeTweetComments } from "../jobs/tweet-summary.js";
import { askAboutTopic, explainTerm } from "../jobs/explain.js";
import type { CaptureProgress } from "../jobs/capture.js";
import { validateDate } from "../jobs/brief.js";
import { localDateKey } from "../utils/time.js";
import { handleV2Api } from "./api-v2.js";
import { buildResearchLinks, buildStateView, type StateView } from "./view.js";
import { renderPage } from "./page.js";

export interface WebOptions {
  port?: number;
  /** 是否在启动后自动打开浏览器；默认 true。 */
  open?: boolean;
}

export interface WebServerHandlerOptions {
  interestsPath?: string;
  staticDir?: string;
  runDailyImpl?: typeof runDaily;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const DEFAULT_PORT = 4317;
const HOST = "127.0.0.1";

interface TopicDetail {
  id: number;
  slug: string;
  title: string;
  category: string;
  status: string;
  postCount: number;
  observationCount: number;
  authorCount: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  card: TopicCard | null;
  posts: Array<{
    tweetId: string;
    author: string | null;
    text: string | null;
    url: string;
    seenCount: number;
    publishedAt: string | null;
    /** 已缓存的评论区总结（按需生成）；没有则为 null。 */
    summary: { text: string; generatedAt: string; model: string | null } | null;
  }>;
  authors: string[];
  /** 话题反馈计数（👍 归得对 / 👎 太杂了）。 */
  feedback: { good: number; mixed: number };
  /** 本地标记：已读 / 收藏。 */
  mark: { read: boolean; favorite: boolean };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendText(res: ServerResponse, status: number, body: string, contentType = "text/plain; charset=utf-8"): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

/** 读取并解析 JSON 请求体（限制 1MB，防止误传大文件）。 */
function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
      if (data.length > 1_000_000) {
        reject(new Error("请求体过大"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!data.trim()) {
        resolveBody({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(data);
        resolveBody(parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function parseDate(raw: string | null): string {
  const date = raw && raw.trim() ? raw.trim() : localDateKey();
  validateDate(date);
  return date;
}

function readState(config: AppConfig, date: string): StateView {
  const db = openDatabase(config.databasePath);
  try {
    const repository = new Repository(db);
    const brief = repository.getDailyBrief(date, config.excludePromotedFromDigest);
    const marks = repository.getTopicMarks(brief.topics.map((topic) => topic.id));
    const markMap = new Map<number, { read: boolean; favorite: boolean }>();
    for (const [topicId, mark] of marks) {
      markMap.set(topicId, { read: Boolean(mark.read_at), favorite: Boolean(mark.favorite_at) });
    }
    return buildStateView(brief, date, markMap);
  } finally {
    db.close();
  }
}

function readTopic(config: AppConfig, id: number): TopicDetail | null {
  const db = openDatabase(config.databasePath);
  try {
    const repository = new Repository(db);
    const topic = repository.getTopic(id);
    if (!topic) return null;
    let card: TopicCard | null = null;
    if (typeof topic.card_json === "string" && topic.card_json.trim()) {
      try {
        card = JSON.parse(topic.card_json) as TopicCard;
      } catch {
        card = null;
      }
    }
    const posts = repository.getTopicPosts(id, 50).map((post) => {
      const cached = repository.getTweetSummary(post.tweet_id);
      return {
        tweetId: post.tweet_id,
        author: post.author_handle ? `@${post.author_handle}` : post.author_name ?? null,
        text: post.text,
        url: post.canonical_url,
        seenCount: post.seen_count,
        publishedAt: post.published_at,
        summary:
          cached && cached.summary
            ? { text: cached.summary, generatedAt: cached.generated_at, model: cached.model }
            : null,
      };
    });
    return {
      id: topic.id,
      slug: topic.slug,
      title: topic.title,
      category: card?.category ?? "其他",
      status: topic.status,
      postCount: topic.post_count,
      observationCount: topic.observation_count,
      authorCount: topic.author_count,
      firstSeenAt: topic.first_seen_at,
      lastSeenAt: topic.last_seen_at,
      card,
      posts,
      authors: repository.getTopicAuthors(id),
      feedback: repository.getTopicFeedback(id),
      mark: (() => {
        const mark = repository.getTopicMark(id);
        return { read: Boolean(mark?.read_at), favorite: Boolean(mark?.favorite_at) };
      })(),
    };
  } finally {
    db.close();
  }
}

function tryServeStatic(staticDir: string, pathname: string, res: ServerResponse): boolean {
  const indexHtml = join(staticDir, "index.html");
  if (!existsSync(indexHtml)) return false;

  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: "非法路径" });
    return true;
  }

  const relative = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  if (relative.split(/[\\/]/).some((segment) => segment === "..")) {
    sendJson(res, 403, { error: "禁止访问" });
    return true;
  }

  const candidate = resolve(staticDir, relative);
  if (candidate !== staticDir && !candidate.startsWith(`${staticDir}${sep}`)) {
    sendJson(res, 403, { error: "禁止访问" });
    return true;
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    const ext = extname(candidate).toLowerCase();
    const mime = MIME_TYPES[ext] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
    res.end(readFileSync(candidate));
    return true;
  }

  // SPA 客户端路由（无文件扩展名）回退到 index.html
  if (!extname(relative)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(readFileSync(indexHtml));
    return true;
  }
  return false;
}

/** 创建可复用、可单测的本地 HTTP 请求处理器（仅绑定 127.0.0.1）。 */
export function createWebRequestHandler(
  config: AppConfig,
  options: WebServerHandlerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => void {
  const staticDir = resolve(options.staticDir ?? "dist/web-ui");
  const executeDaily = options.runDailyImpl ?? runDaily;
  let capturing = false;
  let analyzing = false;
  let captureProgress: DailyProgress | null = null;

  const startCapture = async () => {
    capturing = true;
    captureProgress = { uniquePosts: 0, scrollCount: 0, elapsedMs: 0, staleScrolls: 0, phase: "capture" };
    try {
      return await executeDaily(config, {
        onProgress: (progress) => {
          captureProgress = { ...progress };
        },
      });
    } finally {
      capturing = false;
      captureProgress = null;
    }
  };

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (!pathname.startsWith("/api/") && (method === "GET" || method === "HEAD")) {
      if (tryServeStatic(staticDir, pathname, res)) return;
      if (pathname === "/" || pathname === "/index.html") {
        sendText(res, 200, renderPage(), "text/html; charset=utf-8");
        return;
      }
    }

    if (
      await handleV2Api(req, res, url, {
        config,
        interestsPath: options.interestsPath,
        isCapturing: () => capturing,
        startCapture,
        readJsonBody,
        sendJson,
        sendText,
      })
    ) {
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      let date: string;
      try {
        date = parseDate(url.searchParams.get("date"));
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "日期无效" });
        return;
      }
      sendJson(res, 200, readState(config, date));
      return;
    }

    const topicMatch = /^\/api\/topic\/(\d+)$/.exec(pathname);
    if (method === "GET" && topicMatch) {
      const detail = readTopic(config, Number(topicMatch[1]));
      if (!detail) {
        sendJson(res, 404, { error: "话题不存在" });
        return;
      }
      sendJson(res, 200, detail);
      return;
    }

    const analyzeMatch = /^\/api\/tweet\/(\d+)\/analyze$/.exec(pathname);
    if (method === "POST" && analyzeMatch) {
      if (capturing) {
        sendJson(res, 409, { error: "正在采集，请等采集结束后再分析评论。" });
        return;
      }
      if (analyzing) {
        sendJson(res, 409, { error: "已有一次评论分析在进行中，请稍候。" });
        return;
      }
      analyzing = true;
      try {
        const force = url.searchParams.get("force") === "1";
        const result = await analyzeTweetComments(config, analyzeMatch[1]!, { force });
        sendJson(res, 200, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Profile 锁冲突属于并发问题，按 409 返回，让用户知道稍后再试。
        const status = /Profile|锁/.test(message) ? 409 : 500;
        sendJson(res, status, { error: message });
      } finally {
        analyzing = false;
      }
      return;
    }

    if (method === "POST" && pathname === "/api/capture") {
      if (capturing) {
        sendJson(res, 409, { error: "已有一次采集在进行中，请等它结束。" });
        return;
      }
      try {
        const result = await startCapture();
        sendJson(res, 200, { ok: true, result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(res, 500, { error: message });
      }
      return;
    }

    if (method === "GET" && pathname === "/api/capture/status") {
      sendJson(res, 200, {
        running: capturing,
        target: config.targetUniquePosts,
        uniquePosts: captureProgress?.uniquePosts ?? 0,
        scrollCount: captureProgress?.scrollCount ?? 0,
        elapsedMs: captureProgress?.elapsedMs ?? 0,
        staleScrolls: captureProgress?.staleScrolls ?? 0,
        phase: captureProgress?.phase ?? "capture",
        enrichCurrent: captureProgress?.enrichCurrent ?? 0,
        enrichTotal: captureProgress?.enrichTotal ?? 0,
        enrichTitle: captureProgress?.enrichTitle ?? null,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/explain") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体无效" });
        return;
      }
      const term = typeof body.term === "string" ? body.term : "";
      if (!term.trim()) {
        sendJson(res, 400, { error: "请先选中要解释的词或句子。" });
        return;
      }
      const context = typeof body.context === "string" ? body.context : null;
      const result = await explainTerm(config, term, { context });
      sendJson(res, 200, result);
      return;
    }

    if (method === "GET" && pathname === "/api/research-links") {
      sendJson(res, 200, { links: buildResearchLinks(url.searchParams.get("q") ?? "") });
      return;
    }

    const topicActionMatch = /^\/api\/topic\/(\d+)\/(split|feedback|ask|read|favorite)$/.exec(pathname);
    if (method === "POST" && topicActionMatch) {
      const topicId = Number(topicActionMatch[1]);
      const action = topicActionMatch[2];
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体无效" });
        return;
      }

      if (action === "read" || action === "favorite") {
        const value = typeof body.value === "boolean" ? body.value : true;
        const db = openDatabase(config.databasePath);
        try {
          const repository = new Repository(db);
          if (!repository.getTopic(topicId)) {
            sendJson(res, 404, { error: "话题不存在" });
            return;
          }
          if (action === "read") repository.setTopicRead(topicId, value);
          else repository.setTopicFavorite(topicId, value);
          const mark = repository.getTopicMark(topicId);
          sendJson(res, 200, {
            ok: true,
            mark: { read: Boolean(mark?.read_at), favorite: Boolean(mark?.favorite_at) },
          });
        } finally {
          db.close();
        }
        return;
      }

      if (action === "feedback") {
        const kind = body.kind === "mixed" ? "mixed" : body.kind === "good" ? "good" : null;
        if (!kind) {
          sendJson(res, 400, { error: "kind 必须是 good 或 mixed" });
          return;
        }
        const db = openDatabase(config.databasePath);
        try {
          const repository = new Repository(db);
          if (!repository.getTopic(topicId)) {
            sendJson(res, 404, { error: "话题不存在" });
            return;
          }
          repository.addTopicFeedback(topicId, kind);
          sendJson(res, 200, { ok: true, feedback: repository.getTopicFeedback(topicId) });
        } finally {
          db.close();
        }
        return;
      }

      if (action === "split") {
        if (capturing) {
          sendJson(res, 409, { error: "正在采集，请等采集结束后再拆分话题。" });
          return;
        }
        const rawIds = Array.isArray(body.tweetIds) ? body.tweetIds : [];
        const tweetIds = rawIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
        if (!tweetIds.length) {
          sendJson(res, 400, { error: "请先勾选要拆出去的帖子。" });
          return;
        }
        const db = openDatabase(config.databasePath);
        try {
          const result = new Repository(db).splitTopic(topicId, tweetIds);
          if (result.moved === 0) {
            sendJson(res, 400, { error: "没有可拆分的帖子（可能已不属于该话题）。" });
            return;
          }
          sendJson(res, 200, { ok: true, ...result });
        } finally {
          db.close();
        }
        return;
      }

      // action === "ask"
      const question = typeof body.question === "string" ? body.question : "";
      if (!question.trim()) {
        sendJson(res, 400, { error: "请先输入问题。" });
        return;
      }
      const answer = await askAboutTopic(config, topicId, question);
      sendJson(res, 200, answer);
      return;
    }

    if (method === "POST" && pathname === "/api/summary") {
      let date: string;
      try {
        date = parseDate(url.searchParams.get("date"));
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "日期无效" });
        return;
      }
      const state = readState(config, date);
      sendJson(res, 200, { date, summary: state.digest });
      return;
    }

    sendJson(res, 404, { error: "未找到该路径" });
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else res.end();
    });
  };
}

export async function startWeb(options: WebOptions = {}): Promise<void> {
  const config = loadConfig();
  const startPort = options.port && options.port > 0 ? options.port : DEFAULT_PORT;
  const server = createServer(createWebRequestHandler(config));

  const port = await listenOnFreePort(server, startPort);
  const pageUrl = `http://${HOST}:${port}/`;
  console.log(`X Intel 本地情报台已启动：${pageUrl}`);
  console.log("仅监听 127.0.0.1 本机访问。按 Ctrl+C 停止服务。");
  if (options.open !== false) openInBrowser(pageUrl);
}

/** 从 startPort 起找一个空闲端口，最多尝试 20 个。 */
async function listenOnFreePort(server: ReturnType<typeof createServer>, startPort: number): Promise<number> {
  for (let port = startPort; port < startPort + 20; port += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException): void => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, HOST);
      });
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error(`端口 ${startPort} 起连续 20 个端口都被占用，请用 --port 指定其它端口。`);
}

/** 用系统默认浏览器打开页面；失败静默（用户可手动复制 URL）。 */
function openInBrowser(url: string): void {
  try {
    const platform = process.platform;
    const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
    const args = platform === "win32" ? ["/c", "start", "", url] : [url];
    spawn(command, args, { detached: true, stdio: "ignore" }).unref();
  } catch {
    /* 打不开浏览器不影响服务本身 */
  }
}
