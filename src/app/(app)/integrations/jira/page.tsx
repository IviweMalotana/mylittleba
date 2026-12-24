import Link from "next/link";
import { safeNext } from "@/lib/safe-next";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { features } from "@/lib/env";
import { connectJira, disconnectJira } from "@/app/actions/jira";

const JIRA_ERRORS: Record<string, string> = {
  state_mismatch: "The Atlassian sign-in expired. Try connecting again.",
  token_failed: "Atlassian did not return an access token. Try again.",
  resources_failed: "Could not read your Jira sites. Check the app permissions.",
  no_site: "No Jira site is available on that Atlassian account.",
  missing_fields: "Site URL, email and API token are all required.",
  invalid: "Those Jira details could not sign in. Check the site URL, email and token.",
  connected: "Jira connected.",
};

export default async function JiraConnectPage(props: {
  searchParams?: Promise<{ next?: string; jira?: string }>;
}) {
  const searchParams = await props.searchParams;
  const next = typeof searchParams?.next === "string" ? safeNext(searchParams.next, "") : "";
  const message = searchParams?.jira ? JIRA_ERRORS[searchParams.jira] ?? null : null;
  const user = await requireUser();
  const existing = await db.jiraConnection.findUnique({
    where: { companyId: user.companyId },
    select: { baseUrl: true, email: true, updatedAt: true },
  });

  return (
    <div className="container narrow">
      <div className="page-header">
        <h1>Connect Jira</h1>
        <p className="muted">
          {features.jiraOAuth
            ? "One click — sign in to Atlassian and approve read/write access to your Jira site."
            : "Connect in one step: your Atlassian site URL, account email, and an API token."}
        </p>
      </div>

      {message && (
        <p className={searchParams?.jira === "connected" ? "small" : "error"}>{message}</p>
      )}

      {features.jiraOAuth && (
        <div className="card">
          <a
            href={`/api/oauth/jira/start${next ? `?next=${encodeURIComponent(next)}` : ""}`}
            className="btn primary"
          >
            {existing ? "Reconnect Jira" : "Connect with Atlassian"}
          </a>
        </div>
      )}

      {existing && (
        <div className="card">
          <p>
            Connected to <span className="mono">{existing.baseUrl}</span> as{" "}
            <span className="mono">{existing.email}</span>.
          </p>
          <form action={disconnectJira}>
            <button type="submit" className="btn danger small">Disconnect</button>
          </form>
        </div>
      )}

      <form action={connectJira} className="card stack">
        {next && <input type="hidden" name="next" value={next} />}
        <h2 style={{ margin: 0, fontSize: 16 }}>
          {features.jiraOAuth ? "Or connect with an API token" : "Connect with an API token"}
        </h2>
        <p className="muted small" style={{ margin: 0 }}>
          Create a token in{" "}
          <a
            href="https://id.atlassian.com/manage-profile/security/api-tokens"
            target="_blank"
            rel="noreferrer"
          >
            your Atlassian profile ↗
          </a>{" "}
          — it stays encrypted at rest.
        </p>
        <label>
          Site URL
          <input name="baseUrl" placeholder="https://acme.atlassian.net" required defaultValue={existing?.baseUrl} />
        </label>
        <label>
          Account email
          <input name="email" type="email" required defaultValue={existing?.email ?? user.email} />
        </label>
        <label>
          API token
          <input name="apiToken" type="password" required />
        </label>
        <button type="submit" className="btn primary">
          Verify and save
        </button>
      </form>
    </div>
  );
}
