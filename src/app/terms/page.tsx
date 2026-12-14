import Link from "next/link";
import type { Metadata } from "next";
import { APP_NAME, SECURITY_EMAIL } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Terms of use — ${APP_NAME}`,
  description: "Plain-language terms for using MyLittleBA.",
};

const SECTIONS: { title: string; body: string }[] = [
  {
    title: "What this is",
    body: "MyLittleBA is an assistant for business analysts. It drafts discovery notes, briefs, diagrams, prototypes and delivery artefacts from what you give it. You review and approve them; you remain responsible for what is shared or built.",
  },
  {
    title: "Your account",
    body: "You are responsible for your sign-in details and for activity under your account. One person owns a workspace. Do not share your session or use another person's account.",
  },
  {
    title: "Billing",
    body: "Paid plans are billed through Paystack in the currency shown at checkout, monthly in advance, and renew until cancelled. You can cancel at any time; access continues to the end of the paid period. Failed payments may suspend paid features.",
  },
  {
    title: "Your content",
    body: "You keep ownership of everything you upload and everything MyLittleBA drafts for you. You give us permission to process it only to run the service. We do not train models on it.",
  },
  {
    title: "AI output",
    body: "Generated content can be wrong. Treat every brief, diagram, prototype, ticket and code change as a draft until you approve it. MyLittleBA does not make product, legal or financial decisions for you.",
  },
  {
    title: "Acceptable use",
    body: "Do not use MyLittleBA to break the law, infringe rights, distribute malware or process data you are not allowed to share with the service and its subprocessors.",
  },
  {
    title: "Availability",
    body: "We aim to keep the service running, but it is provided as-is without an uptime guarantee. Integrations depend on third parties such as GitHub, Jira and Paystack.",
  },
  {
    title: "Ending the agreement",
    body: "You can stop using MyLittleBA at any time and delete your workspace in Settings. We may suspend an account that breaches these terms or risks other customers.",
  },
  {
    title: "Privacy",
    body: "How data is stored, processed, exported and deleted is described on the security page, including subprocessors and your GDPR and POPIA rights.",
  },
  {
    title: "Contact",
    body: `Questions about these terms: ${SECURITY_EMAIL}.`,
  },
];

export default function TermsPage() {
  return (
    <div className="site info-page">
      <section className="site-panel">
        <header className="site-nav">
          <Link href="/" className="brand" aria-label={`${APP_NAME} home`}>
            {APP_NAME}
          </Link>
          <nav className="site-links" aria-label="Primary">
            <Link href="/pricing">Pricing</Link>
            <Link href="/security">Security</Link>
            <Link href="/login">Sign in</Link>
          </nav>
        </header>
        <div className="info-head">
          <h1>Terms of use</h1>
          <p>
            Plain language, no tricks. This is a summary of how the service works,
            not legal advice.
          </p>
        </div>
      </section>

      <section className="site-panel info-block" aria-label="Terms">
        <dl className="facts">
          {SECTIONS.map((section) => (
            <div className="fact" key={section.title}>
              <dt>{section.title}</dt>
              <dd>{section.body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="site-footer">
        <span>
          © {new Date().getFullYear()} {APP_NAME}.
        </span>
        <nav aria-label="Footer">
          <Link href="/security">Security</Link>
          <Link href="/pricing">Pricing</Link>
          <Link href="/login">Sign in</Link>
        </nav>
      </footer>
    </div>
  );
}
