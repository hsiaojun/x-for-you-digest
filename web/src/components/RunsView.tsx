import type { CaptureRunItem } from "../types";

interface RunsViewProps {
  runs: CaptureRunItem[];
}

const STATUS_BADGE: Record<string, string> = {
  completed: "bg-emerald-500/20 text-emerald-300",
  failed: "bg-rose-500/20 text-rose-300",
  interrupted: "bg-amber-500/20 text-amber-300",
  running: "bg-sky-500/20 text-blue-400",
};

const SHANGHAI_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatShanghaiDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 19).replace("T", " ");
  }
  const parts = SHANGHAI_FORMATTER.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

export function RunsView({ runs }: RunsViewProps) {
  return (
    <div className="rounded-2xl border border-white/[0.07] bg-[#14171d] p-5">
      <h2 className="mb-4 text-base font-bold text-zinc-100">采集历史记录（{runs.length} 次）</h2>
      {runs.length === 0 ? (
        <div className="py-12 text-center text-sm text-zinc-400">暂无采集记录。</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-zinc-400">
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
                <tr key={run.id} className="text-zinc-200">
                  <td className="py-2.5 pr-4 tabular-nums text-zinc-400">#{run.id}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{formatShanghaiDateTime(run.started_at)}</td>
                  <td className="py-2.5 pr-4">
                    <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${STATUS_BADGE[run.status] ?? ""}`}>
                      {run.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 text-zinc-400">{run.stop_reason ?? "-"}</td>
                  <td className="py-2.5 pr-4 text-right tabular-nums">{run.scroll_count}</td>
                  <td className="py-2.5 pr-4 text-right tabular-nums font-medium">{run.unique_posts}</td>
                  <td className="py-2.5 text-right tabular-nums text-blue-400">{run.globally_new_posts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
