import { requireUser } from "@/lib/guards";
import { listAttention } from "@/lib/attention";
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
import { OUTPUT_GROUP_ORDER, OUTPUT_GROUPS, outputGroupForKind } from "@/lib/output-groups";
import { featureChangeKindLabel } from "@/lib/feature-changes";
import { WorkspaceChat, type ChatFeature, type ChatOutputItem } from "@/components/WorkspaceChat";

export const dynamic = "force-dynamic";

const CHANGE_KINDS = ["code", "design", "uml", "stories", "tests", "release", "bugs"] as const;

const BA_OUTPUTS: Array<{ kind: string; label: string; href: string }> = [
  { kind: "ba-business-case", label: "Business case", href: "/ba/business-case" },
  { kind: "ba-measurement", label: "Measurement plan", href: "/ba/measurement" },
  { kind: "ba-compliance", label: "Compliance & risk", href: "/ba/compliance" },
  { kind: "ba-adoption", label: "Change & adoption", href: "/ba/adoption" },
  { kind: "ba-systems", label: "Systems & process", href: "/ba/systems" },
  { kind: "ba-uat", label: "UAT pack", href: "/ba/uat" },
];

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export default async function Workspace(props: {
  searchParams?: Promise<{
    title?: string;
    description?: string;
    bug?: string;
    sync?: string;
    error?: string;
    feature?: string;
  }>;
}) {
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

  const [repos, outputs, requests, alerts, unreadNotifications] = await Promise.all([
    listCompanyRepos(user.companyId),
    listWorkspaceOutputs(user.companyId),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        discoveryState: true,
        discoveryTurns: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            role: true,
            content: true,
            reason: true,
            options: true,
            recommendation: true,
          },
        },
        featureChanges: { select: { kind: true, summary: true } },
        artefacts: { select: { kind: true } },
      },
    }),
    listAttention(user.companyId).catch(() => []),
    db.notification
      .findMany({
        where: { companyId: user.companyId, readAt: null },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { id: true, title: true, body: true, href: true },
      })
      .catch(() => []),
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

  const ready = stage === "ready";
  const chatFeatures: ChatFeature[] = requests.map((row) => {
    const changeByKind = new Map(row.featureChanges.map((item) => [item.kind, item]));
    const outputs: ChatOutputItem[] = [
      ...CHANGE_KINDS.map((kind) => {
        const change = changeByKind.get(kind);
        return {
          kind,
          label: featureChangeKindLabel(kind),
          href: `/requests/${row.id}/changes/${kind}`,
          available: Boolean(change) && change?.summary !== "Could not generate",
        };
      }),
      ...BA_OUTPUTS.map((item) => ({
        kind: item.kind,
        label: item.label,
        href: `/requests/${row.id}${item.href}`,
        available: true,
      })),
    ];
    return {
      id: row.id,
      title: row.title,
      description: row.description.replace(/\s+/g, " ").trim() || row.title,
      discoveryState: row.discoveryState,
      turns: row.discoveryTurns.map((turn) => ({
        id: turn.id,
        role: turn.role,
        content: turn.content,
        reason: turn.reason ?? "",
        options: parseList(turn.options),
        recommendation: turn.recommendation ?? "",
      })),
      outputGroups: OUTPUT_GROUP_ORDER.map((group) => ({
        key: group,
        label: OUTPUT_GROUPS[group].label,
        items: outputs.filter((item) => outputGroupForKind(item.kind) === group),
      })).filter((group) => group.items.length > 0),
    };
  });
  const initialFeatureId =
    searchParams?.feature && chatFeatures.some((row) => row.id === searchParams.feature)
      ? searchParams.feature
      : chatFeatures[0]?.id ?? null;

  const errorMessage =
    searchParams?.error ??
    (searchParams?.sync
      ? searchParams.sync === "required"
        ? "Complete Sync before running agents."
        : searchParams.sync
      : null);

  const setupNotice = (
    <>
      {errorMessage && (
        <p className="error" style={{ marginBottom: 16 }}>
          {errorMessage}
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
              <strong>Syncing — {activeStep ? SYNC_ACTIVITY[activeStep.kind] : "Starting..."}</strong>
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
    </>
  );

  return (
    <div className="ws-shell">
      <WorkspaceHeader />
      {ready ? (
        <WorkspaceChat
          features={chatFeatures}
          alertRequests={alerts.map((row) => ({ id: row.id, title: row.title }))}
          notifications={unreadNotifications.map((item) => ({
            id: item.id,
            title: item.title,
            body: item.body,
            href: item.href,
          }))}
          initialFeatureId={initialFeatureId}
          defaultRepo={activeRepo}
          deepgramEnabled={features.deepgram}
          initialMessage={initialMessage}
          errorMessage={errorMessage}
        />
      ) : (
        <div className="ws-home">
          {stage === "sync" && syncRunning && <AutoRefresh intervalMs={2500} />}
          <main className="ws-home-main">
            <div className="ws-chat-head">
              <p className="eyebrow" style={{ margin: 0 }}>{eyebrow}</p>
              <h1>{heading}</h1>
            </div>
            {setupNotice}
          </main>
        </div>
      )}
    </div>
  );
}
