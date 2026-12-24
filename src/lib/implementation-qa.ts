import { db } from "./db";
import { decryptSecret } from "./crypto";
import {
  evaluateScenario,
  implementationRoutePaths,
  isImplementationReady,
  scenarioRoutePaths,
  type RouteEvidence,
  type ScenarioResult,
} from "./implementation-policy";
import { assertPublicHttpUrl } from "./net/safe-url";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface QaScenario {
  storyKey?: string;
  name?: string;
  given?: string;
  when?: string;
  then?: string;
}

interface QaCheck {
  name: string;
  status: "passed" | "failed";
  detail: string;
}

function trimUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Playwright UX checks against the real feature preview after the code
 * proposal was pushed to a PR. Unlike demo QA (static HTML), this visits the
 * deployed branch, follows configured preview login, opens the affected routes
 * in Chromium and records pass/fail checks, console errors, failed requests and
 * a screenshot. Results are stored on the FeatureQaRun.
 */
export async function runImplementationQa(runId: string): Promise<string> {
  const run = await db.featureQaRun.findUnique({
    where: { id: runId },
    include: {
      request: {
        select: { id: true, title: true, description: true, companyId: true },
      },
    },
  });
  if (!run) return "missing";
  if (run.status !== "queued") return "skipped";

  await db.featureQaRun.update({
    where: { id: run.id },
    data: { status: "running", startedAt: new Date(), error: null },
  });

  try {
    const companyId = run.request.companyId;
    const [codeChange, testsChange, implementation, previewEnv, company] = await Promise.all([
      db.featureChange.findUnique({
        where: { requestId_kind: { requestId: run.requestId, kind: "code" } },
        select: { dataJson: true, version: true },
      }),
      db.featureChange.findUnique({
        where: { requestId_kind: { requestId: run.requestId, kind: "tests" } },
        select: { dataJson: true },
      }),
      db.demoBuild.findFirst({
        where: { requestId: run.requestId, companyId },
        orderBy: { createdAt: "desc" },
      }),
      db.previewEnvironment.findFirst({
        where: { companyId, requestId: run.requestId, kind: "feature", status: "ready" },
        orderBy: { createdAt: "desc" },
        select: { url: true, branch: true, commitSha: true },
      }),
      db.company.findUnique({
        where: { id: companyId },
        select: {
          appLoginPath: true,
          appTestEmail: true,
          appTestPasswordCipher: true,
        },
      }),
    ]);

    if (!isImplementationReady(implementation, codeChange?.version ?? 0)) {
      throw new Error(
        "Tests are locked until the current code proposal is implemented and pushed to a PR."
      );
    }

    const baseUrl = trimUrl(implementation?.previewUrl || previewEnv?.url || "");
    if (!baseUrl) {
      throw new Error(
        "The implemented feature preview is not ready yet. Wait for the railway preview build to finish, then run tests again."
      );
    }
    try {
      await assertPublicHttpUrl(baseUrl);
    } catch {
      throw new Error("The feature preview URL is not a safe public http(s) address.");
    }

    const testData = parseJson<{
      scenarios?: QaScenario[];
      regression?: string[];
    }>(testsChange?.dataJson, {});
    const scenarios = Array.isArray(testData.scenarios) ? testData.scenarios : [];
    const regression = Array.isArray(testData.regression) ? testData.regression : [];

    const routeSet = new Set<string>([
      ...implementationRoutePaths(codeChange?.dataJson),
      ...scenarioRoutePaths(scenarios),
    ]);
    const routes = [...routeSet].filter((route) => route.startsWith("/")).slice(0, 6);
    if (routes.length === 0) routes.push("/");

    const { chromium } = await import("playwright-core");
    const { CHROMIUM_LAUNCH, chromiumExecutablePath } = await import("./agents/chromium");
    const browser = await chromium.launch({
      ...CHROMIUM_LAUNCH,
      executablePath: chromiumExecutablePath(),
    });
    const checks: QaCheck[] = [];
    const consoleErrors: string[] = [];
    const failedRequests: Array<{ url: string; status: number }> = [];
    const routeEvidence = new Map<string, RouteEvidence>();
    let scenarioResults: ScenarioResult[] = [];
    let screenshot = "";
    const origin = new URL(baseUrl).origin;

    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text().slice(0, 240));
      });
      page.on("pageerror", (error) => consoleErrors.push(String(error).slice(0, 240)));
      page.on("response", (response) => {
        try {
          const url = new URL(response.url());
          if (url.origin !== origin) return;
          if (url.pathname === "/favicon.ico") return;
          if (response.status() >= 400) {
            failedRequests.push({ url: response.url(), status: response.status() });
          }
        } catch {
          /* ignore malformed URL */
        }
      });

      // Optional preview login using the workspace's configured QA account.
      const loginPassword = decryptSecret(company?.appTestPasswordCipher ?? null);
      if (company?.appTestEmail && loginPassword && company?.appLoginPath) {
        try {
          const loginUrl = new URL(company.appLoginPath, `${baseUrl}/`).toString();
          await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
          const emailInput = page.locator('input[type="email"], input[name="email"], input[name="username"]').first();
          const passwordInput = page.locator('input[type="password"]').first();
          if ((await emailInput.count()) > 0 && (await passwordInput.count()) > 0) {
            await emailInput.fill(company.appTestEmail);
            await passwordInput.fill(loginPassword);
            await page.locator('button[type="submit"], input[type="submit"]').first().click();
            await page.waitForTimeout(1800);
          }
          const stillOnPassword = (await page.locator('input[type="password"]').count()) > 0;
          checks.push({
            name: "Preview login with workspace QA account",
            status: stillOnPassword ? "failed" : "passed",
            detail: stillOnPassword
              ? `Still on a password form after signing in at ${loginUrl}.`
              : `Signed in at ${loginUrl} and reached the preview app.`,
          });
        } catch (error) {
          checks.push({
            name: "Preview login with workspace QA account",
            status: "failed",
            detail: (error as Error).message.slice(0, 240),
          });
        }
      }

      for (const [index, route] of routes.entries()) {
        const target = `${baseUrl}${route === "/" ? "/" : route}`;
        try {
          const response = await page.goto(target, {
            waitUntil: "domcontentloaded",
            timeout: 45_000,
          });
          await page.waitForTimeout(700);
          const status = response?.status() ?? 0;
          const bodyText = await page.locator("body").innerText().catch(() => "");
          const hasErrorPage = /application error|internal server error|this page could not be found/i.test(bodyText);
          const passed = status > 0 && status < 400 && bodyText.trim().length > 10 && !hasErrorPage;
          routeEvidence.set(route, {
            route,
            passed,
            status,
            bodyText,
            finalUrl: page.url(),
          });
          checks.push({
            name: `Route ${route} renders in Chromium`,
            status: passed ? "passed" : "failed",
            detail: passed
              ? `HTTP ${status}; ${bodyText.trim().length} chars of visible content at ${target}.`
              : `HTTP ${status}; ${hasErrorPage ? "error page shown; " : ""}${bodyText.trim().length} chars of visible content at ${target}.`,
          });
          if (index === 0 && !screenshot) {
            const buffer = await page.screenshot({ type: "jpeg", quality: 55 });
            screenshot = `data:image/jpeg;base64,${buffer.toString("base64")}`;
          }
        } catch (error) {
          const message = (error as Error).message.slice(0, 220);
          routeEvidence.set(route, {
            route,
            passed: false,
            status: 0,
            bodyText: "",
            error: message,
          });
          checks.push({
            name: `Route ${route} renders in Chromium`,
            status: "failed",
            detail: `Could not load ${target}: ${message}`,
          });
        }
      }

      scenarioResults = scenarios.map((scenario, index) =>
        evaluateScenario(scenario, index, routeEvidence)
      );

      checks.push({
        name: "No browser console or page errors",
        status: consoleErrors.length === 0 ? "passed" : "failed",
        detail:
          consoleErrors.length === 0
            ? "No console or uncaught page errors while visiting the implemented preview."
            : consoleErrors.slice(0, 3).join(" | "),
      });
      checks.push({
        name: "No failed same-origin network requests",
        status: failedRequests.length === 0 ? "passed" : "failed",
        detail:
          failedRequests.length === 0
            ? "No same-origin HTTP errors during the preview checks."
            : failedRequests
                .slice(0, 3)
                .map((item) => `${item.status} ${item.url}`)
                .join(" | "),
      });
      checks.push({
        name: "Preview screenshot captured",
        status: screenshot ? "passed" : "failed",
        detail: screenshot ? "Captured a Chromium screenshot of the first checked route." : "No screenshot was captured.",
      });
    } finally {
      await browser.close().catch(() => null);
    }

    const passed = checks.filter((check) => check.status === "passed").length;
    const failedChecks = checks.length - passed;
    const passedScenarios = scenarioResults.filter((result) => result.status === "passed").length;
    const failedScenarios = scenarioResults.filter((result) => result.status === "failed").length;
    const notAutomatedScenarios = scenarioResults.filter(
      (result) => result.status === "not_automated"
    ).length;
    const status = failedChecks === 0 && failedScenarios === 0 ? "passed" : "failed";
    const prLabel = implementation?.prNumber ? `PR #${implementation.prNumber}` : "the implementation PR";
    const summary = `Implementation UX tests v${codeChange?.version ?? 0}: ${passed}/${checks.length} checks passed · scenarios: ${passedScenarios} passed, ${failedScenarios} failed, ${notAutomatedScenarios} need human review · ${prLabel} · ${routes.length} route${routes.length === 1 ? "" : "s"} checked`;

    const scenarioLabel = (value: ScenarioResult["status"]): string =>
      value === "passed" ? "PASSED" : value === "failed" ? "FAILED" : "NEEDS HUMAN REVIEW";

    const lines = [
      `Implementation UX test report for ${run.request.title}`,
      `Code proposal v${codeChange?.version ?? 0}; ${prLabel}${implementation?.prUrl ? ` (${implementation.prUrl})` : ""}`,
      `Preview tested: ${baseUrl}`,
      `Result: ${status.toUpperCase()} — ${passed}/${checks.length} checks passed; scenarios ${passedScenarios} passed, ${failedScenarios} failed, ${notAutomatedScenarios} need human review (${new Date().toISOString()})`,
      "",
      "Automated checks:",
      ...checks.map((check) => `- [${check.status.toUpperCase()}] ${check.name}: ${check.detail}`),
      "",
      ...(scenarioResults.length
        ? [
            "Scenario results:",
            ...scenarioResults.map(
              (result) =>
                `- [${scenarioLabel(result.status)}] ${result.key ? `[${result.key}] ` : ""}${result.name}: ${result.detail}`
            ),
          ]
        : []),
      ...(regression.length ? ["", "Regression checks:", ...regression.map((item) => `- ${item}`)] : []),
    ];

    await db.featureQaRun.update({
      where: { id: run.id },
      data: {
        status,
        target: "implementation",
        implementationBuildId: implementation?.id ?? run.implementationBuildId,
        summary,
        resultsJson: JSON.stringify({
          checks,
          scenarioResults,
          consoleErrors,
          failedRequests,
          scenarios,
          regression,
          testedUrl: baseUrl,
          routes,
          prUrl: implementation?.prUrl ?? "",
          prNumber: implementation?.prNumber ?? null,
          codeVersion: codeChange?.version ?? 0,
          buildId: implementation?.id ?? null,
        }),
        liveQaPrompt: lines.join("\n"),
        screenshot,
        finishedAt: new Date(),
        error: null,
      },
    });
    await db.pipelineEvent.create({
      data: {
        requestId: run.requestId,
        stage: "qa",
        level: status === "passed" ? "info" : "warn",
        message: `Implementation UX tests ${status}: ${summary}.`,
        data: JSON.stringify({ runId: run.id, status, prNumber: implementation?.prNumber ?? null }),
      },
    });
    return status;
  } catch (err) {
    const message = (err as Error).message.slice(0, 800);
    await db.featureQaRun.update({
      where: { id: run.id },
      data: {
        status: "error",
        summary: "Implementation UX tests could not complete.",
        error: message,
        finishedAt: new Date(),
      },
    });
    await db.pipelineEvent
      .create({
        data: {
          requestId: run.requestId,
          stage: "qa",
          level: "error",
          message: `Implementation UX tests failed: ${message}`,
        },
      })
      .catch(() => null);
    return "error";
  }
}
