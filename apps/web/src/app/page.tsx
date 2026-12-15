import { BEIJING_TIMEZONE, todayBeijingDate } from "@work-image/shared";
import { PatrolCandidatesWorkbench } from "../components/PatrolCandidatesWorkbench";
import { fetchApiHealth } from "../lib/health";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const apiBaseUrl = process.env.API_INTERNAL_URL ?? "http://localhost:4000";
  const probe = await fetchApiHealth(apiBaseUrl);
  const bjDate = todayBeijingDate();

  const depLabels: Record<string, string> = {
    database: "数据库",
    storage: "原图存储",
    queue: "任务队列",
  };

  return (
    <div>
      <PatrolCandidatesWorkbench />

      {/* Compact Warm Footer System Status Strip */}
      <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e8e0d5] bg-[#faf7f2] px-4 py-2.5 text-xs text-[#6b6158]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#3d352e]">
            <span
              className={`h-2 w-2 rounded-full ${
                probe.reachable && probe.data.status === "ok"
                  ? "bg-emerald-500"
                  : "bg-amber-500"
              }`}
            />
            {probe.reachable && probe.data.status === "ok" ? "工作台服务运行正常" : "部分服务降级"}
          </span>

          {probe.reachable ? (
            <div className="flex flex-wrap items-center gap-2">
              {Object.entries(probe.data.dependencies).map(([name, dep]) => (
                <span
                  key={name}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#e4dbd0] bg-white px-2.5 py-0.5 text-[11px] text-[#574d44]"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      dep.status === "ok" ? "bg-emerald-500" : "bg-rose-500"
                    }`}
                  />
                  {depLabels[name] ?? name}
                  <span className="font-mono text-[10px] text-[#92867a]">{dep.latencyMs}ms</span>
                </span>
              ))}
            </div>
          ) : (
            <span className="text-rose-700">{probe.detail}</span>
          )}
        </div>

        <span className="font-mono text-[11px] text-[#92867a]">
          {BEIJING_TIMEZONE} · {bjDate}
        </span>
      </footer>
    </div>
  );
}
