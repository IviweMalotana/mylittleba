import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { attentionKind, listAttention } from "@/lib/attention";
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
import { markNotificationRead } from "@/app/actions/notifications";

export const dynamic = "force-dynamic";

const ATTENTION_LABEL: Record<string, string> = {
  failed: "Failed",
  changes_requested: "Changes",
  approval: "Approval",
  acceptance: "Acceptance",
  questions: "Questions",
  discovery: "Confirm brief",
};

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

function featureBadge(row: {
  status: string;
  discoveryState: string;
  productDecision: { decision: string } | null;
}): string {
  const decision = row.productDecision?.decision;
  if (decision === "NOW" || decision === "NEXT" || decision === "LATER" || decision === "NO") {
    return decision;
  }
  if (row.discoveryState !== "confirmed") return "Discovery";
  if (row.status === "FAILED") return "Failed";
  return "Review";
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
        status: true,
        discoveryState: true,
        productDecision: { select: { decision: true } },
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
  const selectedId =
    searchParams?.feature && requests.some((row) => row.id === searchParams.feature)
      ? searchParams.feature
      : requests[0]?.id ?? null;

  const selected =
    ready && selectedId
      ? await db.request.findFirst({
          where: { id: selectedId, companyId: user.companyId },
          select: {
            id: true,
            title: true,
            description: true,
            status: true,
            discoveryState: true,
            discoveryBrief: true,
            discoveryTurns: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                role: true,
                content: true,
                reason: true,
                options: true,
                recommendation: true,
                stakeholder: true,
                createdAt: true,
              },
            },
            featureChanges: { select: { kind: true, summary: true } },
            artefacts: { select: { kind: true } },
          },
        })
      : null;

  const changeByKind = new Map((selected?.featureChanges ?? []).map((item) => [item.kind, item]));
  const outputItems = selected
    ? [
        ...CHANGE_KINDS.map((kind) => {
          const change = changeByKind.get(kind);
          return {
            kind,
            label: featureChangeKindLabel(kind),
            href: `/requests/${selected.id}/changes/${kind}`,
            available: Boolean(change) && change?.summary !== "Could not generate",
          };
        }),
        ...BA_OUTPUTS.map((item) => ({
          kind: item.kind,
          label: item.label,
          href: `/requests/${selected.id}${item.href}`,
          available: true,
        })),
      ]
    : [];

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
        <div className="ws-home ws-home-ready">
          <aside className="ws-home-side">
            {(alerts.length > 0 || unreadNotifications.length > 0) && (
              <section className="ws-home-side-card" aria-label="Needs attention">
                <div className="ws-home-side-head">
                  <strong>Needs attention</strong>
                  <span className="badge bug">{alerts.length + unreadNotifications.length}</span>
                </div>
                <div className="ws-home-alerts">
                  {alerts.map((row) => (
                    <Link
                      key={`req-${row.id}`}
                      href={`/dashboard?feature=${row.id}`}
                      className="ws-alert"
                    >
                      <span className="ws-alert-dot" aria-hidden />
                      <span className="ws-alert-title">{row.title}</span>
                      <span className="badge">{ATTENTION_LABEL[attentionKind(row) ?? ""] ?? "Open"}</span>
                    </Link>
                  ))}
                  {unreadNotifications.map((item) => (
                    <div key={item.id} className="ws-alert">
                      {item.href ? (
                        <Link href={item.href} className="ws-alert-link">
                          <span className="ws-alert-dot" aria-hidden />
                          <span className="ws-alert-text">
                            <span className="ws-alert-title">{item.title}</span>
                            {item.body && <span className="ws-alert-body">{item.body}</span>}
                          </span>
                        </Link>
                      ) : (
                        <span className="ws-alert-link">
                          <span className="ws-alert-dot" aria-hidden />
                          <span className="ws-alert-text">
                            <span className="ws-alert-title">{item.title}</span>
                            {item.body && <span className="ws-alert-body">{item.body}</span>}
                          </span>
                        </span>
                      )}
                      <form action={markNotificationRead}>
                        <input type="hidden" name="id" value={item.id} />
                        <button className="ws-alert-done" type="submit" title="Mark handled" aria-label="Mark handled">
                          ✓
                        </button>
                      </form>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="ws-home-side-card grow" aria-label="Features">
              <div className="ws-home-side-head">
                <strong>Features</strong>
                <span className="badge">{requests.length}</span>
              </div>
              <div className="ws-home-feature-scroll">
                {requests.length === 0 ? (
                  <p className="small muted" style={{ margin: 0 }}>No features yet.</p>
                ) : (
                  requests.map((row) => (
                    <Link
                      key={row.id}
                      href={`/dashboard?feature=${row.id}`}
                      className={`ws-home-feature-item${selected?.id === row.id ? " active" : ""}`}
                    >
                      <span className="ws-home-feature-title">{row.title}</span>
                      <span className="badge">{featureBadge(row)}</span>
                    </Link>
                  ))
                )}
              </div>
            </section>
          </aside>

          <main className="ws-home-main ws-home-chat">
            {errorMessage && (
              <p className="error" style={{ margin: 0 }}>
                {errorMessage}
              </p>
            )}
            {selected ? (
              <>
                <div className="ws-home-chat-head">
                  <div className="ws-home-chat-title">{selected.title}</div>
                  <Link href={`/requests/${selected.id}`} className="btn secondary small">
                    Open feature
                  </Link>
                </div>
                <div className="ws-home-chat-scroll disc-thread ws-chat-thread">
                  <div className="disc-turn disc-turn-user disc-turn-first">
                    <div className="disc-bubble disc-bubble-request">
                      {selected.description.replace(/\s+/g, " ").trim() || selected.title}
                    </div>
                  </div>
                  {selected.discoveryTurns.map((turn) => {
                    const isAgent = turn.role === "agent";
                    const options = parseList(turn.options);
                    return (
                      <div
                        key={turn.id}
                        className={`disc-turn ${isAgent ? "disc-turn-agent" : "disc-turn-user"}`}
                      >
                        <div className={`disc-bubble ${isAgent ? "disc-bubble-agent" : "disc-bubble-user"}`}>
                          {turn.content}
                          {isAgent && turn.reason && (
                            <p className="disc-reason">{turn.reason}</p>
                          )}
                          {isAgent && options.length > 0 && (
                            <div className="disc-option-list" style={{ marginTop: 10 }}>
                              {options.map((option, index) => (
                                <span
                                  key={`${turn.id}-${index}`}
                                  className={`disc-option${turn.recommendation === option ? " recommended" : ""}`}
                                >
                                  {option}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {selected.discoveryState !== "confirmed" && (
                    <Link href={`/requests/${selected.id}`} className="btn small" style={{ alignSelf: "flex-start" }}>
                      Continue conversation
                    </Link>
                  )}
                  <div className="disc-turn disc-turn-agent ws-chat-outputs">
                    <div className="disc-bubble disc-bubble-agent ws-chat-output-bubble">
                      <div className="ws-outputs-groups">
                        {OUTPUT_GROUP_ORDER.map((group) => {
                          const groupItems = outputItems.filter((item) => outputGroupForKind(item.kind) === group);
                          if (groupItems.length === 0) return null;
                          return (
                            <div key={group} className="ws-chat-group">
                              <span className="ws-chat-group-label">{OUTPUT_GROUPS[group].label}</span>
                              <div className="ws-chat-pills">
                                {groupItems.map((item) =>
                                  item.available ? (
                                    <Link key={item.kind} href={item.href} className="ws-output-pill">
                                      {item.label}
                                    </Link>
                                  ) : (
                                    <span
                                      key={item.kind}
                                      className="ws-output-pill disabled"
                                      aria-disabled="true"
                                    >
                                      {item.label}
                                    </span>
                                  )
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="ws-home-chat-empty" />
            )}
            <div className="ws-home-composer">
              <NewRequestChat
                defaultRepo={activeRepo}
                deepgramEnabled={features.deepgram}
                initialMessage={initialMessage}
                compact
              />
            </div>
          </main>
        </div>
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
