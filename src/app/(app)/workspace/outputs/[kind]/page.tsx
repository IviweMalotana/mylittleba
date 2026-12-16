import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { isSyncKind, stepMeta } from "@/lib/sync";

export const dynamic = "force-dynamic";

export default async function WorkspaceOutputPage(props: {
  params: Promise<{ kind: string }>;
}) {
  const { kind } = await props.params;
  if (!isSyncKind(kind)) notFound();
  const user = await requireUser();
  const meta = stepMeta(kind);
  const output = await db.workspaceOutput.findUnique({
    where: { companyId_kind: { companyId: user.companyId, kind } },
  });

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
        {output?.status === "done" && (
          <span className="badge ok">{output.changeLabel || "synced"}</span>
        )}
      </header>

      {!output || output.status !== "done" ? (
        <div className="panel">
          <div className="panel-body">
            <p className="muted" style={{ margin: 0 }}>
              This output has not been synced yet. Run its step from the Sync task
              on your Workspace.
            </p>
          </div>
        </div>
      ) : (
        <div className="panel">
          <div className="panel-head">
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>{output.summary}</h2>
              <p className="muted small" style={{ margin: "4px 0 0" }}>
                Last commit {output.updatedAt.toLocaleString("en-GB", {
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
            <pre style={{ whiteSpace: "pre-wrap", margin: 0, fontFamily: "inherit", fontSize: 14, lineHeight: 1.65 }}>
              {output.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
