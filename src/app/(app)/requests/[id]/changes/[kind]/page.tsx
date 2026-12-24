import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { env } from "@/lib/env";
import { MarkdownView } from "@/components/MarkdownView";
import { UmlViewer } from "@/components/UmlViewer";
import { CopyButton } from "@/components/CopyButton";
import { AutoRefresh } from "@/components/AutoRefresh";
import { startFeatureQa } from "@/app/actions/feature-qa";
import { startDemoBuild } from "@/app/actions/demo-build";
import { getCompanyGithubToken } from "@/lib/github-token";
import { getPrReviewState } from "@/lib/implementation";
import {
  isImplementationReady,
  isImplementationStale,
  isImplementationVerified,
} from "@/lib/implementation-policy";
import {
  FEATURE_CHANGE_KINDS,
  featureChangeKindLabel,
  type FeatureChangeKind,
} from "@/lib/feature-changes";

export const dynamic = "force-dynamic";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isKind(value: string): value is FeatureChangeKind {
  return (FEATURE_CHANGE_KINDS as readonly string[]).includes(value);
}

interface BaselineStateShot {
  id?: string;
  name?: string;
  route?: string;
  state?: string;
  kind?: string;
  description?: string;
  screenshot?: string;
}

interface ProposedScreen {
  name?: string;
  route?: string;
  beforeRoute?: string;
  afterRoute?: string;
  change?: string;
  purpose?: string;
  changes?: string[];
  states?: string[];
  baselineId?: string;
}

export default async function RequestChangePage(props: {
  params: Promise<{ id: string; kind: string }>;
  searchParams?: Promise<{
    demoVersion?: string;
    testsError?: string;
    implementError?: string;
    implement?: string;
    tests?: string;
  }>;
}) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const user = await requireUser();
  if (!isKind(params.kind)) notFound();
  const kind = params.kind;

  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    select: {
      id: true,
      title: true,
      description: true,
      repoFullName: true,
      brd: { select: { acceptanceCriteria: true, model: true } },
      featureChanges: {
        select: { kind: true, summary: true, version: true },
      },
    },
  });
  if (!request) redirect("/dashboard");

  const [demoVersions, latestBaseline] =
    kind === "design"
      ? await Promise.all([
          db.featureDemo.findMany({
            where: { requestId: request.id, companyId: user.companyId },
            orderBy: { version: "desc" },
            select: { version: true, summary: true, createdAt: true, sourceSha: true },
          }),
          db.baselineDemo.findFirst({
            where: { companyId: user.companyId },
            orderBy: { version: "desc" },
            select: { version: true, summary: true, sourceSha: true },
          }),
        ])
      : [[], null];
  const requestedDemoVersion = Number(searchParams?.demoVersion ?? "");
  const selectedDemo =
    demoVersions.find((demo) => demo.version === requestedDemoVersion) ?? demoVersions[0] ?? null;
  const demoBuild =
    kind === "design" || kind === "code" || kind === "tests"
      ? await db.demoBuild.findFirst({
          where: { requestId: request.id, companyId: user.companyId },
          orderBy: { createdAt: "desc" },
        })
      : null;
  const demoBuildBusy = Boolean(
    demoBuild && (demoBuild.status === "queued" || demoBuild.status === "running")
  );

  const change = await db.featureChange.findUnique({
    where: { requestId_kind: { requestId: request.id, kind } },
  });
  const codeChange =
    kind === "code"
      ? change
      : await db.featureChange.findUnique({
          where: { requestId_kind: { requestId: request.id, kind: "code" } },
          select: { dataJson: true, version: true, updatedAt: true },
        });
  const codeVersion = codeChange?.version ?? 0;
  const implementationReady = isImplementationReady(demoBuild, codeVersion);
  const implementationStale = isImplementationStale(demoBuild, codeVersion);
  const latestDemo =
    kind === "demo"
      ? await db.featureDemo.findFirst({
          where: { requestId: request.id, companyId: user.companyId },
          orderBy: { version: "desc" },
          select: { version: true, createdAt: true, sourceSha: true, summary: true },
        })
      : null;

  const data = parseJson<Record<string, unknown>>(change?.dataJson, {});
  const fallbackMode =
    data.fallback === true ||
    change?.model === "fallback" ||
    request.brd?.model === "template-fallback";
  const [featureEnvironment, latestFeatureEnvironment, baselineEnvironment] = await Promise.all([
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, requestId: request.id, kind: "feature", status: "ready" },
      orderBy: { createdAt: "desc" },
    }),
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, requestId: request.id, kind: "feature" },
      orderBy: { createdAt: "desc" },
    }),
    db.previewEnvironment.findFirst({
      where: { companyId: user.companyId, kind: "baseline", status: "ready" },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const dataPlayground =
    data.playground && typeof data.playground === "object"
      ? (data.playground as { url?: unknown; baselineUrl?: unknown; branch?: unknown; commitSha?: unknown })
      : null;
  const featureEnvUrl =
    (typeof dataPlayground?.url === "string" && dataPlayground.url) ||
    featureEnvironment?.url ||
    "";
  const baselineEnvUrl =
    (typeof dataPlayground?.baselineUrl === "string" && dataPlayground.baselineUrl) ||
    baselineEnvironment?.url ||
    (typeof data.previewUrl === "string" ? data.previewUrl : "") ||
    "";

  let baselineShots: BaselineStateShot[] = [];
  let designTokens: {
    brandName?: string;
    primary?: string;
    fonts?: string[];
    radius?: string;
  } = {};
  if (kind === "design") {
    const ids = Array.isArray(data.affectedStateIds)
      ? (data.affectedStateIds as unknown[]).filter((id): id is string => typeof id === "string")
      : [];
    const designOutput = await db.workspaceOutput.findUnique({
      where: { companyId_kind: { companyId: user.companyId, kind: "design" } },
      select: { dataJson: true },
    });
    const designData = parseJson<{
      states?: BaselineStateShot[];
      designSystem?: {
        brandName?: string;
        primary?: string;
        fonts?: string[];
        radius?: string;
        colors?: Array<{ name?: string; role?: string; value?: string }>;
      };
    }>(designOutput?.dataJson, {});
    if (ids.length && Array.isArray(designData.states)) {
      const wanted = new Set(ids);
      baselineShots = designData.states.filter(
        (state) =>
          state &&
          typeof state.id === "string" &&
          wanted.has(state.id) &&
          typeof state.screenshot === "string"
      );
    }
    const ds = designData.designSystem;
    if (ds) {
      const primary =
        ds.primary ||
        ds.colors?.find(
          (c) =>
            /primary|accent|brand/i.test(`${c.name ?? ""} ${c.role ?? ""}`) &&
            /^#[0-9a-fA-F]{3,8}$/.test(c.value ?? "")
        )?.value ||
        "#0B0B0B";
      designTokens = {
        brandName: ds.brandName,
        primary,
        fonts: ds.fonts,
        radius: ds.radius,
      };
    }
  }

  const canRegenerate = can.runPipeline(user.role);
  const sourceSha = change?.sourceSha || latestDemo?.sourceSha || "";
  const versionLabel =
    kind === "demo" && latestDemo
      ? `v${latestDemo.version}`
      : change
        ? `v${change.version}`
        : "not generated";

  const codeFiles = Array.isArray(data.files)
    ? (data.files as Array<{
        path?: string;
        action?: string;
        change?: string;
        fullContents?: string;
        hunks?: Array<{
          start?: number;
          blockRemoved?: boolean;
          before?: Array<{ line?: number; text?: string; removed?: boolean }>;
          after?: Array<{ line?: number; text?: string; added?: boolean }>;
        }>;
      }>)
    : [];
  const proposedFileText = (file: (typeof codeFiles)[number]) => {
    if (typeof file.fullContents === "string" && file.fullContents.trim()) {
      return file.fullContents;
    }
    const hunks = Array.isArray(file.hunks) ? file.hunks : [];
    if (hunks.length > 0) {
      return hunks
        .flatMap((hunk) => (hunk.after ?? []).map((line) => line.text ?? ""))
        .join("\n");
    }
    return file.change || "";
  };
  const allProposedCode = codeFiles
    .map((file) => `// ${file.path ?? "(unknown)"}\n${proposedFileText(file)}`)
    .join("\n\n");
  const codeSteps = Array.isArray(data.steps) ? (data.steps as unknown[]).map(String) : [];
  const acceptanceCriteria = parseJson<string[]>(request.brd?.acceptanceCriteria, []);
  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { appBaseUrl: true, appLoginPath: true, githubDefaultRepo: true },
  });
  const codeData =
    kind === "code"
      ? data
      : parseJson<Record<string, unknown>>(codeChange?.dataJson ?? "", {});
  const codeRepo =
    (typeof codeData.repo === "string" && codeData.repo) ||
    request.repoFullName ||
    company?.githubDefaultRepo ||
    "";
  const codeCompleteFiles = codeFiles.filter(
    (file) => typeof file.fullContents === "string" && file.fullContents.trim().length > 0
  );
  const codeCanImplement =
    kind === "code" &&
    Boolean(change) &&
    codeFiles.length > 0 &&
    codeCompleteFiles.length === codeFiles.length;
  const prReview =
    demoBuild?.status === "pushed" && demoBuild.prNumber && codeRepo
      ? await (async () => {
          const token = await getCompanyGithubToken(user.companyId).catch(() => null);
          return getPrReviewState(token, codeRepo, demoBuild.prNumber);
        })()
      : null;
  const liveAppUrl = (company?.appBaseUrl ?? "").trim().replace(/\/$/, "") || "the live/preview app URL";
  const demoAppUrl = `${env.APP_URL.replace(/\/$/, "")}/api/feature-demos/${request.id}`;
  const testScenarios = Array.isArray(data.scenarios)
    ? (data.scenarios as Array<{
        storyKey?: string;
        name?: string;
        given?: string;
        when?: string;
        then?: string;
      }>)
    : [];
  const testRegression = Array.isArray(data.regression)
    ? (data.regression as unknown[]).map(String)
    : [];
  const testDrafts = Array.isArray(data.playwright)
    ? (data.playwright as unknown[]).map(String).filter(Boolean)
    : [];
  const playwrightPrompt = (() => {
    if (kind !== "tests") return "";
    const lines: string[] = [
      "Write and run Playwright end-to-end tests for this change in two phases: run against the demo version first, then use what you learn to run the same tests against the live version.",
      "",
      `Request: ${request.title}`,
      `Live app URL (after the developer change is deployed): ${liveAppUrl}`,
      `Demo version URL (run this FIRST): ${demoAppUrl}`,
      "",
      "About the demo URL:",
      "- It serves the speculative feature demo built from the baseline snapshot with this request's proposed change.",
      "- It requires a logged-in MyLittleBA session. Reuse an authenticated browser storageState or sign in before opening it.",
      `- The live app may require sign-in (\`${company?.appLoginPath || "/login"}\`); use the configured test account / demo credentials from environment variables, never hardcode secrets.`,
      "",
      "Phase 1 - run against the demo version first:",
      "1. Use @playwright/test (install with `npm i -D @playwright/test` and `npx playwright install chromium` if needed).",
      "2. Write one test per scenario below, starting from the Given/When/Then wording.",
      "3. Point BASE_URL at the demo URL and run the tests.",
      "4. Inspect the live DOM in the demo: confirm real button/link labels, visible text, navigation and expected states. Record screenshots/traces, pass/fail per scenario, and every selector/label learning.",
      "5. Fix test assumptions only from what the demo actually shows; do not fake passes.",
      "",
      "Phase 2 - run against the live version using those learnings:",
      "6. Update the same tests with the selectors/labels confirmed on the demo and set BASE_URL to the live app URL.",
      "7. If possible run the tests BEFORE the developer change to confirm the new expectations fail on the baseline, then run again AFTER implementation is deployed.",
      "8. Capture screenshots/traces and report per scenario: pass/fail, live URL tested, demo learnings applied, and any defects or blockers.",
      "",
      "Scenarios (Given / When / Then):",
    ];
    if (testScenarios.length > 0) {
      testScenarios.forEach((scenario, index) => {
        lines.push(
          "",
          `${index + 1}. ${scenario.storyKey ? `[${scenario.storyKey}] ` : ""}${scenario.name || "Scenario"}`,
          `   - Given ${scenario.given || "the app is loaded"}`,
          `   - When ${scenario.when || "the user performs the action"}`,
          `   - Then ${scenario.then || "the expected result is shown"}`
        );
      });
    } else {
      lines.push("- Use the acceptance criteria and test content shown on this page.");
    }
    if (testRegression.length > 0) {
      lines.push("", "Regression checks:");
      testRegression.forEach((check) => lines.push(`- ${check}`));
    }
    if (testDrafts.length > 0) {
      lines.push("", "Draft Playwright snippets (refine them using the real demo DOM, and use process.env.BASE_URL):");
      testDrafts.slice(0, 6).forEach((draft) => lines.push("", "```ts", draft, "```"));
    }
    lines.push(
      "",
      "Deliverables: the runnable Playwright spec file(s), the exact BASE_URL/commands used for the demo run and live run, screenshots or trace paths, and a short report of what the demo taught you before running against the live version."
    );
    return lines.join("\n");
  })();

  const developerPrompt = (() => {
    if (kind !== "code" || codeFiles.length === 0) return "";
    const slug =
      request.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || `request-${request.id.slice(0, 6)}`;
    const branch = `feature/${slug}`;
    const lines: string[] = [
      "Implement the following change in this repository and open a pull request for review.",
      "",
      `Request: ${request.title}`,
    ];
    if (request.description.trim() && request.description.trim() !== request.title.trim()) {
      lines.push(`Details: ${request.description.trim()}`);
    }
    lines.push(
      "",
      "Git workflow:",
      "1. Start from the latest main branch:",
      "   git checkout main && git pull origin main",
      `2. Create a new branch for this change:`,
      `   git checkout -b ${branch}`,
      "3. Apply the proposed changes below, keeping the diff focused on this request.",
      "4. Run the project checks/tests (lint, typecheck, tests, build as available) and fix anything your change breaks.",
      `5. Commit the changes with a clear message describing the request.`,
      `6. Push the branch: git push -u origin ${branch}`,
      `7. Open a pull request from ${branch} into main. Use a clear PR title (e.g. "${request.title}") and include in the PR body: what changed, files changed, before/after behaviour, and the checks/tests you ran.`,
      "8. Do not merge the pull request or deploy — leave it for review.",
      "",
      "Scope rules:",
      "- Change only what is needed for this request; keep unrelated screens, layout and behaviour unchanged.",
      "- Do not refactor unrelated code or rename things without need.",
      "- If the proposed patch below is incomplete, inspect the surrounding code and apply the same intent safely.",
      "",
      "Proposed changes:"
    );

    for (const file of codeFiles) {
      lines.push("", `File: ${file.path ?? "(unknown)"} (${file.action === "new" ? "new file" : "update"})`);
      if (file.change) lines.push(`Intent: ${file.change}`);
      const hunks = Array.isArray(file.hunks) ? file.hunks : [];
      for (const hunk of hunks) {
        const before = (hunk.before ?? []).map((line) => line.text ?? "");
        const after = (hunk.after ?? []).map((line) => line.text ?? "");
        lines.push("", "Before (existing code):", ...before.map((text) => `  ${text}`));
        lines.push("", "After (expected result):", ...after.map((text) => `  ${text}`));
      }
      if (hunks.length === 0) {
        lines.push(`  ${file.change || "Apply the requested change in this file."}`);
      }
    }

    const promptText = `${request.title} ${request.description}`;
    const promptRemoval = /\b(remove|removing|don'?t want|do not want|hide|no longer|get rid|disable)\b/i.test(
      promptText
    );
    if (promptRemoval) {
      const removedLines = codeFiles.flatMap((file) =>
        (file.hunks ?? []).flatMap((hunk) =>
          (hunk.before ?? []).filter((line) => line.removed).map((line) => line.text ?? "")
        )
      );
      const actionMatch = removedLines
        .map((text) => /action=\{(\w+)\}/.exec(text))
        .find(Boolean);
      lines.push(
        "",
        "Also required for this removal:",
        "- Keep the existing screen layout, styling and every unrelated behaviour exactly as it is; only remove the requested option/change.",
        "- Make sure no session or signed-in state is created by any old shortcut link or route left behind."
      );
      if (actionMatch) {
        lines.push(
          `- The removed UI used the server action \`${actionMatch[1]}\`. Search for remaining references and remove unused imports/handlers, or make it redirect safely to standard sign-in without signing anyone in.`
        );
      }
      lines.push(
        "- Search tests, docs and copy for the removed label/button text and update them."
      );
    }

    if (acceptanceCriteria.length > 0) {
      lines.push("", "Acceptance criteria:");
      acceptanceCriteria.forEach((criterion) => lines.push(`- ${criterion}`));
    }
    lines.push(
      "",
      `When finished, summarize the files changed, the checks/tests you ran, the pull request link, and anything that could not be completed.`
    );
    return lines.join("\n");
  })();

  const baselineStates = Array.isArray(data.baselineStates)
    ? (data.baselineStates as BaselineStateShot[])
    : [];
  const proposedScreens = Array.isArray(data.proposedScreens)
    ? (data.proposedScreens as ProposedScreen[])
    : [];
  const notFoundMessage =
    (data.notFound || data.alreadyPresent) && typeof data.notFoundMessage === "string"
      ? data.notFoundMessage
      : "";
  const couldNotGenerateMessage =
    data.couldNotGenerate && typeof data.message === "string" ? data.message : "";
  const couldNotGenerateReason =
    typeof data.couldNotGenerateReason === "string" ? data.couldNotGenerateReason : "";
  const riskItems =
    kind === "bugs" && Array.isArray(data.bugs)
      ? (data.bugs as Array<{ title?: string; severity?: string; detail?: string; source?: string }>)
          .filter((risk) => risk && (risk.title || risk.detail))
      : [];
  const designSystem = (data.designSystem ?? {}) as {
    affected?: boolean;
    components?: string[];
    tokens?: string[];
  };
  const proposedShots = (data.proposedShots && typeof data.proposedShots === "object"
    ? data.proposedShots
    : {}) as Record<string, string>;
  const proposedBeforeShots = (data.proposedBeforeShots &&
  typeof data.proposedBeforeShots === "object"
    ? data.proposedBeforeShots
    : {}) as Record<string, string>;

  const umlPairs = Array.isArray(data.pairs)
    ? (data.pairs as Array<{
        label?: string;
        before?: { kind?: string; label?: string; source?: string; notes?: string };
        after?: { kind?: string; label?: string; source?: string; notes?: string };
      }>)
    : [];
  const releaseImages = Array.isArray(data.images)
    ? (data.images as Array<{ label?: string; caption?: string; src?: string }>).filter(
        (image) => image && typeof image.src === "string" && image.src.length > 0
      )
    : [];
  const qaRun =
    kind === "tests" || kind === "code"
      ? await db.featureQaRun.findFirst({
          where: { requestId: request.id, companyId: user.companyId },
          orderBy: { createdAt: "desc" },
        })
      : null;
  const qaResultsRaw = qaRun ? parseJson<unknown>(qaRun.resultsJson, []) : [];
  const qaResults = Array.isArray(qaResultsRaw)
    ? (qaResultsRaw as Array<{ name?: string; status?: string; detail?: string }>)
    : Array.isArray((qaResultsRaw as { checks?: unknown }).checks)
      ? ((qaResultsRaw as { checks: Array<{ name?: string; status?: string; detail?: string }> }).checks)
      : [];
  const qaScenarioResults =
    !Array.isArray(qaResultsRaw) &&
    Array.isArray((qaResultsRaw as { scenarioResults?: unknown }).scenarioResults)
      ? ((qaResultsRaw as {
          scenarioResults: Array<{
            key?: string;
            name?: string;
            status?: string;
            detail?: string;
            route?: string | null;
          }>;
        }).scenarioResults)
      : [];
  const qaBusy = Boolean(qaRun && (qaRun.status === "queued" || qaRun.status === "running"));
  const implementationVerified = isImplementationVerified({
    implementationReady,
    qaStatus: qaRun?.target === "implementation" ? qaRun.status : null,
    qaTarget: qaRun?.target,
    prReviewState: prReview?.state,
    prChecksState: prReview?.checks.state,
  });
  const testsError = String(searchParams?.testsError ?? "");
  const implementError = String(searchParams?.implementError ?? "");

  // Jira-style handoff sizing for code changes: estimate development and
  // testing effort, list dependencies and what else is affected.
  const changedLineCount = codeFiles.reduce((total, file) => {
    return (
      total +
      (file.hunks ?? []).reduce(
        (sum, hunk) => sum + (hunk.before ?? []).filter((line) => line.removed).length,
        0
      )
    );
  }, 0);
  const devSize =
    codeFiles.length <= 1 && changedLineCount <= 30
      ? "S"
      : codeFiles.length <= 4 && changedLineCount <= 120
        ? "M"
        : "L";
  const testSize =
    acceptanceCriteria.length <= 3 ? "S" : acceptanceCriteria.length <= 6 ? "M" : "L";
  const otherChanges = request.featureChanges.filter((item) => item.kind !== kind);
  const changeSummary = (otherKind: string) =>
    otherChanges.find((item) => item.kind === otherKind)?.summary ?? "";
  const dependencyLabels = Array.from(
    new Set([
      ...codeFiles
        .map((file) => file.path)
        .filter((path): path is string => Boolean(path)),
      ...proposedScreens
        .map((screen) => `${screen.name ?? "Screen"}${screen.route ? ` (${screen.route})` : ""}`)
        .filter(Boolean),
    ])
  );
  const affectedArtefacts: string[] = [
    changeSummary("design") ? `Design: ${changeSummary("design")}` : "",
    changeSummary("uml") ? `UMLs: ${changeSummary("uml")}` : "",
    changeSummary("stories") ? `User stories: ${changeSummary("stories")}` : "",
    changeSummary("tests") ? `Tests: ${changeSummary("tests")}` : "",
    changeSummary("release") ? `Release notes: ${changeSummary("release")}` : "",
  ].filter(Boolean);

  return (
    <div className="settings-page ws-change-detail">
      {(qaBusy || demoBuildBusy) && <AutoRefresh intervalMs={2500} />}
      <div className="row" style={{ marginBottom: 10 }}>
        <Link href={`/requests/${request.id}`} className="small muted">
          ← {request.title}
        </Link>
        <div className="spacer" />
        <Link href="/dashboard" className="small muted">
          Workspace
        </Link>
      </div>

      <header className="page-head" style={{ marginBottom: 24 }}>
        <div className="row" style={{ gap: 12 }}>
          <div>
            <p className="eyebrow" style={{ margin: 0 }}>Proposed change</p>
            <h1 style={{ margin: "4px 0 0" }}>{featureChangeKindLabel(kind)}</h1>
          </div>
        </div>
      </header>

      {fallbackMode && change && (
        <div className="notice" role="status" style={{ marginBottom: 14 }}>
          <strong>Draft — deterministic fallback.</strong> No AI provider was available for this output (or the
          model failed). It is derived from the request and synced baseline without model review. Verify every
          statement before sharing, approving or implementing.
        </div>
      )}

      {(featureEnvUrl || baselineEnvUrl || latestFeatureEnvironment) && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>Live environments</h2>
              <p className="muted small" style={{ margin: "4px 0 0" }}>
                Traverse the live baseline demo and the live feature demo built from the proposed code.
              </p>
            </div>
          </div>
          <div className="panel-body stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {baselineEnvUrl && (
                <a href={baselineEnvUrl} target="_blank" rel="noreferrer" className="btn secondary small">
                  Open live baseline demo ↗
                </a>
              )}
              {featureEnvUrl && (
                <a href={featureEnvUrl} target="_blank" rel="noreferrer" className="btn small">
                  Open live feature demo ↗
                </a>
              )}
              {featureEnvironment && (
                <span className="small muted mono">
                  {featureEnvironment.branch} · {featureEnvironment.commitSha.slice(0, 7)}
                </span>
              )}
            </div>
            {!featureEnvUrl && latestFeatureEnvironment && (
              <p className="small muted" style={{ margin: 0 }}>
                {latestFeatureEnvironment.status === "error"
                  ? `Feature version failed: ${latestFeatureEnvironment.error || latestFeatureEnvironment.summary}`
                  : latestFeatureEnvironment.summary || "Feature version is being built…"}
              </p>
            )}
            {kind === "design" && proposedScreens.length > 0 && (baselineEnvUrl || featureEnvUrl) && (
              <div className="stack" style={{ gap: 8 }}>
                {proposedScreens.slice(0, 6).map((screen, index) => {
                  const route = (screen.route || "/").startsWith("/") ? (screen.route || "/") : "/";
                  const beforeRoute =
                    typeof screen.beforeRoute === "string" && screen.beforeRoute.startsWith("/")
                      ? screen.beforeRoute
                      : route;
                  const afterRoute =
                    typeof screen.afterRoute === "string" && screen.afterRoute.startsWith("/")
                      ? screen.afterRoute
                      : route;
                  return (
                    <div key={`${screen.name ?? index}`} className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <strong className="small">{screen.name ?? "Screen"}</strong>
                      <span className="small muted mono">{route}</span>
                      {baselineEnvUrl && (
                        <a
                          href={`${baselineEnvUrl.replace(/\/$/, "")}${beforeRoute}`}
                          target="_blank"
                          rel="noreferrer"
                          className="badge mono"
                        >
                          Before ↗
                        </a>
                      )}
                      {featureEnvUrl && (
                        <a
                          href={`${featureEnvUrl.replace(/\/$/, "")}${afterRoute}`}
                          target="_blank"
                          rel="noreferrer"
                          className="badge mono"
                        >
                          After ↗
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {kind === "code" && (
        <section className="panel" id="implementation" style={{ marginBottom: 14 }}>
          <div className="panel-head">
            <div>
              <h2>Implement this code proposal</h2>
              <p className="small muted" style={{ margin: "4px 0 0" }}>
                Pushes the exact proposed files to a new branch and opens a PR. It never pushes to the default branch and never merges — the PR waits for review and testing.
              </p>
            </div>
          </div>
          <div className="panel-body stack" style={{ gap: 10 }}>
            {implementError && (
              <div className="notice" role="status">
                {implementError}
              </div>
            )}
            {!codeCanImplement && change && (
              <p className="small error-text" style={{ margin: 0 }}>
                This code proposal does not have complete replacement files for every changed path yet. Regenerate the proposal before implementing it.
              </p>
            )}
            {demoBuildBusy ? (
              <p className="small" style={{ margin: 0 }}>
                Pushing code proposal v{codeVersion} to GitHub and opening a PR… This page refreshes automatically.
              </p>
            ) : implementationStale ? (
              <>
                <p className="small" style={{ margin: 0 }}>
                  <strong>Implementation out of date.</strong> The code proposal is now v{codeVersion}, but PR #{demoBuild?.prNumber} implemented v{demoBuild?.codeVersion ?? 0}. Implement the updated proposal to unlock testing again.
                </p>
                <form action={startDemoBuild}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button className="btn small" type="submit" disabled={!codeCanImplement}>
                    Implement
                  </button>
                </form>
              </>
            ) : implementationReady && demoBuild ? (
              <>
                <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <span className={`badge${implementationVerified ? " ok" : ""}`}>
                    {implementationVerified ? "Verified" : "Implemented"}
                  </span>
                  <strong className="small">PR #{demoBuild.prNumber}</strong>
                  <span className="small muted">{prReview?.label ?? "Waiting for PR review"}</span>
                  {prReview?.checks && (
                    <span
                      className="small muted"
                      style={{ color: prReview.checks.state === "failing" ? "#B42318" : undefined }}
                    >
                      {prReview.checks.label}
                    </span>
                  )}
                  {demoBuild.codeVersion > 0 && (
                    <span className="small muted">Code proposal v{demoBuild.codeVersion}</span>
                  )}
                </div>
                <p className="small" style={{ margin: 0, display: "flex", gap: 12, flexWrap: "wrap" }}>
                  {demoBuild.prUrl && (
                    <a href={demoBuild.prUrl} target="_blank" rel="noreferrer">
                      Open PR #{demoBuild.prNumber} ↗
                    </a>
                  )}
                  {demoBuild.previewUrl && (
                    <a href={demoBuild.previewUrl} target="_blank" rel="noreferrer">
                      Open feature preview ↗
                    </a>
                  )}
                </p>
                <p className="small muted" style={{ margin: 0 }}>
                  Branch <code>{demoBuild.branch}</code>
                  {demoBuild.commitSha ? (
                    <>
                      {" "}· commit <code>{demoBuild.commitSha.slice(0, 7)}</code>
                    </>
                  ) : null}
                  {" "}·{" "}
                  {implementationVerified
                    ? "UX tests passed and PR checks are not failing — ready for human review/merge."
                    : "waiting for PR review and UX testing."}
                </p>
                {prReview?.state === "changes_requested" && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    Changes were requested on this PR. Update the code proposal, press Implement again, and re-run UX tests before this can be verified.
                  </p>
                )}
                {prReview?.checks.state === "failing" && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    PR checks are failing: {prReview.checks.failing.slice(0, 4).join(", ")}. Fix the PR / proposal before this can be verified.
                  </p>
                )}
                {demoBuild.error && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    {demoBuild.error}
                  </p>
                )}
                <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <Link href={`/requests/${request.id}/changes/tests#qa-run`} className="btn small">
                    Go to testing
                  </Link>
                  <span className="small muted">
                    {qaRun?.target === "implementation"
                      ? qaRun.status === "passed"
                        ? "UX tests passed"
                        : qaRun.status === "failed"
                          ? "UX tests failed — review the results"
                          : qaRun.status === "error"
                            ? `UX tests error: ${qaRun.error || qaRun.summary}`
                            : "UX tests running…"
                      : "UX tests not run yet"}
                  </span>
                </div>
              </>
            ) : (
              <>
                <p className="small muted" style={{ margin: 0 }}>
                  Not implemented yet. Press <strong>Implement</strong> to push code proposal v{codeVersion} to a branch and open a PR. Testing stays locked until this completes.
                </p>
                {demoBuild?.status === "error" && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    {demoBuild.error || demoBuild.summary || "Implementation failed."}
                  </p>
                )}
                <form action={startDemoBuild}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button
                    className="btn small"
                    type="submit"
                    disabled={!codeCanImplement || (demoBuildBusy ?? false)}
                  >
                    Implement
                  </button>
                </form>
              </>
            )}
          </div>
        </section>
      )}

      {kind === "code" && (
        <section className="panel ws-jira-handoff" style={{ marginBottom: 8 }}>
          <div className="panel-head">
            <h2>Jira handoff</h2>
          </div>
          <div className="panel-body">
            <div className="ws-jira-grid">
              <div>
                <span className="ws-ba-label">Development size</span>
                <strong className="ws-jira-size">{devSize}</strong>
                <p className="small muted" style={{ margin: "4px 0 0" }}>
                  {codeFiles.length} file{codeFiles.length === 1 ? "" : "s"}
                  {changedLineCount > 0 ? ` · ~${changedLineCount} line${changedLineCount === 1 ? "" : "s"} changed` : ""}
                </p>
              </div>
              <div>
                <span className="ws-ba-label">Testing size</span>
                <strong className="ws-jira-size">{testSize}</strong>
                <p className="small muted" style={{ margin: "4px 0 0" }}>
                  {acceptanceCriteria.length} acceptance criteria
                  {changeSummary("tests") ? ` · ${changeSummary("tests")}` : ""}
                </p>
              </div>
              <div>
                <span className="ws-ba-label">Dependencies</span>
                {dependencyLabels.length > 0 ? (
                  <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                    {dependencyLabels.slice(0, 8).map((dep) => (
                      <li key={dep} style={{ overflowWrap: "anywhere" }}>{dep}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="small muted" style={{ margin: "4px 0 0" }}>None identified</p>
                )}
              </div>
              <div>
                <span className="ws-ba-label">What else is affected</span>
                {affectedArtefacts.length > 0 ? (
                  <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                    {affectedArtefacts.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="small muted" style={{ margin: "4px 0 0" }}>Nothing else identified</p>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {!change && !latestDemo ? (
        <section className="panel">
          <div className="panel-body">
            <p className="small muted" style={{ margin: 0 }}>
              Nothing was generated for this change yet.
            </p>
          </div>
        </section>
      ) : (
        <>
          {kind === "code" && (
            <section className="panel">
              <div className="panel-head">
                <h2>Before vs proposed</h2>
                {allProposedCode.trim() && (
                  <CopyButton
                    text={allProposedCode}
                    label="Copy all code"
                    className="btn secondary small"
                  />
                )}
              </div>
              <div className="panel-body stack">
                {codeFiles.length === 0 ? (
                  <p className="small muted" style={{ margin: 0 }}>
                    No matching baseline file paths were found for this request.
                  </p>
                ) : (
                  <div className="ws-beforeafter-list">
                    {codeFiles.map((file, index) => {
                      const isNew = file.action === "new";
                      const hunks = Array.isArray(file.hunks) ? file.hunks : [];
                      const proposedCode = proposedFileText(file);
                      const changedLines = hunks.reduce(
                        (total, hunk) =>
                          total +
                          (hunk.after ?? []).filter((line) => line.added).length +
                          (hunk.before ?? []).filter((line) => line.removed).length,
                        0
                      );
                      return (
                        <details
                          key={`${file.path ?? index}`}
                          className="ws-code-file ws-code-file-collapsible"
                        >
                          <summary className="ws-code-summary">
                            <span className="ws-code-chevron" aria-hidden>▸</span>
                            <span className="ws-code-summary-main">
                              <span className="ws-code-summary-row">
                                <span className="mono small ws-code-summary-path">
                                  {file.path}
                                </span>
                                <span className={`badge${isNew ? " ok" : ""}`}>
                                  {isNew ? "new file" : "update"}
                                </span>
                                {changedLines > 0 && (
                                  <span className="small muted">
                                    {changedLines} line{changedLines === 1 ? "" : "s"} changed
                                  </span>
                                )}
                              </span>
                              <span className="ws-code-summary-note">
                                {file.change || "Update this file for the requested change."}
                              </span>
                            </span>
                            <CopyButton
                              text={proposedCode}
                              label="Copy code"
                              className="btn secondary small ws-code-copy"
                            />
                          </summary>
                          <div className="ws-code-body">
                            <p className="small muted" style={{ margin: "10px 0" }}>
                              {file.change || "Update this file for the requested change."}
                            </p>
                            {hunks.length > 0 ? (
                              hunks.map((hunk, hunkIndex) => (
                                <div key={hunkIndex} className="ws-code-hunk">
                                  <div className="ws-code-pane">
                                    <span className="ws-ba-label">Before · existing baseline code</span>
                                    <pre className="ws-code-block">
                                      {(hunk.before ?? []).map((line, i) => (
                                        <span
                                          key={i}
                                          className={line.removed ? "ws-code-line removed" : "ws-code-line"}
                                        >
                                          <span className="ws-code-num">{line.line ?? i + 1}</span>
                                          <span className="ws-code-text">{line.text}</span>
                                        </span>
                                      ))}
                                    </pre>
                                  </div>
                                  <div className="ws-code-pane">
                                    <span className="ws-ba-label">After · proposed code</span>
                                    <pre className="ws-code-block ws-code-after">
                                      {(hunk.after ?? []).length > 0 ? (
                                        (hunk.after ?? []).map((line, i) => (
                                          <span
                                            key={i}
                                            className={line.added ? "ws-code-line added" : "ws-code-line"}
                                          >
                                            <span className="ws-code-num">{line.line ?? i + 1}</span>
                                            <span className="ws-code-text">{line.text}</span>
                                          </span>
                                        ))
                                      ) : (
                                        <span className="ws-code-line">
                                          <span className="ws-code-text muted">
                                            (block removed)
                                          </span>
                                        </span>
                                      )}
                                    </pre>
                                  </div>
                                </div>
                              ))
                            ) : (
                              <div className="ws-beforeafter-row">
                                <div className="ws-ba-side">
                                  <span className="ws-ba-label">Before</span>
                                  <p className="small muted" style={{ margin: 0 }}>
                                    {isNew
                                      ? "File does not exist in the baseline snapshot."
                                      : `Existing file in the baseline snapshot${sourceSha ? ` (${sourceSha.slice(0, 7)})` : ""}.`}
                                  </p>
                                </div>
                                <div className="ws-ba-arrow" aria-hidden>→</div>
                                <div className="ws-ba-side ws-ba-after">
                                  <span className="ws-ba-label">After · {isNew ? "new file" : "update"}</span>
                                  <p className="small" style={{ margin: 0 }}>
                                    {file.change || "Update this file for the requested change."}
                                  </p>
                                </div>
                              </div>
                            )}
                          </div>
                        </details>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {kind === "code" && developerPrompt && (
            <section className="panel" id="developer-prompt">
              <div className="panel-head">
                <div>
                  <h2>Prompt for developer</h2>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    Copy this into your coding agent to apply the proposed change.
                  </p>
                </div>
                <CopyButton text={developerPrompt} label="Copy prompt" className="btn small" />
              </div>
              <div className="panel-body">
                <pre className="ws-dev-prompt">{developerPrompt}</pre>
              </div>
            </section>
          )}

          {kind === "design" && (
            <>
              <section className="panel">
                <div className="panel-head">
                  <h2>Before vs proposed design</h2>
                </div>
                <div className="panel-body stack">
                  {proposedScreens.length === 0 ? (
                    <p className="small muted" style={{ margin: 0 }}>
                      {couldNotGenerateReason
                        ? `Could not generate — ${couldNotGenerateReason}`
                        : notFoundMessage || "No screen changes were proposed."}
                    </p>
                  ) : (
                    <div className="ws-beforeafter-list">
                      {proposedScreens.map((screen, index) => {
                        const before =
                          baselineStates.find(
                            (state) =>
                              (screen.baselineId && state.id === screen.baselineId) ||
                              (Boolean(screen.route) && state.route === screen.route)
                          ) ?? null;
                        const shot = before?.id
                          ? baselineShots.find((state) => state.id === before.id) ?? null
                          : null;
                        const screenNameAndRoute = `${screen.name ?? ""} ${screen.route ?? before?.route ?? ""}`.toLowerCase();
                        const isLogin = /login|sign[ -]?in/.test(screenNameAndRoute);
                        const reqText = `${request.title} ${request.description}`.toLowerCase();
                        const removeDemo =
                          /\b(remove|removing|don'?t want|do not want|hide|no longer|disable|get rid)\b/.test(reqText) &&
                          /demo/.test(reqText);
                        const primary = designTokens.primary || "#0B0B0B";
                        const font = designTokens.fonts?.[0] || "ui-sans-serif, system-ui, sans-serif";
                        const radius = designTokens.radius || "10px";
                        const brand = designTokens.brandName || "App";
                        const innerRadius = `calc(${radius} / 1.4)`;
                        const screenChanges = Array.isArray(screen.changes) ? screen.changes : [];
                        const afterShot =
                          (screen.route && proposedShots[screen.route]) ||
                          (screen.name && proposedShots[screen.name]) ||
                          "";
                        const beforeShot =
                          (screen.route && proposedBeforeShots[screen.route]) ||
                          (screen.name && proposedBeforeShots[screen.name]) ||
                          shot?.screenshot ||
                          "";
                        const isNewScreen = screen.change === "new" || !before;
                        const isWishlistScreen = /wishlist|saved\s+(items?|offers?)/i.test(
                          `${screen.name} ${screen.route} ${screenChanges.join(" ")}`
                        );
                        const flowText = `${screen.name ?? ""} ${screen.route ?? ""} ${screenChanges.join(" ")} ${request.title} ${request.description}`.toLowerCase();
                        const isCheckoutFlow =
                          /checkout|guest|payment|paystack|cart/.test(flowText);
                        const isBehaviouralFlow =
                          !isNewScreen &&
                          (isCheckoutFlow ||
                            /\b(add|allow|support|enable|require|filter|notification|status|flow|tracking)\b/.test(
                              flowText
                            ));
                        return (
                          <div key={`${screen.name ?? index}`} className="ws-beforeafter-row">
                            <div className="ws-ba-side">
                              <span className="ws-ba-label">Before - baseline screen</span>
                              {beforeShot ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={beforeShot}
                                  alt={`${before?.name ?? "Baseline screen"} baseline`}
                                  className="ws-ba-shot"
                                />
                              ) : (
                                <div className="ws-ba-shot ws-mock-missing">Could not generate</div>
                              )}
                            </div>
                            <div className="ws-ba-arrow" aria-hidden>{"\u2192"}</div>
                            <div className="ws-ba-side">
                              <span className="ws-ba-label">After - proposed design</span>
                              <div className="ws-mock-frame">
                                <div className="ws-mock-bar">
                                  <span className="ws-mock-dot" />
                                  <span className="ws-mock-dot" />
                                  <span className="ws-mock-dot" />
                                  <span className="ws-mock-url">{screen.route || before?.route || "/"}</span>
                                </div>
                                {afterShot ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={afterShot}
                                    alt={`${screen.name ?? "Screen"} proposed design`}
                                    className="ws-mock-real-shot"
                                  />
                                ) : (
                                  <div className="ws-mock-missing" style={{ padding: 28, textAlign: "center" }}>
                                    <strong>Could not generate</strong>
                                    <p className="small muted" style={{ margin: "6px 0 0" }}>
                                      {couldNotGenerateReason ||
                                        "The proposed after preview could not be generated for this screen."}
                                    </p>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              {designSystem.affected && (
                <section className="panel">
                  <div className="panel-head">
                    <h2>Design system impact</h2>
                  </div>
                  <div className="panel-body stack">
                    <p className="small" style={{ margin: 0 }}>
                      Design-system review is required for this change.
                    </p>
                    {Array.isArray(designSystem.components) && designSystem.components.length > 0 && (
                      <p className="small" style={{ margin: 0 }}>
                        <strong>Components:</strong> {designSystem.components.join(", ")}
                      </p>
                    )}
                    {Array.isArray(designSystem.tokens) && designSystem.tokens.length > 0 && (
                      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                        {designSystem.tokens.map((token, i) => (
                          <li key={i}>{token}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              )}
            </>
          )}


          {kind === "uml" && (
            <>
              {umlPairs.length === 0 ? (
                <section className="panel">
                  <div className="panel-body">
                    <p className="small muted" style={{ margin: 0 }}>
                      {couldNotGenerateMessage
                        ? `Could not generate — ${couldNotGenerateMessage}`
                        : notFoundMessage || "No existing baseline diagrams matched this request."}
                    </p>
                  </div>
                </section>
              ) : (
                umlPairs.map((pair, index) => (
                  <section key={index} className="panel">
                    <div className="panel-head">
                      <h2>{pair.label} ? before vs after</h2>
                    </div>
                    <div className="panel-body ws-uml-compare">
                      <div className="ws-uml-compare-col">
                        <span className="ws-ba-label">Before ? baseline</span>
                        <UmlViewer
                          diagrams={[
                            {
                              kind: `before-${index}`,
                              label: pair.before?.label || pair.label || "Baseline diagram",
                              source: pair.before?.source || "",
                              notes: pair.before?.notes || "",
                            },
                          ]}
                        />
                      </div>
                      <div className="ws-uml-compare-col">
                        <span className="ws-ba-label">After ? proposed</span>
                        <UmlViewer
                          diagrams={[
                            {
                              kind: `after-${index}`,
                              label: pair.after?.label || pair.label || "Proposed diagram",
                              source: pair.after?.source || "",
                              notes: pair.after?.notes || "",
                            },
                          ]}
                        />
                      </div>
                    </div>
                  </section>
                ))
              )}
            </>
          )}

          {kind === "demo" && (
            <>
              {featureEnvUrl ? (
                <section className="panel" style={{ marginBottom: 14 }}>
                  <div className="panel-head">
                    <div>
                      <h2>Live demo — running on a branch</h2>
                      <p className="small muted" style={{ margin: 0 }}>
                        This is the real app with this request applied, deployed to its own preview branch
                        {featureEnvironment
                          ? ` (${featureEnvironment.branch} · ${featureEnvironment.commitSha.slice(0, 7)})`
                          : ""}
                        . Click through it live.
                      </p>
                    </div>
                    <a
                      className="btn small"
                      href={featureEnvUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open live demo ↗
                    </a>
                  </div>
                  <div className="panel-body stack" style={{ paddingTop: 0, gap: 8 }}>
                    <p className="small" style={{ margin: 0 }}>
                      <strong>Live URL:</strong>{" "}
                      <a className="mono" href={featureEnvUrl} target="_blank" rel="noreferrer">
                        {featureEnvUrl}
                      </a>
                    </p>
                    <p className="small muted" style={{ margin: 0 }}>
                      The live app opens in its own browser tab so its own security policy and
                      login state apply. Use the button above or this link to click through the
                      real branch deployment.
                    </p>
                  </div>
                </section>
              ) : (
                <section className="panel" style={{ marginBottom: 14 }}>
                  <div className="panel-head">
                    <div>
                      <h2>Live demo</h2>
                    </div>
                  </div>
                  <div className="panel-body">
                    <p className="small muted" style={{ margin: 0 }}>
                      The live branch demo is not running yet. It is created automatically
                      when the proposed code has complete files and the preview environment
                      finishes building. Use Design → Rebuild to retry.
                    </p>
                  </div>
                </section>
              )}
              {latestDemo && (
                <section className="panel" style={{ marginBottom: 14 }}>
                  <div className="panel-head">
                    <div>
                      <h2>Snapshot reference · v{latestDemo.version}</h2>
                      <p className="small muted" style={{ margin: 0 }}>
                        Static screenshot preview from the baseline capture plus this
                        request&apos;s intended changes. Evidence only — use the live demo
                        above to click the real app.
                      </p>
                    </div>
                    <a
                      className="btn small secondary"
                      href={`/api/feature-demos/${request.id}?v=${latestDemo.version}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open snapshot ↗
                    </a>
                  </div>
                  <div className="panel-body" style={{ paddingTop: 0 }}>
                    <iframe
                      key={latestDemo.version}
                      title={`Snapshot reference v${latestDemo.version}: ${request.title}`}
                      src={`/api/feature-demos/${request.id}?v=${latestDemo.version}&embed=1`}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                      style={{
                        width: "100%",
                        height: 680,
                        border: "1px solid #e6e6e6",
                        borderRadius: 8,
                        background: "#fff",
                      }}
                    />
                  </div>
                </section>
              )}
            </>
          )}

          {kind === "tests" && (
            <section className="panel" id="qa-run">
              <div className="panel-head">
                <div>
                  <h2>Implementation UX tests</h2>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    Run Playwright against the implemented feature preview; every UX check is recorded as passed or failed.
                  </p>
                </div>
                <form action={startFeatureQa}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button
                    className="btn small"
                    type="submit"
                    disabled={!implementationReady || qaBusy}
                    title={!implementationReady ? "Press Implement on the Code proposal first" : undefined}
                  >
                    {qaBusy
                      ? "Tests running..."
                      : qaRun?.target === "implementation"
                        ? "Run tests again"
                        : "Run tests"}
                  </button>
                </form>
              </div>
              <div className="panel-body stack">
                {testsError && (
                  <div className="notice" role="status">
                    {testsError}
                  </div>
                )}
                {!implementationReady ? (
                  <div className="stack" style={{ gap: 6 }}>
                    <p className="small" style={{ margin: 0 }}>
                      <strong>Testing is locked.</strong>{" "}
                      {demoBuildBusy
                        ? "The implementation is running ? tests unlock as soon as the code is pushed to a PR."
                        : implementationStale
                          ? "The code proposal changed since the last implementation ? press Implement on the Code proposal again."
                          : demoBuild?.status === "error"
                            ? "The last implementation failed ? fix it from the Code proposal."
                            : "Press Implement on the Code proposal first. This button unlocks only after the code has been pushed to a branch and PR."}
                    </p>
                    {demoBuild?.error && !demoBuildBusy && (
                      <p className="small error-text" style={{ margin: 0 }}>
                        {demoBuild.error}
                      </p>
                    )}
                    <div>
                      <Link href={`/requests/${request.id}/changes/code#implementation`} className="btn secondary small">
                        Go to code proposal
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                    <span className={`badge${implementationVerified ? " ok" : ""}`}>
                      {implementationVerified ? "Verified" : "Implementation ready"}
                    </span>
                    <span className="small">PR #{demoBuild?.prNumber}</span>
                    <span className="small muted">{prReview?.label ?? "Waiting for PR review"}</span>
                    {prReview?.checks && (
                      <span
                        className="small muted"
                        style={{ color: prReview.checks.state === "failing" ? "#B42318" : undefined }}
                      >
                        {prReview.checks.label}
                      </span>
                    )}
                    {demoBuild?.prUrl && (
                      <a className="small" href={demoBuild.prUrl} target="_blank" rel="noreferrer">
                        Open PR ?
                      </a>
                    )}
                    {demoBuild?.previewUrl && (
                      <a className="small" href={demoBuild.previewUrl} target="_blank" rel="noreferrer">
                        Open feature preview ?
                      </a>
                    )}
                  </div>
                )}
                {implementationStale && demoBuild?.prUrl && (
                  <p className="small" style={{ margin: 0 }}>
                    <a href={demoBuild.prUrl} target="_blank" rel="noreferrer">
                      Previous PR #{demoBuild.prNumber} ?
                    </a>
                  </p>
                )}
                {qaBusy && (
                  <p className="small muted" style={{ margin: 0 }}>
                    Playwright is opening the implemented feature preview in Chromium and running UX checks?
                  </p>
                )}
                {qaRun?.target === "implementation" && qaRun.status === "error" && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    {qaRun.error || qaRun.summary}
                  </p>
                )}
                {qaRun?.target === "implementation" && (qaRun.status === "passed" || qaRun.status === "failed") && (
                  <>
                    <p className="small" style={{ margin: 0, fontWeight: 550 }}>
                      {qaRun.summary}
                    </p>
                    {qaResults.length > 0 && (
                      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                        {qaResults.map((check, index) => {
                          const passed = String(check.status || "").toLowerCase() === "passed";
                          return (
                            <li key={index}>
                              <strong style={{ color: passed ? "#027A48" : "#B42318" }}>
                                {passed ? "PASS" : "FAIL"}
                              </strong>{" "}
                              {check.name}
                              {check.detail ? ` ? ${check.detail}` : ""}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {qaScenarioResults.length > 0 && (
                      <div>
                        <strong className="small">Scenarios</strong>
                        <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                          {qaScenarioResults.map((scenario, index) => {
                            const state = String(scenario.status || "");
                            const label = state === "passed" ? "PASS" : state === "failed" ? "FAIL" : "REVIEW";
                            const color = state === "passed" ? "#027A48" : state === "failed" ? "#B42318" : "#B54708";
                            return (
                              <li key={index}>
                                <strong style={{ color }}>{label}</strong>{" "}
                                {scenario.key ? `[${scenario.key}] ` : ""}
                                {scenario.name}
                                {scenario.detail ? ` ? ${scenario.detail}` : ""}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                    {qaRun.screenshot && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={qaRun.screenshot}
                        alt="Implementation UX test capture"
                        className="ws-release-image"
                        style={{ maxWidth: 520 }}
                      />
                    )}
                    {qaRun.liveQaPrompt && (
                      <div>
                        <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 8 }}>
                          <strong>UX test report</strong>
                          <div className="spacer" />
                          <CopyButton
                            text={qaRun.liveQaPrompt}
                            label="Copy test report"
                            className="btn secondary small"
                          />
                        </div>
                        <pre className="ws-dev-prompt">{qaRun.liveQaPrompt}</pre>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
          )}

          {["stories", "tests", "release", "bugs"].includes(kind) && change?.content && (
            <section className="panel">
              <div className="panel-body stack">
                {kind === "bugs" && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {riskItems.length === 0 ? (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "4px 10px",
                          borderRadius: 999,
                          fontSize: 12,
                          fontWeight: 600,
                          background: "#ECFDF3",
                          color: "#027A48",
                          border: "1px solid #ABEFC6",
                        }}
                      >
                        No risks remaining
                      </span>
                    ) : (
                      riskItems.map((risk, index) => {
                        const severity = (risk.severity || "medium").toLowerCase();
                        const palette =
                          severity === "high"
                            ? { bg: "#FEE4E2", fg: "#B42318", border: "#FECDCA" }
                            : severity === "low"
                              ? { bg: "#F2F4F7", fg: "#344054", border: "#D0D5DD" }
                              : { bg: "#FFFAEB", fg: "#B54708", border: "#FEDF89" };
                        return (
                          <span
                            key={index}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              padding: "4px 10px",
                              borderRadius: 999,
                              fontSize: 12,
                              fontWeight: 600,
                              background: palette.bg,
                              color: palette.fg,
                              border: `1px solid ${palette.border}`,
                            }}
                          >
                            {severity === "high"
                              ? "High risk"
                              : severity === "low"
                                ? "Low risk"
                                : "Medium risk"}
                            <span style={{ fontWeight: 500 }}>· {risk.title}</span>
                          </span>
                        );
                      })
                    )}
                  </div>
                )}
                {kind === "tests" && (
                  <span
                    style={{
                      display: "inline-flex",
                      alignSelf: "flex-start",
                      padding: "4px 10px",
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 600,
                      background: "#EFF8FF",
                      color: "#175CD3",
                      border: "1px solid #B2DDFF",
                    }}
                  >
                    UX Playwright · click, type and upload like a customer
                  </span>
                )}
                {kind === "stories" && (
                  <span
                    style={{
                      display: "inline-flex",
                      alignSelf: "flex-start",
                      padding: "4px 10px",
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 600,
                      background: "#F4F3FF",
                      color: "#5925DC",
                      border: "1px solid #D9D6FE",
                    }}
                  >
                    UX-first stories · concrete customer clicks
                  </span>
                )}
                {kind === "release" && releaseImages.length > 0 && (
                  <div className="ws-release-images">
                    {releaseImages.map((image, index) => (
                      <figure key={index} className="ws-release-figure">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={image.src}
                          alt={image.label || "Release note image"}
                          className="ws-release-image"
                        />
                        <figcaption className="small muted">
                          {image.label}
                          {image.caption ? ` - ${image.caption}` : ""}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
                <MarkdownView content={change.content} />
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
