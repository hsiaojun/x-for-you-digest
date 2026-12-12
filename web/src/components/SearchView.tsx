import { useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { safeExternalHref, searchLocal } from "../api/client";
import type { SearchPostItem, TopicListItem, TopicMark } from "../types";
import { TopicCard } from "./TopicCard";

interface SearchViewProps {
  onOpenDetail: (id: number) => void;
  onAnalyze: (id: number) => void;
  onToggleMark: (id: number, patch: Partial<TopicMark>) => void;
}

export function SearchView({ onOpenDetail, onAnalyze, onToggleMark }: SearchViewProps) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [topics, setTopics] = useState<TopicListItem[]>([]);
  const [posts, setPosts] = useState<SearchPostItem[]>([]);
  const [searched, setSearched] = useState(false);

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    try {
      const res = await searchLocal(q, "all");
      setTopics(res.topics);
      setPosts(res.posts);
      setSearched(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
        <h2 className="mb-3 text-base font-bold text-zinc-100">本地情报全局检索（不访问 X）</h2>
        <div className="flex gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void runSearch()}
            placeholder="输入关键词、模型名、开源项目名或中文短词（如 Codex / Muse / 多模态）..."
            className="flex-1 rounded-xl border border-white/[0.09] bg-[#0a0b0e] px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void runSearch()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Search className="h-4 w-4" />
            {busy ? "检索中" : "搜索"}
          </button>
        </div>
      </div>

      {searched && (
        <>
          <section className="space-y-3">
            <h3 className="text-sm font-bold text-zinc-300">相关话题（{topics.length}）</h3>
            {topics.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#14171d]/50 p-4 text-xs text-zinc-500">
                未命中相关话题。
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {topics.map((topic) => (
                  <TopicCard
                    key={topic.id}
                    topic={topic}
                    onOpenDetail={onOpenDetail}
                    onAnalyze={onAnalyze}
                    onToggleMark={onToggleMark}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-zinc-300">命中原始推文（{posts.length}）</h3>
            {posts.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#14171d]/50 p-4 text-xs text-zinc-500">
                未命中原始推文。
              </div>
            ) : (
              <div className="space-y-2">
                {posts.map((post) => {
                  const href = safeExternalHref(post.url);
                  return (
                    <div
                      key={post.tweetId}
                      className="rounded-xl border border-white/[0.07] bg-[#14171d] p-4 text-sm"
                    >
                      <div className="mb-1 flex items-center justify-between text-xs text-zinc-400">
                        <span>{post.author ?? "未知作者"}</span>
                        <span>{post.firstSeenAt.slice(0, 10)}</span>
                      </div>
                      <p className="whitespace-pre-wrap text-zinc-200">{post.text ?? "（无正文）"}</p>
                      <div className="mt-2 flex items-center gap-3 text-xs">
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                          >
                            原帖链接 <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {post.topicId !== null && (
                          <button
                            type="button"
                            onClick={() => onOpenDetail(post.topicId!)}
                            className="text-zinc-300 hover:text-blue-400"
                          >
                            所属话题 #{post.topicId} →
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
