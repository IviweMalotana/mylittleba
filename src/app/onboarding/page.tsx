import type { CSSProperties } from "react";
import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { listUserRepos } from "@/lib/github";
import { features } from "@/lib/env";
import { connectFigma } from "@/app/actions/figma";
import { chooseWorkspaceRepo } from "@/app/actions/workspace";
import { finishOnboarding } from "@/app/actions/notifications";

export const dynamic = "force-dynamic";

const CARD: CSSProperties = {
  borderTop: "1px solid #e6e6e6",
  padding: "22px 0",
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) auto",
  gap: 18,
  alignItems: "start",
};

const INPUT: CSSProperties = {
  width: "100%",
  padding: "8px 10px",
  border: "1px solid #d8d8d8",
  background: "#fff",
  font: "inherit",
  fontSize: 13,
};

export default async function OnboardingPage(props: {
  searchParams?: Promise<{ figma?: string; connected?: string }>;
}) {
  const searchParams = await props.searchParams;
  const user = await requireUser();
  const [company, jira, figma] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        githubConnected: true,
        githubLogin: true,
        githubDefaultRepo: true,
        githubAccessToken: true,
      },
    }),
    db.jiraConnection.findUnique({
      where: { companyId: user.companyId },
      select: { baseUrl: true, email: true },
    }),
    db.figmaConnection.findUnique({
      where: { companyId: user.companyId },
      select: { defaultFileKey: true, authType: true },
    }),
  ]);

  const githubConnected = Boolean(company?.githubConnected);
  const githubRepo = company?.githubDefaultRepo ?? null;

  let repoSuggestions: string[] = [];
  if (githubConnected && !githubRepo) {
    try {
      const { getCompanyGithubToken } = await import("@/lib/github-token");
      const token = await getCompanyGithubToken(user.companyId);
      if (token) {
        const repos = await listUserRepos(token);
        repoSuggestions = repos
          .map((repo) => repo.fullName)
          .sort((a, b) => a.localeCompare(b));
      }
    } catch {
      repoSuggestions = [];
    }
  }

  const figmaMessage =
    searchParams?.figma === "connected"
      ? "Figma connected."
      : searchParams?.figma === "oauth_connected"
        ? "Figma connected — paste your file link to finish."
        : searchParams?.figma === "invalid"
          ? "That token could not read the file."
          : searchParams?.figma === "file-required"
            ? "Add the Figma file URL or key."
            : searchParams?.figma === "token-required"
              ? "Add a Figma token."
              : searchParams?.figma === "token_failed" || searchParams?.figma === "state_mismatch"
                ? "Figma did not complete the connection. Try again."
                : null;

  const allConnected = githubConnected && Boolean(githubRepo) && Boolean(jira) && Boolean(figma);
  const firstName = user.name?.split(" ")[0] || "there";

  return (
    <div style={{ width: "min(680px, calc(100% - 48px))", margin: "0 auto", padding: "84px 0 120px" }}>
      <p
        style={{
          margin: 0,
          color: "#888888",
          fontSize: 9,
          fontWeight: 600,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
        }}
      >
        Setup
      </p>
      <h1
        style={{
          margin: "18px 0 0",
          fontSize: "clamp(36px, 6vw, 56px)",
          fontWeight: 400,
          letterSpacing: "-0.06em",
          lineHeight: 0.95,
        }}
      >
        Welcome, {firstName}
      </h1>
      <p className="muted small" style={{ margin: "14px 0 0" }}>
        {company?.name ?? "your workspace"} · connect the tools you use. You can
        skip any of these and finish later in Settings.
      </p>

      {/* GitHub */}
      <section style={{ ...CARD, marginTop: 38 }}>
        <div>
          <div className="row" style={{ gap: 10, alignItems: "baseline" }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 500 }}>GitHub</h2>
            <span className={`badge ${githubConnected && githubRepo ? "ok" : ""}`}>
              {githubConnected ? (githubRepo ? "Connected" : "Choose a repository") : "Not connected"}
            </span>
          </div>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            {githubConnected
              ? githubRepo
                ? `Connected as @${company?.githubLogin ?? "GitHub"} · ${githubRepo}`
                : `Connected as @${company?.githubLogin ?? "GitHub"}. Choose the single repository this workspace reads from.`
              : "Read the repository so MyLittleBA can sync code, design, UMLs, stories, tests and release notes."}
          </p>
          {githubConnected && !githubRepo && repoSuggestions.length > 0 && (
            <form action="/api/workspace/repo" method="post" className="row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              <input type="hidden" name="next" value="/onboarding" />
              <select
                name="repoFullName"
                required
                defaultValue=""
                aria-label="Repository"
                style={{ ...INPUT, width: "auto", minWidth: 280 }}
              >
                <option value="" disabled>
                  Choose a repository…
                </option>
                {repoSuggestions.map((fullName) => (
                  <option key={fullName} value={fullName}>
                    {fullName}
                  </option>
                ))}
              </select>
              <button className="btn small" type="submit">
                Use repository
              </button>
            </form>
          )}
        </div>
        <div>
          {!githubConnected && (
            <a href="/api/oauth/github/start?next=/onboarding" className="btn small">
              Connect GitHub
            </a>
          )}
        </div>
      </section>

      {/* Jira */}
      <section style={CARD}>
        <div>
          <div className="row" style={{ gap: 10, alignItems: "baseline" }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 500 }}>Jira</h2>
            <span className={`badge ${jira ? "ok" : ""}`}>
              {jira ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            {jira
              ? `${jira.baseUrl} · ${jira.email}`
              : "File delivery tickets under your Jira project."}
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {features.jiraOAuth ? (
            <a href="/api/oauth/jira/start?next=/onboarding" className="btn secondary small">
              {jira ? "Reconnect Jira" : "Connect Jira"}
            </a>
          ) : (
            <Link href="/integrations/jira?next=/onboarding" className="btn secondary small">
              {jira ? "Manage Jira" : "Connect Jira"}
            </Link>
          )}
        </div>
      </section>

      {/* Figma */}
      <section style={CARD}>
        <div>
          <div className="row" style={{ gap: 10, alignItems: "baseline" }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 500 }}>Figma</h2>
            <span className={`badge ${figma ? "ok" : ""}`}>
              {figma ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            {figma
              ? `Design file: ${figma.defaultFileKey}`
              : "Connect the Figma file for design context (optional)."}
          </p>
          {figmaMessage && (
            <p className="small" style={{ margin: "6px 0 0" }}>
              {figmaMessage}
            </p>
          )}
          {!figma && features.figmaOAuth && (
            <div style={{ marginTop: 10 }}>
              <a href="/api/oauth/figma/start?next=/onboarding" className="btn small">
                Connect Figma
              </a>
            </div>
          )}
          {(!figma && !features.figmaOAuth) || (figma && !figma.defaultFileKey) ? (
            <form action={connectFigma} className="stack" style={{ gap: 6, marginTop: 10 }}>
              <input type="hidden" name="next" value="/onboarding" />
              {!(figma && figma.authType === "oauth") && (
                <input
                  style={INPUT}
                  name="token"
                  type="password"
                  autoComplete="off"
                  placeholder="Figma personal access token (figd_...)"
                  aria-label="Figma personal access token"
                />
              )}
              {!figma && (
                <p className="muted small" style={{ margin: 0 }}>
                  <a
                    href="https://www.figma.com/developers/api#access-tokens"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Create a Figma token ↗
                  </a>
                </p>
              )}
              <input
                style={INPUT}
                name="file"
                required
                placeholder="Paste your Figma file link"
                aria-label="Figma file URL or key"
              />
              <div>
                <button className="btn small" type="submit">
                  {figma ? "Save Figma file" : "Connect Figma"}
                </button>
              </div>
            </form>
          ) : null}
        </div>
        <div />
      </section>

      <form action={finishOnboarding} style={{ marginTop: 34 }}>
        <button className="btn" type="submit">
          {allConnected ? "Open workspace" : "Continue to workspace"}
        </button>
      </form>

      <p className="muted small" style={{ margin: "14px 0 0" }}>
        Skip any step? We&apos;ll leave a reminder in your notification bell to
        connect what&apos;s missing.
      </p>
    </div>
  );
}
