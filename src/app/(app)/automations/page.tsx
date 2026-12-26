import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";

export const dynamic = "force-dynamic";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function statusTone(status: string): string {
  if (status === "approved") return "ok";
  if (status === "error" || status === "rejected") return "bug";
  return "";
}

export default async function AutomationsPage(props: {
  searchParams?: Promise<{ error?: string }>;
}) {
  const params = await props.searchParams;
  const user = await requireUser();
  const rows = await db.processBlueprint.findMany({
    where: { companyId: user.companyId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      requestId: true,
      lineageId: true,
      title: true,
      processName: true,
      status: true,
      version: true,
      summary: true,
      blueprintJson: true,
      model: true,
      createdAt: true,
      request: { select: { id: true, title: true } },
    },
  });
  const latestByLineage = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = row.lineageId || row.id;
    if (!latestByLineage.has(key)) latestByLineage.set(key, row);
  }
  const latest = [...latestByLineage.values()];
  const canRun = can.runPipeline(user.role);

  return (
    <div className="ws-shell">
      <WorkspaceHeader compact />
      <div className="page">
        <header className="page-head">
          <div>
            <p className="eyebrow">Process-to-Agent Architect</p>
            <h1>Automations</h1>
            <p className="small muted" style={{ margin: "8px 0 0", maxWidth: 760 }}>
              Turn a capture bundle — event traces, screen recordings, SOPs, interviews and sample cases — into
              a reviewable process graph, an agent blueprint, blocking questions and a monitor/repair plan.
              Nothing is deployed or approved automatically.
            </p>
          </div>
          {canRun && (
            <Link href="/automations/new" className="btn small">New blueprint</Link>
          )}
        </header>

        {params?.error === "forbidden" && (
          <div className="notice" style={{ marginBottom: 14 }}>
            Your role cannot create automation blueprints.
          </div>
        )}

        {latest.length === 0 ? (
          <div className="ba-empty">
            <strong>No process blueprints yet.</strong>
            <p>
              Start with a real capture bundle. The architect reconstructs the work, links every step to evidence
              and designs only the smallest safe v1 agent — for your approval.
            </p>
            {canRun && (
              <div style={{ marginTop: 12 }}>
                <Link href="/automations/new" className="btn small">Create the first blueprint</Link>
              </div>
            )}
          </div>
        ) : (
          <div className="ba-feature-list pa-blueprint-list">
            {latest.map((row) => {
              const blueprint = parseJson<Record<string, unknown>>(row.blueprintJson, {});
              const process = (blueprint.process ?? {}) as Record<string, unknown>;
              const steps = Array.isArray(process.steps) ? process.steps.length : 0;
              const questions = Array.isArray(blueprint.open_questions) ? blueprint.open_questions.length : 0;
              const blocking = Array.isArray(blueprint.open_questions)
                ? (blueprint.open_questions as Array<{ blocking?: boolean }>).filter((q) => q.blocking).length
                : 0;
              const confidence = typeof blueprint.confidence === "number" ? Math.round(blueprint.confidence * 100) : null;
              return (
                <article key={row.id} className="ba-feature-row">
                  <div className="ba-feature-main">
                    <div className="ba-feature-top">
                      <span className={`badge${statusTone(row.status) === "ok" ? " ok" : statusTone(row.status) === "bug" ? " bug" : ""}`}>
                        {row.status === "ready"
                          ? "Ready for BA review"
                          : row.status === "approved"
                            ? "Approved by BA"
                            : row.status === "rejected"
                              ? "Rejected by BA"
                              : row.status === "error"
                                ? "Failed"
                                : row.status === "generating"
                                  ? "Generating…"
                                  : row.status === "draft"
                                    ? "Generation interrupted"
                                    : row.status}
                      </span>
                      <span className="badge">v{row.version}</span>
                      {confidence !== null && <span className="badge status">Confidence {confidence}%</span>}
                      {row.requestId && <span className="badge">Linked feature</span>}
                    </div>
                    <Link href={`/automations/${row.id}`} className="ba-feature-title">
                      {row.title}
                    </Link>
                    <p className="small muted ba-feature-desc">
                      {row.summary || "No summary yet."}
                      {row.status !== "ready" &&
                      row.status !== "approved" &&
                      row.status !== "rejected" &&
                      steps > 0
                        ? ` · ${steps} process steps`
                        : ""}
                      {row.status !== "ready" &&
                      row.status !== "approved" &&
                      row.status !== "rejected" &&
                      questions > 0
                        ? ` · ${questions} questions (${blocking} blocking)`
                        : ""}
                    </p>
                    {row.request && (
                      <p className="small muted" style={{ margin: "4px 0 0" }}>
                        Feature: {row.request.title}
                      </p>
                    )}
                  </div>
                  <div className="ba-feature-actions">
                    <Link href={`/automations/${row.id}`} className="btn secondary small">Open blueprint</Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
