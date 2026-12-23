import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewRequestChat } from "@/components/NewRequestChat";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { features } from "@/lib/env";
import { enqueueGenerateKind } from "@/lib/queue";
import { decideBrd, decideProposal, retryProposal } from "@/app/actions/requests";
import { deleteFeatureEnvironment, retryFeatureEnvironment } from "@/app/actions/preview-environments";
import { startProposal } from "@/lib/proposal";
import { listWorkspaceOutputs, syncComplete } from "@/lib/sync";
import {
  FEATURE_CHANGE_KINDS,
  featureChangeKindLabel,
} from "@/lib/feature-changes";

export const dynamic = "force-dynamic";

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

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
      brd: {
        select: {
          model: true,
          narrative: true,
          gherkin: true,
          acceptanceCriteria: true,
        },
      },
      featureChanges: {
        select: {
          kind: true,
          summary: true,
          version: true,
          generatedAt: true,
          model: true,
          dataJson: true,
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
  const [featureEnvironment, latestFeatureEnvironment, baselineEnvironment] = await Promise.all([
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, requestId: request.id, kind: "feature", status: "ready" },
      orderBy: { createdAt: "desc" },
    }),
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, requestId: request.id, kind: "feature", status: { not: "deleted" } },
      orderBy: { createdAt: "desc" },
    }),
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, kind: "baseline", status: "ready" },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const displayKinds = FEATURE_CHANGE_KINDS.filter((kind) => kind !== "demo");
  const byKind = new Map(request.featureChanges.map((change) => [change.kind, change]));
  const missing = displayKinds.filter((kind) => !byKind.has(kind));
  const failed = request.status === "FAILED";
  const canRun = can.runPipeline(user.role);

  // Only fresh intake/Discovery requests auto-start a proposal. Requests that
  // already have a brief and are waiting for human approval (or are mid-flight)
  // must never be auto-accepted just because someone opened the page.
  const kickoffStatuses = ["INTAKE", "DISCOVERY", "QUESTIONS"];
  const shouldKickoff =
    repoReady &&
    syncReady &&
    !request.brd &&
    missing.length > 0 &&
    kickoffStatuses.includes(request.status);
  if (shouldKickoff) {
    await startProposal(request.id).catch(() => null);
  }
  const activeProposalJob = await db.job
    .findFirst({
      where: {
        requestId: request.id,
        kind: { in: ["proposal", "after_approval", "to_approval"] },
        status: { in: ["queued", "running"] },
      },
      select: { id: true },
    })
    .catch(() => null);
  const generating =
    repoReady &&
    syncReady &&
    missing.length > 0 &&
    !failed &&
    (Boolean(activeProposalJob) ||
      ((request.status === "PLANNING" || request.status === "TEAM_PLANNING") && !request.brd) ||
      (!request.brd && kickoffStatuses.includes(request.status)));
  const fallbackMode =
    request.brd?.model === "template-fallback" ||
    request.featureChanges.some((change) => {
      if (change.model === "fallback") return true;
      try {
        return JSON.parse(change.dataJson || "{}").fallback === true;
      } catch {
        return false;
      }
    });
  const awaitingBrdApproval = request.status === "AWAITING_APPROVAL" && Boolean(request.brd);
  const canDecideProposal =
    canRun && request.status === "AWAITING_TEAM_VALIDATION" && missing.length === 0;
  const briefCriteria = parseJsonArray(request.brd?.acceptanceCriteria);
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
  // Legacy/partial requests self-heal: any missing output is queued
  // automatically so the client only ever sees View buttons or Generating.
  if (
    repoReady &&
    syncReady &&
    !failed &&
    request.status === "AWAITING_TEAM_VALIDATION" &&
    missing.length > 0
  ) {
    for (const kind of missing) {
      if (activeKinds.has(kind)) continue;
      await enqueueGenerateKind(kind, request.id).catch(() => null);
      activeKinds.add(kind);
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
    <div className="ws-shell">
      <WorkspaceHeader activeId={request.id} />
      <div className="ws-chat">
      {repoReady && syncReady && (generating || shouldKickoff || activeKinds.size > 0 || missing.length > 0 || latestFeatureEnvironment?.status === "provisioning") && (
        <AutoRefresh />
      )}
      <WorkspaceSidebar activeId={request.id} />
      <main className="ws-chat-main">
        <div className="ws-chat-head">
          <p className="eyebrow" style={{ margin: 0 }}>Feature</p>
          <h1 className="ws-chat-title">{request.title}</h1>
        </div>

        {(featureEnvironment?.url || baselineEnvironment?.url || latestFeatureEnvironment) && repoReady && syncReady && (
          <div className="notice" style={{ marginBottom: 14 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <strong>Live environments</strong>
              {baselineEnvironment?.url && (
                <a href={baselineEnvironment.url} target="_blank" rel="noreferrer" className="btn secondary small">
                  Open live baseline demo ↗
                </a>
              )}
              {featureEnvironment?.url && (
                <a href={featureEnvironment.url} target="_blank" rel="noreferrer" className="btn small">
                  Open live feature demo ↗
                </a>
              )}
              {latestFeatureEnvironment && latestFeatureEnvironment.status !== "ready" && (
                <span className="small muted">
                  Feature version: {latestFeatureEnvironment.status === "provisioning" ? "building…" : latestFeatureEnvironment.status}
                  {latestFeatureEnvironment.error ? ` — ${latestFeatureEnvironment.error}` : ""}
                </span>
              )}
              {latestFeatureEnvironment && latestFeatureEnvironment.status !== "provisioning" && (
                <>
                  <form action={retryFeatureEnvironment}>
                    <input type="hidden" name="requestId" value={request.id} />
                    <button className="btn secondary small" type="submit">
                      {latestFeatureEnvironment.status === "ready" ? "Rebuild feature version" : "Retry feature version"}
                    </button>
                  </form>
                  <form action={deleteFeatureEnvironment}>
                    <input type="hidden" name="requestId" value={request.id} />
                    <input type="hidden" name="next" value={`/requests/${request.id}`} />
                    <button className="btn secondary small" type="submit">
                      Delete feature version
                    </button>
                  </form>
                </>
              )}
              <Link href="/design" className="small muted">
                All versions in Design →
              </Link>
            </div>
          </div>
        )}

        {(request.status === "READY_FOR_DEV" || request.status === "REJECTED") && (
          <div className="notice" style={{ marginBottom: 14 }}>
            {request.status === "READY_FOR_DEV"
              ? "Approved by a BA — ready for development. MyLittleBA has not written code, pushed a branch or opened a pull request."
              : "Rejected by a BA. The proposed changes are kept for reference and no work will proceed."}
          </div>
        )}

        {fallbackMode && repoReady && syncReady && (
          <div className="notice" role="status" style={{ marginBottom: 14 }}>
            <strong>Draft — deterministic fallback.</strong> No AI provider is configured (or the model failed), so
            these outputs are derived from the request text and baseline without model review. Treat them as a
            starting point and verify every statement before sharing or approving.
          </div>
        )}

        {awaitingBrdApproval && request.brd && (
          <section className="panel" style={{ marginBottom: 14 }}>
            <div className="panel-head">
              <h2>Brief awaiting approval</h2>
            </div>
            <div className="panel-body stack" style={{ gap: 10 }}>
              <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                {request.brd.narrative}
              </p>
              {briefCriteria.length > 0 && (
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {briefCriteria.map((criterion, index) => (
                    <li key={index}>{criterion}</li>
                  ))}
                </ul>
              )}
              {canRun && (
                <form action={decideBrd} className="stack" style={{ gap: 8 }}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <textarea
                    name="note"
                    rows={2}
                    placeholder="Optional note for the approval record"
                    className="form-input"
                    aria-label="Approval note"
                  />
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <button className="btn small" type="submit" name="decision" value="ACCEPTED">
                      Approve brief
                    </button>
                    <button className="btn secondary small" type="submit" name="decision" value="REJECTED">
                      Reject brief
                    </button>
                  </div>
                </form>
              )}
            </div>
          </section>
        )}

        {canDecideProposal && (
          <section className="panel" style={{ marginBottom: 14 }}>
            <div className="panel-head">
              <h2>BA sign-off</h2>
            </div>
            <div className="panel-body stack" style={{ gap: 8 }}>
              <p className="small muted" style={{ margin: 0 }}>
                Review every proposed change before deciding. Approving marks this request ready for development;
                it does not write code or open a pull request.
              </p>
              <form action={decideProposal} className="stack" style={{ gap: 8 }}>
                <input type="hidden" name="requestId" value={request.id} />
                <textarea
                  name="note"
                  rows={2}
                  placeholder="Optional sign-off note or reason for rejection"
                  className="form-input"
                  aria-label="Sign-off note"
                />
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <button className="btn small" type="submit" name="decision" value="ACCEPTED">
                    Approve — ready for dev
                  </button>
                  <button className="btn secondary small" type="submit" name="decision" value="REJECTED">
                    Reject proposed changes
                  </button>
                </div>
              </form>
            </div>
          </section>
        )}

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
                    ) : failed || awaitingBrdApproval ? (
                      <span className="small muted">Not generated</span>
                    ) : generating ? (
                      <span className="small muted">Generating…</span>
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
    </div>
  );
}
