import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewRequestChat } from "@/components/NewRequestChat";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { features } from "@/lib/env";
import { retryProposal } from "@/app/actions/requests";
import { startProposal } from "@/lib/proposal";
import { listWorkspaceOutputs, syncComplete } from "@/lib/sync";
import {
  FEATURE_CHANGE_KINDS,
  featureChangeKindLabel,
} from "@/lib/feature-changes";

export const dynamic = "force-dynamic";

function stageCopy(status: string): string {
  switch (status) {
    case "DISCOVERY":
    case "INTAKE":
    case "QUESTIONS":
    case "UX_CHECK":
      return "Reading the request and checking the UI";
    case "BRD_DRAFTING":
      return "Drafting the requirements";
    case "AWAITING_APPROVAL":
      return "Planning the change";
    case "PLANNING":
      return "Planning the code and design changes";
    case "TEAM_PLANNING":
      return "Generating proposed code, design, UML, story, test and release changes";
    case "AWAITING_TEAM_VALIDATION":
      return "Finalising the proposed changes";
    default:
      return "Generating proposed changes";
  }
}

const CHANGE_DESCRIPTIONS: Record<string, string> = {
  code: "Files to update and what changes in each",
  design: "Screens and design-system impact",
  demo: "Clickable speculative demo of the change",
  uml: "New and affected diagrams",
  stories: "User stories and acceptance criteria",
  tests: "Scenarios and regression checks",
  release: "What changes for users",
  bugs: "Risks and related baseline issues",
};

export default async function RequestDetail(
  props: { params: Promise<{ id: string }> }
) {
  const params = await props.params;
  const user = await requireUser();

  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    select: {
      id: true,
      title: true,
      status: true,
      featureChanges: {
        select: {
          kind: true,
          summary: true,
          version: true,
          generatedAt: true,
        },
      },
      events: {
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { stage: true, message: true, level: true, createdAt: true },
      },
      _count: { select: { stories: true, diagrams: true } },
    },
  });
  if (!request) redirect("/dashboard");

  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { githubConnected: true, githubDefaultRepo: true },
  });
  const repoReady = Boolean(company?.githubConnected && company.githubDefaultRepo);
  const syncReady = repoReady ? syncComplete(await listWorkspaceOutputs(user.companyId)) : false;

  const displayKinds = FEATURE_CHANGE_KINDS.filter((kind) => kind !== "demo");
  const byKind = new Map(request.featureChanges.map((change) => [change.kind, change]));
  const missing = displayKinds.filter((kind) => !byKind.has(kind));
  const failed = request.status === "FAILED";
  const canRun = can.runPipeline(user.role);

  // Legacy requests created before the auto-proposal flow can still be sitting
  // in Discovery. Kick off their proposal run on first view.
  const kickoffStatuses = [
    "INTAKE",
    "DISCOVERY",
    "QUESTIONS",
    "UX_CHECK",
    "BRD_DRAFTING",
    "AWAITING_APPROVAL",
    "PLANNING",
    "TEAM_PLANNING",
  ];
  const shouldKickoff =
    repoReady && syncReady && missing.length > 0 && kickoffStatuses.includes(request.status);
  if (shouldKickoff) {
    await startProposal(request.id).catch(() => null);
  }
  const generating =
    repoReady &&
    syncReady &&
    missing.length > 0 &&
    !failed &&
    kickoffStatuses.includes(request.status);
  const activeGenJobs = await db.job.findMany({
    where: { requestId: request.id, kind: "generate_kind", status: { in: ["queued", "running"] } },
    select: { payload: true },
  });
  const activeKinds = new Set<string>();
  for (const job of activeGenJobs) {
    try {
      const parsed = JSON.parse(job.payload ?? "{}") as { kind?: string };
      if (parsed.kind) activeKinds.add(parsed.kind);
    } catch {
      /* ignore malformed payload */
    }
  }
  const errorEvent = request.events.find((event) => event.level === "error") ?? null;
  const latestEvent =
    request.events.find((event) => event.level !== "error") ?? request.events[0] ?? null;
  const status = request.status;
  const stageIndex =
    status === "DISCOVERY" || status === "INTAKE" || status === "QUESTIONS" || status === "UX_CHECK" || status === "BRD_DRAFTING"
      ? 0
      : status === "AWAITING_APPROVAL" || status === "PLANNING"
        ? 1
        : request._count.stories > 0 || request._count.diagrams > 0
          ? 2
          : 1;
  const pipelineStages = [
    {
      key: "understand",
      label: "Understanding the request",
      detail: "UX check and requirements brief",
      state: stageIndex > 0 ? "done" : stageIndex === 0 ? "active" : "pending",
    },
    {
      key: "plan",
      label: "Planning the change",
      detail: "Implementation plan and affected files",
      state: stageIndex > 1 ? "done" : stageIndex === 1 ? "active" : "pending",
    },
    {
      key: "design-docs",
      label: "Writing stories, tests and diagrams",
      detail: `${request._count.stories} stor${request._count.stories === 1 ? "y" : "ies"} · ${request._count.diagrams} diagram${request._count.diagrams === 1 ? "" : "s"}`,
      state:
        stageIndex > 2
          ? "done"
          : stageIndex === 2
            ? "active"
            : "pending",
    },
    {
      key: "changes",
      label: "Generating proposed changes",
      detail: `${displayKinds.length - missing.length} of ${displayKinds.length} changes ready`,
      state:
        missing.length === 0
          ? "done"
          : stageIndex >= 2
            ? "active"
            : "pending",
    },
  ] as const;
  const doneStages = pipelineStages.filter((stage) => stage.state === "done").length;
  const changeFraction = (displayKinds.length - missing.length) / Math.max(1, displayKinds.length);
  const progressPercent = Math.min(
    99,
    Math.round(
      (doneStages / pipelineStages.length) * 80 +
        (missing.length === 0 ? 20 : changeFraction * 20)
    )
  );

  return (
    <div className="ws-chat">
      {repoReady && syncReady && (generating || shouldKickoff || activeKinds.size > 0) && (
        <AutoRefresh />
      )}
      <WorkspaceSidebar activeId={request.id} />
      <main className="ws-chat-main">
        <div className="ws-chat-head">
          <p className="eyebrow" style={{ margin: 0 }}>Feature</p>
          <h1 className="ws-chat-title">{request.title}</h1>
        </div>

        {!repoReady ? (
          <div className="notice ws-chat-lock">
            <strong>Connect GitHub and select a repository in the Workspace first.</strong>
            <div style={{ marginTop: 12 }}>
              <Link href="/dashboard" className="btn small">
                Open Workspace
              </Link>
            </div>
          </div>
        ) : !syncReady ? (
          <div className="notice ws-chat-lock">
            <strong>Sync the workspace first.</strong>
            <div style={{ marginTop: 12 }}>
              <Link href="/dashboard" className="btn small">
                Open Workspace
              </Link>
            </div>
          </div>
        ) : (
        <>
        {generating && (
          <section className="panel ws-generating" aria-live="polite">
            <div className="panel-body">
              <div className="row" style={{ gap: 12, alignItems: "center" }}>
                <span className="ws-spinner" aria-hidden />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontWeight: 600 }}>Generating proposed changes…</strong>
                  <p className="small muted" style={{ margin: "2px 0 0" }}>
                    {stageCopy(request.status)}
                    {latestEvent?.message ? ` · ${latestEvent.message}` : ""}
                  </p>
                </div>
                <span className="small muted">{progressPercent}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="ws-progress-track"
              >
                <span style={{ width: `${progressPercent}%` }} />
              </div>
              <ol className="ws-stage-list">
                {pipelineStages.map((stage) => (
                  <li key={stage.key} className={`ws-stage-item ${stage.state}`}>
                    <span className="ws-stage-dot" aria-hidden />
                    <span className="ws-stage-copy">
                      <strong>{stage.label}</strong>
                      <small>{stage.detail}</small>
                    </span>
                    <span className="ws-stage-state">
                      {stage.state === "done" ? "Done" : stage.state === "active" ? "In progress" : "Pending"}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        )}

        {failed && missing.length > 0 && (
          <section className="panel">
            <div className="panel-body stack" style={{ gap: 10 }}>
              <strong>Proposed changes could not be generated.</strong>
              {errorEvent && (
                <p className="small error-text" style={{ margin: 0 }}>
                  {errorEvent.message}
                </p>
              )}
              {canRun && (
                <form action={retryProposal}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button className="btn small" type="submit">
                    Retry generation
                  </button>
                </form>
              )}
            </div>
          </section>
        )}

        <ul className="knowledge-list ws-change-list">
          {displayKinds.map((kind) => {
            const change = byKind.get(kind);
            return (
              <li key={kind}>
                <div className="ws-change-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ fontWeight: 550 }}>
                      {featureChangeKindLabel(kind)}
                    </strong>
                    <p className="small muted" style={{ margin: "2px 0 0" }}>
                      {change?.summary || CHANGE_DESCRIPTIONS[kind]}
                    </p>
                  </div>
                  <div className="ws-change-actions">
                    {change ? (
                      <>
                        <span className="small muted">v{change.version}</span>
                        <Link
                          href={`/requests/${request.id}/changes/${kind}`}
                          className="btn small"
                        >
                          View change
                        </Link>
                      </>
                    ) : failed ? (
                      <span className="small muted">Not generated</span>
                    ) : activeKinds.has(kind) || generating ? (
                      <span className="small muted">Generating…</span>
                    ) : canRun ? (
                      <form action="/api/requests/generate" method="post">
                        <input type="hidden" name="requestId" value={request.id} />
                        <input type="hidden" name="kind" value={kind} />
                        <button className="btn secondary small" type="submit">
                          Generate
                        </button>
                      </form>
                    ) : (
                      <span className="small muted">Not generated</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        </>
        )}

        <div style={{ marginTop: 16 }}>
          <NewRequestChat
            compact
            defaultRepo={company?.githubDefaultRepo ?? null}
            deepgramEnabled={features.deepgram}
          />
        </div>
      </main>
    </div>
  );
}
