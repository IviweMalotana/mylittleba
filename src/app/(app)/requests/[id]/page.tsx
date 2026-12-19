import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { PIPELINE_STEPS, isActive, statusLabel, stepState } from "@/lib/pipeline-view";
import { buildPreviewUrl } from "@/lib/agents/preview";
import { parseDependsOn } from "@/lib/agents/deliveryTeam";
import { DIAGRAM_SPECS, diagramLabel, loadDesignContext } from "@/lib/agents/diagrams";
import { revealShareToken } from "@/lib/share-token";
import {
  parseMethodologySelection,
  resolveMethodology,
  stageLabel,
} from "@/lib/methodology/catalog";
import { computeCompliance } from "@/lib/methodology/compliance";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { BrdApproval } from "@/components/BrdApproval";
import { DiscoveryPanel } from "@/components/DiscoveryPanel";
import { DesignPrototype } from "@/components/DesignPrototype";
import { AutoRefresh } from "@/components/AutoRefresh";
import { AgentActivity } from "@/components/AgentActivity";
import {
  DeliveryTeamPanel,
  type DeliveryTaskView,
} from "@/components/DeliveryTeamPanel";
import { retryRequest } from "@/app/actions/requests";
import { regenerateFeatureChanges } from "@/app/actions/feature-changes";
import {
  FEATURE_CHANGE_KINDS,
  featureChangeKindLabel,
} from "@/lib/feature-changes";
import { createDesignProposal, decideDesignProposal } from "@/app/actions/design";
import { sealValidationEvidence, validateChange } from "@/app/actions/validation";
import { generateMissingDiagrams, promptEditDiagram, restoreDiagramVersion, updateDiagram } from "@/app/actions/diagrams";
import { regeneratePrototype } from "@/app/actions/prototype";
import { promptEditStory, restoreStoryVersion, updateStory } from "@/app/actions/stories";
import { validationVerdict } from "@/lib/agents/validation";
import {
  acceptProductDecision,
  overrideProductDecision,
} from "@/app/actions/delivery-team";
import {
  createStakeholderLink,
  revokeStakeholderLink,
} from "@/app/actions/stakeholder";
import {
  linkJiraIssue,
  postJiraStatusComment,
  syncJiraIssue,
  unlinkJiraIssue,
} from "@/app/actions/jira-request";
import { features, env } from "@/lib/env";
import { activeModel } from "@/lib/ai/text";
import {
  buildTraceability,
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  traceabilitySummary,
  type TraceabilityRun,
  type TraceabilityStory,
} from "@/lib/artefacts";
import { BusinessCasePanel } from "@/components/BusinessCasePanel";
import { ChangePackPanel } from "@/components/ChangePackPanel";
import { TraceabilityPanel } from "@/components/TraceabilityPanel";
import { UatPanel } from "@/components/UatPanel";

export const dynamic = "force-dynamic";

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function parseObjects(json: string | null | undefined): Record<string, unknown>[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const DECISION_CLASS: Record<string, string> = {
  NOW: "status",
  NEXT: "feature",
  LATER: "role",
  NO: "bug",
  REVIEW: "note",
};

export default async function RequestDetail(
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const user = await requireUser();
  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    include: {
      createdBy: { select: { name: true, email: true } },
      uxCheck: true,
      brd: true,
      impact: true,
      plan: true,
      build: true,
      checks: true,
      pullReq: true,
      tickets: true,
      approvals: {
        orderBy: { createdAt: "desc" },
        include: { user: { select: { name: true, email: true } } },
      },
      events: { orderBy: { createdAt: "asc" } },
      discoveryTurns: { orderBy: { createdAt: "asc" } },
      stakeholderLinks: { orderBy: { createdAt: "desc" } },
      stakeholderFeedback: { orderBy: { createdAt: "desc" } },
      productDecision: true,
      designProposals: { orderBy: { createdAt: "desc" }, take: 1 },
      deliveryTasks: { orderBy: { sortOrder: "asc" } },
      diagrams: {
        orderBy: { kind: "asc" },
        include: { versions: { orderBy: { createdAt: "desc" }, take: 6 } },
      },
      stories: {
        orderBy: { sortOrder: "asc" },
        include: { versions: { orderBy: { createdAt: "desc" }, take: 6 } },
      },
      validationRuns: { orderBy: { createdAt: "desc" }, take: 12 },
      validationEvidence: { orderBy: { createdAt: "desc" }, take: 10 },
      prototype: true,
      artefacts: { orderBy: { updatedAt: "desc" } },
      defects: { orderBy: { createdAt: "desc" } },
      agentRuns: { orderBy: { startedAt: "desc" }, take: 20 },
    },
  });
  if (!request) notFound();

  const featureChanges = await db.featureChange.findMany({
    where: { requestId: request.id, companyId: user.companyId },
  });
  const featureChangeByKind = new Map(featureChanges.map((change) => [change.kind, change]));

  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: {
      appBaseUrl: true,
      previewUrlTemplate: true,
      githubDefaultRepo: true,
      methodologyConfig: true,
    },
  });
  const methodology = resolveMethodology(
    parseMethodologySelection(company?.methodologyConfig)
  );
  const canManageStakeholder = can.runPipeline(user.role);
  const canManageProduct = can.manageProduct(user.role);
  const canValidateDelivery = can.runPipeline(user.role);
  const productDecision = request.productDecision;
  const designProposal = request.designProposals[0] ?? null;
  const designProposed = (() => {
    if (!designProposal) return null;
    try {
      return JSON.parse(designProposal.proposedJson) as {
        screens: Array<{
          id: string;
          name: string;
          route: string | null;
          purpose: string;
          states: string[];
          confidence: string;
        }>;
        components: Array<{ name: string; change: string; detail: string }>;
        flows: string[];
      };
    } catch {
      return null;
    }
  })();
  const designDiff = designProposal
    ? (parseObjects(designProposal.diffJson) as Array<{
        type: string;
        target: string;
        detail: string;
      }>)
    : [];
  const decisionDependencies = parseArray(productDecision?.dependencies);
  const agentRuns = request.agentRuns.map((run) => ({
    role: run.role,
    status: run.status,
    step: run.step,
    model: run.model,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    error: run.error,
  }));
  const designContext = await loadDesignContext(user.companyId);
  const deliveryTasks: DeliveryTaskView[] = request.deliveryTasks.map((task) => ({
    id: task.id,
    key: task.key,
    role: task.role,
    title: task.title,
    brief: task.brief,
    output: task.output,
    status: task.status,
    sortOrder: task.sortOrder,
    dependsOn: parseDependsOn(task.dependsOn),
    validationNote: task.validationNote,
    model: task.model,
    validatedAt: task.validatedAt ? task.validatedAt.toISOString() : null,
  }));
  const showsDeliveryTeam =
    deliveryTasks.length > 0 ||
    Boolean(productDecision) ||
    request.status === "TEAM_PLANNING" ||
    request.status === "AWAITING_TEAM_VALIDATION";

  const artefactByKind = new Map(
    request.artefacts.map((artefact) => [artefact.kind, artefact])
  );
  const businessCaseArtefact = artefactByKind.get("business-case") ?? null;
  const uatArtefact = artefactByKind.get("uat-pack") ?? null;
  const changePackArtefact = artefactByKind.get("change-pack") ?? null;
  const businessCase = parseBusinessCase(businessCaseArtefact?.payload);
  const uatPack = parseUatPack(uatArtefact?.payload);
  const changePack = parseChangePack(changePackArtefact?.payload);
  const traceabilityStories: TraceabilityStory[] = request.stories.map((story) => {
    let qaRuleCount = 0;
    try {
      const parsed = JSON.parse(story.qaRules);
      if (Array.isArray(parsed)) qaRuleCount = parsed.length;
    } catch {
      qaRuleCount = 0;
    }
    return {
      key: story.key,
      title: story.title,
      acceptance: parseArray(story.acceptance),
      qaRuleCount,
    };
  });
  const storyKeyById = new Map(request.stories.map((story) => [story.id, story.key]));
  const traceabilityRuns: TraceabilityRun[] = request.validationRuns.map((run) => ({
    storyId: run.storyId ? (storyKeyById.get(run.storyId) ?? null) : null,
    status: run.status,
    phase: run.phase,
  }));
  const traceabilityRows = buildTraceability({
    criteria: parseArray(request.brd?.acceptanceCriteria),
    stories: traceabilityStories,
    tasks: request.deliveryTasks.map((task) => ({
      role: task.role,
      status: task.status,
      title: task.title,
    })),
    runs: traceabilityRuns,
    approved: request.approvals.some(
      (approval) => approval.decision.toUpperCase() === "ACCEPTED"
    ),
  });
  const traceability = traceabilitySummary(traceabilityRows);
  const compliance = computeCompliance(methodology, {
    discoveryState: request.discoveryState,
    brd: request.brd,
    uxCheck: request.uxCheck,
    impact: request.impact,
    plan: request.plan,
    build: request.build,
    checks: request.checks,
    pullReq: request.pullReq,
    approvals: request.approvals,
    designPrototypeUrl: request.designPrototypeUrl,
    stories: request.stories.length > 0,
    diagrams: request.diagrams.length > 0,
    businessCase: Boolean(businessCase),
    uatPack: Boolean(uatPack),
    changePack: Boolean(changePack),
    traceability: traceability.complete,
    defects: request.defects.length > 0,
  });
  const artefactStamp = (artefact: typeof businessCaseArtefact) =>
    artefact ? artefact.updatedAt.toISOString().slice(0, 10) : null;

  const validationGroups = new Map<
    string,
    {
      label: string;
      before: string | null;
      after: string | null;
      beforeRunId: string | null;
      afterRunId: string | null;
    }
  >();
  for (const story of request.stories) {
    validationGroups.set(story.id, {
      label: `${story.key} · ${story.title.slice(0, 50)}`,
      before: null,
      after: null,
      beforeRunId: null,
      afterRunId: null,
    });
  }
  validationGroups.set("", {
    label: "Whole request",
    before: null,
    after: null,
    beforeRunId: null,
    afterRunId: null,
  });
  for (const run of request.validationRuns) {
    const group = validationGroups.get(run.storyId ?? "");
    if (!group) continue;
    if (run.phase === "before" && !group.before) {
      group.before = run.status;
      group.beforeRunId = run.id;
    }
    if (run.phase === "after" && !group.after) {
      group.after = run.status;
      group.afterRunId = run.id;
    }
  }
  const validationSummary = [...validationGroups.entries()]
    .filter(([, group]) => group.before || group.after)
    .map(([id, group]) => ({ id, ...group }));
  const activeStakeholderLink =
    request.stakeholderLinks.find(
      (link) => !link.revokedAt && link.expiresAt.getTime() > Date.now()
    ) ?? null;
  const activeStakeholderToken = activeStakeholderLink
    ? revealShareToken(activeStakeholderLink)
    : null;
  const stakeholderShareUrl =
    activeStakeholderToken
      ? `${env.APP_URL.replace(/\/$/, "")}/share/${activeStakeholderToken}`
      : null;
  const effectiveRepo = request.repoFullName ?? company?.githubDefaultRepo ?? null;
  const appUrl = company?.appBaseUrl ?? null;
  const previewUrl =
    request.build && company?.previewUrlTemplate
      ? buildPreviewUrl(company.previewUrlTemplate, request.build.branch, effectiveRepo)
      : null;
  const branchUrl =
    request.build && effectiveRepo
      ? `https://github.com/${effectiveRepo}/tree/${request.build.branch}`
      : null;

  const criteria = parseArray(request.brd?.acceptanceCriteria);
  const devOpsNotes = parseArray(request.brd?.devOpsNotes);
  const uxSteps = parseArray(request.uxCheck?.steps);
  const planSteps = parseArray(request.plan?.steps);

  const TICKET_META: Record<string, string> = {
    product: "Product",
    design: "Design",
    backend: "Backend",
    frontend: "Frontend",
    devops: "DevOps",
  };
  const ticketOrder = ["product", "design", "backend", "frontend", "devops"];
  const tickets = [...request.tickets].sort(
    (a, b) => ticketOrder.indexOf(a.kind) - ticketOrder.indexOf(b.kind)
  );

  const CHECK_META: Record<string, string> = {
    acceptance: "Acceptance (UX)",
    bugfix: "Bug-fix review",
    regression: "Regression",
  };
  const checkOrder = ["acceptance", "bugfix", "regression"];
  const checks = [...request.checks].sort(
    (a, b) => checkOrder.indexOf(a.kind) - checkOrder.indexOf(b.kind)
  );

  // Request-level Jira panel. The mirror row is optional: it only exists after
  // a link/sync has verified the issue against Jira.
  const jiraConnection = await db.jiraConnection.findUnique({
    where: { companyId: user.companyId },
    select: { id: true, baseUrl: true },
  });
  const jiraIssue =
    jiraConnection && request.jiraIssueKey
      ? await db.jiraIssue.findUnique({
          where: {
            connectionId_issueKey: {
              connectionId: jiraConnection.id,
              issueKey: request.jiraIssueKey,
            },
          },
          select: {
            status: true,
            summary: true,
            issueType: true,
            assignee: true,
          },
        })
      : null;
  const canRunJira = can.runPipeline(user.role);

  const jiraStatus = firstParam(searchParams?.jira);
  const jiraDetail = firstParam(searchParams?.jiraMessage);
  let jiraNotice: { tone: "ok" | "error"; text: string } | null = null;
  if (jiraStatus) {
    const fallback =
      jiraStatus === "error"
        ? "The Jira action failed."
        : "Jira updated.";
    jiraNotice = {
      tone: jiraStatus === "error" ? "error" : "ok",
      text: jiraDetail || fallback,
    };
  }

  return (
    <div className="ws-chat">
      <WorkspaceSidebar activeId={request.id} />
      <main className="ws-chat-main">
      <div className="row" style={{ marginBottom: 8 }}>
        <div className="spacer" />
        <a
          href={`/api/requests/${request.id}/handover`}
          className="btn secondary small"
        >
          Download handover pack
        </a>
      </div>
      <div className="row">
        <h1 className="ws-chat-title">{request.title}</h1>
        <div className="spacer" />
        <span className={`badge ${request.type.toLowerCase()}`}>{request.type}</span>
        <span className="badge status">{statusLabel(request.status)}</span>
      </div>
      <p className="muted small">
        Filed by {request.createdBy.name ?? request.createdBy.email} ·{" "}
        {request.priority} priority
        {request.repoFullName ? (
          <> · repo <span className="mono">{request.repoFullName}</span></>
        ) : null}
      </p>

      {/* Feature changes: versioned affected deltas against the baseline Sync */}
      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>Affected changes</h3>
          <div className="spacer" />
          {can.runPipeline(user.role) && (
            <form action={regenerateFeatureChanges}>
              <input type="hidden" name="requestId" value={request.id} />
              <button className="btn secondary small" type="submit">
                Regenerate
              </button>
            </form>
          )}
        </div>
        <p className="small muted" style={{ marginTop: 4 }}>
          Design, code, UMLs, stories, tests, release notes, bugs and a clickable
          demo this request changes against the baseline snapshot. Nothing is
          written to the repository.
        </p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))",
            gap: 10,
          }}
        >
          {FEATURE_CHANGE_KINDS.map((kind) => {
            const change = featureChangeByKind.get(kind);
            return (
              <Link
                key={kind}
                href={`/requests/${request.id}/changes/${kind}`}
                className="panel"
                style={{
                  padding: 12,
                  textDecoration: "none",
                  color: "inherit",
                  display: "block",
                }}
              >
                <strong style={{ fontSize: 13 }}>{featureChangeKindLabel(kind)}</strong>
                <div className="small muted" style={{ marginTop: 4 }}>
                  {change?.summary || "Not generated yet"}
                </div>
                <div className="small muted" style={{ marginTop: 4 }}>
                  {change ? `v${change.version}` : "Open"}
                </div>
              </Link>
            );
          })}
        </div>
      </div>


      {/* Live-refresh while the background worker advances the pipeline */}
      {isActive(request.status) || request.validationRuns.some((run) => run.status === "queued" || run.status === "running") ? (
        <AutoRefresh />
      ) : null}

      {/* Pipeline progress */}
      <div className="card">
        {isActive(request.status) && (
          <div className="notice" style={{ borderLeftColor: "var(--accent)", marginBottom: 12 }}>
            Working… the pipeline is running in the background. This page updates
            automatically.
          </div>
        )}
        <AgentActivity requestId={request.id} initialRuns={agentRuns} />
        <div className="pipeline">
          {PIPELINE_STEPS.map((s) => {
            const st =
              request.status === "DONE"
                ? "done"
                : stepState(s.status, request.status);
            return (
              <span key={s.key} className={`step ${st}`}>
                {s.label}
              </span>
            );
          })}
        </div>
        {request.status === "FAILED" && (
          <div className="notice" style={{ marginTop: 12 }}>
            A pipeline stage failed. See the activity log below.
            <form action={retryRequest} style={{ marginTop: 8 }}>
              <input type="hidden" name="requestId" value={request.id} />
              <button className="btn secondary small" type="submit">
                Restart pipeline
              </button>
            </form>
          </div>
        )}
        {request.status === "REJECTED" && (
          <div className="notice" style={{ marginTop: 12 }}>
            The BRD was rejected. No code was touched.
          </div>
        )}
      </div>

      {/* Product owner triage: NOW / NEXT / LATER / NO, validated by the BA */}
      {productDecision && (
        <div className="card">
          <div className="row">
            <h3 style={{ margin: 0 }}>Product owner</h3>
            <div className="spacer" />
            <span
              className={`badge ${
                DECISION_CLASS[productDecision.decision] ?? "role"
              }`}
            >
              {productDecision.decision}
            </span>
          </div>
          <p className="small muted" style={{ marginTop: 4 }}>
            {productDecision.validatedAt
              ? `Validated ${formatDate(productDecision.validatedAt)}`
              : "Awaiting BA validation"}
            {productDecision.portfolioRank
              ? ` · portfolio rank #${productDecision.portfolioRank}`
              : ""}
            {productDecision.model ? ` · ${productDecision.model}` : ""}
          </p>

          {productDecision.rationale && (
            <p style={{ whiteSpace: "pre-wrap" }}>
              {productDecision.rationale}
            </p>
          )}

          <p className="small muted">
            Value {productDecision.value ?? "—"} · Risk{" "}
            {productDecision.risk ?? "—"} · Confidence{" "}
            {productDecision.confidence ?? "—"}
          </p>

          {decisionDependencies.length > 0 && (
            <>
              <h4>Dependencies</h4>
              <ul className="small">
                {decisionDependencies.map((dependency, index) => (
                  <li key={index}>{dependency}</li>
                ))}
              </ul>
            </>
          )}

          {canManageProduct ? (
            <>
              {!productDecision.validatedAt && (
                <form action={acceptProductDecision} style={{ marginTop: 8 }}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button className="btn success small" type="submit">
                    Accept product decision
                  </button>
                </form>
              )}
              <details style={{ marginTop: 10 }}>
                <summary className="small" style={{ cursor: "pointer" }}>
                  Override decision
                </summary>
                <form
                  action={overrideProductDecision}
                  className="row"
                  style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}
                >
                  <input type="hidden" name="requestId" value={request.id} />
                  <select
                    className="form-select"
                    name="decision"
                    defaultValue={productDecision.decision}
                    aria-label="Product decision"
                    style={{ maxWidth: 150 }}
                  >
                    {["NOW", "NEXT", "LATER", "NO"].map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                  <input
                    className="form-input"
                    name="note"
                    placeholder="Why (optional)"
                    aria-label="Override note"
                    style={{ maxWidth: 280 }}
                  />
                  <button className="btn secondary small" type="submit">
                    Save override
                  </button>
                </form>
              </details>
            </>
          ) : (
            <p className="small muted" style={{ marginBottom: 0 }}>
              Your role can see the product decision but cannot accept or
              override it.
            </p>
          )}
        </div>
      )}

      {/* View the UI — one-click links to the running site and the change */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>View the UI</h3>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {appUrl && (
            <a className="btn secondary small" href={appUrl} target="_blank" rel="noreferrer">
              Open the live app ↗
            </a>
          )}
          {previewUrl && (
            <a className="btn small" href={previewUrl} target="_blank" rel="noreferrer">
              View this change (preview) ↗
            </a>
          )}
          {branchUrl && (
            <a className="btn secondary small" href={branchUrl} target="_blank" rel="noreferrer">
              Branch on GitHub ↗
            </a>
          )}
          {request.pullReq?.url && (
            <a className="btn secondary small" href={request.pullReq.url} target="_blank" rel="noreferrer">
              Pull request ↗
            </a>
          )}
        </div>
        {!appUrl && (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Add an <strong>app URL</strong> in <a href="/settings">Settings</a> for a one-click link to the running site.
          </p>
        )}
        {request.build && !previewUrl && (
          <p className="small muted" style={{ marginBottom: 0 }}>
            To preview <em>this change</em> live before merging, set a{" "}
            <strong>per-branch preview URL</strong> in <a href="/settings">Settings</a>.
          </p>
        )}
      </div>

      {/* Jira link for this request */}
      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>Jira</h3>
          <div className="spacer" />
          <span className="small muted">
            {jiraConnection ? "Connected" : "Not connected"}
          </span>
        </div>

        {jiraNotice && (
          <div
            className="notice"
            style={{
              marginTop: 10,
              borderLeftColor:
                jiraNotice.tone === "error" ? "var(--danger)" : "var(--success)",
            }}
          >
            {jiraNotice.text}
          </div>
        )}

        {!jiraConnection ? (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Connect Jira in <Link href="/integrations">Integrations</Link> to
            link this request to an existing ticket.
          </p>
        ) : (
          <>
            {request.jiraIssueKey ? (
              <p style={{ marginBottom: 4 }}>
                Linked issue:{" "}
                <a
                  className="mono"
                  href={`${jiraConnection.baseUrl.replace(/\/$/, "")}/browse/${encodeURIComponent(
                    request.jiraIssueKey
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {request.jiraIssueKey} ↗
                </a>{" "}
                {jiraIssue && (
                  <span className="badge status">{jiraIssue.status}</span>
                )}
                {jiraIssue && (
                  <span className="small muted">
                    {" "}
                    — {jiraIssue.issueType}: {jiraIssue.summary}
                    {jiraIssue.assignee ? ` · ${jiraIssue.assignee}` : ""}
                  </span>
                )}
              </p>
            ) : (
              <p className="small muted" style={{ marginBottom: 4 }}>
                No Jira issue is linked yet. Linking an existing ticket lets
                MyLittleBA file delivery tickets under it and keep the ticket status
                in sync.
              </p>
            )}

            {canRunJira ? (
              <>
                <form
                  action={linkJiraIssue}
                  className="row"
                  style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}
                >
                  <input type="hidden" name="requestId" value={request.id} />
                  <input
                    className="form-input"
                    name="issueKey"
                    defaultValue={request.jiraIssueKey ?? ""}
                    placeholder="e.g. ENG-123"
                    aria-label="Jira issue key"
                    style={{ maxWidth: 220 }}
                  />
                  <button className="btn small" type="submit">
                    {request.jiraIssueKey ? "Update link" : "Link issue"}
                  </button>
                </form>

                {request.jiraIssueKey && (
                  <div
                    className="row"
                    style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}
                  >
                    <form action={syncJiraIssue}>
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <button className="btn secondary small" type="submit">
                        Sync from Jira
                      </button>
                    </form>
                    <form action={postJiraStatusComment}>
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <button className="btn secondary small" type="submit">
                        Comment status on Jira
                      </button>
                    </form>
                    <form action={unlinkJiraIssue}>
                      <input
                        type="hidden"
                        name="requestId"
                        value={request.id}
                      />
                      <button className="btn secondary small" type="submit">
                        Unlink
                      </button>
                    </form>
                  </div>
                )}
              </>
            ) : (
              <p className="small muted" style={{ marginBottom: 0 }}>
                Your role can view the Jira link but cannot change it.
              </p>
            )}
          </>
        )}
      </div>

      {/* Login-free stakeholder access to the brief + a recorded decision */}
      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>Stakeholder link</h3>
          <div className="spacer" />
          <span className="small muted">
            {activeStakeholderLink ? "Active" : "Not shared"}
          </span>
        </div>

        {activeStakeholderLink && stakeholderShareUrl ? (
          <>
            <p className="small muted" style={{ marginBottom: 8 }}>
              Anyone with this link can read the confirmed brief and BRD and
              leave a decision. Internal activity, costs and delivery tickets
              stay private.
            </p>
            <input
              className="form-input mono"
              readOnly
              value={stakeholderShareUrl}
              aria-label="Stakeholder link"
              style={{ maxWidth: 560 }}
            />
            <p className="small muted">
              Expires {formatDate(activeStakeholderLink.expiresAt)}.
            </p>
            {canManageStakeholder ? (
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <form action={revokeStakeholderLink}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <input
                    type="hidden"
                    name="linkId"
                    value={activeStakeholderLink.id}
                  />
                  <button className="btn secondary small" type="submit">
                    Revoke link
                  </button>
                </form>
              </div>
            ) : (
              <p className="small muted" style={{ marginBottom: 0 }}>
                Your role can view the link but cannot revoke it.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="small muted" style={{ marginBottom: 8 }}>
              Create a login-free link so a stakeholder can read the confirmed
              brief and BRD and leave a decision. Links expire after 14 days.
            </p>
            {canManageStakeholder ? (
              <form action={createStakeholderLink}>
                <input type="hidden" name="requestId" value={request.id} />
                <button className="btn small" type="submit">
                  Create link
                </button>
              </form>
            ) : (
              <p className="small muted" style={{ marginBottom: 0 }}>
                Your role can view stakeholder feedback but cannot share this
                request.
              </p>
            )}
          </>
        )}

        {request.stakeholderFeedback.length > 0 && (
          <>
            <h4 style={{ marginBottom: 4 }}>Stakeholder feedback</h4>
            <ul className="knowledge-list">
              {request.stakeholderFeedback.map((entry) => (
                <li key={entry.id}>
                  <div className="knowledge-main">
                    <div className="knowledge-title">
                      <span
                        className={`badge ${
                          entry.decision === "APPROVED"
                            ? "status"
                            : entry.decision === "CHANGES_REQUESTED"
                              ? "bug"
                              : "role"
                        }`}
                      >
                        {entry.decision.replace(/_/g, " ")}
                      </span>
                      {entry.name ?? entry.email ?? "Anonymous stakeholder"}
                    </div>
                    <p className="small" style={{ whiteSpace: "pre-wrap" }}>
                      {entry.comment}
                    </p>
                    <p className="small muted">
                      {formatDate(entry.createdAt)}
                      {entry.name && entry.email ? ` · ${entry.email}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>Methodology</h3>
          <div className="spacer" />
          <span className={`badge ${methodology.tier === "premium" ? "role" : "ok"}`}>
            {methodology.tier === "premium" ? "Premium stack" : "Core stack"}
          </span>
        </div>
        <p className="small" style={{ marginBottom: 8 }}>
          {methodology.label}
        </p>
        <p className="small muted" style={{ marginBottom: 8 }}>
          {compliance.satisfiedArtifacts}/{compliance.supportedArtifacts} artefacts ·{" "}
          {compliance.satisfiedGates}/{compliance.supportedGates} gates ·{" "}
          {compliance.score}% evidenced
          {compliance.unsupportedArtifacts + compliance.unsupportedGates > 0
            ? ` · ${compliance.unsupportedArtifacts + compliance.unsupportedGates} not generated by MyLittleBA`
            : ""}
        </p>
        <details>
          <summary className="small" style={{ cursor: "pointer" }}>
            Required artefacts ({compliance.totalArtifacts})
          </summary>
          <ul className="small muted">
            {compliance.artifacts.map((artifact) => (
              <li key={artifact.key}>
                <span
                  className={`badge ${
                    artifact.status === "satisfied"
                      ? "status"
                      : artifact.status === "unsupported"
                        ? "role"
                        : "bug"
                  }`}
                >
                  {artifact.status === "satisfied"
                    ? "done"
                    : artifact.status === "unsupported"
                      ? "n/a"
                      : "missing"}
                </span>{" "}
                {artifact.label} · {stageLabel(artifact.stage)}
              </li>
            ))}
          </ul>
        </details>
        <details>
          <summary className="small" style={{ cursor: "pointer" }}>
            Gates ({compliance.totalGates})
          </summary>
          <ul className="small muted">
            {compliance.gates.map((gate) => (
              <li key={gate.key}>
                <span
                  className={`badge ${
                    gate.status === "satisfied"
                      ? "status"
                      : gate.status === "unsupported"
                        ? "role"
                        : "bug"
                  }`}
                >
                  {gate.status === "satisfied"
                    ? "done"
                    : gate.status === "unsupported"
                      ? "n/a"
                      : "missing"}
                </span>{" "}
                {gate.label} · {gate.approver} · {stageLabel(gate.stage)}
              </li>
            ))}
          </ul>
        </details>
        <details>
          <summary className="small" style={{ cursor: "pointer" }}>
            Quality checks ({methodology.qualityChecks.length})
          </summary>
          <ul className="small muted">
            {methodology.qualityChecks.map((check) => (
              <li key={check}>{check}</li>
            ))}
          </ul>
        </details>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Change this stack in <Link href="/settings#methodology">Settings</Link>.
        </p>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Original request</h3>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{request.description}</p>
      </div>

      {/* Stakeholder discovery: the BA interview that confirms the brief */}
      {request.status === "DISCOVERY" && (
        <DiscoveryPanel
          requestId={request.id}
          state={request.discoveryState}
          brief={request.discoveryBrief}
          turns={request.discoveryTurns.map((t) => ({
            id: t.id,
            role: t.role,
            content: t.content,
            source: t.source,
            at: t.createdAt.toISOString(),
          }))}
          deepgramEnabled={features.deepgram}
          deepgramModel={env.DEEPGRAM_MODEL}
          modelLabel={activeModel()}
        />
      )}

      {request.discoveryState === "confirmed" && request.discoveryBrief && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Confirmed brief</h3>
          <p className="small muted" style={{ margin: "4px 0 10px" }}>
            Frozen with the stakeholder before the BRD was drafted.
          </p>
          <p style={{ whiteSpace: "pre-wrap" }}>{request.discoveryBrief}</p>
        </div>
      )}

      {/* UX check */}
      {request.uxCheck && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>UX check</h3>
          <p>
            <span className={`badge ${request.uxCheck.classifiedType.toLowerCase()}`}>
              {request.uxCheck.classifiedType}
            </span>{" "}
            {request.uxCheck.classifiedType === "BUG" && (
              <span className="badge">
                {request.uxCheck.reproduced ? "Reproduced" : "Not reproduced"}
              </span>
            )}
          </p>
          <p>{request.uxCheck.summary}</p>
          {uxSteps.length > 0 && (
            <ol className="small muted">
              {uxSteps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          )}
        </div>
      )}

      {/* BRD */}
      {request.brd && (
        <div className="card">
          <div className="row">
            <h3 style={{ margin: 0 }}>Business Requirements (BRD)</h3>
            <div className="spacer" />
            <span className="small muted">
              v{request.brd.version} · {request.brd.model}
            </span>
          </div>
          <p style={{ whiteSpace: "pre-wrap" }}>{request.brd.narrative}</p>

          <h4>Scenarios</h4>
          <pre>{request.brd.gherkin}</pre>

          {criteria.length > 0 && (
            <>
              <h4>Acceptance criteria</h4>
              <ul>
                {criteria.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </>
          )}

          {devOpsNotes.length > 0 && (
            <>
              <h4>Handover notes</h4>
              <p className="small muted" style={{ margin: "4px 0 10px" }}>
                Work that needs a person or another tool. It travels with the
                brief as its own DevOps ticket.
              </p>
              <ul>
                {devOpsNotes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {/* Impact on the requirements corpus */}
      {request.impact && (() => {
        const related = parseObjects(request.impact.related) as {
          reqId: string;
          title: string;
          category: string;
          filePath: string;
          affected: boolean;
          reason: string;
        }[];
        const drafts = parseObjects(request.impact.drafts) as {
          op: string;
          reqId: string;
          category: string;
          title: string;
          filePath: string;
          body: string;
        }[];
        if (related.length === 0 && drafts.length === 0 && !request.impact.summary) return null;
        return (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Impact on requirements</h3>
            {request.impact.summary && <p>{request.impact.summary}</p>}

            {related.length > 0 && (
              <>
                <h4>Related requirements</h4>
                <ul className="small">
                  {related.map((r) => (
                    <li key={r.reqId}>
                      <span className={`badge ${r.affected ? "bug" : ""}`}>
                        {r.affected ? "AFFECTED" : "related"}
                      </span>{" "}
                      <span className="mono">{r.reqId}</span> [{r.category}] {r.title}
                      {r.reason ? <span className="muted"> — {r.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {drafts.length > 0 && (
              <>
                <h4>Drafted requirement changes</h4>
                <p className="small muted">
                  Saved to the requirements corpus for review when this is approved.
                </p>
                {drafts.map((d) => (
                  <details key={d.filePath} style={{ marginBottom: 8 }}>
                    <summary>
                      <span className={`badge ${d.op === "new" ? "feature" : "status"}`}>
                        {d.op === "new" ? "NEW" : "UPDATE"}
                      </span>{" "}
                      <span className="mono">{d.filePath}</span> — {d.title}
                    </summary>
                    <pre>{`Feature: ${d.title}\n\n${d.body}`}</pre>
                  </details>
                ))}
              </>
            )}
          </div>
        );
      })()}

      {/* Human gate */}
      {request.status === "AWAITING_APPROVAL" && request.brd && (
        <BrdApproval
          requestId={request.id}
          narrative={request.brd.narrative}
          gherkin={request.brd.gherkin}
        />
      )}

      {/* Approval history */}
      {request.approvals.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Decisions</h3>
          {request.approvals.map((a) => (
            <p key={a.id} className="small">
              <span className="badge status">{a.decision}</span>{" "}
              {a.user.name ?? a.user.email}
              {a.note ? ` — ${a.note}` : ""}
            </p>
          ))}
        </div>
      )}

      <BusinessCasePanel
        requestId={request.id}
        payload={businessCase}
        model={
          businessCaseArtefact && businessCaseArtefact.model !== "template-fallback"
            ? businessCaseArtefact.model
            : null
        }
        updatedAt={artefactStamp(businessCaseArtefact)}
        canManage={canValidateDelivery}
      />

      {/* Downstream artifacts */}
      {request.plan && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Plan</h3>
          <p>{request.plan.summary}</p>
          <ol className="small">
            {planSteps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}

      {(designContext.components.length > 0 || designContext.screens.length > 0) && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Design context</h3>
          <p className="small muted">
            Reusable pieces the UX, copy and frontend agents work from.
          </p>
          {designContext.components.length > 0 && (
            <p className="small">
              <strong>Components and assets:</strong>{" "}
              {designContext.components.join(" · ")}
            </p>
          )}
          {designContext.screens.length > 0 && (
            <p className="small">
              <strong>Screens:</strong> {designContext.screens.join(" · ")}
            </p>
          )}
        </div>
      )}

      {request.stories.length > 0 && (
        <div className="card">
          <div className="row">
            <h3 style={{ marginTop: 0, marginBottom: 0 }}>Stories</h3>
            <div className="spacer" />
            <span className="small muted">
              code-aware · sized · QA rules · Playwright
            </span>
          </div>
          <p className="small muted">
            Prepared before development from the indexed codebase. Each story
            names the frontend, backend, UX and testing work and carries the
            checks that prove it.
          </p>
          <ul className="knowledge-list">
            {request.stories.map((story) => {
              const acceptance = parseArray(story.acceptance);
              const files = parseArray(story.files);
              const rules = (() => {
                try {
                  const parsed = JSON.parse(story.qaRules);
                  return Array.isArray(parsed) ? parsed : [];
                } catch {
                  return [];
                }
              })() as { criterion?: string; given?: string; when?: string; then?: string }[];

              return (
                <li key={story.id} id={`story-${story.key}`}>
                  <div className="knowledge-title">
                    <span className="badge role">{story.key}</span>
                    <span>{story.title}</span>
                    <span className="badge status">
                      {story.size} · {story.points ?? "?"} pts
                    </span>
                  </div>
                  {story.asA && (
                    <p className="small" style={{ marginBottom: 4 }}>
                      As {story.asA}, I want {story.iWant}, so that {story.soThat}.
                    </p>
                  )}
                  {acceptance.length > 0 && (
                    <ul className="small">
                      {acceptance.map((criterion, index) => (
                        <li key={index}>{criterion}</li>
                      ))}
                    </ul>
                  )}
                  <details style={{ marginBottom: 4 }}>
                    <summary className="small" style={{ cursor: "pointer" }}>
                      Changes and size basis
                    </summary>
                    <div className="small" style={{ marginTop: 6, display: "grid", gap: 4 }}>
                      {story.frontend && <div><strong>Frontend:</strong> {story.frontend}</div>}
                      {story.backend && <div><strong>Backend:</strong> {story.backend}</div>}
                      {story.ux && <div><strong>UX:</strong> {story.ux}</div>}
                      {story.testing && <div><strong>Testing:</strong> {story.testing}</div>}
                      {files.length > 0 && (
                        <div>
                          <strong>Files:</strong>{" "}
                          <span className="mono">{files.join(", ")}</span>
                        </div>
                      )}
                    </div>
                  </details>
                  {rules.length > 0 && (
                    <details style={{ marginBottom: 4 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>
                        QA rules ({rules.length})
                      </summary>
                      <ul className="small" style={{ marginTop: 6 }}>
                        {rules.map((rule, index) => (
                          <li key={index}>
                            <strong>Given</strong> {rule.given} <strong>when</strong>{" "}
                            {rule.when} <strong>then</strong> {rule.then}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {story.playwright && (
                    <details>
                      <summary className="small" style={{ cursor: "pointer" }}>
                        Playwright test
                      </summary>
                      <pre style={{ whiteSpace: "pre-wrap" }}>{story.playwright}</pre>
                    </details>
                  )}

                  <p className="small muted" style={{ marginTop: 6 }}>
                    v{story.version}
                    {story.editedAt ? ` · edited ${formatDate(story.editedAt)}` : ""}
                    {story.model ? ` · ${story.model}` : ""}
                  </p>

                  {canValidateDelivery && (
                    <details style={{ marginBottom: 6 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>
                        Edit this story
                      </summary>
                      <form action={updateStory} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="storyId" value={story.id} />
                        <label className="small" htmlFor={`story-title-${story.id}`}>Title</label>
                        <input
                          id={`story-title-${story.id}`}
                          name="title"
                          className="form-input"
                          defaultValue={story.title}
                          required
                        />
                        <label className="small" htmlFor={`story-epic-${story.id}`}>Epic</label>
                        <input
                          id={`story-epic-${story.id}`}
                          name="epic"
                          className="form-input"
                          defaultValue={story.epic}
                        />
                        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                          <input name="asA" className="form-input" placeholder="As a…" defaultValue={story.asA} style={{ flex: 1, minWidth: 140 }} />
                          <input name="iWant" className="form-input" placeholder="I want…" defaultValue={story.iWant} style={{ flex: 2, minWidth: 200 }} />
                          <input name="soThat" className="form-input" placeholder="So that…" defaultValue={story.soThat} style={{ flex: 1, minWidth: 160 }} />
                        </div>
                        <label className="small" htmlFor={`story-acceptance-${story.id}`}>
                          Acceptance criteria (one per line)
                        </label>
                        <textarea
                          id={`story-acceptance-${story.id}`}
                          name="acceptance"
                          defaultValue={acceptance.join("\n")}
                          style={{ minHeight: 100 }}
                        />
                        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                          <label className="small">
                            Size
                            <select name="size" className="form-input" defaultValue={story.size}>
                              {["XS", "S", "M", "L", "XL"].map((size) => (
                                <option key={size} value={size}>{size}</option>
                              ))}
                            </select>
                          </label>
                          <label className="small">
                            Points
                            <input name="points" type="number" min={1} max={21} className="form-input" defaultValue={story.points ?? 3} />
                          </label>
                          <label className="small">
                            Confidence
                            <select name="confidence" className="form-input" defaultValue={story.confidence}>
                              <option value="low">low</option>
                              <option value="medium">medium</option>
                              <option value="high">high</option>
                            </select>
                          </label>
                        </div>
                        <label className="small">Frontend</label>
                        <textarea name="frontend" defaultValue={story.frontend} style={{ minHeight: 70 }} />
                        <label className="small">Backend</label>
                        <textarea name="backend" defaultValue={story.backend} style={{ minHeight: 70 }} />
                        <label className="small">UX</label>
                        <textarea name="ux" defaultValue={story.ux} style={{ minHeight: 70 }} />
                        <label className="small">Testing</label>
                        <textarea name="testing" defaultValue={story.testing} style={{ minHeight: 70 }} />
                        <label className="small">Files (one per line)</label>
                        <textarea name="files" className="mono" defaultValue={files.join("\n")} style={{ minHeight: 70 }} />
                        <label className="small">Playwright draft</label>
                        <textarea name="playwright" className="mono" defaultValue={story.playwright} style={{ minHeight: 140 }} />
                        <div>
                          <button className="btn small" type="submit">
                            Save as v{story.version + 1}
                          </button>
                        </div>
                      </form>
                      <form
                        action={promptEditStory}
                        className="row"
                        style={{ gap: 6, flexWrap: "wrap", marginTop: 10 }}
                      >
                        <input type="hidden" name="storyId" value={story.id} />
                        <input
                          className="form-input"
                          name="instruction"
                          placeholder="Ask for a change, e.g. split this into two stories"
                          required
                          style={{ flex: 1, minWidth: 220 }}
                        />
                        <button className="btn secondary small" type="submit">
                          Apply with AI
                        </button>
                      </form>
                    </details>
                  )}

                  {story.versions.length > 0 && (
                    <details>
                      <summary className="small" style={{ cursor: "pointer" }}>
                        History ({story.versions.length})
                      </summary>
                      <ul className="small" style={{ marginTop: 6 }}>
                        {story.versions.map((version) => (
                          <li key={version.id}>
                            v{version.version} · {formatDate(version.createdAt)}{" "}
                            {canValidateDelivery && (
                              <form action={restoreStoryVersion} style={{ display: "inline" }}>
                                <input type="hidden" name="versionId" value={version.id} />
                                <button className="link-button" type="submit">
                                  Restore
                                </button>
                              </form>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <TraceabilityPanel requestId={request.id} rows={traceabilityRows} />

      <div className="card">
        <div className="row">
          <h3 style={{ marginTop: 0, marginBottom: 0 }}>Validation</h3>
          <div className="spacer" />
          <span className="small muted">Playwright · before / after</span>
        </div>
        <p className="small muted">
          Run a story against a URL. “Before” captures the baseline, “after”
          proves the change; the pair is the evidence. MyLittleBA drives the browser
          itself — no code is executed.
        </p>

        {canValidateDelivery && (
          <form
            action={validateChange}
            className="row"
            style={{ gap: 10, flexWrap: "wrap", alignItems: "end", marginBottom: 14 }}
          >
            <input type="hidden" name="requestId" value={request.id} />
            <div>
              <label className="small" htmlFor="validation-story">Story</label>
              <select id="validation-story" name="storyId" className="form-input" defaultValue="">
                <option value="">Whole request</option>
                {request.stories.map((story) => (
                  <option key={story.id} value={story.id}>
                    {story.key} · {story.title.slice(0, 60)}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="small" htmlFor="validation-before">Before URL</label>
              <input
                id="validation-before"
                name="beforeUrl"
                className="form-input"
                type="url"
                placeholder="https://app.example.com"
                defaultValue={appUrl ?? ""}
              />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="small" htmlFor="validation-after">After URL</label>
              <input
                id="validation-after"
                name="afterUrl"
                className="form-input"
                type="url"
                placeholder="https://staging.example.com"
                required
              />
            </div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <label className="small" htmlFor="validation-note">Note</label>
              <input
                id="validation-note"
                name="note"
                className="form-input"
                placeholder="What this change should prove"
              />
            </div>
            <button className="btn small" type="submit">
              Validate change
            </button>
          </form>
        )}

        {validationSummary.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <p className="small muted" style={{ marginBottom: 6 }}>Verdict</p>
            <ul className="agent-log">
              {validationSummary.map((group) => {
                const verdict = validationVerdict(group.before, group.after);
                return (
                  <li key={group.id}>
                    <span
                      className={`dot ${
                        verdict.tone === "ok" ? "done" : verdict.tone === "bug" ? "error" : "running"
                      }`}
                      aria-hidden
                    />
                    <div className="small">
                      <strong>{group.label}</strong> · {verdict.text}{" "}
                      <span className="muted">
                        (before {group.before ?? "—"} / after {group.after ?? "—"})
                      </span>
                      {group.after === "passed" && group.afterRunId && (
                        <form
                          action={sealValidationEvidence}
                          className="row"
                          style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}
                        >
                          <input type="hidden" name="requestId" value={request.id} />
                          <input type="hidden" name="storyId" value={group.id} />
                          <input type="hidden" name="beforeRunId" value={group.beforeRunId ?? ""} />
                          <input type="hidden" name="afterRunId" value={group.afterRunId} />
                          <input
                            className="form-input"
                            name="note"
                            placeholder="Approval note (optional)"
                            style={{ maxWidth: 220 }}
                          />
                          <button className="btn success small" type="submit">
                            Seal as evidence
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {request.validationRuns.length === 0 ? (
          <p className="small muted" style={{ marginBottom: 0 }}>
            No validation runs yet.
          </p>
        ) : (
          <ul className="agent-log">
            {request.validationRuns.map((run) => {
              const steps = parseArray(run.steps);
              return (
                <li key={run.id}>
                  <span
                    className={`dot ${
                      run.status === "passed"
                        ? "done"
                        : run.status === "failed" || run.status === "error"
                          ? "error"
                          : "running"
                    }`}
                    aria-hidden
                  />
                  <div style={{ width: "100%" }}>
                    <div className="small">
                      <span className="badge role">{run.phase}</span>{" "}
                      <span
                        className={`badge ${
                          run.status === "passed"
                            ? "ok"
                            : run.status === "failed" || run.status === "error"
                              ? "bug"
                              : "role"
                        }`}
                      >
                        {run.status}
                      </span>{" "}
                      <a href={run.url} target="_blank" rel="noreferrer" className="mono">
                        {run.url.replace(/^https?:\/\//, "").slice(0, 40)}
                      </a>
                    </div>
                    {run.detail && (
                      <p className="small muted" style={{ marginBottom: 4 }}>
                        {run.detail}
                      </p>
                    )}
                    {steps.length > 0 && (
                      <details>
                        <summary className="small" style={{ cursor: "pointer" }}>
                          Steps ({steps.length})
                        </summary>
                        <ul className="small">
                          {steps.map((step, index) => (
                            <li key={index}>{step}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {run.screenshot && (
                      <a href={run.screenshot} target="_blank" rel="noreferrer" className="small">
                        Screenshot ↗
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {request.validationEvidence.length > 0 && (
          <>
            <div className="panel-head" style={{ marginTop: 16 }}>
              <h4 style={{ margin: 0, fontSize: 13 }}>Sealed evidence</h4>
            </div>
            <ul className="agent-log">
              {request.validationEvidence.map((evidence) => (
                <li key={evidence.id}>
                  <span
                    className={`dot ${evidence.verdict === "validated" ? "done" : "error"}`}
                    aria-hidden
                  />
                  <div className="small">
                    <strong>{evidence.verdict}</strong> ·{" "}
                    {evidence.approvedAt
                      ? evidence.approvedAt.toISOString().slice(0, 10)
                      : "not approved"}{" "}
                    ·{" "}
                    <a href={`/api/validation-evidence/${evidence.id}`}>
                      Download pack ↗
                    </a>
                    {evidence.note && (
                      <div className="muted">{evidence.note}</div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <UatPanel
        requestId={request.id}
        payload={uatPack}
        defects={request.defects.map((defect) => ({
          id: defect.id,
          title: defect.title,
          severity: defect.severity,
          status: defect.status,
          steps: defect.steps,
          expected: defect.expected,
          actual: defect.actual,
          ownerName: defect.ownerName,
          createdAt: defect.createdAt.toISOString(),
        }))}
        model={
          uatArtefact && uatArtefact.model !== "template-fallback"
            ? uatArtefact.model
            : null
        }
        updatedAt={artefactStamp(uatArtefact)}
        canManage={canValidateDelivery}
        canTest={
          can.runPipeline(user.role) || can.runVerification(user.role)
        }
      />

      <div className="card">
        <div className="row">
          <h3 style={{ marginTop: 0, marginBottom: 0 }}>Design proposal</h3>
          {designProposal && (
            <span className="badge status">
              {designProposal.status} · v{designProposal.version}
            </span>
          )}
          <div className="spacer" />
          {designProposal?.baseVersionId && (
            <Link
              href={`/design?version=${designProposal.baseVersionId}`}
              className="small"
            >
              Base design truth →
            </Link>
          )}
          {designProposal && (
            <form action={createDesignProposal}>
              <input type="hidden" name="requestId" value={request.id} />
              <button className="btn secondary small" type="submit">
                Re-run proposal
              </button>
            </form>
          )}
          {designProposal &&
            designProposal.status !== "released" &&
            designProposal.status !== "rejected" && (
              <>
                {designProposal.status !== "approved" && (
                  <form action={decideDesignProposal}>
                    <input type="hidden" name="proposalId" value={designProposal.id} />
                    <input type="hidden" name="decision" value="approve" />
                    <button className="btn small" type="submit">
                      Approve proposal
                    </button>
                  </form>
                )}
                <form action={decideDesignProposal}>
                  <input type="hidden" name="proposalId" value={designProposal.id} />
                  <input type="hidden" name="decision" value="reject" />
                  <button className="btn secondary small" type="submit">
                    Reject
                  </button>
                </form>
              </>
            )}
        </div>
        {designProposal && designProposed ? (
          <>
            <p className="small muted">
              {designProposal.summary} Generated from this request on top of the
              code-derived design truth
              {designProposal.model === "fallback"
                ? " (deterministic fallback; the model was unavailable)."
                : "."}{" "}
              There is no manual editor; change the request or add a new story
              to change it.
            </p>
            {designDiff.length > 0 && (
              <ul className="small" style={{ paddingLeft: 18 }}>
                {designDiff.map((change, index) => (
                  <li key={`${change.target}-${index}`}>
                    <strong>{change.type}</strong> {change.target}
                    {change.detail ? ` — ${change.detail}` : ""}
                  </li>
                ))}
              </ul>
            )}
            <DesignPrototype
              screens={designProposed.screens}
              components={designProposed.components.map((component) => component.name)}
            />
            {designProposed.components.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <h4 className="small" style={{ margin: "0 0 6px" }}>
                  Components
                </h4>
                <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
                  {designProposed.components.map((component, index) => (
                    <li key={`${component.name}-${index}`}>
                      <strong>{component.change}</strong> {component.name}
                      {component.detail ? ` — ${component.detail}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {designProposed.flows.length > 0 && (
              <p className="small muted" style={{ marginBottom: 0 }}>
                Flows: {designProposed.flows.join(" · ")}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="small muted">
              A design proposal is generated from this request once the BRD is
              ready and a code baseline exists. If the baseline is missing, run
              it in <Link href="/connections">Connections</Link>. The proposal is
              read-only: the request text is the only design input.
            </p>
            <form action={createDesignProposal}>
              <input type="hidden" name="requestId" value={request.id} />
              <button className="btn secondary small" type="submit">
                Generate design proposal
              </button>
            </form>
          </>
        )}
      </div>

      {request.prototype && (
        <div className="card">
          <div className="row">
            <h3 style={{ marginTop: 0, marginBottom: 0 }}>Prototype</h3>
            <div className="spacer" />
            {canValidateDelivery && (
              <form action={regeneratePrototype}>
                <input type="hidden" name="requestId" value={request.id} />
                <button className="btn secondary small" type="submit">
                  Regenerate prototype
                </button>
              </form>
            )}
            <a
              href={`/api/prototypes/${request.prototype.id}`}
              target="_blank"
              rel="noreferrer"
              className="small"
            >
              Open full screen ↗
            </a>
          </div>
          <p className="small muted">
            A clickable draft of the change, generated from the brief. It runs
            sandboxed and cannot reach this workspace.
            {request.prototype.model ? ` · ${request.prototype.model}` : ""}
          </p>
          <iframe
            title="Clickable prototype"
            src={`/api/prototypes/${request.prototype.id}`}
            sandbox="allow-scripts allow-forms"
            style={{
              width: "100%",
              height: 560,
              border: "1px solid #e6e6e6",
              background: "#fff",
            }}
          />
        </div>
      )}

      <div className="card">
        <div className="row">
          <h3 style={{ marginTop: 0, marginBottom: 0 }}>Diagrams</h3>
          <div className="spacer" />
          <span className="small muted">Mermaid · renders in Jira, GitHub and Confluence</span>
          {canValidateDelivery && request.diagrams.length < DIAGRAM_SPECS.length && (
            <form action={generateMissingDiagrams} style={{ display: "inline" }}>
              <input type="hidden" name="requestId" value={request.id} />
              <button className="btn secondary small" type="submit">
                Generate missing
              </button>
            </form>
          )}
        </div>
        <p className="small muted">
          Process, journey, BPMN lanes, state, sequence, data, class, architecture,
          org chart, capability, scope and cross-org impact. They travel with the
          brief and the handover pack.
        </p>
        {request.diagrams.length === 0 && (
          <p className="small muted">No diagrams yet.</p>
        )}
          {request.diagrams.map((diagram) => (
            <details key={diagram.id} style={{ marginBottom: 8 }}>
              <summary className="small" style={{ cursor: "pointer" }}>
                <strong>{diagramLabel(diagram.kind)}</strong>
                {" — "}
                {diagram.title}
              </summary>
              {diagram.notes && (
                <p className="small muted" style={{ marginBottom: 4 }}>
                  {diagram.notes}
                </p>
              )}
              <pre style={{ whiteSpace: "pre-wrap" }}>{diagram.source}</pre>
              <p className="small muted" style={{ marginTop: 6 }}>
                v{diagram.version}
                {diagram.editedAt ? ` · edited ${formatDate(diagram.editedAt)}` : ""}
                {diagram.model ? ` · ${diagram.model}` : ""}
              </p>

              {canValidateDelivery && (
                <details style={{ marginTop: 6 }}>
                  <summary className="small" style={{ cursor: "pointer" }}>
                    Edit this diagram
                  </summary>
                  <form action={updateDiagram} className="stack" style={{ marginTop: 8 }}>
                    <input type="hidden" name="diagramId" value={diagram.id} />
                    <label className="small" htmlFor={`diagram-title-${diagram.id}`}>
                      Title
                    </label>
                    <input
                      id={`diagram-title-${diagram.id}`}
                      name="title"
                      className="form-input"
                      defaultValue={diagram.title}
                    />
                    <label className="small" htmlFor={`diagram-source-${diagram.id}`}>
                      Mermaid source
                    </label>
                    <textarea
                      id={`diagram-source-${diagram.id}`}
                      name="source"
                      className="mono"
                      defaultValue={diagram.source}
                      style={{ minHeight: 220 }}
                    />
                    <div>
                      <button className="btn small" type="submit">
                        Save as v{diagram.version + 1}
                      </button>
                    </div>
                  </form>
                  <form
                    action={promptEditDiagram}
                    className="row"
                    style={{ gap: 6, flexWrap: "wrap", marginTop: 10 }}
                  >
                    <input type="hidden" name="diagramId" value={diagram.id} />
                    <input
                      className="form-input"
                      name="instruction"
                      placeholder="Ask for a change, e.g. add an approval step"
                      required
                      style={{ flex: 1, minWidth: 220 }}
                    />
                    <button className="btn secondary small" type="submit">
                      Apply with AI
                    </button>
                  </form>
                </details>
              )}

              {diagram.versions.length > 0 && (
                <details style={{ marginTop: 6 }}>
                  <summary className="small" style={{ cursor: "pointer" }}>
                    History ({diagram.versions.length})
                  </summary>
                  <ul className="small" style={{ marginTop: 6 }}>
                    {diagram.versions.map((version) => (
                      <li key={version.id}>
                        v{version.version} · {formatDate(version.createdAt)}{" "}
                        {canValidateDelivery && (
                          <form action={restoreDiagramVersion} style={{ display: "inline" }}>
                            <input type="hidden" name="versionId" value={version.id} />
                            <button className="link-button" type="submit">
                              Restore
                            </button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </details>
          ))}
        </div>

      {showsDeliveryTeam && (
        <DeliveryTeamPanel
          requestId={request.id}
          status={request.status}
          tasks={deliveryTasks}
          productDecision={
            productDecision
              ? {
                  decision: productDecision.decision,
                  validatedAt: productDecision.validatedAt
                    ? productDecision.validatedAt.toISOString()
                    : null,
                }
              : null
          }
          canValidate={canValidateDelivery}
          teamValidatedAt={
            request.teamValidatedAt
              ? request.teamValidatedAt.toISOString()
              : null
          }
        />
      )}

      <ChangePackPanel
        requestId={request.id}
        payload={changePack}
        model={
          changePackArtefact && changePackArtefact.model !== "template-fallback"
            ? changePackArtefact.model
            : null
        }
        updatedAt={artefactStamp(changePackArtefact)}
        canManage={canValidateDelivery}
      />

      {tickets.length > 0 && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Delivery tickets</h3>
          <p className="small muted" style={{ margin: "4px 0 10px" }}>
            Epic → product ticket → design / backend / frontend{" "}
            {tickets.some((t) => t.kind === "devops") && "/ devops "}
            delivery tickets, filed in Jira.
          </p>
          <table>
            <tbody>
              {tickets.map((t) => (
                <tr key={t.id}>
                  <td className="small" style={{ width: 90 }}>
                    {TICKET_META[t.kind] ?? t.kind}
                    {t.needsHuman && (
                      <span className="badge bug" style={{ marginLeft: 6 }}>
                        human/MCP
                      </span>
                    )}
                  </td>
                  <td className="small">
                    {t.status === "created" && t.url ? (
                      <a href={t.url} target="_blank" rel="noreferrer">
                        {t.issueKey}
                      </a>
                    ) : t.status === "failed" ? (
                      <span className="muted">Failed{t.error ? ` — ${t.error}` : ""}</span>
                    ) : (
                      <span className="muted">{t.status}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {request.build && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Build</h3>
          <p>
            {request.build.summary} · branch{" "}
            <span className="mono">{request.build.branch}</span>
          </p>
          <pre>{request.build.diff}</pre>
        </div>
      )}

      {checks.map((c) => {
        const shots = parseArray(c.screenshots);
        return (
          <div className="card" key={c.id}>
            <h3 style={{ marginTop: 0 }}>{CHECK_META[c.kind] ?? c.kind}</h3>
            <p>
              <span className={`badge ${c.passed ? "feature" : "bug"}`}>
                {c.passed ? "PASSED" : "FAILED"}
              </span>{" "}
              {c.summary}
            </p>
            <pre>{parseArray(c.output).join("\n")}</pre>
            {shots.length > 0 && (
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                {shots.map((src) => (
                  <a key={src} href={src} target="_blank" rel="noreferrer">
                    <img
                      src={src}
                      alt="verification screenshot"
                      style={{
                        maxWidth: 220,
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                      }}
                    />
                  </a>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {request.pullReq && (
        <div className="card" style={{ borderColor: "var(--accent-2)" }}>
          <h3 style={{ marginTop: 0 }}>Pull request</h3>
          <p>
            <a href={request.pullReq.url} target="_blank" rel="noreferrer">
              {request.pullReq.title}
            </a>
          </p>
        </div>
      )}

      {/* Activity log */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Activity</h3>
        <table>
          <tbody>
            {request.events.map((e) => (
              <tr key={e.id}>
                <td className="small muted mono" style={{ width: 120 }}>
                  {e.stage}
                </td>
                <td className="small" style={{ color: e.level === "error" ? "var(--danger)" : undefined }}>
                  {e.message}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </main>
    </div>
  );
}
