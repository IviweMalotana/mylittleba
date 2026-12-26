import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { createProcessBlueprintAction } from "@/app/actions/process-architect";

export const dynamic = "force-dynamic";

export default async function NewAutomationPage(props: {
  searchParams?: Promise<{ requestId?: string; error?: string }>;
}) {
  const params = await props.searchParams;
  const user = await requireUser();
  const [company, requests] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { name: true, about: true, voice: true },
    }),
    db.request.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      take: 60,
      select: {
        id: true,
        title: true,
        description: true,
        discoveryBrief: true,
        brd: { select: { narrative: true } },
      },
    }),
  ]);
  const selected = requests.find((r) => r.id === params?.requestId) ?? null;
  const existingArtefacts = selected
    ? [
        `Request: ${selected.title}`,
        selected.description ? `Description: ${selected.description}` : "",
        selected.discoveryBrief ? `Confirmed discovery brief:\n${selected.discoveryBrief}` : "",
        selected.brd?.narrative ? `BRD narrative:\n${selected.brd.narrative}` : "",
      ]
        .filter(Boolean)
        .join("\n\n")
    : "";
  const canRun = can.runPipeline(user.role);

  return (
    <div className="ws-shell">
      <WorkspaceHeader compact />
      <div className="page">
        <div className="row" style={{ marginBottom: 10 }}>
          <Link href="/automations" className="small muted">← Automations</Link>
        </div>
        <header className="page-head">
          <div>
            <p className="eyebrow">Process-to-Agent Architect</p>
            <h1>New blueprint</h1>
            <p className="small muted pa-new-head" style={{ margin: "8px 0 0" }}>
              Give the architect real evidence: event traces are strongest, then system exports and documents,
              then screen recordings with OCR + transcript, then interviews. Video-only steps are marked lower
              confidence and the agent asks blocking questions instead of inventing a process.
            </p>
          </div>
        </header>

        {params?.error === "title" && (
          <div className="notice" style={{ marginBottom: 14 }}>Give the blueprint a title (at least 3 characters).</div>
        )}
        {params?.error === "capture" && (
          <div className="notice" style={{ marginBottom: 14 }}>
            Add a capture bundle with at least a few lines of evidence.
          </div>
        )}
        {!canRun ? (
          <div className="notice">Your role cannot create automation blueprints.</div>
        ) : (
          <form action={createProcessBlueprintAction} className="panel ba-form pa-new-form">
            <div className="panel-body stack" style={{ gap: 14 }}>
              <div className="ba-grid-2">
                <label>
                  Blueprint title
                  <input name="title" required minLength={3} placeholder="e.g. Failed payment recovery" />
                </label>
                <label>
                  Process name
                  <input name="processName" placeholder="e.g. Failed payment recovery" />
                </label>
              </div>
              <label>
                Link to a feature (optional)
                <select name="requestId" defaultValue={selected?.id ?? ""}>
                  <option value="">No linked feature — workspace-level process</option>
                  {requests.map((request) => (
                    <option key={request.id} value={request.id}>
                      {request.title.slice(0, 120)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Company context
                <textarea
                  name="companyContext"
                  rows={3}
                  defaultValue={[company?.name, company?.about, company?.voice].filter(Boolean).join("\n")}
                  placeholder="What the company does, customers, teams, regulations, constraints, tools."
                />
              </label>
              <label>
                Capture bundle
                <textarea
                  name="captureBundle"
                  rows={14}
                  required
                  className="mono"
                  placeholder={`SOURCE 1 — event_trace id: trace-001 started_at: ...
  00:00.4 click [Stripe > Payments > Failed] ...
  00:06.8 read decline_code="insufficient_funds" ...

SOURCE 2 — document id: doc-policy-v3 ...
SOURCE 3 — interview id: int-01 ...
SOURCE 4 — screen_recording id: rec-02 frames/OCR/transcript ...
SOURCE 5 — sample_cases rows: [...]`}
                />
              </label>
              <div className="ba-grid-2">
                <label>
                  Systems &amp; access
                  <textarea
                    name="systems"
                    rows={4}
                    placeholder="Stripe: read payments/invoices; write access not yet granted.&#10;HubSpot: read companies/owners.&#10;Unknown: finance ERP."
                  />
                </label>
                <label>
                  Baseline
                  <textarea
                    name="baseline"
                    rows={4}
                    placeholder="Volume, cycle time, error rate, manual effort — only if known."
                  />
                </label>
              </div>
              <label>
                Sample cases
                <textarea
                  name="sampleCases"
                  rows={4}
                  className="mono"
                  placeholder="Real or anonymised examples with inputs and outcomes. Do not paste secrets or card data."
                />
              </label>
              <label>
                Existing artefacts from MyLittleBA
                <textarea
                  name="existingArtefacts"
                  rows={4}
                  defaultValue={existingArtefacts}
                  placeholder="Confirmed brief, BRD, process models, diagrams, open decisions."
                />
              </label>
              <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                <button className="btn" type="submit">Generate process blueprint</button>
                <Link href="/automations" className="btn secondary">Cancel</Link>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                The architect returns a proposal for BA review only. It never approves, deploys or changes
                production.
              </p>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
