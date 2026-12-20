import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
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
        select: { stage: true, message: true, level: true },
      },
    },
  });
  if (!request) notFound();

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
  const errorEvent = request.events.find((event) => event.level === "error") ?? null;

  return (
    <div className="ws-chat">
      {repoReady && syncReady && (generating || shouldKickoff) && <AutoRefresh />}
      <WorkspaceSidebar activeId={request.id} />
      <main className="ws-chat-main">
        <div className="ws-chat-head">
          <p className="eyebrow" style={{ margin: 0 }}>Feature</p>
          <h1 className="ws-chat-title">{request.title}</h1>
        </div>

        {!repoReady ? (
          <div className="notice ws-chat-lock">
            <strong>Connect a repository first.</strong> Choose a GitHub repository in
            Settings before this feature can be generated.
            <div style={{ marginTop: 12 }}>
              <Link href="/settings#github" className="btn small">
                Connect repository
              </Link>
            </div>
          </div>
        ) : !syncReady ? (
          <div className="notice ws-chat-lock">
            <strong>Complete Sync first.</strong> Sync the repository baseline in Settings
            before this feature can be generated.
            <div style={{ marginTop: 12 }}>
              <Link href="/settings#sync" className="btn small">
                Open Sync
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
                <div>
                  <strong style={{ fontWeight: 600 }}>Generating proposed changes…</strong>
                  <p className="small muted" style={{ margin: "2px 0 0" }}>
                    {stageCopy(request.status)}
                  </p>
                </div>
              </div>
              <div className="ws-indeterminate" aria-hidden>
                <span />
              </div>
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
                    ) : (
                      <span className="small muted">
                        {failed ? "Not generated" : "Generating…"}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        </>
        )}

      </main>
    </div>
  );
}
