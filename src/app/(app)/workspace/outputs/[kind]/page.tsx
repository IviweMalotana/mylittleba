import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import { isSyncKind, stepMeta, type WorkspaceScreen } from "@/lib/sync";
import { UmlViewer, type UmlDiagramView } from "@/components/UmlViewer";
import { DesignOutput } from "@/components/DesignOutput";
import { DesignSystemView } from "@/components/DesignSystemView";
import type { DesignSystemTokens } from "@/lib/design-system";

export const dynamic = "force-dynamic";

function parseDesign(dataJson: string): {
  screens: WorkspaceScreen[];
  prototypeHtml: string;
  components: string[];
  appTitle: string;
  designSystem: DesignSystemTokens | null;
} {
  try {
    const data = JSON.parse(dataJson || "{}") as {
      repo?: string;
      screens?: WorkspaceScreen[];
      prototypeHtml?: string;
      components?: string[];
      designSystem?: DesignSystemTokens;
    };
    const repoName = (data.repo ?? "").split("/").pop() ?? "";
    const appTitle = repoName
      ? repoName.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : "App";
    return {
      screens: Array.isArray(data.screens)
        ? data.screens.filter((screen) => screen && typeof screen.name === "string")
        : [],
      prototypeHtml: typeof data.prototypeHtml === "string" ? data.prototypeHtml : "",
      components: Array.isArray(data.components) ? data.components : [],
      appTitle,
      designSystem:
        data.designSystem && Array.isArray(data.designSystem.colors)
          ? data.designSystem
          : null,
    };
  } catch {
    return {
      screens: [],
      prototypeHtml: "",
      components: [],
      appTitle: "App",
      designSystem: null,
    };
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
  searchParams?: Promise<{ view?: string }>;
}) {
  const { kind } = await props.params;
  const searchParams = await props.searchParams;
  if (!isSyncKind(kind)) notFound();
  if (kind === "code") redirect("/dashboard");
  const user = await requireUser();
  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { appBaseUrl: true, previewRolesCipher: true, previewDevice: true },
  });
  const previewUrl = company?.appBaseUrl ?? null;
  const previewDevice = company?.previewDevice === "mobile" ? "mobile" : "desktop";
  let previewRoles: Array<{ role: string; email: string; password: string }> = [];
  if (company?.previewRolesCipher) {
    try {
      const raw = decryptSecret(company.previewRolesCipher);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          previewRoles = parsed
            .filter(
              (row): row is { role: string; email: string; password?: string } =>
                Boolean(row) &&
                typeof (row as { role?: unknown }).role === "string" &&
                typeof (row as { email?: unknown }).email === "string"
            )
            .map((row) => ({
              role: row.role,
              email: row.email,
              password: row.password ?? "",
            }));
        }
      }
    } catch {
      previewRoles = [];
    }
  }
  const view:
    | "screens"
    | "system"
    | "live" =
    searchParams?.view === "system"
      ? "system"
      : searchParams?.view === "live" && previewUrl
        ? "live"
        : "screens";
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
          {done && kind === "design" && previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
              className="btn small"
            >
              Open live demo app ↗
            </a>
          )}
          {(done || output?.finishedAt) && (
            <form action="/api/workspace/sync" method="post">
              <input type="hidden" name="next" value={`/workspace/outputs/${kind}`} />
              <input type="hidden" name="kind" value={kind} />
              <button className="btn secondary small" type="submit">
                Resync
              </button>
            </form>
          )}
        </div>
      </header>

      {done && kind === "design" && (
        <div className="row" style={{ gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
          <Link
            href="/workspace/outputs/design"
            className={`btn small ${view === "screens" ? "" : "secondary"}`}
          >
            Prototype &amp; screens
          </Link>
          <Link
            href="/workspace/outputs/design?view=system"
            className={`btn small ${view === "system" ? "" : "secondary"}`}
          >
            Design system
          </Link>
          {previewUrl && (
            <Link
              href="/workspace/outputs/design?view=live"
              className={`btn small ${view === "live" ? "" : "secondary"}`}
            >
              Live app
            </Link>
          )}
        </div>
      )}

      {done && kind === "design" && !previewUrl && (
        <div className="notice" style={{ marginBottom: 14 }}>
          <span className="small">
            Live prototype is not configured yet — derived previews are shown. Set
            the live app URL and demo role accounts in the Workspace connection card
            “Live preview app”, then Resync design to capture the real app.
          </span>
        </div>
      )}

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
          <div className="small muted" style={{ marginBottom: 12 }}>
            {output.summary} · Last synced{" "}
            {output.updatedAt.toLocaleString("en-GB", {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
          {view === "live" && previewUrl ? (
            <>
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h2 style={{ margin: 0, fontSize: 16 }}>Live app prototype</h2>
                    <p className="muted small" style={{ margin: "4px 0 0" }}>
                      Running copy at <span className="mono">{previewUrl}</span> — click
                      through and test roles below. If the frame stays blank the app
                      blocks embedding; use <strong>Open in new tab</strong>.
                    </p>
                  </div>
                  <a
                    href={previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn secondary small"
                  >
                    Open in new tab ↗
                  </a>
                </div>
                <div className="panel-body">
                  {previewDevice === "mobile" ? (
                    <div style={{ display: "grid", placeItems: "center", padding: "8px 0" }}>
                      <div
                        style={{
                          width: 390,
                          maxWidth: "100%",
                          border: "10px solid #17191f",
                          borderRadius: 40,
                          background: "#17191f",
                          padding: "10px 0 14px",
                          boxShadow: "0 20px 45px rgba(0,0,0,.18)",
                        }}
                      >
                        <div
                          style={{
                            width: 90,
                            height: 18,
                            margin: "0 auto 8px",
                            borderRadius: 10,
                            background: "#17191f",
                            border: "1px solid #2a2e38",
                          }}
                        />
                        <iframe
                          title="Live app prototype"
                          src={previewUrl}
                          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                          referrerPolicy="no-referrer-when-downgrade"
                          style={{
                            width: "100%",
                            height: "min(70vh, 760px)",
                            border: 0,
                            borderRadius: 22,
                            background: "#fff",
                            display: "block",
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <iframe
                      title="Live app prototype"
                      src={previewUrl}
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                      referrerPolicy="no-referrer-when-downgrade"
                      style={{
                        width: "100%",
                        height: "min(76vh, 760px)",
                        border: "1px solid #e3e1da",
                        borderRadius: 8,
                        background: "#fff",
                        display: "block",
                      }}
                    />
                  )}
                </div>
              </section>
              {previewRoles.length > 0 && (
                <section className="panel" style={{ marginTop: 14 }}>
                  <div className="panel-head">
                    <div>
                      <h2 style={{ margin: 0, fontSize: 16 }}>Demo role accounts</h2>
                      <p className="muted small" style={{ margin: "4px 0 0" }}>
                        Sign in as each role in the live app to check permissions and
                        visibility.
                      </p>
                    </div>
                    <span className="badge">{previewRoles.length}</span>
                  </div>
                  <div className="panel-body">
                    <div style={{ overflowX: "auto" }}>
                      <table className="audit-table">
                        <thead>
                          <tr>
                            <th>Role</th>
                            <th>Email</th>
                            <th>Password</th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewRoles.map((row) => (
                            <tr key={`${row.role}-${row.email}`}>
                              <td>{row.role}</td>
                              <td className="mono small">{row.email}</td>
                              <td className="mono small">{row.password || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}
            </>
          ) : view === "system" ? (
            design.designSystem ? (
              <DesignSystemView ds={design.designSystem} />
            ) : (
              <div className="panel">
                <div className="panel-body">
                  <p className="small muted" style={{ margin: 0 }}>
                    No design system was stored for this sync yet. Resync design to
                    extract colors, typography and components from the repo.
                  </p>
                </div>
              </div>
            )
          ) : design.prototypeHtml ? (
            <DesignOutput
              key={output.updatedAt.toISOString()}
              screens={design.screens}
              components={design.components}
              appTitle={design.appTitle}
              prototypeSrc={`/api/workspace/prototype?v=${encodeURIComponent(
                output.updatedAt.toISOString()
              )}`}
            />
          ) : (
            <div className="panel">
              <div className="panel-body">
                <p className="small muted" style={{ margin: 0 }}>
                  No visual prototype was stored for this design sync yet. Resync
                  design to build the screens and clickable prototype.
                </p>
              </div>
            </div>
          )}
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
