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
      <div className="panel-body">
        <ul className="knowledge-list" style={{ margin: 0 }}>
          {outputs.map((output, index) => {
            const previous = index > 0 ? outputs[index - 1] : null;
            const blocked = previous ? !previous.isDone && !previous.everDone : false;
            const canStart = canRun && !output.isRunning && !blocked && !anyRunning;
            const synced = output.isDone || output.everDone;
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
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div className="row" style={{ gap: 10, alignItems: "baseline" }}>
                      <strong style={{ fontWeight: 500 }}>
                        {output.label.replace(/^Sync /, "")}
                      </strong>
                      {synced && output.updatedAt && (
                        <span className="small muted">
                          Last synced {formatCommit(output.updatedAt)}
                        </span>
                      )}
                    </div>
                    {output.error && (
                      <p className="small error-text" style={{ margin: "4px 0 0" }}>
                        {output.error}
                      </p>
                    )}
                  </div>
                  <div className="row" style={{ flex: "0 0 auto", gap: 6, alignItems: "center" }}>
                    {output.kind !== "code" && synced && (
                      <Link
                        href={`/workspace/outputs/${output.kind}`}
                        className="btn secondary small"
                        title={output.blurb}
                      >
                        View
                      </Link>
                    )}
                    {output.isRunning ? (
                      <button className="btn secondary small" type="button" disabled>
                        Syncing...
                      </button>
                    ) : (
                      <form action="/api/workspace/sync" method="post">
                        <input type="hidden" name="kind" value={output.kind} />
                        <button
                          className="btn small"
                          type="submit"
                          disabled={!canStart}
                          title={
                            blocked
                              ? `Complete ${previous?.label.replace(/^Sync /, "")} first`
                              : !canRun
                                ? "Your role cannot run sync"
                                : output.blurb
                          }
                        >
                          {synced ? "Resync" : "Sync"}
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
  const tileKinds: Array<{ kind: string; label: string }> = [
    { kind: "design", label: "Design" },
    { kind: "uml", label: "UMLs" },
    { kind: "stories", label: "User stories" },
    { kind: "tests", label: "Tests" },
    { kind: "release", label: "Release notes" },
  ];
  const tileFor = (kind: string) => outputs.find((item) => item.kind === kind);
  const canSync = canRun || can.manageCompany(user.role);

  return (
    <div className="page">
      {(prompting || anyRunning) && <AutoRefresh />}
      <header className="page-head">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1 style={{ margin: "6px 0 0" }}>
            <form action="/api/workspace/rename" method="post" style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
              <input type="hidden" name="next" value="/dashboard" />
              <input
                name="name"
                defaultValue={company?.name ?? "Workspace"}
                aria-label="Workspace name"
                title="Edit workspace name and press Enter to save"
                style={{
                  font: "inherit",
                  letterSpacing: "inherit",
                  color: "inherit",
                  background: "transparent",
                  border: "1px solid transparent",
                  borderBottom: "1px dashed #c9c6bd",
                  padding: "0 2px",
                  minWidth: 120,
                  width: `${Math.min(34, Math.max(8, (company?.name ?? "Workspace").length + 2))}ch`,
                }}
              />
            </form>
          </h1>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Link href="/requests" className="btn secondary">
            Requests
          </Link>
          <Link
            href="/requests/new"
            className="btn"
            title="Describe a change or bug; MyLittleBA checks code, design, UMLs, stories, tests, release notes and bugs, then proposes updates"
          >
            Add feature
          </Link>
          <Link href="/settings" className="btn secondary">
            Settings
          </Link>
        </div>
      </header>

      {searchParams?.sync && (
        <p className="error" style={{ marginBottom: 16 }}>
          {searchParams.sync === "required"
            ? "Complete Sync before running agents."
            : searchParams.sync}
        </p>
      )}

      <div>
        {/* Left: actions + sync */}
        <section>
          {locked && (
            <div className="notice" style={{ marginBottom: 16 }}>
              <strong>Complete Sync first.</strong> The workspace needs its starting
              code, design, UMLs, stories, tests, release notes and bugs from your
              repository before requests and agents unlock.
            </div>
          )}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(235px, 1fr))",
              gap: 12,
            }}
          >
            <div className="panel" style={{ margin: 0, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              <strong style={{ fontWeight: 550 }}>Add feature</strong>
              <p className="small muted" style={{ margin: 0 }}>
                Describe a change or bug in a chat, then review the handover.
              </p>
              <div className="row" style={{ gap: 6, marginTop: "auto" }}>
                <Link
                  href="/requests/new"
                  className="btn small"
                  title="Start a new feature or bug conversation"
                >
                  Add feature
                </Link>
              </div>
            </div>

            {(() => {
              const bugsOut = tileFor("bugs");
              const synced = Boolean(bugsOut && (bugsOut.isDone || bugsOut.everDone));
              const running = Boolean(bugsOut?.isRunning);
              return (
                <div className="panel" style={{ margin: 0, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                  <strong style={{ fontWeight: 550 }}>Scan for bugs</strong>
                  <span className="small muted">
                    {synced && bugsOut?.updatedAt ? `Last synced ${formatCommit(bugsOut.updatedAt)}` : "Not scanned yet"}
                  </span>
                  <div className="row" style={{ gap: 6, marginTop: "auto", flexWrap: "wrap" }}>
                    <Link
                      href="/workspace/outputs/bugs"
                      className="btn secondary small"
                      title={bugsOut?.blurb ?? "View bugs"}
                    >
                      View
                    </Link>
                    {running ? (
                      <button className="btn secondary small" type="button" disabled>
                        Scanning...
                      </button>
                    ) : (
                      <form action="/api/workspace/sync" method="post">
                        <input type="hidden" name="kind" value="bugs" />
                        <button
                          className="btn small"
                          type="submit"
                          disabled={!canSync}
                          title={bugsOut?.blurb ?? "Scan deployment, UX, sync and UAT issues"}
                        >
                          {synced ? "Rescan" : "Scan"}
                        </button>
                      </form>
                    )}
                    <Link
                      href="/workspace/outputs/bugs/history"
                      className="btn secondary small"
                      title="Bug scan history"
                    >
                      History
                    </Link>
                  </div>
                </div>
              );
            })()}

            {tileKinds.map(({ kind, label }) => {
              const out = tileFor(kind);
              const synced = Boolean(out && (out.isDone || out.everDone));
              const running = Boolean(out?.isRunning);
              return (
                <div
                  key={kind}
                  className="panel"
                  style={{ margin: 0, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}
                >
                  <strong style={{ fontWeight: 550 }}>{label}</strong>
                  <span className="small muted">
                    {synced && out?.updatedAt
                      ? `Last synced ${formatCommit(out.updatedAt)}`
                      : running
                        ? "Syncing..."
                        : "Not synced yet"}
                  </span>
                  {out?.error && (
                    <span className="small error-text" style={{ overflowWrap: "anywhere" }}>
                      {out.error}
                    </span>
                  )}
                  <div className="row" style={{ gap: 6, marginTop: "auto", flexWrap: "wrap" }}>
                    <Link
                      href={`/workspace/outputs/${kind}`}
                      className="btn secondary small"
                      title={out?.blurb ?? `View ${label}`}
                    >
                      View
                    </Link>
                    {running ? (
                      <button className="btn secondary small" type="button" disabled>
                        Syncing...
                      </button>
                    ) : (
                      <form action="/api/workspace/sync" method="post">
                        <input type="hidden" name="kind" value={kind} />
                        <button
                          className="btn small"
                          type="submit"
                          disabled={!canSync || !githubConnected || !githubRepo}
                          title={
                            !canSync
                              ? "Your role cannot run sync"
                              : !githubConnected || !githubRepo
                                ? "Connect GitHub and choose a repo first"
                                : out?.blurb ?? `Sync ${label}`
                          }
                        >
                          {synced ? "Resync" : "Sync"}
                        </button>
                      </form>
                    )}
                    <Link
                      href={`/workspace/outputs/${kind}/history`}
                      className="btn secondary small"
                      title={`${label} history`}
                    >
                      History
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>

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

      </div>

    </div>
  );
}