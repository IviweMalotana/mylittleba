import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { countAttention } from "@/lib/attention";
import { db } from "@/lib/db";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NewRequestChat } from "@/components/NewRequestChat";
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

  const [repos, outputs, requests, attentionCount] = await Promise.all([
    listCompanyRepos(user.companyId),
    listWorkspaceOutputs(user.companyId),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        status: true,
        updatedAt: true,
        productDecision: { select: { decision: true } },
      },
    }),
    countAttention(user.companyId).catch(() => 0),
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
      <div className="ws-home">
      {stage === "sync" && syncRunning && <AutoRefresh intervalMs={2500} />}
      <main className="ws-home-main">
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
          <>
            <div className="ws-home-composer">
              <NewRequestChat
                defaultRepo={activeRepo}
                deepgramEnabled={features.deepgram}
                initialMessage={initialMessage}
              />
            </div>
            <div className="ws-home-grid">
              <section className="panel ws-home-card">
                <div className="panel-head">
                  <div>
                    <h2>Roadmap snapshot</h2>
                    <p>Where the workspace's features sit today.</p>
                  </div>
                  <Link href="/priorities" className="btn secondary small">Open priorities</Link>
                </div>
                <div className="panel-body ws-home-stats">
                  {[
                    ["NOW", requests.filter((r) => r.productDecision?.decision === "NOW").length],
                    ["NEXT", requests.filter((r) => r.productDecision?.decision === "NEXT").length],
                    ["Needs review", requests.filter((r) => !r.productDecision || r.productDecision.decision === "REVIEW").length],
                    ["Total features", requests.length],
                  ].map(([label, value]) => (
                    <div key={String(label)} className="ws-home-stat">
                      <span>{label}</span>
                      <strong>{value}</strong>
                    </div>
                  ))}
                </div>
              </section>
              <section className="panel ws-home-card">
                <div className="panel-head">
                  <div>
                    <h2>Needs attention</h2>
                    <p>Work waiting on a person.</p>
                  </div>
                  <Link href="/inbox" className="btn secondary small">Open inbox</Link>
                </div>
                <div className="panel-body ws-home-attention">
                  <div className="ws-home-stat">
                    <span>Requests waiting</span>
                    <strong>{attentionCount}</strong>
                  </div>
                  <div className="ws-home-attention-links">
                    <Link href="/delivery" className="ws-home-attention-link">
                      <span>Delivery board</span>
                      <span aria-hidden="true">→</span>
                    </Link>
                    <Link href="/library" className="ws-home-attention-link">
                      <span>Library &amp; baseline</span>
                      <span aria-hidden="true">→</span>
                    </Link>
                  </div>
                </div>
              </section>
              <section className="panel ws-home-card ws-home-recent">
                <div className="panel-head">
                  <div>
                    <h2>Recent features</h2>
                    <p>Open a feature to continue discovery or review its outputs.</p>
                  </div>
                  <Link href="/priorities" className="btn secondary small">All features</Link>
                </div>
                <div className="panel-body">
                  {requests.length === 0 ? (
                    <p className="small muted" style={{ margin: 0 }}>No features yet ? start one with the composer above.</p>
                  ) : (
                    <div className="ws-home-feature-list">
                      {requests.slice(0, 6).map((feature) => (
                        <Link key={feature.id} href={`/requests/${feature.id}`} className="ws-home-feature">
                          <span className="ws-home-feature-title">{feature.title}</span>
                          <span className="badge">
                            {feature.productDecision?.decision === "NOW"
                              ? "NOW"
                              : feature.productDecision?.decision === "NEXT"
                                ? "NEXT"
                                : feature.productDecision?.decision === "LATER"
                                  ? "LATER"
                                  : feature.productDecision?.decision === "NO"
                                    ? "NO"
                                    : "Needs review"}
                          </span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
      </main>
      </div>
    </div>
  );
}
