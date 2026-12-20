import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { deleteRequest } from "@/app/actions/requests";
import { AutoRefresh } from "@/components/AutoRefresh";
import {
  SYNC_ACTIVITY,
  listWorkspaceOutputs,
  overallProgress,
  syncComplete,
} from "@/lib/sync";

function statusDot(status: string): string {
  if (status === "DONE" || status === "READY_FOR_DEV") return "done";
  if (status === "FAILED" || status === "REJECTED") return "error";
  if (status === "AWAITING_APPROVAL" || status === "AWAITING_TEAM_VALIDATION") return "waiting";
  return "running";
}

const OUTPUT_LINKS: Array<{ kind: string; label: string }> = [
  { kind: "code", label: "Code" },
  { kind: "design", label: "Design" },
  { kind: "uml", label: "UMLs" },
  { kind: "stories", label: "User stories" },
  { kind: "tests", label: "Tests" },
  { kind: "release", label: "Release notes" },
  { kind: "bugs", label: "Bugs" },
];

/**
 * Left-hand feature list for the Workspace chat shell. Every request the
 * workspace has filed appears here, newest first. The footer is the GitHub
 * connection + Sync control: connect, choose repo, sync with live progress,
 * then show the chosen repo and output links in one place.
 */
export async function WorkspaceSidebar({ activeId }: { activeId?: string }) {
  const user = await requireUser();
  const [company, requests, outputs] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        githubConnected: true,
        githubDefaultRepo: true,
      },
    }),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, status: true },
    }),
    listWorkspaceOutputs(user.companyId).catch(() => []),
  ]);
  const nextPath = activeId ? `/requests/${activeId}` : "/dashboard";
  const canDelete = can.runPipeline(user.role) || can.manageCompany(user.role);
  const manage = can.manageCompany(user.role);
  const repoReady = Boolean(company?.githubConnected && company?.githubDefaultRepo);
  const synced = repoReady && syncComplete(outputs);
  const syncing = outputs.some((output) => output.isRunning);
  const activeStep = outputs.find((output) => output.status === "running") ?? null;
  const progress = overallProgress(outputs);
  const anyDone = outputs.some((output) => output.isDone || output.everDone);

  return (
    <aside className="ws-side" aria-label="Features">
      <div className="ws-side-head">
        <form action="/api/workspace/rename" method="post" className="ws-side-rename">
          <input type="hidden" name="next" value={nextPath} />
          <input
            name="name"
            defaultValue={company?.name ?? "Workspace"}
            aria-label="Workspace name"
            title="Edit workspace name and press Enter to save"
            className="ws-title-input ws-side-name"
          />
        </form>
        <Link href="/dashboard" className="btn small ws-side-new">
          New feature
        </Link>
      </div>

      <div className="ws-side-scroll">
        <p className="ws-side-label">Features</p>
        {requests.length === 0 ? (
          <p className="small muted ws-side-empty">No features yet.</p>
        ) : (
          <nav className="ws-side-list">
            {requests.map((request) => {
              const active = request.id === activeId;
              return (
                <div key={request.id} className={`ws-side-row${active ? " active" : ""}`}>
                  <Link
                    href={`/requests/${request.id}`}
                    className={`ws-side-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={request.title}
                  >
                    <span className={`ws-side-dot ${statusDot(request.status)}`} aria-hidden />
                    <span className="ws-side-title">{request.title}</span>
                  </Link>
                  {canDelete && (
                    <form action={deleteRequest} className="ws-side-delete-form">
                      <input type="hidden" name="requestId" value={request.id} />
                      <input type="hidden" name="next" value={nextPath} />
                      <button
                        type="submit"
                        className="ws-side-delete"
                        aria-label={`Delete ${request.title}`}
                        title="Delete request"
                      >
                        ×
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </nav>
        )}
      </div>

      <div className="ws-side-conn">
        <p className="ws-side-label">GitHub</p>
        {!company?.githubConnected ? (
          <>
            <p className="small muted ws-side-conn-text">Not connected</p>
            {manage && (
              <a href="/api/oauth/github/start?next=/dashboard" className="btn small ws-side-new">
                Connect GitHub
              </a>
            )}
          </>
        ) : !company.githubDefaultRepo ? (
          <>
            <p className="small muted ws-side-conn-text">No repository</p>
            {manage && (
              <Link href="/settings#github" className="btn small ws-side-new">
                Choose repository
              </Link>
            )}
          </>
        ) : !synced ? (
          <>
            <div className="small ws-side-repo">{company.githubDefaultRepo}</div>
            {syncing ? (
              <>
                <p className="small muted ws-side-conn-text">
                  {activeStep ? SYNC_ACTIVITY[activeStep.kind] : "Starting..."}
                </p>
                <div
                  role="progressbar"
                  aria-valuenow={progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="ws-side-progress"
                >
                  <span style={{ width: `${progress}%` }} />
                </div>
                <div className="small muted ws-side-conn-text">{progress}%</div>
                <AutoRefresh intervalMs={2500} />
              </>
            ) : (
              <>
                <p className="small muted ws-side-conn-text">
                  {anyDone ? "Sync incomplete" : "Not synced"}
                </p>
                {manage && (
                  <form action="/api/workspace/sync" method="post">
                    <input type="hidden" name="mode" value="all" />
                    <input type="hidden" name="next" value={nextPath} />
                    <button className="btn small ws-side-new" type="submit">
                      Sync everything
                    </button>
                  </form>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <div className="small ws-side-repo">{company.githubDefaultRepo}</div>
            <p className="small muted ws-side-conn-text">Synced</p>
            <details className="ws-side-outputs">
              <summary className="ws-side-outputs-btn">View outputs</summary>
              <div className="ws-side-output-links">
                {OUTPUT_LINKS.map((item) => (
                  <Link key={item.kind} href={`/workspace/outputs/${item.kind}`}>
                    {item.label}
                  </Link>
                ))}
              </div>
            </details>
          </>
        )}
      </div>
    </aside>
  );
}
