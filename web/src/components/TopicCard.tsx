import { Bookmark, Check, EyeOff, FolderGit2, Sparkles } from "lucide-react";
import type { TopicListItem, TopicMark } from "../types";

interface TopicCardProps {
  topic: TopicListItem;
  onOpenDetail: (id: number) => void;
  onAnalyze: (id: number) => void;
  onToggleMark: (id: number, patch: Partial<TopicMark>) => void;
}

const PRIORITY_DOT: Record<string, { dot: string; text: string }> = {
  S: { dot: "bg-amber-400", text: "text-amber-300/90" },
  A: { dot: "bg-blue-400", text: "text-blue-300/90" },
  B: { dot: "bg-emerald-400", text: "text-emerald-300/90" },
  C: { dot: "bg-zinc-500", text: "text-zinc-400" },
};

export function TopicCard({ topic, onOpenDetail, onAnalyze, onToggleMark }: TopicCardProps) {
  const categoryLabel = topic.primaryCategory?.name ?? topic.legacyCategory;
  const prioStyle = PRIORITY_DOT[topic.priority] ?? { dot: "bg-zinc-500", text: "text-zinc-400" };

  return (
    <article
      className={`animate-card-in group flex flex-col justify-between rounded-2xl border p-5 transition duration-150 ${
        topic.mark.read
          ? "border-white/[0.04] bg-[#12141a]/60 opacity-65 hover:opacity-90"
          : "border-white/[0.07] bg-[#14171d] hover:border-white/[0.14] hover:bg-[#181c24]"
      }`}
    >
      <div>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`inline-flex items-center gap-1.5 font-medium ${prioStyle.text}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${prioStyle.dot}`} />
              {categoryLabel}
            </span>
            <span className="text-zinc-700">/</span>
            <span className="tabular-nums text-[11px] text-zinc-500">
              {topic.postCount} 帖 · 推荐 {topic.observationCount} 次
            </span>
            {topic.hasCard && (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                AI 摘要
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 opacity-75 transition group-hover:opacity-100">
            <button
              type="button"
              title={topic.mark.read ? "取消已读" : "标记已读"}
              onClick={() => onToggleMark(topic.id, { read: !topic.mark.read })}
              className={`rounded-lg p-1.5 transition ${
                topic.mark.read
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
              }`}
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={topic.mark.favorite ? "取消收藏" : "收藏"}
              onClick={() => onToggleMark(topic.id, { favorite: !topic.mark.favorite })}
              className={`rounded-lg p-1.5 transition ${
                topic.mark.favorite
                  ? "bg-amber-500/15 text-amber-400"
                  : "text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={topic.mark.dismissed ? "取消忽略" : "忽略此话题"}
              onClick={() => onToggleMark(topic.id, { dismissed: !topic.mark.dismissed })}
              className={`rounded-lg p-1.5 transition ${
                topic.mark.dismissed
                  ? "bg-rose-500/15 text-rose-400"
                  : "text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <h3
          onClick={() => onOpenDetail(topic.id)}
          className="cursor-pointer text-[16px] font-semibold leading-snug text-zinc-100 transition group-hover:text-white"
        >
          {topic.title}
        </h3>

        {topic.summary && (
          <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-zinc-400">
            {topic.summary}
          </p>
        )}

        {(topic.tags.length > 0 || topic.projects.length > 0) && (
          <div className="mt-3.5 flex flex-wrap gap-1.5">
            {topic.projects.map((proj) => (
              <span
                key={proj.id}
                className="inline-flex items-center gap-1 rounded-md border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-300"
              >
                <FolderGit2 className="h-3 w-3" />
                {proj.name}
              </span>
            ))}
            {topic.tags.slice(0, 5).map((tag) => (
              <span
                key={tag}
                className="rounded-md border border-white/[0.06] bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-400"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3.5">
        <span className="tabular-nums text-[11px] text-zinc-500">{topic.lastObservedOn}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenDetail(topic.id)}
            className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-white active:translate-y-[0.5px]"
          >
            详情
          </button>
          <button
            type="button"
            onClick={() => onAnalyze(topic.id)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 active:translate-y-[0.5px]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            深度分析
          </button>
        </div>
      </div>
    </article>
  );
}
