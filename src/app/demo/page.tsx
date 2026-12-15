import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Demo — ${APP_NAME}`,
  description:
    "Watch MyLittleBA in use: request, discovery, BRD, stories, diagrams, design, delivery, validation, UAT and handover.",
};

const CLIPS: { file: string; title: string; length: string; blurb: string }[] = [
  {
    file: "01-overview.mp4",
    title: "Overview and the agent room",
    length: "0:17",
    blurb: "Agent chips, recent runs and asking a specialist to run a task.",
  },
  {
    file: "02-requests-discovery.mp4",
    title: "Requests and discovery",
    length: "0:22",
    blurb: "Filing a request and the one-question-at-a-time stakeholder interview.",
  },
  {
    file: "03-brd-business-case.mp4",
    title: "BRD and business case",
    length: "0:27",
    blurb: "Plain-language BRD, approve/alter/reject, and the business case options.",
  },
  {
    file: "04-stories-impact-traceability.mp4",
    title: "Stories, impact and traceability",
    length: "0:28",
    blurb: "Code-aware stories, requirements-corpus impact and the traceability matrix.",
  },
  {
    file: "05-design-prototype.mp4",
    title: "Diagrams, prototype and design truth",
    length: "0:32",
    blurb: "Mermaid diagrams, the sandboxed prototype and design derived from code.",
  },
  {
    file: "06-delivery-team.mp4",
    title: "Product decision and delivery team",
    length: "0:28",
    blurb: "NOW/NEXT validation, specialist handoffs with dependencies, and Jira tickets.",
  },
  {
    file: "07-validation-uat.mp4",
    title: "Validation, UAT and change pack",
    length: "0:28",
    blurb: "Browser validation evidence, UAT scenarios and defects, and the training pack.",
  },
  {
    file: "08-share-inbox.mp4",
    title: "Stakeholder link and inbox",
    length: "0:21",
    blurb: "A login-free stakeholder brief, recorded feedback and the attention inbox.",
  },
  {
    file: "09-knowledge-projects.mp4",
    title: "Knowledge, projects and connections",
    length: "0:24",
    blurb: "Company voice, notes and assets, project baselines, the requirements corpus and connections.",
  },
  {
    file: "10-releases-delivery-activity.mp4",
    title: "Releases, delivery and activity",
    length: "0:19",
    blurb: "Release notes, the cross-request delivery portfolio and every agent run.",
  },
  {
    file: "11-team-settings-audit.mp4",
    title: "Team, settings, security and audit",
    length: "0:23",
    blurb: "Members and roles, workspace configuration, two-factor security and the audit log.",
  },
  {
    file: "12-admin-closing.mp4",
    title: "Admin, free terms and close",
    length: "0:19",
    blurb: "Platform admin with AI cost only, the free terms and the closing card.",
  },
];

export default function DemoPage() {
  return (
    <div className="site info-page">
      <section className="site-panel">
        <header className="site-nav">
          <Link href="/" className="brand" aria-label={`${APP_NAME} home`}>
            {APP_NAME}
          </Link>
          <nav className="site-links" aria-label="Primary">
            <Link href="/security">Security</Link>
            <Link href="/login">Sign in</Link>
            <Link href="/register" className="btn small">
              Start
            </Link>
          </nav>
        </header>
        <div className="info-head">
          <h1>See it in use.</h1>
          <p>
            Real recordings of the running app against a seeded workspace. Free —
            no plans, no checkout, no card.
          </p>
        </div>
      </section>

      <section className="site-panel" aria-label="Full tour">
        <h2 style={{ marginTop: 0 }}>Full feature tour · 4:47</h2>
        <p className="muted small">
          Every surface in one narrated walkthrough.
        </p>
        <video
          controls
          preload="metadata"
          poster="/videos/poster.png"
          style={{ width: "100%", display: "block", background: "#111" }}
          src="/videos/mylittleba-full-tour.mp4"
        >
          Your browser does not support the video tag.
        </video>
        <p className="small" style={{ marginTop: 10 }}>
          Download:{" "}
          <a href="/videos/mylittleba-full-tour.mp4" download>
            mylittleba-full-tour.mp4
          </a>
        </p>
      </section>

      <section className="site-panel" aria-label="Short clips">
        <h2 style={{ marginTop: 0 }}>Short clips</h2>
        <p className="muted small">
          One clip per feature area. Same recording, cut at the chapters.
        </p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: 24,
            marginTop: 16,
          }}
        >
          {CLIPS.map((clip) => (
            <article
              key={clip.file}
              id={clip.file.replace(".mp4", "")}
              style={{ border: "1px solid #e6e6e6", padding: 14, background: "#fff" }}
            >
              <video
                controls
                preload="metadata"
                style={{ width: "100%", display: "block", background: "#111" }}
                src={`/videos/${clip.file}`}
              >
                Your browser does not support the video tag.
              </video>
              <h3 style={{ margin: "12px 0 4px", fontSize: 16 }}>
                {clip.title}{" "}
                <span className="muted small" style={{ fontWeight: 400 }}>
                  · {clip.length}
                </span>
              </h3>
              <p className="small muted" style={{ margin: 0 }}>
                {clip.blurb}
              </p>
              <p className="small" style={{ margin: "8px 0 0" }}>
                <a href={`/videos/${clip.file}`} download>
                  Download clip
                </a>
              </p>
            </article>
          ))}
        </div>
      </section>

      <footer className="site-footer">
        <span>
          © {new Date().getFullYear()} {APP_NAME}. A senior BA, on tap.
        </span>
        <nav aria-label="Footer">
          <Link href="/security">Security</Link>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Create account</Link>
        </nav>
      </footer>
    </div>
  );
}
