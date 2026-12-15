import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";

export const dynamic = "force-dynamic";

const PIPELINE_LIMIT = 200;
const SECURITY_LIMIT = 150;

/** UTC timestamps keep server-rendered rows stable across deployments. */
function formatTime(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function levelColor(level: string): string | undefined {
  if (level === "error") return "var(--danger)";
  if (level === "warn") return "var(--warning)";
  return undefined;
}

export default async function AuditPage() {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) redirect("/settings");

  const [pipelineEvents, securityEvents] = await Promise.all([
    db.pipelineEvent.findMany({
      where: { request: { companyId: user.companyId } },
      orderBy: { createdAt: "desc" },
      take: PIPELINE_LIMIT,
      select: {
        id: true,
        stage: true,
        level: true,
        message: true,
        createdAt: true,
        request: { select: { id: true, title: true } },
      },
    }),
    db.auditEvent.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      take: SECURITY_LIMIT,
      select: {
        id: true,
        action: true,
        actorEmail: true,
        target: true,
        metadata: true,
        createdAt: true,
      },
    }),
  ]);

  return (
    <div className="page">
      <div className="small muted" style={{ marginBottom: 18 }}>
        <Link href="/settings">← Settings</Link>
      </div>

      <header className="page-head">
        <div>
          <p className="eyebrow">Settings</p>
          <h1>Audit log</h1>
          <p className="lede">
            Pipeline activity and security events for {user.companyName}. Owners
            and admins can export either log as CSV.
          </p>
        </div>
      </header>

      <section>
        <div
          className="row"
          style={{
            justifyContent: "space-between",
            alignItems: "baseline",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>Pipeline activity</h2>
            <p className="muted small">
              Every stage MyLittleBA recorded, newest first. Showing the latest{" "}
              {PIPELINE_LIMIT}.
            </p>
          </div>
          <a
            className="btn secondary small"
            href="/api/audit/export?type=pipeline"
          >
            Export CSV
          </a>
        </div>

        {pipelineEvents.length === 0 ? (
          <p className="muted small" style={{ marginTop: 16 }}>
            No pipeline activity yet. Events appear here once a request starts
            moving through the pipeline.
          </p>
        ) : (
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table className="audit-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Stage</th>
                  <th>Level</th>
                  <th>Request</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {pipelineEvents.map((event) => (
                  <tr key={event.id}>
                    <td
                      className="small muted mono"
                      style={{ whiteSpace: "nowrap" }}
                    >
                      {formatTime(event.createdAt)}
                    </td>
                    <td className="small mono">{event.stage}</td>
                    <td
                      className="small"
                      style={{
                        color: levelColor(event.level),
                        whiteSpace: "nowrap",
                      }}
                    >
                      {event.level}
                    </td>
                    <td className="small">
                      <Link href={`/requests/${event.request.id}`}>
                        {event.request.title}
                      </Link>
                    </td>
                    <td
                      className="small"
                      style={{ color: levelColor(event.level) }}
                    >
                      {event.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section style={{ marginTop: 40 }}>
        <div
          className="row"
          style={{
            justifyContent: "space-between",
            alignItems: "baseline",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>Security events</h2>
            <p className="muted small">
              Sign-ins, exports, deletion requests and share-link changes.
              Append-only. Showing the latest {SECURITY_LIMIT}.
            </p>
          </div>
        </div>

        {securityEvents.length === 0 ? (
          <p className="muted small" style={{ marginTop: 16 }}>
            No security events recorded yet.
          </p>
        ) : (
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table className="audit-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Actor</th>
                  <th>Target</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {securityEvents.map((event) => (
                  <tr key={event.id}>
                    <td className="small muted mono" style={{ whiteSpace: "nowrap" }}>
                      {formatTime(event.createdAt)}
                    </td>
                    <td className="small mono">{event.action}</td>
                    <td className="small">{event.actorEmail ?? "system"}</td>
                    <td className="small mono">{event.target ?? "—"}</td>
                    <td className="small muted mono">
                      {event.metadata && event.metadata !== "{}" ? event.metadata : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
