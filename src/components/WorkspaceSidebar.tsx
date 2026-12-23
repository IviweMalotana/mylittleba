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
 * Left-hand feature list for the Workspace chat shell. The footer appears only
 * once the workspace has a synced repository: output links above the connected
 * repo name, all one click away.
 */
export async function WorkspaceSidebar({ activeId }: { activeId?: string }) {
  const user = await requireUser();
  const [company, requests, outputs] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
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
  const synced =
    Boolean(company?.githubDefaultRepo) && syncComplete(outputs);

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

      {synced && (
        <div className="ws-side-conn">
          <div className="ws-side-output-links ws-side-output-links-open">
            {OUTPUT_LINKS.map((item) => (
              <Link key={item.kind} href={`/workspace/outputs/${item.kind}`}>
                {item.label}
              </Link>
            ))}
          </div>
          <div className="ws-side-repo">{company?.githubDefaultRepo}</div>
        </div>
      )}
      <nav className="ws-side-nav" aria-label="Workspace navigation">
        <Link href="/settings">Settings</Link>
        <Link href="/inbox">Inbox</Link>
        <Link href="/activity">Activity</Link>
        <Link href="/delivery">Delivery</Link>
        <Link href="/requirements">Requirements</Link>
      </nav>
    </aside>
  );
}
