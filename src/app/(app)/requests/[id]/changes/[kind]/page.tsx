import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { MarkdownView } from "@/components/MarkdownView";
import { regenerateFeatureChanges } from "@/app/actions/feature-changes";
import {
  FEATURE_CHANGE_KINDS,
  featureChangeKindLabel,
  type FeatureChangeKind,
} from "@/lib/feature-changes";

export const dynamic = "force-dynamic";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isKind(value: string): value is FeatureChangeKind {
  return (FEATURE_CHANGE_KINDS as readonly string[]).includes(value);
}

interface BaselineStateShot {
  id?: string;
  name?: string;
  route?: string;
  state?: string;
  kind?: string;
  screenshot?: string;
}

export default async function RequestChangePage(props: {
  params: Promise<{ id: string; kind: string }>;
}) {
  const params = await props.params;
  const user = await requireUser();
  if (!isKind(params.kind)) notFound();
  const kind = params.kind;

  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    select: { id: true, title: true },
  });
  if (!request) notFound();

  const change = await db.featureChange.findUnique({
    where: { requestId_kind: { requestId: request.id, kind } },
  });
  const latestDemo = kind === "demo"
    ? await db.featureDemo.findFirst({
        where: { requestId: request.id, companyId: user.companyId },
        orderBy: { version: "desc" },
        select: { version: true, createdAt: true, sourceSha: true, summary: true },
      })
    : null;

  const data = parseJson<Record<string, unknown>>(change?.dataJson, {});
  const schemaNoun = kind === "code" ? "files" : "areas";

  let baselineShots: BaselineStateShot[] = [];
  if (kind === "design") {
    const ids = Array.isArray(data.affectedStateIds)
      ? (data.affectedStateIds as unknown[]).filter((id): id is string => typeof id === "string")
      : [];
    const designOutput = await db.workspaceOutput.findUnique({
      where: { companyId_kind: { companyId: user.companyId, kind: "design" } },
      select: { dataJson: true },
    });
    const designData = parseJson<{ states?: BaselineStateShot[] }>(designOutput?.dataJson, {});
    if (ids.length && Array.isArray(designData.states)) {
      const wanted = new Set(ids);
      baselineShots = designData.states.filter(
        (state) => state && typeof state.id === "string" && wanted.has(state.id) && typeof state.screenshot === "string"
      );
    }
  }

  const canRegenerate = can.runPipeline(user.role);
  const versionLabel = kind === "demo" && latestDemo
    ? `v${latestDemo.version}`
    : change
      ? `v${change.version}`
      : "not generated";

  return (
    <div className="settings-page">
      <div className="row" style={{ marginBottom: 8 }}>
        <Link href={`/requests/${request.id}`} className="small muted">
          ← {request.title}
        </Link>
        <div className="spacer" />
        <Link href="/" className="small muted">
          ← Workspace
        </Link>
      </div>

      <header className="page-head">
        <div className="row">
          <div>
            <h1>{featureChangeKindLabel(kind)}</h1>
            <p className="lede">
              {request.title} · {versionLabel}
              {change?.sourceSha || latestDemo?.sourceSha
                ? ` · baseline ${String(change?.sourceSha || latestDemo?.sourceSha).slice(0, 7)}`
                : ""}
            </p>
          </div>
          <div className="spacer" />
          {canRegenerate && (
            <form action={regenerateFeatureChanges}>
              <input type="hidden" name="requestId" value={request.id} />
              <input type="hidden" name="kind" value={kind} />
              <button className="btn secondary small" type="submit">
                Regenerate changes
              </button>
            </form>
          )}
        </div>
      </header>

      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        {FEATURE_CHANGE_KINDS.map((item) => (
          <Link
            key={item}
            href={`/requests/${request.id}/changes/${item}`}
            className={`btn small ${item === kind ? "" : "secondary"}`}
          >
            {featureChangeKindLabel(item)}
          </Link>
        ))}
      </div>

      {!change && !latestDemo ? (
        <section className="panel">
          <div className="panel-body">
            <p className="small muted" style={{ margin: 0 }}>
              No {featureChangeKindLabel(kind).toLowerCase()} have been generated for this
              request yet. They are produced automatically after the plan and stories
              exist, or you can generate them now from the latest baseline Sync
              snapshots.
            </p>
          </div>
        </section>
      ) : (
        <>
          {change?.summary && (
            <p className="small muted" style={{ marginTop: 0 }}>
              {change.summary}
              {change.generatedAt ? ` · generated ${change.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}
              {" "}· {schemaNoun} are relative to the baseline snapshot; nothing in the repository was changed.
            </p>
          )}

          {kind === "demo" && latestDemo && (
            <section className="panel" style={{ marginBottom: 14 }}>
              <div className="panel-head">
                <div>
                  <h2>Feature demo · v{latestDemo.version}</h2>
                  <p className="small muted" style={{ margin: 0 }}>
                    Speculative app preview built from the baseline design snapshot plus this
                    request&apos;s intended changes. Not deployed code.
                  </p>
                </div>
                <a
                  className="btn small"
                  href={`/api/feature-demos/${request.id}?v=${latestDemo.version}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open demo URL ↗
                </a>
              </div>
              <div className="panel-body" style={{ paddingTop: 0 }}>
                <iframe
                  key={latestDemo.version}
                  title={`Feature demo v${latestDemo.version}: ${request.title}`}
                  src={`/api/feature-demos/${request.id}?v=${latestDemo.version}`}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  style={{
                    width: "100%",
                    height: 680,
                    border: "1px solid var(--line, #e5e5e5)",
                    borderRadius: 8,
                    background: "#fff",
                  }}
                />
              </div>
            </section>
          )}

          {kind === "design" && baselineShots.length > 0 && (
            <section className="panel" style={{ marginBottom: 14 }}>
              <div className="panel-head">
                <div>
                  <h2>Affected baseline screens</h2>
                  <p className="small muted" style={{ margin: 0 }}>
                    Real screens captured from the baseline snapshot at sync time.
                  </p>
                </div>
              </div>
              <div
                className="panel-body"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                  gap: 12,
                  paddingTop: 0,
                }}
              >
                {baselineShots.slice(0, 8).map((state, index) => (
                  <figure key={state.id ?? index} style={{ margin: 0 }}>
                    <img
                      src={state.screenshot}
                      alt={`${state.name ?? "Screen"} baseline`}
                      style={{
                        width: "100%",
                        display: "block",
                        borderRadius: 6,
                        border: "1px solid var(--line, #e5e5e5)",
                      }}
                    />
                    <figcaption className="small muted" style={{ marginTop: 4 }}>
                      {state.name} · <span className="mono">{state.route}</span> · {state.state}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </section>
          )}

          {change?.content && (
            <section className="panel">
              <div className="panel-body">
                <MarkdownView content={change.content} />
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
