import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { DesignPrototype } from "@/components/DesignPrototype";
import { AutoRefresh } from "@/components/AutoRefresh";
import {
  deleteFeatureEnvironment,
  retryBaselineEnvironment,
  retryFeatureEnvironment,
} from "@/app/actions/preview-environments";
import {
  designVersionById,
  designVersionHistory,
  latestDesignVersion,
} from "@/lib/design/graph";

export const dynamic = "force-dynamic";

function parseRouteList(raw: string | null | undefined, extractor: (data: Record<string, unknown>) => unknown): string[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const list = extractor(data);
    if (!Array.isArray(list)) return [];
    return Array.from(
      new Set(
        list
          .map((item) => (item && typeof item === "object" ? (item as { route?: unknown }).route : null))
          .filter((route): route is string => typeof route === "string" && route.startsWith("/") && !/\.(mp4|webm|png|jpe?g|gif|svg|webp|ico|pdf|css|js|map)$/i.test(route))
      )
    );
  } catch {
    return [];
  }
}

function envRouteUrl(base: string, route: string): string {
  return `${base.replace(/\/$/, "")}${route.startsWith("/") ? route : `/${route}`}`;
}

function envStatusLabel(status: string): string {
  if (status === "ready") return "Ready";
  if (status === "provisioning") return "Building…";
  if (status === "error") return "Failed";
  return status;
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleString("en-ZA", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function DesignPage(
  props: {
    searchParams?: Promise<{ version?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const [requested, latest, history, proposalRows, environmentRows, designOutput, designChangeRows, baselineDemo] = await Promise.all([
    searchParams?.version
      ? designVersionById(user.companyId, searchParams.version)
      : Promise.resolve(null),
    latestDesignVersion(user.companyId),
    designVersionHistory(user.companyId),
    db.designProposal.findMany({
      where: { companyId: user.companyId },
      orderBy: { updatedAt: "desc" },
      take: 25,
      select: {
        id: true,
        requestId: true,
        status: true,
        version: true,
        summary: true,
        diffJson: true,
        model: true,
        baseVersionId: true,
        createdAt: true,
        request: { select: { title: true } },
      },
    }),
    db.previewEnvironment.findMany({
      where: { companyId: user.companyId, status: { in: ["ready", "provisioning", "error"] } },
      orderBy: { createdAt: "desc" },
      take: 40,
      include: { request: { select: { id: true, title: true } } },
    }),
    db.workspaceOutput.findUnique({
      where: { companyId_kind: { companyId: user.companyId, kind: "design" } },
      select: { dataJson: true },
    }),
    db.featureChange.findMany({
      where: { companyId: user.companyId, kind: "design" },
      select: { requestId: true, dataJson: true },
    }),
    db.baselineDemo.findFirst({
      where: { companyId: user.companyId },
      orderBy: { version: "desc" },
      select: { version: true, summary: true },
    }),
  ]);
  const version = requested ?? latest;
  const graph = version?.graph ?? null;
  const baselineEnvironment =
    environmentRows.find((env) => env.kind === "baseline" && env.status === "ready") ??
    environmentRows.find((env) => env.kind === "baseline") ??
    null;
  const seenFeatureRequests = new Set<string>();
  const featureEnvironments = environmentRows
    .filter((env) => env.kind === "feature" && env.requestId)
    .filter((env) => {
      if (!env.requestId || seenFeatureRequests.has(env.requestId)) return false;
      seenFeatureRequests.add(env.requestId);
      return true;
    });
  const baselineRoutes = parseRouteList(designOutput?.dataJson, (data) => data.states);
  const featureRoutesByRequest = new Map<string, string[]>();
  for (const row of designChangeRows) {
    try {
      const data = JSON.parse(row.dataJson || "{}") as { proposedScreens?: Array<{ route?: string }> };
      const routes = Array.from(
        new Set(
          (data.proposedScreens ?? [])
            .map((screen) => screen.route)
            .filter((route): route is string => typeof route === "string" && route.startsWith("/") && !/\.(mp4|webm|png|jpe?g|gif|svg|webp|ico|pdf|css|js|map)$/i.test(route))
        )
      );
      featureRoutesByRequest.set(row.requestId, routes);
    } catch {
      /* ignore malformed change data */
    }
  }

  // One row per request: the latest proposal is the live proposed truth.
  const seenRequests = new Set<string>();
  const proposals = proposalRows
    .filter((proposal) => {
      if (seenRequests.has(proposal.requestId)) return false;
      seenRequests.add(proposal.requestId);
      return true;
    })
    .slice(0, 8)
    .map((proposal) => {
      let changes = 0;
      try {
        const parsed = JSON.parse(proposal.diffJson) as unknown;
        changes = Array.isArray(parsed) ? parsed.length : 0;
      } catch {
        changes = 0;
      }
      return { ...proposal, changes };
    });

  return (
    <div className="page">
      {environmentRows.some((env) => env.status === "provisioning") && <AutoRefresh intervalMs={5000} />}
      <header className="page-head">
        <div>
          <p className="eyebrow">Design truth</p>
          <h1>Design</h1>
          <p className="lede">
            What the code actually does. This is read-only: there is no manual
            design editor. A new version comes from a code change or, later, a
            user-story proposal.
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {baselineDemo && (
            <a
              href={`/api/baseline-demos?v=${baselineDemo.version}`}
              target="_blank"
              rel="noreferrer"
              className="btn secondary"
              title={baselineDemo.summary ?? "Baseline screenshot gallery"}
            >
              Open screenshots v{baselineDemo.version}
            </a>
          )}
          <Link href="/connections" className="btn secondary">
            Baseline
          </Link>
        </div>
      </header>

      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-head">
          <div>
            <h2>Live environments</h2>
            <p className="small muted" style={{ margin: "3px 0 0" }}>
              Click through the baseline test environment and each Feature version created from
              the proposed code.
            </p>
          </div>
        </div>
        <div className="panel-body stack" style={{ gap: 14 }}>
          {!baselineEnvironment && featureEnvironments.length === 0 && (
            <p className="small muted" style={{ margin: 0 }}>
              No preview environments yet. Run Sync to clone the repository into a baseline
              environment; feature requests create their own playgrounds.
            </p>
          )}
          {baselineEnvironment && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                <strong>Baseline test environment</strong>
                <span className={`badge ${baselineEnvironment.status === "ready" ? "ok" : ""}`}>
                  {envStatusLabel(baselineEnvironment.status)}
                </span>
                <span className="small muted mono">
                  {baselineEnvironment.repoFullName} · {baselineEnvironment.commitSha.slice(0, 7)}
                </span>
                {baselineEnvironment.url && (
                  <a
                    href={baselineEnvironment.url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn small"
                  >
                    Open live baseline demo ↗
                  </a>
                )}
                {baselineEnvironment && (
                  <form action={retryBaselineEnvironment}>
                    <button className="btn secondary small" type="submit">
                      {baselineEnvironment.status === "error"
                        ? "Retry baseline"
                        : baselineEnvironment.status === "provisioning"
                          ? "Cancel & rebuild"
                          : "Rebuild baseline"}
                    </button>
                  </form>
                )}
              </div>
              {baselineEnvironment.error && (
                <p className="small error-text" style={{ margin: 0 }}>{baselineEnvironment.error}</p>
              )}
              {baselineEnvironment.url && baselineRoutes.length > 0 && (
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {baselineRoutes.map((route) => (
                    <a
                      key={route}
                      href={envRouteUrl(baselineEnvironment.url, route)}
                      target="_blank"
                      rel="noreferrer"
                      className="badge mono"
                      title={`Open ${route} in the baseline environment`}
                    >
                      {route}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
          {featureEnvironments.map((env) => {
            const routes = env.requestId ? featureRoutesByRequest.get(env.requestId) ?? [] : [];
            return (
              <div key={env.id} className="stack" style={{ gap: 6 }}>
                <div className="row" style={{ gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                  <strong>
                    Feature version:{" "}
                    {env.requestId ? (
                      <Link href={`/requests/${env.requestId}`}>{env.request?.title ?? "Request"}</Link>
                    ) : (
                      "Request"
                    )}
                  </strong>
                  <span className={`badge ${env.status === "ready" ? "ok" : ""}`}>
                    {envStatusLabel(env.status)}
                  </span>
                  <span className="small muted mono">
                    {env.branch || env.repoFullName} · {env.commitSha.slice(0, 7)}
                  </span>
                  {env.url && (
                    <a href={env.url} target="_blank" rel="noreferrer" className="btn small">
                      Open live feature demo ↗
                    </a>
                  )}
                  {env.requestId && (
                    <>
                      <form action={retryFeatureEnvironment}>
                        <input type="hidden" name="requestId" value={env.requestId} />
                        <button className="btn secondary small" type="submit">
                          {env.status === "error"
                            ? "Retry"
                            : env.status === "provisioning"
                              ? "Cancel & rebuild"
                              : "Rebuild"}
                        </button>
                      </form>
                      <form action={deleteFeatureEnvironment}>
                        <input type="hidden" name="requestId" value={env.requestId} />
                        <input type="hidden" name="next" value="/design" />
                        <button className="btn secondary small" type="submit">
                          Delete
                        </button>
                      </form>
                    </>
                  )}
                </div>
                {env.error && <p className="small error-text" style={{ margin: 0 }}>{env.error}</p>}
                {env.url && routes.length > 0 && (
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {routes.map((route) => (
                      <span key={route} className="row" style={{ gap: 3, alignItems: "center" }}>
                        {baselineEnvironment?.url && (
                          <a
                            href={envRouteUrl(baselineEnvironment.url, route)}
                            target="_blank"
                            rel="noreferrer"
                            className="badge mono"
                            title={`Before: open ${route} in the baseline`}
                          >
                            Before
                          </a>
                        )}
                        <a
                          href={envRouteUrl(env.url, route)}
                          target="_blank"
                          rel="noreferrer"
                          className="badge mono"
                          title={`After: open ${route} in the feature version`}
                        >
                          {route} ↗
                        </a>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {!graph ? (
        <section className="panel">
          <div className="panel-body">
            <p className="small muted" style={{ margin: 0 }}>
              No design version yet. Run the repository baseline in{" "}
              <Link href="/connections">Connections</Link> or{" "}
              <Link href="/projects">Projects</Link>; the first scan creates the
              current truth.
            </p>
          </div>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Current truth</h2>
                <p className="small muted" style={{ margin: 0 }}>
                  {version?.label} · version {version?.hash.slice(0, 8)} ·{" "}
                  {version && shortDate(version.createdAt)} · source:{" "}
                  {version?.source}
                </p>
              </div>
              <span className="badge">{graph.repo}</span>
            </div>
            <div className="panel-body">
              <div className="admin-stats" style={{ marginBottom: 18 }}>
                <div className="admin-stat">
                  <span className="small muted">Screens</span>
                  <strong>{graph.counts.screens}</strong>
                </div>
                <div className="admin-stat">
                  <span className="small muted">Routes</span>
                  <strong>{graph.counts.routes}</strong>
                </div>
                <div className="admin-stat">
                  <span className="small muted">Components</span>
                  <strong>{graph.counts.components}</strong>
                </div>
                <div className="admin-stat">
                  <span className="small muted">Entities</span>
                  <strong>{graph.counts.entities}</strong>
                </div>
                <div className="admin-stat">
                  <span className="small muted">APIs</span>
                  <strong>{graph.counts.apis}</strong>
                </div>
                <div className="admin-stat">
                  <span className="small muted">Modules</span>
                  <strong>{graph.counts.modules}</strong>
                </div>
              </div>
              <p className="small muted" style={{ marginTop: 0 }}>
                A structural walkthrough generated from the code. It shows the
                screens, states and available components; it is not a pixel
                design.
              </p>
              <DesignPrototype
                screens={graph.screens}
                components={graph.components.map((component) => component.name)}
              />
            </div>
          </section>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head">
              <h2>Screens</h2>
              <span className="badge">{graph.screens.length}</span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Screen</th>
                    <th>Route</th>
                    <th>Purpose</th>
                    <th>States</th>
                    <th>Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {graph.screens.map((screen) => (
                    <tr key={screen.id}>
                      <td>{screen.name}</td>
                      <td className="mono small">{screen.route ?? "—"}</td>
                      <td className="small">{screen.purpose || "—"}</td>
                      <td className="small">
                        {screen.states.length ? screen.states.join(", ") : "—"}
                      </td>
                      <td className="small">{screen.confidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head">
              <h2>Components</h2>
              <span className="badge">{graph.components.length}</span>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>File</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {graph.components.map((component) => (
                    <tr key={component.id}>
                      <td>{component.name}</td>
                      <td className="mono small">{component.filePath || "—"}</td>
                      <td className="small">{component.summary || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head">
              <h2>Routes and APIs</h2>
              <span className="badge">
                {graph.routes.length + graph.apis.length}
              </span>
            </div>
            <div className="panel-body">
              <div className="grid cols-2">
                <div>
                  <h3 className="small muted">Routes</h3>
                  <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
                    {graph.routes.map((route) => (
                      <li key={`${route.kind}-${route.method}-${route.path}`}>
                        <span className="mono">{route.path}</span>{" "}
                        <span className="muted">{route.kind}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="small muted">APIs</h3>
                  <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
                    {graph.apis.map((api) => (
                      <li key={`${api.method}-${api.path}`}>
                        <span className="mono">
                          {api.method} {api.path}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </section>

          <section className="panel" style={{ marginTop: 14 }}>
            <div className="panel-head">
              <h2>Entities</h2>
              <span className="badge">{graph.entities.length}</span>
            </div>
            <div className="panel-body">
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {graph.entities.map((entity) => (
                  <span key={entity.name} className="badge">
                    {entity.name}
                  </span>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="panel-head">
          <div>
            <h2>Proposals</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Proposed truth per request, generated from the request text on top
              of a code version. No manual design editing.
            </p>
          </div>
          <span className="badge">{proposals.length}</span>
        </div>
        <div style={{ overflowX: "auto" }}>
          {proposals.length === 0 ? (
            <div className="panel-body">
              <p className="small muted" style={{ margin: 0 }}>
                No proposals yet. One is generated when a request's BRD is ready.
              </p>
            </div>
          ) : (
            <table className="audit-table">
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Proposal</th>
                  <th>Changes</th>
                  <th>Base</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {proposals.map((proposal) => (
                  <tr key={proposal.id}>
                    <td>
                      <Link href={`/requests/${proposal.requestId}`}>
                        {proposal.request.title}
                      </Link>
                    </td>
                    <td className="small">
                      {proposal.status} · v{proposal.version}
                    </td>
                    <td className="small">{proposal.changes}</td>
                    <td className="small">
                      {proposal.baseVersionId ? (
                        <Link href={`/design?version=${proposal.baseVersionId}`}>
                          {proposal.baseVersionId.slice(0, 8)}
                        </Link>
                      ) : (
                        "—"
                      )}
                      {version && proposal.baseVersionId !== version.id && (
                        <span className="badge" style={{ marginLeft: 6 }}>
                          behind current
                        </span>
                      )}
                    </td>
                    <td className="small">
                      {proposal.model === "fallback" ? "deterministic" : "model"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="panel-head">
          <h2>Version history</h2>
          <span className="badge">{history.length}</span>
        </div>
        <div className="panel-body">
          {history.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>
              No versions yet.
            </p>
          ) : (
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {history.map((item) => (
                <li key={item.id} style={{ marginBottom: 6 }}>
                  <Link href={`/design?version=${item.id}`}>
                    {item.label}
                  </Link>{" "}
                  <span className="muted">
                    {item.hash.slice(0, 8)} · {shortDate(item.createdAt)}
                  </span>
                  {version?.id === item.id && (
                    <span className="badge" style={{ marginLeft: 8 }}>
                      viewing
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
