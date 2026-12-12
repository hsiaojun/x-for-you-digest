import { useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FolderGit2,
  MessageSquare,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import {
  analyzeTopicPayload,
  analyzeTweetReplies,
  askTopicQuestion,
  copyText,
  explainSelectedTerm,
  exportTopicMarkdown,
  fetchResearchLinks,
  safeExternalHref,
  sendTopicFeedback,
  splitTopicPosts,
} from "../api/client";
import { sendTopicToExtension, sendTweetToExtension } from "../api/extensionBridge";
import type { TopicDetail, TopicMark } from "../types";

interface TopicDetailViewProps {
  detail: TopicDetail;
  onBack: () => void;
  onOpenTopic: (id: number) => void;
  onToggleMark: (id: number, patch: Partial<TopicMark>) => Promise<void>;
  onRefreshDetail: (id: number) => Promise<void>;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

export function TopicDetailView({
  detail,
  onBack,
  onOpenTopic,
  onToggleMark,
  onRefreshDetail,
  onToast,
}: TopicDetailViewProps) {
  const [selectedTweetIds, setSelectedTweetIds] = useState<Set<string>>(new Set());
  const [feedback, setFeedback] = useState(detail.feedback);
  const [askInput, setAskInput] = useState("");
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askBusy, setAskBusy] = useState(false);

  const [replyState, setReplyState] = useState<
    Record<
      string,
      {
        loading?: boolean;
        summary?: string | null;
        error?: string | null;
        replies?: Array<{ authorHandle: string | null; authorName: string | null; text: string; canonicalUrl: string | null }>;
      }
    >
  >({});

  const [explainTermInput, setExplainTermInput] = useState("");
  const [explainResult, setExplainResult] = useState<{
    term: string;
    explanation: string | null;
    error: string | null;
    links: Array<{ label: string; url: string }>;
  } | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);

  const [promptModal, setPromptModal] = useState<{ title: string; prompt: string } | null>(null);

  const toggleTweetPick = (tweetId: string) => {
    setSelectedTweetIds((prev) => {
      const next = new Set(prev);
      if (next.has(tweetId)) next.delete(tweetId);
      else next.add(tweetId);
      return next;
    });
  };

  const handleFeedback = async (kind: "good" | "mixed") => {
    try {
      const res = await sendTopicFeedback(detail.id, kind);
      setFeedback(res.feedback);
      onToast(kind === "good" ? "已记录反馈：归得对" : "已记录反馈：太杂了");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "反馈失败", "err");
    }
  };

  const handleSplit = async () => {
    const ids = [...selectedTweetIds];
    if (ids.length === 0) {
      onToast("请先勾选要拆出的原始推文", "err");
      return;
    }
    try {
      const res = await splitTopicPosts(detail.id, ids);
      onToast(`已将 ${res.moved} 条推文拆分为新话题 #${res.newTopicId}`);
      setSelectedTweetIds(new Set());
      onOpenTopic(res.newTopicId);
    } catch (error) {
      onToast(error instanceof Error ? error.message : "拆分失败", "err");
    }
  };

  const handleAnalyzeTopic = async () => {
    try {
      const res = await analyzeTopicPayload(detail.id, "topic_research");
      const ack = await sendTopicToExtension(res.payload, "topic_research");
      if (ack.ok) {
        onToast(`已将整个话题（${detail.posts.length} 条来源）发送至 X to ChatGPT`);
        return;
      }
      if (ack.duplicate) {
        onToast(ack.error ?? "该话题正在发送中，请勿重复点击", "err");
        return;
      }
      const copied = await copyText(res.fallbackPrompt);
      setPromptModal({
        title: `整个话题深度研究提示词（${detail.posts.length} 条来源）`,
        prompt: res.fallbackPrompt,
      });
      onToast(
        copied
          ? ack.fallbackReason === "not_connected"
            ? "未检测到扩展，已复制研究提示词到剪贴板"
            : `${ack.error ?? "发送失败"}，已复制研究提示词作为兜底`
          : "已生成完整研究提示词",
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : "生成分析载荷失败", "err");
    }
  };

  const handleAnalyzeSinglePost = async (tweetId: string) => {
    try {
      const res = await analyzeTopicPayload(detail.id, "smart_analysis");
      const post = res.payload.posts.find((item) => item.id === tweetId);
      if (post) {
        const ack = await sendTweetToExtension(
          {
            id: post.id,
            author: post.author,
            username: post.author.replace(/^@/, ""),
            content: post.content,
            tweetUrl: post.tweetUrl,
            externalLinks: post.externalLinks,
            mediaUrls: [],
            publishedAt: post.publishedAt,
            extractedAt: res.payload.requestedAt,
          },
          "smart_analysis",
        );
        if (ack.ok) {
          onToast(`已将单条推文 (#${tweetId}) 发送至 X to ChatGPT`);
          return;
        }
        if (ack.duplicate) {
          onToast(ack.error ?? "该推文正在发送中，请勿重复点击", "err");
          return;
        }
      }
      const prompt = res.postFallbackPrompts[tweetId];
      if (!prompt) return;
      const copied = await copyText(prompt);
      setPromptModal({
        title: `单条推文分析提示词 (#${tweetId})`,
        prompt,
      });
      onToast(copied ? "单条推文分析提示词已复制到剪贴板" : "已生成单条推文分析提示词");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "生成单条提示词失败", "err");
    }
  };

  const handleExportMd = async () => {
    try {
      const md = await exportTopicMarkdown(detail.id);
      const copied = await copyText(md);
      setPromptModal({
        title: `话题 Markdown 导出 (#${detail.id})`,
        prompt: md,
      });
      onToast(copied ? "Markdown 研究包已复制到剪贴板" : "已生成 Markdown 研究包");
    } catch (error) {
      onToast(error instanceof Error ? error.message : "导出失败", "err");
    }
  };

  const handleAnalyzeReplies = async (tweetId: string, force = false) => {
    setReplyState((prev) => ({ ...prev, [tweetId]: { ...prev[tweetId], loading: true, error: null } }));
    try {
      const res = await analyzeTweetReplies(tweetId, force);
      setReplyState((prev) => ({
        ...prev,
        [tweetId]: { loading: false, summary: res.summary, error: res.error, replies: res.replies },
      }));
    } catch (error) {
      setReplyState((prev) => ({
        ...prev,
        [tweetId]: { loading: false, error: error instanceof Error ? error.message : "分析评论失败" },
      }));
    }
  };

  const handleAsk = async () => {
    const q = askInput.trim();
    if (!q) return;
    setAskBusy(true);
    try {
      const res = await askTopicQuestion(detail.id, q);
      setAskAnswer(res.answer || res.error || "暂无回答。");
    } catch (error) {
      setAskAnswer(error instanceof Error ? error.message : "提问失败");
    } finally {
      setAskBusy(false);
    }
  };

  const handleExplain = async (termOverride?: string) => {
    const term = (termOverride ?? explainTermInput).trim();
    if (!term) return;
    setExplainBusy(true);
    try {
      const [exp, linksRes] = await Promise.all([explainSelectedTerm(term), fetchResearchLinks(term)]);
      setExplainResult({
        term,
        explanation: exp.explanation,
        error: exp.error,
        links: linksRes.links,
      });
    } catch (error) {
      setExplainResult({
        term,
        explanation: null,
        error: error instanceof Error ? error.message : "解释失败",
        links: [],
      });
    } finally {
      setExplainBusy(false);
    }
  };

  const captureSelectedForExplain = () => {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (sel && sel.length <= 120) {
      setExplainTermInput(sel);
      void handleExplain(sel);
    }
  };

  return (
    <div className="space-y-6" onMouseUp={captureSelectedForExplain}>
      {/* 顶部返回与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#14171d] px-3 py-1.5 text-sm text-zinc-200 hover:bg-white/[0.06]"
        >
          <ArrowLeft className="h-4 w-4" />
          返回列表
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onToggleMark(detail.id, { read: !detail.mark.read })}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
              detail.mark.read
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-white/[0.09] bg-[#14171d] text-zinc-300 hover:bg-white/[0.06]"
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            {detail.mark.read ? "已读" : "标为已读"}
          </button>
          <button
            type="button"
            onClick={() => void onToggleMark(detail.id, { favorite: !detail.mark.favorite })}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
              detail.mark.favorite
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-white/[0.09] bg-[#14171d] text-zinc-300 hover:bg-white/[0.06]"
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" />
            {detail.mark.favorite ? "已收藏" : "收藏"}
          </button>
          <button
            type="button"
            onClick={() => void onToggleMark(detail.id, { dismissed: !detail.mark.dismissed })}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
              detail.mark.dismissed
                ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                : "border-white/[0.09] bg-[#14171d] text-zinc-300 hover:bg-white/[0.06]"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" />
            {detail.mark.dismissed ? "已忽略" : "忽略"}
          </button>
          <button
            type="button"
            onClick={() => void handleExportMd()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#14171d] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06]"
          >
            <Download className="h-3.5 w-3.5" />
            导出 MD
          </button>
          <button
            type="button"
            onClick={() => void handleAnalyzeTopic()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
          >
            <Sparkles className="h-3.5 w-3.5" />
            整个话题深度分析
          </button>
        </div>
      </div>

      {/* 话题标题与元数据 */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
          <span className="rounded bg-sky-500/20 px-2 py-0.5 font-semibold text-blue-400">
            优先级 {detail.priority}
          </span>
          {detail.primaryCategory && (
            <span className="rounded bg-white/[0.06] px-2 py-0.5 text-zinc-200">
              {detail.primaryCategory.name}
            </span>
          )}
          <span>状态：{detail.status}</span>
          <span>·</span>
          <span className="tabular-nums">{detail.postCount} 条推文</span>
          <span>·</span>
          <span className="tabular-nums">{detail.authorCount} 位作者</span>
          <span>·</span>
          <span className="tabular-nums">累计推荐 {detail.observationCount} 次</span>
        </div>

        <h1 className="text-xl font-bold text-zinc-100">{detail.title}</h1>

        <div className="mt-2 text-xs text-zinc-500">
          首次发现：{detail.firstSeenAt.slice(0, 10)} · 最近更新：{detail.lastSeenAt.slice(0, 10)}
        </div>

        {detail.tags.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {detail.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md border border-white/[0.09] bg-white/[0.05] px-2 py-0.5 text-xs text-zinc-300"
              >
                {tag}
              </span>
            ))}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-3 text-xs">
          <span className="text-zinc-400">聚类质量反馈：</span>
          <button
            type="button"
            onClick={() => void handleFeedback("good")}
            className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.06] px-2.5 py-1 text-zinc-200 hover:bg-slate-700"
          >
            <ThumbsUp className="h-3.5 w-3.5 text-emerald-400" />
            归得对 ({feedback.good})
          </button>
          <button
            type="button"
            onClick={() => void handleFeedback("mixed")}
            className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.06] px-2.5 py-1 text-zinc-200 hover:bg-slate-700"
          >
            <ThumbsDown className="h-3.5 w-3.5 text-amber-400" />
            太杂了 ({feedback.mixed})
          </button>
        </div>
      </section>

      {/* AI 归纳摘要区 —— 与原始推文严格视觉隔离 */}
      <section className="rounded-2xl border border-sky-500/30 bg-sky-950/20 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-bold text-sky-200">AI 归纳摘要（模型辅助整理，非最终事实）</h2>
          </div>
          <div className="text-xs text-blue-400/80">
            {detail.card ? (
              <>
                模型：{detail.cardModel ?? "unknown"} · 可信度：{detail.card.confidence}
              </>
            ) : (
              "暂无 AI 卡片"
            )}
          </div>
        </div>

        {detail.card ? (
          <div className="space-y-3 text-sm text-zinc-200">
            <div>
              <div className="text-xs font-semibold text-blue-400">是什么</div>
              <p className="mt-0.5 leading-relaxed">{detail.card.whatItIs}</p>
            </div>
            {detail.card.whyItMatters && (
              <div>
                <div className="text-xs font-semibold text-blue-400">为什么值得关注</div>
                <p className="mt-0.5 leading-relaxed">{detail.card.whyItMatters}</p>
              </div>
            )}
            {detail.card.keyFacts.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-blue-400">关键事实</div>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-zinc-300">
                  {detail.card.keyFacts.map((fact, idx) => (
                    <li key={idx}>{fact}</li>
                  ))}
                </ul>
              </div>
            )}
            {detail.card.openQuestions.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-amber-300">存在争议 / 待核实事项</div>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-amber-200/90">
                  {detail.card.openQuestions.map((q, idx) => (
                    <li key={idx}>{q}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-zinc-400">
            当前尚未生成 AI 摘要卡片{detail.cardError ? `（原因：${detail.cardError}）` : ""}，您仍可直接阅读下方全部原始推文与外部资料。
          </p>
        )}
      </section>

      {/* 关联项目与外部链接 */}
      {(detail.projects.length > 0 || detail.links.length > 0 || detail.relatedProjectTopics.length > 0) && (
        <section className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5 space-y-4">
          <h2 className="text-sm font-bold text-zinc-200">关联项目与外部资料</h2>
          {detail.projects.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {detail.projects.map((proj) => {
                const href = safeExternalHref(proj.repoUrl);
                return href ? (
                  <a
                    key={proj.id}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25"
                  >
                    <FolderGit2 className="h-3.5 w-3.5" />
                    {proj.name}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <span
                    key={proj.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.06] px-3 py-1.5 text-xs text-zinc-200"
                  >
                    <FolderGit2 className="h-3.5 w-3.5" />
                    {proj.name}
                  </span>
                );
              })}
            </div>
          )}

          {detail.links.length > 0 && (
            <ul className="space-y-1.5 text-xs">
              {detail.links.map((link, idx) => {
                const href = safeExternalHref(link.normalizedUrl) ?? safeExternalHref(link.url);
                if (!href) return null;
                return (
                  <li key={idx} className="flex items-center gap-2">
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
                      {link.kind}
                    </span>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 break-all text-sky-400 hover:underline"
                    >
                      {href}
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}

          {detail.relatedProjectTopics.length > 0 && (
            <div className="border-t border-white/[0.07] pt-3">
              <div className="mb-2 text-xs font-semibold text-zinc-400">同项目下的其它独立话题</div>
              <div className="flex flex-wrap gap-2">
                {detail.relatedProjectTopics.map((rel) => (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() => onOpenTopic(rel.id)}
                    className="rounded-lg border border-white/[0.09] bg-white/[0.06] px-2.5 py-1 text-xs text-zinc-200 hover:border-sky-500/50 hover:text-blue-400"
                  >
                    #{rel.id} {rel.title} ({rel.postCount} 帖)
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 原始推文区 —— 严格标注不可信网络内容 */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-zinc-100">
              原始采集推文（{detail.posts.length} 条）
            </h2>
            <p className="text-xs text-zinc-500">以下内容来自实时渲染 DOM，属于不可信网络原始资料。</p>
          </div>
          <button
            type="button"
            onClick={() => void handleSplit()}
            disabled={selectedTweetIds.size === 0}
            className="rounded-lg border border-white/[0.09] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-slate-700 disabled:opacity-40"
          >
            拆分所选为新话题 ({selectedTweetIds.size})
          </button>
        </div>

        <div className="space-y-3">
          {detail.posts.map((post) => {
            const tweetHref = safeExternalHref(post.url);
            const rState = replyState[post.tweetId];
            return (
              <div
                key={post.tweetId}
                className="rounded-xl border border-white/[0.07] bg-[#0e1015] p-4 text-sm"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-zinc-200">
                    <input
                      type="checkbox"
                      checked={selectedTweetIds.has(post.tweetId)}
                      onChange={() => toggleTweetPick(post.tweetId)}
                      className="rounded border-slate-600 bg-white/[0.06]"
                    />
                    <span>{post.author ?? "未知作者"}</span>
                  </label>
                  <div className="flex items-center gap-3">
                    {post.publishedAt && <span>{post.publishedAt.slice(0, 16).replace("T", " ")}</span>}
                    {post.seenCount > 1 && <span className="text-amber-300">推荐 {post.seenCount} 次</span>}
                  </div>
                </div>

                <p className="whitespace-pre-wrap leading-relaxed text-zinc-200">
                  {post.text ?? "（无文本正文）"}
                </p>

                {post.externalLinks.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {post.externalLinks.map((ext, idx) => {
                      const href = safeExternalHref(ext);
                      if (!href) return null;
                      return (
                        <a
                          key={idx}
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-white/[0.09] bg-[#14171d] px-2 py-0.5 text-xs text-sky-400 hover:underline"
                        >
                          {href}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      );
                    })}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-white/[0.07]/70 pt-2.5 text-xs">
                  {tweetHref && (
                    <a
                      href={tweetHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                    >
                      查看 X 原帖
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleAnalyzeReplies(post.tweetId)}
                    disabled={Boolean(rState?.loading)}
                    className="inline-flex items-center gap-1 text-zinc-300 hover:text-blue-400 disabled:opacity-50"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    {rState?.loading ? "正在读取评论..." : "分析评论"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAnalyzeSinglePost(post.tweetId)}
                    className="inline-flex items-center gap-1 text-zinc-300 hover:text-blue-400"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    单条发送至 ChatGPT
                  </button>
                </div>

                {(post.summary || rState?.summary || rState?.error || (rState?.replies && rState.replies.length > 0)) && (
                  <div className="mt-3 rounded-lg border border-white/[0.07] bg-[#14171d] p-3 text-xs">
                    {(rState?.summary ?? post.summary?.text) && (
                      <div>
                        <div className="mb-1 font-semibold text-zinc-300">评论区总结</div>
                        <p className="whitespace-pre-wrap text-zinc-300">
                          {rState?.summary ?? post.summary?.text}
                        </p>
                      </div>
                    )}
                    {rState?.error && <div className="text-amber-300">{rState.error}</div>}
                    {rState?.replies && rState.replies.length > 0 && (
                      <div className="mt-2 space-y-1.5 border-t border-white/[0.07] pt-2">
                        <div className="font-semibold text-zinc-400">读取到 {rState.replies.length} 条回复</div>
                        {rState.replies.slice(0, 10).map((rep, idx) => (
                          <div key={idx} className="text-zinc-300">
                            <span className="text-zinc-500">
                              {rep.authorHandle ? `@${rep.authorHandle}` : rep.authorName || "匿名"}：
                            </span>
                            {rep.text}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 主题追问与划词解释 */}
      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
          <h3 className="mb-2 text-sm font-bold text-zinc-200">就这个话题追问</h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleAsk()}
              placeholder="例如：核心争议是什么？适合我接入吗？"
              className="flex-1 rounded-lg border border-white/[0.09] bg-[#0a0b0e] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleAsk()}
              disabled={askBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] px-3 py-2 text-xs font-semibold text-zinc-100 hover:bg-slate-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              提问
            </button>
          </div>
          {askAnswer && (
            <div className="mt-3 whitespace-pre-wrap rounded-lg border border-white/[0.07] bg-[#0a0b0e] p-3 text-xs leading-relaxed text-zinc-300">
              {askAnswer}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
          <h3 className="mb-2 text-sm font-bold text-zinc-200">术语速查（支持直接划词）</h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={explainTermInput}
              onChange={(e) => setExplainTermInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleExplain()}
              placeholder="选中推文中的词条或手动输入..."
              className="flex-1 rounded-lg border border-white/[0.09] bg-[#0a0b0e] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleExplain()}
              disabled={explainBusy}
              className="rounded-lg bg-white/[0.06] px-3 py-2 text-xs font-semibold text-zinc-100 hover:bg-slate-700 disabled:opacity-50"
            >
              {explainBusy ? "解释中" : "解释"}
            </button>
          </div>
          {explainResult && (
            <div className="mt-3 rounded-lg border border-white/[0.07] bg-[#0a0b0e] p-3 text-xs">
              <div className="mb-1 font-semibold text-blue-400">{explainResult.term}</div>
              {explainResult.explanation ? (
                <p className="whitespace-pre-wrap leading-relaxed text-zinc-300">{explainResult.explanation}</p>
              ) : (
                <p className="text-amber-300">{explainResult.error ?? "暂无解释"}</p>
              )}
              {explainResult.links.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-3">
                  {explainResult.links.map((link) => {
                    const href = safeExternalHref(link.url);
                    return href ? (
                      <a
                        key={link.label}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sky-400 hover:underline"
                      >
                        {link.label} ↗
                      </a>
                    ) : null;
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 研究提示词 / Markdown 预览与复制兜底弹窗 */}
      {promptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-white/[0.09] bg-[#14171d] p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-zinc-100">{promptModal.title}</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyText(promptModal.prompt).then((ok) =>
                      onToast(ok ? "已复制到剪贴板" : "复制失败，请手动全选", ok ? "ok" : "err"),
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制全文
                </button>
                <a
                  href="https://chatgpt.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-white/[0.06] px-3 py-1 text-xs text-zinc-200 hover:bg-slate-700"
                >
                  打开 ChatGPT
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  onClick={() => setPromptModal(null)}
                  className="rounded-lg px-2 py-1 text-sm text-zinc-400 hover:text-zinc-100"
                >
                  ✕
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto whitespace-pre-wrap rounded-xl border border-white/[0.07] bg-[#0a0b0e] p-4 text-xs leading-relaxed text-zinc-300">
              {promptModal.prompt}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
