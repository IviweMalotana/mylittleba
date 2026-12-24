/**
 * Pure rules for implementing a code proposal.
 *
 * Kept free of Prisma/network imports so the gating logic can be unit-tested
 * offline and reused by server actions, worker code and pages.
 */

export interface ProposedCodeFile {
  path?: string;
  action?: string;
  change?: string;
  fullContents?: string;
  hunks?: Array<{
    after?: Array<{ text?: string }>;
  }>;
}

export interface ProposalFilesResult {
  files: Array<{ path: string; contents: string }>;
  missingFullContents: string[];
  invalidPaths: string[];
}

/** Accept only a clean repo-relative path. */
export function safeProposalPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let path = raw.trim().replace(/^\.\//, "");
  if (!path || path.startsWith("/") || path.includes("\\")) return null;
  // Strip a leading repo root only if present? No: proposals are repo-relative.
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  if (parts.some((part) => part === ".git" || part === "node_modules")) return null;
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  if (path.length > 400) return null;
  return path;
}

/**
 * Extract complete replacement files from a code proposal. The implement
 * button must never push a partial reconstruction from diff hunks; every
 * proposed file needs its full new contents.
 */
export function parseProposalFiles(dataJson: string | null | undefined): ProposalFilesResult {
  let parsed: { files?: unknown } = {};
  try {
    parsed = JSON.parse(dataJson || "{}") as { files?: unknown };
  } catch {
    parsed = {};
  }
  const rows = Array.isArray(parsed.files) ? (parsed.files as ProposedCodeFile[]) : [];
  const files: Array<{ path: string; contents: string }> = [];
  const missingFullContents: string[] = [];
  const invalidPaths: string[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const rawPath = typeof row?.path === "string" ? row.path : "";
    const path = safeProposalPath(rawPath);
    if (!path) {
      if (rawPath) invalidPaths.push(rawPath.slice(0, 160));
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    if (typeof row.fullContents !== "string" || row.fullContents.length === 0) {
      missingFullContents.push(path);
      continue;
    }
    files.push({ path, contents: row.fullContents });
  }
  return { files, missingFullContents, invalidPaths };
}

/**
 * Tests are unlocked only when the current code proposal version has been
 * pushed to a PR. An older push against a previous proposal version is stale.
 */
export function isImplementationReady(
  build: { status?: string | null; prNumber?: number | null; codeVersion?: number | null } | null | undefined,
  currentCodeVersion: number
): boolean {
  if (!build) return false;
  if (currentCodeVersion <= 0) return false;
  if (build.status !== "pushed") return false;
  if (!build.prNumber) return false;
  return Number(build.codeVersion ?? 0) === currentCodeVersion;
}

export function isImplementationStale(
  build: { status?: string | null; prNumber?: number | null; codeVersion?: number | null } | null | undefined,
  currentCodeVersion: number
): boolean {
  if (!build || build.status !== "pushed" || !build.prNumber) return false;
  return Number(build.codeVersion ?? 0) !== currentCodeVersion;
}

/**
 * Static page routes touched by the proposal's code files. Dynamic segments
 * are skipped because there is no safe concrete URL to visit automatically.
 */
export function implementationRoutePaths(dataJson: string | null | undefined): string[] {
  let parsed: { files?: unknown } = {};
  try {
    parsed = JSON.parse(dataJson || "{}") as { files?: unknown };
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed.files) ? (parsed.files as ProposedCodeFile[]) : [];
  const routes: string[] = [];
  for (const row of rows) {
    const path = safeProposalPath(row?.path);
    if (!path) continue;
    let route = "";
    if (path === "src/app/page.tsx" || path === "src/app/page.jsx" || path === "src/app/page.js") {
      route = "/";
    } else {
      const match = path.match(/^src\/app\/(.+)\/page\.(?:tsx?|jsx?|js)$/);
      if (!match) continue;
      const segments = match[1]
        .split("/")
        .filter((segment) => segment && !(segment.startsWith("(") && segment.endsWith(")")));
      if (segments.some((segment) => segment.startsWith("[") || segment.startsWith("..."))) continue;
      route = `/${segments.join("/")}`;
    }
    if (route && !routes.includes(route)) routes.push(route);
  }
  return routes;
}

/** Routes mentioned in scenario text like "When I open /checkout". */
export function scenarioRoutePaths(scenarios: Array<{ given?: string; when?: string; then?: string; name?: string }>): string[] {
  const routes: string[] = [];
  for (const scenario of scenarios) {
    const text = `${scenario.name ?? ""} ${scenario.given ?? ""} ${scenario.when ?? ""} ${scenario.then ?? ""}`;
    const matches = text.matchAll(/(?:^|\s)(\/[a-z0-9][a-z0-9_/-]*)/gi);
    for (const match of matches) {
      const route = match[1].replace(/[.,;:)]+$/, "");
      if (!route || route.startsWith("//") || route.includes("..")) continue;
      if (!routes.includes(route)) routes.push(route);
    }
  }
  return routes.slice(0, 5);
}
