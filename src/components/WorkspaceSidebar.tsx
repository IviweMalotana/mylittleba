import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { DeleteRequestButton } from "@/components/DeleteRequestButton";
import { type WorkspaceIconName } from "@/components/WorkspaceIcons";
import { WorkspaceInfoDialog } from "@/components/WorkspaceInfoDialog";
import { getWorkspaceAiSettings } from "@/lib/ai/workspace-ai";
import { listWorkspaceOutputs, syncComplete } from "@/lib/sync";

function statusDot(status: string): string {
  if (status === "DONE" || status === "READY_FOR_DEV") return "done";
  if (status === "FAILED" || status === "REJECTED") return "error";
  if (status === "AWAITING_APPROVAL" || status === "AWAITING_TEAM_VALIDATION") return "waiting";
  return "running";
}

const OUTPUT_LINKS: Array<{ kind: string; label: string; icon: WorkspaceIconName }> = [
  { kind: "code", label: "Code", icon: "code" },
  { kind: "design", label: "Design", icon: "design" },
  { kind: "uml", label: "UMLs", icon: "uml" },
  { kind: "stories", label: "User stories", icon: "stories" },
  { kind: "tests", label: "Tests", icon: "tests" },
  { kind: "release", label: "Release notes", icon: "release" },
  { kind: "bugs", label: "Bugs", icon: "bugs" },
];

const NAV_LINKS: Array<{ href: string; label: string; icon: WorkspaceIconName }> = [
  { href: "/settings", label: "Settings", icon: "settings" },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/activity", label: "Activity", icon: "activity" },
  { href: "/delivery", label: "Delivery", icon: "delivery" },
  { href: "/requirements", label: "Requirements", icon: "requirements" },
];

/**
 * Left-hand feature list for the Workspace chat shell. The workspace name and
 * quick nav sit at the top; outputs, the connected repo and full navigation
 * live in the workspace info dialog so the sidebar stays focused on features.
 */
export async function WorkspaceSidebar({ activeId }: { activeId?: string }) {
  const user = await requireUser();
  const [company, requests, outputs, aiSettings] = await Promise.all([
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
    getWorkspaceAiSettings(user.companyId).catch(() => null),
  ]);
  const nextPath = activeId ? `/requests/${activeId}` : "/dashboard";
  const canDelete = can.runPipeline(user.role) || can.manageCompany(user.role);
  const canManageAi = can.manageCompany(user.role);
  const synced =
    Boolean(company?.githubDefaultRepo) && syncComplete(outputs);

  return (
    <aside className="ws-side" aria-label="Features">
      <div className="ws-side-head">
        <div className="ws-side-head-row">
          <form action="/api/workspace/rename" method="post" className="ws-side-rename">
            <input type="hidden" name="next" value={nextPath} />
            <input
              name="name"
              defaultValue={company?.name ?? "Workspace"}
              aria-label="Workspace name"
              className="ws-title-input ws-side-name"
              data-tip="Rename workspace"
              data-tip-pos="bottom"
            />
          </form>
          <WorkspaceInfoDialog
            workspaceName={company?.name ?? "Workspace"}
            repoFullName={company?.githubDefaultRepo ?? null}
            githubConnected={Boolean(company?.githubConnected)}
            synced={synced}
            outputs={OUTPUT_LINKS.map((item) => ({
              ...item,
              href: `/workspace/outputs/${item.kind}`,
            }))}
            navItems={NAV_LINKS}
            aiSettings={
              aiSettings ?? {
                mode: "default",
                provider: "deepseek",
                hasKey: false,
                baseUrl: "",
                model: "",
                defaultModel: "deepseek-flash",
                defaultBaseUrl: "https://api.deepseek.com",
              }
            }
            canManageAi={canManageAi}
          />
        </div>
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
    </aside>
  );
}
