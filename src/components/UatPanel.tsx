import {
  generateUatPackAction,
  saveUatScenarioAction,
  updateDefectAction,
} from "@/app/actions/artefacts";
import { uatSummary, type UatPayload, type UatStatus } from "@/lib/artefacts";
import { AddDefectForm } from "@/components/AddDefectForm";

export interface DefectView {
  id: string;
  title: string;
  severity: string;
  status: string;
  steps: string;
  expected: string;
  actual: string;
  ownerName: string | null;
  createdAt: string;
}

const STATUS_TONE: Record<string, string> = {
  pending: "role",
  passed: "status",
  failed: "bug",
  blocked: "note",
};

const DEFECT_TONE: Record<string, string> = {
  open: "bug",
  in_progress: "note",
  fixed: "role",
  verified: "status",
  closed: "status",
};

function scenarioLabel(status: UatStatus): string {
  if (status === "passed") return "Passed";
  if (status === "failed") return "Failed";
  if (status === "blocked") return "Blocked";
  return "Pending";
}

export function UatPanel({
  requestId,
  payload,
  defects,
  model,
  updatedAt,
  canManage,
  canTest,
}: {
  requestId: string;
  payload: UatPayload | null;
  defects: DefectView[];
  model: string | null;
  updatedAt: string | null;
  canManage: boolean;
  canTest: boolean;
}) {
  const summary = uatSummary(payload);
  const openDefects = defects.filter(
    (defect) => defect.status === "open" || defect.status === "in_progress"
  ).length;

  return (
    <div className="card">
      <div className="row">
        <h3 style={{ margin: 0 }}>UAT</h3>
        <div className="spacer" />
        {payload && <span className="badge ok">{model ?? "deterministic"}</span>}
        {updatedAt && <span className="small muted">Updated {updatedAt}</span>}
      </div>
      <p className="small muted" style={{ marginTop: 4 }}>
        Business acceptance: scenarios traced to acceptance criteria, a recorded
        result per scenario, and a defect register. Automated validation is a
        separate signal; this is the sign-off a stakeholder owns.
      </p>

      {!payload ? (
        canManage ? (
          <form action={generateUatPackAction}>
            <input type="hidden" name="requestId" value={requestId} />
            <button className="btn small" type="submit">
              Generate UAT pack
            </button>
          </form>
        ) : (
          <p className="small muted" style={{ marginBottom: 0 }}>
            No UAT pack yet. A delivery role can generate one.
          </p>
        )
      ) : (
        <>
          {payload.intro && (
            <p className="small" style={{ marginTop: 10 }}>
              {payload.intro}
            </p>
          )}
          <div className="row small" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            <span className="badge status">{summary.passed} passed</span>
            <span className="badge bug">{summary.failed} failed</span>
            <span className="badge">{summary.blocked} blocked</span>
            <span className="badge role">{summary.pending} pending</span>
            {openDefects > 0 && (
              <span className="badge bug">{openDefects} open defect(s)</span>
            )}
            {summary.complete && <span className="badge ok">Ready for business sign-off</span>}
          </div>

          <ol className="knowledge-list">
            {payload.scenarios.map((scenario) => (
              <li key={scenario.id}>
                <div className="knowledge-title">
                  <span className={`badge ${STATUS_TONE[scenario.status] ?? "role"}`}>
                    {scenarioLabel(scenario.status)}
                  </span>
                  <span>{scenario.title}</span>
                </div>
                <p className="small muted" style={{ marginBottom: 4 }}>
                  <strong>Criterion:</strong> {scenario.criterion}
                </p>
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}>
                    Steps and expected result
                  </summary>
                  <ol className="small">
                    {scenario.steps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                  <p className="small">
                    <strong>Expected:</strong> {scenario.expected}
                  </p>
                  <p className="small muted">
                    <strong>Data:</strong> {scenario.data}
                  </p>
                </details>
                {scenario.testedAt && (
                  <p className="small muted" style={{ marginBottom: 4 }}>
                    Last tested {scenario.testedAt.slice(0, 10)} by{" "}
                    {scenario.testedBy ?? "unknown"}.
                  </p>
                )}
                {scenario.notes && (
                  <p className="small" style={{ marginBottom: 4 }}>
                    <strong>Note:</strong> {scenario.notes}
                  </p>
                )}
                {canTest && (
                  <form
                    action={saveUatScenarioAction}
                    className="row"
                    style={{ gap: 6, flexWrap: "wrap", marginTop: 4 }}
                  >
                    <input type="hidden" name="requestId" value={requestId} />
                    <input type="hidden" name="scenarioId" value={scenario.id} />
                    <select
                      name="status"
                      defaultValue={scenario.status}
                      aria-label={`Result for ${scenario.title}`}
                      style={{ maxWidth: 140 }}
                    >
                      <option value="pending">Pending</option>
                      <option value="passed">Passed</option>
                      <option value="failed">Failed</option>
                      <option value="blocked">Blocked</option>
                    </select>
                    <input
                      className="form-input"
                      name="notes"
                      defaultValue={scenario.notes}
                      placeholder="Evidence or note"
                      aria-label={`Note for ${scenario.title}`}
                      style={{ maxWidth: 280 }}
                    />
                    <button className="btn secondary small" type="submit">
                      Save result
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ol>

          <div className="panel-head" style={{ marginTop: 14 }}>
            <h4 style={{ margin: 0 }}>Defects ({defects.length})</h4>
          </div>
          {defects.length === 0 ? (
            <p className="small muted" style={{ marginBottom: 0 }}>
              No defects logged.
            </p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Defect</th>
                    <th>Severity</th>
                    <th>Status</th>
                    <th>Owner</th>
                    <th>Logged</th>
                  </tr>
                </thead>
                <tbody>
                  {defects.map((defect) => (
                    <tr key={defect.id}>
                      <td className="small" style={{ maxWidth: 360 }}>
                        <strong>{defect.title}</strong>
                        {defect.steps && <div className="muted">{defect.steps}</div>}
                        {defect.expected && (
                          <div className="muted">Expected: {defect.expected}</div>
                        )}
                        {defect.actual && (
                          <div className="muted">Actual: {defect.actual}</div>
                        )}
                      </td>
                      <td className="small">
                        <span className={`badge ${defect.severity === "critical" || defect.severity === "high" ? "bug" : "role"}`}>
                          {defect.severity}
                        </span>
                      </td>
                      <td className="small">
                        {canManage ? (
                          <form action={updateDefectAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="requestId" value={requestId} />
                            <input type="hidden" name="defectId" value={defect.id} />
                            <select
                              name="status"
                              defaultValue={defect.status}
                              aria-label={`Status for ${defect.title}`}
                              style={{ maxWidth: 130 }}
                            >
                              <option value="open">Open</option>
                              <option value="in_progress">In progress</option>
                              <option value="fixed">Fixed</option>
                              <option value="verified">Verified</option>
                              <option value="closed">Closed</option>
                            </select>
                            <button className="btn secondary small" type="submit">
                              Update
                            </button>
                          </form>
                        ) : (
                          <span className={`badge ${DEFECT_TONE[defect.status] ?? "role"}`}>
                            {defect.status}
                          </span>
                        )}
                      </td>
                      <td className="small">{defect.ownerName ?? "—"}</td>
                      <td className="small">{defect.createdAt.slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {canManage && <AddDefectForm requestId={requestId} />}

          {canManage && (
            <form action={generateUatPackAction} style={{ marginTop: 10 }}>
              <input type="hidden" name="requestId" value={requestId} />
              <button className="btn secondary small" type="submit">
                Regenerate pack
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
