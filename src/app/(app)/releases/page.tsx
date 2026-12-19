import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { publishRelease } from "@/app/actions/releases";
import { ReleaseForm } from "@/components/ReleaseForm";

export const dynamic = "force-dynamic";

const AUDIENCE_ORDER = ["user", "technical", "internal"];

const AUDIENCE_LABEL: Record<string, string> = {
  user: "Customer notes",
  technical: "Technical changelog",
  internal: "Internal notes",
};

interface TicketLink {
  requestId: string;
  prUrl: string | null;
  title: string;
}

function formatDate(date: Date | null): string {
  if (!date) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Parse the Release.ticketLinks JSON defensively. */
function parseTicketLinks(json: string | null): TicketLink[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      return [
        {
          requestId:
            typeof record.requestId === "string" ? record.requestId : "",
          prUrl: typeof record.prUrl === "string" ? record.prUrl : null,
          title: typeof record.title === "string" ? record.title : "",
        },
      ];
    });
  } catch {
    return [];
  }
}

export default async function ReleasesPage() {
  const user = await requireUser();
  const canRun = can.manageCompany(user.role) || can.runPipeline(user.role);
  const canPublish = can.manageCompany(user.role) || can.runPipeline(user.role);

  const [releases, doneRequests, projects] = await Promise.all([
    db.release.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      include: {
        notes: true,
        project: { select: { name: true } },
      },
    }),
    db.request.findMany({
      where: { companyId: user.companyId, status: { in: ["READY_FOR_DEV", "DONE"] } },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, projectId: true },
    }),
    db.project.findMany({
      where: { companyId: user.companyId },
      select: { id: true, name: true },
    }),
  ]);

  const projectNames = new Map(
    projects.map((project): [string, string] => [project.id, project.name])
  );

  const usedRequestIds = new Set<string>();
  for (const release of releases) {
    for (const link of parseTicketLinks(release.ticketLinks)) {
      if (link.requestId) usedRequestIds.add(link.requestId);
    }
  }

  const candidates = doneRequests
    .filter((request) => !usedRequestIds.has(request.id))
    .map((request) => ({
      id: request.id,
      title: request.title,
      projectName: request.projectId
        ? projectNames.get(request.projectId) ?? null
        : null,
    }));

  const publishedCount = releases.filter((release) => release.publishedAt).length;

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
          <p className="eyebrow">What shipped</p>
          <h1>Releases</h1>
          <p className="lede">
            Group development-ready requests into a release and write the customer,
            technical and internal notes from their BRDs and stories.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className="badge role">{releases.length} total</span>
          <span className="badge ok">{publishedCount} published</span>
        </div>
      </header>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>New release</h2>
            <p className="muted small">
              {candidates.length} development-ready request
              {candidates.length === 1 ? "" : "s"} not yet in a release
            </p>
          </div>
        </div>
        <div className="panel-body">
          {!canRun ? (
            <p className="notice" style={{ margin: 0 }}>
              Only owners, admins and collaborators can create releases. You can
              read the published notes below.
            </p>
          ) : candidates.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Nothing is waiting for a release. Requests appear here once they reach
              Ready for dev and are not already included in another release.
            </p>
          ) : (
            <ReleaseForm candidates={candidates} />
          )}
        </div>
      </section>

      {releases.length === 0 ? (
        <section className="panel">
          <div className="panel-body">
            <p className="muted" style={{ margin: 0 }}>
              No releases yet. Create one from the development-ready requests above.
            </p>
          </div>
        </section>
      ) : (
        releases.map((release) => {
          const links = parseTicketLinks(release.ticketLinks);
          const notes = [...release.notes].sort((a, b) => {
            const aIndex = AUDIENCE_ORDER.indexOf(a.audience);
            const bIndex = AUDIENCE_ORDER.indexOf(b.audience);
            return (
              (aIndex === -1 ? 99 : aIndex) - (bIndex === -1 ? 99 : bIndex)
            );
          });

          return (
            <section className="panel" key={release.id}>
              <div className="panel-head">
                <div>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <h2 style={{ margin: 0 }}>{release.version}</h2>
                    {release.publishedAt ? (
                      <span className="badge ok">
                        Published {formatDate(release.publishedAt)}
                      </span>
                    ) : (
                      <span className="badge status">Draft</span>
                    )}
                    {release.project && (
                      <span className="badge role">{release.project.name}</span>
                    )}
                  </div>
                  {release.summary && (
                    <p className="muted" style={{ marginTop: 8 }}>
                      {release.summary}
                    </p>
                  )}
                  <p className="small muted" style={{ marginTop: 6 }}>
                    Created {formatDate(release.createdAt)} · {links.length} request
                    {links.length === 1 ? "" : "s"} included
                  </p>
                </div>
                {canPublish && !release.publishedAt && (
                  <form action={publishRelease}>
                    <input type="hidden" name="releaseId" value={release.id} />
                    <button className="btn secondary small" type="submit">
                      Publish
                    </button>
                  </form>
                )}
              </div>

              <div className="panel-body stack">
                <div>
                  <div className="section-heading">Included requests</div>
                  {links.length === 0 ? (
                    <p className="small muted" style={{ margin: 0 }}>
                      No linked requests recorded for this release.
                    </p>
                  ) : (
                    <ul className="knowledge-list">
                      {links.map((link, index) => (
                        <li key={`${release.id}-${link.requestId || index}`}>
                          <div className="knowledge-main">
                            <div className="knowledge-title">
                              {link.requestId ? (
                                <Link href={`/requests/${link.requestId}`}>
                                  {link.title || link.requestId}
                                </Link>
                              ) : (
                                <span>{link.title || "Untitled request"}</span>
                              )}
                            </div>
                          </div>
                          {link.prUrl && (
                            <a
                              href={link.prUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="small"
                            >
                              Pull request ↗
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {notes.map((note) => (
                  <div key={note.id}>
                    <div className="section-heading">
                      {AUDIENCE_LABEL[note.audience] ?? note.audience}
                      <span className="badge role">{note.audience}</span>
                    </div>
                    <div
                      className="small"
                      style={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}
                    >
                      {note.body}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })
      )}

      <p className="small muted" style={{ marginTop: 14 }}>
        Notes are drafted by the release agent from each request&apos;s BRD and pull
        request. Review the wording before publishing.
      </p>
    </div>
  );
}
