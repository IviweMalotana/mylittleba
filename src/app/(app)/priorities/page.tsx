import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { statusLabel } from "@/lib/pipeline-view";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { savePrioritisationAction } from "@/app/actions/ba-workspace";

export const dynamic = "force-dynamic";

function parseDeps(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function decisionOrder(value: string | null | undefined): number {
  if (value === "NOW") return 0;
  if (value === "NEXT") return 1;
  if (value === "LATER") return 2;
  if (value === "NO") return 3;
  return 4;
}

function scoreOf(decision: { value: number | null; risk: number | null; confidence: number | null } | null) {
  if (!decision?.value || !decision?.risk || !decision?.confidence) return null;
  return Math.round(((decision.value * decision.confidence) / decision.risk) * 10) / 10;
}

export default async function PrioritiesPage() {
  const user = await requireUser();
  const [requests, company] = await Promise.all([
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        updatedAt: true,
        productDecision: true,
        _count: { select: { featureChanges: true } },
      },
    }),
    db.company.findUnique({ where: { id: user.companyId }, select: { name: true } }),
  ]);
  const canManage = can.runPipeline(user.role);
  const sorted = [...requests].sort((a, b) => {
    const byDecision =
      decisionOrder(a.productDecision?.decision) - decisionOrder(b.productDecision?.decision);
    return byDecision || b.updatedAt.getTime() - a.updatedAt.getTime();
  });
  const counts = {
    all: requests.length,
    now: requests.filter((r) => r.productDecision?.decision === "NOW").length,
    next: requests.filter((r) => r.productDecision?.decision === "NEXT").length,
    later: requests.filter((r) => r.productDecision?.decision === "LATER").length,
    no: requests.filter((r) => r.productDecision?.decision === "NO").length,
    review: requests.filter((r) => !r.productDecision || r.productDecision.decision === "REVIEW").length,
  };

  return (
    <div className="ws-shell">
      <WorkspaceHeader compact />
      <div className="page">
        <header className="page-head">
          <div>
            <p className="eyebrow">Workspace overview</p>
            <h1>Priorities &amp; all features</h1>
            <p className="small muted" style={{ margin: "8px 0 0", maxWidth: 720 }}>
              One view of every request: status, roadmap decision, value/risk/confidence score and
              the outputs attached to {company?.name ?? "this workspace"}.
            </p>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Link href="/dashboard" className="btn secondary small">Open workspace</Link>
            <Link href="/delivery" className="btn secondary small">Delivery board</Link>
          </div>
        </header>

        <section className="ba-priority-stats" aria-label="Feature counts">
          <div className="ba-priority-stat"><span>All features</span><strong>{counts.all}</strong></div>
          <div className="ba-priority-stat"><span>NOW</span><strong>{counts.now}</strong></div>
          <div className="ba-priority-stat"><span>NEXT</span><strong>{counts.next}</strong></div>
          <div className="ba-priority-stat"><span>LATER</span><strong>{counts.later}</strong></div>
          <div className="ba-priority-stat"><span>NO</span><strong>{counts.no}</strong></div>
          <div className="ba-priority-stat"><span>Needs review</span><strong>{counts.review}</strong></div>
        </section>

        <div className="ba-feature-list">
          {sorted.length === 0 ? (
            <div className="ba-empty">
              <strong>No features yet.</strong>
              <p>Start a feature from the workspace and it will appear here.</p>
            </div>
          ) : (
            sorted.map((request) => {
              const decision = request.productDecision;
              const score = scoreOf(decision);
              const deps = parseDeps(decision?.dependencies);
              const decisionValue = decision?.decision ?? "REVIEW";
              return (
                <article key={request.id} className="ba-feature-row">
                  <div className="ba-feature-main">
                    <div className="ba-feature-top">
                      <span className={`badge${decisionValue === "NOW" ? " ok" : decisionValue === "NO" ? " bug" : ""}`}>
                        {decisionValue === "REVIEW" ? "Needs review" : decisionValue}
                      </span>
                      <span className="badge">{statusLabel(request.status)}</span>
                      {score !== null && <span className="badge status">Score {score}</span>}
                      <span className="small muted">{request._count.featureChanges} outputs</span>
                    </div>
                    <Link href={`/requests/${request.id}`} className="ba-feature-title">
                      {request.title}
                    </Link>
                    <p className="small muted ba-feature-desc">
                      {request.description.replace(/\s+/g, " ").trim()}
                    </p>
                    {decision?.rationale && (
                      <p className="small ba-feature-rationale">
                        <strong>Why:</strong> {decision.rationale}
                        {decision.validatedAt && (
                          <span className="muted">
                            {" "}· validated {decision.validatedAt.toISOString().slice(0, 10)}
                          </span>
                        )}
                      </p>
                    )}
                    {deps.length > 0 && (
                      <p className="small muted" style={{ margin: "4px 0 0" }}>
                        Dependencies: {deps.join(" · ")}
                      </p>
                    )}
                  </div>

                  <div className="ba-feature-actions">
                    <Link href={`/requests/${request.id}`} className="btn secondary small">
                      Open feature
                    </Link>
                    {canManage && (
                      <details className="ba-priority-edit">
                        <summary className="btn small">Set priority</summary>
                        <form action={savePrioritisationAction} className="ba-priority-form">
                          <input type="hidden" name="requestId" value={request.id} />
                          <label>
                            Decision
                            <select name="decision" defaultValue={decisionValue}>
                              <option value="REVIEW">Review</option>
                              <option value="NOW">NOW — build next</option>
                              <option value="NEXT">NEXT — plan soon</option>
                              <option value="LATER">LATER — park</option>
                              <option value="NO">NO — do not do</option>
                            </select>
                          </label>
                          <div className="ba-grid-4">
                            <label>Value<input type="number" name="value" min={1} max={5} defaultValue={decision?.value ?? 3} /></label>
                            <label>Risk<input type="number" name="risk" min={1} max={5} defaultValue={decision?.risk ?? 3} /></label>
                            <label>Confidence<input type="number" name="confidence" min={1} max={5} defaultValue={decision?.confidence ?? 3} /></label>
                          </div>
                          <label>
                            Rationale / trade-offs
                            <textarea name="rationale" rows={2} defaultValue={decision?.rationale ?? ""} placeholder="Why this decision, what is being traded off." />
                          </label>
                          <label>
                            Dependencies (one per line)
                            <textarea name="dependencies" rows={2} defaultValue={deps.join("\n")} />
                          </label>
                          <div className="row" style={{ gap: 8 }}>
                            <button className="btn small" type="submit">Save decision</button>
                          </div>
                        </form>
                      </details>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
