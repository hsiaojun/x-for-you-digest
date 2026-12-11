import { useEffect, useState } from "react";
import {
  Activity,
  Bookmark,
  Bot,
  Cpu,
  FolderGit2,
  History,
  Newspaper,
  Search,
  Settings,
  Sparkles,
  Wrench,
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

const PRIMARY_ITEMS: Array<{
  id: NavView;
  label: string;
  icon: typeof Newspaper;
}> = [
  { id: "today", label: "今日情报", icon: Newspaper },
  { id: "openai", label: "OpenAI 专区", icon: Sparkles },
  { id: "google-ai", label: "Google AI 专区", icon: Cpu },
  { id: "github-oss", label: "GitHub 开源", icon: FolderGit2 },
  { id: "ai-agent", label: "AI Agent", icon: Bot },
  { id: "tools", label: "实用工具", icon: Wrench },
  { id: "library", label: "历史话题库", icon: History },
  { id: "favorites", label: "我的收藏", icon: Bookmark },
  { id: "search", label: "全局搜索", icon: Search },
  { id: "runs", label: "采集记录", icon: Activity },
  { id: "settings", label: "设置中心", icon: Settings },
];

const PRIORITY_BADGE: Record<string, string> = {
  S: "bg-amber-500/20 text-amber-300 border-amber-500/30",
  A: "bg-sky-500/20 text-sky-300 border-sky-500/30",
  B: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
  C: "bg-slate-700/60 text-slate-300 border-slate-600/40",
};

export function Sidebar({
  activeView,
  selectedCategoryFilter,
  categories,
  onSelectView,
}: SidebarProps) {
  const [extStatus, setExtStatus] = useState<ExtensionBridgeStatus>({ connected: false });

  useEffect(() => subscribeStatus(setExtStatus), []);

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800/80 bg-slate-900/70">
      <div className="border-b border-slate-800/80 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/30">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-wide text-slate-100">X Intel</div>
            <div className="text-[11px] text-slate-400">个人 AI 技术情报中心</div>
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3">
        {PRIMARY_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id && !selectedCategoryFilter;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id, null)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition ${
                active
                  ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30"
                  : "text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}

        {categories.length > 0 && (
          <div className="pt-4">
            <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
              全部分类标签
            </div>
            <div className="space-y-0.5">
              {categories
                .filter((cat) => cat.enabled)
                .map((cat) => {
                  const active = selectedCategoryFilter === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => onSelectView("library", cat.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition ${
                        active
                          ? "bg-slate-800 text-sky-300"
                          : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className={`inline-flex rounded border px-1 py-0 text-[10px] font-bold ${
                            PRIORITY_BADGE[cat.priority] ?? PRIORITY_BADGE.C
                          }`}
                        >
                          {cat.priority}
                        </span>
                        <span className="truncate">{cat.name}</span>
                      </span>
                      <span className="tabular-nums text-[11px] text-slate-500">{cat.topicCount}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </nav>

      <div className="space-y-1.5 border-t border-slate-800/80 px-4 py-3 text-[11px] text-slate-500">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${
                extStatus.connected ? "bg-emerald-400" : "bg-slate-600"
              }`}
            />
            {extStatus.connected
              ? `ChatGPT 扩展已连接${extStatus.extensionVersion ? ` v${extStatus.extensionVersion}` : ""}`
              : "未检测到扩展 · 复制兜底"}
          </span>
          {!extStatus.connected ? (
            <button
              type="button"
              onClick={pingExtension}
              className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            >
              重测
            </button>
          ) : null}
        </div>
        <div>仅本地 127.0.0.1 访问 · 只读采集</div>
      </div>
    </aside>
  );
}
