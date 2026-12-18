import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import { isSyncKind, stepMeta } from "@/lib/sync";
import { UmlViewer, type UmlDiagramView } from "@/components/UmlViewer";
import { DesignOutput } from "@/components/DesignOutput";
import { DesignSystemView } from "@/components/DesignSystemView";
import type { DesignSystemTokens } from "@/lib/design-system";

export const dynamic = "force-dynamic";

function parseDesign(dataJson: string): {
  states: Array<{
    id: string;
    name: string;
    route: string;
    state: string;
    kind: string;
    role?: string;
    description?: string;
    screenshot: string;
  }>;
  previewUrl: string | null;
  designSystem: DesignSystemTokens | null;
} {
  try {
    const data = JSON.parse(dataJson || "{}") as {
      states?: unknown;
      previewUrl?: unknown;
      designSystem?: DesignSystemTokens;
    };
    const states = Array.isArray(data.states)
      ? data.states
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) &&
              typeof (item as { screenshot?: unknown }).screenshot === "string" &&
              (item as { screenshot: string }).screenshot.startsWith("data:image/")
          )
          .map((item, index) => ({
            id: String(item.id ?? `state-${index + 1}`),
            name: String(item.name ?? "Screen"),
            route: String(item.route ?? "/"),
            state: String(item.state ?? "Default"),
            kind: String(item.kind ?? "page"),
            role: typeof item.role === "string" ? item.role : undefined,
            description:
              typeof item.description === "string" ? item.description : undefined,
            screenshot: String(item.screenshot),
          }))
      : [];
    return {
      states,
      previewUrl: typeof data.previewUrl === "string" ? data.previewUrl : null,
      designSystem:
        data.designSystem && Array.isArray(data.designSystem.colors)
          ? data.designSystem
          : null,
    };
  } catch {
    return { states: [], previewUrl: null, designSystem: null };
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
  const view: "screens" | "system" =
    searchParams?.view === "system" ? "system" : "screens";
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
          {done && kind === "design" && (
            <>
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
                <a
                  href={previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn small"
                >
                  Live app ↗
                </a>
              )}
            </>
          )}
          <form action="/api/workspace/sync" method="post">
            <input type="hidden" name="next" value={`/workspace/outputs/${kind}`} />
            <input type="hidden" name="kind" value={kind} />
            <button className="btn secondary small" type="submit">
              {done ? "Resync" : "Sync"}
            </button>
          </form>
        </div>
      </header>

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
          {view === "system" ? (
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
          ) : (
            <>
              <DesignOutput
                key={output.updatedAt.toISOString()}
                states={design.states}
                previewUrl={design.previewUrl ?? previewUrl}
              />
              {previewUrl && previewRoles.length > 0 && (
                <section className="panel" style={{ marginTop: 14 }}>
                  <div className="panel-head">
                    <div>
                      <h2 style={{ margin: 0, fontSize: 16 }}>Demo role accounts</h2>
                      <p className="muted small" style={{ margin: "4px 0 0" }}>
                        Sign in as each role in the live app to test permissions.
                      </p>
                    </div>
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
          )}        </>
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
