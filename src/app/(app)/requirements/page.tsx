import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { REQUIREMENT_CATEGORIES } from "@/lib/requirements/format";
import { CompanyJobButton } from "@/components/CompanyJobForms";

export const dynamic = "force-dynamic";

type SearchParams = { [key: string]: string | string[] | undefined };

function asString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function categoryLabel(category: string): string {
  return category.replace(/^./, (c) => c.toUpperCase());
}

function formatDate(date: Date | null): string {
  if (!date) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function buildHref(params: { q?: string; category?: string; req?: string }): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.category) search.set("category", params.category);
  if (params.req) search.set("req", params.req);
  const query = search.toString();
  return query ? `/requirements?${query}` : "/requirements";
}

/** Parse a JSON string array column defensively (SQLite stores these as text). */
function parseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

export default async function RequirementsPage(
  props: {
    searchParams?: Promise<SearchParams>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const canRun = can.manageCompany(user.role) || can.runPipeline(user.role);

  const q = asString(searchParams?.q).trim();
  const requestedCategory = asString(searchParams?.category).trim();
  const selectedId = asString(searchParams?.req).trim();

  const [company, docs] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { githubConnected: true, githubDefaultRepo: true },
    }),
    db.requirementDoc.findMany({
      where: { companyId: user.companyId },
      orderBy: [{ category: "asc" }, { title: "asc" }],
    }),
  ]);

  const knownCategories = new Set<string>(REQUIREMENT_CATEGORIES);
  const extraCategories = Array.from(
    new Set(docs.map((d) => d.category).filter((c) => !knownCategories.has(c)))
  ).sort();
  const categories = [...REQUIREMENT_CATEGORIES, ...extraCategories];
  const category = categories.includes(requestedCategory)
    ? requestedCategory
    : "";

  const categoryCounts = new Map<string, number>();
  for (const doc of docs) {
    categoryCounts.set(doc.category, (categoryCounts.get(doc.category) ?? 0) + 1);
  }

  const needle = q.toLowerCase();
  const filtered = docs.filter((doc) => {
    if (category && doc.category !== category) return false;
    if (!needle) return true;
    return [doc.reqId, doc.title, doc.filePath, doc.body].some((value) =>
      value.toLowerCase().includes(needle)
    );
  });

  const groups: { category: string; docs: typeof docs }[] = [];
  for (const cat of categories) {
    const items = filtered.filter((doc) => doc.category === cat);
    if (items.length > 0) groups.push({ category: cat, docs: items });
  }

  const selected =
    (selectedId ? docs.find((doc) => doc.id === selectedId) : undefined) ?? null;
  const lastUpdated = docs.reduce<Date | null>(
    (latest, doc) => (!latest || doc.updatedAt > latest ? doc.updatedAt : latest),
    null
  );

  const filterHref = (nextCategory: string) =>
    buildHref({ q, category: nextCategory || undefined, req: selectedId || undefined });

  const githubReady =
    Boolean(company?.githubConnected) && Boolean(company?.githubDefaultRepo);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Living requirements</p>
          <h1>Requirements</h1>
          <p className="lede">
            The behaviour this product already promises, written as Gherkin and
            versioned with the code. MyLittleBA reads these before drafting a change.
          </p>
        </div>
        <div style={{ display: "grid", gap: 8, justifyItems: "end" }}>
          {canRun ? (
            <CompanyJobButton
              kind="seed_requirements"
              label="Seed corpus"
              pendingLabel="Queueing…"
              disabled={!githubReady}
            />
          ) : (
            <span className="small muted">Read-only for your role</span>
          )}
          <Link href="/projects" className="small muted">
            Manage projects →
          </Link>
        </div>
      </header>

      <div className="grid cols-3" style={{ marginBottom: 14 }}>
        <div className="stat">
          <div className="stat-label">Requirements</div>
          <div className="stat-value">{docs.length}</div>
          <div className="stat-sub">In the indexed corpus</div>
        </div>
        <div className="stat">
          <div className="stat-label">Categories</div>
          <div className="stat-value">
            {Array.from(categoryCounts.keys()).length}
          </div>
          <div className="stat-sub">Across the corpus</div>
        </div>
        <div className="stat">
          <div className="stat-label">Last synced</div>
          <div className="stat-value" style={{ fontSize: 26 }}>
            {formatDate(lastUpdated)}
          </div>
          <div className="stat-sub">
            {company?.githubDefaultRepo ?? "No default repository"}
          </div>
        </div>
      </div>

      {!githubReady && (
        <div className="notice">
          GitHub is not connected to a default repository, so the corpus cannot be
          seeded yet. <Link href="/settings">Connect GitHub in Settings →</Link>
        </div>
      )}

      {selected && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <span className="badge status">{selected.status}</span>
                <span className="badge role">{categoryLabel(selected.category)}</span>
                <span className="badge role">v{selected.version}</span>
              </div>
              <h2 style={{ marginTop: 10 }}>{selected.title}</h2>
              <p className="muted small mono">
                {selected.reqId} · {selected.filePath}
              </p>
            </div>
            <Link
              href={buildHref({
                q: q || undefined,
                category: category || undefined,
              })}
              className="link-button"
            >
              Close
            </Link>
          </div>
          <div className="panel-body stack">
            <div className="grid cols-2">
              <div>
                <p className="small muted">Repository</p>
                <p className="mono small">{selected.repo}</p>
              </div>
              <div>
                <p className="small muted">Last changed</p>
                <p className="small">
                  {formatDate(selected.updatedAt)}
                  {selected.updatedBySource && (
                    <>
                      {" · "}
                      <Link href={`/requests/${selected.updatedBySource}`}>
                        source request
                      </Link>
                    </>
                  )}
                </p>
              </div>
            </div>

            {parseStringArray(selected.related).length > 0 && (
              <div>
                <p className="small muted" style={{ marginBottom: 6 }}>
                  Related requirements
                </p>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {parseStringArray(selected.related).map((reqId) => (
                    <span key={reqId} className="badge role mono">
                      {reqId}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {parseStringArray(selected.codeAreas).length > 0 && (
              <div>
                <p className="small muted" style={{ marginBottom: 6 }}>
                  Code areas
                </p>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {parseStringArray(selected.codeAreas).map((area) => (
                    <span key={area} className="badge role mono">
                      {area}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div>
              <p className="small muted" style={{ marginBottom: 6 }}>
                Behaviour
              </p>
              <pre style={{ whiteSpace: "pre-wrap" }}>{selected.body}</pre>
            </div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Corpus</h2>
            <p className="muted small">
              {filtered.length} of {docs.length} requirement
              {docs.length === 1 ? "" : "s"}
              {q ? ` matching “${q}”` : ""}
            </p>
          </div>
        </div>
        <div className="panel-body stack">
          <form method="get" className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input
              name="q"
              defaultValue={q}
              placeholder="Search title, id, body or file path"
              style={{ flex: 1, minWidth: 220, maxWidth: 380 }}
            />
            <select
              name="category"
              defaultValue={category}
              style={{ width: 180 }}
            >
              <option value="">All categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {categoryLabel(cat)}
                </option>
              ))}
            </select>
            <button className="btn secondary" type="submit">
              Search
            </button>
            {(q || category) && (
              <Link href="/requirements" className="link-button">
                Clear
              </Link>
            )}
          </form>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Link
              href={filterHref("")}
              className={`badge ${category ? "role" : "status"}`}
            >
              All {docs.length}
            </Link>
            {categories.map((cat) => {
              const count = categoryCounts.get(cat) ?? 0;
              if (count === 0) return null;
              return (
                <Link
                  key={cat}
                  href={filterHref(cat)}
                  className={`badge ${category === cat ? "status" : "role"}`}
                >
                  {categoryLabel(cat)} {count}
                </Link>
              );
            })}
          </div>

          {filtered.length === 0 ? (
            <p className="muted">
              {docs.length === 0
                ? "The corpus is empty. Seed it from the connected repository to give MyLittleBA a baseline of current behaviour."
                : "No requirements match this search."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.category}>
                <div className="section-heading">
                  {categoryLabel(group.category)}
                  <span className="badge role">{group.docs.length}</span>
                </div>
                <ul className="knowledge-list">
                  {group.docs.map((doc) => {
                    const related = parseStringArray(doc.related);
                    return (
                      <li key={doc.id}>
                        <div className="knowledge-main">
                          <div className="knowledge-title">
                            <span
                              className={`badge ${
                                doc.status === "accepted"
                                  ? "ok"
                                  : doc.status === "superseded"
                                    ? "role"
                                    : "status"
                              }`}
                            >
                              {doc.status}
                            </span>
                            <Link
                              href={buildHref({
                                q: q || undefined,
                                category: category || undefined,
                                req: doc.id,
                              })}
                            >
                              {doc.title}
                            </Link>
                          </div>
                          <p className="small muted" style={{ marginTop: 4 }}>
                            <span className="mono">{doc.reqId}</span> · v
                            {doc.version} · {doc.filePath}
                          </p>
                          {related.length > 0 && (
                            <p className="small muted" style={{ marginTop: 2 }}>
                              Related:{" "}
                              <span className="mono">{related.join(", ")}</span>
                            </p>
                          )}
                        </div>
                        <Link
                          href={buildHref({
                            q: q || undefined,
                            category: category || undefined,
                            req: doc.id,
                          })}
                          className="link-button"
                        >
                          {selected?.id === doc.id ? "Viewing" : "Open"}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
