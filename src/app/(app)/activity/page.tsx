import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const ROLE_FILTERS = [
  { key: "all", label: "All" },
  { key: "ba", label: "BA" },
  { key: "ux", label: "UX" },
  { key: "qa", label: "QA" },
  { key: "product", label: "Product" },
  { key: "release", label: "Release" },
  { key: "docs", label: "Docs" },
] as const;

function timeAgo(date: Date): string {
  const seconds = Math.max(1, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default async function ActivityPage(
  props: {
    searchParams?: Promise<{ role?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const role = typeof searchParams?.role === "string" ? searchParams.role : "all";

  const runs = await db.agentRun.findMany({
    where: {
      request: { companyId: user.companyId },
      ...(role !== "all" ? { role } : {}),
    },
    orderBy: { startedAt: "desc" },
    take: 80,
    select: {
      id: true,
      role: true,
      status: true,
      step: true,
      model: true,
      startedAt: true,
      finishedAt: true,
      error: true,
      request: { select: { id: true, title: true } },
    },
  });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">History</p>
          <h1>Activity</h1>
        </div>
      </header>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 28 }}>
        {ROLE_FILTERS.map((filter) => (
          <Link
            key={filter.key}
            href={filter.key === "all" ? "/activity" : `/activity?role=${filter.key}`}
            className={`btn small ${role === filter.key ? "" : "secondary"}`}
          >
            {filter.label}
          </Link>
        ))}
      </div>

      {runs.length === 0 ? (
        <p className="small muted">Your completed actions will appear here.</p>
      ) : (
        <ul className="agent-log">
          {runs.map((run) => (
            <li key={run.id}>
              <Link href={`/activity/${run.id}`} className="agent-row">
                <span className={`dot ${run.status}`} aria-hidden />
                <div>
                  <div className="small">{run.request.title}</div>
                  <div className="small muted">
                    {run.step || run.role} · {run.role} · {timeAgo(run.startedAt)}
                    {run.model ? ` · ${run.model}` : ""}
                    {run.error ? ` · ${run.error.slice(0, 80)}` : ""}
                  </div>
                </div>
                <span className="small muted" style={{ marginLeft: "auto" }}>
                  view →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <footer className="agent-foot small muted">
        <Link href="/dashboard">Workspace</Link>
        <Link href="/settings">Settings</Link>
        <Link href="/terms">Terms</Link>
      </footer>
    </div>
  );
}
