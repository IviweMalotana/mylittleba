import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { statusLabel } from "@/lib/pipeline-view";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { runAgentPrompt } from "@/app/actions/prompts";
import { connectFigma } from "@/app/actions/figma";
import { features } from "@/lib/env";
import { getCompanyGithubToken } from "@/lib/github-token";
import { listUserRepos } from "@/lib/github";
import {
  listWorkspaceOutputs,
  overallProgress,
  syncComplete,
  currentRepoHeadSha,
  SYNC_STEPS,
  type SyncOutputView,
} from "@/lib/sync";

export const dynamic = "force-dynamic";

type AgentKey =
  | "requirements"
  | "stories"
  | "uml"
  | "ux"
  | "process"
  | "technical"
  | "testing"
  | "release";

const AGENTS: {
  key: AgentKey;
  label: string;
  blurb: string;
  roles: string[];
  outputs: string[];
  prompt: string;
}[] = [
  {
    key: "requirements",
    label: "Requirements & BRD",
    blurb: "Turn a brief into a reviewable BRD, business rules and open questions.",
    roles: ["ba"],
    outputs: ["BRD", "business rules", "assumptions", "open questions"],
    prompt:
      "Turn this into a reviewable requirements set: scope, functional and non-functional requirements, business rules, assumptions, open questions and next steps.",
  },
  {
    key: "stories",
    label: "User stories",
    blurb: "Break requirements into epics, user stories and acceptance criteria.",
    roles: ["product", "copy"],
    outputs: ["epics", "user stories", "acceptance criteria", "DoD"],
    prompt:
      "Break this into epics and user stories with acceptance criteria, sizing, dependencies and the edge cases a developer can build.",
  },
  {
    key: "uml",
    label: "UML & diagrams",
    blurb: "Draw state, sequence, component and entity diagrams.",
    roles: ["ba"],
    outputs: ["state machine", "sequence", "ERD", "class model", "org chart"],
    prompt:
      "Model this as the diagrams the change needs — class, sequence, state, entity relationship, component and org chart — with valid Mermaid source for each.",
  },
  {
    key: "ux",
    label: "UX & prototype",
    blurb: "Map the flow, then produce wireframes and a clickable prototype.",
    roles: ["ux", "copy"],
    outputs: ["journey", "wireframe", "prototype", "copy"],
    prompt:
      "Describe the screens, the user journey, every state, the components to reuse, the copy and the accessibility for this change.",
  },
  {
    key: "process",
    label: "Process maps",
    blurb: "Draw AS-IS and TO-BE processes, BPMN lanes and cross-team impact.",
    roles: ["ba", "devops"],
    outputs: ["process flow", "BPMN", "journey", "capability map", "cross-org impact"],
    prompt:
      "Map the as-is and to-be process: BPMN swimlanes, decision points, handoffs, exception paths, a capability map and the cross-org impact.",
  },
  {
    key: "technical",
    label: "Technical plan",
    blurb: "Turn requirements into an implementation plan with steps and likely files.",
    roles: ["backend", "frontend", "devops"],
    outputs: ["implementation plan", "ordered steps", "likely files", "open questions"],
    prompt:
      "Write the technical spec: data model, API contracts, permissions, integrations, failure modes and the open questions for engineering.",
  },
  {
    key: "testing",
    label: "Test plan",
    blurb: "Write the test plan; validated browser runs capture the evidence.",
    roles: ["qa"],
    outputs: ["test plan", "negative cases", "QA rules"],
    prompt:
      "Define the test conditions: positive, negative, edge and regression cases, traceability to acceptance criteria, and the Playwright checks that prove them.",
  },
  {
    key: "release",
    label: "Release notes",
    blurb: "Draft customer, technical and internal release notes.",
    roles: ["release", "docs"],
    outputs: ["customer notes", "technical changelog", "internal notes"],
    prompt:
      "Draft the customer, technical and internal release notes, known issues and a help article for this change.",
  },
];

function timeAgo(date: Date): string {
  const seconds = Math.max(1, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatCommit(date: string | null): string {
  if (!date) return "";
  return new Date(date).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ProgressBar({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{
        height: 5,
        width: "100%",
        background: "#ececec",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          height: "100%",
          width: `${pct}%`,
          background: pct >= 100 ? "#111" : "#555",
          transition: "width .4s ease",
        }}
      />
    </div>
  );
}

function SyncTask({
  outputs,
  canRun,
  githubConnected,
  githubRepo,
  headSha,
}: {
  outputs: SyncOutputView[];
  canRun: boolean;
  githubConnected: boolean;
  githubRepo: string | null;
  headSha: string | null;
}) {
  if (!githubConnected) return null;
  if (!githubRepo) {
    return (
      <section className="panel" style={{ marginTop: 22 }} id="sync">
        <div className="panel-head">
          <h2>Sync</h2>
          <span className="badge">Step 1</span>
        </div>
        <div className="panel-body">
          <p className="small muted" style={{ margin: 0 }}>
            Choose the single repository this workspace reads from in{" "}
            <Link href="/settings#github">Settings</Link> to start Sync.
          </p>
        </div>
      </section>
    );
  }

  const overall = overallProgress(outputs);
  const doneCount = outputs.filter((output) => output.isDone || output.everDone).length;
  const anyRunning = outputs.some((output) => output.isRunning);
  const codeOutput = outputs.find((output) => output.kind === "code");
  const codeUpdated = Boolean(
    codeOutput?.isDone &&
      (!codeOutput.sourceSha ||
        (headSha && codeOutput.sourceSha !== headSha))
  );

  return (
    <section className="panel" style={{ marginTop: 22 }} id="sync">
      <div className="panel-head">
        <div>
          <h2>Sync</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Read <span className="mono">{githubRepo}</span> and create the starting
            workspace outputs. Complete Sync to unlock requests and agents.
          </p>
        </div>
        <span className={`badge ${syncComplete(outputs) ? "ok" : "role"}`}>
          {doneCount}/{outputs.length} done
        </span>
      </div>
      <div className="panel-body stack">
        <div>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
            <span className="small">Overall progress</span>
            <span className="small mono">{overall}%</span>
          </div>
          <ProgressBar value={overall} />
        </div>

        <ul className="knowledge-list" style={{ margin: 0 }}>
          {outputs.map((output, index) => {
            const previous = index > 0 ? outputs[index - 1] : null;
            const blocked = previous ? !previous.isDone && !previous.everDone : false;
            const isCode = output.kind === "code";
            const staleCode = isCode && output.isDone && codeUpdated;
            const canStart =
              canRun && !output.isRunning && !blocked && !anyRunning;
            const resyncBlocked = !canRun || anyRunning || Boolean(blocked);
            return (
              <li key={output.kind}>
                <div
                  style={{
                    display: "flex",
                    gap: 14,
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div className="row" style={{ gap: 8, alignItems: "baseline" }}>
                      <strong style={{ fontWeight: 500 }}>{output.label}</strong>
                      {output.isDone && !staleCode && !isCode && (
                        <span className="badge ok">
                          {output.changeLabel || "synced"}
                        </span>
                      )}
                      {staleCode && <span className="badge role">Code updated</span>}
                      {output.isRunning && (
                        <span className="badge role">{output.status}</span>
                      )}
                      {output.status === "error" && (
                        <span className="badge bug">error</span>
                      )}
                    </div>
                    <p className="small muted" style={{ margin: "4px 0 6px" }}>
                      {output.blurb}
                    </p>
                    <ProgressBar value={output.isDone ? 100 : output.progress} />
                    {output.error && (
                      <p className="small error-text" style={{ margin: "4px 0 0" }}>
                        {output.error}
                      </p>
                    )}
                  </div>
                  <div
                    className="row"
                    style={{ flex: "0 0 auto", gap: 6, alignItems: "center" }}
                  >
                    {output.isDone && !isCode && (
                      <Link
                        href={`/workspace/outputs/${output.kind}`}
                        className="btn secondary small"
                      >
                        View
                      </Link>
                    )}
                    {output.isRunning ? (
                      <button className="btn secondary small" type="button" disabled>
                        Running…
                      </button>
                    ) : output.isDone && !staleCode ? (
                      isCode ? (
                        <span className="badge ok">Done</span>
                      ) : (
                        <form action="/api/workspace/sync" method="post">
                          <input type="hidden" name="kind" value={output.kind} />
                          <button
                            className="btn secondary small"
                            type="submit"
                            disabled={resyncBlocked}
                            title={
                              resyncBlocked
                                ? !canRun
                                  ? "Your role cannot run sync"
                                  : anyRunning
                                    ? "Wait for the running step"
                                    : `Complete ${previous?.label} first`
                                : `Update ${output.label.replace(/^Sync /, "")}`
                            }
                          >
                            Resync
                          </button>
                        </form>
                      )
                    ) : (
                      <form action="/api/workspace/sync" method="post">
                        <input type="hidden" name="kind" value={output.kind} />
                        <button
                          className="btn small"
                          type="submit"
                          disabled={staleCode ? resyncBlocked : !canStart}
                          title={
                            blocked
                              ? `Complete ${previous?.label} first`
                              : !canRun
                                ? "Your role cannot run sync"
                                : staleCode
                                  ? "Code changed — re-read the repository"
                                  : undefined
                          }
                        >
                          {staleCode
                            ? "Resync"
                            : output.status === "error"
                              ? "Retry"
                              : "Start"}
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export default async function Workspace(
  props: {
    searchParams?: Promise<{ agent?: string; sync?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const selected = AGENTS.find((agent) => agent.key === searchParams?.agent) ?? null;

  const [company, jira, figma, runs, requests, promptRuns, outputs] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        githubConnected: true,
        githubLogin: true,
        githubDefaultRepo: true,
        appBaseUrl: true,
        appLoginPath: true,
        appTestEmail: true,
        previewRolesCipher: true,
        previewDevice: true,
      },
    }),
    db.jiraConnection.findUnique({
      where: { companyId: user.companyId },
      select: { id: true, baseUrl: true },
    }),
    db.figmaConnection.findUnique({
      where: { companyId: user.companyId },
      select: {
        id: true,
        defaultFileKey: true,
        defaultPrototypeUrl: true,
        authType: true,
      },
    }),
    db.agentRun.findMany({
      where: { request: { companyId: user.companyId } },
      orderBy: { startedAt: "desc" },
      take: 40,
      select: {
        id: true,
        role: true,
        status: true,
        step: true,
        model: true,
        startedAt: true,
        request: { select: { id: true, title: true } },
      },
    }),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      take: 6,
      select: { id: true, title: true, status: true, updatedAt: true },
    }),
    db.promptRun.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        role: true,
        prompt: true,
        output: true,
        status: true,
        error: true,
        createdAt: true,
        request: { select: { id: true, title: true } },
      },
    }),
    listWorkspaceOutputs(user.companyId),
  ]);

  const githubConnected = Boolean(company?.githubConnected);
  const githubRepo = company?.githubDefaultRepo ?? null;
  const manage = can.manageCompany(user.role);
  let repoSuggestions: string[] = [];
  if (githubConnected && manage) {
    try {
      const token = await getCompanyGithubToken(user.companyId);
      if (token) {
        const repos = await listUserRepos(token);
        repoSuggestions = repos.map((repo) => repo.fullName).sort((a, b) => a.localeCompare(b));
      }
    } catch {
      repoSuggestions = [];
    }
  }
  const headSha =
    githubConnected && githubRepo
      ? await currentRepoHeadSha(user.companyId).catch(() => null)
      : null;
  const syncRequired = githubConnected && Boolean(githubRepo);
  const syncDone = syncComplete(outputs);
  const locked = syncRequired && !syncDone;
  const anyRunning = outputs.some((output) => output.isRunning);
  const prompting = promptRuns.some(
    (run) => run.status === "queued" || run.status === "running"
  );
  const running = runs.find((run) => run.status === "running") ?? null;
  const agentRuns = selected
    ? runs.filter((run) => selected.roles.includes(run.role)).slice(0, 5)
    : [];
  const selectedPrompts = selected
    ? promptRuns.filter((run) => selected.roles.includes(run.role))
    : [];
  const canRun = can.runPipeline(user.role);

  return (
    <div className="page">
      {(prompting || anyRunning) && <AutoRefresh />}
      <header className="page-head">
        <div>
          <p className="eyebrow">{company?.name ?? "Workspace"}</p>
          <h1>Workspace</h1>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Link href="/requests" className="btn secondary">
            Requests
          </Link>
        </div>
      </header>

      {/* Connections — change them right here in the Workspace */}
      <section
        aria-label="Connected tools"
        id="connectors"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
          gap: 12,
          marginBottom: 26,
        }}
      >
        <div className="panel" style={{ padding: 14, borderRadius: 0, margin: 0 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <strong style={{ fontWeight: 500 }}>GitHub</strong>
            <span className={`badge ${githubConnected && githubRepo ? "ok" : ""}`}>
              {githubConnected ? (githubRepo ? "Connected" : "Choose repo") : "Not connected"}
            </span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 8px", overflowWrap: "anywhere" }}>
            {githubConnected
              ? `@${company?.githubLogin ?? "GitHub"} · ${githubRepo ?? "no repository chosen"}`
              : "Not connected"}
          </p>
          {manage && githubConnected && repoSuggestions.length > 0 && (
            <form action="/api/workspace/repo" method="post" className="row" style={{ gap: 6, marginBottom: 8 }}>
              <input type="hidden" name="next" value="/dashboard" />
              <select
                name="repoFullName"
                required
                defaultValue={githubRepo ?? ""}
                aria-label="Change GitHub repository"
                className="form-input"
                style={{ flex: 1, minWidth: 120, fontSize: 12 }}
              >
                <option value="" disabled>
                  Change repository…
                </option>
                {repoSuggestions.map((fullName) => (
                  <option key={fullName} value={fullName}>
                    {fullName}
                  </option>
                ))}
              </select>
              <button className="btn secondary small" type="submit">
                Change
              </button>
            </form>
          )}
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {manage && (
              <a
                href={githubConnected ? "/api/oauth/github/start?next=/dashboard" : "/api/oauth/github/start?next=/dashboard"}
                className="btn secondary small"
              >
                {githubConnected ? "Reconnect GitHub" : "Connect GitHub"}
              </a>
            )}
            <Link href="/settings#github" className="small muted">
              More
            </Link>
          </div>
        </div>

        <div className="panel" style={{ padding: 14, borderRadius: 0, margin: 0 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <strong style={{ fontWeight: 500 }}>Jira</strong>
            <span className={`badge ${jira ? "ok" : ""}`}>
              {jira ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 8px", overflowWrap: "anywhere" }}>
            {jira ? jira.baseUrl.replace(/^https?:\/\//, "") : "Not connected"}
          </p>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {manage && (
              <a
                href={
                  features.jiraOAuth
                    ? "/api/oauth/jira/start?next=/dashboard"
                    : "/integrations/jira?next=/dashboard"
                }
                className="btn secondary small"
              >
                {jira ? "Change Jira" : "Connect Jira"}
              </a>
            )}
            <Link href="/settings#jira" className="small muted">
              More
            </Link>
          </div>
        </div>

        <div className="panel" style={{ padding: 14, borderRadius: 0, margin: 0 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <strong style={{ fontWeight: 500 }}>Figma</strong>
            <span className={`badge ${figma ? "ok" : ""}`}>
              {figma ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 8px", overflowWrap: "anywhere" }}>
            {figma ? figma.defaultFileKey ?? "No file linked yet" : "Not connected"}
          </p>
          {manage && !figma && features.figmaOAuth && (
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <a
                href="/api/oauth/figma/start?next=/dashboard"
                className="btn secondary small"
              >
                Connect Figma
              </a>
              <Link href="/settings#figma" className="small muted">
                More
              </Link>
            </div>
          )}
          {manage && (figma || !features.figmaOAuth) && (
            <form action={connectFigma} className="stack" style={{ gap: 6 }}>
              <input type="hidden" name="next" value="/dashboard" />
              {!(figma && figma.authType === "oauth") && (
                <input
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="token"
                  type="password"
                  autoComplete="off"
                  placeholder={figma ? "Token (blank keeps current)" : "Figma token (figd_...)"}
                  aria-label="Figma personal access token"
                />
              )}
              <input
                className="form-input"
                style={{ fontSize: 12 }}
                name="file"
                required
                defaultValue={figma?.defaultFileKey ?? ""}
                placeholder="Paste Figma file link"
                aria-label="Figma file URL or key"
              />
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <button className="btn secondary small" type="submit">
                  {figma ? "Change file" : "Connect Figma"}
                </button>
                <Link href="/settings#figma" className="small muted">
                  More
                </Link>
              </div>
            </form>
          )}
          {manage && features.figmaOAuth && figma && (
            <div style={{ marginTop: 6 }}>
              <a
                href="/api/oauth/figma/start?next=/dashboard"
                className="small muted"
              >
                Reconnect Figma
              </a>
            </div>
          )}
        </div>

        <div className="panel" style={{ padding: 14, borderRadius: 0, margin: 0 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <strong style={{ fontWeight: 500 }}>Live preview app</strong>
            <span className={`badge ${company?.appBaseUrl ? "ok" : ""}`}>
              {company?.appBaseUrl
                ? company.previewDevice === "mobile"
                  ? "Mobile preview"
                  : "Configured"
                : "Not configured"}
            </span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 8px", overflowWrap: "anywhere" }}>
            {company?.appBaseUrl
              ? company.appBaseUrl
              : "Add a running app URL so Sync design captures real screens and the prototype opens the live app."}
          </p>
          {manage && (
            <details open={!company?.appBaseUrl}>
              <summary className="small" style={{ cursor: "pointer", color: "#555" }}>
                {company?.appBaseUrl ? "Change preview app" : "Set up preview app"}
              </summary>
              <form action="/api/workspace/preview" method="post" className="stack" style={{ gap: 6, marginTop: 8 }}>
                <input type="hidden" name="next" value="/dashboard" />
                <input
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="appBaseUrl"
                  type="url"
                  required
                  defaultValue={company?.appBaseUrl ?? ""}
                  placeholder="https://your-app.example.com"
                  aria-label="Live app URL"
                />
                <input
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="appLoginPath"
                  defaultValue={company?.appLoginPath ?? "/login"}
                  placeholder="/login"
                  aria-label="Login path"
                />
                <input
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="appTestEmail"
                  type="email"
                  defaultValue={company?.appTestEmail ?? ""}
                  placeholder="Demo test account email"
                  aria-label="Demo test account email"
                />
                <input
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="appTestPassword"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    company?.appBaseUrl
                      ? "Demo password (leave blank to keep)"
                      : "Demo test account password"
                  }
                  aria-label="Demo test account password"
                />
                <select
                  className="form-input"
                  style={{ fontSize: 12 }}
                  name="device"
                  defaultValue={company?.previewDevice ?? "desktop"}
                  aria-label="Preview device profile"
                >
                  <option value="desktop">Desktop app (full-width preview)</option>
                  <option value="mobile">Mobile app (phone frame preview)</option>
                </select>
                <textarea
                  className="form-input"
                  style={{ fontSize: 11.5, minHeight: 54 }}
                  name="roles"
                  placeholder={"Demo roles, one per line:\nowner | owner@example.com | password\nmember | member@example.com | password"}
                  aria-label="Demo role accounts"
                />
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <button className="btn secondary small" type="submit">
                    Save preview app &amp; reset design
                  </button>
                  <Link href="/settings" className="small muted">
                    More
                  </Link>
                </div>
                <span className="muted small">
                  Sync design after saving to capture real screenshots; the live app
                  opens in the design viewer and this adds one-click role demo accounts.
                </span>
              </form>
            </details>
          )}
        </div>
      </section>

      {searchParams?.sync && (
        <p className="error" style={{ marginBottom: 16 }}>
          {searchParams.sync === "required"
            ? "Complete Sync before running agents."
            : searchParams.sync}
        </p>
      )}

      <div className="agent-columns">
        {/* Left: actions + sync */}
        <section>
          <div className="panel-head">
            <h2>Start something</h2>
          </div>

          {locked && (
            <div className="notice" style={{ marginBottom: 12 }}>
              <strong>Complete Sync first.</strong> The workspace needs its starting
              code, design, UMLs, stories, tests and release notes from your
              repository before requests and agents unlock.
            </div>
          )}

          <div className="agent-grid">
            {locked ? (
              <span
                className="agent-launch"
                aria-disabled="true"
                style={{ opacity: 0.55, cursor: "not-allowed" }}
              >
                <strong>Start a new request</strong>
                <span className="small muted">
                  Describe a change or bug — MyLittleBA interviews you and drafts the brief.
                </span>
              </span>
            ) : (
              <Link
                href="/requests/new"
                className="agent-launch"
                aria-label="Start a new request"
              >
                <strong>Start a new request</strong>
                <span className="small muted">
                  Describe a change or bug — MyLittleBA interviews you and drafts the brief.
                </span>
              </Link>
            )}
            {AGENTS.map((agent) => {
              const active = selected?.key === agent.key;
              const busy = running ? agent.roles.includes(running.role) : false;
              const className = `agent-chip${active ? " active" : ""}${busy ? " busy" : ""}`;
              const label = (
                <>
                  <span className="agent-chip-label">{agent.label}</span>
                  <span className="agent-chip-blurb small muted">{agent.blurb}</span>
                </>
              );
              if (locked) {
                return (
                  <span
                    key={agent.key}
                    className={className}
                    aria-disabled="true"
                    style={{ opacity: 0.55, cursor: "not-allowed" }}
                  >
                    {label}
                  </span>
                );
              }
              return (
                <Link
                  key={agent.key}
                  href={active ? "/dashboard" : `/dashboard?agent=${agent.key}`}
                  className={className}
                  aria-label={`${agent.label}: ${agent.blurb}`}
                >
                  {label}
                </Link>
              );
            })}
          </div>

          {selected && !locked && (
            <div className="panel" style={{ marginTop: 18 }}>
              <div className="panel-head">
                <div>
                  <h2 style={{ margin: 0, fontSize: 16 }}>Ask {selected.label}</h2>
                  <p className="muted small" style={{ margin: "4px 0 0" }}>
                    Edit the task, attach a request for context, then run.
                  </p>
                </div>
              </div>
              <div className="panel-body stack">
                {canRun ? (
                  <form action={runAgentPrompt} className="stack">
                    <input type="hidden" name="role" value={selected.roles[0]} />
                    <select name="requestId" className="form-input" defaultValue="">
                      <option value="">No request context</option>
                      {requests.map((request) => (
                        <option key={request.id} value={request.id}>
                          {request.title.slice(0, 70)}
                        </option>
                      ))}
                    </select>
                    <textarea
                      key={selected.key}
                      name="prompt"
                      required
                      defaultValue={selected.prompt}
                      placeholder={`What should ${selected.label} do?`}
                      style={{ minHeight: 100 }}
                    />
                    <div>
                      <button className="btn small" type="submit">
                        Run prompt
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="small muted">Your role cannot run agents.</p>
                )}

                {selectedPrompts.length > 0 && (
                  <ul className="agent-log">
                    {selectedPrompts.map((run) => (
                      <li key={run.id}>
                        <span
                          className={`dot ${
                            run.status === "done"
                              ? "done"
                              : run.status === "error"
                                ? "error"
                                : "running"
                          }`}
                          aria-hidden
                        />
                        <div style={{ width: "100%" }}>
                          <div className="small">{run.prompt.slice(0, 160)}</div>
                          <div className="small muted">
                            {run.status} · {timeAgo(run.createdAt)}
                          </div>
                          {run.output && (
                            <details>
                              <summary className="small" style={{ cursor: "pointer" }}>
                                Output
                              </summary>
                              <pre style={{ whiteSpace: "pre-wrap" }}>{run.output}</pre>
                            </details>
                          )}
                          {run.error && (
                            <p className="small" style={{ color: "var(--danger)" }}>
                              {run.error}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {agentRuns.length > 0 && (
                  <p className="small muted" style={{ margin: 0 }}>
                    Recent runs:{" "}
                    {agentRuns.map((run, index) => (
                      <span key={run.id}>
                        {index > 0 ? " · " : ""}
                        <Link href={`/requests/${run.request.id}`}>
                          {run.request.title}
                        </Link>{" "}
                        ({timeAgo(run.startedAt)})
                      </span>
                    ))}
                  </p>
                )}
              </div>
            </div>
          )}

          <SyncTask
            outputs={outputs}
            canRun={canRun || can.manageCompany(user.role)}
            githubConnected={githubConnected}
            githubRepo={githubRepo}
            headSha={headSha}
          />

          {requests.length > 0 && (
            <section style={{ marginTop: 26 }}>
              <div className="panel-head">
                <h2>Requests</h2>
                <span className="badge">{requests.length}</span>
              </div>
              <ul className="agent-log">
                {requests.map((request) => (
                  <li key={request.id}>
                    <span
                      className={`dot ${
                        request.status === "DONE"
                          ? "done"
                          : request.status === "FAILED"
                            ? "error"
                            : "running"
                      }`}
                      aria-hidden
                    />
                    <div>
                      <div className="small">
                        <Link href={`/requests/${request.id}`}>{request.title}</Link>
                      </div>
                      <div className="small muted">
                        {statusLabel(request.status)} · {timeAgo(request.updatedAt)}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </section>

        {/* Right: persistent outputs */}
        <section>
          <div className="panel-head">
            <h2>Outputs</h2>
            <span className="badge">
              {outputs.filter((output) => output.kind !== "code" && (output.isDone || output.everDone)).length}/5
            </span>
          </div>
          <p className="small muted" style={{ marginTop: -4 }}>
            Synced from your repository. Last commit and change are kept here.
          </p>
          <ul className="knowledge-list" style={{ margin: 0 }}>
            {SYNC_STEPS.filter((step) => step.kind !== "code").map((step) => {
              const output = outputs.find((item) => item.kind === step.kind);
              if (!output) return null;
              const done = output.isDone || output.everDone;
              const body = (
                <div className="knowledge-main">
                  <div className="knowledge-title">
                    <span style={{ fontWeight: 500 }}>{step.label.replace(/^Sync /, "")}</span>
                    {output.isRunning ? (
                      <span className="badge role">{output.progress}%</span>
                    ) : output.isDone ? (
                      <span className="badge ok">View</span>
                    ) : done ? (
                      <span className="badge ok">View</span>
                    ) : (
                      <span className="badge">Not synced</span>
                    )}
                  </div>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    {output.isRunning
                      ? `${step.label} is running…`
                      : output.isDone
                        ? `Last commit ${formatCommit(output.updatedAt)} · ${output.changeLabel || "synced"}`
                        : done
                          ? `Last commit ${formatCommit(output.updatedAt)} · ${output.changeLabel || "synced"}`
                          : "Waiting for Sync"}
                  </p>
                </div>
              );
              return (
                <li key={step.kind}>
                  {output.isDone ? (
                    <Link
                      href={`/workspace/outputs/${step.kind}`}
                      style={{ color: "inherit", textDecoration: "none", display: "block" }}
                    >
                      {body}
                    </Link>
                  ) : (
                    body
                  )}
                </li>
              );
            })}
          </ul>

          <div className="panel-head" style={{ marginTop: 26 }}>
            <h2>Connections</h2>
            <Link href="/settings" className="small muted">
              manage
            </Link>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Free · no plan needed.
          </p>
        </section>
      </div>

      <footer className="agent-foot small muted">
        <Link href="/activity">Activity</Link>
        <Link href="/requests">Requests</Link>
        <Link href="/notifications">Notifications</Link>
        <Link href="/settings">Settings</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/security">Security</Link>
      </footer>
    </div>
  );
}
