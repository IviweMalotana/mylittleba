"use client";

import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { AGENT_ROLES, type AgentRole } from "@/lib/domain";
import {
  addRepo,
  addRepoQuick,
  loadGithubRepoSuggestions,
  removeRepo,
  saveCompanyRuntimeSettings,
  setDefaultRepo,
  type CompanyFormState,
} from "@/app/actions/company";

/**
 * Client-side forms for company onboarding: runtime/browser settings, per-agent
 * model routing, and connected repositories. All mutations are server actions
 * that re-check `can.manageCompany`.
 */

function SubmitButton({
  label,
  pendingLabel,
  className = "btn",
}: {
  label: string;
  pendingLabel: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={className} type="submit" disabled={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}

export interface RuntimeSettingsProps {
  appBaseUrl: string;
  previewUrlTemplate: string;
  appLoginPath: string;
  appTestEmail: string;
  hasTestPassword: boolean;
  requireBrowserVerification: boolean;
  routing: Partial<Record<AgentRole, string>>;
  canManage: boolean;
}

export function CompanyRuntimeForm({
  appBaseUrl,
  previewUrlTemplate,
  appLoginPath,
  appTestEmail,
  hasTestPassword,
  requireBrowserVerification,
  routing,
  canManage,
}: RuntimeSettingsProps) {
  const [state, action] = useFormState<CompanyFormState, FormData>(
    saveCompanyRuntimeSettings,
    undefined
  );

  return (
    <form action={action} className="panel" id="runtime">
      <div className="panel-head">
        <div>
          <h2>App &amp; browser verification</h2>
          <p className="muted small">
            Where your app runs and how MyLittleBA signs in to it for browser
            validation.
          </p>
        </div>
        {state?.ok && <span className="badge ok">Saved</span>}
      </div>
      <div className="panel-body stack">
        {!canManage && (
          <div className="notice">
            Only owners and admins can change these settings. The current values
            are shown below.
          </div>
        )}

        <div className="grid cols-2">
          <label className="field">
            <span>App base URL</span>
            <input
              name="appBaseUrl"
              defaultValue={appBaseUrl}
              placeholder="https://app.acme.com"
              disabled={!canManage}
            />
            <span className="muted small">
              Your running app. MyLittleBA opens it for the UX check and to capture
              what a change should look like.
            </span>
          </label>

          <label className="field">
            <span>Preview URL template</span>
            <input
              name="previewUrlTemplate"
              defaultValue={previewUrlTemplate}
              placeholder="https://app-{branch}.up.railway.app"
              disabled={!canManage}
            />
            <span className="muted small">
              Per-branch deploy URL. Use {"{branch}"}, {"{repo}"} or{" "}
              {"{repoName}"} — acceptance and regression then test the actual
              change. Leave blank to review the diff instead.
            </span>
          </label>
        </div>

        <div className="grid cols-2">
          <label className="field">
            <span>Login path</span>
            <input
              name="appLoginPath"
              defaultValue={appLoginPath}
              placeholder="/login"
              disabled={!canManage}
            />
            <span className="muted small">
              Where the sign-in form lives, relative to the app or preview URL
              (e.g. /login).
            </span>
          </label>

          <label className="field">
            <span>Test account email</span>
            <input
              name="appTestEmail"
              type="email"
              defaultValue={appTestEmail}
              placeholder="qa+MyLittleBA@acme.com"
              autoComplete="off"
              disabled={!canManage}
            />
            <span className="muted small">
              A dedicated account for browser checks. Never use a real person&apos;s
              login.
            </span>
          </label>
        </div>

        <div className="grid cols-2">
          <label className="field">
            <span>
              Test account password{" "}
              {hasTestPassword ? "(saved)" : "(not set)"}
            </span>
            <input
              name="appTestPassword"
              type="password"
              placeholder={hasTestPassword ? "•••••••• (leave blank to keep)" : "Password for the test account"}
              autoComplete="new-password"
              disabled={!canManage}
            />
            <span className="muted small">
              Encrypted at rest with AUTH_SECRET and never shown again. Leave
              blank to keep the current password.
            </span>
          </label>

          <div className="stack" style={{ gap: 10 }}>
            {hasTestPassword && (
              <label className="row" style={{ gap: 10, alignItems: "flex-start" }}>
                <input
                  type="checkbox"
                  name="clearAppTestPassword"
                  style={{ width: 16, minHeight: 0, marginTop: 3 }}
                  disabled={!canManage}
                />
                <span className="small">Clear the saved test password</span>
              </label>
            )}
            <label className="row" style={{ gap: 10, alignItems: "flex-start" }}>
              <input
                type="checkbox"
                name="requireBrowserVerification"
                defaultChecked={requireBrowserVerification}
                style={{ width: 16, minHeight: 0, marginTop: 3 }}
                disabled={!canManage}
              />
              <span className="small">
                Require browser verification — a failed or missing Playwright run is
                flagged on the request. Unchecked, browser validation stays advisory.
              </span>
            </label>
          </div>
        </div>

        <div className="stack" style={{ gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>AI model routing</h3>
            <p className="muted small">
              Optional per-agent override as <span className="mono">deepseek:model</span>.
              Blank uses the deployment default. DeepSeek is the only configured
              provider for now.
            </p>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {AGENT_ROLES.map((role) => (
              <div key={role} className="row" style={{ gap: 12 }}>
                <span className="mono small" style={{ width: 84, flex: "0 0 auto" }}>
                  {role}
                </span>
                <input
                  name={`routing_${role}`}
                  defaultValue={routing[role] ?? ""}
                  placeholder="default (deployment model)"
                  list="model-routing-examples"
                  disabled={!canManage}
                />
              </div>
            ))}
          </div>
          <datalist id="model-routing-examples">
            <option value="deepseek:deepseek-flash" />
          </datalist>
        </div>

        {state?.error && <p className="error-text">{state.error}</p>}
        {state?.warning && <div className="notice">{state.warning}</div>}
        {state?.ok && !state.warning && <p className="ok-text">{state.ok}</p>}

        {canManage && (
          <div>
            <SubmitButton label="Save settings" pendingLabel="Saving…" />
          </div>
        )}
      </div>
    </form>
  );
}

export interface RepoRow {
  id: string;
  fullName: string;
  isDefault: boolean;
}

export function RepoManager({
  repos,
  githubConnected,
  canManage,
}: {
  repos: RepoRow[];
  githubConnected: boolean;
  canManage: boolean;
}) {
  const [state, action] = useFormState<CompanyFormState, FormData>(
    addRepo,
    undefined
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [showBrowser, setShowBrowser] = useState(false);
  const [browserLoaded, setBrowserLoaded] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  async function loadSuggestions() {
    setLoadingSuggestions(true);
    setSuggestionError(null);
    try {
      const result = await loadGithubRepoSuggestions();
      setSuggestions(result.repos);
      if (result.error) setSuggestionError(result.error);
    } catch (err) {
      setSuggestionError((err as Error).message);
    } finally {
      setLoadingSuggestions(false);
    }
  }

  function toggleBrowser() {
    const next = !showBrowser;
    setShowBrowser(next);
    if (next && !browserLoaded) {
      setBrowserLoaded(true);
      void loadSuggestions();
    }
  }

  async function handleRemove(repo: RepoRow) {
    if (!window.confirm(`Remove ${repo.fullName} from this workspace?`)) return;
    setRemoveError(null);
    setRemovingId(repo.id);
    try {
      await removeRepo(repo.id);
    } catch (err) {
      setRemoveError((err as Error).message);
    } finally {
      setRemovingId(null);
    }
  }

  const connected = new Set(repos.map((repo) => repo.fullName.toLowerCase()));
  const query = filter.trim().toLowerCase();
  const available = suggestions.filter(
    (fullName) =>
      !connected.has(fullName.toLowerCase()) &&
      (!query || fullName.toLowerCase().includes(query))
  );

  return (
    <section className="panel" id="repos">
      <div className="panel-head">
        <div>
          <h2>Repositories</h2>
          <p className="muted small">
            Repos the pipeline may read for context. One is the default when a
            request does not pick its own.
          </p>
        </div>
        {repos.length > 0 && (
          <span className="badge">
            {repos.length} connected
          </span>
        )}
      </div>
      <div className="panel-body stack">
        {!githubConnected && (
          <p className="muted small">
            Connect GitHub first to browse your repositories.
          </p>
        )}

        {repos.length === 0 ? (
          <p className="muted small">No repositories connected yet.</p>
        ) : (
          <ul className="knowledge-list">
            {repos.map((repo) => (
              <li key={repo.id}>
                <div className="knowledge-main">
                  <div className="knowledge-title">
                    <span className="mono">{repo.fullName}</span>
                    {repo.isDefault && <span className="badge ok">default</span>}
                  </div>
                </div>
                {canManage && (
                  <div className="row" style={{ gap: 8, flex: "0 0 auto" }}>
                    {!repo.isDefault && (
                      <form action={setDefaultRepo}>
                        <input type="hidden" name="repoId" value={repo.id} />
                        <SubmitButton
                          label="Set default"
                          pendingLabel="Saving…"
                          className="btn secondary small"
                        />
                      </form>
                    )}
                    <button
                      type="button"
                      className="btn danger small"
                      onClick={() => handleRemove(repo)}
                      disabled={removingId === repo.id}
                    >
                      {removingId === repo.id ? "Removing…" : "Remove"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {removeError && <p className="error-text">{removeError}</p>}

        {repos.length > 0 && !repos.some((repo) => repo.isDefault) && githubConnected && (
          <p className="muted small">
            No default repository is set — choose one so requests without an
            explicit repo have a target.
          </p>
        )}

        {canManage && githubConnected && (
          <div className="stack" style={{ gap: 8 }}>
            <div>
              <button
                type="button"
                className="btn secondary small"
                onClick={toggleBrowser}
              >
                {showBrowser ? "Close GitHub repositories" : "Add from GitHub"}
              </button>
            </div>

            {showBrowser && (
              <div
                className="stack"
                style={{
                  gap: 8,
                  padding: 12,
                  border: "1px solid #e6e6e6",
                  background: "#fafafa",
                }}
              >
                <div
                  className="row"
                  style={{ justifyContent: "space-between", alignItems: "baseline" }}
                >
                  <span className="small muted">
                    {loadingSuggestions
                      ? "Loading…"
                      : `${available.length} available`}
                  </span>
                  <button
                    type="button"
                    className="btn secondary small"
                    onClick={loadSuggestions}
                    disabled={loadingSuggestions}
                  >
                    {loadingSuggestions ? "Refreshing…" : "Refresh"}
                  </button>
                </div>

                <input
                  className="form-input"
                  placeholder="Filter repositories…"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  aria-label="Filter repositories"
                />

                {suggestionError && (
                  <p className="error-text">{suggestionError}</p>
                )}

                {loadingSuggestions && suggestions.length === 0 ? (
                  <p className="muted small" style={{ margin: 0 }}>
                    Loading your GitHub repositories…
                  </p>
                ) : available.length === 0 ? (
                  <p className="muted small" style={{ margin: 0 }}>
                    {suggestions.length === 0
                      ? "No repositories returned by GitHub."
                      : "Every matching repository is already connected."}
                  </p>
                ) : (
                  <div
                    style={{
                      maxHeight: 280,
                      overflowY: "auto",
                      border: "1px solid #e6e6e6",
                      background: "#fff",
                    }}
                  >
                    {available.map((fullName) => (
                      <div
                        key={fullName}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          padding: "8px 12px",
                          borderBottom: "1px solid #f0f0f0",
                        }}
                      >
                        <span className="mono small">{fullName}</span>
                        <form action={addRepoQuick}>
                          <input type="hidden" name="repoFullName" value={fullName} />
                          <SubmitButton
                            label="Add"
                            pendingLabel="Adding…"
                            className="btn small"
                          />
                        </form>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {canManage && (
          <details>
            <summary className="small muted" style={{ cursor: "pointer" }}>
              Add by owner/name instead
            </summary>
            <form
              ref={formRef}
              action={action}
              className="stack"
              style={{ gap: 8, marginTop: 8 }}
            >
              <input
                name="repoFullName"
                placeholder="acme/webapp"
                required
                className="form-input"
                aria-label="Repository owner and name"
              />
              <div className="row" style={{ gap: 8 }}>
                <SubmitButton label="Add repository" pendingLabel="Adding…" />
              </div>
              {state?.error && <p className="error-text">{state.error}</p>}
              {state?.ok && <p className="ok-text">{state.ok}</p>}
            </form>
          </details>
        )}

        {!canManage && (
          <p className="muted small">
            Ask an owner or admin to add, remove, or set the default repository.
          </p>
        )}
      </div>
    </section>
  );
}
