import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { attentionReason, listAttention } from "@/lib/attention";
import { statusLabel } from "@/lib/pipeline-view";

export const dynamic = "force-dynamic";

function shortComment(comment: string): string {
  const trimmed = comment.trim().replace(/\s+/g, " ");
  return trimmed.length > 140 ? `${trimmed.slice(0, 139)}…` : trimmed;
}

export default async function InboxPage() {
  const user = await requireUser();
  const rows = await listAttention(user.companyId);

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
          <h1>Inbox</h1>
          <p className="muted small">
            {rows.length === 0
              ? "Requests waiting on a person."
              : `${rows.length} request${rows.length === 1 ? "" : "s"} waiting on a person.`}
          </p>
        </div>
      </header>

      {rows.length === 0 ? (
        <p className="muted">Nothing needs you right now.</p>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Request</th>
                <th>Status</th>
                <th>Waiting on</th>
                <th>Owner</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const latest = row.stakeholderFeedback[0];
                const showFeedback =
                  Boolean(latest) && latest.decision === "CHANGES_REQUESTED";
                return (
                  <tr key={row.id}>
                    <td>
                      <Link href={`/requests/${row.id}`}>{row.title}</Link>
                      {showFeedback && latest && (
                        <div className="small muted" style={{ marginTop: 4 }}>
                          {latest.name ?? latest.email ?? "Stakeholder"}:{" "}
                          {shortComment(latest.comment)}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className="badge status">{statusLabel(row.status)}</span>
                    </td>
                    <td className="small" style={{ maxWidth: 320 }}>
                      {attentionReason(row)}
                    </td>
                    <td className="small muted">
                      {row.createdBy.name ?? row.createdBy.email}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
