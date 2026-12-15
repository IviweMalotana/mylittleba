import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { statusLabel } from "@/lib/pipeline-view";
import { can } from "@/lib/auth";
import { AutoRefresh } from "@/components/AutoRefresh";
import { runAgentPrompt } from "@/app/actions/prompts";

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
    label: "Requirements",
    blurb: "Turns a brief or transcript into a BRD with business rules, assumptions and open questions.",
    roles: ["ba"],
    outputs: ["BRD", "business rules", "assumptions", "open questions"],
    prompt:
      "Turn this into a reviewable requirements set: scope, functional and non-functional requirements, business rules, assumptions, open questions and next steps.",
  },
  {
    key: "stories",
    label: "User stories",
    blurb: "Breaks requirements into epics, user stories and acceptance criteria.",
    roles: ["product", "copy"],
    outputs: ["epics", "user stories", "acceptance criteria", "DoD"],
    prompt:
      "Break this into epics and user stories with acceptance criteria, sizing, dependencies and the edge cases a developer can build.",
  },
  {
    key: "uml",
    label: "UML",
    blurb: "Draws state, sequence, component and entity diagrams.",
    roles: ["ba"],
    outputs: ["state machine", "sequence", "ERD", "class model", "org chart"],
    prompt:
      "Model this as the diagrams the change needs — class, sequence, state, entity relationship, component and org chart — with valid Mermaid source for each.",
  },
  {
    key: "ux",
    label: "UX design",
    blurb: "Maps the flow, then produces wireframes and a clickable prototype.",
    roles: ["ux", "copy"],
    outputs: ["journey", "wireframe", "prototype", "copy"],
    prompt:
      "Describe the screens, the user journey, every state, the components to reuse, the copy and the accessibility for this change.",
  },
  {
    key: "process",
    label: "Process map",
    blurb: "Draws AS-IS and TO-BE processes, BPMN lanes and cross-team impact.",
    roles: ["ba", "devops"],
    outputs: ["process flow", "BPMN", "journey", "capability map", "cross-org impact"],
    prompt:
      "Map the as-is and to-be process: BPMN swimlanes, decision points, handoffs, exception paths, a capability map and the cross-org impact.",
  },
  {
    key: "technical",
    label: "Tech spec",
    blurb: "Turns requirements into an implementation plan with ordered steps and likely files.",
    roles: ["backend", "frontend", "devops"],
    outputs: ["implementation plan", "ordered steps", "likely files", "open questions"],
    prompt:
      "Write the technical spec: data model, API contracts, permissions, integrations, failure modes and the open questions for engineering.",
  },
  {
    key: "testing",
    label: "Testing",
    blurb: "Writes the test plan; validated browser runs capture the evidence.",
    roles: ["qa"],
    outputs: ["test plan", "negative cases", "QA rules"],
    prompt:
      "Define the test conditions: positive, negative, edge and regression cases, traceability to acceptance criteria, and the Playwright checks that prove them.",
  },
  {
    key: "release",
    label: "Release notes",
    blurb: "Drafts customer, technical and internal release notes.",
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

export default async function Workspace(
  props: {
    searchParams?: Promise<{ agent?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const selected = AGENTS.find((agent) => agent.key === searchParams?.agent) ?? null;

  const [company, jira, runs, requests, attention, projects, promptRuns] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { name: true, githubConnected: true },
    }),
    db.jiraConnection.findUnique({ where: { companyId: user.companyId }, select: { id: true } }),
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
      select: {
        id: true,
        title: true,
        status: true,
        brd: { select: { id: true } },
        prototype: { select: { id: true } },
        diagrams: { select: { id: true } },
        pullReq: { select: { url: true } },
        deliveryTasks: { select: { status: true } },
      },
    }),
    db.pipelineEvent.count({
      where: {
        request: { companyId: user.companyId },
        level: { in: ["warn", "error"] },
      },
    }),
    db.project.count({ where: { companyId: user.companyId } }),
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
  ]);

  const running = runs.find((run) => run.status === "running") ?? null;
  const agentRuns = selected
    ? runs.filter((run) => selected.roles.includes(run.role)).slice(0, 8)
    : runs.slice(0, 6);
  const lastRun = runs[0] ?? null;
  const selectedPrompts = selected
    ? promptRuns.filter((run) => selected.roles.includes(run.role))
    : promptRuns.slice(0, 5);
  const prompting = promptRuns.some((run) => run.status === "queued" || run.status === "running");


  return (
    <div className="page">
      {prompting && <AutoRefresh />}
      <header className="page-head">
        <div>
          <p className="eyebrow">
            {company?.name ?? "Workspace"} · {projects} project{projects === 1 ? "" : "s"}
          </p>
          <h1>Workspace</h1>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Link href="/requests" className="btn secondary">
            Requests
          </Link>
        </div>
      </header>

      <section className="agent-room" aria-label="Agents">
        <div className="agent-grid">
          <Link href="/requests/new" className="agent-launch" aria-label="Start a new request">
            <strong>New request</strong>
            <span className="small muted">Start from a brief or a session</span>
          </Link>
          {AGENTS.map((agent) => {
            const active = selected?.key === agent.key;
            const busy = running ? agent.roles.includes(running.role) : false;
            return (
              <Link
                key={agent.key}
                href={active ? "/dashboard" : `/dashboard?agent=${agent.key}`}
                className={`agent-chip${active ? " active" : ""}${busy ? " busy" : ""}`}
                aria-label={`${agent.label}: ${agent.blurb}`}
              >
                <span className="agent-chip-label">{agent.label}</span>
                <span className="agent-chip-blurb small muted">{agent.blurb}</span>
              </Link>
            );
          })}
        </div>
      </section>

      <p className="agent-blurb small muted">
        {selected
          ? `${selected.label} — ${selected.blurb} Produces: ${selected.outputs.join(", ")}.`
          : running
            ? `${running.step || running.role} · ${timeAgo(running.startedAt)}`
            : lastRun
              ? `Quiet. Last run ${timeAgo(lastRun.startedAt)}.`
              : "Start a request, or pick the specialist you need."}
      </p>

      {attention > 0 && (
        <p className="small" style={{ textAlign: "center", marginBottom: 32 }}>
          {attention} item{attention === 1 ? "" : "s"} need your attention ·{" "}
          <Link href="/inbox">review</Link>
        </p>
      )}

      <div className="agent-columns">
        <section>
          <div className="panel-head">
            <h2>{selected ? `${selected.label} work` : "Recent runs"}</h2>
            <span className="badge">{agentRuns.length}</span>
          </div>
          {agentRuns.length === 0 ? (
            <p className="small muted">Nothing yet for this agent.</p>
          ) : (
            <ul className="agent-log">
              {agentRuns.map((run) => (
                <li key={run.id}>
                  <span className={`dot ${run.status}`} aria-hidden />
                  <div>
                    <div className="small">
                      <Link href={`/requests/${run.request.id}`}>{run.request.title}</Link>
                    </div>
                    <div className="small muted">
                      {run.step || run.role} · {timeAgo(run.startedAt)} · {run.model ?? "—"}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {selected && (
            <>
              <div className="panel-head" style={{ marginTop: 24 }}>
                <h2>Ask {selected.label}</h2>
              </div>
              <p className="small muted" style={{ marginTop: -4 }}>
                This is the task for the {selected.label} agent. Edit it, attach a
                request if it needs context, then run.
              </p>
              {can.runPipeline(user.role) ? (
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
                    style={{ minHeight: 110 }}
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

              <div className="panel-head" style={{ marginTop: 24 }}>
                <h2>Prompt runs</h2>
                <span className="badge">{selectedPrompts.length}</span>
              </div>
              {selectedPrompts.length === 0 ? (
                <p className="small muted">No prompt runs yet.</p>
              ) : (
                <ul className="agent-log">
                  {selectedPrompts.map((run) => (
                    <li key={run.id}>
                      <span
                        className={`dot ${
                          run.status === "done" ? "done" : run.status === "error" ? "error" : "running"
                        }`}
                        aria-hidden
                      />
                      <div style={{ width: "100%" }}>
                        <div className="small">{run.prompt.slice(0, 160)}</div>
                        <div className="small muted">
                          {run.status} · {timeAgo(run.createdAt)}
                          {run.request ? ` · ${run.request.title.slice(0, 40)}` : ""}
                        </div>
                        {run.output && (
                          <details>
                            <summary className="small" style={{ cursor: "pointer" }}>
                              Output
                            </summary>
                            <pre style={{ whiteSpace: "pre-wrap" }}>{run.output}</pre>
                          </details>
                        )}
                        {run.error && <p className="small" style={{ color: "var(--danger)" }}>{run.error}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="panel-head" style={{ marginTop: 24 }}>
                <h2>Produces</h2>
              </div>
              <p className="small muted">{selected.outputs.join(" · ")}</p>
            </>
          )}
        </section>

        <section>
          <div className="panel-head">
            <h2>Deliverables</h2>
            <span className="badge">{requests.length}</span>
          </div>
          <ul className="agent-log">
            {requests.map((request) => {
              const validated = request.deliveryTasks.filter((t) => t.status === "validated").length;
              const marks = [
                request.brd ? "BRD" : null,
                request.diagrams.length > 0 ? `${request.diagrams.length} diagrams` : null,
                request.prototype ? "prototype" : null,
                request.deliveryTasks.length > 0 ? `${validated}/${request.deliveryTasks.length} handoffs` : null,
                request.pullReq ? "PR" : null,
              ].filter(Boolean);
              return (
                <li key={request.id}>
                  <span
                    className={`dot ${
                      request.status === "DONE" ? "done" : request.status === "FAILED" ? "error" : "running"
                    }`}
                    aria-hidden
                  />
                  <div>
                    <div className="small">
                      <Link href={`/requests/${request.id}`}>{request.title}</Link>
                    </div>
                    <div className="small muted">
                      {statusLabel(request.status)} · {marks.join(" · ") || "in intake"}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="panel-head" style={{ marginTop: 24 }}>
            <h2>Connections</h2>
          </div>
          <ul className="agent-log">
            <li>
              <span className={`dot ${company?.githubConnected ? "on" : "off"}`} aria-hidden />
              <div className="small">
                GitHub · {company?.githubConnected ? "connected" : "not connected"} ·{" "}
                <Link href="/connections">manage</Link>
              </div>
            </li>
            <li>
              <span className={`dot ${jira ? "on" : "off"}`} aria-hidden />
              <div className="small">
                Jira · {jira ? "connected" : "not connected"} ·{" "}
                <Link href="/connections">manage</Link>
              </div>
            </li>
            <li>
              <span className="dot on" aria-hidden />
              <div className="small">Free · no plan needed</div>
            </li>
          </ul>
        </section>
      </div>

      <footer className="agent-foot small muted">
        <Link href="/activity">Activity</Link>
        <Link href="/requests">Requests</Link>
        <Link href="/settings">Account</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/security">Security</Link>
      </footer>
    </div>
  );
}
