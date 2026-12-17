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
  if (!company?.githubConnected || !company.githubDefaultRepo) return null;
  const outputs = await listWorkspaceOutputs(companyId);
  if (syncComplete(outputs)) return null;
  return "Complete Sync in the Workspace before filing requests or running agents.";
}

/** Queue one manual sync step. A completed step can be re-run (Resync). */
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
    sha: "",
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
  const [tree, head] = await Promise.all([
    githubJson<{ tree?: Array<{ path?: string; type?: string }> }>(
      token,
      `/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`
    ),
    githubJson<Array<{ sha?: string }>>(token, `/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=1`),
  ]);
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
      sha: head?.[0]?.sha ?? "",
      paths,
      readme,
    },
  };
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

export interface WorkspaceScreen {
  id: string;
  name: string;
  route: string | null;
  purpose: string;
  states: string[];
  confidence: string;
}

/** Derive a screen catalogue from the repository's route/page files. */
export function deriveScreens(paths: string[]): WorkspaceScreen[] {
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
    let route = normalized
      .replace(/^src\//, "")
      .replace(/^(app|pages|views|screens|routes)\//, "/")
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
    const rawName = parent || "Home";
    const name =
      /^\[.+\]$/.test(rawName)
        ? `Dynamic ${titleCase(rawName.replace(/\[|\]/g, ""))}`
        : titleCase(rawName) || "Home";

    screens.push({
      id: route,
      name,
      route,
      purpose: `Screen from ${normalized}.`,
      states: ["default", "loading", "empty", "error"],
      confidence: "derived from code",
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
  return screens;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Deterministic clickable prototype of the app with every detected screen. */
export function buildWorkspacePrototype(
  title: string,
  description: string,
  screens: WorkspaceScreen[]
): string {
  const list = screens.slice(0, 40);
  const items = list.length
    ? list
    : [
        {
          id: "/",
          name: "Home",
          route: "/",
          purpose: description || title,
          states: ["default"],
          confidence: "derived from code",
        },
      ];
  const nav = items
    .map(
      (screen, index) =>
        `<button class="tab${index === 0 ? " active" : ""}" data-screen="${index}">${escapeHtml(screen.name)}</button>`
    )
    .join("");
  const panels = items
    .map(
      (screen, index) => `
    <section class="panel${index === 0 ? " active" : ""}" data-panel="${index}">
      <p class="eyebrow">${escapeHtml(screen.route ?? "screen")}</p>
      <h2>${escapeHtml(screen.name)}</h2>
      <p class="muted">${escapeHtml(screen.purpose || title)}</p>
      <div class="field"><label>Search</label><input placeholder="Filter…" /></div>
      <div class="row">
        <button class="primary" type="button" onclick="setState('loading')">Primary action</button>
        <button class="ghost" type="button" onclick="setState('empty')">Empty state</button>
        <button class="ghost" type="button" onclick="setState('error')">Error state</button>
        <button class="ghost" type="button" onclick="setState('ready')">Reset</button>
      </div>
      <div class="state" id="state">${escapeHtml(screen.name)} ready.</div>
      <div class="grid">
        <div class="card"><h3>Main content</h3><p class="muted">List, details or form area for this screen.</p></div>
        <div class="card"><h3>States</h3><p class="muted">${escapeHtml((screen.states || ["default"]).join(" · "))}</p></div>
      </div>
    </section>`
    )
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
  body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; color: #151514; background: #f7f5f0; }
  header { padding: 16px 22px; background: #fff; border-bottom: 1px solid #e6e4dd; display: flex; gap: 12px; align-items: baseline; }
  header h1 { font-size: 17px; margin: 0; font-weight: 550; letter-spacing: -.02em; }
  .tag { font-size: 10px; text-transform: uppercase; letter-spacing: .12em; color: #777; border: 1px solid #ddd; padding: 2px 6px; }
  .layout { display: flex; min-height: calc(100vh - 56px); }
  nav { width: 210px; flex: 0 0 210px; background: #fff; border-right: 1px solid #e6e4dd; padding: 10px 8px; overflow-y: auto; max-height: calc(100vh - 56px); }
  .tab { display: block; width: 100%; text-align: left; border: 0; background: none; padding: 8px 10px; font: inherit; font-size: 12.5px; color: #555; cursor: pointer; border-radius: 6px; }
  .tab:hover { background: #f3f1eb; color: #111; }
  .tab.active { background: #151514; color: #fff; }
  main { flex: 1; padding: 22px 26px; max-width: 820px; }
  .panel { display: none; }
  .panel.active { display: block; }
  .eyebrow { margin: 0; font-size: 10px; text-transform: uppercase; letter-spacing: .14em; color: #888; }
  h2 { font-size: 24px; font-weight: 500; letter-spacing: -.04em; margin: 6px 0 6px; }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .12em; color: #777; margin: 0 0 6px; }
  .muted { color: #666; }
  .field { margin: 16px 0; display: grid; gap: 5px; max-width: 420px; }
  label { font-size: 11px; color: #555; text-transform: uppercase; letter-spacing: .08em; }
  input { padding: 9px 11px; border: 1px solid #d9d6ce; border-radius: 6px; font: inherit; width: 100%; background: #fff; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0; }
  button.primary, button.ghost { font: inherit; font-size: 12.5px; padding: 8px 12px; border-radius: 999px; border: 1px solid #151514; background: #151514; color: #fff; cursor: pointer; }
  button.ghost { background: #fff; color: #151514; }
  .state { border: 1px dashed #c9c6bd; border-radius: 8px; padding: 12px; color: #444; background: #fff; margin-bottom: 14px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
  .card { background: #fff; border: 1px solid #e6e4dd; border-radius: 8px; padding: 12px; }
  .card p { margin: 0; font-size: 12px; }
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
  function selectScreen(index) {
    var tab = tabs[index];
    if (!tab) return;
    tabs.forEach(function (t) { t.classList.remove('active'); });
    panels.forEach(function (p) { p.classList.remove('active'); });
    tab.classList.add('active');
    var panel = document.querySelector('[data-panel="' + tab.dataset.screen + '"]');
    if (panel) panel.classList.add('active');
    if (tab.scrollIntoView) tab.scrollIntoView({ block: 'nearest' });
    var empty = document.querySelector('.panel.active #state');
    if (empty) empty.textContent = 'Ready.';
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
    var el = document.querySelector('.panel.active #state');
    if (!el) return;
    if (kind === 'loading') el.textContent = 'Loading…';
    else if (kind === 'empty') el.textContent = 'Nothing here yet. Add your first record.';
    else if (kind === 'error') el.textContent = 'Something went wrong. Try again.';
    else el.textContent = 'Ready.';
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

    let content = "";
    let dataJson = "";
    let summary = "";
    let model = "fallback";

    if (kind === "code") {
      content = fallbackOutput("code", snapshot);
      dataJson = JSON.stringify({
        repo: snapshot.repo,
        branch: snapshot.branch,
        sha: snapshot.sha,
        fileCount: snapshot.paths.length,
      });
      summary = `${snapshot.repo} · ${snapshot.paths.length} files`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "design") {
      const screens = deriveScreens(snapshot.paths);
      const componentNames = fileList(snapshot.paths, /(components?|ui|widgets?)\//i, 24).map(
        (path) => titleCase(path.split("/").pop() ?? "Component")
      );
      const prototypeHtml = buildWorkspacePrototype(
        snapshot.repo.split("/").pop() || snapshot.repo,
        snapshot.description || `Clickable prototype of ${snapshot.repo}.`,
        screens
      );
      dataJson = JSON.stringify({
        repo: snapshot.repo,
        sha: snapshot.sha,
        screens,
        components: [...new Set(componentNames)].slice(0, 40),
        prototypeHtml,
      });
      content = [
        `# Design baseline — ${snapshot.repo}`,
        "",
        `${screens.length} screen${screens.length === 1 ? "" : "s"} detected, with a clickable prototype of the app.`,
        "",
        ...screens.slice(0, 40).map((screen) => `- **${screen.name}** ${screen.route ? `(\`${screen.route}\`)` : ""}`),
        "",
      ].join("\n");
      summary = `${screens.length} screens · clickable prototype`;
      model = "scan";
      await update({ progress: 75 });
    } else if (kind === "uml") {
      const diagrams = buildSystemDiagrams(snapshot);
      dataJson = JSON.stringify({ repo: snapshot.repo, sha: snapshot.sha, diagrams });
      content = diagrams
        .map((diagram) => `## ${diagram.label}\n\n\`\`\`mermaid\n${diagram.source}\n\`\`\``)
        .join("\n\n");
      summary = `${diagrams.length} diagrams of the system`;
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

    await update({
      status: "done",
      progress: 100,
      content: content.trim().slice(0, 60000),
      dataJson,
      summary: summary || meta.label,
      sourceSha: snapshot.sha,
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
    return JSON.stringify({ kind, model, characters: content.length });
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
