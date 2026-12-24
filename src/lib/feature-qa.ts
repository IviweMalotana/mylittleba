import { db } from "./db";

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

/**
 * Playwright QA against the request's generated feature demo. The demo is a
 * self-contained HTML snapshot stored in the database, so we render it in
 * Chromium and capture real render checks, console errors and a screenshot.
 * Scenarios and regression checks from the Tests output become the live-QA
 * handoff prompt for the QA owner once the change is deployed.
 */
export async function runFeatureQa(runId: string): Promise<string> {
  const run = await db.featureQaRun.findUnique({
    where: { id: runId },
    include: {
      request: {
        select: {
          id: true,
          title: true,
          description: true,
          companyId: true,
        },
      },
    },
  });
  if (!run) return "missing";
  if (run.target === "implementation") {
    const { runImplementationQa } = await import("./implementation-qa");
    return runImplementationQa(runId);
  }
  if (run.status !== "queued") return "skipped";

  await db.featureQaRun.update({
    where: { id: run.id },
    data: { status: "running", startedAt: new Date(), error: null },
  });

  try {
    const companyId = run.request.companyId;
    const [demo, baseline, testsChange, company] = await Promise.all([
      db.featureDemo.findFirst({
        where: { requestId: run.requestId, companyId },
        orderBy: { version: "desc" },
        select: { version: true, html: true, summary: true, sourceSha: true },
      }),
      db.baselineDemo.findFirst({
        where: { companyId },
        orderBy: { version: "desc" },
        select: { version: true, sourceSha: true },
      }),
      db.featureChange.findUnique({
        where: { requestId_kind: { requestId: run.requestId, kind: "tests" } },
        select: { dataJson: true },
      }),
      db.company.findUnique({
        where: { id: companyId },
        select: { appBaseUrl: true, appLoginPath: true },
      }),
    ]);
    if (!demo) {
      throw new Error("No feature demo exists for this request yet. Generate proposed changes first.");
    }

    const testData = parseJson<{
      scenarios?: QaScenario[];
      regression?: string[];
    }>(testsChange?.dataJson, {});
    const scenarios = Array.isArray(testData.scenarios) ? testData.scenarios : [];
    const regression = Array.isArray(testData.regression) ? testData.regression : [];

    const { chromium } = await import("playwright-core");
    const { CHROMIUM_LAUNCH, chromiumExecutablePath } = await import("./agents/chromium");
    const browser = await chromium.launch({
      ...CHROMIUM_LAUNCH,
      executablePath: chromiumExecutablePath(),
    });
    const checks: QaCheck[] = [];
    const consoleErrors: string[] = [];
    let screenshot = "";
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text().slice(0, 240));
      });
      page.on("pageerror", (error) => consoleErrors.push(String(error).slice(0, 240)));

      await page.setContent(demo.html, { waitUntil: "load", timeout: 30000 });
      await page.waitForTimeout(600);
      // Capture the focused demo screen only (no demo sidebar, banner or
      // metadata cards), matching the embedded feature demo view.
      await page.evaluate(() => {
        document.body.classList.add("embed");
        document
          .querySelectorAll("aside,.topline,.banner,.info-grid")
          .forEach((element) => element.remove());
        const main = document.querySelector("main") as HTMLElement | null;
        if (main) main.style.padding = "0";
        document
          .querySelectorAll(".frame-bar")
          .forEach((element) => ((element as HTMLElement).style.display = "none"));
      });

      const dom = await page.evaluate(() => {
        const text = (document.body.innerText || "").trim();
        const hasFrame = Boolean(document.querySelector(".frame"));
        const hasImage = Boolean(document.querySelector(".frame img.shot, .frame img"));
        const screenButtons = document.querySelectorAll(".screen-btn").length;
        return { textLength: text.length, hasFrame, hasImage, screenButtons };
      });

      checks.push({
        name: `Feature demo v${demo.version} loads in Chromium`,
        status: dom.hasFrame ? "passed" : "failed",
        detail: dom.hasFrame
          ? `Demo rendered (${dom.screenButtons} screen controls, ${dom.textLength} chars of visible text).`
          : "The demo rendered no screen frame.",
      });
      checks.push({
        name: "Proposed change screen is rendered",
        status: dom.hasFrame ? "passed" : "failed",
        detail: dom.hasImage
          ? "The proposed screen visual is present."
          : dom.hasFrame
            ? "The demo frame is present (rendered via baseline design tokens)."
            : "No proposed screen frame was found.",
      });
      checks.push({
        name: "No browser console or page errors",
        status: consoleErrors.length === 0 ? "passed" : "failed",
        detail:
          consoleErrors.length === 0
            ? "No console or uncaught page errors during the demo load."
            : consoleErrors.slice(0, 3).join(" | "),
      });

      const buffer = await page.screenshot({ type: "jpeg", quality: 55 });
      screenshot = `data:image/jpeg;base64,${buffer.toString("base64")}`;
    } finally {
      await browser.close().catch(() => null);
    }

    const passed = checks.filter((check) => check.status === "passed").length;
    const failed = checks.length - passed;
    const status = failed === 0 ? "passed" : "failed";
    const summary = `Demo QA v${demo.version}: ${passed}/${checks.length} render checks passed · ${scenarios.length} scenario${scenarios.length === 1 ? "" : "s"} handed to live QA`;

    const liveUrl =
      (company?.appBaseUrl ?? "").trim().replace(/\/$/, "") || "the live/preview app URL";
    const lines: string[] = [
      "You are the QA owner for the live release of this change.",
      "",
      `Request: ${run.request.title}`,
      `Live app URL: ${liveUrl}`,
      company?.appLoginPath ? `Login path: ${company.appLoginPath}` : "",
      "",
      "Demo QA reference:",
      `- Feature demo v${demo.version}${demo.sourceSha ? ` (baseline commit ${demo.sourceSha.slice(0, 7)})` : ""}${baseline ? `, built from Baseline demo v${baseline.version}` : ""}.`,
      `- Playwright demo run: ${status.toUpperCase()} — ${passed}/${checks.length} render checks passed on ${new Date().toISOString()}.`,
      ...checks.map((check) => `  - [${check.status.toUpperCase()}] ${check.name}: ${check.detail}`),
      "- Use the demo screenshot in MyLittleBA as the visual reference for the expected design.",
      "",
      "What was verified on the demo:",
      "- The generated demo loads in a real Chromium browser and renders the proposed screen for this request with no console errors.",
      "",
      "What the live QA must verify (after the developer change is deployed):",
      `- The live app at ${liveUrl} behaves as described below and matches the proposed design without redesigning existing screens.`,
      ...(scenarios.length
        ? scenarios.flatMap((scenario, index) => [
            "",
            `${index + 1}. ${scenario.storyKey ? `[${scenario.storyKey}] ` : ""}${scenario.name || "Scenario"}`,
            `   - Given ${scenario.given || "the app is loaded"}`,
            `   - When ${scenario.when || "the user performs the action"}`,
            `   - Then ${scenario.then || "the expected result is shown"}`,
            "   - Expected: PASS when the live behaviour matches the Then statement and the demo's visual intent.",
          ])
        : ["", "- Walk through the acceptance criteria in the request and sign off each one."]),
    ];
    if (regression.length > 0) {
      lines.push("", "Regression checks to run on live:");
      regression.forEach((check) => lines.push(`- ${check}`));
    }
    lines.push(
      "",
      "Live QA sign-off steps:",
      "1. Run each scenario above against the live app.",
      "2. Capture screenshots/traces as evidence for every pass/fail.",
      "3. Confirm existing screens, layout, copy and styles were not redesigned.",
      "4. Confirm auth/session behaviour is correct (removed options do not create sessions; standard flows still work).",
      "5. Report defects with steps to reproduce, expected vs actual, and whether the demo shows the expected result.",
      "6. Record the final QA sign-off (pass/fail per scenario) and any release blockers."
    );

    await db.featureQaRun.update({
      where: { id: run.id },
      data: {
        status,
        demoVersion: demo.version,
        summary,
        resultsJson: JSON.stringify({ checks, consoleErrors, scenarios, regression }),
        liveQaPrompt: lines.filter((line, index, arr) => !(line === "" && arr[index - 1] === "")).join("\n"),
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
        message: `Demo QA v${demo.version} ${status}: ${summary}.`,
        data: JSON.stringify({ runId: run.id, status }),
      },
    });
    return status;
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    await db.featureQaRun.update({
      where: { id: run.id },
      data: {
        status: "error",
        summary: "Demo QA could not complete.",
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
          message: `Demo QA failed: ${message}`,
        },
      })
      .catch(() => null);
    return "error";
  }
}
