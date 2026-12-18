import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { isSyncKind, stepMeta } from "@/lib/sync";

export const dynamic = "force-dynamic";

export default async function WorkspaceOutputHistoryPage(props: {
  params: Promise<{ kind: string }>;
}) {
  const { kind } = await props.params;
  if (!isSyncKind(kind)) notFound();
  const user = await requireUser();
  const meta = stepMeta(kind);
  const versions = await db.workspaceOutputVersion
    .findMany({
      where: { companyId: user.companyId, kind },
      orderBy: { createdAt: "desc" },
      take: 60,
    })
    .catch(() => []);

  return (
    <div className="page">
      <div className="small muted" style={{ marginBottom: 14 }}>
        <Link href="/dashboard">← Workspace</Link>
      </div>
      <header className="page-head">
        <div>
          <p className="eyebrow">History</p>
          <h1>{meta.label.replace(/^Sync /, "")}</h1>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Link href={`/workspace/outputs/${kind}`} className="btn secondary small">
            Open current
          </Link>
          <Link href="/dashboard" className="btn secondary small">
            Back to tiles
          </Link>
        </div>
      </header>

      {versions.length === 0 ? (
        <div className="panel">
          <div className="panel-body">
            <p className="small muted" style={{ margin: 0 }}>
              No history yet. Each Sync or Resync adds a snapshot here.
            </p>
          </div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {versions.map((version) => (
            <details key={version.id} className="panel" style={{ margin: 0, padding: 0 }}>
              <summary
                style={{
                  cursor: "pointer",
                  padding: "12px 14px",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  alignItems: "baseline",
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: 13.5 }}>
                  {version.createdAt.toLocaleString("en-GB", {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  {" · "}
                  <span className="muted">{version.summary || version.changeLabel || "snapshot"}</span>
                </span>
                <span className="small muted mono">
                  {version.sourceSha ? version.sourceSha.slice(0, 7) : version.changeLabel}
                </span>
              </summary>
              <div style={{ padding: "0 14px 14px" }}>
                {version.content ? (
                  <pre
                    style={{
                      whiteSpace: "pre-wrap",
                      margin: 0,
                      fontFamily: "inherit",
                      fontSize: 12.5,
                      lineHeight: 1.6,
                      maxHeight: 320,
                      overflow: "auto",
                      color: "#555",
                    }}
                  >
                    {version.content.slice(0, 4000)}
                  </pre>
                ) : (
                  <p className="small muted" style={{ margin: 0 }}>
                    Snapshot stored ({Math.round(version.dataJson.length / 1024)} KB of structured data).
                  </p>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
