import Link from "next/link";
import type { Metadata } from "next";
import { APP_NAME } from "@/lib/brand";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Pricing — ${APP_NAME}`,
  description:
    "One BA, one workspace. MyLittleBA Explorer is free; Pro is R1,799 a month with 30 requests.",
};

type Tier = {
  name: string;
  price: string;
  unit: string;
  detail: string;
  cta: string;
  href: string;
  primary?: boolean;
};

const TIERS: Tier[] = [
  {
    name: "Explorer",
    price: "$0",
    unit: "no card",
    detail: "3 requests a month · BABOK, Scrum and BDD",
    cta: "Start",
    href: "/register",
  },
  {
    name: "Pro",
    price: "R1,799",
    unit: "per BA, per month",
    detail: "30 requests · core packs + 1 premium pack · stakeholder link",
    cta: "Choose Pro",
    href: "/register?type=ba",
    primary: true,
  },
];

type Pack = {
  name: string;
  price: string;
  where: string;
};

const PACKS: Pack[] = [
  {
    name: "IREB · BCS · IQBBA · ISTQB",
    price: "$49 / month",
    where: "Add-on",
  },
  {
    name: "SAFe · PMBOK · PRINCE2 · TOGAF",
    price: "$99 / month",
    where: "Add-on",
  },
  {
    name: "Regulated / audit",
    price: "$199 / month",
    where: "Add-on",
  },
];

const TERMS: string[] = [
  "First approved BRD in 14 days, or onboarding is refunded.",
  "No pull request without human approval.",
  "Export your data at any time.",
];

export default async function PricingPage() {
  const user = await getCurrentUser();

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
          <h1>Pricing</h1>
          <p>
            One BA, one workspace. One request is one full pipeline run:
            discovery, BRD, impact, plan, Jira tickets, build, and CI plus browser
            checks where connected.
          </p>
        </div>
      </section>

      <section className="site-panel" aria-label="Plans">
        <div className="tiers">
          {TIERS.map((tier) => (
            <div className="tier" key={tier.name}>
              <h2>{tier.name}</h2>
              <p className="tier-price">
                {tier.price}
                <span>{tier.unit}</span>
              </p>
              <p className="tier-meta">{tier.detail}</p>
              <Link
                href={
                  user && tier.name !== "Explorer" && tier.cta !== "Talk to us"
                    ? "/settings/billing"
                    : tier.href
                }
                className={tier.primary ? "btn small" : "btn small secondary"}
              >
                {tier.cta}
              </Link>
            </div>
          ))}
        </div>
        <p className="info-note">
          Annual billing is two months free. Extra requests are priced
          separately,
          capped and visible. No seats and no admin console — MyLittleBA is priced for
          the person doing the work.
        </p>
      </section>

      <section className="site-panel info-block">
        <h2>Methodology packs</h2>
        <p className="info-note">
          BABOK, Scrum, BDD and Lean UX are included on every plan. Packs add
          artefacts, gates and stage notes to the pipeline.
        </p>
        <dl className="facts">
          {PACKS.map((pack) => (
            <div className="fact" key={pack.name}>
              <dt>{pack.name}</dt>
              <dd>
                {pack.price} · {pack.where}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="site-panel info-block">
        <h2>Terms</h2>
        <ul className="terms">
          {TERMS.map((term) => (
            <li key={term}>{term}</li>
          ))}
        </ul>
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
