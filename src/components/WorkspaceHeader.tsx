import Link from "next/link";
import type { ReactNode } from "react";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { getWorkspaceAiSettings } from "@/lib/ai/workspace-ai";
import { listWorkspaceOutputs, syncComplete } from "@/lib/sync";
import { WorkspaceInfoDialog } from "@/components/WorkspaceInfoDialog";
import { NAV_LINKS, OUTPUT_LINKS } from "@/components/workspace-nav";

/**
 * Page-level workspace identity: the workspace name is the main heading of
 * the page, with the workspace info dialog right beside it. The sidebar below
 * only holds the feature list.
 */
export async function WorkspaceHeader({
  activeId,
  compact = false,
  actions,
}: {
  activeId?: string;
  compact?: boolean;
  actions?: ReactNode;
}) {
  const user = await requireUser();
  const [company, outputs, aiSettings] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        githubConnected: true,
        githubDefaultRepo: true,
      },
    }),
    listWorkspaceOutputs(user.companyId).catch(() => []),
    getWorkspaceAiSettings(user.companyId).catch(() => null),
  ]);
  const nextPath = activeId ? `/requests/${activeId}` : "/dashboard";
  const synced = Boolean(company?.githubDefaultRepo) && syncComplete(outputs);
  const canManageAi = can.manageCompany(user.role);

  const infoDialog = (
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
  );

  const prioritiesLink = (
    <Link href="/priorities" className="ws-priorities-link" data-tip="Priorities & all features">
      Priorities
    </Link>
  );

  if (compact) {
    return (
      <div className="ws-workspace-head ws-workspace-head-compact">
        <span className="ws-workspace-compact-label">{company?.name ?? "Workspace"}</span>
        {infoDialog}
        {prioritiesLink}
        {actions}
      </div>
    );
  }

  return (
    <div className="ws-workspace-head">
      <div className="ws-workspace-copy">
        <p className="ws-workspace-kicker">Workspace</p>
        <div className="ws-workspace-title-row">
          <form action="/api/workspace/rename" method="post" className="ws-workspace-rename">
            <input type="hidden" name="next" value={nextPath} />
            <input
              name="name"
              defaultValue={company?.name ?? "Workspace"}
              aria-label="Workspace name"
              className="ws-title-input ws-workspace-name"
              data-tip="Rename workspace"
              data-tip-pos="bottom"
            />
          </form>
          {infoDialog}
          {prioritiesLink}
          {actions}
        </div>
      </div>
    </div>
  );
}
