import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { features } from "@/lib/env";
import { disconnectGithub, unsyncGithubWorkspace } from "@/app/actions/company";
import { connectFigma, disconnectFigma } from "@/app/actions/figma";
import { chooseWorkspaceRepo } from "@/app/actions/workspace";
import { listUserRepos } from "@/lib/github";
import {
  SYNC_ACTIVITY,
  listWorkspaceOutputs,
  overallProgress,
} from "@/lib/sync";
import { AutoRefresh } from "@/components/AutoRefresh";

export const dynamic = "force-dynamic";

const OUTPUT_LABELS: Record<string, string> = {
  code: "Code snapshot",
  design: "Design",
  uml: "UMLs",
  stories: "User stories",
  tests: "Tests",
  release: "Release notes",
  bugs: "Bugs",
};

const OUTPUT_VIEW_LABELS: Record<string, string> = {
  code: "View code",
  design: "View design",
  uml: "View UMLs",
  stories: "View user stories",
  tests: "View tests",
  release: "View release notes",
  bugs: "View bugs",
};

const GITHUB_ERRORS: Record<string, string> = {
  github_not_configured:
    "GitHub OAuth isn't configured on this deployment. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, then restart.",
  oauth_state:
    "We couldn't confirm this GitHub sign-in started in MyLittleBA. Try connecting again.",
  oauth_failed: "GitHub didn't complete the connection. Try connecting again.",
  token_exchange:
    "GitHub rejected the sign-in. Check the OAuth app's client secret and callback URL.",
  forbidden: "Only owners and admins can connect GitHub.",
};

const FIGMA_MESSAGES: Record<string, string> = {
  connected: "Figma connected. The next baseline will read it.",
  disconnected: "Figma disconnected.",
  invalid: "That token could not read the file. Check the token and file.",
  "file-required": "Add the Figma file URL or key.",
  "token-required": "Add a Figma token the first time.",
  oauth_connected: "Figma connected. Paste your file link to finish.",
  token_failed: "Figma did not complete the connection. Try again.",
  state_mismatch: "The Figma sign-in expired. Try connecting again.",
  oauth_not_configured: "Figma one-click is not configured on this deployment.",
};

export default async function SettingsPage(
  props: {
    searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
  }
) {
  const searchParams = await props.searchParams;
  const user = await requireUser();

  const company = await db.company.findUnique({
    where: { id: user.companyId },
  });

  const [jira, figma] = await Promise.all([
    db.jiraConnection.findUnique({ where: { companyId: user.companyId } }),
    db.figmaConnection.findUnique({ where: { companyId: user.companyId } }),
  ]);
  const outputs = await listWorkspaceOutputs(user.companyId);
  const syncRunning = outputs.some(
    (output) => output.status === "queued" || output.status === "running"
  );
  const activeStep = outputs.find((output) => output.status === "running") ?? null;
  const anyDone = outputs.some((output) => output.isDone || output.everDone);
  const allDone = outputs.every((output) => output.isDone || output.everDone);
  const failedStep = [...outputs].reverse().find((output) => output.status === "error") ?? null;
  const syncPercent = overallProgress(outputs);
  const manage = can.manageCompany(user.role);

  const connected = Boolean(company?.githubConnected);
  const { isWorkspaceSynced } = await import("@/lib/sync");
  const workspaceSynced = await isWorkspaceSynced(user.companyId);
  let repoSuggestions: string[] = [];
  if (connected) {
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
  const codeParam = typeof searchParams?.code === "string" ? searchParams.code : null;
  const codeMessage =
    codeParam === "synced"
      ? "Code snapshot complete."
      : codeParam === "unsynced"
        ? "Workspace unsynced. Sync outputs, output history, feature demos, preview setup and queued Sync jobs were cleared."
        : codeParam === "disconnected"
          ? "GitHub disconnected."
          : codeParam === "unsync-first"
            ? "Unsync the workspace before disconnecting GitHub."
            : codeParam === "error"
              ? "Sync failed. Check the GitHub connection and repository."
              : codeParam === "forbidden"
                ? "Only owners and admins can sync."
                : null;
  const syncParam = typeof searchParams?.sync === "string" ? searchParams.sync : null;
  const syncErrorMessage =
    syncParam && syncParam !== "forbidden" ? syncParam : null;
  const connectedParam =
    typeof searchParams?.connected === "string" ? searchParams.connected : null;
  const errorKey =
    typeof searchParams?.error === "string" ? searchParams.error : null;
  const errorMessage = errorKey
    ? GITHUB_ERRORS[errorKey] ?? `GitHub connection failed (${errorKey}).`
    : null;
  const figmaKey = typeof searchParams?.figma === "string" ? searchParams.figma : null;
  const figmaMessage = figmaKey ? FIGMA_MESSAGES[figmaKey] ?? null : null;
  const previewSaved = searchParams?.preview === "saved";

  return (
    <div className="page settings-page">
      {syncRunning && <AutoRefresh />}
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Settings</p>
          <h1>Connect</h1>
          <p className="lede">GitHub, Jira and Figma for this workspace.</p>
        </div>
      </header>

      {connectedParam && (
        <div className="notice" style={{ marginBottom: 14 }}>
          GitHub connected{company?.githubLogin ? ` as @${company.githubLogin}` : ""}.
        </div>
      )}
      {codeMessage && (
        <div className={codeParam === "error" || codeParam === "forbidden" || codeParam === "unsync-first" ? "error" : "notice"} style={{ marginBottom: 14 }}>
          {codeMessage}
        </div>
      )}
      {previewSaved && (
        <div className="notice" style={{ marginBottom: 14 }}>
          Preview app saved. Sync Design again to capture screens from it.
        </div>
      )}
      {errorMessage && (
        <div className="error" style={{ marginBottom: 14 }}>
          {errorMessage}
        </div>
      )}

      <section className="panel" id="github">
        <div className="panel-head">
          <h2>GitHub</h2>
          <span className={`badge ${connected ? "ok" : ""}`}>
            {connected ? "Connected" : "Not connected"}
          </span>
        </div>
        <div className="panel-body stack">
          {connected ? (
            <>
              <div className="row" style={{ gap: 12 }}>
                {company?.githubAvatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className="gh-avatar"
                    src={company.githubAvatarUrl}
                    alt=""
                    width={28}
                    height={28}
                    style={{ borderRadius: "50%" }}
                  />
                ) : null}
                <div>
                  <div>
                    <span className="mono">@{company?.githubLogin ?? "unknown"}</span>
                  </div>
                  <div className="muted small">
                    {company?.githubDefaultRepo ? (
                      <>
                        Repository:{" "}
                        <span className="mono">{company.githubDefaultRepo}</span>
                      </>
                    ) : (
                      "No repository selected"
                    )}
                  </div>
                </div>
              </div>
              <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                {company?.githubDefaultRepo ? (
                  <a
                    href={`https://github.com/${company.githubDefaultRepo}`}
                    className="btn secondary small"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open repository ↗
                  </a>
                ) : null}
                {manage && (
                  <a
                    href="/api/oauth/github/start?next=/settings"
                    className="btn secondary small"
                  >
                    Reconnect GitHub
                  </a>
                )}
                {manage && (
                  <form action={disconnectGithub}>
                    <button
                      className="btn danger small"
                      type="submit"
                      disabled={workspaceSynced}
                      title={
                        workspaceSynced
                          ? "Unsync the workspace before disconnecting GitHub"
                          : "Disconnect GitHub"
                      }
                    >
                      Disconnect GitHub
                    </button>
                  </form>
                )}
              </div>
              {manage && repoSuggestions.length > 0 && (
                <form
                  action="/api/workspace/repo"
                  method="post"
                  className="stack"
                  style={{ gap: 6 }}
                >
                  <input type="hidden" name="next" value="/settings" />
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <select
                      name="repoFullName"
                      required
                      defaultValue={company?.githubDefaultRepo ?? ""}
                      aria-label="Repository"
                      className="form-input"
                      style={{ maxWidth: 340 }}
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
                      {company?.githubDefaultRepo ? "Change repository" : "Use repository"}
                    </button>
                  </div>
                  <span className="muted small">
                    One repository per workspace. Changing it resets all Sync
                    outputs so you can Sync the new repo.
                  </span>
                </form>
              )}
              {manage && connected && (
                <>
                <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <form action={unsyncGithubWorkspace}>
                    <button
                      className="btn secondary small"
                      type="submit"
                      disabled={!workspaceSynced}
                      title="Wipe Sync outputs, history, feature demos, preview setup and queued Sync jobs"
                    >
                      Unsync workspace
                    </button>
                  </form>
                </div>
                {workspaceSynced && (
                  <p className="small muted" style={{ margin: 0 }}>
                    Unsync the workspace before disconnecting GitHub. Unsync clears
                    Sync outputs, output history, feature demos, preview setup and
                    queued Sync jobs; requests and stories are kept.
                  </p>
                )}
                </>
              )}
            </>
          ) : (
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              {manage ? (
                <a href="/api/oauth/github/start" className="btn">
                  Connect GitHub
                </a>
              ) : (
                <span className="muted small">
                  Ask an owner or admin to connect GitHub.
                </span>
              )}
              {!features.github && (
                <span className="muted small">
                  GitHub OAuth is not configured on this deployment.
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="panel" id="sync">
        <div className="panel-head">
          <h2>Sync</h2>
          <span className={`badge ${allDone ? "ok" : ""}`}>
            {syncRunning
              ? activeStep
                ? SYNC_ACTIVITY[activeStep.kind as keyof typeof SYNC_ACTIVITY]
                : "Starting..."
              : allDone
                ? "Synced"
                : anyDone
                  ? "Partial"
                  : "Not synced"}
          </span>
        </div>
        <div className="panel-body stack">
          {!connected ? (
            <p className="muted small" style={{ margin: 0 }}>
              Connect GitHub and choose one repository. Sync reads that repository
              at a single commit and creates its code, design, UMLs, user stories,
              tests and release notes, then scans for bugs last.
            </p>
          ) : !company?.githubDefaultRepo ? (
            <p className="muted small" style={{ margin: 0 }}>
              Choose the repository above to enable Sync.
            </p>
          ) : (
            <>
              {syncErrorMessage && (
                <div className="error" style={{ margin: 0 }}>
                  {syncErrorMessage}
                </div>
              )}
              {failedStep && !syncRunning && (
                <p className="small error-text" style={{ margin: 0 }}>
                  {OUTPUT_LABELS[failedStep.kind] ?? failedStep.kind} failed
                  {failedStep.error ? `: ${failedStep.error}` : "."} Run Sync
                  everything again to retry.
                </p>
              )}
              <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <form action="/api/workspace/sync" method="post">
                  <input type="hidden" name="mode" value="all" />
                  <input type="hidden" name="next" value="/settings#sync" />
                  <button
                    className="btn small"
                    type="submit"
                    disabled={!company?.githubDefaultRepo || syncRunning || !manage}
                    title="Read the connected repository at one commit and create code, design, UMLs, stories, tests, release notes and bugs"
                  >
                    {syncRunning
                      ? "Syncing..."
                      : anyDone
                        ? "Sync everything again"
                        : "Sync everything"}
                  </button>
                </form>
                <span className="small muted">
                  One commit · code → design → UMLs → stories → tests → release → bugs
                </span>
              </div>
              <div>
                <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 8 }}>
                  <strong style={{ fontSize: 13, fontWeight: 600 }}>
                    {syncRunning
                      ? activeStep
                        ? SYNC_ACTIVITY[activeStep.kind as keyof typeof SYNC_ACTIVITY]
                        : SYNC_ACTIVITY.code
                      : allDone
                        ? `Baseline ready${outputs[0]?.sourceSha ? ` at ${outputs[0].sourceSha.slice(0, 7)}` : ""}`
                        : anyDone
                          ? "Sync again to refresh everything at one commit"
                          : "Sync the whole product baseline"}
                  </strong>
                  <div className="spacer" />
                  <span className="small muted">{syncPercent}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={syncPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  style={{ height: 5, width: "100%", background: "#ececec", overflow: "hidden" }}
                >
                  <div
                    style={{
                      height: "100%",
                      width: `${syncPercent}%`,
                      background: syncPercent >= 100 ? "#111" : "#555",
                      transition: "width .4s ease",
                    }}
                  />
                </div>
              </div>

              <ul className="knowledge-list" style={{ margin: 0 }}>
                {outputs.map((output) => {
                  const viewable = output.isDone || output.everDone;
                  const label = OUTPUT_LABELS[output.kind] ?? output.label;
                  return (
                    <li key={output.kind}>
                      <div
                        style={{
                          display: "flex",
                          gap: 12,
                          alignItems: "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 190 }}>
                          <div className="row" style={{ gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                            <strong style={{ fontWeight: 500 }}>{label}</strong>
                            <span className="small muted">
                              {output.status === "running"
                                ? SYNC_ACTIVITY[output.kind]
                                : output.status === "queued"
                                  ? "Waiting"
                                  : output.isDone && output.updatedAt
                                    ? `Synced ${new Date(output.updatedAt).toLocaleString("en-GB", {
                                        day: "numeric",
                                        month: "short",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}`
                                    : output.everDone
                                      ? "Synced earlier"
                                      : output.status === "error"
                                        ? "Failed"
                                        : "Not synced yet"}
                            </span>
                          </div>
                          {output.error && (
                            <p className="small error-text" style={{ margin: "4px 0 0" }}>
                              {output.error}
                            </p>
                          )}
                        </div>
                        <div className="row" style={{ gap: 6, flex: "0 0 auto", alignItems: "center" }}>
                          <Link
                            href={`/workspace/outputs/${output.kind}`}
                            className="btn secondary small"
                            aria-disabled={!viewable}
                            style={viewable ? undefined : { opacity: 0.45, pointerEvents: "none" }}
                            title={output.blurb}
                          >
                            {OUTPUT_VIEW_LABELS[output.kind] ?? `View ${label}`}
                          </Link>
                          <Link
                            href={`/workspace/outputs/${output.kind}/history`}
                            className="btn secondary small"
                            title={`${label} history`}
                          >
                            History
                          </Link>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </section>

      <section className="panel" id="jira">
        <div className="panel-head">
          <h2>Jira</h2>
          <span className={`badge ${jira ? "ok" : ""}`}>
            {jira ? "Connected" : "Not connected"}
          </span>
        </div>
        <div className="panel-body stack">
          <p className="muted small" style={{ margin: 0 }}>
            {jira ? (
              <>
                <span className="mono">{jira.baseUrl}</span>
                {" · "}
                <span className="mono">{jira.email}</span>
              </>
            ) : (
              "Connect a Jira site to file delivery tickets."
            )}
          </p>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {features.jiraOAuth ? (
              <a
                href={`/api/oauth/jira/start?next=/settings`}
                className="btn secondary small"
              >
                {jira ? "Reconnect Jira" : "Connect Jira"}
              </a>
            ) : (
              <Link href="/integrations/jira?next=/settings" className="btn secondary small">
                {jira ? "Manage Jira" : "Connect Jira"}
              </Link>
            )}
            {jira && manage && !features.jiraOAuth && (
              <span className="muted small">API token connection</span>
            )}
          </div>
        </div>
      </section>

      <section className="panel" id="figma">
        <div className="panel-head">
          <h2>Figma</h2>
          <span className={`badge ${figma ? "ok" : ""}`}>
            {figma ? "Connected" : "Not connected"}
          </span>
        </div>
        <div className="panel-body stack">
          {figma?.defaultFileKey && (
            <p className="small" style={{ margin: 0 }}>
              Default file: <span className="mono">{figma.defaultFileKey}</span>
            </p>
          )}
          {figmaMessage && <p className="small" style={{ margin: 0 }}>{figmaMessage}</p>}
          {manage && !figma && features.figmaOAuth && (
            <div>
              <a
                href="/api/oauth/figma/start?next=/settings"
                className="btn secondary small"
              >
                Connect Figma
              </a>
              <p className="muted small" style={{ margin: "6px 0 0" }}>
                One click — sign in to Figma, then paste the file link below if asked.
              </p>
            </div>
          )}
          {manage && (figma || !features.figmaOAuth) && (
            <form action={connectFigma} className="stack" style={{ gap: 8 }}>
              <input type="hidden" name="next" value="/settings" />
              {!(figma && figma.authType === "oauth") && (
                <input
                  className="form-input"
                  name="token"
                  type="password"
                  autoComplete="off"
                  aria-label="Figma personal access token"
                  placeholder={
                    figma ? "Figma token (leave blank to keep)" : "Figma personal access token (figd_...)"
                  }
                />
              )}
              {!figma && (
                <p className="muted small" style={{ margin: 0 }}>
                  Get a token from{" "}
                  <a
                    href="https://www.figma.com/developers/api#access-tokens"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Figma → Settings → Personal access tokens ↗
                  </a>
                </p>
              )}
              <input
                className="form-input"
                name="file"
                required
                defaultValue={figma?.defaultFileKey ?? ""}
                aria-label="Figma file URL or key"
                placeholder="Paste your Figma file link"
              />
              <input
                className="form-input"
                name="prototype"
                defaultValue={figma?.defaultPrototypeUrl ?? ""}
                aria-label="Existing prototype URL"
                placeholder="Existing prototype URL (optional)"
              />
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn secondary small" type="submit">
                  {figma ? "Save Figma file" : "Connect Figma"}
                </button>
              </div>
            </form>
          )}
          {figma && manage && (
            <form action={disconnectFigma}>
              <button className="btn danger small" type="submit">
                Disconnect Figma
              </button>
            </form>
          )}
        </div>
      </section>

      <section className="panel" id="preview">
        <div className="panel-head">
          <h2>Live preview app</h2>
          <span className={`badge ${company?.appBaseUrl ? "ok" : ""}`}>
            {company?.appBaseUrl ? "Configured" : "Not configured"}
          </span>
        </div>
        <div className="panel-body stack">
          <p className="muted small" style={{ margin: 0 }}>
            The rebuilt app that Design sync crawls and the{" "}
            <strong>Live app ↗</strong> button opens. Use the URL that
            auto-deploys from the connected repository (not a manually uploaded
            snapshot) so Design always captures the latest code. Config is
            remembered per repository.
          </p>
          {manage ? (
            <form action="/api/workspace/preview" method="post" className="stack" style={{ gap: 8 }}>
              <input type="hidden" name="next" value="/settings" />
              <input
                className="form-input"
                name="appBaseUrl"
                type="url"
                required
                defaultValue={company?.appBaseUrl ?? ""}
                placeholder="https://your-app.example.com"
                aria-label="Live app URL"
              />
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input
                  className="form-input"
                  style={{ maxWidth: 150 }}
                  name="appLoginPath"
                  defaultValue={company?.appLoginPath ?? "/login"}
                  placeholder="/login"
                  aria-label="Login path"
                />
                <select
                  className="form-input"
                  style={{ maxWidth: 220 }}
                  name="device"
                  defaultValue={company?.previewDevice ?? "desktop"}
                  aria-label="Preview device"
                >
                  <option value="desktop">Desktop preview</option>
                  <option value="mobile">Mobile phone frame</option>
                </select>
              </div>
              <input
                className="form-input"
                name="appTestEmail"
                type="email"
                defaultValue={company?.appTestEmail ?? ""}
                placeholder="Demo test account email"
                aria-label="Demo test account email"
              />
              <input
                className="form-input"
                name="appTestPassword"
                type="password"
                autoComplete="off"
                placeholder={
                  company?.appBaseUrl
                    ? "Demo password (leave blank to keep)"
                    : "Demo test account password"
                }
                aria-label="Demo test account password"
              />
              <textarea
                className="form-input"
                style={{ minHeight: 64 }}
                name="roles"
                placeholder={"Role accounts, one per line (leave blank to keep current):\nowner | owner@example.com | password"}
                aria-label="Demo role accounts"
              />
              <div className="row" style={{ gap: 8 }}>
                <button className="btn secondary small" type="submit">
                  Save preview app &amp; reset design
                </button>
              </div>
            </form>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>
              Ask an owner or admin to configure the preview app.
            </p>
          )}
        </div>
      </section>

      <div className="row small muted" style={{ gap: 14, flexWrap: "wrap", marginTop: 18 }}>
        <Link href="/members">Team</Link>
        <Link href="/knowledge">Knowledge</Link>
        <Link href="/settings/security">Security</Link>
        {manage && <Link href="/settings/audit">Audit log</Link>}
        <Link href="/settings/profile">Profile</Link>
        <Link href="/terms">Terms</Link>
      </div>
    </div>
  );
}
