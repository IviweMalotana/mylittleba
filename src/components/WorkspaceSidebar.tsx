import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { deleteRequest } from "@/app/actions/requests";

function statusDot(status: string): string {
  if (status === "DONE" || status === "READY_FOR_DEV") return "done";
  if (status === "FAILED" || status === "REJECTED") return "error";
  if (status === "AWAITING_APPROVAL" || status === "AWAITING_TEAM_VALIDATION") return "waiting";
  return "running";
}

/**
 * Left-hand feature list for the Workspace chat shell. Every request the
 * workspace has filed appears here, newest first, so a newly submitted feature
 * shows up immediately and selecting one opens its full change bundle.
 */
export async function WorkspaceSidebar({ activeId }: { activeId?: string }) {
  const user = await requireUser();
  const [company, requests] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { name: true },
    }),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, status: true },
    }),
  ]);
  const nextPath = activeId ? `/requests/${activeId}` : "/dashboard";
  const canDelete = can.runPipeline(user.role) || can.manageCompany(user.role);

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

      <div className="ws-side-foot">
        <Link href="/settings" className="ws-side-foot-link">
          Settings
        </Link>
        <Link href="/settings#sync" className="ws-side-foot-link">
          Sync outputs
        </Link>
      </div>
    </aside>
  );
}
