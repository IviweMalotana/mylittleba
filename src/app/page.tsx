import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { enterDemo } from "@/app/actions/auth";
import { demoEnabled } from "@/lib/env";
import { APP_NAME } from "@/lib/brand";

export default async function Home() {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");

  return (
    <div className="site">
      <section className="site-panel">
        <header className="site-nav">
          <Link href="/" className="brand" aria-label={`${APP_NAME} home`}>
            {APP_NAME}
          </Link>
          <nav className="site-links" aria-label="Primary">
            <a href="#how">How it works</a>
            <a href="#solo">One BA</a>
            <Link href="/pricing">Pricing</Link>
            <Link href="/security">Security</Link>
            <Link href="/login">Sign in</Link>
            <Link href="/register" className="btn small">
              Start
            </Link>
          </nav>
        </header>

        <div className="hero">
          <div className="hero-mark" aria-hidden>
            B
          </div>
          <h1>A senior BA, on tap.</h1>
          <div className="hero-actions">
            <Link href="/register" className="btn">
              Start free
            </Link>
            {demoEnabled() && (
              <form action={enterDemo}>
                <button className="btn secondary" type="submit">
                  See the demo
                </button>
              </form>
            )}
          </div>
        </div>

        <div className="trust" aria-label="Works with">
          <span>Jira</span>
          <span>GitHub</span>
          <span>Deepgram</span>
          <span>DeepSeek</span>
        </div>
      </section>

      <section className="site-panel site-section" id="solo">
        <h2>Built for one BA.</h2>
        <div className="features">
          <article className="feature">
            <span className="feature-num">01</span>
            <h3>Your practice</h3>
            <p>One owner, one workspace. No seats, no admin console, no org chart.</p>
          </article>
          <article className="feature">
            <span className="feature-num">02</span>
            <h3>Your tools</h3>
            <p>Your repo, your tracker, your documents. MyLittleBA works inside them.</p>
          </article>
          <article className="feature">
            <span className="feature-num">03</span>
            <h3>Your voice</h3>
            <p>The way you write and the way your business speaks, remembered.</p>
          </article>
        </div>
      </section>

      <section className="site-panel site-section" id="how">
        <h2>From conversation to confirmed brief.</h2>
        <div className="features">
          <article className="feature">
            <span className="feature-num">01</span>
            <h3>It listens</h3>
            <p>Transcript, speaker labels and decisions.</p>
          </article>
          <article className="feature">
            <span className="feature-num">02</span>
            <h3>It asks</h3>
            <p>One question at a time until scope is settled.</p>
          </article>
          <article className="feature">
            <span className="feature-num">03</span>
            <h3>It writes</h3>
            <p>BRD, Gherkin and acceptance criteria.</p>
          </article>
          <article className="feature">
            <span className="feature-num">04</span>
            <h3>It remembers</h3>
            <p>Your voice, your documents and past decisions.</p>
          </article>
        </div>
      </section>

      <section className="site-panel site-section" id="proof">
        <h2>What you get.</h2>
        <div className="outputs">
          <article className="output">
            <span className="output-num">01</span>
            <h3>Approved BRD</h3>
            <ul>
              <li>Gherkin scenarios</li>
              <li>Acceptance criteria</li>
              <li>Signed off before anything is built</li>
            </ul>
          </article>
          <article className="output">
            <span className="output-num">02</span>
            <h3>Delivery tickets in Jira</h3>
            <ul>
              <li>One ticket per plan step</li>
              <li>Filed in your Jira project</li>
              <li>Linked to the request</li>
            </ul>
          </article>
          <article className="output">
            <span className="output-num">03</span>
            <h3>CI and browser-verified PR</h3>
            <ul>
              <li>Check-runs awaited before the PR</li>
              <li>Browser QA on the branch preview</li>
              <li>Evidence kept on the request</li>
            </ul>
          </article>
        </div>
        <p className="price-line">
          Priced for the work, not the tokens.{" "}
          <Link href="/pricing">See pricing</Link>
        </p>
      </section>

      <section className="site-cta">
        <h2>Start with the next change.</h2>
        <p>
          Open a workspace, upload how your company speaks, and let MyLittleBA run the
          first interview.
        </p>
        <Link href="/register" className="btn">
          Create a workspace
        </Link>
      </section>

      <footer className="site-footer">
        <span>
          © {new Date().getFullYear()} {APP_NAME}. A senior BA, on tap.
        </span>
        <nav aria-label="Footer">
          <Link href="/pricing">Pricing</Link>
          <Link href="/security">Security</Link>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Create account</Link>
          <a href="#how">How it works</a>
        </nav>
      </footer>
    </div>
  );
}
