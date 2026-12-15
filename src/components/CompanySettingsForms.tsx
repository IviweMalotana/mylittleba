"use client";

import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { AGENT_ROLES, type AgentRole } from "@/lib/domain";
import {
  addRepo,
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
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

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

  return (
    <section className="panel" id="repos">
      <div className="panel-head">
        <div>
          <h2>Repositories</h2>
          <p className="muted small">
            Repos the pipeline may read for context. One is the default
            when a request doesn&apos;t pick its own.
          </p>
        </div>
        {repos.length > 0 && (
          <span className="badge">
            {repos.length} repo{repos.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      <div className="panel-body stack">
        {!githubConnected && (
          <p className="muted small">
            GitHub isn&apos;t connected, so MyLittleBA can&apos;t read or push to these
            repos. The list is kept for when you reconnect.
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

        {canManage && (
          <form ref={formRef} action={action} className="stack" style={{ gap: 10 }}>
            <label className="field">
              <span>Add a repository</span>
              <input
                name="repoFullName"
                list="github-repo-suggestions"
                placeholder="acme/webapp"
                required
              />
              <span className="muted small">
                owner/name, or paste the GitHub URL.
              </span>
            </label>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <SubmitButton label="Add repository" pendingLabel="Adding…" />
              <button
                type="button"
                className="btn secondary small"
                onClick={loadSuggestions}
                disabled={loadingSuggestions || !githubConnected}
                title={
                  githubConnected
                    ? "List repositories the connected account can push to"
                    : "Connect GitHub first"
                }
              >
                {loadingSuggestions ? "Loading…" : "Load my GitHub repos"}
              </button>
            </div>
            <datalist id="github-repo-suggestions">
              {suggestions.map((fullName) => (
                <option key={fullName} value={fullName} />
              ))}
            </datalist>
            {suggestionError && <p className="error-text">{suggestionError}</p>}
            {state?.error && <p className="error-text">{state.error}</p>}
            {state?.ok && <p className="ok-text">{state.ok}</p>}
          </form>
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
