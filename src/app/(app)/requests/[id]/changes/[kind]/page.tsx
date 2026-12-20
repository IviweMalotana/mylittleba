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
  change?: string;
  purpose?: string;
  changes?: string[];
  states?: string[];
  baselineId?: string;
}

export default async function RequestChangePage(props: {
  params: Promise<{ id: string; kind: string }>;
  searchParams?: Promise<{ demoVersion?: string }>;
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
      brd: { select: { acceptanceCriteria: true } },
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
    kind === "design"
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
  const latestDemo =
    kind === "demo"
      ? await db.featureDemo.findFirst({
          where: { requestId: request.id, companyId: user.companyId },
          orderBy: { version: "desc" },
          select: { version: true, createdAt: true, sourceSha: true, summary: true },
        })
      : null;

  const data = parseJson<Record<string, unknown>>(change?.dataJson, {});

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
        hunks?: Array<{
          start?: number;
          blockRemoved?: boolean;
          before?: Array<{ line?: number; text?: string; removed?: boolean }>;
          after?: Array<{ line?: number; text?: string; added?: boolean }>;
        }>;
      }>)
    : [];
  const codeSteps = Array.isArray(data.steps) ? (data.steps as unknown[]).map(String) : [];
  const acceptanceCriteria = parseJson<string[]>(request.brd?.acceptanceCriteria, []);
  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { appBaseUrl: true, appLoginPath: true },
  });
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
  const designSystem = (data.designSystem ?? {}) as {
    affected?: boolean;
    components?: string[];
    tokens?: string[];
  };
  const proposedShots = (data.proposedShots && typeof data.proposedShots === "object"
    ? data.proposedShots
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
    kind === "tests"
      ? await db.featureQaRun.findFirst({
          where: { requestId: request.id, companyId: user.companyId },
          orderBy: { createdAt: "desc" },
        })
      : null;
  const qaResults = qaRun
    ? parseJson<Array<{ name?: string; status?: string; detail?: string }>>(qaRun.resultsJson, [])
    : [];
  const qaBusy = Boolean(qaRun && (qaRun.status === "queued" || qaRun.status === "running"));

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
                      return (
                        <div key={`${file.path ?? index}`} className="ws-code-file">
                          <div className="row" style={{ gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                            <span className="mono small" style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                              {file.path}
                            </span>
                            <span className="small muted">
                              {isNew ? "new file" : "update"}
                            </span>
                          </div>
                          <p className="small muted" style={{ margin: "4px 0 10px" }}>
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
              {selectedDemo && (
                <section className="panel" id="feature-demo">
                  <div className="panel-head">
                    <div>
                      <h2>Feature demo · v{selectedDemo.version}</h2>
                      <p className="small muted" style={{ margin: "4px 0 0" }}>
                        {latestBaseline
                          ? `Built from Baseline demo v${latestBaseline.version}.`
                          : "Built from the synced baseline snapshot."}{" "}
                        {selectedDemo.summary}
                      </p>
                    </div>
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      {latestBaseline && (
                        <a
                          className="btn secondary small"
                          href={`/api/baseline-demos?v=${latestBaseline.version}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Baseline demo v{latestBaseline.version} ↗
                        </a>
                      )}
                      <a
                        className="btn small"
                        href={`/api/feature-demos/${request.id}?v=${selectedDemo.version}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open feature demo v{selectedDemo.version} ↗
                      </a>
                    </div>
                  </div>
                  <div className="panel-body stack">
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      {demoVersions.slice(0, 12).map((demo) => (
                        <Link
                          key={demo.version}
                          href={`/requests/${request.id}/changes/design?demoVersion=${demo.version}`}
                          className={`btn small ${demo.version === selectedDemo.version ? "" : "secondary"}`}
                          title={demo.summary || `Feature demo v${demo.version}`}
                        >
                          v{demo.version}
                        </Link>
                      ))}
                      {demoVersions.length > 12 && (
                        <span className="small muted">
                          latest 12 of {demoVersions.length} versions
                        </span>
                      )}
                    </div>
                    <div id="demo-build" className="stack" style={{ gap: 8 }}>
                      <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        <form action={startDemoBuild}>
                          <input type="hidden" name="requestId" value={request.id} />
                          <button className="btn secondary small" type="submit" disabled={demoBuildBusy}>
                            {demoBuildBusy
                              ? "Building branch + PR..."
                              : demoBuild
                                ? "Rebuild branch + PR"
                                : "Push demo branch + open PR"}
                          </button>
                        </form>
                        {demoBuildBusy && (
                          <span className="small muted">
                            Writing the change to a separate branch and opening a pull request…
                          </span>
                        )}
                        {demoBuild && (demoBuild.branch || demoBuild.prUrl) && (
                          <span className="small muted">
                            {demoBuild.branch ? (
                              <>
                                Branch <span className="mono">{demoBuild.branch}</span>
                              </>
                            ) : null}
                            {demoBuild.prNumber && demoBuild.prUrl ? (
                              <>
                                {" "}·{" "}
                                <a href={demoBuild.prUrl} target="_blank" rel="noreferrer">
                                  PR #{demoBuild.prNumber} ↗
                                </a>
                              </>
                            ) : demoBuild.prUrl ? (
                              <>
                                {" "}·{" "}
                                <a href={demoBuild.prUrl} target="_blank" rel="noreferrer">
                                  Review branch ↗
                                </a>
                              </>
                            ) : null}
                            {demoBuild.previewUrl ? (
                              <>
                                {" "}·{" "}
                                <a href={demoBuild.previewUrl} target="_blank" rel="noreferrer">
                                  Preview ↗
                                </a>
                              </>
                            ) : null}
                          </span>
                        )}
                      </div>
                      {demoBuild?.status === "pushed" && demoBuild.summary && (
                        <p className="small muted" style={{ margin: 0 }}>
                          {demoBuild.summary}
                        </p>
                      )}
                      {demoBuild?.status === "error" && (
                        <p className="small error-text" style={{ margin: 0 }}>
                          {demoBuild.error || demoBuild.summary}
                        </p>
                      )}
                    </div>
                    <iframe
                      key={selectedDemo.version}
                      title={`Feature demo v${selectedDemo.version}: ${request.title}`}
                      src={`/api/feature-demos/${request.id}?v=${selectedDemo.version}&embed=1`}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                      style={{
                        width: "100%",
                        height: 620,
                        border: "1px solid #e6e6e6",
                        borderRadius: 8,
                        background: "#fff",
                      }}
                    />
                  </div>
                </section>
              )}
              <section className="panel">
                <div className="panel-head">
                  <h2>Before vs proposed design</h2>
                </div>
                <div className="panel-body stack">
                  {proposedScreens.length === 0 ? (
                    <p className="small muted" style={{ margin: 0 }}>
                      {notFoundMessage || "No screen changes were proposed."}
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
                              {shot?.screenshot ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={shot.screenshot}
                                  alt={`${before?.name ?? "Baseline screen"} baseline`}
                                  className="ws-ba-shot"
                                />
                              ) : (
                                <div className="ws-ba-shot ws-mock-missing">No baseline screenshot stored</div>
                              )}
                              <div className="small" style={{ fontWeight: 550 }}>
                                {before?.name ?? "No matching baseline screen"}
                              </div>
                              {before?.route && (
                                <div className="small muted mono">{before.route}</div>
                              )}
                              {before?.state && (
                                <p className="small muted" style={{ margin: "2px 0 0" }}>
                                  State: {before.state}
                                </p>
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
                                ) : !isNewScreen && shot?.screenshot && !isBehaviouralFlow ? (
                                  <>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={shot.screenshot}
                                      alt={`${before?.name ?? "Screen"} baseline screen retained`}
                                      className="ws-mock-real-shot"
                                    />
                                    <p className="small muted ws-mock-retained-note">
                                      Existing screen retained in its original style; only the
                                      listed change applies. No full redesign.
                                    </p>
                                    {screenChanges.length > 0 && (
                                      <div className="ws-mock-proposed-list">
                                        {screenChanges.slice(0, 4).map((line, i) => (
                                          <div key={i} className="ws-mock-proposed-item">
                                            <span className="ws-mock-step">{i + 1}</span>
                                            <span>{line}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </>
                                ) : isCheckoutFlow ? (
                                  <div className="ws-mock-app" style={{ fontFamily: font }}>
                                    <div className="ws-mock-top">
                                      <strong>{brand}</strong>
                                      <div className="ws-mock-nav">
                                        <span>Cart</span>
                                        <span>Checkout</span>
                                      </div>
                                    </div>
                                    <div className="ws-mock-steps">
                                      <span className="done">1 Cart</span>
                                      <span className="active" style={{ borderColor: primary }}>
                                        2 Details
                                      </span>
                                      <span>3 Payment</span>
                                    </div>
                                    <div className="ws-mock-checkout-grid">
                                      <div className="stack" style={{ gap: 8 }}>
                                        <div className="ws-mock-tile" style={{ borderRadius: radius }}>
                                          <span className="ws-mock-label">Contact</span>
                                          <div className="ws-mock-input" style={{ borderRadius: innerRadius }}>
                                            Email address
                                          </div>
                                          <div
                                            className="ws-mock-radio active"
                                            style={{ borderColor: primary, borderRadius: innerRadius }}
                                          >
                                            <span>Continue as guest</span>
                                            <small>No account needed</small>
                                          </div>
                                          <div className="ws-mock-radio" style={{ borderRadius: innerRadius }}>
                                            <span>Sign in to my account</span>
                                          </div>
                                        </div>
                                        <div className="ws-mock-tile" style={{ borderRadius: radius }}>
                                          <span className="ws-mock-label">Payment</span>
                                          <div
                                            className="ws-mock-radio active"
                                            style={{ borderColor: primary, borderRadius: innerRadius }}
                                          >
                                            <span>Paystack · Card, EFT, transfer</span>
                                          </div>
                                          <div className="ws-mock-input" style={{ borderRadius: innerRadius }}>
                                            Card number
                                          </div>
                                        </div>
                                      </div>
                                      <div className="ws-mock-tile" style={{ borderRadius: radius }}>
                                        <span className="ws-mock-label">Order summary</span>
                                        <div className="ws-mock-tile-line" />
                                        <div className="ws-mock-tile-sub" />
                                        <div className="ws-mock-total">
                                          <span>Total</span>
                                          <strong>R —</strong>
                                        </div>
                                        <div
                                          className="ws-mock-tile-btn"
                                          style={{ background: primary, borderRadius: innerRadius }}
                                        >
                                          Pay securely
                                        </div>
                                        <p className="small muted" style={{ margin: "6px 0 0" }}>
                                          Tracking link sent by email
                                        </p>
                                      </div>
                                    </div>
                                    <div
                                      className="ws-mock-banner"
                                      style={{ borderColor: primary, borderRadius: radius }}
                                    >
                                      Existing checkout style retained; guest details, Paystack payment
                                      and email tracking added.
                                    </div>
                                  </div>
                                ) : isBehaviouralFlow ? (
                                  <div className="ws-mock-app" style={{ fontFamily: font }}>
                                    <div className="ws-mock-top">
                                      <strong>{brand}</strong>
                                      <span>{screen.name}</span>
                                    </div>
                                    <div className="ws-mock-steps">
                                      <span className="done">Current</span>
                                      <span className="active" style={{ borderColor: primary }}>
                                        Proposed state
                                      </span>
                                    </div>
                                    <div className="ws-mock-tile" style={{ borderRadius: radius }}>
                                      <span className="ws-mock-label">Proposed change</span>
                                      <ul className="ws-mock-list">
                                        {screenChanges.slice(0, 5).map((line, i) => (
                                          <li key={i}>{line}</li>
                                        ))}
                                      </ul>
                                    </div>
                                    <div
                                      className="ws-mock-banner"
                                      style={{ borderColor: primary, borderRadius: radius }}
                                    >
                                      Existing screen style retained; only the proposed behaviour and
                                      states are added.
                                    </div>
                                  </div>
                                ) : isLogin ? (
                                  <div className="ws-mock-auth" style={{ fontFamily: font }}>
                                    <div className="ws-mock-card" style={{ borderRadius: radius }}>
                                      <div className="ws-mock-brand">{brand}</div>
                                      <h4>Sign in</h4>
                                      <p className="ws-mock-sub">Enter your details to continue.</p>
                                      <span className="ws-mock-label">Email</span>
                                      <div className="ws-mock-input" style={{ borderRadius: innerRadius }}>
                                        you@company.com
                                      </div>
                                      <span className="ws-mock-label">Password</span>
                                      <div className="ws-mock-input" style={{ borderRadius: innerRadius }}>
                                        Enter password
                                      </div>
                                      <div
                                        className="ws-mock-submit"
                                        style={{ background: primary, borderRadius: innerRadius }}
                                      >
                                        Sign in
                                      </div>
                                      {!removeDemo && (
                                        <div
                                          className="ws-mock-demo"
                                          style={{ borderColor: primary, borderRadius: innerRadius, color: primary }}
                                        >
                                          Explore the demo workspace
                                        </div>
                                      )}
                                      <div className="ws-mock-link">Forgot password?</div>
                                      <div className="ws-mock-foot">
                                        New here? <u>Create a workspace</u>
                                      </div>
                                    </div>
                                  </div>
                                ) : isWishlistScreen ? (
                                  <div className="ws-mock-app" style={{ fontFamily: font }}>
                                    <div className="ws-mock-top">
                                      <strong>{brand}</strong>
                                      <div className="ws-mock-nav">
                                        <span>Find an item</span>
                                        <span>How it works</span>
                                        <span>Track order</span>
                                      </div>
                                    </div>
                                    <div className="ws-mock-page-head">
                                      <div>
                                        <h4>Saved items</h4>
                                        <p className="ws-mock-sub">
                                          Offers you saved to review later.
                                        </p>
                                      </div>
                                      <span
                                        className="ws-mock-count"
                                        style={{ borderRadius: innerRadius }}
                                      >
                                        3 saved
                                      </span>
                                    </div>
                                    <div className="ws-mock-grid">
                                      {[1, 2, 3].map((item) => (
                                        <div
                                          key={item}
                                          className="ws-mock-tile"
                                          style={{ borderRadius: radius }}
                                        >
                                          <div className="ws-mock-thumb" />
                                          <div className="ws-mock-tile-line" />
                                          <div className="ws-mock-tile-sub" />
                                          <div
                                            className="ws-mock-tile-btn"
                                            style={{ background: primary, borderRadius: innerRadius }}
                                          >
                                            View offer
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                    <div
                                      className="ws-mock-banner"
                                      style={{ borderColor: primary, borderRadius: radius }}
                                    >
                                      Save offers while browsing; come back here any time.
                                    </div>
                                  </div>
                                ) : (
                                  <div className="ws-mock-app" style={{ fontFamily: font }}>
                                    <div className="ws-mock-top">
                                      <strong>{brand}</strong>
                                      <div className="ws-mock-nav">
                                        <span>Home</span>
                                        <span>Explore</span>
                                        <span>Account</span>
                                      </div>
                                    </div>
                                    <div className="ws-mock-page-head">
                                      <div>
                                        <h4>{screen.name}</h4>
                                        <p className="ws-mock-sub">{screen.purpose}</p>
                                      </div>
                                      <span
                                        className="ws-mock-count"
                                        style={{ background: primary, color: "#fff", borderRadius: innerRadius }}
                                      >
                                        Continue
                                      </span>
                                    </div>
                                    <div className="ws-mock-grid">
                                      {(screenChanges.length
                                        ? screenChanges
                                        : ["Primary content area", "Supporting details"]
                                      )
                                        .slice(0, 4)
                                        .map((line, i) => (
                                          <div
                                            key={i}
                                            className="ws-mock-tile"
                                            style={{ borderRadius: radius }}
                                          >
                                            <span className="ws-mock-label">{`Section ${i + 1}`}</span>
                                            <div className="ws-mock-tile-line" />
                                            <div className="ws-mock-tile-sub" />
                                            <p className="small muted" style={{ margin: "6px 0 0" }}>
                                              {line}
                                            </p>
                                          </div>
                                        ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                              {screenChanges.length > 0 && (
                                <details className="ws-mock-details">
                                  <summary className="small muted">
                                    What changes on this screen
                                  </summary>
                                  <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                                    {screenChanges.map((line, i) => (
                                      <li key={i}>{line}</li>
                                    ))}
                                  </ul>
                                </details>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <h2>Design system impact</h2>
                </div>
                <div className="panel-body stack">
                  <p className="small" style={{ margin: 0 }}>
                    {designSystem.affected
                      ? "Design-system review is required for this change."
                      : "No design-system token or component change is expected - the feature reuses the baseline tokens and components."}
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
            </>
          )}


          {kind === "uml" && (
            <>
              {umlPairs.length === 0 ? (
                <section className="panel">
                  <div className="panel-body">
                    <p className="small muted" style={{ margin: 0 }}>
                      No existing baseline diagrams matched this request.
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

          {kind === "demo" && latestDemo && (
            <section className="panel" style={{ marginBottom: 14 }}>
              <div className="panel-head">
                <div>
                  <h2>Feature demo · v{latestDemo.version}</h2>
                  <p className="small muted" style={{ margin: 0 }}>
                    Speculative app preview built from the baseline design snapshot plus
                    this request&apos;s intended changes. Not deployed code.
                  </p>
                </div>
                <a
                  className="btn small"
                  href={`/api/feature-demos/${request.id}?v=${latestDemo.version}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open demo ↗
                </a>
              </div>
              <div className="panel-body" style={{ paddingTop: 0 }}>
                <iframe
                  key={latestDemo.version}
                  title={`Feature demo v${latestDemo.version}: ${request.title}`}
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

          {kind === "tests" && (
            <section className="panel" id="qa-run">
              <div className="panel-head">
                <div>
                  <h2>QA on demo</h2>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    Run Playwright against the feature demo; results feed the live QA handoff.
                  </p>
                </div>
                <form action={startFeatureQa}>
                  <input type="hidden" name="requestId" value={request.id} />
                  <button className="btn small" type="submit" disabled={qaBusy}>
                    {qaBusy
                      ? "QA running..."
                      : qaRun
                        ? "Run QA again"
                        : "Start QA on demo"}
                  </button>
                </form>
              </div>
              <div className="panel-body stack">
                {qaBusy && (
                  <p className="small muted" style={{ margin: 0 }}>
                    Playwright is opening the feature demo in Chromium and running QA checks…
                  </p>
                )}
                {qaRun?.status === "error" && (
                  <p className="small error-text" style={{ margin: 0 }}>
                    {qaRun.error || qaRun.summary}
                  </p>
                )}
                {qaRun && (qaRun.status === "passed" || qaRun.status === "failed") && (
                  <>
                    <p className="small" style={{ margin: 0, fontWeight: 550 }}>
                      {qaRun.summary}
                    </p>
                    {qaResults.length > 0 && (
                      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                        {qaResults.map((check, index) => (
                          <li key={index}>
                            [{String(check.status || "").toUpperCase()}] {check.name}
                            {check.detail ? ` — ${check.detail}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                    {qaRun.screenshot && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={qaRun.screenshot}
                        alt="Demo QA capture"
                        className="ws-release-image"
                        style={{ maxWidth: 520 }}
                      />
                    )}
                    {qaRun.liveQaPrompt && (
                      <div>
                        <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 8 }}>
                          <strong>Live QA handoff</strong>
                          <div className="spacer" />
                          <CopyButton
                            text={qaRun.liveQaPrompt}
                            label="Copy live QA prompt"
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
