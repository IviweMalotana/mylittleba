import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { env, features } from "@/lib/env";
import { getOpsStatus, type OpsState } from "@/lib/ops";

export const dynamic = "force-dynamic";

function dayAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function monthStart(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatUsd(micros: number): string {
  const usd = micros / 1_000_000;
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  if (usd < 1) return `$${usd.toFixed(3)}`;
  if (usd < 1000) return `$${usd.toFixed(2)}`;
  return `$${Math.round(usd).toLocaleString("en-ZA")}`;
}

/** A per-million-token price, stored in micro-USD. */
function formatPricePerMillion(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

function formatNumber(value: number): string {
  return value.toLocaleString("en-ZA");
}

export default async function AdminPage() {
  const user = await requireUser();
  if (!user.isPlatformAdmin) notFound();

  const since = monthStart();
  const ops = await getOpsStatus();

  const [
    users,
    companies,
    requests,
    signups7,
    signups30,
    runs24,
    memberships,
    requestsByStatus,
    requestsByCompany,
    jobs,
    logins,
    audit,
    usageMonth,
    usageLifetime,
    usageModels,
  ] = await Promise.all([
    db.user.count(),
    db.company.count(),
    db.request.count(),
    db.user.count({ where: { createdAt: { gte: dayAgo(7) } } }),
    db.user.count({ where: { createdAt: { gte: dayAgo(30) } } }),
    db.agentRun.count({ where: { startedAt: { gte: dayAgo(1) } } }),
    db.membership.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        role: true,
        createdAt: true,
        user: { select: { id: true, email: true, name: true, createdAt: true, isPlatformAdmin: true } },
        company: { select: { id: true, name: true } },
      },
    }),
    db.request.groupBy({ by: ["status"], _count: { _all: true } }),
    db.request.groupBy({ by: ["companyId"], _count: { _all: true } }),
    db.job.groupBy({ by: ["status"], _count: { _all: true } }),
    db.auditEvent.groupBy({
      by: ["actorId"],
      where: { action: "login.succeeded", actorId: { not: null } },
      _max: { createdAt: true },
    }),
    db.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, action: true, actorEmail: true, target: true, createdAt: true },
    }),
    db.aiUsage.groupBy({
      by: ["companyId"],
      where: { createdAt: { gte: since } },
      _sum: { costMicros: true, totalTokens: true, promptTokens: true, completionTokens: true },
      _count: { _all: true },
      _max: { createdAt: true },
    }),
    db.aiUsage.groupBy({
      by: ["companyId"],
      _sum: { costMicros: true, totalTokens: true },
      _count: { _all: true },
      _max: { createdAt: true },
    }),
    db.aiUsage.groupBy({
      by: ["model"],
      where: { createdAt: { gte: since } },
      _sum: { costMicros: true, totalTokens: true },
      _count: { _all: true },
    }),
  ]);

  const workspaces = await db.company.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      createdAt: true,
      _count: { select: { members: true, requests: true } },
    },
  });

  const requestCounts = new Map(requestsByCompany.map((row) => [row.companyId, row._count._all]));
  const statusCounts = new Map(requestsByStatus.map((row) => [row.status, row._count._all]));
  const lastLogin = new Map(
    logins.map((row) => [row.actorId as string, row._max.createdAt ?? null])
  );
  const jobCounts = new Map(jobs.map((row) => [row.status, row._count._all]));
  const failedJobs = jobCounts.get("error") ?? 0;

  const monthByCompany = new Map(
    usageMonth.map((row) => [
      row.companyId,
      {
        cost: row._sum.costMicros ?? 0,
        tokens: row._sum.totalTokens ?? 0,
        calls: row._count._all,
        last: row._max.createdAt ?? null,
      },
    ])
  );
  const lifetimeByCompany = new Map(
    usageLifetime.map((row) => [
      row.companyId,
      {
        cost: row._sum.costMicros ?? 0,
        tokens: row._sum.totalTokens ?? 0,
        calls: row._count._all,
        last: row._max.createdAt ?? null,
      },
    ])
  );

  const monthCost = usageMonth.reduce((sum, row) => sum + (row._sum.costMicros ?? 0), 0);
  const monthTokens = usageMonth.reduce((sum, row) => sum + (row._sum.totalTokens ?? 0), 0);
  const monthCalls = usageMonth.reduce((sum, row) => sum + row._count._all, 0);
  const lifetimeCost = usageLifetime.reduce((sum, row) => sum + (row._sum.costMicros ?? 0), 0);

  const stats = [
    { label: "Users", value: users },
    { label: "Sign-ups · 7d", value: signups7 },
    { label: "Sign-ups · 30d", value: signups30 },
    { label: "Workspaces", value: companies },
    { label: "Requests", value: requests },
    { label: "Runs · 24h", value: runs24 },
    { label: "AI cost · MTD", value: formatUsd(monthCost) },
  ];

  function opsStateText(state: OpsState): string {
    if (state === "ok") return "ok";
    if (state === "fail") return "failed";
    if (state === "stale") return "stale";
    return "not reported yet";
  }
  function opsNote(status: typeof ops.uptime): string {
    if (!status.check) return "waiting for first external check";
    const when = `${status.ageMinutes ?? 0}m ago`;
    return `${when} · ${status.check.summary}`.slice(0, 180);
  }

  const checks: Array<{
    label: string;
    ok: boolean;
    note?: string;
    state?: string;
  }> = [
    { label: "AI provider", ok: features.ai },
    { label: "GitHub OAuth", ok: features.github },
    { label: "Deepgram", ok: features.deepgram },
    { label: "Job queue", ok: failedJobs === 0, note: `${failedJobs} failed` },
    {
      label: "Uptime monitor",
      ok: ops.uptime.state === "ok",
      state: opsStateText(ops.uptime.state),
      note: opsNote(ops.uptime),
    },
    {
      label: "Offsite backups",
      ok: ops.backup.state === "ok",
      state: opsStateText(ops.backup.state),
      note: opsNote(ops.backup),
    },
  ];

  const customers = [...workspaces].sort((a, b) => {
    const aCost = monthByCompany.get(a.id)?.cost ?? 0;
    const bCost = monthByCompany.get(b.id)?.cost ?? 0;
    if (aCost !== bCost) return bCost - aCost;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Platform</p>
          <h1>Admin</h1>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <Link className="small" href="/console">
            Platform console
          </Link>
          <span className="small muted">{user.email}</span>
        </div>
      </header>

      <section>
        <div className="admin-stats">
          {stats.map((stat) => (
            <div key={stat.label} className="admin-stat">
              <span className="small muted">{stat.label}</span>
              <strong>{stat.value}</strong>
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>AI cost</h2>
          <span className="small muted">This month, since {formatDate(since)}</span>
        </div>
        <div className="admin-stats">
          <div className="admin-stat">
            <span className="small muted">AI cost · MTD</span>
            <strong>{formatUsd(monthCost)}</strong>
          </div>
          <div className="admin-stat">
            <span className="small muted">AI cost · lifetime</span>
            <strong>{formatUsd(lifetimeCost)}</strong>
          </div>
          <div className="admin-stat">
            <span className="small muted">AI calls · tokens MTD</span>
            <strong>
              {formatNumber(monthCalls)} · {formatNumber(monthTokens)}
            </strong>
          </div>
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>
          AI cost is computed from the tokens DeepSeek reports, at{" "}
          {formatPricePerMillion(Number(env.DEEPSEEK_PRICE_INPUT))} in /{" "}
          {formatPricePerMillion(Number(env.DEEPSEEK_PRICE_OUTPUT))} out per 1M
          tokens (configurable with <code>DEEPSEEK_PRICE_*</code>). It excludes
          hosting, storage and third-party APIs. MyLittleBA is free, so there is
          no revenue to compare against.
        </p>

        {usageModels.length > 0 && (
          <ul className="agent-log" style={{ marginTop: 12 }}>
            {usageModels
              .slice()
              .sort((a, b) => (b._sum.costMicros ?? 0) - (a._sum.costMicros ?? 0))
              .map((row) => (
                <li key={row.model}>
                  <span className="dot on" aria-hidden />
                  <div className="small">
                    {row.model} · {formatNumber(row._count._all)} calls ·{" "}
                    {formatNumber(row._sum.totalTokens ?? 0)} tokens ·{" "}
                    {formatUsd(row._sum.costMicros ?? 0)} this month
                  </div>
                </li>
              ))}
          </ul>
        )}
      </section>

      <section style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>Customers</h2>
          <span className="badge">{customers.length}</span>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="audit-table">
            <thead>
              <tr>
                <th>Workspace</th>
                <th>Members</th>
                <th>Requests</th>
                <th>AI · MTD</th>
                <th>AI · lifetime</th>
                <th>Tokens · MTD</th>
                <th>Last AI use</th>
              </tr>
            </thead>
            <tbody>
              {customers.map((workspace) => {
                const month = monthByCompany.get(workspace.id);
                const lifetime = lifetimeByCompany.get(workspace.id);
                return (
                  <tr key={workspace.id}>
                    <td className="small">
                      {workspace.name}
                      <div className="small muted">joined {formatDate(workspace.createdAt)}</div>
                    </td>
                    <td className="small mono">{workspace._count.members}</td>
                    <td className="small mono">{requestCounts.get(workspace.id) ?? 0}</td>
                    <td className="small mono">{formatUsd(month?.cost ?? 0)}</td>
                    <td className="small mono">{formatUsd(lifetime?.cost ?? 0)}</td>
                    <td className="small mono">{formatNumber(month?.tokens ?? 0)}</td>
                    <td className="small mono">
                      {lifetime?.last ? formatDate(lifetime.last) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>
          A workspace with no AI usage costs nothing to serve beyond hosting.
          Calls made outside a workspace (diagnostics, scripts) are not billed.
        </p>
      </section>

      <section style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>Core loop</h2>
        </div>
        <ul className="agent-log">
          {[
            "DISCOVERY",
            "AWAITING_APPROVAL",
            "TEAM_PLANNING",
            "AWAITING_TEAM_VALIDATION",
            "READY_FOR_DEV",
            "BUILDING",
            "TESTING",
            "PR_CREATED",
            "DONE",
            "FAILED",
          ].map((status) => (
            <li key={status}>
              <span className={`dot ${status === "FAILED" ? "error" : status === "DONE" ? "on" : "running"}`} aria-hidden />
              <div className="small">
                {status} · {statusCounts.get(status) ?? 0}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section id="system" style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>System</h2>
          <span className="small" style={{ display: "flex", gap: 14 }}>
            <a
              href="https://github.com/IviweMalotana/mylittleba/actions/workflows/ops-uptime.yml"
              target="_blank"
              rel="noreferrer"
            >
              Uptime workflow
            </a>
            <a
              href="https://github.com/IviweMalotana/mylittleba/actions/workflows/ops-backup.yml"
              target="_blank"
              rel="noreferrer"
            >
              Backup workflow
            </a>
            <Link href="/console#operations">Platform console</Link>
          </span>
        </div>
        <ul className="agent-log">
          {checks.map((check) => (
            <li key={check.label}>
              <span className={`dot ${check.ok ? "on" : "off"}`} aria-hidden />
              <div className="small">
                {check.label} {"\u00b7"} {check.ok ? "ok" : check.state ?? "not configured"}
                {check.note && check.note !== "ok" ? ` (${check.note})` : ""}
              </div>
            </li>
          ))}
        </ul>
        <p className="small muted" style={{ marginTop: 10 }}>
          External uptime checks run from GitHub Actions every 15 minutes.
          Daily logical backups are stored as private release assets in{" "}
          <code>IviweMalotana/mylittleba-backups</code> for 90 days. The same
          status is linked from the Be Different Packaging platform console.
        </p>
      </section>

      <section style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>Users</h2>
          <span className="badge">{memberships.length}</span>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table className="audit-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Workspace</th>
                <th>Role</th>
                <th>Requests</th>
                <th>Joined</th>
                <th>Last sign-in</th>
              </tr>
            </thead>
            <tbody>
              {memberships.map((membership) => (
                <tr key={`${membership.user.id}-${membership.company.id}`}>
                  <td className="small">
                    {membership.user.email}
                    {membership.user.isPlatformAdmin ? " · admin" : ""}
                    <div className="small muted">{membership.user.name ?? "—"}</div>
                  </td>
                  <td className="small">{membership.company.name}</td>
                  <td className="small mono">{membership.role}</td>
                  <td className="small mono">{requestCounts.get(membership.company.id) ?? 0}</td>
                  <td className="small mono">{formatDate(membership.user.createdAt)}</td>
                  <td className="small mono">
                    {lastLogin.get(membership.user.id)
                      ? formatDate(lastLogin.get(membership.user.id)!)
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ marginTop: 40 }}>
        <div className="panel-head">
          <h2>Recent security events</h2>
        </div>
        <ul className="agent-log">
          {audit.map((event) => (
            <li key={event.id}>
              <span className={`dot ${event.action.includes("failed") ? "error" : "on"}`} aria-hidden />
              <div className="small">
                {event.action} · {event.actorEmail ?? "system"} · {formatDate(event.createdAt)}
                {event.target ? ` · ${event.target}` : ""}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <footer className="agent-foot small muted">
        <Link href="/dashboard">Workspace</Link>
        <Link href="/activity">Activity</Link>
        <Link href="/settings/audit">Audit</Link>
      </footer>
    </div>
  );
}
