import { db } from "./db";
import { decryptSecret } from "./crypto";
import { getCompanyGithubToken } from "./github-token";
import { features } from "./env";
import { aiReady, pickModel, runAgentText } from "./ai/providers";
import { notifyCompany } from "./notifications";
import { validateSystemDiagram } from "./system-diagram-definitions";
import {
  buildBaselineReleaseMarkdown,
  buildBaselineStories,
  buildBaselineStoriesMarkdown,
  buildBaselineTestsMarkdown,
  buildRepoInventory,
  inventorySourcePaths,
  staticRoutesFromPaths,
  type InventoryDesignState,
  type RepoInventory,
} from "./baseline-inventory";

/**
 * Workspace baseline Sync: turn an existing repository into the starting
 * outputs the workspace keeps — code, design, UMLs, user stories, tests,
 * release notes and bugs. One "Sync everything" job runs these in order against
 * one pinned commit; each step updates its progress row so Settings can show
 * live progress. Steps remain individually addressable for compatibility.
 */

export const SYNC_STEPS = [
  {
    kind: "code",
    label: "Sync code",
    blurb: "Snapshot the repository tree, branch and commit.",
    role: "ba" as const,
  },
  {
    kind: "design",
    label: "Sync design",
    blurb: "Learn the screens and build a clickable prototype from the code.",
    role: "ux" as const,
  },
  {
    kind: "uml",
    label: "Sync UMLs",
    blurb: "Draw the diagrams of the whole system from what exists.",
    role: "ba" as const,
  },
  {
    kind: "stories",
    label: "Sync user stories",
    blurb: "Write baseline user stories and acceptance criteria for the product.",
    role: "product" as const,
  },
  {
    kind: "tests",
    label: "Sync tests",
    blurb: "Draft the test plan and critical regression checks.",
    role: "qa" as const,
  },
  {
    kind: "release",
    label: "Sync release notes",
    blurb: "Write starting customer, technical and internal release notes.",
    role: "release" as const,
  },
  {
    kind: "bugs",
    label: "Sync bugs",
    blurb: "Scan deployment, preview, sync and UAT issues across the workspace.",
    role: "qa" as const,
  },
] as const;

export type SyncKind = (typeof SYNC_STEPS)[number]["kind"];
export const SYNC_KINDS = SYNC_STEPS.map((step) => step.kind) as SyncKind[];

export function isSyncKind(value: string): value is SyncKind {
  return (SYNC_KINDS as string[]).includes(value);
}

export function stepMeta(kind: string) {
  return SYNC_STEPS.find((step) => step.kind === kind) ?? SYNC_STEPS[0];
}

export interface SyncOutputView {
  kind: SyncKind;
  label: string;
  blurb: string;
  status: string;
  progress: number;
  summary: string;
  changeLabel: string;
  error: string | null;
  updatedAt: string | null;
  isDone: boolean;
  isRunning: boolean;
  everDone: boolean;
  sourceSha: string;
  finishedAt: string | null;
}

/**
 * Forget every synced output. Called whenever the connected repository changes
 * or GitHub is disconnected, so a new repo must go through Sync again.
 */
const SYNC_JOB_KINDS = [
  "sync_all",
  "sync_code",
  "sync_design",
  "sync_uml",
  "sync_stories",
  "sync_tests",
  "sync_release",
  "sync_bugs",
  "baseline",
  "design_refresh",
];

/** Human activity copy shown while a baseline step is running. */
export const SYNC_ACTIVITY: Record<SyncKind, string> = {
  code: "Reading repository tree and README",
  design: "Syncing design — capturing live screens",
  uml: "Creating UMLs — drawing system diagrams",
  stories: "Writing user stories",
  tests: "Writing tests",
  release: "Writing release notes",
  bugs: "Scanning for bugs",
};

/**
 * Cancel queued/running repo-derived jobs for a workspace and clear every
 * snapshot derived from the previously synced repository: current outputs,
 * output history, per-request feature changes and feature demos. Preview
 * configuration is handled by the callers (switching repos restores the new
 * repo's saved preview; Unsync wipes previews completely).
 */
export async function resetWorkspaceOutputs(companyId: string): Promise<void> {
  try {
    const { cleanupCompanyPreviewEnvironments } = await import("./preview-environments");
    await cleanupCompanyPreviewEnvironments(companyId);
  } catch {
    /* preview cleanup is best effort */
  }
  await db.job
    .updateMany({
      where: {
        companyId,
        kind: { in: SYNC_JOB_KINDS },
        status: { in: ["queued", "running"] },
      },
      data: { status: "error", error: "Cancelled: workspace was unsynced." },
    })
    .catch(() => null);
  await db.workspaceOutputVersion.deleteMany({ where: { companyId } }).catch(() => null);
  await db.baselineDemo.deleteMany({ where: { companyId } }).catch(() => null);
  await db.featureDemo.deleteMany({ where: { companyId } }).catch(() => null);
  await db.featureQaRun.deleteMany({ where: { companyId } }).catch(() => null);
  await db.demoBuild.deleteMany({ where: { companyId } }).catch(() => null);
  await db.featureChange.deleteMany({ where: { companyId } }).catch(() => null);
  await db.workspaceOutput.updateMany({
    where: { companyId },
    data: {
      status: "idle",
      progress: 0,
      summary: "",
      content: "",
      dataJson: "",
      sourceSha: "",
      changeLabel: "",
      error: null,
      model: null,
      startedAt: null,
      finishedAt: null,
    },
  });
  // Live app URL / QA login belong to the previous repository's app; clear
  // them so the next repo never captures screenshots of the wrong app.
  await db.company
    .update({
      where: { id: companyId },
      data: {
        appBaseUrl: null,
        appLoginPath: null,
        appTestEmail: null,
        appTestPasswordCipher: null,
      },
    })
    .catch(() => null);
}

/**
 * True when the workspace still has any repo/design-derived snapshot or live
 * preview configuration, i.e. it must be unsynced before Disconnect GitHub.
 */
export async function isWorkspaceSynced(companyId: string): Promise<boolean> {
  const [activeOutputs, versions, changes, demos, baselineDemos, previews, environments, company] = await Promise.all([
    db.workspaceOutput.count({
      where: {
        companyId,
        OR: [
          { status: { in: ["queued", "running", "done"] } },
          { sourceSha: { not: "" } },
          { content: { not: "" } },
          { dataJson: { not: "" } },
        ],
      },
    }),
    db.workspaceOutputVersion.count({ where: { companyId } }).catch(() => 0),
    db.featureChange.count({ where: { companyId } }).catch(() => 0),
    db.featureDemo.count({ where: { companyId } }).catch(() => 0),
    db.baselineDemo.count({ where: { companyId } }).catch(() => 0),
    db.repoPreview.count({ where: { companyId } }).catch(() => 0),
    db.previewEnvironment
      .count({ where: { companyId, status: { notIn: ["deleted", "expired"] } } })
      .catch(() => 0),
    db.company.findUnique({
      where: { id: companyId },
      select: {
        appBaseUrl: true,
        previewRolesCipher: true,
        previewUrlTemplate: true,
        appTestEmail: true,
        appTestPasswordCipher: true,
      },
    }),
  ]);
  if (activeOutputs > 0 || versions > 0 || changes > 0 || demos > 0 || baselineDemos > 0 || previews > 0 || environments > 0) return true;
  return Boolean(
    company?.appBaseUrl ||
      company?.previewRolesCipher ||
      company?.previewUrlTemplate ||
      company?.appTestEmail ||
      company?.appTestPasswordCipher
  );
}

/**
 * Unsync the workspace completely: cancel repo jobs, delete sync output
 * history, feature change bundles and feature demos, clear live preview config
 * and saved repo previews. User-authored requests/stories are preserved.
 */
export async function unsyncWorkspace(companyId: string): Promise<void> {
  await resetWorkspaceOutputs(companyId);
  await db.repoPreview.deleteMany({ where: { companyId } }).catch(() => null);
  await db.company
    .update({
      where: { id: companyId },
      data: {
        appBaseUrl: null,
        appLoginPath: null,
        appTestEmail: null,
        appTestPasswordCipher: null,
        previewRolesCipher: null,
        previewUrlTemplate: null,
        previewDevice: "desktop",
      },
    })
    .catch(() => null);
}

export async function ensureWorkspaceOutputs(companyId: string): Promise<void> {
  for (const step of SYNC_STEPS) {
    await db.workspaceOutput.upsert({
      where: { companyId_kind: { companyId, kind: step.kind } },
      create: { companyId, kind: step.kind },
      update: {},
    });
  }
}

export async function listWorkspaceOutputs(companyId: string): Promise<SyncOutputView[]> {
  await ensureWorkspaceOutputs(companyId);
  const rows = await db.workspaceOutput.findMany({ where: { companyId } });
  const byKind = new Map(rows.map((row) => [row.kind, row]));
  return SYNC_STEPS.map((step) => {
    const row = byKind.get(step.kind);
    const status = row?.status ?? "idle";
    const isDone = status === "done";
    const isRunning = status === "queued" || status === "running";
    const everDone =
      isDone ||
      (isRunning && Boolean(row?.finishedAt || row?.content || row?.dataJson));
    return {
      kind: step.kind,
      label: step.label,
      blurb: step.blurb,
      status,
      progress: row?.progress ?? 0,
      summary: row?.summary ?? "",
      changeLabel: row?.changeLabel ?? "",
      error: row?.error ?? null,
      updatedAt: row?.finishedAt ? row.finishedAt.toISOString() : null,
      isDone,
      isRunning,
      everDone,
      sourceSha: row?.sourceSha ?? "",
      finishedAt: row?.finishedAt ? row.finishedAt.toISOString() : null,
    };
  });
}

export function overallProgress(outputs: SyncOutputView[]): number {
  const total = outputs.length || 1;
  const done = outputs.filter((output) => output.isDone || output.everDone).length;
  const running = outputs
    .filter((output) => output.isRunning && !output.everDone)
    .reduce((sum, output) => sum + Math.min(100, Math.max(0, output.progress)), 0);
  return Math.min(100, Math.round(((done * 100 + running) / (total * 100)) * 100));
}

export function syncComplete(outputs: SyncOutputView[]): boolean {
  return outputs.length > 0 && outputs.every((output) => output.isDone || output.everDone);
}

/**
 * Requests and agent prompts require a completed Sync when the workspace has a
 * connected repository. Returns a user-facing block message, or null.
 */
export async function syncBlockMessage(companyId: string): Promise<string | null> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { githubConnected: true, githubDefaultRepo: true },
  });
  if (!company?.githubConnected || !company.githubDefaultRepo) {
    return "Connect a GitHub repository in Settings before filing requests.";
  }
  const outputs = await listWorkspaceOutputs(companyId);
  if (syncComplete(outputs)) return null;
  return "Complete Sync in Settings before filing requests.";
}

/**
 * Queue the one baseline action: read the repo at one commit and create/refresh
 * code, design, UMLs, stories, tests, release notes, then scan for bugs last.
 * Queued rows are cleared immediately so the progress UI starts from zero while
 * previous snapshots stay in History.
 */
export async function enqueueWorkspaceSync(
  companyId: string
): Promise<{ error?: string }> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { githubConnected: true, githubDefaultRepo: true, githubAccessToken: true },
  });
  if (!company?.githubConnected || !company.githubDefaultRepo) {
    return { error: "Connect GitHub and choose a repository first." };
  }
  if (!company.githubAccessToken) {
    return {
      error:
        "This workspace has no stored GitHub access token (the seeded demo baseline is pre-built). Reconnect GitHub to refresh the baseline from a real repository.",
    };
  }
  const active = await db.job
    .findFirst({
      where: {
        companyId,
        kind: { in: SYNC_JOB_KINDS },
        status: { in: ["queued", "running"] },
      },
      select: { id: true },
    })
    .catch(() => null);
  if (active) return { error: "A sync is already running." };

  await db.workspaceOutput.updateMany({
    where: { companyId, kind: { in: [...SYNC_KINDS] } },
    data: {
      status: "queued",
      progress: 0,
      summary: "",
      content: "",
      dataJson: "",
      sourceSha: "",
      changeLabel: "",
      error: null,
      model: null,
      startedAt: null,
      finishedAt: null,
    },
  });
  const { enqueueCompanyJob } = await import("./queue");
  await enqueueCompanyJob("sync_all", companyId);
  return {};
}

/** Queue one manual sync step (legacy endpoint). A completed step can be re-run. */
export async function enqueueSyncStep(
  companyId: string,
  kind: SyncKind
): Promise<{ error?: string }> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { githubConnected: true, githubDefaultRepo: true, githubAccessToken: true },
  });
  if (!company?.githubConnected || !company.githubDefaultRepo) {
    return { error: "Connect GitHub and choose a repository first." };
  }
  if (!company.githubAccessToken) {
    return {
      error:
        "This workspace has no stored GitHub access token (the seeded demo baseline is pre-built). Reconnect GitHub to refresh the baseline from a real repository.",
    };
  }
  const outputs = await listWorkspaceOutputs(companyId);
  const index = SYNC_STEPS.findIndex((step) => step.kind === kind);
  if (index < 0) return { error: "Unknown sync step." };
  const current = outputs[index];
  if (current.isRunning) return { error: "This step is already running." };
  const previous = index > 0 ? outputs[index - 1] : null;
  if (previous && !previous.isDone && !previous.everDone) {
    return { error: `Complete “${previous.label}” first.` };
  }
  const anyRunning = outputs.some((output) => output.isRunning);
  if (anyRunning) return { error: "Another sync step is still running." };

  await db.workspaceOutput.update({
    where: { companyId_kind: { companyId, kind } },
    data: { status: "queued", progress: 0, error: null, startedAt: null },
  });
  const { enqueueCompanyJob } = await import("./queue");
  await enqueueCompanyJob(`sync_${kind}` as never, companyId);
  return {};
}

interface RepoSnapshot {
  repo: string;
  description: string;
  language: string;
  branch: string;
  sha: string;
  paths: string[];
  readme: string;
  homepage?: string;
  hasPages?: boolean;
  token?: string;
}

async function githubJson<T>(token: string, path: string): Promise<T | null> {
  try {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "MyLittleBA",
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function readRepoSnapshot(companyId: string): Promise<{
  repo: string;
  snapshot: RepoSnapshot;
}> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { githubAccessToken: true, githubDefaultRepo: true },
  });
  const token = await getCompanyGithubToken(companyId);
  const repo = company?.githubDefaultRepo ?? "";
  const empty: RepoSnapshot = {
    repo,
    description: "",
    language: "",
    branch: "main",
    sha: "",
    paths: [],
    readme: "",
  };
  if (!token || !repo) return { repo, snapshot: empty };

  const meta = await githubJson<{
    default_branch?: string;
    description?: string | null;
    language?: string | null;
    homepage?: string | null;
    has_pages?: boolean;
  }>(token, `/repos/${repo}`);
  const branch = meta?.default_branch ?? "main";
  // Pin the whole sync to one commit: resolve the branch head first, then read
  // the tree and every file at that exact SHA so a push mid-sync cannot mix versions.
  const head = await githubJson<Array<{ sha?: string }>>(
    token,
    `/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=1`
  );
  const sha = head?.[0]?.sha ?? "";
  const ref = sha || branch;
  const tree = await githubJson<{ tree?: Array<{ path?: string; type?: string }> }>(
    token,
    `/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`
  );
  const paths = (tree?.tree ?? [])
    .filter((item) => item.type === "blob" && typeof item.path === "string")
    .map((item) => item.path as string)
    .filter((p) => !/^(node_modules|dist|build|\.next|coverage|vendor)\//.test(p))
    .slice(0, 1200);
  const readmeJson = await githubJson<{ content?: string; encoding?: string }>(
    token,
    `/repos/${repo}/readme?ref=${encodeURIComponent(ref)}`
  );
  let readme = "";
  if (readmeJson?.content) {
    try {
      readme = Buffer.from(readmeJson.content, "base64").toString("utf8").slice(0, 24000);
    } catch {
      readme = "";
    }
  }
  return {
    repo,
    snapshot: {
      repo,
      description: meta?.description ?? "",
      language: meta?.language ?? "",
      branch,
      sha,
      paths,
      readme,
      homepage: meta?.homepage ?? "",
      hasPages: Boolean(meta?.has_pages),
      token,
    },
  };
}

/**
 * Try to discover the deployed app URL for a repository from its GitHub
 * homepage, README links, and latest deployment status. This makes Design Sync
 * work when a repo is newly connected/switched without asking the user to
 * configure the URL manually — if the app is already live somewhere.
 */
async function autoDiscoverPreviewUrl(snapshot: RepoSnapshot): Promise<string> {
  const blocked = [
    "github.com",
    "githubusercontent.com",
    "railway.com",
    "vercel.com",
    "netlify.com",
    "npmjs.com",
    "nextjs.org",
    "reactjs.org",
    "tailwindcss.com",
    "google.com",
    "fonts.googleapis.com",
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "example.com",
    "paystack.co",
    "paystack.com",
    "resend.com",
    "deepgram.com",
    "deepseek.com",
    "openai.com",
    "anthropic.com",
    "openrouter.ai",
    "supabase.co",
    "stripe.com",
    "twilio.com",
    "cloudflare.com",
    "sentry.io",
    "posthog.com",
    "w3.org",
    "schema.org",
    "unpkg.com",
    "jsdelivr.net",
    "gstatic.com",
  ];
  const repoName = snapshot.repo.split("/")[1]?.toLowerCase() ?? "";
  const normalisedRepo = repoName.replace(/[^a-z0-9]/g, "");
  const candidates: string[] = [];
  const add = (raw: string) => {
    const cleaned = raw.trim().replace(/[)\].,;:`'"<>]+$/g, "");
    if (!cleaned) return;
    try {
      const url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      const host = url.hostname.toLowerCase();
      if (!host || blocked.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
        return;
      }
      if (/^(api|docs|status|cdn|assets|static)\./i.test(host)) return;
      if (/\.(png|jpe?g|gif|svg|webp|mp4|pdf|zip|css|js)$/i.test(url.pathname)) return;
      candidates.push(url.origin);
    } catch {
      /* ignore */
    }
  };
  if (snapshot.homepage) add(snapshot.homepage);
  const [owner, rawRepoName] = snapshot.repo.split("/");
  if (snapshot.hasPages && owner && rawRepoName) {
    add(`https://${owner.toLowerCase()}.github.io/${rawRepoName}/`);
  }
  for (const match of snapshot.readme.matchAll(/https?:\/\/[^\s)\]>`'"<]+/g)) {
    add(match[0]);
  }
  if (snapshot.token) {
    const configPaths = snapshot.paths
      .filter((path) =>
        /^(\.env\.example|\.env\.sample|\.env\.local\.example|\.env\.production\.example|package\.json|vercel\.json|railway\.json|netlify\.toml)$/i.test(path)
      )
      .slice(0, 5);
    for (const path of configPaths) {
      const text = await readRepoFile(
        snapshot.token,
        snapshot.repo,
        path,
        snapshot.sha || snapshot.branch
      );
      for (const match of text.matchAll(/https?:\/\/[^\s)\]>`'"<\\]+/g)) {
        add(match[0]);
      }
    }
    const deployments = await githubJson<Array<{ id?: number; sha?: string }>>(
      snapshot.token,
      `/repos/${snapshot.repo}/deployments?per_page=3`
    );
    if (Array.isArray(deployments)) {
      for (const deployment of deployments.slice(0, 2)) {
        if (typeof deployment.id !== "number") continue;
        const statuses = await githubJson<
          Array<{ state?: string; environment_url?: string; target_url?: string }>
        >(snapshot.token, `/repos/${snapshot.repo}/deployments/${deployment.id}/statuses?per_page=3`);
        for (const status of statuses ?? []) {
          if (status.environment_url) add(status.environment_url);
          if (status.target_url) add(status.target_url);
        }
      }
    }
  }
  // The live URL may be defined directly in source/config code (for example a
  // site URL constant or layout metadata). Scan likely source files and only
  // accept a URL that actually serves an HTML app.
  if (candidates.length === 0 && snapshot.token) {
    const codePaths = snapshot.paths
      .filter((path) => /\.(tsx?|jsx?|mjs|cjs|json|ya?ml|toml|html|vue|svelte|py|go|rb|php)$/i.test(path))
      .filter((path) => /(env|config|constant|site|meta|seo|url|domain|brand|layout|app\.json|manifest|settings)/i.test(path))
      .filter((path) => !/(node_modules|\.next|dist|build|lock|test|spec)/i.test(path))
      .slice(0, 24);
    const foundInCode: string[] = [];
    for (const path of codePaths) {
      const text = await readRepoFile(
        snapshot.token,
        snapshot.repo,
        path,
        snapshot.sha || snapshot.branch
      );
      if (!text) continue;
      for (const match of text.matchAll(/https?:\/\/[^\s)\]>`'"<\\]+/g)) {
        const cleaned = match[0].trim().replace(/[)\].,;:`'"<>]+$/g, "");
        try {
          const url = new URL(cleaned);
          if (url.protocol !== "https:" && url.protocol !== "http:") continue;
          const host = url.hostname.toLowerCase();
          if (!host || blocked.some((domain) => host === domain || host.endsWith(`.${domain}`))) continue;
          if (/^(api|docs|status|cdn|assets|static)\./i.test(host)) continue;
          if (/\.(png|jpe?g|gif|svg|webp|mp4|pdf|zip|css|js)$/i.test(url.pathname)) continue;
          if (!foundInCode.includes(url.origin)) foundInCode.push(url.origin);
        } catch {
          /* ignore */
        }
      }
      if (foundInCode.length >= 8) break;
    }
    for (const raw of foundInCode) {
      try {
        const res = await fetch(raw, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(6000),
        });
        const okStatus =
          res.status === 401 || res.status === 403 || (res.status >= 200 && res.status < 400);
        const htmlRedirect = res.status >= 300 && res.status < 400;
        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
        if (okStatus && (htmlRedirect || contentType.includes("text/html"))) {
          add(raw);
          break;
        }
      } catch {
        /* try next candidate */
      }
    }
  }

  // If the repo metadata did not name the live URL, probe common hosts based
  // on the repository name (Railway, Vercel, Render, Netlify). Only accept a
  // guess that actually responds.
  if (candidates.length === 0 && rawRepoName) {
    const slug = rawRepoName.toLowerCase();
    const guesses = [
      `https://${slug}.up.railway.app`,
      `https://${slug}-production.up.railway.app`,
      `https://${slug}.vercel.app`,
      `https://${slug}.onrender.com`,
      `https://${slug}.netlify.app`,
    ];
    for (const guess of guesses) {
      try {
        const res = await fetch(guess, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(6000),
        });
        if (res.status !== 404 && res.status < 500) {
          add(guess);
          break;
        }
      } catch {
        /* try next host */
      }
    }
  }
  const unique = Array.from(new Set(candidates));
  if (unique.length === 0) return "";
  const score = (raw: string) => {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/[^a-z0-9]/g, "");
    let value = 0;
    if (normalisedRepo && (host.includes(normalisedRepo) || host.includes(repoName))) value += 10;
    if (/\.up\.railway\.app$/i.test(url.hostname)) value += 4;
    if (/\.vercel\.app$/i.test(url.hostname)) value += 4;
    if (/\.onrender\.com$/i.test(url.hostname)) value += 3;
    if (url.protocol === "https:") value += 1;
    if (url.pathname === "/" || url.pathname === "") value += 1;
    return value;
  };
  unique.sort((a, b) => score(b) - score(a));
  return unique[0] ?? "";
}

/**
 * If GitHub records deployments for this repo (e.g. Railway's GitHub app),
 * make sure the newest deployment is built from the exact commit being synced.
 * Repos with no deployment integration return null and are not blocked.
 */
async function previewDeploymentState(snapshot: RepoSnapshot): Promise<{
  sha: string;
  state: string;
} | null> {
  if (!snapshot.token) return null;
  const deployments = await githubJson<Array<{ id?: number; sha?: string }>>(
    snapshot.token,
    `/repos/${snapshot.repo}/deployments?per_page=5`
  );
  if (!Array.isArray(deployments) || deployments.length === 0) return null;
  const latest = deployments.find((d) => d && typeof d.sha === "string" && d.sha);
  if (!latest?.sha) return null;
  let state = "";
  if (typeof latest.id === "number") {
    const statuses = await githubJson<Array<{ state?: string }>>(
      snapshot.token,
      `/repos/${snapshot.repo}/deployments/${latest.id}/statuses?per_page=5`
    );
    state = statuses?.[0]?.state ?? "";
  }
  return { sha: latest.sha, state };
}

async function readRepoBinary(
  token: string,
  repo: string,
  path: string,
  ref: string
): Promise<{ buffer: Buffer; contentType: string } | null> {
  try {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(
      `https://api.github.com/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
          "User-Agent": "MyLittleBA",
        },
      }
    );
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > 900_000) return null;
    return {
      buffer,
      contentType: res.headers.get("content-type") || "image/png",
    };
  } catch {
    return null;
  }
}

function htmlToLabel(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Generic screen discovery for non-Next repositories: committed screenshots,
 * HTML templates and server-rendered UI files (Python/Ruby/PHP/HTML strings).
 */
async function deriveGenericScreens(snapshot: RepoSnapshot): Promise<WorkspaceScreen[]> {
  const screens: WorkspaceScreen[] = [];
  const repoTitle = titleCase(snapshot.repo.split("/").pop() || snapshot.repo) || "App";
  const exclude = /(^|\/)(node_modules|vendor|dist|build|\.next|coverage|__pycache__|tests?|__tests__)\//i;

  // 1. Real screenshots committed in the repository.
  const shotPaths = snapshot.paths
    .filter(
      (path) =>
        /\.(png|jpe?g|webp)$/i.test(path) &&
        (/(^|\/)(screens?|screenshots?|captures?|mockups?)\//i.test(path) ||
          /screenshot/i.test(path.split("/").pop() ?? ""))
    )
    .filter((path) => !exclude.test(path))
    .slice(0, 12);
  if (snapshot.token) {
    for (const path of shotPaths) {
      const file = await readRepoBinary(snapshot.token, snapshot.repo, path, snapshot.sha || snapshot.branch);
      if (!file) continue;
      const base = path.split("/").pop()?.replace(/\.[a-z0-9]+$/i, "") ?? "screen";
      const name = titleCase(base) || "Screen";
      const content = buildScreenContent(
        { name, route: null, purpose: `Screenshot committed in the repository (${path}).` },
        snapshot.repo,
        snapshot.description
      );
      screens.push({
        id: `screenshot:${path}`,
        name,
        route: null,
        purpose: `Screenshot committed in the repository (${path}).`,
        states: ["default"],
        confidence: "repository screenshot",
        screenshot: `data:${file.contentType};base64,${file.buffer.toString("base64")}`,
        content,
        fromSource: true,
      });
    }
  }

  // 2. HTML templates/documents.
  const htmlPaths = snapshot.paths
    .filter((path) => /\.(html?|jinja2?|hbs|ejs|erb)$/i.test(path) && !exclude.test(path))
    .slice(0, 20);
  if (snapshot.token) {
    for (const path of htmlPaths) {
      const source = await readRepoFile(snapshot.token, snapshot.repo, path, snapshot.sha || snapshot.branch);
      if (!source.trim()) continue;
      const heading = htmlToLabel(
        source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? ""
      );
      const base = path.split("/").pop()?.replace(/\.[a-z0-9]+$/i, "") ?? "Screen";
      const name = titleCase(base) || "Screen";
      const baseScreen: WorkspaceScreen = {
        id: `file:${path}`,
        name,
        route: null,
        purpose: `Screen from ${path}.`,
        states: ["default", "empty", "error"],
        confidence: "derived from source",
        filePath: path,
        fromSource: true,
      };
      const content = enrichScreenFromSource(baseScreen, source, snapshot.repo, snapshot.description);
      if (heading && heading.length <= 60) content.headline = heading;
      screens.push({
        ...baseScreen,
        name: heading && heading.length <= 40 ? titleCase(heading) : name,
        content,
      });
    }
  }

  // 3. Server-rendered UI source files (FastAPI/Flask/Django/views/landing/etc).
  const uiSourcePaths = snapshot.paths
    .filter(
      (path) =>
        /\.(py|rb|php|cs|go|java|kt)$/i.test(path) &&
        !exclude.test(path) &&
        /(^|\/)(ui|views?|pages?|templates?|landing|web|routes?)(\/|\.)/i.test(path)
    )
    .slice(0, 10);
  if (snapshot.token) {
    const seen = new Set<string>(screens.map((screen) => screen.name.toLowerCase()));
    for (const path of uiSourcePaths) {
      const source = await readRepoFile(snapshot.token, snapshot.repo, path, snapshot.sha || snapshot.branch);
      if (!source.trim() || !/<(html|h1|button|form|div)\b/i.test(source)) continue;
      const headings = [
        ...source.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi),
      ]
        .map((match) => htmlToLabel(match[1]))
        .filter((label) => label.length >= 2 && label.length <= 60 && /[A-Za-z]{2}/.test(label));
      const uniqueHeadings = [...new Set(headings)].slice(0, 10);
      for (const heading of uniqueHeadings) {
        const name = heading.length > 40 ? `${heading.slice(0, 38)}…` : heading;
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const baseScreen: WorkspaceScreen = {
          id: `source:${path}:${name}`,
          name,
          route: null,
          purpose: `View in ${path}.`,
          states: ["default", "empty", "error"],
          confidence: "derived from source",
          filePath: path,
          fromSource: true,
        };
        const content = enrichScreenFromSource(baseScreen, source, snapshot.repo, snapshot.description);
        content.headline = name;
        screens.push({ ...baseScreen, content });
        if (screens.length >= 30) break;
      }
      if (screens.length >= 30) break;
    }
  }

  // 4. HTML/JS files as a last resort.
  if (screens.length === 0) {
    const candidates = snapshot.paths
      .filter(
        (path) =>
          /\.(tsx|jsx|html|vue|svelte|js)$/i.test(path) &&
          !exclude.test(path) &&
          !/(\.test\.|\.spec\.|config)/.test(path)
      )
      .slice(0, 12);
    for (const path of candidates) {
      const name = titleCase(path.split("/").pop() ?? "Screen") || "Screen";
      screens.push({
        id: path,
        name,
        route: null,
        purpose: `Screen from ${path}.`,
        states: ["default"],
        confidence: "derived from source",
        content: buildScreenContent(
          { name, route: null, purpose: `Screen from ${path}.` },
          snapshot.repo,
          snapshot.description
        ),
      });
    }
  }
  void repoTitle;
  return screens;
}

async function readRepoFile(
  token: string,
  repo: string,
  path: string,
  ref: string
): Promise<string> {
  try {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(
      `https://api.github.com/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
          "User-Agent": "MyLittleBA",
        },
      }
    );
    if (!res.ok) return "";
    return (await res.text()).slice(0, 60000);
  } catch {
    return "";
  }
}

const repoInventoryCache = new Map<string, Promise<RepoInventory>>();

async function readDesignStatesForInventory(companyId: string): Promise<InventoryDesignState[]> {
  try {
    const row = await db.workspaceOutput.findUnique({
      where: { companyId_kind: { companyId, kind: "design" } },
      select: { dataJson: true },
    });
    const parsed = JSON.parse(row?.dataJson || "{}") as { states?: unknown };
    if (!Array.isArray(parsed.states)) return [];
    return parsed.states
      .filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) &&
          typeof (item as { route?: unknown }).route === "string" &&
          typeof (item as { name?: unknown }).name === "string"
      )
      .map((item) => ({
        name: String(item.name ?? "Screen"),
        route: String(item.route ?? "/"),
        state: String(item.state ?? "Default"),
        kind: String(item.kind ?? "page"),
        role: typeof item.role === "string" ? item.role : undefined,
        description: typeof item.description === "string" ? item.description : undefined,
      }));
  } catch {
    return [];
  }
}

/**
 * Read the committed tree, every page/API/action source file and the captured
 * design states once per sync, so stories/tests/release/UMLs all describe the
 * complete committed system rather than a handful of files.
 */
async function loadRepoInventory(companyId: string, snapshot: RepoSnapshot): Promise<RepoInventory> {
  const designStates = await readDesignStatesForInventory(companyId);
  const key = `${companyId}|${snapshot.repo}|${snapshot.sha || snapshot.branch}|${designStates.length}|${designStates[0]?.name ?? ""}`;
  const cached = repoInventoryCache.get(key);
  if (cached) return cached;
  const promise = (async () => {
    const sources = new Map<string, string>();
    if (snapshot.token) {
      const sourcePaths = inventorySourcePaths(snapshot.paths);
      const ref = snapshot.sha || snapshot.branch;
      for (let index = 0; index < sourcePaths.length; index += 6) {
        const batch = sourcePaths.slice(index, index + 6);
        await Promise.all(
          batch.map(async (path) => {
            const contents = await readRepoFile(snapshot.token as string, snapshot.repo, path, ref);
            if (contents) sources.set(path, contents);
          })
        );
      }
    }
    return buildRepoInventory({
      repo: snapshot.repo,
      sha: snapshot.sha,
      paths: snapshot.paths,
      sources,
      designStates,
    });
  })();
  repoInventoryCache.set(key, promise);
  promise.catch(() => repoInventoryCache.delete(key));
  return promise;
}

/** Latest commit SHA on the connected repo's default branch, or null. */
export async function currentRepoHeadSha(companyId: string): Promise<string | null> {
  try {
    const { snapshot } = await readRepoSnapshot(companyId);
    return snapshot.sha || null;
  } catch {
    return null;
  }
}

function fileList(paths: string[], re: RegExp, limit = 40): string[] {
  return paths.filter((path) => re.test(path)).slice(0, limit);
}

function titleCase(raw: string): string {
  return raw
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\s+/g, " ")
    .trim();
}

export interface ScreenContent {
  layout: "auth" | "conversation" | "settings" | "form" | "list" | "dashboard" | "article";
  headline: string;
  subheading: string;
  primaryAction: string;
  secondaryAction: string;
  navLabel: string;
  fields: { label: string; placeholder: string }[];
  columns: string[];
  rows: string[][];
  metrics: { label: string; value: string; hint: string }[];
  sections: { title: string; description: string; action: string }[];
  messages: { from: "them" | "me"; text: string }[];
  body?: string[];
  emptyText: string;
  errorText: string;
  successText: string;
}

export interface WorkspaceScreen {
  id: string;
  name: string;
  route: string | null;
  purpose: string;
  states: string[];
  confidence: string;
  filePath?: string;
  content?: ScreenContent;
  screenshot?: string;
  fromSource?: boolean;
}

function layoutForScreen(screen: { name: string; route: string | null }): ScreenContent["layout"] {
  const key = `${screen.name} ${screen.route ?? ""}`.toLowerCase();
  const route = screen.route ?? "";
  if (/(login|sign.?in|sign.?up|register|onboarding|auth|password|forgot|reset|verify|confirm)/.test(key)) return "auth";
  if (/(conversation|chat|inbox|messages|thread)/.test(key)) return "conversation";
  if (/(setting|account|profile|preference|team|member)/.test(key)) return "settings";
  if (/(privacy|terms|legal|policy|refund|download|pricing|about|blog|deleted)/.test(key)) return "article";
  if (/(new|create|edit|add|checkout|claim|bulk|upload|form|request)/.test(key)) return "form";
  if (/(dashboard|home|overview|analytics|report|stats)/.test(key) || route === "/" || route === "/app") return "dashboard";
  if (/(list|orders?|products?|projects?|requests?|claims?|customers?|sessions?|calls?|documents?|coach|playbook|matches?|emails?|offers?|invoices?|items?|history|activity)/.test(key)) return "list";
  return "article";
}

/** Realistic words, labels and sample rows for a screen visual/prototype. */
export function buildScreenContent(
  screen: { name: string; route: string | null; purpose: string },
  repo: string,
  description?: string
): ScreenContent {
  const layout = layoutForScreen(screen);
  const appTitle = titleCase(repo.split("/").pop() || repo || "App") || "App";
  const name = screen.name || "Screen";
  const singular = name.endsWith("s") ? name.slice(0, -1) : name;
  const lower = name.toLowerCase();
  const context =
    description?.trim() ||
    `${name} in ${appTitle} — review, update and act on the records shown here.`;
  const genericFields = [
    { label: `${singular} name`, placeholder: `e.g. ${singular} reference` },
    { label: "Owner", placeholder: "Assign an owner" },
    { label: "Status", placeholder: "Open" },
    { label: "Notes", placeholder: `Add notes about this ${singular.toLowerCase()}…` },
  ];

  if (layout === "auth") {
    return {
      layout,
      headline: name === "Login" || name === "Sign in" ? `Welcome back to ${appTitle}` : `Create your ${appTitle} account`,
      subheading: "Enter your details to continue.",
      primaryAction: name === "Register" || name === "Sign up" ? "Create account" : "Sign in",
      secondaryAction: "Continue with email",
      navLabel: name,
      fields: [
        { label: "Email address", placeholder: "you@example.com" },
        { label: "Password", placeholder: "••••••••" },
      ],
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      emptyText: "No account found for that email address.",
      errorText: "That email and password combination did not work. Try again.",
      successText: "Signed in — opening your workspace.",
    };
  }

  if (layout === "dashboard") {
    return {
      layout,
      headline: name === "Home" ? `Welcome to ${appTitle}` : name,
      subheading: context,
      primaryAction: "New record",
      secondaryAction: "Export report",
      navLabel: name,
      fields: [],
      columns: ["Name", "Status", "Updated"],
      rows: [
        ["Northwind Ltd", "Active", "Today"],
        ["Contoso Group", "In review", "Yesterday"],
        ["Fabrikam Inc", "Pending", "3 days ago"],
        ["Adventure Works", "Active", "5 days ago"],
      ],
      metrics: [
        { label: "Total records", value: "128", hint: "+12 this week" },
        { label: "In progress", value: "24", hint: "8 due today" },
        { label: "Completed", value: "96", hint: "75% completion" },
      ],
      sections: [],
      messages: [],
      emptyText: "Nothing has been recorded yet. Create your first record to get started.",
      errorText: `We could not load ${appTitle}. Check your connection and try again.`,
      successText: "Dashboard refreshed.",
    };
  }

  if (layout === "conversation") {
    return {
      layout,
      headline: name,
      subheading: `Recent conversations in ${appTitle}.`,
      primaryAction: "New message",
      secondaryAction: "Mark all read",
      navLabel: name,
      fields: [],
      columns: ["Conversation", "Preview", "Updated"],
      rows: [
        ["Support thread", "Could you share the reference number?", "2m ago"],
        ["Onboarding", "Thanks — that worked perfectly.", "1h ago"],
        ["Billing question", "I need a copy of the latest invoice.", "Yesterday"],
      ],
      metrics: [],
      sections: [],
      messages: [
        { from: "them", text: "Hi, I need help updating the details on my account." },
        { from: "me", text: "Of course — could you share the reference number?" },
        { from: "them", text: "It is #1042. Thanks for the quick reply." },
      ],
      emptyText: "No messages yet. Start a conversation to see replies here.",
      errorText: "Messages could not be loaded. Try again in a moment.",
      successText: "Message sent.",
    };
  }

  if (layout === "settings") {
    return {
      layout,
      headline: name,
      subheading: `Manage ${lower} in ${appTitle}.`,
      primaryAction: "Save changes",
      secondaryAction: "Discard",
      navLabel: name,
      fields: [
        { label: "Display name", placeholder: appTitle },
        { label: "Email address", placeholder: "you@example.com" },
      ],
      columns: [],
      rows: [],
      metrics: [],
      sections: [
        { title: "Profile details", description: "How your name and contact details appear to your team.", action: "Edit" },
        { title: "Notifications", description: "Email and in-app alerts for activity in this workspace.", action: "On" },
        { title: "Security", description: "Password, two-factor sign-in and active sessions.", action: "Manage" },
      ],
      messages: [],
      emptyText: "No settings have been configured yet.",
      errorText: "We could not save those settings. Check the fields and try again.",
      successText: "Settings saved.",
    };
  }

  if (layout === "form") {
    return {
      layout,
      headline: name.startsWith("New") || name.startsWith("Create") ? name : `${name} details`,
      subheading: `Fill in the details below. Fields marked required must be completed before saving.`,
      primaryAction: "Save",
      secondaryAction: "Cancel",
      navLabel: name,
      fields: genericFields,
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      emptyText: "Add the required details to continue.",
      errorText: "Some required fields are missing or invalid. Review the highlighted fields.",
      successText: `${singular} saved successfully.`,
    };
  }

  if (layout === "article") {
    return {
      layout,
      headline: name,
      subheading: description?.trim() || `${name} — information and guidance from ${appTitle}.`,
      primaryAction: "Get started",
      secondaryAction: "Learn more",
      navLabel: name,
      fields: [],
      columns: [],
      rows: [],
      metrics: [],
      sections: [],
      messages: [],
      body: [],
      emptyText: "Nothing has been published here yet.",
      errorText: `We could not load ${name}. Try again in a moment.`,
      successText: "Done.",
    };
  }

  // list
  return {
    layout,
    headline: name,
    subheading: `Browse and manage ${lower} in ${appTitle}.`,
    primaryAction: `New ${singular.toLowerCase()}`,
    secondaryAction: "Filter",
    navLabel: name,
    fields: [],
    columns: ["Name", "Status", "Updated"],
    rows: [
      [`${singular} #1042`, "Active", "Today"],
      [`${singular} #1041`, "In review", "Yesterday"],
      [`${singular} #1040`, "Pending", "3 days ago"],
      [`${singular} #1039`, "Completed", "Last week"],
    ],
    metrics: [],
    sections: [],
    messages: [],
    emptyText: `No ${lower} yet. Create the first one to get started.`,
    errorText: `We could not load ${lower}. Try again in a moment.`,
    successText: `${singular} updated.`,
  };
}

function jsxText(raw: string): string {
  return raw
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueStrings(values: string[], max = 20): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.replace(/\s+/g, " ").trim();
    if (!value || value.length < 2 || value.length > 90) continue;
    if (out.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Replace the placeholder words on a screen visual with real labels, headings,
 * buttons and field hints found in the repository's page source.
 */
export function enrichScreenFromSource(
  screen: WorkspaceScreen,
  source: string,
  repo: string,
  description?: string
): ScreenContent {
  const base = buildScreenContent(screen, repo, description);
  const src = source.trim();
  if (!src) return base;

  const headings = uniqueStrings(
    [...src.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => jsxText(m[1]))
  );
  const buttons = uniqueStrings(
    [
      ...[...src.matchAll(/<(?:button|Button)\b[^>]*>([\s\S]*?)<\/(?:button|Button)>/gi)].map((m) =>
        jsxText(m[1])
      ),
      ...[...src.matchAll(/>\s*([A-Z][A-Za-z0-9 &/+-]{2,32})\s*<\/Button>/g)].map((m) => m[1]),
    ],
    12
  );
  const placeholders = uniqueStrings(
    [...src.matchAll(/placeholder=(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/gi)].map(
      (m) => m[1] ?? m[2] ?? m[3] ?? ""
    ),
    10
  );
  const labels = uniqueStrings(
    [...src.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)].map((m) => jsxText(m[1])),
    10
  );
  const tableHeaders = uniqueStrings(
    [...src.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => jsxText(m[1])),
    6
  );
  const metaTitle =
    src.match(/export\s+const\s+metadata[\s\S]{0,400}?title:\s*["'`]([^"'`]{2,70})["'`]/)?.[1] ??
    src.match(/<title>([^<]{2,70})<\/title>/)?.[1] ??
    "";
  const ariaLabels = uniqueStrings(
    [...src.matchAll(/aria-label=(?:"([^"]+)"|'([^']+)')/gi)].map((m) => m[1] ?? m[2] ?? ""),
    8
  );
  const visibleTexts = uniqueStrings(
    [...src.matchAll(/>([^<>{}]{4,140})</g)]
      .map((m) => m[1].replace(/\s+/g, " ").trim())
      .filter(
        (value) =>
          /[A-Za-z]{3}/.test(value) &&
          !/[;={}]/.test(value) &&
          !/^(className|aria-|data-|flex|grid|text-|btn|px-|py-|mx-|my-|w-|h-|bg-)/.test(value)
      ),
    30
  );
  const quotedLabels = uniqueStrings(
    [...src.matchAll(/["'`]([A-Z][A-Za-z0-9 &/,-]{2,28})["'`]/g)]
      .map((m) => m[1].trim())
      .filter((value) => !/^(GET|POST|PUT|PATCH|DELETE|React|Next|Error)$/.test(value)),
    20
  );

  const content: ScreenContent = { ...base };

  const headline = headings[0] || metaTitle.trim();
  if (headline && !/^dynamic id$/i.test(headline)) content.headline = headline;

  const cleanHeadlineKey = content.headline.toLowerCase();
  const actionWords = new Set(
    [...buttons, ...labels, ...placeholders, ...ariaLabels].map((item) => item.toLowerCase())
  );
  const sub = visibleTexts.find((value) => {
    const lower = value.toLowerCase();
    return (
      lower !== cleanHeadlineKey &&
      !actionWords.has(lower) &&
      !/^(sign in|log in|loading|submit|save|cancel|close|menu|search)$/.test(lower) &&
      value.split(" ").length >= 2 &&
      value.length >= 10 &&
      !/^[a-z-]+$/.test(value)
    );
  });
  if (sub) content.subheading = sub.slice(0, 150);

  if (buttons.length > 0) {
    content.primaryAction = buttons[0];
    if (buttons[1]) content.secondaryAction = buttons[1];
  } else if (headings.length > 0 && /new|create|add/i.test(headings[0])) {
    content.primaryAction = headings[0];
  }

  if (placeholders.length > 0) {
    content.fields = placeholders.slice(0, 6).map((placeholder, index) => ({
      label:
        labels[index] ??
        ariaLabels[index] ??
        placeholder
          .replace(/^e\.g\.\s*/i, "")
          .replace(/\.\.\.$/, "")
          .slice(0, 28) ??
        "Field",
      placeholder,
    }));
  } else if (labels.length > 0) {
    content.fields = labels.slice(0, 6).map((label) => ({
      label,
      placeholder: `Enter ${label.toLowerCase()}`,
    }));
  }

  if (tableHeaders.length >= 2) {
    content.columns = tableHeaders.slice(0, 4);
  } else if (
    content.layout === "list" &&
    quotedLabels.length >= 2 &&
    quotedLabels.some((value) => /name|email|status|date|id|type|title|role/i.test(value))
  ) {
    content.columns = quotedLabels.slice(0, 3);
  }

  if (content.layout === "settings" && headings.length > 1) {
    content.sections = headings.slice(1, 4).map((title, index) => ({
      title,
      description:
        visibleTexts.find((text) => text.toLowerCase() !== title.toLowerCase())?.slice(0, 90) ??
        "Manage this setting for the workspace.",
      action: buttons[index] || buttons[0] || "Open",
    }));
  } else if (
    content.layout === "settings" &&
    labels.length >= 2 &&
    headings.length === 0 &&
    placeholders.length === 0
  ) {
    content.sections = labels.slice(0, 3).map((title) => ({
      title,
      description: "Update this setting for the workspace.",
      action: buttons[0] || "Edit",
    }));
  }

  if (visibleTexts.length > 0) {
    const success = visibleTexts.find((value) => /saved|success|created|updated|sent/i.test(value));
    if (success) content.successText = success.slice(0, 100);
    content.body = visibleTexts
      .filter(
        (value) =>
          value.toLowerCase() !== content.headline.toLowerCase() &&
          value.toLowerCase() !== content.subheading.toLowerCase() &&
          !actionWords.has(value.toLowerCase())
      )
      .slice(0, 6);
  }

  // No table in the source and no list intent: render as a readable article
  // instead of inventing rows.
  const listIntent = /(list|orders?|products?|projects?|requests?|claims?|customers?|sessions?|calls?|documents?|coach|playbook|matches?|emails?|offers?|invoices?|items?|history|activity)/i.test(
    `${screen.name} ${screen.route ?? ""}`
  );
  if (
    content.layout === "list" &&
    tableHeaders.length < 2 &&
    !/<table\b/i.test(src) &&
    !listIntent
  ) {
    content.layout = "article";
    content.columns = [];
    content.rows = [];
    content.fields = [];
  }

  return content;
}

/** Derive a screen catalogue from the repository's route/page files. */
export function deriveScreens(
  paths: string[],
  context?: { repo?: string; description?: string }
): WorkspaceScreen[] {
  const excluded =
    /(^|\/)(api|components?|ui|hooks?|lib|utils?|tests?|__tests__|__mocks__|node_modules|public|styles?)\//i;
  const pageFiles = paths.filter((path) => {
    const lower = path.toLowerCase();
    if (!/\.(tsx|jsx|ts|js|vue|svelte|html)$/.test(lower)) return false;
    if (/(\.test\.|\.spec\.|\.stories\.)/.test(lower)) return false;
    if (excluded.test(lower)) return false;
    if (/(^|\/)(app|pages|views|screens|routes)\//.test(lower)) {
      return /(\/page|\/index|screen|view|route)\.(tsx|jsx|ts|js|vue|svelte|html)$/.test(lower) ||
        /(^|\/)(pages|views|screens)\//.test(lower);
    }
    return false;
  });

  const screens: WorkspaceScreen[] = [];
  const seenRoutes = new Set<string>();

  for (const path of pageFiles) {
    const normalized = path.replace(/^\.?\//, "");
    // Support monorepos where the app lives under e.g. BDP.Storefront/src/app.
    const appIndex = normalized.search(/\/(app|pages|views|screens|routes)\//);
    const relative =
      appIndex >= 0
        ? normalized.slice(appIndex + 1).replace(/^(app|pages|views|screens|routes)\//, "")
        : normalized.replace(/^src\//, "").replace(/^(app|pages|views|screens|routes)\//, "");
    let route = relative
      .replace(/\/(page|index)\.(tsx|jsx|ts|js|vue|svelte|html)$/i, "")
      .replace(/\.(tsx|jsx|ts|js|vue|svelte|html)$/i, "")
      .split("/")
      .filter((segment) => !/^\(.+\)$/.test(segment) && !/^@/.test(segment))
      .join("/");
    route = `/${route.replace(/^\/+/, "")}`.replace(/\/+/g, "/");
    if (route.length > 1) route = route.replace(/\/$/, "");
    if (route === "/page") route = "/";
    if (seenRoutes.has(route)) continue;
    seenRoutes.add(route);

    const segments = normalized.split("/");
    const last = segments[segments.length - 1];
    const parent =
      /^(page|index)\./.test(last) ? segments[segments.length - 2] : last;
    let rawName = parent || "Home";
    if (/^\[.+\]$/.test(rawName)) {
      // Dynamic detail route: use the nearest static parent + "detail".
      const prior = segments
        .slice(0, /^(page|index)\./.test(last) ? -2 : -1)
        .reverse()
        .find((segment) => segment && !/^\(.+\)$/.test(segment) && !/^\[.+\]$/.test(segment));
      rawName = prior ? `${prior} detail` : rawName.replace(/\[|\]/g, "");
    }
    const name = titleCase(rawName) || "Home";

    screens.push({
      id: route,
      name,
      route,
      purpose: `Screen from ${normalized}.`,
      states: ["default", "loading", "empty", "error"],
      confidence: "derived from code",
      filePath: normalized,
    });
    if (screens.length >= 80) break;
  }

  if (screens.length === 0) {
    // Generic codebase: fall back to top-level files as rough screens.
    const candidates = paths
      .filter((path) => /\.(tsx|jsx|html|vue)$/.test(path) && !/(\.test\.|\.spec\.|config)/.test(path))
      .slice(0, 12);
    for (const path of candidates) {
      const name = titleCase(path.split("/").pop() ?? "Screen");
      screens.push({
        id: path,
        name,
        route: null,
        purpose: `Screen from ${path}.`,
        states: ["default"],
        confidence: "derived from code",
      });
    }
  }
  const repo = context?.repo ?? "App";
  return screens.map((screen) => ({
    ...screen,
    content: buildScreenContent(screen, repo, context?.description),
  }));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function panelBodyFor(screen: WorkspaceScreen, content: ScreenContent): string {
  const rows = content.rows ?? [];
  const fields = content.fields ?? [];
  const metrics = content.metrics ?? [];
  const sections = content.sections ?? [];
  const messages = content.messages ?? [];

  const statusBadge = (value: string) =>
    `<span class="pill ${/active|completed|resolved/i.test(value) ? "ok" : /review|pending|open/i.test(value) ? "warn" : ""}">${escapeHtml(value)}</span>`;

  if (content.layout === "auth") {
    return `
      <div class="auth-wrap">
        <div class="auth-card">
          <p class="eyebrow">${escapeHtml(titleCase(screen.name))}</p>
          <h2>${escapeHtml(content.headline)}</h2>
          <p class="muted">${escapeHtml(content.subheading)}</p>
          ${fields.map((field) => `<div class="field"><label>${escapeHtml(field.label)}</label><input placeholder="${escapeHtml(field.placeholder)}" /></div>`).join("")}
          <div class="row">
            <button class="primary" type="button" onclick="setState('success')">${escapeHtml(content.primaryAction)}</button>
            <button class="ghost" type="button" onclick="setState('error')">Need help?</button>
          </div>
          <div class="state" id="state">${escapeHtml(content.subheading)}</div>
        </div>
      </div>`;
  }

  const metricsHtml = metrics.length
    ? `<div class="metrics">${metrics.map((metric) => `<div class="card"><span class="muted small">${escapeHtml(metric.label)}</span><strong>${escapeHtml(metric.value)}</strong><span class="muted small">${escapeHtml(metric.hint)}</span></div>`).join("")}</div>`
    : "";

  const fieldsHtml = fields.length
    ? `<div class="form-grid">${fields.map((field) => `<div class="field"><label>${escapeHtml(field.label)}</label><input placeholder="${escapeHtml(field.placeholder)}" /></div>`).join("")}</div>`
    : "";

  const sectionsHtml = sections.length
    ? `<div class="settings-list">${sections.map((section) => `<div class="card setting-row"><div><strong>${escapeHtml(section.title)}</strong><p class="muted small">${escapeHtml(section.description)}</p></div><button class="ghost small" type="button" onclick="setState('success')">${escapeHtml(section.action)}</button></div>`).join("")}</div>`
    : "";

  const tableHtml =
    content.layout === "list" || content.layout === "dashboard"
      ? `<div class="table-card">
          <div class="table-bar">
            <input placeholder="Search ${escapeHtml(screen.name.toLowerCase())}…" />
            <button class="ghost small" type="button" onclick="setState('loading')">Filter</button>
          </div>
          <div class="table-head">${content.columns.map((col) => `<span>${escapeHtml(col)}</span>`).join("")}</div>
          ${rows
            .map(
              (row) =>
                `<div class="table-row">${row
                  .map((cell, cellIndex) =>
                    cellIndex === 1
                      ? `<span>${statusBadge(cell)}</span>`
                      : `<span>${escapeHtml(cell)}</span>`
                  )
                  .join("")}<button class="link" type="button" onclick="setState('success')">Open</button></div>`
            )
            .join("")}
        </div>`
      : "";

  const messagesHtml = messages.length
    ? `<div class="chat">
        ${messages
          .map(
            (message) =>
              `<div class="bubble ${message.from === "me" ? "me" : ""}">${escapeHtml(message.text)}</div>`
          )
          .join("")}
        <div class="table-bar"><input placeholder="Write a reply…" /><button class="primary small" type="button" onclick="setState('success')">Send</button></div>
      </div>`
    : "";

  const bodyHtml =
    content.layout === "article" && (content.body ?? []).length > 0
      ? `<div class="article-body">${(content.body ?? [])
          .slice(0, 6)
          .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
          .join("")}</div>`
      : "";

  const genericCards =
    !metricsHtml && !fieldsHtml && !sectionsHtml && !tableHtml && !messagesHtml && !bodyHtml
      ? `<div class="grid"><div class="card"><h3>Main content</h3><p class="muted">${escapeHtml(screen.purpose)}</p></div></div>`
      : "";

  const showFields = fieldsHtml && content.layout === "form";
  const hasOwnState = true;

  return `
    <div class="screen-head">
      <div>
        <p class="eyebrow">${escapeHtml(screen.route ?? "screen")}</p>
        <h2>${escapeHtml(content.headline)}</h2>
        <p class="muted">${escapeHtml(content.subheading)}</p>
      </div>
      <div class="row" style="margin:0">
        <button class="primary" type="button" onclick="setState('success')">${escapeHtml(content.primaryAction)}</button>
        <button class="ghost" type="button" onclick="setState('empty')">${escapeHtml(content.secondaryAction)}</button>
      </div>
    </div>
    <div class="state" id="state">${escapeHtml(hasOwnState ? content.subheading : "")}</div>
    ${metricsHtml}
    ${showFields ? fieldsHtml : ""}
    ${tableHtml}
    ${messagesHtml}
    ${sectionsHtml}
    ${bodyHtml}
    ${content.layout === "settings" && fields.length ? `<div class="card" style="margin-top:10px"><h3>Profile details</h3>${fieldsHtml}</div>` : ""}
    ${genericCards}
    <div class="state-controls">
      <button class="link" type="button" onclick="setState('empty')">Preview empty state</button>
      <span>·</span>
      <button class="link" type="button" onclick="setState('error')">Preview error state</button>
      <span>·</span>
      <button class="link" type="button" onclick="setState('ready')">Reset</button>
    </div>`;
}

/** Deterministic clickable prototype of the app with every detected screen. */
export function buildWorkspacePrototype(
  title: string,
  description: string,
  screens: WorkspaceScreen[]
): string {
  const fallbackScreen: WorkspaceScreen = {
    id: "/",
    name: "Home",
    route: "/",
    purpose: description || title,
    states: ["default"],
    confidence: "derived from code",
  };
  const base = screens.length ? screens.slice(0, 40) : [fallbackScreen];
  const items = base.map((screen) => ({
    ...screen,
    content:
      screen.content ??
      buildScreenContent(
        { name: screen.name, route: screen.route, purpose: screen.purpose },
        title,
        description
      ),
  }));
  const nav = items
    .map(
      (screen, index) =>
        `<button class="tab${index === 0 ? " active" : ""}" data-screen="${index}">${escapeHtml(screen.name)}</button>`
    )
    .join("");
  const panels = items
    .map((screen, index) => {
      const content = screen.content as ScreenContent;
      return `
    <section class="panel${index === 0 ? " active" : ""}" data-panel="${index}" data-empty="${escapeHtml(content.emptyText)}" data-error="${escapeHtml(content.errorText)}" data-success="${escapeHtml(content.successText)}" data-ready="${escapeHtml(content.subheading)}">
      ${panelBodyFor(screen, content)}
    </section>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} — clickable prototype</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13.5px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; color: #151514; background: #f7f5f0; }
  header { padding: 14px 22px; background: #fff; border-bottom: 1px solid #e6e4dd; display: flex; gap: 12px; align-items: baseline; }
  header h1 { font-size: 17px; margin: 0; font-weight: 550; letter-spacing: -.02em; }
  .tag { font-size: 10px; text-transform: uppercase; letter-spacing: .12em; color: #777; border: 1px solid #ddd; padding: 2px 6px; }
  .layout { display: flex; min-height: calc(100vh - 52px); }
  nav { width: 200px; flex: 0 0 200px; background: #fff; border-right: 1px solid #e6e4dd; padding: 10px 8px; overflow-y: auto; max-height: calc(100vh - 52px); }
  .tab { display: block; width: 100%; text-align: left; border: 0; background: none; padding: 8px 10px; font: inherit; font-size: 12.5px; color: #555; cursor: pointer; border-radius: 6px; }
  .tab:hover { background: #f3f1eb; color: #111; }
  .tab.active { background: #151514; color: #fff; }
  main { flex: 1; padding: 22px 26px 40px; max-width: 900px; min-width: 0; }
  .panel { display: none; }
  .panel.active { display: block; }
  .screen-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
  .eyebrow { margin: 0; font-size: 10px; text-transform: uppercase; letter-spacing: .14em; color: #888; }
  h2 { font-size: 24px; font-weight: 500; letter-spacing: -.04em; margin: 5px 0 4px; }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .12em; color: #777; margin: 0 0 6px; }
  .muted { color: #666; }
  .small { font-size: 11.5px; }
  .field { display: grid; gap: 5px; }
  label { font-size: 10.5px; color: #555; text-transform: uppercase; letter-spacing: .08em; }
  input { padding: 9px 11px; border: 1px solid #d9d6ce; border-radius: 6px; font: inherit; font-size: 12.5px; width: 100%; background: #fff; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0; align-items: center; }
  button.primary, button.ghost { font: inherit; font-size: 12.5px; padding: 8px 13px; border-radius: 999px; border: 1px solid #151514; background: #151514; color: #fff; cursor: pointer; }
  button.ghost { background: #fff; color: #151514; }
  button.small { padding: 5px 10px; font-size: 11.5px; }
  button.link { border: 0; background: none; color: #444; font: inherit; font-size: 11.5px; text-decoration: underline; cursor: pointer; padding: 0; }
  .state { border: 1px dashed #c9c6bd; border-radius: 8px; padding: 10px 12px; color: #444; background: #fff; margin: 12px 0; font-size: 12.5px; }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 14px 0; }
  .metrics .card { display: flex; flex-direction: column; gap: 3px; }
  .metrics strong { font-size: 22px; font-weight: 550; letter-spacing: -.03em; }
  .card { background: #fff; border: 1px solid #e6e4dd; border-radius: 8px; padding: 12px; }
  .card p { margin: 0; font-size: 12px; }
  .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 12px 0; }
  .table-card { background: #fff; border: 1px solid #e6e4dd; border-radius: 8px; overflow: hidden; margin: 12px 0; }
  .table-bar { display: flex; gap: 8px; padding: 10px; border-bottom: 1px solid #eeece5; align-items: center; }
  .table-head, .table-row { display: grid; grid-template-columns: 1.6fr 1fr 1fr auto; gap: 10px; padding: 9px 12px; align-items: center; font-size: 12.5px; }
  .table-head { font-size: 10.5px; text-transform: uppercase; letter-spacing: .1em; color: #888; background: #faf9f6; }
  .table-row { border-top: 1px solid #f0eee7; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid #ddd; font-size: 11px; color: #555; }
  .pill.ok { background: #eef5ee; border-color: #cfe0cf; color: #2e5b2e; }
  .pill.warn { background: #fbf5e8; border-color: #eadcbb; color: #7a5b16; }
  .settings-list { display: grid; gap: 8px; margin: 12px 0; }
  .setting-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .chat { background: #fff; border: 1px solid #e6e4dd; border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
  .bubble { align-self: flex-start; max-width: 78%; background: #f0eee7; padding: 8px 11px; border-radius: 10px; font-size: 12.5px; }
  .bubble.me { align-self: flex-end; background: #151514; color: #fff; }
  .auth-wrap { display: grid; place-items: center; min-height: 460px; }
  .auth-card { width: min(380px, 100%); background: #fff; border: 1px solid #e6e4dd; border-radius: 10px; padding: 22px; display: grid; gap: 8px; }
  .auth-card .field { margin-top: 6px; }
  .state-controls { display: flex; gap: 7px; align-items: center; margin-top: 14px; color: #aaa; font-size: 11px; }
  .article-body { display: grid; gap: 10px; color: #3d3c38; font-size: 13px; line-height: 1.6; max-width: 640px; margin-top: 12px; }
  .article-body p { margin: 0; }
</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <span class="tag">clickable prototype</span>
  </header>
  <div class="layout">
    <nav aria-label="Screens">${nav}</nav>
    <main>${panels}</main>
  </div>
<script>
  var tabs = document.querySelectorAll('.tab');
  var panels = document.querySelectorAll('.panel');
  function activePanel() { return document.querySelector('.panel.active'); }
  function selectScreen(index) {
    var tab = tabs[index];
    if (!tab) return;
    tabs.forEach(function (t) { t.classList.remove('active'); });
    panels.forEach(function (p) { p.classList.remove('active'); });
    tab.classList.add('active');
    var panel = document.querySelector('[data-panel="' + tab.dataset.screen + '"]');
    if (panel) panel.classList.add('active');
    if (tab.scrollIntoView) tab.scrollIntoView({ block: 'nearest' });
    setState('reset');
  }
  tabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () { selectScreen(index); });
  });
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (data && data.type === 'mlba-screen' && typeof data.index === 'number') {
      selectScreen(data.index);
    }
  });
  function setState(kind) {
    var panel = activePanel();
    if (!panel) return;
    var el = panel.querySelector('#state');
    if (!el) return;
    if (kind === 'loading') el.textContent = 'Loading…';
    else if (kind === 'empty') el.textContent = panel.dataset.empty || 'Nothing here yet.';
    else if (kind === 'error') el.textContent = panel.dataset.error || 'Something went wrong. Try again.';
    else if (kind === 'success') el.textContent = panel.dataset.success || 'Done.';
    else if (kind === 'reset') el.textContent = panel.dataset.ready || 'Ready.';
    else el.textContent = panel.dataset.ready || 'Ready.';
  }
</script>
</body>
</html>`;
}

export interface SystemDiagram {
  kind: string;
  label: string;
  source: string;
  notes: string;
}

function mermaidSafe(value: string, max = 46): string {
  const clean = value
    .replace(/[\r\n]+/g, " ")
    .replace(/["`<>{}[\]|#;]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? clean.slice(0, max - 1) : clean;
}

/** Deterministic UML suite describing the entire repository. */
export function buildSystemDiagrams(snapshot: RepoSnapshot): SystemDiagram[] {
  const safeRepo = mermaidSafe(snapshot.repo.split("/").pop() || snapshot.repo);
  const screens = deriveScreens(snapshot.paths).slice(0, 10);
  const pageFiles = fileList(snapshot.paths, /(app|pages|views|screens)\//i, 30);
  const components = fileList(snapshot.paths, /(components?|ui)\//i, 12);
  const apis = fileList(snapshot.paths, /(api|controllers?|handlers?|routes?)\//i, 10);
  const modules = fileList(snapshot.paths, /(lib|services?|server|domain|modules?)\//i, 10);
  const dataFiles = fileList(snapshot.paths, /(prisma|schema|models?|entities|migrations|db)\//i, 10);
  const tests = fileList(snapshot.paths, /(test|spec)\.(ts|tsx|js|jsx)$/i, 8);
  const languages = snapshot.language || "code";
  const entities = (dataFiles.length ? dataFiles : ["AppRecord"])
    .map((path) => titleCase(path.split("/").pop() ?? "Record").replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean)
    .filter((value, index, arr) => arr.indexOf(value) === index)
    .slice(0, 8);
  const componentNames = components
    .map((path) => titleCase(path.split("/").pop() ?? "Component").replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean)
    .filter((value, index, arr) => arr.indexOf(value) === index)
    .slice(0, 8);
  const screenNames = screens.length
    ? screens.map((screen) => screen.name)
    : ["Home", "Details"];
  const apiNames = apis.length
    ? apis.map((path) => titleCase(path.split("/").slice(-2, -1)[0] ?? "service").replace(/[^A-Za-z0-9]/g, ""))
    : ["ApplicationApi"];

  const context = [
    "flowchart LR",
    "  U[User] --> APP[" + safeRepo + " web app]",
    "  A[Admin] --> APP",
    "  APP --> API[Application API]",
    "  API --> DB[(Data store)]",
    "  APP --> GH[GitHub]",
    "  API --> JIRA[Jira]",
    "  APP --> FIGMA[Figma]",
    "  APP -.-> QUEUE[Background worker]",
    "  QUEUE --> DB",
  ].join("\n");

  const component = [
    "flowchart TD",
    `  subgraph UI["Interface — ${languages}"]`,
    ...screenNames.slice(0, 5).map((name, i) => `    S${i + 1}["${mermaidSafe(name)}"]`),
    "  end",
    "  subgraph Components",
    ...(componentNames.length ? componentNames : ["SharedUi"]).slice(0, 6).map(
      (name, i) => `    C${i + 1}["${mermaidSafe(name)}"]`
    ),
    "  end",
    "  subgraph Services",
    "    API[\"API routes\"]",
    ...modules.slice(0, 5).map((path, i) => `    M${i + 1}["${mermaidSafe(titleCase(path.split("/").pop() || path))}"]`),
    "  end",
    "  UI --> Components",
    "  Components --> Services",
    "  Services --> DB[(Data)]",
  ].join("\n");

  const usecase = [
    "flowchart LR",
    "  User([User]) --> UC1[Browse screens]",
    "  User --> UC2[Create or update records]",
    "  Admin([Admin]) --> UC3[Manage settings and users]",
    "  Admin --> UC4[Review activity]",
    // Link the real screens as use-case touchpoints.
    ...screenNames.slice(0, 7).map((name, i) => `  S${i + 1}["${mermaidSafe(name)}"]`),
    ...screenNames.slice(0, 7).map((_, i) => `  UC1 -.-> S${i + 1}`),
  ].join("\n");

  const sequence = [
    "sequenceDiagram",
    "  autonumber",
    `  actor User`,
    `  participant UI as ${safeRepo} UI`,
    "  participant API as Application API",
    "  participant SVC as Domain service",
    "  participant DB as Data store",
    "  User->>UI: Open screen",
    "  UI->>API: Request data",
    "  API->>SVC: Apply rules",
    "  SVC->>DB: Read / write",
    "  DB-->>SVC: Result",
    "  SVC-->>API: Response",
    "  API-->>UI: Render state",
    "  UI-->>User: Show outcome",
  ].join("\n");

  const dataModel = [
    "erDiagram",
    ...entities.map((entity) => `  ${entity} {`),
    ...entities.flatMap((entity) => [
      `    string id PK`,
      `    datetime createdAt`,
      "  }",
    ]),
    "  APP ||--o{ " + entities[0] + " : owns",
    ...entities.slice(1, 6).map((entity) => `  ${entities[0]} ||--o{ ${entity} : relates`),
  ].join("\n");

  const classModel = [
    "classDiagram",
    `  class App {`,
    `    +String repo`,
    `    +String environment`,
    "  }",
    ...componentNames.slice(0, 6).map(
      (name) => `  class ${name} {\n    +render()\n    +handleAction()\n  }`
    ),
    `  class ${apiNames[0] || "ApplicationApi"} {\n    +handleRequest()\n    +validate()\n  }`,
    ...componentNames.slice(0, 6).map((name) => `  App "1" --> "*" ${name} : uses`),
    `  App "1" --> "1" ${apiNames[0] || "ApplicationApi"} : serves`,
  ].join("\n");

  const state = [
    "stateDiagram-v2",
    "  [*] --> Draft",
    "  Draft --> Submitted: save",
    "  Submitted --> InReview: review",
    "  InReview --> ChangesRequested: reject",
    "  ChangesRequested --> Submitted: resubmit",
    "  InReview --> Approved: approve",
    "  Approved --> Completed: finish",
    "  Completed --> [*]",
  ].join("\n");

  const deployment = [
    "flowchart LR",
    "  Browser[Browser] --> Edge[Web host]",
    "  Edge --> Web[Next.js web app]",
    "  Web --> Worker[Background worker]",
    "  Web --> DB[(Database)]",
    "  Worker --> DB",
    "  Web --> GitHub[GitHub API]",
    "  Web --> Jira[Jira API]",
    "  Web --> Figma[Figma API]",
  ].join("\n");

  const sources = [
    { kind: "context", label: "System context", source: context, notes: "Actors, the application and its external systems." },
    { kind: "component", label: "Component", source: component, notes: "UI screens, shared components and service modules." },
    { kind: "usecase", label: "Use case", source: usecase, notes: "What users and admins can do, tied to real screens." },
    { kind: "sequence", label: "Sequence", source: sequence, notes: "A typical request from the user through storage." },
    { kind: "data", label: "Data model", source: dataModel, notes: "Entities detected from schema/model files." },
    { kind: "class", label: "Class", source: classModel, notes: "Application classes, UI components and API service." },
    { kind: "state", label: "State machine", source: state, notes: "Record lifecycle states and transitions." },
    { kind: "deployment", label: "Deployment", source: deployment, notes: "Runtime topology: browser, web, worker, database and integrations." },
  ];
  // Keep references used only for future enrichment explicit.
  void pageFiles;
  void tests;
  return sources;
}

interface ParsedField {
  name: string;
  type: string;
  optional: boolean;
  list: boolean;
}
interface ParsedModel {
  name: string;
  fields: ParsedField[];
}

function parsePrismaModels(schema: string): { models: ParsedModel[]; enums: Record<string, string[]> } {
  const models: ParsedModel[] = [];
  for (const match of schema.matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    const name = match[1];
    const body = match[2];
    const fields: ParsedField[] = [];
    for (const line of body.split("\n")) {
      const clean = line.trim();
      if (!clean || clean.startsWith("//") || clean.startsWith("@@")) continue;
      const f = clean.match(/^(\w+)\s+(\w+)(\[\])?(\?)?/);
      if (!f) continue;
      fields.push({
        name: f[1],
        type: f[2],
        list: Boolean(f[3]),
        optional: Boolean(f[4]),
      });
    }
    models.push({ name, fields });
  }
  const enums: Record<string, string[]> = {};
  for (const match of schema.matchAll(/enum\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    enums[match[1]] = match[2]
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("//") && !l.startsWith("@@"));
  }
  return { models, enums };
}

function prismaFieldType(type: string, enums: Record<string, string[]>): string {
  if (enums[type]) return "string";
  const map: Record<string, string> = {
    String: "string",
    Int: "int",
    BigInt: "bigint",
    Float: "float",
    Decimal: "decimal",
    Boolean: "boolean",
    DateTime: "datetime",
    Json: "json",
    Bytes: "bytes",
  };
  return map[type] ?? "string";
}

/**
 * Granular system diagrams from the real repository: Prisma data model,
 * dependencies/deployment, API routes, captured live screens and UI states.
 */
async function buildGranularSystemDiagrams(
  snapshot: RepoSnapshot,
  companyId: string
): Promise<SystemDiagram[]> {
  const token = snapshot.token ?? "";
  const read = async (path: string) =>
    token ? readRepoFile(token, snapshot.repo, path, snapshot.sha || snapshot.branch) : "";

  const inventory = await loadRepoInventory(companyId, snapshot);
  const designStates = await readDesignStatesForInventory(companyId);

  const schemaPath =
    snapshot.paths.find((p) => /(^|\/)prisma\/schema\.prisma$/i.test(p)) ??
    snapshot.paths.find((p) => /schema\.prisma$/i.test(p)) ??
    "";
  const schema = schemaPath ? await read(schemaPath) : "";
  const { models, enums } = parsePrismaModels(schema);

  const packagePath =
    snapshot.paths.find((p) => /(^|\/)package\.json$/.test(p)) ?? "";
  let deps: Record<string, string> = {};
  const packageJsonText = packagePath ? await read(packagePath) : "";
  if (packageJsonText) {
    try {
      const pkg = JSON.parse(packageJsonText) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    } catch {
      deps = {};
    }
  }
  const hasDep = (re: RegExp) => Object.keys(deps).filter((k) => re.test(k));

  // Complete screen inventory: every code route plus every captured live screen.
  const pageByRoute = new Map<string, { name: string; route: string; role?: string }>();
  for (const page of inventory.pages) {
    pageByRoute.set(page.route, {
      name: page.name,
      route: page.route,
      role: page.role,
    });
  }
  for (const state of designStates) {
    if (!["page", "auth", "role"].includes(state.kind)) continue;
    const existing = pageByRoute.get(state.route);
    if (!existing) {
      pageByRoute.set(state.route, {
        name: state.name,
        route: state.route,
        role: state.role,
      });
    } else if (state.kind === "page" && state.role) {
      existing.role = state.role;
      existing.name = state.name || existing.name;
    }
  }
  const uniquePages = [...pageByRoute.values()].sort((a, b) =>
    a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route)
  );

  const diagrams: SystemDiagram[] = [];

  // 1. System context
  const externals: string[] = [];
  if (hasDep(/deepgram/i).length || /deepgram/i.test(snapshot.readme)) externals.push("Deepgram (live audio)");
  if (hasDep(/paystack/i).length || /paystack/i.test(snapshot.readme)) externals.push("Paystack (billing)");
  if (hasDep(/resend|nodemailer|postmark/i).length || /email|resend/i.test(snapshot.readme)) externals.push("Email (Resend/SMTP)");
  if (hasDep(/deepseek|openai|anthropic/i).length || /deepseek/i.test(snapshot.readme)) externals.push("AI provider");
  if (hasDep(/s3|aws-sdk|r2/i).length) externals.push("Object storage");
  const framework = hasDep(/^next$/i).length
    ? `Next.js ${deps.next ?? ""}`
    : hasDep(/^react$/i).length
      ? "React"
      : hasDep(/fastapi/i).length
        ? "FastAPI"
        : snapshot.language || "Web app";
  const dbLabel = /postgresql/i.test(schema) ? "PostgreSQL" : /sqlite/i.test(schema) ? "SQLite" : "Database";
  const contextSource = [
    "flowchart LR",
    "  U[User / browser] --> APP[" + mermaidSafe(`${framework} app`) + "]",
    "  A[Admin / owner] --> APP",
    "  DESK[Desktop wrapper] -.-> APP",
    ...(externals.length
      ? externals.map((name, i) => `  APP --> EXT${i + 1}["${mermaidSafe(name)}"]`)
      : []),
    `  APP --> DB[(${dbLabel})]`,
  ].join("\n");
  diagrams.push({
    kind: "context",
    label: "System context",
    source: contextSource,
    notes: `Framework ${framework}; data store ${dbLabel}; ${uniquePages.length} routes in scope.`,
  });

  // 2. Use cases — every captured/code screen and every actor.
  if (uniquePages.length > 0) {
    const roles = [...new Set(uniquePages.map((p) => p.role || "Visitor"))];
    const useLines = ["flowchart LR", ...roles.map((r, i) => `  R${i + 1}(["${mermaidSafe(r)}"])`)];
    uniquePages.forEach((page, i) => {
      useLines.push(`  UC${i + 1}["${mermaidSafe(`${page.name} (${page.route})`, 90)}"]`);
      const roleIndex = Math.max(0, roles.indexOf(page.role || "Visitor"));
      useLines.push(`  R${roleIndex + 1} --> UC${i + 1}`);
    });
    diagrams.push({
      kind: "usecase",
      label: "Use cases",
      source: useLines.join("\n"),
      notes: `All ${uniquePages.length} captured/code pages and their actors.`,
    });
  }

  // 3. Component diagram — every module in the repository, not a top-N slice.
  const compLines = ["flowchart TD", `  APP["${mermaidSafe(snapshot.repo.split("/").pop() || "app")}"]`];
  inventory.modules.forEach((module, i) => {
    const detail = [
      `${module.files} files`,
      module.pages.length ? `${module.pages.length} pages` : "",
      module.apis.length ? `${module.apis.length} APIs` : "",
      module.actions.length ? `${module.actions.length} actions` : "",
      module.components.length ? `${module.components.length} components` : "",
    ]
      .filter(Boolean)
      .join(", ");
    compLines.push(`  M${i + 1}["${mermaidSafe(`${module.name} (${detail})`, 100)}"]`);
    compLines.push(`  APP --> M${i + 1}`);
  });
  diagramPushOnce(diagrams, {
    kind: "component",
    label: "Components",
    source: compLines.join("\n"),
    notes: `All ${inventory.modules.length} source modules and their file counts.`,
  });

  // 4. Class model — every Prisma model and every field.
  if (models.length > 0) {
    const lines = ["classDiagram"];
    const names = new Set(models.map((m) => m.name));
    for (const model of models) {
      lines.push(`  class ${model.name} {`);
      for (const field of model.fields) {
        if (names.has(field.type) || field.type.endsWith("[]")) continue;
        lines.push(`    +${prismaFieldType(field.type, enums)} ${field.name}${field.optional ? "?" : ""}`);
      }
      lines.push("  }");
    }
    for (const model of models) {
      for (const field of model.fields) {
        if (!names.has(field.type) || field.type === model.name) continue;
        lines.push(`  ${model.name} --> ${field.type} : ${mermaidSafe(field.name)}`);
      }
    }
    diagrams.push({
      kind: "class",
      label: "Class model",
      source: lines.join("\n"),
      notes: `${models.length} Prisma models with all ${models.reduce((sum, m) => sum + m.fields.length, 0)} fields and relations.`,
    });
  }

  // 5. Complete ERD — all models, all fields, all relationships.
  if (models.length > 0) {
    const lines = ["erDiagram"];
    const names = new Set(models.map((m) => m.name));
    for (const model of models) {
      lines.push(`  ${model.name} {`);
      for (const field of model.fields) {
        if (names.has(field.type)) continue;
        const isId = field.name === "id";
        lines.push(
          `    ${prismaFieldType(field.type, enums)} ${field.name}${isId ? " PK" : ""}${field.optional ? ' "optional"' : ""}`
        );
      }
      lines.push("  }");
    }
    const seenRel = new Set<string>();
    for (const model of models) {
      for (const field of model.fields) {
        if (!names.has(field.type) || field.type === model.name) continue;
        const key = [model.name, field.type, field.name].join("|");
        if (seenRel.has(key)) continue;
        seenRel.add(key);
        const card = field.list ? "||--o{" : "||--o|";
        lines.push(`  ${model.name} ${card} ${field.type} : "${mermaidSafe(field.name)}"`);
      }
    }
    diagrams.push({
      kind: "erd",
      label: "Data model (ERD)",
      source: lines.join("\n"),
      notes: `All ${models.length} Prisma entities, every field, primary keys and relations.`,
    });
  }

  // 6. API / route map — every API handler and method.
  if (inventory.apis.length > 0) {
    const lines = ["flowchart LR", "  CLIENT[Browser / UI] --> API[All API route handlers]"];
    let index = 1;
    for (const api of inventory.apis) {
      for (const method of api.methods) {
        lines.push(`  API --> E${index}["${mermaidSafe(`${method} ${api.route}`, 90)}"]`);
        index++;
      }
    }
    lines.push("  API --> DB[(" + dbLabel + ")]");
    diagrams.push({
      kind: "api",
      label: "API routes",
      source: lines.join("\n"),
      notes: `${inventory.apis.length} API route handlers and every exported HTTP method.`,
    });
  }

  // 7. Request flows — one sequence per module covering every page in that module.
  if (uniquePages.length > 0) {
    const groups = new Map<string, typeof uniquePages>();
    for (const page of uniquePages) {
      const segment = page.route.split("/").filter(Boolean)[0] ?? "home";
      const key = segment === ":id" || segment === "*" ? "detail" : segment;
      const list = groups.get(key) ?? [];
      list.push(page);
      groups.set(key, list);
    }
    for (const [groupName, groupPages] of groups) {
      const seq = [
        "sequenceDiagram",
        "  autonumber",
        "  actor User",
        `  participant UI as ${mermaidSafe(framework + " UI")}`,
        "  participant PAGE as Route handler / page",
        "  participant AUTH as Auth & session",
        "  participant ORM as Prisma client",
        `  participant DB as ${dbLabel}`,
      ];
      if (/login|auth|session/i.test(snapshot.paths.join(" "))) {
        seq.push("  User->>UI: Open the app");
        seq.push("  UI->>PAGE: Request route");
        seq.push("  PAGE->>AUTH: Verify signed session");
        seq.push("  AUTH-->>PAGE: User + workspace context");
      }
      for (const page of groupPages) {
        seq.push(`  User->>UI: Open ${mermaidSafe(page.route, 80)}`);
        seq.push(`  UI->>PAGE: Render ${mermaidSafe(page.name, 70)}`);
        seq.push("  PAGE->>ORM: Query workspace data");
        seq.push("  ORM->>DB: SQL");
        seq.push("  DB-->>ORM: Rows");
        seq.push("  ORM-->>PAGE: Typed records");
        seq.push("  PAGE-->>UI: Render screen");
        seq.push(`  UI-->>User: Show ${mermaidSafe(page.name, 70)}`);
      }
      diagrams.push({
        kind: "sequence",
        label: `Sequence — /${groupName}`,
        source: seq.join("\n"),
        notes: `${groupPages.length} page flow${groupPages.length === 1 ? "" : "s"}: ${groupPages
          .map((page) => page.route)
          .join(", ")}`,
      });
    }
  }

  // 8. UI state transitions — every captured interaction state.
  const interactions = designStates.filter((s) =>
    ["dialog", "state", "menu", "hover"].includes(s.kind)
  );
  if (interactions.length > 0) {
    const lines = ["stateDiagram-v2"];
    const byRoute = new Map<string, typeof interactions>();
    for (const item of interactions) {
      const list = byRoute.get(item.route) ?? [];
      list.push(item);
      byRoute.set(item.route, list);
    }
    for (const [route, items] of byRoute) {
      const base = "R" + Math.abs(hashString(route)) + "Default";
      lines.push(`  [*] --> ${base}`);
      for (const item of items) {
        const id = "S" + Math.abs(hashString(`${route}|${item.kind}|${item.state}`));
        lines.push(`  ${base} --> ${id}: ${mermaidSafe(item.state, 70)}`);
        lines.push(`  ${id} --> ${base}: close / reset`);
      }
      lines.push(`  ${base} --> [*]`);
    }
    diagrams.push({
      kind: "ui-state",
      label: "UI state machine",
      source: lines.join("\n"),
      notes: `All ${interactions.length} captured dialog, menu, hover and action states across ${byRoute.size} routes.`,
    });
  }

  // 9. Enum / workflow states — every enum and every value.
  if (Object.keys(enums).length > 0) {
    const lines = ["stateDiagram-v2"];
    for (const [name, values] of Object.entries(enums)) {
      const vals = values.map((v) => v.split(/\s+/)[0]).filter(Boolean);
      if (vals.length < 2) continue;
      lines.push(`  state ${name} {`);
      lines.push(`    [*] --> ${vals[0]}`);
      for (let i = 1; i < vals.length; i++) {
        lines.push(`    ${vals[i - 1]} --> ${vals[i]}`);
      }
      lines.push("  }");
    }
    if (lines.length > 1) {
      diagrams.push({
        kind: "workflow",
        label: "Workflow states",
        source: lines.join("\n"),
        notes: `All ${Object.keys(enums).length} Prisma enums and every state value.`,
      });
    }
  }

  // 10. Deployment topology
  const deploy = [
    "flowchart LR",
    "  Browser[Browser] --> Edge[Hosting / edge]",
    `  Edge --> Web["${mermaidSafe(framework)} server"]`,
    "  Web --> ORM[Prisma]",
    `  ORM --> DB[(${dbLabel})]`,
  ];
  if (hasDep(/deepgram/i).length) deploy.push("  Web --> DG[Deepgram streaming]");
  if (hasDep(/paystack/i).length) deploy.push("  Web --> PS[Paystack payments]");
  if (hasDep(/resend|nodemailer/i).length) deploy.push("  Web --> MAIL[Email delivery]");
  if (hasDep(/deepseek|openai|anthropic/i).length) deploy.push("  Web --> AI[AI provider]");
  if (snapshot.paths.some((p) => /^desktop\//.test(p))) deploy.push("  Desktop[Desktop wrapper] -.-> Web");
  diagrams.push({
    kind: "deployment",
    label: "Deployment",
    source: deploy.join("\n"),
    notes: "Runtime topology inferred from dependencies and schema.",
  });

  return diagrams.filter((diagram) => {
    const check = validateSystemDiagram(diagram);
    if (!check.ok) {
      console.warn(
        `[sync] baseline diagram ${diagram.kind} (${diagram.label}) skipped: ${check.reason}`
      );
    }
    return check.ok;
  });
}

function diagramPushOnce(diagrams: SystemDiagram[], diagram: SystemDiagram): void {
  if (!diagrams.some((item) => item.kind === diagram.kind && item.label === diagram.label)) {
    diagrams.push(diagram);
  }
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return hash;
}

function fallbackOutput(kind: SyncKind, snapshot: RepoSnapshot): string {
  const pages = fileList(snapshot.paths, /(pages|app|routes|views|screens)\//i, 30);
  const components = fileList(snapshot.paths, /(components|ui)\//i, 30);
  const apis = fileList(snapshot.paths, /(api|controllers|routes|handlers)\//i, 20);
  const data = fileList(snapshot.paths, /(prisma|schema|models|migrations|db)\//i, 20);
  const tests = fileList(snapshot.paths, /(test|spec)\.(ts|tsx|js|jsx)$/i, 20);
  const header = `# ${stepMeta(kind).label} — ${snapshot.repo}\n`;
  const list = (items: string[], fallback: string) =>
    items.length ? items.map((item) => `- \`${item}\``).join("\n") : `- ${fallback}`;

  switch (kind) {
    case "stories":
      return [
        header,
        "Baseline stories for the existing product, derived from the repository structure.",
        "",
        ...pages.slice(0, 12).map((page, index) => {
          const name = page.split("/").pop()?.replace(/\.[a-z]+$/i, "") || "screen";
          return `## Story ${index + 1}: ${name}\nAs a user, I want to use ${name.replace(/[-_]/g, " ")} so that I can complete my task.\n\n- Given I open ${page}, when I interact with the screen, then it works as designed.\n`;
        }),
        pages.length === 0 ? "- No screens detected from the tree." : "",
      ].join("\n");
    case "tests":
      return [
        header,
        "## Test plan",
        "1. Smoke-test every primary route in the repository.",
        "2. Verify forms validate required fields and show clear errors.",
        "3. Confirm error and empty states on each main screen.",
        "",
        "## Existing tests",
        list(tests, "No test files found in the repository."),
        "",
      ].join("\n");
    case "release":
    default:
      return [
        header,
        "## Customer notes",
        `Baseline release for ${snapshot.repo}. The existing product capabilities are now documented in MyLittleBA.`,
        "",
        "## Technical changelog",
        `- Synced ${snapshot.paths.length} files from \`${snapshot.branch}\`.`,
        `- Detected ${pages.length} page files, ${components.length} components and ${apis.length} API files.`,
        "",
        "## Internal notes",
        snapshot.description || "Starting baseline for this repository.",
        "",
      ].join("\n");
  }
}

const OUTPUT_PROMPTS: Record<SyncKind, string> = {
  code: `Snapshot the repository tree.`,
  design: `Write a concise Markdown design baseline: screens and routes, reusable components, layout and spacing rules, typography and colour conventions, and interaction/accessibility rules. Use only what the file list and README support.`,
  uml: `Write a concise Markdown document with 2-3 Mermaid diagrams describing this system: a context/component flow, a data model where entities are detectable, and one key sequence. Keep the Mermaid syntax valid and the whole answer under 900 words.`,
  stories: `Write 6-10 baseline user stories for the capabilities this repository already has. Format each as a heading, "As a ... I want ... so that ...", then 2-4 testable Given/When/Then acceptance criteria. Use only capabilities supported by the file list and README.`,
  tests: `Write a baseline test plan in Markdown: scope, 8-12 critical test scenarios with Given/When/Then, regression risks and evidence to capture. Use only capabilities supported by the repository context.`,
  release: `Write baseline release notes in Markdown with three sections: Customer notes, Technical changelog, Internal notes. Base them on the repository context. Do not invent dates or version numbers.`,
  bugs: `List bugs and issues found across deployment, preview, UX and tests.`,
};

/**
 * Snapshot the repo tree, branch and commit. Part of the unified baseline Sync,
 * and still callable on its own. A supplied snapshot pins the code step to the
 * exact commit the rest of the run will read.
 */
export async function runCodeSync(
  companyId: string,
  snapshotOverride?: RepoSnapshot,
  options?: { silent?: boolean }
): Promise<{
  summary: string;
  sha: string;
  files: number;
}> {
  await ensureWorkspaceOutputs(companyId);
  const startedAt = new Date();
  let snapshot = snapshotOverride;
  try {
    if (!snapshot) snapshot = (await readRepoSnapshot(companyId)).snapshot;
    if (!snapshot.repo || !snapshot.token) {
      throw new Error("Connect GitHub and choose a repository in Settings first.");
    }
    await db.workspaceOutput.update({
      where: { companyId_kind: { companyId, kind: "code" } },
      data: {
        status: "running",
        progress: 35,
        summary: SYNC_ACTIVITY.code,
        error: null,
        startedAt,
        finishedAt: null,
      },
    });
    const summary = `${snapshot.repo} · ${snapshot.paths.length} files`;
    const content = [
      `# Code snapshot - ${snapshot.repo}`,
      "",
      `Branch: \`${snapshot.branch}\` · commit: \`${snapshot.sha || "unknown"}\` · ${snapshot.paths.length} files.`,
      "",
    ].join("\n");
    const dataJson = JSON.stringify({
      repo: snapshot.repo,
      branch: snapshot.branch,
      sha: snapshot.sha,
      fileCount: snapshot.paths.length,
      paths: snapshot.paths,
    });
    const now = new Date();
    await db.workspaceOutput.upsert({
      where: { companyId_kind: { companyId, kind: "code" } },
      create: {
        companyId,
        kind: "code",
        status: "done",
        progress: 100,
        summary,
        content,
        dataJson,
        sourceSha: snapshot.sha,
        changeLabel: "synced",
        model: "scan",
        startedAt,
        finishedAt: now,
      },
      update: {
        status: "done",
        progress: 100,
        summary,
        content,
        dataJson,
        sourceSha: snapshot.sha,
        changeLabel: "synced",
        model: "scan",
        error: null,
        startedAt,
        finishedAt: now,
      },
    });
    await db.workspaceOutputVersion
      .create({
        data: {
          companyId,
          kind: "code",
          summary,
          content,
          dataJson,
          changeLabel: "synced",
          sourceSha: snapshot.sha,
        },
      })
      .catch(() => null);
    if (!options?.silent) {
      await notifyCompany({
        companyId,
        kind: "sync",
        title: "Code snapshot completed",
        body: `${summary} at ${(snapshot.sha || "latest").slice(0, 7)}.`,
        href: "/workspace/outputs/code",
      });
    }
    return { summary, sha: snapshot.sha, files: snapshot.paths.length };
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    await db.workspaceOutput
      .update({
        where: { companyId_kind: { companyId, kind: "code" } },
        data: {
          status: "error",
          progress: 0,
          summary: "",
          error: message,
          finishedAt: new Date(),
        },
      })
      .catch(() => null);
    if (!options?.silent) {
      await notifyCompany({
        companyId,
        kind: "sync",
        title: "Code sync failed",
        body: message,
        href: "/settings#sync",
      }).catch(() => null);
    }
    throw err;
  }
}

/**
 * Run one baseline step. With `options.snapshot`, the step reads exactly the
 * pinned commit from the unified baseline run; notifications can be silenced so
 * the unified run raises one completion/failure alert.
 */
export async function runSyncJob(
  companyId: string,
  kind: SyncKind,
  options?: { snapshot?: RepoSnapshot; silent?: boolean }
): Promise<string> {
  if (kind === "code") {
    const done = await runCodeSync(companyId, options?.snapshot, {
      silent: options?.silent,
    });
    return JSON.stringify(done);
  }
  await ensureWorkspaceOutputs(companyId);
  const meta = stepMeta(kind);
  const update = async (data: Record<string, unknown>) => {
    await db.workspaceOutput.update({
      where: { companyId_kind: { companyId, kind } },
      data,
    });
  };

  await update({
    status: "running",
    progress: 10,
    summary: SYNC_ACTIVITY[kind],
    error: null,
    startedAt: new Date(),
    finishedAt: null,
  });
  try {
    const snapshot = options?.snapshot ?? (await readRepoSnapshot(companyId)).snapshot;
    await update({ progress: 25 });
    if (!snapshot.repo) throw new Error("No repository is connected to this workspace.");

    let content = "";
    let dataJson = "";
    let summary = "";
    let model = "fallback";

    if (kind === "design") {
      const { ensurePreviewRestored, savePreviewForRepo } = await import("./preview-config");
      const preview = await ensurePreviewRestored(companyId);
      let previewUrl = (preview?.appBaseUrl ?? "").trim();
      if (!previewUrl) {
        const discovered = await autoDiscoverPreviewUrl(snapshot);
        if (discovered) {
          previewUrl = discovered;
          await db.company
            .update({
              where: { id: companyId },
              data: {
                appBaseUrl: discovered,
                appLoginPath: preview?.appLoginPath ?? "/login",
              },
            })
            .catch(() => null);
          await savePreviewForRepo(companyId, snapshot.repo);
        }
      }
      // Clone the synced commit into a persistent baseline test environment on
      // Railway when preview config is available. Design truth is captured from
      // that exact commit, not from whatever happens to be deployed in prod.
      let baselineEnvUrl = "";
      try {
        const { ensureBaselineEnvironment } = await import("./preview-environments");
        const baseline = await ensureBaselineEnvironment(companyId, {
          repo: snapshot.repo,
          branch: snapshot.branch,
          sha: snapshot.sha,
        });
        baselineEnvUrl = baseline?.url ?? "";
      } catch (err) {
        console.warn(
          "[sync] baseline preview environment unavailable:",
          (err as Error).message
        );
      }
      if (!previewUrl && !baselineEnvUrl) {
        throw new Error(
          "Could not detect a live app URL for this repository, and no baseline preview environment could be created. Add the deployed app URL in Settings -> Live preview app, or configure Railway preview credentials, then Sync everything again."
        );
      }
      if (snapshot.sha && !baselineEnvUrl) {
        const deployment = await previewDeploymentState(snapshot);
        if (deployment && deployment.sha !== snapshot.sha) {
          // The live app may lag the repository head (e.g. a queued deploy or a
          // branch preview). Design can still crawl the live app; record the
          // mismatch instead of failing the whole Sync.
          console.warn(
            `[sync] live deployment is ${deployment.sha.slice(0, 7)} while repository head is ${snapshot.sha.slice(0, 7)}; capturing live baseline anyway.`
          );
        }
      }
      const { captureDesignStates } = await import("./design-capture");
      const captured = await captureDesignStates(companyId, {
        baseUrl: baselineEnvUrl || previewUrl,
        knownRoutes: staticRoutesFromPaths(snapshot.paths),
      });
      await update({ progress: 55 });

      // Freeze the demo sign-ins shown with this design snapshot.
      let demoRoles: Array<{ role: string; email: string; password: string }> = [];
      const previewCompany = await db.company.findUnique({
        where: { id: companyId },
        select: { previewRolesCipher: true },
      });
      if (previewCompany?.previewRolesCipher) {
        try {
          const parsed = JSON.parse(
            decryptSecret(previewCompany.previewRolesCipher) || "[]"
          ) as unknown;
          if (Array.isArray(parsed)) {
            demoRoles = parsed
              .filter(
                (row): row is { role: string; email: string; password?: string } =>
                  Boolean(row) &&
                  typeof (row as { role?: unknown }).role === "string" &&
                  typeof (row as { email?: unknown }).email === "string"
              )
              .map((row) => ({
                role: row.role,
                email: row.email,
                password: row.password ?? "",
              }));
          }
        } catch {
          demoRoles = [];
        }
      }

      const brandName = titleCase(snapshot.repo.split("/").pop() || snapshot.repo) || "App";
      const cssPaths = snapshot.paths
        .filter((path) => /\.(css|scss|less)$/i.test(path))
        .filter((path) => !/(^|\/)(node_modules|dist|build|\.next)\//.test(path))
        .slice(0, 8);
      const cssTexts: string[] = [];
      if (snapshot.token) {
        for (const path of cssPaths) {
          const css = await readRepoFile(snapshot.token, snapshot.repo, path, snapshot.sha || snapshot.branch);
          if (css.trim()) cssTexts.push(css);
        }
      }
      const componentNames = fileList(snapshot.paths, /(components?|ui|widgets?)\//i, 24).map(
        (path) => titleCase(path.split("/").pop() ?? "Component")
      );
      const { buildDesignSystem } = await import("./design-system");
      const designSystem = buildDesignSystem({
        brandName,
        description: snapshot.description,
        css: cssTexts,
        components: componentNames,
        source: snapshot.repo,
        live: captured.observations,
      });

      const states = captured.states;
      dataJson = JSON.stringify({
        repo: snapshot.repo,
        sha: snapshot.sha,
        previewUrl: captured.previewUrl,
        demoRoles,
        states,
        designSystem,
      });
      content = [
        `# Design baseline - ${snapshot.repo}`,
        "",
        `${states.length} real screen states captured from ${captured.previewUrl} (${captured.signedOutPages} signed-out, ${captured.rolePages} signed-in).`,
        "",
        ...states
          .slice(0, 60)
          .map((state) => `- **${state.name}** - ${state.state} (\`${state.route}\`)`),
        "",
      ].join("\n");
      summary = `${states.length} live states · design system`;
      model = "capture";
      try {
        const previousBaseline = await db.baselineDemo.findFirst({
          where: { companyId },
          orderBy: { version: "desc" },
          select: { version: true },
        });
        const baselineVersion = (previousBaseline?.version ?? 0) + 1;
        const { buildFeatureDemoHtml } = await import("./feature-demo");
        const baselineHtml = buildFeatureDemoHtml({
          requestTitle: `${snapshot.repo} baseline`,
          requestDescription: "Baseline product demo captured by the workspace Sync.",
          isBaseline: true,
          version: baselineVersion,
          baseSha: snapshot.sha,
          previewUrl: captured.previewUrl,
          designSystem,
          baselineScreens: states,
          proposedScreens: [],
          notes: [],
          demoRoles,
          stories: [],
        });
        await db.baselineDemo.create({
          data: {
            companyId,
            version: baselineVersion,
            sourceSha: snapshot.sha,
            summary: `Baseline snapshot gallery v${baselineVersion} · ${states.length} live states`,
            html: baselineHtml,
          },
        });
      } catch (err) {
        console.warn("[baseline-demo] could not create baseline demo:", (err as Error).message);
      }
      await update({ progress: 80 });
    } else if (kind === "uml") {
      const diagrams = await buildGranularSystemDiagrams(snapshot, companyId);
      dataJson = JSON.stringify({ repo: snapshot.repo, sha: snapshot.sha, diagrams });
      content = diagrams
        .map((diagram) => `## ${diagram.label}\n\n\`\`\`mermaid\n${diagram.source}\n\`\`\``)
        .join("\n\n");
      summary = `${diagrams.length} diagrams covering the whole system`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "stories") {
      const inventory = await loadRepoInventory(companyId, snapshot);
      const stories = buildBaselineStories(inventory);
      content = buildBaselineStoriesMarkdown(inventory, stories);
      dataJson = JSON.stringify({
        repo: inventory.repo,
        sha: inventory.sha,
        counts: {
          stories: stories.length,
          pages: inventory.pages.length,
          apis: inventory.apis.length,
          actions: inventory.actions.length,
          models: inventory.models.length,
          components: inventory.components.length,
        },
        stories,
      });
      summary = `${stories.length} stories · ${inventory.pages.length} screens · ${inventory.apis.length} APIs · ${inventory.actions.length} actions · ${inventory.models.length} data models`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "tests") {
      const inventory = await loadRepoInventory(companyId, snapshot);
      content = buildBaselineTestsMarkdown(inventory);
      dataJson = JSON.stringify({
        repo: inventory.repo,
        sha: inventory.sha,
        pages: inventory.pages.map((page) => page.route),
        apis: inventory.apis.map((api) => `${api.methods.join(",")} ${api.route}`),
        actions: inventory.actions.map((action) => action.name),
        models: inventory.models.map((model) => model.name),
      });
      summary = `${inventory.pages.length} screen scenarios · ${inventory.apis.length} API handlers · ${inventory.actions.length} actions`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "release") {
      const inventory = await loadRepoInventory(companyId, snapshot);
      content = buildBaselineReleaseMarkdown(inventory);
      dataJson = JSON.stringify({
        repo: inventory.repo,
        sha: inventory.sha,
        pages: inventory.pages.length,
        apis: inventory.apis.length,
        actions: inventory.actions.length,
        models: inventory.models.length,
      });
      summary = `baseline notes · ${inventory.pages.length} screens · ${inventory.modules.length} modules`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "bugs") {
      const { scanWorkspaceBugs } = await import("./bugs");
      const findings = await scanWorkspaceBugs(companyId);
      dataJson = JSON.stringify({ bugs: findings, checkedAt: new Date().toISOString() });
      content = [
        `# Bugs and issues - ${snapshot.repo}`,
        "",
        findings.length === 0
          ? "No bugs or deployment/UX issues detected."
          : findings
              .map(
                (bug) =>
                  `## ${bug.title}\n\n- Severity: ${bug.severity}\n- Source: ${bug.source}\n\n${bug.detail}`
              )
              .join("\n\n"),
      ].join("\n");
      summary = findings.length === 0 ? "No issues found" : `${findings.length} issue${findings.length === 1 ? "" : "s"} found`;
      model = "scan";
      await update({ progress: 75 });
    } else {
      const fileListText = snapshot.paths.slice(0, 420).join("\n");
      const user = [
        `Repository: ${snapshot.repo}`,
        snapshot.description ? `Description: ${snapshot.description}` : "",
        snapshot.language ? `Primary language: ${snapshot.language}` : "",
        `Branch: ${snapshot.branch}`,
        "",
        "File list (trimmed):",
        fileListText || "(empty)",
        "",
        "README (trimmed):",
        snapshot.readme.slice(0, 4000) || "(none)",
        "",
        OUTPUT_PROMPTS[kind],
      ].join("\n");

      if (features.ai && aiReady()) {
        try {
          const chosen = pickModel(meta.role, null);
          content = await runAgentText({
            role: meta.role,
            routing: null,
            req: {
              system:
                "You are MyLittleBA preparing a baseline workspace output from an existing codebase. Reply in Markdown only. Be concrete and concise; never invent files, routes or features that the context does not support.",
              user,
              maxTokens: 2600,
            },
          });
          model = chosen.model;
          await update({ progress: 80 });
        } catch (err) {
          console.warn(`[sync] ${kind} AI fell back: ${(err as Error).message}`);
        }
      }
      if (!content.trim()) {
        content = fallbackOutput(kind, snapshot);
        model = "fallback";
      }
      const firstLine = content
        .trim()
        .split("\n")
        .map((line) => line.replace(/^#+\s*/, "").trim())
        .find((line) => line.length > 0);
      summary = (firstLine ?? meta.label).slice(0, 200);
    }

    const finalContent = content.trim().slice(0, 600000);
    await update({
      status: "done",
      progress: 100,
      content: finalContent,
      dataJson,
      summary: summary || meta.label,
      sourceSha: snapshot.sha,
      changeLabel: "synced",
      model,
      error: null,
      finishedAt: new Date(),
    });
    await db.workspaceOutputVersion
      .create({
        data: {
          companyId,
          kind,
          summary: summary || meta.label,
          content: finalContent,
          dataJson,
          changeLabel: "synced",
          sourceSha: snapshot.sha,
        },
      })
      .catch(() => null);
    if (!options?.silent) {
      await notifyCompany({
        companyId,
        kind: "sync",
        title: `${meta.label} completed`,
        body: `${meta.label} is ready — open the output in your Workspace.`,
        href: `/workspace/outputs/${kind}`,
      });
    }
    return JSON.stringify({ kind, model, characters: content.length });
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    await update({
      status: "error",
      progress: 0,
      summary: "",
      error: message,
      finishedAt: new Date(),
    });
    if (!options?.silent) {
      await notifyCompany({
        companyId,
        kind: "sync",
        title: `${meta.label} failed`,
        body: message,
        href: "/settings#sync",
      }).catch(() => null);
    }
    throw err;
  }
}

/**
 * The single "Sync everything" baseline run. Reads the repository once so every
 * output is pinned to the same commit, then runs code, design, UMLs, stories,
 * tests, release notes and finally the bug scan. One completion notification
 * and one failure notification cover the whole run.
 */
export async function runWorkspaceSync(companyId: string): Promise<string> {
  await ensureWorkspaceOutputs(companyId);
  const order = [...SYNC_KINDS];
  await db.workspaceOutput.updateMany({
    where: { companyId, kind: { in: order } },
    data: {
      status: "queued",
      progress: 0,
      summary: "",
      content: "",
      dataJson: "",
      sourceSha: "",
      changeLabel: "",
      error: null,
      model: null,
      startedAt: null,
      finishedAt: null,
    },
  });

  let snapshot: RepoSnapshot;
  try {
    snapshot = (await readRepoSnapshot(companyId)).snapshot;
    if (!snapshot.repo || !snapshot.token) {
      throw new Error("Connect GitHub and choose a repository in Settings first.");
    }
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    await db.workspaceOutput
      .update({
        where: { companyId_kind: { companyId, kind: "code" } },
        data: { status: "error", progress: 0, summary: "", error: message, finishedAt: new Date() },
      })
      .catch(() => null);
    await db.workspaceOutput
      .updateMany({
        where: { companyId, kind: { in: order.filter((kind) => kind !== "code") } },
        data: { status: "idle", progress: 0, summary: "", error: null },
      })
      .catch(() => null);
    await notifyCompany({
      companyId,
      kind: "sync",
      title: "Baseline Sync failed",
      body: message,
      href: "/settings#sync",
    }).catch(() => null);
    throw err;
  }

  let current: SyncKind = "code";
  try {
    for (const kind of order) {
      current = kind;
      if (kind === "code") {
        await runCodeSync(companyId, snapshot, { silent: true });
      } else {
        await runSyncJob(companyId, kind, { snapshot, silent: true });
      }
    }
  } catch (err) {
    // The failing step stored its own error at sourceSha + error. Everything
    // after it is still queued; return those rows to idle so a later run starts
    // cleanly, and keep already-completed steps valid.
    const index = order.indexOf(current);
    const remaining = order.slice(index + 1);
    if (remaining.length > 0) {
      await db.workspaceOutput
        .updateMany({
          where: { companyId, kind: { in: remaining }, status: "queued" },
          data: { status: "idle", progress: 0, summary: "", error: null, startedAt: null },
        })
        .catch(() => null);
    }
    const message = (err as Error).message.slice(0, 400);
    await notifyCompany({
      companyId,
      kind: "sync",
      title: "Baseline Sync failed",
      body: `${stepMeta(current).label.replace(/^Sync /, "")}: ${message}`,
      href: "/settings#sync",
    }).catch(() => null);
    throw err;
  }

  // Wire/validate optional Railway branch-preview capability on every Sync so
  // newly connected demo workspaces are ready for real branch screenshots.
  try {
    const { ensureRailwayPreviewConfig } = await import("./railway-preview");
    await ensureRailwayPreviewConfig(companyId);
  } catch {
    /* preview config is optional */
  }

  await notifyCompany({
    companyId,
    kind: "sync",
    title: "Baseline Sync complete",
    body: `${order.length} baseline outputs ready at ${(snapshot.sha || "latest").slice(0, 7)} — code, design, UMLs, user stories, tests, release notes and bugs.`,
    href: "/settings#sync",
  }).catch(() => null);
  return JSON.stringify({ outputs: order.length, sha: snapshot.sha });
}
