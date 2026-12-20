import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewRequestChat } from "@/components/NewRequestChat";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { features } from "@/lib/env";
import { ensureReposBackfilled, listCompanyRepos } from "@/lib/repos";
import {
  SYNC_ACTIVITY,
  listWorkspaceOutputs,
  overallProgress,
  syncComplete,
} from "@/lib/sync";

export const dynamic = "force-dynamic";

export default async function Workspace(
  props: {
    searchParams?: Promise<{ title?: string; description?: string; bug?: string; sync?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: {
      name: true,
      githubConnected: true,
      githubDefaultRepo: true,
    },
  });

  if (company?.githubConnected) {
    await ensureReposBackfilled({
      id: user.companyId,
      githubDefaultRepo: company.githubDefaultRepo,
    });
  }

  const [repos, outputs] = await Promise.all([
    listCompanyRepos(user.companyId),
    listWorkspaceOutputs(user.companyId),
  ]);
  const names = repos.map((repo) => repo.fullName);
  const activeRepo =
    company?.githubDefaultRepo && names.includes(company.githubDefaultRepo)
      ? company.githubDefaultRepo
      : names[0] ?? null;
  const needsRepo = !company?.githubConnected || !company?.githubDefaultRepo;
  const syncRequired = !needsRepo;
  const locked = syncRequired && !syncComplete(outputs);
  const syncRunning = outputs.some((output) => output.isRunning);
  const activeStep = outputs.find((output) => output.status === "running") ?? null;
  const syncPercent = overallProgress(outputs);
  const initialMessage = [searchParams?.title, searchParams?.description ?? searchParams?.bug]
    .filter(Boolean)
    .join("\n\n");

  return (
    <div className="ws-chat">
      {locked && syncRunning && <AutoRefresh />}
      <WorkspaceSidebar />
      <main className="ws-chat-main">
        <div className="ws-chat-head">
          <p className="eyebrow" style={{ margin: 0 }}>Add feature</p>
          <h1>What are we changing?</h1>
        </div>

        {searchParams?.sync && (
          <p className="error" style={{ marginBottom: 16 }}>
            {searchParams.sync === "required"
              ? "Complete Sync before running agents."
              : searchParams.sync}
          </p>
        )}

        {needsRepo ? (
          <div className="notice ws-chat-lock">
            <strong>Connect a repository first.</strong> Choose a GitHub repository in
            Settings before new features can be generated.
            <div style={{ marginTop: 12 }}>
              <Link href="/settings#github" className="btn small">
                Connect repository
              </Link>
            </div>
          </div>
        ) : locked ? (
          syncRunning ? (
            <div className="notice ws-chat-lock">
              <strong>
                Sync is running —{" "}
                {activeStep ? SYNC_ACTIVITY[activeStep.kind] : "Starting..."}
              </strong>
              <p className="small" style={{ margin: "8px 0 10px" }}>
                New features unlock automatically when the baseline finishes. This
                page refreshes as each step completes.
              </p>
              <div
                role="progressbar"
                aria-valuenow={syncPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                style={{ height: 5, width: "100%", background: "#ececec", overflow: "hidden" }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${syncPercent}%`,
                    background: "#555",
                    transition: "width .4s ease",
                  }}
                />
              </div>
              <div className="row" style={{ gap: 10, marginTop: 12, alignItems: "center" }}>
                <span className="small muted">{syncPercent}% complete</span>
                <div className="spacer" />
                <Link href="/settings#sync" className="btn secondary small">
                  View full progress
                </Link>
              </div>
            </div>
          ) : (
            <div className="notice ws-chat-lock">
              <strong>Complete Sync first.</strong> The workspace needs its baseline
              code, design, UMLs, stories, tests, release notes and bugs from your
              repository before new features can be filed.
              <div style={{ marginTop: 12 }}>
                <Link href="/settings#sync" className="btn small">
                  {outputs.some((output) => output.isDone || output.everDone)
                    ? "Finish Sync"
                    : "Open Sync"}
                </Link>
              </div>
            </div>
          )
        ) : (
          <NewRequestChat
            defaultRepo={activeRepo}
            deepgramEnabled={features.deepgram}
            initialMessage={initialMessage}
          />
        )}
      </main>
    </div>
  );
}
