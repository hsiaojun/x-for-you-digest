import type { CaptureRunItem } from "../types";

interface RunsViewProps {
  runs: CaptureRunItem[];
}

const STATUS_BADGE: Record<string, string> = {
  completed: "bg-emerald-500/20 text-emerald-300",
  failed: "bg-rose-500/20 text-rose-300",
  interrupted: "bg-amber-500/20 text-amber-300",
  running: "bg-sky-500/20 text-sky-300",
};

export function RunsView({ runs }: RunsViewProps) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
      <h2 className="mb-4 text-base font-bold text-slate-100">采集历史记录（{runs.length} 次）</h2>
      {runs.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-400">暂无采集记录。</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 pr-4">ID</th>
                <th className="py-2 pr-4">开始时间</th>
                <th className="py-2 pr-4">状态</th>
                <th className="py-2 pr-4">停止原因</th>
                <th className="py-2 pr-4 text-right">滚动轮数</th>
                <th className="py-2 pr-4 text-right">唯一推文</th>
                <th className="py-2 text-right">全局新增</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {runs.map((run) => (
                <tr key={run.id} className="text-slate-200">
                  <td className="py-2.5 pr-4 tabular-nums text-slate-400">#{run.id}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{run.started_at.slice(0, 19).replace("T", " ")}</td>
                  <td className="py-2.5 pr-4">
                    <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${STATUS_BADGE[run.status] ?? ""}`}>
                      {run.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 text-slate-400">{run.stop_reason ?? "-"}</td>
                  <td className="py-2.5 pr-4 text-right tabular-nums">{run.scroll_count}</td>
                  <td className="py-2.5 pr-4 text-right tabular-nums font-medium">{run.unique_posts}</td>
                  <td className="py-2.5 text-right tabular-nums text-sky-300">{run.globally_new_posts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
