import { useEffect, useState } from "react";
import {
  Activity,
  Bookmark,
  ChevronDown,
  History,
  Newspaper,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import {
  pingExtension,
  subscribeStatus,
  type ExtensionBridgeStatus,
} from "../api/extensionBridge";
import type { CategorySummary, NavView } from "../types";

interface SidebarProps {
  activeView: NavView;
  selectedCategoryFilter: string | null;
  categories: CategorySummary[];
  onSelectView: (view: NavView, categoryId?: string | null) => void;
}

const WORKSPACE_ITEMS: Array<{
  id: NavView;
  label: string;
  icon: typeof Newspaper;
}> = [
  { id: "today", label: "今日情报", icon: Newspaper },
  { id: "library", label: "全部话题", icon: History },
  { id: "favorites", label: "我的收藏", icon: Bookmark },
  { id: "search", label: "全局搜索", icon: Search },
  { id: "runs", label: "采集记录", icon: Activity },
  { id: "settings", label: "设置中心", icon: Settings },
];

export function Sidebar({
  activeView,
  selectedCategoryFilter,
  categories,
  onSelectView,
}: SidebarProps) {
  const [extStatus, setExtStatus] = useState<ExtensionBridgeStatus>({ connected: false });
  const [showEmptyCats, setShowEmptyCats] = useState(false);

  useEffect(() => subscribeStatus(setExtStatus), []);

  const enabledCategories = categories.filter((cat) => cat.enabled);
  const activeCategories = enabledCategories.filter((cat) => cat.topicCount > 0);
  const emptyCategories = enabledCategories.filter((cat) => cat.topicCount === 0);

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-white/[0.07] bg-[#0e1015]">
      <div className="border-b border-white/[0.07] px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-zinc-900 text-zinc-100 shadow-inner">
            <Sparkles className="h-4 w-4 text-blue-400" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">X Intel</div>
            <div className="text-[11px] text-zinc-500">个人技术情报台</div>
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3">
        <div className="px-2.5 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
          工作台
        </div>
        {WORKSPACE_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id && !selectedCategoryFilter;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id, null)}
              className={`relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] outline-none transition focus-visible:ring-1 focus-visible:ring-blue-500/40 ${
                active
                  ? "bg-white/[0.08] font-medium text-white"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              {active && (
                <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-blue-500" />
              )}
              <Icon className={`h-4 w-4 shrink-0 ${active ? "text-blue-400" : "text-zinc-500"}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}

        {enabledCategories.length > 0 && (
          <div className="pt-5">
            <div className="flex items-center justify-between px-2.5 pb-1.5">
              <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                兴趣频道
              </span>
              <span className="tabular-nums text-[10px] text-zinc-600">
                {activeCategories.length}/{enabledCategories.length}
              </span>
            </div>
            <div className="space-y-0.5">
              {activeCategories.map((cat) => {
                const active = selectedCategoryFilter === cat.id;
                const dotColor =
                  cat.priority === "S"
                    ? "bg-amber-400"
                    : cat.priority === "A"
                      ? "bg-blue-400"
                      : "bg-emerald-400";
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => onSelectView("library", cat.id)}
                    className={`relative flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs outline-none transition focus-visible:ring-1 focus-visible:ring-blue-500/40 ${
                      active
                        ? "bg-white/[0.08] font-medium text-white"
                        : "text-zinc-300 hover:bg-white/[0.04] hover:text-white"
                    }`}
                  >
                    {active && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-blue-500" />
                    )}
                    <span className="flex items-center gap-2 truncate">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <span className="tabular-nums text-[11px] text-zinc-500">{cat.topicCount}</span>
                  </button>
                );
              })}

              {emptyCategories.length > 0 && (
                <div className="pt-1.5">
                  <button
                    type="button"
                    onClick={() => setShowEmptyCats((prev) => !prev)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1 text-[11px] text-zinc-600 outline-none transition hover:text-zinc-400"
                  >
                    <span>暂无话题 ({emptyCategories.length})</span>
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${showEmptyCats ? "rotate-180" : ""}`}
                    />
                  </button>
                  {showEmptyCats && (
                    <div className="mt-0.5 space-y-0.5">
                      {emptyCategories.map((cat) => {
                        const active = selectedCategoryFilter === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => onSelectView("library", cat.id)}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1 text-left text-[11px] outline-none transition ${
                              active
                                ? "bg-white/[0.07] text-zinc-200"
                                : "text-zinc-600 hover:bg-white/[0.03] hover:text-zinc-400"
                            }`}
                          >
                            <span className="truncate pl-3.5">{cat.name}</span>
                            <span className="tabular-nums">0</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </nav>

      <div className="space-y-1.5 border-t border-white/[0.07] px-4 py-3 text-[11px] text-zinc-500">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                extStatus.connected ? "bg-emerald-400" : "bg-zinc-600"
              }`}
            />
            {extStatus.connected
              ? `ChatGPT 扩展已连接${extStatus.extensionVersion ? ` v${extStatus.extensionVersion}` : ""}`
              : "未连接扩展 · 复制兜底"}
          </span>
          {!extStatus.connected ? (
            <button
              type="button"
              onClick={pingExtension}
              className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 outline-none transition hover:bg-white/[0.06] hover:text-zinc-200"
            >
              重测
            </button>
          ) : null}
        </div>
        <div className="text-[10px] text-zinc-600">仅本地 127.0.0.1 访问 · 只读采集</div>
      </div>
    </aside>
  );
}
