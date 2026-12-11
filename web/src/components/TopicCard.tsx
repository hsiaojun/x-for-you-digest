import { Bookmark, Check, EyeOff, FolderGit2, Sparkles } from "lucide-react";
import type { TopicListItem, TopicMark } from "../types";

interface TopicCardProps {
  topic: TopicListItem;
  onOpenDetail: (id: number) => void;
  onAnalyze: (id: number) => void;
  onToggleMark: (id: number, patch: Partial<TopicMark>) => void;
}

const PRIORITY_STYLES: Record<string, string> = {
  S: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  A: "bg-sky-500/15 text-sky-300 border-sky-500/40",
  B: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  C: "bg-slate-800 text-slate-400 border-slate-700",
};

export function TopicCard({ topic, onOpenDetail, onAnalyze, onToggleMark }: TopicCardProps) {
  const categoryLabel = topic.primaryCategory?.name ?? topic.legacyCategory;
  return (
    <article
      className={`group flex flex-col justify-between rounded-xl border p-4 transition ${
        topic.mark.read
          ? "border-slate-800/60 bg-slate-900/40 opacity-70"
          : "border-slate-800 bg-slate-900/90 hover:border-slate-700"
      }`}
    >
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${
                PRIORITY_STYLES[topic.priority] ?? PRIORITY_STYLES.C
              }`}
            >
              {topic.priority}
            </span>
            <span className="font-medium text-sky-300">{categoryLabel}</span>
            <span className="text-slate-600">·</span>
            <span className="tabular-nums text-slate-400">
              {topic.postCount} 条推文 · 被推 {topic.observationCount} 次
            </span>
            {topic.hasCard && (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                AI 摘要
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              title={topic.mark.read ? "取消已读" : "标记已读"}
              onClick={() => onToggleMark(topic.id, { read: !topic.mark.read })}
              className={`rounded-md p-1.5 transition ${
                topic.mark.read
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={topic.mark.favorite ? "取消收藏" : "收藏"}
              onClick={() => onToggleMark(topic.id, { favorite: !topic.mark.favorite })}
              className={`rounded-md p-1.5 transition ${
                topic.mark.favorite
                  ? "bg-amber-500/20 text-amber-300"
                  : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={topic.mark.dismissed ? "取消忽略" : "忽略此话题"}
              onClick={() => onToggleMark(topic.id, { dismissed: !topic.mark.dismissed })}
              className={`rounded-md p-1.5 transition ${
                topic.mark.dismissed
                  ? "bg-rose-500/20 text-rose-300"
                  : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <h3
          onClick={() => onOpenDetail(topic.id)}
          className="cursor-pointer text-base font-semibold leading-snug text-slate-100 group-hover:text-sky-300"
        >
          {topic.title}
        </h3>

        {topic.summary && (
          <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-slate-300/90">
            {topic.summary}
          </p>
        )}

        {(topic.tags.length > 0 || topic.projects.length > 0) && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {topic.projects.map((proj) => (
              <span
                key={proj.id}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-300"
              >
                <FolderGit2 className="h-3 w-3" />
                {proj.name}
              </span>
            ))}
            {topic.tags.slice(0, 5).map((tag) => (
              <span
                key={tag}
                className="rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-3">
        <span className="text-[11px] text-slate-500">最近出现：{topic.lastObservedOn}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenDetail(topic.id)}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            查看详情
          </button>
          <button
            type="button"
            onClick={() => onAnalyze(topic.id)}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Sparkles className="h-3.5 w-3.5" />
            深度分析
          </button>
        </div>
      </div>
    </article>
  );
}
