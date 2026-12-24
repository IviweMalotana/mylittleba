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
    const fields = [scenario.when, scenario.given, scenario.name, scenario.then]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .join(" ");
    const matches = fields.matchAll(/(?:^|\s)(\/[a-z0-9][a-z0-9_/-]*)/gi);
    for (const match of matches) {
      const route = match[1].replace(/[.,;:)]+$/, "");
      if (!route || route.startsWith("//") || route.includes("..")) continue;
      if (!routes.includes(route)) routes.push(route);
    }
  }
  return routes.slice(0, 5);
}

export interface ScenarioInput {
  storyKey?: string;
  name?: string;
  given?: string;
  when?: string;
  then?: string;
}

export interface RouteEvidence {
  route: string;
  passed: boolean;
  status: number;
  bodyText: string;
  finalUrl?: string;
  error?: string;
}

export type ScenarioOutcome = "passed" | "failed" | "not_automated";

export interface ScenarioResult {
  index: number;
  key: string;
  name: string;
  given: string;
  when: string;
  then: string;
  status: ScenarioOutcome;
  detail: string;
  route: string | null;
}

/** The route a scenario navigates to, preferring the When step. */
export function findScenarioRoute(scenario: ScenarioInput): string | null {
  for (const field of [scenario.when, scenario.given, scenario.name, scenario.then]) {
    if (!field) continue;
    const routes = scenarioRoutePaths([{ when: field }]);
    if (routes.length > 0) return routes[0];
  }
  return null;
}

interface QuotedAssertion {
  text: string;
  negated: boolean;
}

/** Quoted UI text in a Then step becomes a deterministic assertion. */
export function extractThenAssertions(then: string): QuotedAssertion[] {
  const assertions: QuotedAssertion[] = [];
  const regex = /"([^"]{2,120})"|'([^']{2,120})'|“([^”]{2,120})”|`([^`]{2,120})`/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(then))) {
    const text = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!text) continue;
    const before = then
      .slice(Math.max(0, match.index - 36), match.index)
      .toLowerCase();
    const negated = /\b(not|no longer|never|shouldn't|should not|does not|doesn't|isn't|is not|without)\b/.test(
      before
    );
    assertions.push({ text, negated });
  }
  return assertions;
}

/**
 * Evaluate one scenario against the route evidence collected by Playwright.
 * Only scenarios with a clear route plus quoted Then assertions become
 * PASS/FAIL; everything else is explicitly NOT_AUTOMATED for human/PR review.
 */
export function evaluateScenario(
  scenario: ScenarioInput,
  index: number,
  evidenceByRoute: Map<string, RouteEvidence>
): ScenarioResult {
  const route = findScenarioRoute(scenario);
  const base = {
    index,
    key: scenario.storyKey ? String(scenario.storyKey) : "",
    name: scenario.name || `Scenario ${index + 1}`,
    given: scenario.given || "",
    when: scenario.when || "",
    then: scenario.then || "",
    route,
  };
  if (!route) {
    return {
      ...base,
      status: "not_automated",
      detail: "No explicit route (a /path) was named in the scenario, so it needs human/PR review.",
    };
  }
  const evidence = evidenceByRoute.get(route) ?? evidenceByRoute.get(route.replace(/\/+$/, "") || "/");
  if (!evidence) {
    return {
      ...base,
      status: "not_automated",
      detail: `Route ${route} was not visited by the automated run, so this scenario needs human/PR review.`,
    };
  }
  if (!evidence.passed) {
    return {
      ...base,
      status: "failed",
      detail: `Route ${evidence.route} did not render: ${evidence.error ?? `HTTP ${evidence.status}`}`,
    };
  }
  // A static page load cannot faithfully execute interaction/state setup like
  // selecting a country, adding to cart or opening an email. Leave those to a
  // human/PR reviewer instead of reporting a misleading pass or fail.
  const setupText = `${scenario.given ?? ""} ${scenario.when ?? ""}`.toLowerCase();
  if (
    /\b(select|selecting|enter(?:ed|ing)?|type|fill|click|press|submit|clear(?:ing)?|scroll|add(?:ed|ing)?|remove|upload|email|inbox|logged in|logged out|signed in|sign in|postcode|address|country field|quantity|search)\b/.test(
      setupText
    )
  ) {
    return {
      ...base,
      status: "not_automated",
      detail: `Route ${evidence.route} rendered, but the scenario requires interaction/state setup and was not executed automatically; this needs human/PR review.`,
    };
  }
  const assertions = extractThenAssertions(scenario.then || "");
  if (assertions.some((assertion) => /[{}]/.test(assertion.text))) {
    return {
      ...base,
      status: "not_automated",
      detail: `Route ${evidence.route} rendered, but the Then step contains a template placeholder (e.g. {range}) that cannot be asserted literally; this needs human/PR review.`,
    };
  }
  if (assertions.length === 0) {
    return {
      ...base,
      status: "not_automated",
      detail: `Route ${evidence.route} rendered, but the Then step has no quoted UI text to assert automatically; this needs human/PR review.`,
    };
  }
  const body = evidence.bodyText.toLowerCase();
  const failures: string[] = [];
  const matched: string[] = [];
  for (const assertion of assertions) {
    const found = body.includes(assertion.text.toLowerCase());
    const passes = assertion.negated ? !found : found;
    if (passes) {
      matched.push(assertion.negated ? `not "${assertion.text}"` : `"${assertion.text}"`);
    } else {
      failures.push(
        assertion.negated
          ? `"${assertion.text}" was unexpectedly visible`
          : `"${assertion.text}" was not visible`
      );
    }
  }
  if (failures.length > 0) {
    return {
      ...base,
      status: "failed",
      detail: `Route ${evidence.route} rendered, but ${failures.join("; ")}.`,
    };
  }
  return {
    ...base,
    status: "passed",
    detail: `Route ${evidence.route} rendered and expected text was verified: ${matched.join(", ")}.`,
  };
}

export interface VerificationInput {
  implementationReady: boolean;
  qaStatus?: string | null;
  qaTarget?: string | null;
  prReviewState?: string | null;
  prChecksState?: string | null;
}

/**
 * "Verified" requires implementation UX tests to have passed for the current
 * code proposal AND no failing PR checks / requested changes. Merging remains
 * a human decision on GitHub.
 */
export function isImplementationVerified(input: VerificationInput): boolean {
  if (!input.implementationReady) return false;
  if (input.qaTarget !== "implementation" || input.qaStatus !== "passed") return false;
  if (input.prChecksState === "failing") return false;
  if (input.prReviewState === "changes_requested" || input.prReviewState === "closed") return false;
  return true;
}
