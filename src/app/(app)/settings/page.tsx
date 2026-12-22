import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { features } from "@/lib/env";
import { decryptSecret } from "@/lib/crypto";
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

  const outputs = await listWorkspaceOutputs(user.companyId);
  const syncRunning = outputs.some(
    (output) => output.status === "queued" || output.status === "running"
  );
  const activeStep = outputs.find((output) => output.status === "running") ?? null;
  const anyDone = outputs.some((output) => output.isDone || output.everDone);
  const allDone = outputs.every((output) => output.isDone || output.everDone);
  const hasOutputs = outputs.some(
    (output) => output.isDone || output.everDone || output.status === "error"
  );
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
          <h1>Settings</h1>
          <p className="lede">Connect one repository and sync the workspace baseline.</p>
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
                  <form action="/api/workspace/disconnect" method="post">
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
              {manage && !company?.githubDefaultRepo && repoSuggestions.length > 0 && (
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
                      Use repository
                    </button>
                  </div>
                </form>
              )}
              {manage && connected && (
                <>
                <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <form action="/api/workspace/unsync" method="post">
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

      {typeof searchParams?.railway === "string" && (
        <div
          className={searchParams.railway.startsWith("invalid") ? "error" : "notice"}
          style={{ marginBottom: 14 }}
        >
          {searchParams.railway === "saved"
            ? "Railway preview environment settings saved."
            : searchParams.railway.startsWith("invalid")
              ? `Railway preview settings saved, but validation failed: ${searchParams.railway.replace(/^invalid:/, "")}`
              : searchParams.railway}
        </div>
      )}

      <section className="panel" id="railway-preview">
        <div className="panel-head">
          <h2>Railway preview environments</h2>
          <span className={`badge ${company?.railwayProjectId && company?.railwayServiceId ? "ok" : ""}`}>
            {company?.railwayProjectId && company?.railwayServiceId ? "Configured" : "Not configured"}
          </span>
        </div>
        <div className="panel-body stack" style={{ gap: 8 }}>
          <p className="small muted" style={{ margin: 0 }}>
            Connect a Railway project/service linked to this repository. Sync clones the production
            environment into a fresh baseline environment, and each feature request creates a
            feature version from the proposed code.
          </p>
          {manage ? (
            <form action="/api/workspace/railway-preview" method="post" className="stack" style={{ gap: 8 }}>
              <input
                className="form-input"
                name="railwayProjectId"
                defaultValue={company?.railwayProjectId ?? ""}
                placeholder="Railway project ID"
                aria-label="Railway project ID"
              />
              <input
                className="form-input"
                name="railwayServiceId"
                defaultValue={company?.railwayServiceId ?? ""}
                placeholder="Railway service ID for the app"
                aria-label="Railway service ID"
              />
              <input
                className="form-input"
                name="railwayToken"
                type="password"
                autoComplete="off"
                placeholder={
                  company?.railwayTokenCipher
                    ? "Railway API token saved (leave blank to keep)"
                    : "Railway account/project API token"
                }
                aria-label="Railway API token"
              />
              <label className="row" style={{ gap: 8, alignItems: "center" }}>
                <input type="checkbox" name="clearRailway" style={{ width: 16, minHeight: 0 }} />
                <span className="small">Disconnect Railway preview environments</span>
              </label>
              <div>
                <button className="btn secondary small" type="submit">
                  Save Railway settings
                </button>
              </div>
            </form>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>
              {company?.railwayProjectId ? "Configured by an owner/admin." : "Not configured."}
            </p>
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
                  style={{ maxWidth: 160 }}
                  name="appLoginPath"
                  defaultValue={company?.appLoginPath ?? "/login"}
                  placeholder="/login"
                  aria-label="Login path"
                />
                <input
                  className="form-input"
                  style={{ maxWidth: 260 }}
                  name="appTestEmail"
                  type="email"
                  defaultValue={company?.appTestEmail ?? ""}
                  placeholder="Demo test email (optional)"
                  aria-label="Demo test account email"
                />
                <input
                  className="form-input"
                  style={{ maxWidth: 220 }}
                  name="appTestPassword"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    company?.appBaseUrl ? "Demo password (leave blank to keep)" : "Demo password (optional)"
                  }
                  aria-label="Demo test account password"
                />
                <select
                  className="form-input"
                  style={{ maxWidth: 140 }}
                  name="device"
                  defaultValue={company?.previewDevice === "mobile" ? "mobile" : "desktop"}
                  aria-label="Preview device"
                >
                  <option value="desktop">Desktop</option>
                  <option value="mobile">Mobile</option>
                </select>
                <button className="btn secondary small" type="submit">
                  Save
                </button>
              </div>
              <label className="stack" style={{ gap: 4 }}>
                <span className="small">Preview role accounts</span>
                <textarea
                  className="form-input"
                  name="roles"
                  rows={3}
                  defaultValue={(() => {
                    if (!company?.previewRolesCipher) return "";
                    try {
                      const raw = decryptSecret(company.previewRolesCipher);
                      const rows = raw ? (JSON.parse(raw) as Array<{ role?: string; email?: string; password?: string }>) : [];
                      return rows.map((row) => `${row.role ?? ""}|${row.email ?? ""}|${row.password ?? ""}`).join("\n");
                    } catch {
                      return "";
                    }
                  })()}
                  placeholder={"Owner|owner@example.com|password123\nMember|member@example.com|password123"}
                  aria-label="Preview role accounts"
                />
                <span className="small muted">
                  One per line: <span className="mono">role|email|password</span>. Sync design signs in
                  with each account and captures that role&apos;s pages. Leave blank to keep the single
                  demo test account above.
                </span>
              </label>
            </form>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>
              {company?.appBaseUrl ?? "Not configured"}
            </p>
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
              {hasOutputs || syncRunning ? (
                <>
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
                                    ? `${allDone ? "Synced" : "Done"} ${new Date(output.updatedAt).toLocaleString("en-GB", {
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
              ) : (
                <p className="small muted" style={{ margin: 0 }}>
                  Not synced yet.
                </p>
              )}
            </>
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
