import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { DeleteRequestButton } from "@/components/DeleteRequestButton";
import { listWorkspaceOutputs, syncComplete } from "@/lib/sync";

function statusDot(status: string): string {
  if (status === "DONE" || status === "READY_FOR_DEV") return "done";
  if (status === "FAILED" || status === "REJECTED") return "error";
  if (status === "AWAITING_APPROVAL" || status === "AWAITING_TEAM_VALIDATION") return "waiting";
  return "running";
}

/** Sidebar labels stay scannable: one short line, full prompt on hover. */
function shortFeatureTitle(title: string, description: string): string {
  const clean = (title || description).replace(/\s+/g, " ").trim();
  if (clean.length <= 52) return clean;
  const cut = clean.slice(0, 50);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 28 ? cut.slice(0, lastSpace) : cut).replace(/[,.;:\s]+$/, "")}…`;
}

/**
 * Left-hand feature list for the Workspace chat shell. The workspace heading
 * and info dialog sit above the two-column shell in WorkspaceHeader.
 */
export async function WorkspaceSidebar({ activeId }: { activeId?: string }) {
  const user = await requireUser();
  const [company, requests, outputs] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        githubConnected: true,
        githubDefaultRepo: true,
      },
    }),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, description: true, status: true },
    }),
    listWorkspaceOutputs(user.companyId).catch(() => []),
  ]);
  const nextPath = activeId ? `/requests/${activeId}` : "/dashboard";
  const canDelete = can.runPipeline(user.role) || can.manageCompany(user.role);
  const synced = Boolean(company?.githubDefaultRepo) && syncComplete(outputs);

  return (
    <aside className="ws-side" aria-label="Features">
      <div className="ws-side-head">
        <Link
          href="/dashboard"
          className="btn small ws-side-new"
          data-tip="Start a new feature request"
        >
          New feature
        </Link>
      </div>

      <div className="ws-side-scroll">
        <p className="ws-side-label ws-side-label-split">
          <span>Features</span>
          {!synced && <span className="ws-side-label-note">Last Repo Synced</span>}
        </p>
        {requests.length === 0 ? (
          <p className="small muted ws-side-empty">No features yet.</p>
        ) : (
          <nav className="ws-side-list">
            {requests.map((request) => {
              const active = request.id === activeId;
              const fullText =
                (request.description || request.title).replace(/\s+/g, " ").trim() ||
                request.title;
              const displayText = shortFeatureTitle(request.title, request.description);
              return (
                <div key={request.id} className={`ws-side-row${active ? " active" : ""}`}>
                  <Link
                    href={`/requests/${request.id}`}
                    className={`ws-side-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={fullText}
                  >
                    <span className={`ws-side-dot ${statusDot(request.status)}`} aria-hidden />
                    <span className="ws-side-title">{displayText}</span>
                  </Link>
                  {canDelete && (
                    <DeleteRequestButton
                      requestId={request.id}
                      next={nextPath}
                      title={request.title}
                      className="ws-side-delete"
                      ariaLabel={`Delete ${request.title}`}
                    />
                  )}
                </div>
              );
            })}
          </nav>
        )}
      </div>
    </aside>
  );
}
