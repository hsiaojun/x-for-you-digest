import { useCallback, useEffect, useState } from "react";
import { FileText, Menu, Play, RefreshCw, X } from "lucide-react";
import {
  analyzeTopicPayload,
  copyText,
  fetchCaptureRuns,
  fetchCaptureStatus,
  fetchCategories,
  fetchDailySummary,
  fetchDashboard,
  fetchTopicDetail,
  fetchTopics,
  patchTopicState,
  startCapture,
} from "./api/client";
import { sendTopicToExtension, subscribeTaskUpdates } from "./api/extensionBridge";
import { RunsView } from "./components/RunsView";
import { SearchView } from "./components/SearchView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { TopicCard } from "./components/TopicCard";
import { TopicDetailView } from "./components/TopicDetailView";
import type {
  CaptureRunItem,
  CaptureStatus,
  CategorySummary,
  DashboardData,
  InterestPriority,
  NavView,
  TopicDetail,
  TopicListItem,
  TopicMark,
} from "./types";

const VIEW_TITLES: Record<NavView, string> = {
  today: "今日情报",
  library: "全部话题",
  favorites: "我的收藏",
  search: "全局搜索",
  runs: "采集记录",
  settings: "设置中心",
};

export function App() {
  const [activeView, setActiveView] = useState<NavView>("today");
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string | null>(null);
  const [date, setDate] = useState<string>("");
  const [priorityFilter, setPriorityFilter] = useState<InterestPriority | "">("");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [includeDismissed, setIncludeDismissed] = useState(false);
  const [page, setPage] = useState(1);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [topics, setTopics] = useState<TopicListItem[]>([]);
  const [totalTopics, setTotalTopics] = useState(0);
  const [runs, setRuns] = useState<CaptureRunItem[]>([]);
  const [detail, setDetail] = useState<TopicDetail | null>(null);

  const [loading, setLoading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [captureProgress, setCaptureProgress] = useState<CaptureStatus | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [summaryModal, setSummaryModal] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "err" } | null>(null);

  const showToast = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    setToast({ msg, kind });
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 4000);
  }, []);

  const loadCategoriesAndDashboard = useCallback(async (targetDate?: string) => {
    const [dash, catRes] = await Promise.all([
      fetchDashboard(targetDate || undefined),
      fetchCategories(includeDismissed),
    ]);
    setDashboard(dash);
    setCategories(catRes.categories);
    if (!targetDate && dash.date) setDate(dash.date);
  }, [includeDismissed]);

  const loadList = useCallback(async () => {
    if (activeView === "search" || activeView === "settings") return;
    if (activeView === "runs") {
      const res = await fetchCaptureRuns();
      setRuns(res.runs);
      return;
    }

    setLoading(true);
    try {
      const mappedCats = selectedCategoryFilter ? [selectedCategoryFilter] : undefined;

      const res = await fetchTopics({
        date: activeView === "today" ? date || undefined : undefined,
        categories: mappedCats,
        priority: priorityFilter || undefined,
        onlyUnread,
        onlyFavorite: activeView === "favorites",
        includeDismissed,
        page,
        pageSize: 24,
      });
      setTopics(res.items);
      setTotalTopics(res.total);
    } finally {
      setLoading(false);
    }
  }, [activeView, selectedCategoryFilter, date, priorityFilter, onlyUnread, includeDismissed, page]);

  const refreshAll = useCallback(async () => {
    try {
      await Promise.all([loadCategoriesAndDashboard(date || undefined), loadList()]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "加载失败", "err");
    }
  }, [loadCategoriesAndDashboard, loadList, date, showToast]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // 页面加载或刷新时，若后台仍有采集/归纳任务在跑，自动接管轮询并在结束后刷新数据。
  useEffect(() => {
    let active = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const syncRunningState = async () => {
      try {
        const st = await fetchCaptureStatus();
        if (!active || !st.running) return;
        setCapturing(true);
        setCaptureProgress(st);
        pollTimer = setInterval(() => {
          void fetchCaptureStatus()
            .then((next) => {
              if (!active) return;
              if (!next.running) {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
                setCapturing(false);
                setCaptureProgress(null);
                showToast("后台采集与 AI 卡片归纳已完成");
                void refreshAll();
                return;
              }
              setCaptureProgress(next);
            })
            .catch(() => {});
        }, 1000);
      } catch {
        // 忽略初始探测异常
      }
    };

    void syncRunningState();
    return () => {
      active = false;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [refreshAll, showToast]);

  useEffect(() => {
    return subscribeTaskUpdates((evt) => {
      if (evt.status === "succeeded") {
        showToast(`ChatGPT 已开始分析（${evt.targetId}）`);
      } else if (evt.status === "filled_only") {
        showToast(`已填充到 ChatGPT 输入框（${evt.targetId}），请确认发送`);
      } else if (evt.status === "needs_login") {
        showToast("ChatGPT 页面尚未登录，请先在浏览器中登录", "err");
      } else if (evt.status === "failed" || evt.status === "uncertain") {
        showToast(evt.message ?? "发送至 ChatGPT 未确认完成，可在详情中复制提示词", "err");
      }
    });
  }, [showToast]);

  const handleOpenDetail = async (id: number) => {
    try {
      const data = await fetchTopicDetail(id);
      setDetail(data);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "打开话题详情失败", "err");
    }
  };

  const handleToggleMark = async (id: number, patch: Partial<TopicMark>) => {
    try {
      const res = await patchTopicState(id, patch);
      setTopics((prev) =>
        prev
          .map((t) => (t.id === id ? { ...t, mark: res.mark } : t))
          .filter((t) => (includeDismissed ? true : !t.mark.dismissed)),
      );
      if (detail?.id === id) {
        setDetail((prev) => (prev ? { ...prev, mark: res.mark } : prev));
      }
      if (patch.dismissed !== undefined) {
        await loadCategoriesAndDashboard(date || undefined);
      }
      showToast("状态已更新");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "更新状态失败", "err");
    }
  };

  const handleAnalyzeCard = async (id: number) => {
    try {
      const res = await analyzeTopicPayload(id, "topic_research");
      const ack = await sendTopicToExtension(res.payload, "topic_research");
      if (ack.ok) {
        showToast("已发送整个话题至 X to ChatGPT");
        return;
      }
      if (ack.duplicate) {
        showToast(ack.error ?? "该话题正在发送中，请勿重复点击", "err");
        return;
      }
      const copied = await copyText(res.fallbackPrompt);
      showToast(
        copied
          ? ack.fallbackReason === "not_connected"
            ? "未连接扩展，已复制完整研究提示词到剪贴板"
            : `${ack.error ?? "发送失败"}，已复制研究提示词到剪贴板`
          : "已生成研究提示词，请进入话题详情查看",
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "生成分析提示词失败", "err");
    }
  };

  const handleCapture = async () => {
    if (capturing) return;
    setCapturing(true);
    setCaptureError(null);
    const timer = setInterval(() => {
      void fetchCaptureStatus()
        .then((st) => setCaptureProgress(st))
        .catch(() => {});
    }, 1000);
    try {
      const res = await startCapture();
      const cap = res.result?.capture;
      if (cap?.status === "failed" || cap?.status === "interrupted") {
        const msg =
          cap.errorMessage?.trim() ||
          `采集未完成（${cap.stopReason ?? cap.status}），请查看采集记录或日志`;
        setCaptureError(msg);
        showToast(msg, "err");
      } else {
        const unique = cap?.uniquePosts ?? 0;
        const newlyAdded = cap?.globallyNewPosts ?? 0;
        showToast(`采集完成：本次读取 ${unique} 帖（新增 ${newlyAdded} 帖）`);
      }
      await refreshAll();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "采集失败";
      setCaptureError(msg);
      showToast(msg, "err");
    } finally {
      clearInterval(timer);
      setCapturing(false);
      setCaptureProgress(null);
    }
  };

  const handleSummary = async () => {
    try {
      const res = await fetchDailySummary(date || undefined);
      setSummaryModal(res.summary);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "获取汇总失败", "err");
    }
  };

  const handleSelectView = (view: NavView, categoryId?: string | null) => {
    setDetail(null);
    setActiveView(view);
    setSelectedCategoryFilter(categoryId ?? null);
    setPage(1);
    setMobileMenuOpen(false);
  };

  const showTopicControls =
    !detail && activeView !== "search" && activeView !== "runs" && activeView !== "settings";
  const totalPages = Math.max(1, Math.ceil(totalTopics / 24));

  return (
    <div className="flex min-h-[100dvh] bg-[#0a0b0e] text-zinc-100">
      {/* 桌面侧边栏 */}
      <div className="hidden lg:flex">
        <Sidebar
          activeView={activeView}
          selectedCategoryFilter={selectedCategoryFilter}
          categories={categories}
          onSelectView={handleSelectView}
        />
      </div>

      {/* 移动端抽屉侧边栏 */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-xs" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 flex">
            <Sidebar
              activeView={activeView}
              selectedCategoryFilter={selectedCategoryFilter}
              categories={categories}
              onSelectView={handleSelectView}
            />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶部控制栏 */}
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-[#0a0b0e]/85 px-5 py-3.5 backdrop-blur-md lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-white/[0.08] p-1.5 text-zinc-300 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div>
              <h1 className="text-[17px] font-semibold tracking-tight text-zinc-100">
                {detail
                  ? `话题详情 #${detail.id}`
                  : selectedCategoryFilter
                    ? categories.find((c) => c.id === selectedCategoryFilter)?.name ?? selectedCategoryFilter
                    : VIEW_TITLES[activeView]}
              </h1>
              {dashboard && activeView === "today" && !detail && (
                <div className="text-xs text-zinc-500">
                  {dashboard.date} · 今日阅读 {dashboard.uniquePosts} 帖，聚合 {dashboard.topicCount} 个话题
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeView === "today" && !detail && (
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-white/[0.09] bg-[#14171d] px-2.5 py-1.5 text-xs text-zinc-200 outline-none focus:border-blue-500/60"
              />
            )}
            <button
              type="button"
              onClick={() => void handleSummary()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#14171d] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-white active:translate-y-[0.5px]"
            >
              <FileText className="h-3.5 w-3.5 text-zinc-400" />
              今日汇总
            </button>
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#14171d] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-white active:translate-y-[0.5px]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-zinc-400" />
              刷新
            </button>
            <button
              type="button"
              disabled={capturing}
              onClick={() => void handleCapture()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 active:translate-y-[0.5px] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {capturing ? "采集中..." : "开始采集"}
            </button>
          </div>
        </header>

        {/* 采集实时进度条 */}
        {capturing && (
          <div className="border-b border-sky-500/30 bg-sky-950/30 px-6 py-2.5 text-xs text-sky-200">
            <div className="flex items-center justify-between gap-4">
              <span className="truncate">
                {captureProgress?.phase === "enrich"
                  ? `采集已完成（${captureProgress.uniquePosts} 帖）· 正在生成 AI 话题卡片（${captureProgress.enrichCurrent ?? 0}/${captureProgress.enrichTotal ?? 0}）${captureProgress.enrichTitle ? `：${captureProgress.enrichTitle}` : ""}`
                  : `正在打开专用浏览器采集 For You（保持登录即可）· 已采 ${captureProgress?.uniquePosts ?? 0} 帖 · 滚动 ${captureProgress?.scrollCount ?? 0} 轮`}
              </span>
              <span className="shrink-0 tabular-nums">
                {Math.round((captureProgress?.elapsedMs ?? 0) / 1000)}s
              </span>
            </div>
          </div>
        )}

        {/* 采集失败提示横幅 */}
        {captureError && !capturing && (
          <div className="flex items-start justify-between gap-3 border-b border-rose-500/40 bg-rose-950/40 px-6 py-3 text-xs text-rose-200">
            <div className="whitespace-pre-wrap leading-relaxed">
              <span className="font-semibold text-rose-100">采集失败：</span>
              {captureError}
            </div>
            <button
              type="button"
              onClick={() => setCaptureError(null)}
              className="shrink-0 rounded p-0.5 text-rose-300 hover:bg-rose-900/50 hover:text-white"
              aria-label="关闭错误提示"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* 主内容区域 */}
        <main className="mx-auto w-full max-w-[1320px] flex-1 px-5 py-6 lg:px-8">
          {detail ? (
            <TopicDetailView
              detail={detail}
              onBack={() => setDetail(null)}
              onOpenTopic={(id) => void handleOpenDetail(id)}
              onToggleMark={handleToggleMark}
              onRefreshDetail={handleOpenDetail}
              onToast={showToast}
            />
          ) : activeView === "search" ? (
            <SearchView
              onOpenDetail={(id) => void handleOpenDetail(id)}
              onAnalyze={(id) => void handleAnalyzeCard(id)}
              onToggleMark={(id, patch) => void handleToggleMark(id, patch)}
            />
          ) : activeView === "runs" ? (
            <RunsView runs={runs} />
          ) : activeView === "settings" ? (
            <SettingsView onSaved={() => void refreshAll()} onToast={showToast} />
          ) : (
            <div className="space-y-5">
              {/* 今日概况指标带 */}
              {activeView === "today" && dashboard && (
                <section className="grid grid-cols-2 divide-y divide-white/[0.06] rounded-2xl border border-white/[0.07] bg-[#12141a] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                  <div className="px-5 py-4">
                    <div className="text-[11px] font-medium text-zinc-500">今日推文</div>
                    <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-zinc-100">
                      {dashboard.uniquePosts}
                    </div>
                  </div>
                  <div className="px-5 py-4">
                    <div className="text-[11px] font-medium text-zinc-500">匹配兴趣</div>
                    <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-blue-400">
                      {dashboard.matchedPosts}
                    </div>
                  </div>
                  <div className="px-5 py-4">
                    <div className="text-[11px] font-medium text-zinc-500">聚合话题</div>
                    <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-emerald-400">
                      {dashboard.topicCount}
                    </div>
                  </div>
                  <div className="px-5 py-4">
                    <div className="text-[11px] font-medium text-zinc-500">核心关注 (S 级)</div>
                    <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-amber-400">
                      {dashboard.priorityCounts.S}
                    </div>
                  </div>
                </section>
              )}

              {/* 筛选工具条 */}
              {showTopicControls && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5 text-xs">
                  <div className="inline-flex items-center gap-1 rounded-xl border border-white/[0.07] bg-[#12141a] p-1">
                    {(["", "S", "A", "B", "C"] as const).map((p) => (
                      <button
                        key={p || "all"}
                        type="button"
                        onClick={() => {
                          setPriorityFilter(p);
                          setPage(1);
                        }}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                          priorityFilter === p
                            ? "bg-white/[0.1] text-white"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {p ? `${p} 级` : "全部"}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-zinc-400">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 transition hover:text-zinc-200">
                      <input
                        type="checkbox"
                        checked={onlyUnread}
                        onChange={(e) => {
                          setOnlyUnread(e.target.checked);
                          setPage(1);
                        }}
                        className="accent-blue-500"
                      />
                      只看未读
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 transition hover:text-zinc-200">
                      <input
                        type="checkbox"
                        checked={includeDismissed}
                        onChange={(e) => {
                          setIncludeDismissed(e.target.checked);
                          setPage(1);
                        }}
                        className="accent-blue-500"
                      />
                      显示已忽略
                    </label>
                    <span className="tabular-nums text-zinc-500">共 {totalTopics} 个话题</span>
                  </div>
                </div>
              )}

              {/* 话题卡片网格 */}
              {loading ? (
                <div className="grid gap-4 md:grid-cols-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-44 animate-pulse rounded-2xl border border-white/[0.05] bg-[#14171d]/60 p-5"
                    >
                      <div className="h-3 w-36 rounded bg-white/[0.06]" />
                      <div className="mt-4 h-5 w-3/4 rounded bg-white/[0.08]" />
                      <div className="mt-3 h-3 w-full rounded bg-white/[0.04]" />
                      <div className="mt-2 h-3 w-2/3 rounded bg-white/[0.04]" />
                    </div>
                  ))}
                </div>
              ) : topics.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/[0.09] bg-[#12141a]/40 py-16 text-center">
                  <div className="text-sm font-medium text-zinc-300">当前筛选条件下暂无话题</div>
                  <div className="mt-1 text-xs text-zinc-500">
                    可切换日期、放宽筛选条件，或点击右上角「开始采集」获取最新技术情报
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid gap-4 md:grid-cols-2">
                    {topics.map((topic) => (
                      <TopicCard
                        key={topic.id}
                        topic={topic}
                        onOpenDetail={(id) => void handleOpenDetail(id)}
                        onAnalyze={(id) => void handleAnalyzeCard(id)}
                        onToggleMark={(id, patch) => void handleToggleMark(id, patch)}
                      />
                    ))}
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center justify-center gap-3 pt-2 text-xs">
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 disabled:opacity-40"
                      >
                        上一页
                      </button>
                      <span className="tabular-nums text-slate-400">
                        第 {page} / {totalPages} 页
                      </span>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 disabled:opacity-40"
                      >
                        下一页
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>

      {/* 今日汇总弹窗 */}
      {summaryModal !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100">今日确定性汇总</h3>
              <button type="button" onClick={() => setSummaryModal(null)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-300">{summaryModal}</p>
          </div>
        </div>
      )}

      {/* 全局 Toast */}
      {toast && (
        <div
          className={`fixed right-5 bottom-5 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl ${
            toast.kind === "err"
              ? "border-rose-500/40 bg-rose-950/90 text-rose-200"
              : "border-emerald-500/40 bg-emerald-950/90 text-emerald-200"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
