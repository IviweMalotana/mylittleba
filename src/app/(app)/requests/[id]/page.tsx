import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RequestOutputsDialog, type RequestOutputItem } from "@/components/RequestOutputsDialog";
import {
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  uatSummary,
} from "@/lib/artefacts";
import { BA_PLAN_KIND, parseBaWorkspace } from "@/lib/ba-workspace";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { DiscoveryPanel } from "@/components/DiscoveryPanel";
import { OUTPUT_GROUP_ORDER, OUTPUT_GROUPS, outputGroupForKind } from "@/lib/output-groups";
import { enqueueGenerateKind } from "@/lib/queue";
import { decideBrd, retryProposal } from "@/app/actions/requests";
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
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{ reviseError?: string }>;
  }
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const user = await requireUser();

  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    select: {
      id: true,
      title: true,
      description: true,
      repoFullName: true,
      status: true,
      discoveryState: true,
      discoveryBrief: true,
      discoveryTurns: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          role: true,
          content: true,
          source: true,
          reason: true,
          options: true,
          recommendation: true,
          stakeholder: true,
          suggestedStakeholders: true,
          createdAt: true,
        },
      },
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
      artefacts: {
        select: { kind: true, payload: true, model: true, status: true, updatedAt: true },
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
    select: { githubConnected: true, githubDefaultRepo: true, appBaseUrl: true },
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
  const baselineUrl = baselineEnvironment?.url || company?.appBaseUrl?.trim() || null;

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
    request.discoveryState === "confirmed" &&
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
    request.discoveryState === "confirmed" &&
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

  const reviseError = searchParams?.reviseError ?? null;
  const requestQuery =
    request.description.replace(/\s+/g, " ").trim() || request.title;
  const discoveryOpen = request.discoveryState !== "confirmed";
  const discoveryTurns = request.discoveryTurns.map((turn) => {
    const parseList = (raw: string) => {
      try {
        const parsed = JSON.parse(raw || "[]");
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    };
    return {
      id: turn.id,
      role: turn.role,
      content: turn.content,
      source: turn.source,
      at: turn.createdAt.toISOString(),
      reason: turn.reason,
      options: parseList(turn.options),
      recommendation: turn.recommendation,
      stakeholder: turn.stakeholder,
      suggestedStakeholders: parseList(turn.suggestedStakeholders),
    };
  });
  const inProgress =
    !discoveryOpen &&
    (generating ||
      activeKinds.size > 0 ||
      (missing.length > 0 && !failed && !awaitingBrdApproval));

  const outputItems: RequestOutputItem[] = [
                  ...displayKinds.map((kind) => {
                    const change = byKind.get(kind);
                    let hasChanges = Boolean(change);
                    let emptyMessage = activeKinds.has(kind) ? "Generating..." : "No changes";
                    if (change) {
                      if (change.summary === "Could not generate") {
                        hasChanges = false;
                        emptyMessage = "No changes for this request";
                      } else if (kind === "uml") {
                        try {
                          const data = JSON.parse(change.dataJson || "{}") as { pairs?: unknown };
                          if (!Array.isArray(data.pairs) || data.pairs.length === 0) {
                            hasChanges = false;
                            emptyMessage = "No UML changes for this request";
                          }
                        } catch {
                          hasChanges = false;
                          emptyMessage = "No UML changes for this request";
                        }
                      }
                    }
                    return {
                      kind,
                      label: featureChangeKindLabel(kind),
                      summary: change?.summary || CHANGE_DESCRIPTIONS[kind] || "",
                      version: change?.version ?? null,
                      href: `/requests/${request.id}/changes/${kind}`,
                      hasChanges,
                      emptyMessage,
                    };
                  }),
                  ...(() => {
                    const artefactByKind = new Map(request.artefacts.map((a) => [a.kind, a]));
                    const businessCase = parseBusinessCase(artefactByKind.get("business-case")?.payload);
                    const uatPack = parseUatPack(artefactByKind.get("uat-pack")?.payload);
                    const uat = uatSummary(uatPack);
                    const changePack = parseChangePack(artefactByKind.get("change-pack")?.payload);
                    const baPlan = parseBaWorkspace(artefactByKind.get(BA_PLAN_KIND)?.payload);
                    const cleared = baPlan?.compliance.filter((item) => item.status === "cleared").length ?? 0;
                    const items: RequestOutputItem[] = [
                      {
                        kind: "ba-business-case",
                        label: "Business case",
                        summary: businessCase
                          ? `${businessCase.options.length} option${businessCase.options.length === 1 ? "" : "s"} · recommendation ready`
                          : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/business-case`,
                        hasChanges: true,
                      },
                      {
                        kind: "ba-measurement",
                        label: "Measurement plan",
                        summary: baPlan
                          ? `${baPlan.measurement.length} success measure${baPlan.measurement.length === 1 ? "" : "s"} · baseline, target and owner`
                          : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/measurement`,
                        hasChanges: true,
                      },
                      {
                        kind: "ba-compliance",
                        label: "Compliance & risk",
                        summary: baPlan
                          ? `${baPlan.compliance.length} checks · ${cleared} cleared`
                          : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/compliance`,
                        hasChanges: true,
                      },
                      {
                        kind: "ba-adoption",
                        label: "Change & adoption",
                        summary:
                          changePack || baPlan
                            ? [
                                changePack ? "Guide, training, comms, FAQ" : "",
                                baPlan ? `${baPlan.adoption.length} audience${baPlan.adoption.length === 1 ? "" : "s"}` : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")
                            : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/adoption`,
                        hasChanges: true,
                      },
                      {
                        kind: "ba-systems",
                        label: "Systems & process",
                        summary: baPlan
                          ? `${baPlan.systems.length} system${baPlan.systems.length === 1 ? "" : "s"} · data, owners and failure impact`
                          : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/systems`,
                        hasChanges: true,
                      },
                      {
                        kind: "ba-uat",
                        label: "UAT pack",
                        summary: uatPack
                          ? `${uat.total} scenario${uat.total === 1 ? "" : "s"} · ${uat.passed} passed · ${uat.failed} failed`
                          : "Not generated yet — open to create",
                        version: null,
                        href: `/requests/${request.id}/ba/uat`,
                        hasChanges: true,
                      },
                    ];
                    return items;
                  })(),
                ];
  const [latestBuild, latestQaRun] = await Promise.all([
    db.demoBuild
      .findFirst({
        where: { requestId: request.id, companyId: user.companyId },
        orderBy: { createdAt: "desc" },
        select: {
          status: true,
          prNumber: true,
          prUrl: true,
          previewUrl: true,
          summary: true,
          error: true,
        },
      })
      .catch(() => null),
    db.featureQaRun
      .findFirst({
        where: { requestId: request.id, companyId: user.companyId, target: "implementation" },
        orderBy: { createdAt: "desc" },
        select: { status: true, summary: true },
      })
      .catch(() => null),
  ]);

  const outputsLockedReason =
    discoveryOpen
      ? "Complete and confirm the discovery brief first, then MyLittleBA will generate the change pack and BA outputs."
      : missing.length > 0
        ? failed
          ? "Generation failed. Retry from the request page and outputs will appear here when ready."
          : "Outputs are still generating. Open Outputs again once generation finishes."
        : undefined;

  const featureTitle =
    request.title.length > 96
      ? `${request.title.slice(0, 94).trimEnd()}…`
      : request.title;
  const featureState = discoveryOpen
    ? "Discovery"
    : failed
      ? "Failed"
      : missing.length === 0
        ? "Outputs ready"
        : inProgress
          ? "Generating"
          : "In progress";
  const outputByKind = (kind: string) => outputItems.find((item) => item.kind === kind);

  return (
    <div className="ws-shell">
      <WorkspaceHeader activeId={request.id} compact />
      <div className="ws-feature-page">
        <div className="row" style={{ marginBottom: 8 }}>
          <Link href="/dashboard" className="small muted">
            ← Workspace
          </Link>
        </div>

        <header className="ws-feature-head">
          <div className="ws-feature-head-main">
            <div className="ws-feature-topline">
              <span className={`badge${!discoveryOpen && missing.length === 0 && !failed ? " ok" : failed ? " bug" : ""}`}>
                {featureState}
              </span>
              {latestBuild?.prNumber && <span className="badge">PR #{latestBuild.prNumber}</span>}
              {latestQaRun?.status && <span className="badge">UX tests: {latestQaRun.status}</span>}
            </div>
            <h1 className="ws-feature-title">{featureTitle}</h1>
          </div>
          <div className="ws-feature-actions">
            <RequestOutputsDialog
              requestId={request.id}
              requestTitle={requestQuery}
              outputs={outputItems}
              featureUrl={featureEnvironment?.url ?? null}
              baselineUrl={baselineUrl}
              featureStatus={latestFeatureEnvironment?.status ?? null}
              canDecide={canDecideProposal}
              canRevise={canRun}
              initialError={reviseError}
              lockedReason={outputsLockedReason}
            />
          </div>
        </header>

        <nav className="ba-nav ws-feature-nav" aria-label="Feature sections">
          <a href="#conversation">Conversation</a>
          <a href="#outputs">Outputs</a>
          <a href="#build">Build &amp; verify</a>
          <a href="#launch">Launch readiness</a>
        </nav>

        {repoReady && syncReady && (inProgress || latestFeatureEnvironment?.status === "provisioning") && (
          <AutoRefresh />
        )}

        {/* Conversation */}
        <section className="panel ws-feature-section" id="conversation">
          <div className="panel-head">
            <div>
              <h2>Conversation</h2>
              <p>The original request, discovery answers and current generation status.</p>
            </div>
          </div>
          <div className="panel-body stack">
            {!repoReady ? (
              <div className="notice ws-chat-lock">
                <strong>Connect GitHub and select a repository in the Workspace first.</strong>
                <div style={{ marginTop: 12 }}>
                  <Link href="/dashboard" className="btn small">Open Workspace</Link>
                </div>
              </div>
            ) : !syncReady ? (
              <div className="notice ws-chat-lock">
                <strong>Sync the workspace first.</strong>
                <div style={{ marginTop: 12 }}>
                  <Link href="/dashboard" className="btn small">Open Workspace</Link>
                </div>
              </div>
            ) : discoveryOpen ? (
              <DiscoveryPanel
                requestId={request.id}
                requestText={requestQuery}
                state={request.discoveryState}
                brief={request.discoveryBrief}
                turns={discoveryTurns}
              />
            ) : (
              <>
                <div className="disc-turn disc-turn-user disc-turn-first">
                  <div className="disc-turn-label">Original request</div>
                  <div className="disc-bubble disc-bubble-request">{requestQuery}</div>
                </div>
                {request.discoveryBrief.trim() && (
                  <details className="ws-feature-brief">
                    <summary>Confirmed discovery brief</summary>
                    <p>{request.discoveryBrief}</p>
                  </details>
                )}
                {(request.status === "READY_FOR_DEV" || request.status === "REJECTED") && (
                  <div className="notice">
                    {request.status === "READY_FOR_DEV"
                      ? "Approved by a BA — ready for development."
                      : "Rejected by a BA. The proposed changes are kept for reference and no work will proceed."}
                  </div>
                )}
                {failed && missing.length > 0 ? (
                  <div className="notice">
                    <strong>Proposed changes could not be generated.</strong>
                    {errorEvent && (
                      <p className="small error-text" style={{ margin: "6px 0 0" }}>{errorEvent.message}</p>
                    )}
                    {canRun && (
                      <form action={retryProposal} style={{ marginTop: 10 }}>
                        <input type="hidden" name="requestId" value={request.id} />
                        <button className="btn small" type="submit">Retry generation</button>
                      </form>
                    )}
                  </div>
                ) : inProgress ? (
                  <div className="ws-generating" aria-live="polite">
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
                      <div role="progressbar" aria-valuenow={progressPercent} aria-valuemin={0} aria-valuemax={100} className="ws-progress-track">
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
                  </div>
                ) : awaitingBrdApproval && request.brd ? (
                  <div className="notice">
                    <strong>Brief awaiting approval</strong>
                    <p className="small" style={{ margin: "6px 0", whiteSpace: "pre-wrap" }}>{request.brd.narrative}</p>
                    {canRun && (
                      <form action={decideBrd} className="stack" style={{ gap: 8 }}>
                        <input type="hidden" name="requestId" value={request.id} />
                        <textarea name="note" rows={2} placeholder="Optional note for the approval record" className="form-input" aria-label="Approval note" />
                        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                          <button className="btn small" type="submit" name="decision" value="ACCEPTED">Approve brief</button>
                          <button className="btn secondary small" type="submit" name="decision" value="REJECTED">Reject brief</button>
                        </div>
                      </form>
                    )}
                  </div>
                ) : missing.length === 0 ? (
                  <>
                    {fallbackMode && (
                      <div className="notice" role="status">
                        <strong>Draft — deterministic fallback.</strong> Some outputs were derived without model review. Verify each statement before sharing or implementing.
                      </div>
                    )}
                    {reviseError && <div className="notice" role="alert">{reviseError}</div>}
                    <div className="notice">
                      <strong>Brief confirmed and change pack generated.</strong> Review the grouped outputs below, or use the Outputs button.
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </section>

        {/* Outputs */}
        <section className="panel ws-feature-section" id="outputs">
          <div className="panel-head">
            <div>
              <h2>Outputs</h2>
              <p>Grouped by the decision each output supports.</p>
            </div>
          </div>
          <div className="panel-body">
            {outputsLockedReason && (
              <div className="notice" style={{ marginBottom: 14 }}>{outputsLockedReason}</div>
            )}
            <div className="ws-outputs-groups">
              {OUTPUT_GROUP_ORDER.map((group) => {
                const groupItems = outputItems.filter((item) => outputGroupForKind(item.kind) === group);
                if (groupItems.length === 0) return null;
                return (
                  <section key={group} className="ws-outputs-group">
                    <div className="ws-outputs-group-head">
                      <strong>{OUTPUT_GROUPS[group].label}</strong>
                      <span>{OUTPUT_GROUPS[group].hint}</span>
                    </div>
                    <div className="ws-output-card-grid">
                      {groupItems.map((item) => {
                        const clickable = item.kind.startsWith("ba-") || !outputsLockedReason;
                        return (
                          <div key={item.kind} className="ws-output-card">
                            <div className="ws-output-card-main">
                              <strong>{item.label}</strong>
                              <p>{item.summary}</p>
                            </div>
                            {clickable && item.hasChanges ? (
                              <Link href={item.href} className="btn secondary small">Open</Link>
                            ) : (
                              <span className="badge">{outputsLockedReason ? "Locked" : item.emptyMessage || "Not ready"}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        </section>

        {/* Build & verify */}
        <section className="panel ws-feature-section" id="build">
          <div className="panel-head">
            <div>
              <h2>Build &amp; verify</h2>
              <p>Implementation, PR status and the verification that proves it works.</p>
            </div>
          </div>
          <div className="panel-body">
            <div className="ws-feature-cards">
              <div className="ws-feature-card">
                <strong>Code changes &amp; PR</strong>
                <p>
                  {latestBuild?.status === "pushed" && latestBuild.prNumber
                    ? `Pushed to PR #${latestBuild.prNumber} on a branch. Waiting for review.`
                    : latestBuild?.status === "error"
                      ? latestBuild.error || "Implementation failed."
                      : outputByKind("code")?.summary || "Code proposal not generated yet."}
                </p>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Link href={`/requests/${request.id}/changes/code`} className="btn secondary small">Open code proposal</Link>
                  {latestBuild?.prUrl && <a href={latestBuild.prUrl} target="_blank" rel="noreferrer" className="btn secondary small">Open PR ↗</a>}
                  {latestBuild?.previewUrl && <a href={latestBuild.previewUrl} target="_blank" rel="noreferrer" className="btn secondary small">Open preview ↗</a>}
                </div>
              </div>
              <div className="ws-feature-card">
                <strong>Automated UX tests</strong>
                <p>
                  {latestQaRun
                    ? latestQaRun.summary || `Latest run: ${latestQaRun.status}.`
                    : "Run tests unlocks after the code proposal is implemented and pushed to a PR."}
                </p>
                <Link href={`/requests/${request.id}/changes/tests`} className="btn secondary small">Open tests</Link>
              </div>
              <div className="ws-feature-card">
                <strong>UAT pack</strong>
                <p>{outputByKind("ba-uat")?.summary || "Not generated yet."}</p>
                <Link href={`/requests/${request.id}/ba/uat`} className="btn secondary small">Open UAT pack</Link>
              </div>
              <div className="ws-feature-card">
                <strong>Bugs &amp; risks</strong>
                <p>{outputByKind("bugs")?.summary || "Not generated yet."}</p>
                <Link href={`/requests/${request.id}/changes/bugs`} className="btn secondary small">Open bugs &amp; risks</Link>
              </div>
            </div>
          </div>
        </section>

        {/* Launch readiness */}
        <section className="panel ws-feature-section" id="launch">
          <div className="panel-head">
            <div>
              <h2>Launch readiness</h2>
              <p>Release communication, compliance, measurement and adoption.</p>
            </div>
          </div>
          <div className="panel-body">
            <div className="ws-feature-cards">
              {[
                { kind: "release", label: "Release notes", href: `/requests/${request.id}/changes/release` },
                { kind: "ba-compliance", label: "Compliance & risk", href: `/requests/${request.id}/ba/compliance` },
                { kind: "ba-measurement", label: "Measurement plan", href: `/requests/${request.id}/ba/measurement` },
                { kind: "ba-adoption", label: "Change & adoption", href: `/requests/${request.id}/ba/adoption` },
              ].map((item) => {
                const output = outputByKind(item.kind);
                return (
                  <div key={item.kind} className="ws-feature-card">
                    <strong>{item.label}</strong>
                    <p>{output?.summary || "Not generated yet."}</p>
                    <Link href={item.href} className="btn secondary small">Open {item.label.toLowerCase()}</Link>
                  </div>
                );
              })}
              <div className="ws-feature-card">
                <strong>Process → Agent blueprint</strong>
                <p>Turn captures, SOPs and sample cases into a reviewable process graph and safe agent blueprint.</p>
                <Link href={`/automations/new?requestId=${request.id}`} className="btn secondary small">Design automation</Link>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
