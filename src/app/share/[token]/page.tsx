import type { Metadata } from "next";
import { db } from "@/lib/db";
import { submitStakeholderFeedback } from "@/app/actions/stakeholder";
import { resolveShareLinkId } from "@/lib/share-token";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shared brief · MyLittleBA",
  robots: { index: false, follow: false },
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function decisionClass(decision: string): string {
  if (decision === "APPROVED") return "status";
  if (decision === "CHANGES_REQUESTED") return "bug";
  return "role";
}

function Unavailable() {
  return (
    <div className="appv2-body">
      <div className="page">
        <header className="page-head">
          <h1>Link unavailable</h1>
        </header>
        <p className="small muted">
          This stakeholder link has expired or been revoked. Ask the team for a
          new link.
        </p>
      </div>
    </div>
  );
}

/**
 * Public, login-free view of a request for a stakeholder.
 *
 * Deliberately narrow: confirmed brief, BRD narrative, Gherkin, acceptance
 * criteria, prior stakeholder feedback, and a feedback form. Internal pipeline
 * activity, costs, model routing, delivery tickets and provider credentials are
 * not loaded or rendered here.
 */
export default async function StakeholderSharePage(
  props: {
    params: Promise<{ token: string }>;
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const token = params.token;
  const linkId = await resolveShareLinkId(token);
  const link = linkId
    ? await db.stakeholderLink.findUnique({
        where: { id: linkId },
        include: {
          request: {
            include: {
              brd: true,
              stakeholderFeedback: { orderBy: { createdAt: "desc" } },
            },
          },
        },
      })
    : null;

  const now = new Date();
  if (!link || link.revokedAt || link.expiresAt.getTime() <= now.getTime()) {
    return <Unavailable />;
  }

  // Track the first look without ever failing the page on a write error.
  await db.stakeholderLink
    .update({ where: { id: link.id }, data: { lastViewedAt: now } })
    .catch(() => null);

  const request = link.request;
  const brd = request.brd;
  const criteria = parseArray(brd?.acceptanceCriteria);
  const submitted = firstParam(searchParams?.submitted) === "1";
  const error = firstParam(searchParams?.error);

  return (
    <div className="appv2-body">
      <div className="page">
        <header className="page-head" style={{ marginBottom: 24 }}>
          <div>
            <p className="small muted" style={{ marginBottom: 6 }}>
              MyLittleBA · shared brief
            </p>
            <h1 style={{ fontSize: "clamp(28px, 4vw, 44px)" }}>
              {request.title}
            </h1>
          </div>
        </header>

        {request.discoveryState === "confirmed" &&
          request.discoveryBrief.trim().length > 0 && (
            <section className="card">
              <h2>Confirmed brief</h2>
              <p style={{ whiteSpace: "pre-wrap" }}>
                {request.discoveryBrief}
              </p>
            </section>
          )}

        {brd ? (
          <section className="card">
            <h2>Business requirements</h2>
            <p style={{ whiteSpace: "pre-wrap" }}>{brd.narrative}</p>

            <h3>Scenarios</h3>
            <pre>{brd.gherkin}</pre>

            {criteria.length > 0 && (
              <>
                <h3>Acceptance criteria</h3>
                <ul>
                  {criteria.map((criterion, index) => (
                    <li key={index}>{criterion}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        ) : (
          <section className="card">
            <h2>Business requirements</h2>
            <p className="small muted">
              The BRD is still being prepared. Check back after the team shares
              an update.
            </p>
          </section>
        )}

        {request.stakeholderFeedback.length > 0 && (
          <section className="card">
            <h2>Stakeholder feedback</h2>
            <ul className="knowledge-list">
              {request.stakeholderFeedback.map((entry) => (
                <li key={entry.id}>
                  <div className="knowledge-main">
                    <div className="knowledge-title">
                      <span className={`badge ${decisionClass(entry.decision)}`}>
                        {entry.decision.replace(/_/g, " ")}
                      </span>
                      {entry.name ?? entry.email ?? "Anonymous stakeholder"}
                    </div>
                    <p className="small" style={{ whiteSpace: "pre-wrap" }}>
                      {entry.comment}
                    </p>
                    <p className="small muted">
                      {formatDate(entry.createdAt)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="card">
          <h2>Your response</h2>

          {submitted && (
            <p className="ok-text">
              Thanks — your response has been recorded.
            </p>
          )}
          {error && <p className="error">{error}</p>}

          <form action={submitStakeholderFeedback}>
            <input type="hidden" name="token" value={token} />

            <div className="field" style={{ marginBottom: 14 }}>
              <label htmlFor="stakeholder-name">Name (optional)</label>
              <input
                id="stakeholder-name"
                name="name"
                autoComplete="name"
                maxLength={120}
              />
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <label htmlFor="stakeholder-email">Email (optional)</label>
              <input
                id="stakeholder-email"
                name="email"
                type="email"
                autoComplete="email"
                maxLength={200}
              />
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <label htmlFor="stakeholder-decision">Decision</label>
              <select
                id="stakeholder-decision"
                name="decision"
                defaultValue="COMMENT"
              >
                <option value="COMMENT">Comment</option>
                <option value="APPROVED">Approve</option>
                <option value="CHANGES_REQUESTED">Request changes</option>
              </select>
            </div>

            <div className="field" style={{ marginBottom: 18 }}>
              <label htmlFor="stakeholder-comment">Comment</label>
              <textarea
                id="stakeholder-comment"
                name="comment"
                required
                maxLength={4000}
                placeholder="What should the team know?"
              />
            </div>

            <button className="btn" type="submit">
              Send response
            </button>
          </form>
        </section>

        <p className="small muted">
          Link expires {formatDate(link.expiresAt)}.
        </p>
      </div>
    </div>
  );
}
