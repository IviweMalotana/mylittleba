import { db } from "./db";
import { decryptSecret } from "./crypto";
import { features } from "./env";
import { aiReady, pickModel, runAgentText } from "./ai/providers";
import { notifyCompany } from "./notifications";

/**
 * Workspace Sync: turn an existing repository into the starting outputs the
 * workspace keeps on the right-hand side — code, design, UMLs, user stories,
 * tests and release notes. Each step runs as a company-scoped queue job and
 * updates its progress row so the Workspace can show live progress bars.
 */

export const SYNC_STEPS = [
  {
    kind: "code",
    label: "Sync code",
    blurb: "Read the repository: structure, entry points, routes and data layer.",
    role: "ba" as const,
  },
  {
    kind: "design",
    label: "Sync design",
    blurb: "Learn screens, components, styles and layout patterns from the code.",
    role: "ux" as const,
  },
  {
    kind: "uml",
    label: "Sync UMLs",
    blurb: "Draw context, data and sequence diagrams from what exists.",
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
    return {
      kind: step.kind,
      label: step.label,
      blurb: step.blurb,
      status,
      progress: row?.progress ?? 0,
      summary: row?.summary ?? "",
      changeLabel: row?.changeLabel ?? "",
      error: row?.error ?? null,
      updatedAt: row?.status === "done" ? (row?.updatedAt.toISOString() ?? null) : null,
      isDone: status === "done",
      isRunning: status === "queued" || status === "running",
    };
  });
}

export function overallProgress(outputs: SyncOutputView[]): number {
  const total = outputs.length || 1;
  const done = outputs.filter((output) => output.isDone).length;
  const running = outputs
    .filter((output) => output.isRunning)
    .reduce((sum, output) => sum + Math.min(100, Math.max(0, output.progress)), 0);
  return Math.round(((done * 100 + running) / (total * 100)) * 100);
}

export function syncComplete(outputs: SyncOutputView[]): boolean {
  return outputs.length > 0 && outputs.every((output) => output.isDone);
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
  if (!company?.githubConnected || !company.githubDefaultRepo) return null;
  const outputs = await listWorkspaceOutputs(companyId);
  if (syncComplete(outputs)) return null;
  return "Complete Sync in the Workspace before filing requests or running agents.";
}

/** Queue one manual sync step. Previous step must already be done. */
export async function enqueueSyncStep(
  companyId: string,
  kind: SyncKind
): Promise<{ error?: string }> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { githubConnected: true, githubDefaultRepo: true, githubAccessToken: true },
  });
  if (!company?.githubConnected || !company.githubDefaultRepo || !company.githubAccessToken) {
    return { error: "Connect GitHub and choose a repository first." };
  }
  const outputs = await listWorkspaceOutputs(companyId);
  const index = SYNC_STEPS.findIndex((step) => step.kind === kind);
  if (index < 0) return { error: "Unknown sync step." };
  const current = outputs[index];
  if (current.isDone) return { error: "This step is already complete." };
  if (current.isRunning) return { error: "This step is already running." };
  const previous = index > 0 ? outputs[index - 1] : null;
  if (previous && !previous.isDone) {
    return { error: `Complete “${previous.label}” first.` };
  }
  const anyRunning = outputs.some((output) => output.isRunning);
  if (anyRunning) return { error: "Another sync step is still running." };

  await db.workspaceOutput.update({
    where: { companyId_kind: { companyId, kind } },
    data: { status: "queued", progress: 0, error: null, summary: "", startedAt: null },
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
  paths: string[];
  readme: string;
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
  const token = decryptSecret(company?.githubAccessToken);
  const repo = company?.githubDefaultRepo ?? "";
  const empty: RepoSnapshot = {
    repo,
    description: "",
    language: "",
    branch: "main",
    paths: [],
    readme: "",
  };
  if (!token || !repo) return { repo, snapshot: empty };

  const meta = await githubJson<{
    default_branch?: string;
    description?: string | null;
    language?: string | null;
  }>(token, `/repos/${repo}`);
  const branch = meta?.default_branch ?? "main";
  const tree = await githubJson<{ tree?: Array<{ path?: string; type?: string }> }>(
    token,
    `/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`
  );
  const paths = (tree?.tree ?? [])
    .filter((item) => item.type === "blob" && typeof item.path === "string")
    .map((item) => item.path as string)
    .filter((p) => !/^(node_modules|dist|build|\.next|coverage|vendor)\//.test(p))
    .slice(0, 1200);
  const readmeJson = await githubJson<{ content?: string; encoding?: string }>(
    token,
    `/repos/${repo}/readme`
  );
  let readme = "";
  if (readmeJson?.content) {
    try {
      readme = Buffer.from(readmeJson.content, "base64").toString("utf8").slice(0, 6000);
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
      paths,
      readme,
    },
  };
}

function fileList(paths: string[], re: RegExp, limit = 40): string[] {
  return paths.filter((path) => re.test(path)).slice(0, limit);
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
    case "code":
      return [
        header,
        snapshot.description && `> ${snapshot.description}\n`,
        `Repository: \`${snapshot.repo}\` · primary language ${snapshot.language || "unknown"} · branch \`${snapshot.branch}\` · ${snapshot.paths.length} files read.`,
        "",
        "## Entry points and pages",
        list(pages, "No page routes detected in the file tree."),
        "",
        "## Components",
        list(components, "No component directory detected."),
        "",
        "## APIs and handlers",
        list(apis, "No API routes detected."),
        "",
        "## Data layer",
        list(data, "No schema or model files detected."),
        "",
        "## Readme extract",
        snapshot.readme ? snapshot.readme.slice(0, 1200) : "(no README found)",
        "",
      ].join("\n");
    case "design":
      return [
        header,
        "Design baseline inferred from the code structure.",
        "",
        "## Screens and routes",
        list(pages, "No screen files detected."),
        "",
        "## Components",
        list(components, "No components detected."),
        "",
        "## Interface rules",
        "- Reuse the components listed above instead of inventing new patterns.",
        "- Keep the existing layout, spacing and typography tokens where the code defines them.",
        "- Every new screen needs default, empty and error states.",
        "",
      ].join("\n");
    case "uml":
      return [
        header,
        "## System context",
        "```mermaid",
        "flowchart LR",
        "  User --> App",
        `  App[${snapshot.repo}] --> Data[(Data layer)]`,
        "  App --> Integrations[External integrations]",
        "```",
        "",
        "## Key files",
        list([...pages.slice(0, 10), ...apis.slice(0, 10)], "No routes detected."),
        "",
      ].join("\n");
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
  code: `Write a concise Markdown code baseline for this repository: overview, modules and entry points, routes/pages, data layer, integrations and risks. Use only what the file list and README support; do not invent files.`,
  design: `Write a concise Markdown design baseline: screens and routes, reusable components, layout and spacing rules, typography and colour conventions, and interaction/accessibility rules. Use only what the file list and README support.`,
  uml: `Write a concise Markdown document with 2-3 Mermaid diagrams describing this system: a context/component flow, a data model where entities are detectable, and one key sequence. Keep the Mermaid syntax valid and the whole answer under 900 words.`,
  stories: `Write 6-10 baseline user stories for the capabilities this repository already has. Format each as a heading, "As a ... I want ... so that ...", then 2-4 testable Given/When/Then acceptance criteria. Use only capabilities supported by the file list and README.`,
  tests: `Write a baseline test plan in Markdown: scope, 8-12 critical test scenarios with Given/When/Then, regression risks and evidence to capture. Use only capabilities supported by the repository context.`,
  release: `Write baseline release notes in Markdown with three sections: Customer notes, Technical changelog, Internal notes. Base them on the repository context. Do not invent dates or version numbers.`,
};

export async function runSyncJob(companyId: string, kind: SyncKind): Promise<string> {
  await ensureWorkspaceOutputs(companyId);
  const meta = stepMeta(kind);
  const update = async (data: Record<string, unknown>) => {
    await db.workspaceOutput.update({
      where: { companyId_kind: { companyId, kind } },
      data,
    });
  };

  await update({ status: "running", progress: 10, error: null, startedAt: new Date() });
  try {
    const { snapshot } = await readRepoSnapshot(companyId);
    await update({ progress: 25 });
    if (!snapshot.repo) throw new Error("No repository is connected to this workspace.");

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

    let content = "";
    let model = "fallback";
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

    const trimmed = content.trim().slice(0, 60000);
    const firstLine = trimmed
      .split("\n")
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line.length > 0);
    await update({
      status: "done",
      progress: 100,
      content: trimmed,
      summary: (firstLine ?? meta.label).slice(0, 200),
      changeLabel: "synced",
      model,
      error: null,
      finishedAt: new Date(),
    });
    await notifyCompany({
      companyId,
      kind: "sync",
      title: `${meta.label} completed`,
      body: `${meta.label} is ready — open the output in your Workspace.`,
      href: `/workspace/outputs/${kind}`,
    });
    return JSON.stringify({ kind, model, characters: trimmed.length });
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    await update({
      status: "error",
      progress: 0,
      error: message,
      finishedAt: new Date(),
    });
    await notifyCompany({
      companyId,
      kind: "sync",
      title: `${meta.label} failed`,
      body: message,
      href: "/dashboard",
    });
    throw err;
  }
}
