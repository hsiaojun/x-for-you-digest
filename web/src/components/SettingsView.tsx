import { useEffect, useState } from "react";
import { Plus, RefreshCw, Save, ShieldCheck, Trash2 } from "lucide-react";
import { fetchInterestsSettings, fetchLlmSettings, saveInterestsSettings } from "../api/client";
import type { InterestCategoryConfig, InterestPriority, InterestsConfig, LlmSettingsView } from "../types";

interface SettingsViewProps {
  onSaved: () => void;
  onToast: (msg: string, kind?: "ok" | "err") => void;
}

const PRIORITIES: InterestPriority[] = ["S", "A", "B", "C"];

function parseList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SettingsView({ onSaved, onToast }: SettingsViewProps) {
  const [config, setConfig] = useState<InterestsConfig | null>(null);
  const [llm, setLlm] = useState<LlmSettingsView | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void Promise.all([fetchInterestsSettings(), fetchLlmSettings()])
      .then(([intCfg, llmView]) => {
        setConfig(intCfg);
        setLlm(llmView);
      })
      .catch((error) => {
        onToast(error instanceof Error ? error.message : "加载设置失败", "err");
      });
  }, [onToast]);

  const updateCategory = (index: number, patch: Partial<InterestCategoryConfig>) => {
    setConfig((prev) => {
      if (!prev) return prev;
      const next = [...prev.categories];
      const current = next[index];
      if (!current) return prev;
      next[index] = { ...current, ...patch };
      return { ...prev, categories: next };
    });
  };

  const addCategory = () => {
    setConfig((prev) => {
      if (!prev) return prev;
      const suffix = prev.categories.length + 1;
      return {
        ...prev,
        categories: [
          ...prev.categories,
          {
            id: `custom-${suffix}`,
            name: `自定义分类 ${suffix}`,
            priority: "A",
            enabled: true,
            keywords: [],
            caseSensitiveKeywords: [],
            aliases: [],
            urlPatterns: [],
            subtags: [],
          },
        ],
      };
    });
  };

  const removeCategory = (index: number) => {
    setConfig((prev) => {
      if (!prev || prev.categories.length <= 1) return prev;
      return {
        ...prev,
        categories: prev.categories.filter((_, idx) => idx !== index),
      };
    });
  };

  const handleSave = async (reclassify: boolean) => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await saveInterestsSettings(config, reclassify);
      setConfig(res.config);
      onSaved();
      onToast(
        res.classifyReport
          ? `已保存配置并完成重分类：命中 ${res.classifyReport.matchedPosts} 帖 / ${res.classifyReport.matchedTopics} 话题`
          : "已保存兴趣配置到 config/interests.json",
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : "保存失败", "err");
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return <div className="py-12 text-center text-sm text-zinc-400">正在加载设置中心…</div>;
  }

  return (
    <div className="space-y-6">
      {/* 只读 LLM 后端状态 */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
        <div className="mb-3 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <h2 className="text-base font-bold text-zinc-100">LLM 后端状态（只读脱敏展示）</h2>
        </div>
        {llm ? (
          <div className="space-y-2 text-xs text-zinc-300">
            <div className="flex flex-wrap items-center gap-3">
              <span>模式：{llm.provider}</span>
              <span>·</span>
              <span className={llm.resolved.available ? "text-emerald-300" : "text-amber-300"}>
                当前探测：{llm.resolved.available ? `可用 (${llm.resolved.name})` : `不可用 (${llm.resolved.reason})`}
              </span>
            </div>
            <div className="grid gap-2 pt-2 md:grid-cols-2">
              {llm.cliHarnesses.map((cli) => (
                <div key={cli.name} className="rounded-lg border border-white/[0.07] bg-[#0a0b0e] p-3">
                  <div className="font-semibold text-zinc-200">
                    CLI · {cli.name} ({cli.enabled ? "已启用" : "停用"})
                  </div>
                  <div className="text-zinc-400">命令：{cli.command}</div>
                </div>
              ))}
              <div className="rounded-lg border border-white/[0.07] bg-[#0a0b0e] p-3">
                <div className="font-semibold text-zinc-200">
                  HTTP · {llm.http.name} ({llm.http.enabled ? "已启用" : "停用"})
                </div>
                <div className="truncate text-zinc-400">
                  模型：{llm.http.model} · 环境变量：{llm.http.apiKeyEnv ?? "无需鉴权"} (
                  {llm.http.apiKeyPresent ? "已设置" : "未设置"})
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-zinc-500">无法获取后端状态</div>
        )}
      </section>

      {/* 兴趣分类配置中心 */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-zinc-100">个性化兴趣标签体系 (config/interests.json)</h2>
            <p className="text-xs text-zinc-400">支持自定义分类、优先级与关键词（逗号或换行分隔），保存后可一键重分类历史库。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={addCategory}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" />
              新增分类
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-blue-500/25 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              仅保存配置
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {saving ? "处理中..." : "保存并重分类历史数据"}
            </button>
          </div>
        </div>

        <div className="space-y-3">
          {config.categories.map((cat, idx) => (
            <div key={`${cat.id}-${idx}`} className="rounded-xl border border-white/[0.07] bg-[#0e1015] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    checked={cat.enabled}
                    onChange={(e) => updateCategory(idx, { enabled: e.target.checked })}
                    className="rounded border-slate-600 bg-white/[0.06]"
                  />
                  <input
                    type="text"
                    value={cat.name}
                    onChange={(e) => updateCategory(idx, { name: e.target.value })}
                    className="rounded-lg border border-white/[0.09] bg-[#14171d] px-2.5 py-1 text-sm font-semibold text-zinc-100"
                    placeholder="分类名称"
                  />
                  <input
                    type="text"
                    value={cat.id}
                    onChange={(e) => updateCategory(idx, { id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
                    className="w-32 rounded-lg border border-white/[0.07] bg-[#14171d] px-2 py-1 text-xs text-zinc-400"
                    placeholder="id"
                  />
                  <select
                    value={cat.priority}
                    onChange={(e) => updateCategory(idx, { priority: e.target.value as InterestPriority })}
                    className="rounded-lg border border-white/[0.09] bg-[#14171d] px-2 py-1 text-xs font-bold text-amber-300"
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        优先级 {p}
                      </option>
                    ))}
                  </select>
                </div>

                {config.categories.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeCategory(idx)}
                    className="rounded p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-400"
                    title="删除分类"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <label className="block text-xs">
                  <span className="text-zinc-400">核心关键词（逗号分隔）</span>
                  <input
                    type="text"
                    value={cat.keywords.join(", ")}
                    onChange={(e) => updateCategory(idx, { keywords: parseList(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-xs text-zinc-200"
                  />
                </label>
                <label className="block text-xs">
                  <span className="text-zinc-400">别名 / 中文俗称</span>
                  <input
                    type="text"
                    value={cat.aliases.join(", ")}
                    onChange={(e) => updateCategory(idx, { aliases: parseList(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-xs text-zinc-200"
                  />
                </label>
                <label className="block text-xs">
                  <span className="text-zinc-400">URL 匹配规则</span>
                  <input
                    type="text"
                    value={cat.urlPatterns.join(", ")}
                    onChange={(e) => updateCategory(idx, { urlPatterns: parseList(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-xs text-zinc-200"
                  />
                </label>
                <label className="block text-xs">
                  <span className="text-zinc-400">展示子标签</span>
                  <input
                    type="text"
                    value={cat.subtags.join(", ")}
                    onChange={(e) => updateCategory(idx, { subtags: parseList(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-xs text-zinc-200"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
