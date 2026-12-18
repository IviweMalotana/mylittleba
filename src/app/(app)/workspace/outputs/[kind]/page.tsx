import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";
import { isSyncKind, stepMeta } from "@/lib/sync";
import { UmlViewer, type UmlDiagramView } from "@/components/UmlViewer";
import { DesignOutput } from "@/components/DesignOutput";
import { DesignSystemView } from "@/components/DesignSystemView";
import { MarkdownView } from "@/components/MarkdownView";
import { StoriesView } from "@/components/StoriesView";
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

function parseStorySections(content: string): Array<{ title: string; body: string }> {
  const lines = content.split(/\r?\n/);
  const sections: Array<{ title: string; body: string[] }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const match = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (match) {
      current = { title: match[1].replace(/^Story\s+\d+\s*[:.-]\s*/i, "").trim(), body: [] };
      sections.push(current);
    } else if (current) {
      current.body.push(line);
    } else if (line.trim()) {
      current = { title: "Overview", body: [line] };
      sections.push(current);
    }
  }
  return sections
    .map((section) => ({
      title: section.title,
      body: section.body.join("\n").trim(),
    }))
    .filter((section) => section.title || section.body);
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
  const view: "screens" | "system" | "bugs" =
    searchParams?.view === "system"
      ? "system"
      : searchParams?.view === "bugs"
        ? "bugs"
        : "screens";
  const meta = stepMeta(kind);
  const output = await db.workspaceOutput.findUnique({
    where: { companyId_kind: { companyId: user.companyId, kind } },
  });

  const done = output?.status === "done";
  const design = kind === "design" ? parseDesign(output?.dataJson ?? "") : null;
  const uml = kind === "uml" ? parseUml(output?.dataJson ?? "") : [];

  const bugs: Array<{
    id: string;
    title: string;
    severity: string;
    source: string;
    detail: string;
    fixTitle: string;
    fixDescription: string;
  }> = [];
  if (kind === "release" && view === "bugs") {
    try {
      const rows = await db.workspaceOutput.findMany({
        where: { companyId: user.companyId },
        select: { kind: true, status: true, error: true },
      });
      for (const row of rows) {
        if (row.status === "error" && row.error) {
          bugs.push({
            id: `sync-${row.kind}`,
            title: `${row.kind.replace(/^sync_/, "")} sync failed`,
            severity: "high",
            source: "Deployment / sync",
            detail: row.error,
            fixTitle: `Fix ${row.kind.replace(/^sync_/, "")} sync failure`,
            fixDescription: `The ${row.kind.replace(/^sync_/, "")} sync failed with: ${row.error}. Please investigate and fix.`,
          });
        }
      }
    } catch {
      // ignore bug scan query errors
    }
    try {
      const defects = await db.defect.findMany({
        where: {
          request: { companyId: user.companyId },
          status: { in: ["open", "in_progress"] },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true,
          title: true,
          severity: true,
          status: true,
          steps: true,
          expected: true,
          actual: true,
        },
      });
      for (const defect of defects) {
        bugs.push({
          id: `defect-${defect.id}`,
          title: defect.title,
          severity: defect.severity,
          source: `UAT defect · ${defect.status}`,
          detail: [defect.steps, defect.expected && `Expected: ${defect.expected}`, defect.actual && `Actual: ${defect.actual}`]
            .filter(Boolean)
            .join("\n"),
          fixTitle: `Fix bug: ${defect.title}`,
          fixDescription: `${defect.actual || defect.title}\n\nSteps: ${defect.steps || "n/a"}\nExpected: ${defect.expected || "n/a"}`,
        });
      }
    } catch {
      // ignore
    }
    if (!previewUrl) {
      bugs.push({
        id: "preview-missing",
        title: "Live preview app is not configured",
        severity: "medium",
        source: "Deployment",
        detail: "Design sync cannot capture real screens without a hosted preview URL and demo account.",
        fixTitle: "Configure live preview app",
        fixDescription: "Set up a hosted preview app URL and demo account for this workspace so Design sync can crawl the real app.",
      });
    } else {
      try {
        const res = await fetch(previewUrl, {
          method: "HEAD",
          redirect: "follow",
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok && res.status >= 400) {
          bugs.push({
            id: "preview-unreachable",
            title: `Preview app returned HTTP ${res.status}`,
            severity: "high",
            source: "Deployment",
            detail: `${previewUrl} responded with ${res.status}. Users cannot open the live prototype.`,
            fixTitle: "Fix preview app deployment",
            fixDescription: `The preview app at ${previewUrl} is returning HTTP ${res.status}. Please restore it.`,
          });
        }
        const frame = res.headers.get("x-frame-options") ?? "";
        const csp = res.headers.get("content-security-policy") ?? "";
        if (/deny/i.test(frame) || /frame-ancestors\s+'none'/i.test(csp)) {
          bugs.push({
            id: "preview-frame-blocked",
            title: "Preview app blocks embedding",
            severity: "low",
            source: "UX / deployment",
            detail: "The preview sends X-Frame-Options DENY or frame-ancestors 'none', so it can only open as a separate link.",
            fixTitle: "Allow preview app to be embedded",
            fixDescription: "Update response headers so the rebuilt preview app can be framed inside MyLittleBA while still blocking third-party origins.",
          });
        }
      } catch {
        bugs.push({
          id: "preview-down",
          title: "Preview app is unreachable",
          severity: "high",
          source: "Deployment",
          detail: `${previewUrl} did not respond within 5 seconds.`,
          fixTitle: "Fix unreachable preview app",
          fixDescription: `The preview app at ${previewUrl} is unreachable. Please check the deployment.`,
        });
      }
    }
  }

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
                  title={previewUrl}
                >
                  Live app ↗
                </a>
              )}
            </>
          )}
          {done && kind === "release" && (
            <>
              <Link
                href="/workspace/outputs/release"
                className={`btn small ${view === "bugs" ? "secondary" : ""}`}
              >
                Release notes
              </Link>
              <Link
                href="/workspace/outputs/release?view=bugs"
                className={`btn small ${view === "bugs" ? "" : "secondary"}`}
              >
                Bugs
              </Link>
            </>
          )}
          <form action="/api/workspace/sync" method="post">
            <input type="hidden" name="next" value={`/workspace/outputs/${kind}${view === "bugs" ? "?view=bugs" : ""}`} />
            <input type="hidden" name="kind" value={kind} />
            <button className="btn secondary small" type="submit">
              {done ? "Resync" : "Sync"}
            </button>
          </form>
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
      ) : kind === "stories" ? (
        <StoriesView content={output.content} />
      ) : kind === "release" && view === "bugs" ? (
        <div className="stack" style={{ gap: 10 }}>
          {bugs.length === 0 ? (
            <div className="panel">
              <div className="panel-body">
                <p className="small muted" style={{ margin: 0 }}>
                  No bugs or deployment/UX issues detected right now.
                </p>
              </div>
            </div>
          ) : (
            bugs.map((bug) => (
              <div key={bug.id} className="panel" style={{ margin: 0 }}>
                <div className="panel-body stack" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                    <strong style={{ fontWeight: 550, fontSize: 14 }}>{bug.title}</strong>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`badge ${bug.severity === "critical" || bug.severity === "high" ? "bug" : ""}`}>
                        {bug.severity}
                      </span>
                      <span className="badge">{bug.source}</span>
                    </div>
                  </div>
                  <p className="small muted" style={{ margin: 0, whiteSpace: "pre-wrap", lineHeight: 1.6 }}>
                    {bug.detail}
                  </p>
                  <div>
                    <Link
                      href={`/requests/new?title=${encodeURIComponent(bug.fixTitle)}&description=${encodeURIComponent(bug.fixDescription)}`}
                      className="btn small"
                    >
                      Fix bug
                    </Link>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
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
          <div className="panel-body" style={{ maxWidth: 860 }}>
            <MarkdownView content={output.content} />
          </div>
        </div>
      )}
    </div>
  );
}
