import Link from "next/link";
import {
  traceabilitySummary,
  type TraceabilityRow,
} from "@/lib/artefacts";

function tone(value: string): string {
  if (value === "passed" || value === "accepted" || value === "validated" || value === "yes") {
    return "status";
  }
  if (value === "failed" || value === "missing") return "bug";
  if (value === "pending" || value === "drafted") return "note";
  return "role";
}

export function TraceabilityPanel({
  requestId,
  rows,
}: {
  requestId: string;
  rows: TraceabilityRow[];
}) {
  const summary = traceabilitySummary(rows);

  return (
    <div className="card">
      <div className="row">
        <h3 style={{ margin: 0 }}>Traceability</h3>
        <div className="spacer" />
        <span className={`badge ${summary.complete ? "ok" : "role"}`}>
          {summary.covered}/{summary.total} covered
        </span>
        <a
          className="btn secondary small"
          href={`/api/requests/${requestId}/traceability`}
        >
          Download CSV
        </a>
      </div>
      <p className="small muted" style={{ marginTop: 4 }}>
        Every acceptance criterion traced to a story, the QA handoff, a
        validation run and the BRD approval. “Covered” means a test exists or a
        run has been recorded — not that it passed.
      </p>

      {rows.length === 0 ? (
        <p className="small muted" style={{ marginBottom: 0 }}>
          Nothing to trace yet. A BRD with acceptance criteria or stories will
          populate this matrix.
        </p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="audit-table trace-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Requirement</th>
                <th>Story</th>
                <th>QA rules</th>
                <th>Test plan</th>
                <th>Validation</th>
                <th>Approval</th>
                <th>Covered</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="small">{row.source}</td>
                  <td className="small" style={{ maxWidth: 380, overflowWrap: "anywhere" }}>
                    {row.requirement}
                  </td>
                  <td className="small" style={{ whiteSpace: "nowrap" }}>
                    {row.storyKey ? (
                      <Link href={`#story-${row.storyKey}`}>{row.storyKey}</Link>
                    ) : (
                      <span className="muted">unlinked</span>
                    )}
                  </td>
                  <td className="small">{row.qaRules || "—"}</td>
                  <td className="small">
                    <span className={`badge ${tone(row.testPlan)}`}>{row.testPlan}</span>
                  </td>
                  <td className="small">
                    <span className={`badge ${tone(row.validation)}`}>{row.validation}</span>
                  </td>
                  <td className="small">
                    <span className={`badge ${tone(row.approval)}`}>{row.approval}</span>
                  </td>
                  <td className="small">
                    <span className={`badge ${row.covered ? "status" : "bug"}`}>
                      {row.covered ? "yes" : "no"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
