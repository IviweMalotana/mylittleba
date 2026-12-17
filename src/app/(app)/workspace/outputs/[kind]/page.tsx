import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { isSyncKind, stepMeta, type WorkspaceScreen } from "@/lib/sync";
import { UmlViewer, type UmlDiagramView } from "@/components/UmlViewer";
import { startSyncStep } from "@/app/actions/workspace";

export const dynamic = "force-dynamic";

function parseDesign(dataJson: string): {
  screens: WorkspaceScreen[];
  prototypeHtml: string;
  components: string[];
} {
  try {
    const data = JSON.parse(dataJson || "{}") as {
      screens?: WorkspaceScreen[];
      prototypeHtml?: string;
      components?: string[];
    };
    return {
      screens: Array.isArray(data.screens)
        ? data.screens.filter((screen) => screen && typeof screen.name === "string")
        : [],
      prototypeHtml: typeof data.prototypeHtml === "string" ? data.prototypeHtml : "",
      components: Array.isArray(data.components) ? data.components : [],
    };
  } catch {
    return { screens: [], prototypeHtml: "", components: [] };
  }
}

function parseUml(dataJson: string): UmlDiagramView[] {
  try {
    const data = JSON.parse(dataJson || "{}") as { diagrams?: UmlDiagramView[] };
    if (!Array.isArray(data.diagrams)) return [];
    return data.diagrams.filter(
      (diagram) =>
        diagram &&
        typeof diagram.label === "string" &&
        typeof diagram.source === "string"
    );
  } catch {
    return [];
  }
}

export default async function WorkspaceOutputPage(props: {
  params: Promise<{ kind: string }>;
}) {
  const { kind } = await props.params;
  if (!isSyncKind(kind)) notFound();
  if (kind === "code") redirect("/dashboard");
  const user = await requireUser();
  const meta = stepMeta(kind);
  const output = await db.workspaceOutput.findUnique({
    where: { companyId_kind: { companyId: user.companyId, kind } },
  });

  const done = output?.status === "done";
  const design = kind === "design" ? parseDesign(output?.dataJson ?? "") : null;
  const uml = kind === "uml" ? parseUml(output?.dataJson ?? "") : [];

  return (
    <div className="page">
      <div className="small muted" style={{ marginBottom: 14 }}>
        <Link href="/dashboard">← Workspace</Link>
      </div>
      <header className="page-head">
        <div>
          <p className="eyebrow">Workspace output</p>
          <h1>{meta.label.replace(/^Sync /, "")}</h1>
          <p className="lede">{meta.blurb}</p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {done && <span className="badge ok">{output?.changeLabel || "synced"}</span>}
          {(done || output?.finishedAt) && (
            <form action={startSyncStep}>
              <input type="hidden" name="kind" value={kind} />
              <button className="btn secondary small" type="submit">
                Resync
              </button>
            </form>
          )}
        </div>
      </header>

      {!output || !done ? (
        <div className="panel">
          <div className="panel-body">
            <p className="muted" style={{ margin: 0 }}>
              This output has not been synced yet. Run its step from the Sync task
              on your Workspace.
            </p>
          </div>
        </div>
      ) : kind === "design" && design ? (
        <>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 style={{ margin: 0, fontSize: 16 }}>Clickable prototype</h2>
                <p className="muted small" style={{ margin: "4px 0 0" }}>
                  {output.summary} · Last synced{" "}
                  {output.updatedAt.toLocaleString("en-GB", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              </div>
              <span className="badge">{design.screens.length} screens</span>
            </div>
            <div className="panel-body">
              {design.prototypeHtml ? (
                <iframe
                  key={output.updatedAt.toISOString()}
                  title="Clickable app prototype"
                  src={`/api/workspace/prototype?v=${encodeURIComponent(
                    output.updatedAt.toISOString()
                  )}`}
                  sandbox="allow-scripts"
                  style={{
                    width: "100%",
                    height: "min(72vh, 680px)",
                    border: "1px solid #e3e1da",
                    borderRadius: 8,
                    background: "#fff",
                    display: "block",
                  }}
                />
              ) : (
                <p className="small muted" style={{ margin: 0 }}>
                  No prototype was stored for this design sync yet. Resync design
                  to build one.
                </p>
              )}
            </div>
          </section>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head">
              <div>
                <h2 style={{ margin: 0, fontSize: 16 }}>Screens</h2>
                <p className="muted small" style={{ margin: "4px 0 0" }}>
                  Every screen detected in the repository.
                </p>
              </div>
              <span className="badge">{design.screens.length}</span>
            </div>
            <div className="panel-body">
              {design.screens.length === 0 ? (
                <p className="small muted" style={{ margin: 0 }}>
                  No screens were detected in the repository file tree.
                </p>
              ) : (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
                    gap: 10,
                  }}
                >
                  {design.screens.map((screen) => (
                    <Link
                      key={screen.id}
                      href={`/workspace/outputs/design#${encodeURIComponent(screen.id)}`}
                      className="panel"
                      style={{
                        padding: 12,
                        borderRadius: 8,
                        textDecoration: "none",
                        color: "inherit",
                      }}
                    >
                      <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontWeight: 500, fontSize: 13.5 }}>
                          {screen.name}
                        </strong>
                        <span className="badge">{screen.confidence}</span>
                      </div>
                      {screen.route && (
                        <p className="mono small muted" style={{ margin: "5px 0 0" }}>
                          {screen.route}
                        </p>
                      )}
                      <p className="small muted" style={{ margin: "6px 0 0" }}>
                        {screen.purpose}
                      </p>
                      {screen.states?.length > 0 && (
                        <div className="row" style={{ gap: 4, flexWrap: "wrap", marginTop: 8 }}>
                          {screen.states.map((state) => (
                            <span key={state} className="badge">
                              {state}
                            </span>
                          ))}
                        </div>
                      )}
                    </Link>
                  ))}
                </div>
              )}
              {design.components.length > 0 && (
                <p className="small muted" style={{ margin: "14px 0 0" }}>
                  Components detected: {design.components.join(", ")}
                </p>
              )}
            </div>
          </section>
        </>
      ) : kind === "uml" ? (
        <UmlViewer diagrams={uml} />
      ) : (
        <div className="panel">
          <div className="panel-head">
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>{output.summary}</h2>
              <p className="muted small" style={{ margin: "4px 0 0" }}>
                Last commit{" "}
                {output.updatedAt.toLocaleString("en-GB", {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                {output.model ? ` · ${output.model}` : ""}
              </p>
            </div>
          </div>
          <div className="panel-body">
            <pre
              style={{
                whiteSpace: "pre-wrap",
                margin: 0,
                fontFamily: "inherit",
                fontSize: 14,
                lineHeight: 1.65,
              }}
            >
              {output.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
