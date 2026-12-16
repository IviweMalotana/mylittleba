/**
 * Jira integration (REST v3).
 *
 * The platform must not rebuild Jira; it reads from and writes transitions
 * back to it. We ship the HTTP client + project / issue readers here; the
 * orchestrator decides when to call them.
 *
 * Auth: Atlassian API tokens (basic auth with the user's email + token).
 * OAuth 3LO is the right production move; token auth lets us land the
 * integration before standing up an Atlassian OAuth app.
 */

import { env, features } from "../env";
import { decryptSecret, encryptSecret } from "../crypto";

export interface JiraConnectionConfig {
  baseUrl: string; // https://acme.atlassian.net
  email: string;
  apiToken: string; // plain text, decrypted at the call site
  authType?: string; // token (default) | oauth
  cloudId?: string | null;
  refreshToken?: string | null;
  tokenExpiresAt?: Date | null;
  companyId?: string | null;
}

export interface JiraProjectSummary {
  key: string;
  name: string;
  projectTypeKey: string;
}

export interface JiraField {
  id: string;
  name: string;
  custom: boolean;
  schema?: { type?: string; items?: string; custom?: string };
}

export interface JiraIssueSummary {
  key: string;
  issueType: string;
  summary: string;
  status: string;
  assignee: string | null;
  priority: string | null;
  sprint: string | null;
  parentKey: string | null;
  updated: string;
}

/**
 * Decrypt the stored API token the way the GitHub token is handled elsewhere.
 * When `AUTH_SECRET` is absent (local dev) the ciphertext is the plain token.
 */
export function openConnection(row: {
  baseUrl: string;
  email: string;
  apiTokenCipher: string;
  authType?: string;
  cloudId?: string | null;
  refreshTokenCipher?: string | null;
  tokenExpiresAt?: Date | null;
  companyId?: string;
}): JiraConnectionConfig {
  const apiToken = row.apiTokenCipher.startsWith("enc:")
    ? decryptSecret(row.apiTokenCipher) ?? row.apiTokenCipher
    : row.apiTokenCipher;
  const refreshToken = row.refreshTokenCipher
    ? decryptSecret(row.refreshTokenCipher) ?? row.refreshTokenCipher
    : null;
  return {
    baseUrl: row.baseUrl.replace(/\/$/, ""),
    email: row.email,
    apiToken,
    authType: row.authType ?? "token",
    cloudId: row.cloudId ?? null,
    refreshToken,
    tokenExpiresAt: row.tokenExpiresAt ?? null,
    companyId: row.companyId ?? null,
  };
}

function apiBase(cfg: JiraConnectionConfig): string {
  if (cfg.authType === "oauth" && cfg.cloudId) {
    return `https://api.atlassian.com/ex/jira/${cfg.cloudId}`;
  }
  return cfg.baseUrl;
}

function headers(cfg: JiraConnectionConfig) {
  const authorization =
    cfg.authType === "oauth"
      ? `Bearer ${cfg.apiToken}`
      : `Basic ${Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64")}`;
  return {
    Authorization: authorization,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

/**
 * OAuth access tokens last an hour. Refresh just before expiry and persist the
 * new pair back onto the company's Jira connection.
 */
async function freshConnection(cfg: JiraConnectionConfig): Promise<JiraConnectionConfig> {
  if (cfg.authType !== "oauth" || !cfg.refreshToken) return cfg;
  const expires = cfg.tokenExpiresAt ? cfg.tokenExpiresAt.getTime() : 0;
  if (expires - Date.now() > 60_000) return cfg;
  if (!features.jiraOAuth) return cfg;

  const res = await fetch("https://auth.atlassian.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      client_id: env.JIRA_CLIENT_ID,
      client_secret: env.JIRA_CLIENT_SECRET,
      refresh_token: cfg.refreshToken,
    }),
  });
  if (!res.ok) {
    throw new Error(`Jira token refresh failed: ${res.status}`);
  }
  const tokens = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  const next = {
    apiToken: tokens.access_token,
    refreshToken: tokens.refresh_token || cfg.refreshToken,
    tokenExpiresAt: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000),
  };
  if (cfg.companyId) {
    const { db } = await import("../db");
    await db.jiraConnection
      .update({
        where: { companyId: cfg.companyId },
        data: {
          apiTokenCipher: encryptSecret(next.apiToken),
          refreshTokenCipher: next.refreshToken ? encryptSecret(next.refreshToken) : null,
          tokenExpiresAt: next.tokenExpiresAt,
        },
      })
      .catch(() => null);
  }
  return { ...cfg, ...next };
}

async function request<T>(
  cfgIn: JiraConnectionConfig,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown
): Promise<T> {
  const cfg = await freshConnection(cfgIn);
  const res = await fetch(`${apiBase(cfg)}${path}`, {
    method,
    headers: headers(cfg),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Jira ${method} ${path} failed: ${res.status} ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

async function get<T>(cfg: JiraConnectionConfig, path: string): Promise<T> {
  return request<T>(cfg, "GET", path);
}

async function post<T>(
  cfg: JiraConnectionConfig,
  path: string,
  body: unknown
): Promise<T> {
  return request<T>(cfg, "POST", path, body);
}

/**
 * Smoke test: do these creds reach Jira and name a real user? Called on
 * "Connect" to prove the token works before we store it.
 */
export async function verifyConnection(cfg: JiraConnectionConfig): Promise<{
  accountId: string;
  displayName: string;
  emailAddress: string;
}> {
  return get(cfg, "/rest/api/3/myself");
}

export async function listProjects(
  cfg: JiraConnectionConfig
): Promise<JiraProjectSummary[]> {
  const page = await get<{ values: JiraProjectSummary[] }>(
    cfg,
    "/rest/api/3/project/search?orderBy=name"
  );
  return page.values ?? [];
}

/** Field metadata, used to find the story-point and acceptance-criteria fields. */
export async function listFields(
  cfg: JiraConnectionConfig
): Promise<JiraField[]> {
  return get<JiraField[]>(cfg, "/rest/api/3/field");
}

/** Project detail, including its issue types. Used when a project has no issues. */
export async function getProjectDetail(
  cfg: JiraConnectionConfig,
  key: string
): Promise<{ key?: string; name?: string; issueTypes?: { name?: string }[] }> {
  return get(cfg, `/rest/api/3/project/${encodeURIComponent(key)}`);
}

/** Issue types and their statuses for a project. */
export async function listProjectStatuses(
  cfg: JiraConnectionConfig,
  key: string
): Promise<Array<{ name?: string; statuses?: { name?: string }[] }>> {
  return get(cfg, `/rest/api/3/project/${encodeURIComponent(key)}/statuses`);
}

/**
 * Pull the issues the BA pipeline is going to care about. The JQL stays
 * generous — we filter further in-app — so a project switch doesn't need
 * another round-trip.
 */
export async function listIssues(
  cfg: JiraConnectionConfig,
  projectKey: string,
  opts: { maxResults?: number } = {}
): Promise<{ raw: unknown; issues: JiraIssueSummary[] }> {
  const jql = encodeURIComponent(`project = ${projectKey} ORDER BY updated DESC`);
  const maxResults = opts.maxResults ?? 100;
  // Atlassian removed GET /rest/api/3/search in 2025; the replacement is
  // /rest/api/3/search/jql and returns the same `issues` array.
  const path = `/rest/api/3/search/jql?jql=${jql}&maxResults=${maxResults}&fields=summary,status,issuetype,assignee,priority,parent,customfield_10020,updated`;
  const raw = await get<{ issues: unknown[] }>(cfg, path);
  const issues = (raw.issues ?? []).map(toIssueSummary);
  return { raw, issues };
}

export async function getIssue(
  cfg: JiraConnectionConfig,
  key: string
): Promise<{ raw: unknown; summary: JiraIssueSummary }> {
  const raw = await get<unknown>(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}`);
  return { raw, summary: toIssueSummary(raw) };
}

export interface JiraTransition {
  id: string;
  name: string;
  to: { id: string; name: string };
}

export async function listTransitions(
  cfg: JiraConnectionConfig,
  key: string
): Promise<JiraTransition[]> {
  const res = await get<{ transitions: JiraTransition[] }>(
    cfg,
    `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`
  );
  return res.transitions ?? [];
}

export async function transitionIssue(
  cfg: JiraConnectionConfig,
  key: string,
  transitionId: string
): Promise<void> {
  await post(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
    transition: { id: transitionId },
  });
}

export async function addIssueComment(
  cfg: JiraConnectionConfig,
  key: string,
  body: string
): Promise<void> {
  await post(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
    body: textToAdf(body),
  });
}

/**
 * Convert plain text to Atlassian Document Format: blank-line-separated
 * paragraphs, with a run of "- " lines rendered as a bullet list. Good enough
 * for the descriptions we generate (BRD narrative, plan steps, devops notes);
 * not a general markdown→ADF converter.
 */
export function textToAdf(text: string): object {
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const content = blocks.map((block) => {
    const lines = block.split("\n").map((l) => l.trim());
    if (lines.every((l) => l.startsWith("- "))) {
      return {
        type: "bulletList",
        content: lines.map((l) => ({
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: l.slice(2) }] },
          ],
        })),
      };
    }
    return { type: "paragraph", content: [{ type: "text", text: block }] };
  });
  return { type: "doc", version: 1, content: content.length > 0 ? content : [{ type: "paragraph", content: [] }] };
}

export interface CreateIssueInput {
  projectKey: string;
  issueType: string; // "Story" | "Task" | "Sub-task" | ...
  summary: string;
  description: string; // plain text; converted to ADF
  /** Epic key (for a top-level story) or parent issue key (required for a Sub-task). */
  parentKey?: string;
}

/**
 * File a new Jira issue. The platform never rewrites existing Jira state —
 * this only creates the tickets MyLittleBA's pipeline files on top of a request
 * (product + delivery tickets); humans and existing Jira automation own
 * everything else about the issue's lifecycle.
 */
export async function createIssue(
  cfg: JiraConnectionConfig,
  input: CreateIssueInput
): Promise<{ key: string; url: string }> {
  const fields: Record<string, unknown> = {
    project: { key: input.projectKey },
    issuetype: { name: input.issueType },
    summary: input.summary,
    description: textToAdf(input.description),
  };
  if (input.parentKey) fields.parent = { key: input.parentKey };

  const res = await post<{ key: string }>(cfg, "/rest/api/3/issue", { fields });
  return { key: res.key, url: `${cfg.baseUrl}/browse/${res.key}` };
}

function toIssueSummary(raw: unknown): JiraIssueSummary {
  const r = raw as {
    key: string;
    fields: {
      summary: string;
      status: { name: string };
      issuetype: { name: string };
      assignee: { displayName: string } | null;
      priority: { name: string } | null;
      parent: { key: string } | null;
      updated: string;
      customfield_10020?: Array<{ name?: string; state?: string }>;
    };
  };
  const sprint =
    r.fields.customfield_10020?.find((s) => s.state === "active")?.name ??
    r.fields.customfield_10020?.[0]?.name ??
    null;
  return {
    key: r.key,
    issueType: r.fields.issuetype?.name ?? "Task",
    summary: r.fields.summary,
    status: r.fields.status?.name ?? "Unknown",
    assignee: r.fields.assignee?.displayName ?? null,
    priority: r.fields.priority?.name ?? null,
    sprint,
    parentKey: r.fields.parent?.key ?? null,
    updated: r.fields.updated,
  };
}
