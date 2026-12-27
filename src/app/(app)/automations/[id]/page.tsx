import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { BlueprintAutoRefresh } from "@/components/BlueprintAutoRefresh";
import {
  answerBlueprintQuestionAction,
  approveProcessBlueprintAction,
  askNextBlueprintQuestionAction,
  regenerateProcessBlueprintAction,
} from "@/app/actions/process-architect";

export const dynamic = "force-dynamic";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function list(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function tone(value: string): string {
  if (value === "yes" || value === "high") return " ok";
  if (value === "no" || value === "low" || value === "critical" || value === "high") return " bug";
  return "";
}

function statusLabel(status: string): string {
  if (status === "ready") return "Ready for BA review";
  if (status === "approved") return "Approved by BA";
  if (status === "rejected") return "Rejected by BA";
  if (status === "error") return "Generation failed";
  if (status === "generating") return "Generating blueprint…";
  if (status === "draft") return "Generation interrupted";
  return status;
}

export default async function ProcessBlueprintPage(props: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ error?: string }>;
}) {
  const params = await props.params;
  const search = await props.searchParams;
  const user = await requireUser();
  const row = await db.processBlueprint.findFirst({
    where: { id: params.id, companyId: user.companyId },
    include: { request: { select: { id: true, title: true } } },
  });
  if (!row) notFound();
  const canRun = can.runPipeline(user.role);
  const blueprint = parseJson<Record<string, any>>(row.blueprintJson, {});
  const capture = parseJson<Record<string, any>>(row.captureJson, {});
  const pending = parseJson<Record<string, any>>(row.questionJson, {});
  const versions = await db.processBlueprint.findMany({
    where: { companyId: user.companyId, lineageId: row.lineageId || row.id },
    orderBy: { version: "desc" },
    select: { id: true, version: true, status: true, createdAt: true },
  });

  const summary = blueprint.capture_summary ?? {};
  const process = blueprint.process ?? {};
  const steps = list(process.steps);
  const edges = list(process.edges);
  const variants = list(process.variants);
  const exceptions = list(process.exceptions);
  const baseline = process.baseline ?? {};
  const questions = list(blueprint.open_questions);
  const agent = blueprint.agent_blueprint ?? {};
  const tools = list(agent.tools);
  const workflow = list(agent.workflow);
  const connections = list(agent.connections);
  const gates = list(agent.approval_gates);
  const evals = list(agent.evals);
  const rollout = list(agent.rollout);
  const monitoring = list(agent.monitoring);
  const impact = blueprint.impact_model ?? {};
  const confidence =
    typeof blueprint.confidence === "number" ? Math.round(blueprint.confidence * 100) : null;
  const humanDecisions = list(blueprint.human_decisions_needed).map(String);

  return (
    <div className="ws-shell">
      <WorkspaceHeader compact />
      <div className="ws-feature-page">
        <div className="row" style={{ marginBottom: 4 }}>
          <Link href="/automations" className="small muted">← Automations</Link>
        </div>

        <header className="ws-feature-head">
          <div className="ws-feature-head-main">
            <div className="ws-feature-topline">
              <span className={`badge${row.status === "approved" ? " ok" : row.status === "error" || row.status === "rejected" ? " bug" : row.status === "generating" ? " status" : ""}`}>
                {statusLabel(row.status)}
              </span>
              <span className="badge">v{row.version}</span>
              {confidence !== null && <span className="badge status">Confidence {confidence}%</span>}
              {row.model && <span className="badge">{row.model}</span>}
              {row.request && (
                <Link href={`/requests/${row.request.id}`} className="badge">
                  Feature: {row.request.title.slice(0, 60)}
                </Link>
              )}
            </div>
            <h1 className="ws-feature-title">{row.title}</h1>
            <p className="small muted" style={{ margin: "8px 0 0" }}>
              {row.summary}
            </p>
          </div>
        </header>

        {search?.error === "capture" && (
          <div className="notice">Add a capture bundle before regenerating.</div>
        )}
        {row.status === "generating" && (
          <div className="notice pa-generating" role="status">
            <strong>Generating blueprint…</strong>{" "}
            <span className="small muted">
              The architect is reconstructing the process from the capture bundle. You can leave this page — it
              keeps working in the background.
            </span>{" "}
            <BlueprintAutoRefresh />
          </div>
        )}
        {row.status === "draft" && (
          <div className="notice" role="status">
            <strong>Generation was interrupted.</strong> Use “Regenerate as new version” below to try again with the
            same capture bundle.
          </div>
        )}
        {row.error && (
          <div className="notice" role="alert">
            <strong>Generation error:</strong> {row.error}
          </div>
        )}

        {canRun && (row.status === "ready" || row.status === "approved" || row.status === "rejected") && (
          <form action={approveProcessBlueprintAction} className="panel ba-form">
            <div className="panel-body row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <input type="hidden" name="id" value={row.id} />
              <strong style={{ fontSize: 13.5 }}>BA decision</strong>
              <input
                name="note"
                className="form-input"
                style={{ flex: "1 1 260px", maxWidth: 520 }}
                defaultValue={row.approvalNote}
                placeholder="Approval / rejection note"
                aria-label="BA decision note"
              />
              <button className="btn small" type="submit" name="decision" value="approved">
                {row.status === "approved" ? "Update decision" : "Approve blueprint"}
              </button>
              <button className="btn secondary small" type="submit" name="decision" value="rejected">
                Reject
              </button>
              {row.approvedAt && (
                <span className="small muted">Last decision {row.approvedAt.toISOString().slice(0, 16).replace("T", " ")}</span>
              )}
            </div>
            <p className="small muted" style={{ margin: "0 18px 16px" }}>
              Approval records a human BA decision only. It does not deploy an agent, create Jira tickets or
              touch production.
            </p>
          </form>
        )}

        <div className="ws-feature-nav-sticky">
          <nav className="ba-nav ws-feature-nav" aria-label="Blueprint sections">
            <a href="#summary">Summary</a>
            <a href="#process">Process graph</a>
            <a href="#questions">Questions ({questions.length})</a>
            <a href="#agent">Agent blueprint</a>
            <a href="#evals">Evals &amp; rollout</a>
            <a href="#impact">Impact &amp; repair</a>
          </nav>
        </div>

        {/* Summary */}
        <section className="panel ws-feature-section" id="summary">
          <div className="panel-head">
            <div>
              <h2>Capture summary</h2>
              <p>What was captured, how strong the evidence is and what remains unknown.</p>
            </div>
            <span className={`badge${tone(String(summary.capture_quality ?? ""))}`}>
              Capture quality: {text(summary.capture_quality, "unknown")}
            </span>
          </div>
          <div className="panel-body stack">
            <div className="ba-meta-grid">
              <div><span>Company</span>{text(summary.company)}</div>
              <div><span>Process</span>{text(summary.process_name, row.processName)}</div>
              <div><span>Goal</span>{text(summary.goal)}</div>
              <div><span>Sources</span>{list(summary.sources).join(", ") || "—"}</div>
            </div>
            {list(summary.limitations).length > 0 && (
              <div className="ba-item">
                <div className="ba-item-head"><strong>Limitations</strong></div>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {list(summary.limitations).map((item, i) => <li key={i}>{String(item)}</li>)}
                </ul>
              </div>
            )}
            <details className="ws-feature-brief">
              <summary>View capture bundle used for this version</summary>
              <div className="stack" style={{ gap: 10, marginTop: 10 }}>
                {[
                  ["Company context", capture.companyContext],
                  ["Capture bundle", capture.captureBundle],
                  ["Systems & access", capture.systems],
                  ["Baseline", capture.baseline],
                  ["Sample cases", capture.sampleCases],
                  ["Existing artefacts", capture.existingArtefacts],
                  ["Clarifications", capture.clarifications],
                ].map(([label, value]) =>
                  value ? (
                    <div key={String(label)}>
                      <p className="ws-ba-label" style={{ marginBottom: 4 }}>{label}</p>
                      <pre className="ws-dev-prompt" style={{ margin: 0 }}>{String(value)}</pre>
                    </div>
                  ) : null
                )}
              </div>
            </details>
          </div>
        </section>

        {/* Process graph */}
        <section className="panel ws-feature-section" id="process">
          <div className="panel-head">
            <div>
              <h2>Process graph</h2>
              <p>{steps.length} step{steps.length === 1 ? "" : "s"} reconstructed from evidence. Assumptions and weak evidence are flagged.</p>
            </div>
          </div>
          <div className="panel-body stack">
            <div className="pa-chip-row">
              {list(process.actors).map((x, i) => <span key={`a-${i}`} className="badge">Actor: {String(x)}</span>)}
              {list(process.systems).map((x, i) => <span key={`sys-${i}`} className="badge">System: {String(x)}</span>)}
              {list(process.objects).map((x, i) => <span key={`obj-${i}`} className="badge">Object: {String(x)}</span>)}
            </div>
            {steps.length === 0 ? (
              <div className="ba-empty"><strong>No process steps returned.</strong><p>Regenerate with a richer capture bundle.</p></div>
            ) : (
              <div className="pa-step-list">
                {steps.map((step) => (
                  <article key={String(step.id)} className="pa-step">
                    <div className="pa-step-head">
                      <span className="pa-step-id">{String(step.id)}</span>
                      <strong>{text(step.name)}</strong>
                      <span className="badge">{text(step.type, "step")}</span>
                      <span className={`badge${tone(String(step.automatable ?? ""))}`}>
                        Automatable: {text(step.automatable, "unknown")}
                      </span>
                      {typeof step.confidence === "number" && (
                        <span className="badge">Confidence {Math.round(step.confidence * 100)}%</span>
                      )}
                    </div>
                    <div className="ba-meta-grid">
                      <div><span>Actor</span>{text(step.actor)}</div>
                      <div><span>System</span>{text(step.system)}</div>
                      <div><span>Rule / condition</span>{text(step.rule)}</div>
                      <div><span>Input</span>{text(step.input)}</div>
                      <div><span>Output</span>{text(step.output)}</div>
                    </div>
                    {list(step.evidence).length > 0 && (
                      <div className="pa-evidence">
                        {list(step.evidence).map((ev, i) => (
                          <div key={i} className="small">
                            <span className="badge">{text(ev.source, "evidence")}</span>{" "}
                            <span className="mono">{text(ev.ref)}</span>
                            {ev.quote ? ` — “${String(ev.quote)}”` : ""}
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
            {edges.length > 0 && (
              <div className="ba-item">
                <div className="ba-item-head"><strong>Edges &amp; branches</strong></div>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {edges.map((edge, i) => (
                    <li key={i}><strong>{String(edge.from)} → {String(edge.to)}</strong> · {text(edge.condition)}</li>
                  ))}
                </ul>
              </div>
            )}
            {(variants.length > 0 || exceptions.length > 0) && (
              <div className="ws-feature-cards">
                {variants.length > 0 && (
                  <div className="ws-feature-card">
                    <strong>Variants</strong>
                    {variants.map((v, i) => (
                      <p key={i}><strong>{text(v.name)}</strong> · {text(v.trigger)} · {list(v.path).map(String).join(" → ")}</p>
                    ))}
                  </div>
                )}
                {exceptions.length > 0 && (
                  <div className="ws-feature-card">
                    <strong>Exceptions</strong>
                    {exceptions.map((v, i) => (
                      <p key={i}><strong>{text(v.name)}</strong> · {text(v.when)} → {text(v.handling)} ({text(v.automatable)})</p>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="ws-home-stats">
              {[
                ["Volume", baseline.volume],
                ["Cycle time", baseline.cycle_time],
                ["Error rate", baseline.error_rate],
                ["Manual effort", baseline.manual_effort],
              ].map(([label, value]) => (
                <div key={String(label)} className="ws-home-stat">
                  <span>{label}</span>
                  <p className="small" style={{ margin: "5px 0 0" }}>{text(value)}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Questions */}
        <section className="panel ws-feature-section" id="questions">
          <div className="panel-head">
            <div>
              <h2>Questions before building</h2>
              <p>Blocking questions must be answered before this blueprint becomes a BRD or build plan.</p>
            </div>
            {canRun && (
              <form action={askNextBlueprintQuestionAction}>
                <input type="hidden" name="id" value={row.id} />
                <button className="btn secondary small" type="submit">Ask next blocking question</button>
              </form>
            )}
          </div>
          <div className="panel-body stack">
            {pending.question && (
              <form action={answerBlueprintQuestionAction} className="pa-pending-question">
                <input type="hidden" name="id" value={row.id} />
                <div className="ba-item-head">
                  <strong>Next question{pending.for ? ` → ${pending.for}` : ""}</strong>
                  <span className="badge status">Answer to refine</span>
                </div>
                <p style={{ margin: "6px 0" }}>{pending.question}</p>
                {pending.why && <p className="small muted" style={{ margin: "0 0 8px" }}>Why: {pending.why}</p>}
                {list(pending.options).length > 0 && (
                  <div className="pa-chip-row">
                    {list(pending.options).map((opt, i) => <span key={i} className="badge">{String(opt)}</span>)}
                  </div>
                )}
                {pending.safe_default && (
                  <p className="small muted" style={{ margin: "0 0 8px" }}>Safe default: {String(pending.safe_default)}</p>
                )}
                <textarea name="answer" rows={3} required className="form-input" placeholder="Type the answer from the process owner / BA." />
                <div style={{ marginTop: 8 }}>
                  <button className="btn small" type="submit">Save answer</button>
                </div>
              </form>
            )}
            {questions.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>No open questions returned.</p>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {questions.map((q, i) => (
                  <div key={`${q.id ?? i}`} className="ba-item">
                    <div className="ba-item-head">
                      <strong>{text(q.id, `q${i + 1}`)} · {text(q.question)}</strong>
                      <span className={`badge${q.blocking ? " bug" : ""}`}>
                        {q.blocking ? "Blocking" : "Non-blocking"}
                      </span>
                    </div>
                    <div className="ba-meta-grid">
                      <div><span>For</span>{text(q.for)}</div>
                      <div><span>Why it matters</span>{text(q.why)}</div>
                      <div><span>Safe default</span>{text(q.safe_default)}</div>
                    </div>
                    {list(q.options).length > 0 && (
                      <div className="pa-chip-row">
                        {list(q.options).map((opt, j) => <span key={j} className="badge">{String(opt)}</span>)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canRun && (
              <details className="ws-feature-brief">
                <summary>Refine capture or add clarifications, then regenerate</summary>
                <form action={regenerateProcessBlueprintAction} className="ba-form" style={{ marginTop: 12 }}>
                  <input type="hidden" name="id" value={row.id} />
                  {[
                    ["companyContext", "Company context", capture.companyContext, 3],
                    ["captureBundle", "Capture bundle", capture.captureBundle, 10],
                    ["systems", "Systems & access", capture.systems, 3],
                    ["baseline", "Baseline", capture.baseline, 3],
                    ["sampleCases", "Sample cases", capture.sampleCases, 3],
                    ["existingArtefacts", "Existing artefacts", capture.existingArtefacts, 3],
                    ["clarifications", "Answers / clarifications", capture.clarifications, 4],
                  ].map(([name, label, value, rows]) => (
                    <label key={String(name)}>
                      {label}
                      <textarea name={String(name)} rows={Number(rows)} defaultValue={String(value ?? "")} />
                    </label>
                  ))}
                  <div>
                    <button className="btn small" type="submit">Regenerate as new version</button>
                  </div>
                </form>
              </details>
            )}
          </div>
        </section>

        {/* Agent blueprint */}
        <section className="panel ws-feature-section" id="agent">
          <div className="panel-head">
            <div>
              <h2>Agent blueprint</h2>
              <p>The smallest useful v1: tools, workflow, policies, approval gates and evals.</p>
            </div>
          </div>
          <div className="panel-body stack">
            <div className="ba-meta-grid">
              <div><span>Name</span>{text(agent.name)}</div>
              <div><span>Trigger</span>{text(agent.trigger)}</div>
              <div><span>Goal</span>{text(agent.goal)}</div>
            </div>
            {list(agent.scope_in).length > 0 || list(agent.scope_out).length > 0 ? (
              <div className="ws-feature-cards">
                <div className="ws-feature-card">
                  <strong>In scope</strong>
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    {list(agent.scope_in).map((x, i) => <li key={i}>{String(x)}</li>)}
                  </ul>
                </div>
                <div className="ws-feature-card">
                  <strong>Out of scope</strong>
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    {list(agent.scope_out).map((x, i) => <li key={i}>{String(x)}</li>)}
                  </ul>
                </div>
              </div>
            ) : null}

            {tools.length > 0 && (
              <div>
                <p className="ws-ba-label">Tools &amp; integrations</p>
                <div className="ws-feature-cards">
                  {tools.map((tool, i) => (
                    <div key={i} className="ws-feature-card">
                      <strong>{text(tool.name)}</strong>
                      <p>{text(tool.why)}</p>
                      <div className="pa-chip-row">
                        <span className="badge">{text(tool.mode)}</span>
                        <span className={`badge${tool.status === "connected" ? " ok" : ""}`}>{text(tool.status)}</span>
                        {list(tool.allowed_actions).map((a, j) => <span key={j} className="badge">{String(a)}</span>)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {workflow.length > 0 && (
              <div>
                <p className="ws-ba-label">Workflow blocks</p>
                <div className="pa-workflow">
                  {workflow.map((block) => (
                    <div key={String(block.id)} className="pa-block">
                      <div className="pa-block-head">
                        <span className="pa-step-id">{String(block.id)}</span>
                        <strong>{text(block.name)}</strong>
                        <span className="badge">{text(block.type)}</span>
                      </div>
                      {block.config && (
                        <pre className="pa-json">{JSON.stringify(block.config, null, 2)}</pre>
                      )}
                    </div>
                  ))}
                </div>
                {connections.length > 0 && (
                  <ul className="small" style={{ margin: "10px 0 0", paddingLeft: 18 }}>
                    {connections.map((c, i) => (
                      <li key={i}><strong>{String(c.from)} → {String(c.to)}</strong> · {text(c.condition)}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {Boolean(agent.agent_instructions) && (
              <div>
                <p className="ws-ba-label">Agent instructions</p>
                <pre className="ws-dev-prompt" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{String(agent.agent_instructions)}</pre>
              </div>
            )}

            {(agent.input_schema || agent.output_schema) && (
              <div className="ws-feature-cards">
                {agent.input_schema && (
                  <div className="ws-feature-card">
                    <strong>Input schema</strong>
                    <pre className="pa-json">{JSON.stringify(agent.input_schema, null, 2)}</pre>
                  </div>
                )}
                {agent.output_schema && (
                  <div className="ws-feature-card">
                    <strong>Output schema</strong>
                    <pre className="pa-json">{JSON.stringify(agent.output_schema, null, 2)}</pre>
                  </div>
                )}
              </div>
            )}

            {list(agent.policy_rules).length > 0 && (
              <div className="ba-item">
                <div className="ba-item-head"><strong>Policy rules &amp; hard stops</strong></div>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {list(agent.policy_rules).map((rule, i) => <li key={i}>{String(rule)}</li>)}
                </ul>
              </div>
            )}

            {gates.length > 0 && (
              <div>
                <p className="ws-ba-label">Approval gates</p>
                <div className="ws-feature-cards">
                  {gates.map((gate, i) => (
                    <div key={i} className="ws-feature-card">
                      <strong>{text(gate.when)}</strong>
                      <p><strong>Approver:</strong> {text(gate.approver)}</p>
                      <p><strong>Sees:</strong> {list(gate.sees).map(String).join(", ") || "—"}</p>
                      <p><strong>On reject:</strong> {text(gate.on_reject)}</p>
                      <p><strong>On timeout:</strong> {text(gate.on_timeout)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {list(agent.do_not_automate).length > 0 && (
              <div className="notice">
                <strong>Do not automate yet</strong>
                <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {list(agent.do_not_automate).map((item, i) => <li key={i}>{String(item)}</li>)}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* Evals & rollout */}
        <section className="panel ws-feature-section" id="evals">
          <div className="panel-head">
            <div>
              <h2>Evals, rollout &amp; monitoring</h2>
              <p>How the workflow is proven before expansion, and what signals tell us it is drifting.</p>
            </div>
          </div>
          <div className="panel-body stack">
            {evals.length > 0 && (
              <div>
                <p className="ws-ba-label">Evals</p>
                <div className="ws-feature-cards">
                  {evals.map((ev, i) => (
                    <div key={i} className="ws-feature-card">
                      <strong>{text(ev.id)} · {text(ev.type)}</strong>
                      <p><strong>Input:</strong> {text(ev.input)}</p>
                      <p><strong>Expected:</strong> {text(ev.expected)}</p>
                      <p><strong>Must not:</strong> {text(ev.must_not)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {rollout.length > 0 && (
              <div>
                <p className="ws-ba-label">Rollout stages</p>
                <div className="stack" style={{ gap: 8 }}>
                  {rollout.map((stage, i) => (
                    <div key={i} className="ba-item">
                      <div className="ba-item-head">
                        <strong>{text(stage.stage)}</strong>
                        <span className="badge">Exit criterion</span>
                      </div>
                      <p className="small" style={{ margin: 0 }}><strong>What runs:</strong> {text(stage.what_runs)}</p>
                      <p className="small muted" style={{ margin: 0 }}><strong>Exit:</strong> {text(stage.exit_criterion)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {monitoring.length > 0 && (
              <div>
                <p className="ws-ba-label">Monitoring</p>
                <div className="ba-item">
                  {monitoring.map((m, i) => (
                    <p key={i} className="small" style={{ margin: "3px 0" }}>
                      <span className="badge">{text(m.type)}</span> <strong>{text(m.signal)}</strong> — {text(m.alert_when)} · owner {text(m.owner)}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Impact & repair */}
        <section className="panel ws-feature-section" id="impact">
          <div className="panel-head">
            <div>
              <h2>Impact model &amp; repair loop</h2>
              <p>Expected baseline-to-target shift, assumptions and how failures get fixed safely.</p>
            </div>
          </div>
          <div className="panel-body stack">
            <div className="ws-feature-cards">
              <div className="ws-feature-card">
                <strong>Baseline</strong>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {list(impact.baseline).map((x, i) => <li key={i}>{String(x)}</li>)}
                </ul>
              </div>
              <div className="ws-feature-card">
                <strong>Target</strong>
                <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {list(impact.target).map((x, i) => <li key={i}>{String(x)}</li>)}
                </ul>
              </div>
            </div>
            {impact.formula && (
              <div className="ba-item">
                <p className="small" style={{ margin: 0 }}><strong>Impact formula:</strong> {String(impact.formula)}</p>
                {list(impact.assumptions).length > 0 && (
                  <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {list(impact.assumptions).map((x, i) => <li key={i}>{String(x)}</li>)}
                  </ul>
                )}
              </div>
            )}
            {list(agent.repair_loop).length > 0 && (
              <div className="ba-item">
                <div className="ba-item-head"><strong>Repair loop</strong></div>
                <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  {list(agent.repair_loop).map((x, i) => <li key={i}>{String(x)}</li>)}
                </ol>
              </div>
            )}
            {humanDecisions.length > 0 && (
              <div className="notice">
                <strong>Human decisions needed</strong>
                <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {humanDecisions.map((d, i) => <li key={i}>{d}</li>)}
                </ul>
              </div>
            )}
          </div>
        </section>

        {versions.length > 1 && (
          <section className="panel">
            <div className="panel-head">
              <div><h2>Version history</h2><p>Every blueprint version keeps its source capture, questions and decisions.</p></div>
            </div>
            <div className="panel-body stack" style={{ gap: 8 }}>
              {versions.map((v) => (
                <Link key={v.id} href={`/automations/${v.id}`} className="ba-library-output">
                  <div>
                    <strong>v{v.version}</strong>
                    <p>{v.status} · {v.createdAt.toISOString().slice(0, 16).replace("T", " ")}</p>
                  </div>
                  {v.id === row.id && <span className="badge ok">Viewing</span>}
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
