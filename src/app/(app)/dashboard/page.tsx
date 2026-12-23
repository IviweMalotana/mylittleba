import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewRequestChat } from "@/components/NewRequestChat";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { features } from "@/lib/env";
import { ensureReposBackfilled, listCompanyRepos } from "@/lib/repos";
import { listUserRepos } from "@/lib/github";
import { getCompanyGithubToken } from "@/lib/github-token";
import {
  SYNC_ACTIVITY,
  listWorkspaceOutputs,
  overallProgress,
  syncComplete,
} from "@/lib/sync";

export const dynamic = "force-dynamic";

export default async function Workspace(
  props: {
    searchParams?: Promise<{ title?: string; description?: string; bug?: string; sync?: string; error?: string }>;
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

  const githubConnected = Boolean(company?.githubConnected);
  const repoChosen = Boolean(company?.githubDefaultRepo);
  const synced = syncComplete(outputs);
  const syncRunning = outputs.some((output) => output.isRunning);
  const activeStep = outputs.find((output) => output.status === "running") ?? null;
  const failedStep = [...outputs].reverse().find((output) => output.status === "error") ?? null;
  const syncPercent = overallProgress(outputs);
  const anyDone = outputs.some((output) => output.isDone || output.everDone);
  const manage = user.role === "OWNER" || user.role === "ADMIN";
  const initialMessage = [searchParams?.title, searchParams?.description ?? searchParams?.bug]
    .filter(Boolean)
    .join("\n\n");

  let repoOptions: string[] = [];
  if (githubConnected && !repoChosen) {
    try {
      const token = await getCompanyGithubToken(user.companyId);
      if (token) {
        const remote = await listUserRepos(token);
        repoOptions = remote.map((repo) => repo.fullName).sort((a, b) => a.localeCompare(b));
      }
    } catch {
      repoOptions = [];
    }
    if (repoOptions.length === 0) repoOptions = [...names].sort((a, b) => a.localeCompare(b));
  }

  const stage = !githubConnected ? "connect" : !repoChosen ? "repo" : !synced ? "sync" : "ready";
  const eyebrow = stage === "ready" ? "Add feature" : "Workspace setup";
  const heading =
    stage === "connect"
      ? "Connect GitHub"
      : stage === "repo"
        ? "Select a repository"
        : stage === "sync"
          ? "Sync workspace"
          : "What are we changing?";

  return (
    <div className="ws-shell">
      <WorkspaceHeader />
      <div className="ws-chat">
      {stage === "sync" && syncRunning && <AutoRefresh intervalMs={2500} />}
      <WorkspaceSidebar />
      <main className="ws-chat-main">
        {stage !== "ready" && (
          <div className="ws-chat-head">
            <p className="eyebrow" style={{ margin: 0 }}>{eyebrow}</p>
            <h1>{heading}</h1>
          </div>
        )}

        {searchParams?.error && (
          <p className="error" style={{ marginBottom: 16 }}>
            {searchParams.error}
          </p>
        )}
        {searchParams?.sync && (
          <p className="error" style={{ marginBottom: 16 }}>
            {searchParams.sync === "required"
              ? "Complete Sync before running agents."
              : searchParams.sync}
          </p>
        )}

        {stage === "connect" && (
          <div className="notice ws-chat-lock">
            <strong>Connect GitHub first.</strong>
            {manage && features.github ? (
              <div style={{ marginTop: 12 }}>
                <a href="/api/oauth/github/start?next=/dashboard" className="btn small">
                  Connect GitHub
                </a>
              </div>
            ) : (
              <p className="small muted" style={{ margin: "8px 0 0" }}>
                Ask an owner or admin to connect GitHub.
              </p>
            )}
          </div>
        )}

        {stage === "repo" && (
          <div className="notice ws-chat-lock">
            <strong>Select the repository for this workspace.</strong>
            {manage && repoOptions.length > 0 ? (
              <form
                action="/api/workspace/repo"
                method="post"
                className="row"
                style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}
              >
                <input type="hidden" name="next" value="/dashboard" />
                <select
                  name="repoFullName"
                  required
                  defaultValue=""
                  aria-label="Repository"
                  className="form-input"
                  style={{ maxWidth: 360 }}
                >
                  <option value="" disabled>
                    Choose a repository…
                  </option>
                  {repoOptions.map((fullName) => (
                    <option key={fullName} value={fullName}>
                      {fullName}
                    </option>
                  ))}
                </select>
                <button className="btn small" type="submit">
                  Use repository
                </button>
              </form>
            ) : (
              <p className="small muted" style={{ margin: "8px 0 0" }}>
                No repositories available to select.
              </p>
            )}
          </div>
        )}

        {stage === "sync" && (
          <div className="notice ws-chat-lock">
            {syncRunning ? (
              <>
                <strong>
                  Syncing — {activeStep ? SYNC_ACTIVITY[activeStep.kind] : "Starting..."}
                </strong>
                <div
                  role="progressbar"
                  aria-valuenow={syncPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  style={{ height: 5, width: "100%", background: "#ececec", overflow: "hidden", marginTop: 12 }}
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
                <div className="row" style={{ gap: 10, marginTop: 10, alignItems: "center" }}>
                  <span className="small muted">{syncPercent}% complete</span>
                </div>
              </>
            ) : (
              <>
                <strong>
                  {failedStep
                    ? `${failedStep.kind} failed${failedStep.error ? `: ${failedStep.error}` : "."}`
                    : anyDone
                      ? "Finish syncing the workspace baseline."
                      : "Sync the workspace to generate its baseline files."}
                </strong>
                <div style={{ marginTop: 12 }}>
                  <form action="/api/workspace/sync" method="post">
                    <input type="hidden" name="mode" value="all" />
                    <input type="hidden" name="next" value="/dashboard" />
                    <button className="btn small" type="submit" disabled={!manage}>
                      {anyDone ? "Sync everything again" : "Sync everything"}
                    </button>
                  </form>
                </div>
              </>
            )}
          </div>
        )}

        {stage === "ready" && (
          <NewRequestChat
            defaultRepo={activeRepo}
            deepgramEnabled={features.deepgram}
            initialMessage={initialMessage}
          />
        )}
      </main>
      </div>
    </div>
  );
}
