import Link from "next/link";
import type { Metadata } from "next";
import { APP_NAME, SECURITY_EMAIL } from "@/lib/brand";

export const metadata: Metadata = {
  title: `Security and privacy — ${APP_NAME}`,
  description:
    "How MyLittleBA isolates workspace data, protects secrets, handles AI subprocessors, and supports GDPR and POPIA rights — with an honest note on what is not yet certified.",
};

type Fact = {
  term: string;
  detail: string;
};

const PROMISES: Fact[] = [
  {
    term: "Your workspace is isolated",
    detail:
      "Every request, brief, asset, task and event is read and written under your company id. Pages resolve the workspace from your signed-in session — never from a hidden form field. Worker jobs resolve it from the request row.",
  },
  {
    term: "Encrypted in transit, secrets encrypted at rest",
    detail:
      "Traffic is TLS-only. GitHub tokens, Jira API tokens and the QA test password are encrypted with AES-256-GCM before they are stored, decrypted only at the point of use, and never written to pipeline logs.",
  },
  {
    term: "We do not train models on your content",
    detail:
      "Your briefs, documents and code are sent to the model provider for inference only, under API terms that exclude training. MyLittleBA itself never uses customer content to train or fine-tune a model.",
  },
  {
    term: "A person approves before development",
    detail:
      "The pipeline stops for BRD approval, then again for BA validation of every specialist handoff. It ends at a development-ready specification: no branch, commit or pull request is ever created from MyLittleBA.",
  },
  {
    term: "Specifications, not code",
    detail:
      "MyLittleBA prepares stories, diagrams, prototypes and QA rules for developers. It does not write code, push branches or open pull requests, so it cannot change your repository.",
  },
  {
    term: "Exit stays easy",
    detail:
      "Download your whole workspace as JSON at any time. Delete it from Settings: the owner schedules deletion, it waits seven days, and it can be cancelled until then. Requirements already live in your own repository as .feature files.",
  },
];

const SUBPROCESSORS: { name: string; purpose: string; data: string; where: string }[] = [
  {
    name: "Railway",
    purpose: "Application hosting and Postgres",
    data: "All workspace data at rest",
    where: "EU West; provider-managed database",
  },
  {
    name: "DeepSeek",
    purpose: "Model inference for every agent",
    data: "The brief, BRD, plan, task brief, relevant company assets and code excerpts needed for that stage",
    where: "Cross-border (China)",
  },
  {
    name: "GitHub",
    purpose: "Repository read access for codebase indexing",
    data: "Repository structure and code excerpts used to size stories and specs",
    where: "United States",
  },
  {
    name: "Atlassian Jira",
    purpose: "Delivery tickets (optional)",
    data: "Ticket titles and descriptions",
    where: "Your Jira site's region",
  },
  {
    name: "Paystack",
    purpose: "Checkout and subscription billing",
    data: "Email, plan and payment metadata (card data stays with Paystack)",
    where: "Nigeria / regional",
  },
  {
    name: "Deepgram",
    purpose: "Live stakeholder transcription (optional)",
    data: "Audio during a discovery call, only when you enable it",
    where: "United States",
  },
];

const RIGHTS: Fact[] = [
  {
    term: "Access and portability",
    detail:
      "Ask for a copy of your workspace data in a machine-readable format. Requirements already live in your repository.",
  },
  {
    term: "Correction",
    detail:
      "Fix account details yourself, or ask us to correct workspace records that are wrong.",
  },
  {
    term: "Erasure",
    detail:
      "Ask for a workspace to be deleted. We freeze it first, give the owner a short grace period, then delete the workspace and its records. Billing records are kept only where tax law requires, with identifiers removed.",
  },
  {
    term: "Restriction and objection",
    detail:
      "You can object to processing, or ask us to restrict it while a request is investigated.",
  },
  {
    term: "GDPR and POPIA",
    detail:
      "The same route covers GDPR (EU/UK) and POPIA (South Africa): access, correction, deletion, objection and portability, answered within 30 days. MyLittleBA is a processor for your business content and a controller for your account and billing data.",
  },
  {
    term: "International transfers",
    detail:
      "Some subprocessors process outside your region — notably DeepSeek. We disclose that here, contract for it in the DPA, and offer a private-deployment option for buyers who cannot accept it.",
  },
];

const ACCOUNT: Fact[] = [
  {
    term: "Passwords",
    detail:
      "Hashed with bcrypt. Never stored or logged in plain text.",
  },
  {
    term: "Brute-force protection",
    detail:
      "Per-IP and per-account rate limiting, plus a 15-minute lockout after repeated failures.",
  },
  {
    term: "Sessions",
    detail:
      "Signed, HttpOnly, SameSite=Lax cookies, Secure in production, expiring after 7 days. “Sign out everywhere” bumps a session version and invalidates every issued cookie immediately.",
  },
  {
    term: "Two-factor authentication",
    detail:
      "TOTP authenticator codes (RFC 6238) plus ten one-time recovery codes. Recovery codes are stored hashed; the secret is encrypted at rest.",
  },
  {
    term: "Audit trail",
    detail:
      "Sign-ins, MFA changes, session revocation, exports, deletion requests and share links are written to an append-only security log the owner can read. Pipeline events are logged separately.",
  },
  {
    term: "Roles",
    detail:
      "MyLittleBA is a single-owner workspace today: you control everything in it. Access is enforced server-side on every action; hiding a button is not the control.",
  },
  {
    term: "Share links",
    detail:
      "Stakeholder links are read-only, expire after 14 days and can be revoked. The database stores a SHA-256 hash for lookup and an encrypted copy for your own display — never plaintext.",
  },
  {
    term: "Not yet available",
    detail:
      "SSO/SAML, customer-managed keys and a self-serve session list are on the roadmap, not in the product today. We will not pretend otherwise.",
  },
];

const NOT_CLAIMED: Fact[] = [
  {
    term: "Certifications",
    detail:
      "No SOC 2, ISO 27001, HIPAA or PCI attestation, and no published third-party penetration test. We are happy to walk your reviewer through the controls above instead of hiding behind a badge.",
  },
  {
    term: "Regulated data",
    detail:
      "Do not treat MyLittleBA as cleared for regulated data — health records, card data, government classifications — without your own review and a signed DPA.",
  },
  {
    term: "Regional-only processing",
    detail:
      "Inference currently crosses borders. If your policy forbids that, talk to us about private deployment before you upload documents.",
  },
];

function Facts({ items }: { items: Fact[] }) {
  return (
    <dl className="facts">
      {items.map((fact) => (
        <div className="fact" key={fact.term}>
          <dt>{fact.term}</dt>
          <dd>{fact.detail}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function SecurityPage() {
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
            <Link href="/register" className="btn small">
              Start
            </Link>
          </nav>
        </header>

        <div className="info-head">
          <h1>Security and privacy</h1>
          <p>
            Your briefs, business documents and code stay yours. This page
            explains exactly how, where your data goes, what you can ask us to
            delete — and what we have not built yet. No badges we have not
            earned.
          </p>
        </div>
      </section>

      <section className="site-panel info-block" aria-label="The promise">
        <h2>The promise</h2>
        <Facts items={PROMISES} />
      </section>

      <section className="site-panel info-block" aria-label="Subprocessors">
        <h2>Where your data goes</h2>
        <p className="info-note">
          MyLittleBA is the product; these are the services that make it run. Each one
          receives only what its job needs. The model provider sees the material
          for the stage it is working on — not your whole workspace, and never
          your passwords or integration tokens.
        </p>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Service</th>
                <th>Purpose</th>
                <th>What it receives</th>
                <th>Where</th>
              </tr>
            </thead>
            <tbody>
              {SUBPROCESSORS.map((vendor) => (
                <tr key={vendor.name}>
                  <td>{vendor.name}</td>
                  <td>{vendor.purpose}</td>
                  <td>{vendor.data}</td>
                  <td>{vendor.where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="info-note">
          DeepSeek processes outside your region. We disclose that rather than
          bury it, contract for the transfer in our DPA, and offer private
          deployment for buyers who cannot accept cross-border inference.
        </p>
      </section>

      <section className="site-panel info-block" aria-label="Your rights">
        <h2>Your data, your rights</h2>
        <Facts items={RIGHTS} />
        <p className="info-note">
          Data requests, DPAs and security questionnaires:{" "}
          <a href={`mailto:${SECURITY_EMAIL}`}>{SECURITY_EMAIL}</a>. We answer
          within 30 days and will tell you honestly if something is outside what
          we can do today.
        </p>
      </section>

      <section className="site-panel info-block" aria-label="Retention and deletion">
        <h2>Retention and deletion</h2>
        <Facts
          items={[
            {
              term: "Active workspace",
              detail:
                "Kept while your workspace exists. You can delete individual requests, assets and documents at any time.",
            },
            {
              term: "Closed work",
              detail:
                "Closed requests are kept for 24 months, then purged automatically. Agent runs and pipeline events age out after 12 months. Individual requests, assets and documents can be deleted at any time.",
            },
            {
              term: "Deleting a workspace",
              detail:
                "The owner schedules deletion in Settings. The workspace is frozen immediately, waits seven days so a mistake can be undone, then the workspace and its records are hard-deleted by the worker — even if nobody opens the app again. Backups age out of the rolling window. Statutory billing records are kept with identifiers removed.",
            },
            {
              term: "Evidence",
              detail:
                "Every deletion writes an append-only audit record with the time, workspace and owner, and that record survives the deletion. Exports and sign-ins are recorded the same way.",
            },
          ]}
        />
      </section>

      <section className="site-panel info-block" aria-label="Account management">
        <h2>Account and access</h2>
        <Facts items={ACCOUNT} />
      </section>

      <section className="site-panel info-block" aria-label="Not claimed">
        <h2>What we do not claim</h2>
        <Facts items={NOT_CLAIMED} />
      </section>

      <footer className="site-footer">
        <span>
          © {new Date().getFullYear()} {APP_NAME}. Security questions:{" "}
          <a href={`mailto:${SECURITY_EMAIL}`}>{SECURITY_EMAIL}</a>
        </span>
        <nav aria-label="Footer">
          <Link href="/pricing">Pricing</Link>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Create account</Link>
        </nav>
      </footer>
    </div>
  );
}
