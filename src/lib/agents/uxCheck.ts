import type { AgentContext, UxCheckResult } from "./types";
import { browserAuthFromContext, extractUrl, reproduceInBrowser } from "./browser";
import { canDriveBrowser, runScenario } from "./browserAgent";

/**
 * UX-check agent.
 *
 * Responsibilities:
 *  - Classify the request as BUG or FEATURE.
 *  - For a BUG: attempt to reproduce it. With an AI key + browser we build a
 *    scenario from the report and replay it through the LLM-driven executor; a
 *    failed assertion is a reproduction. Without an AI key we fall back to a
 *    passive page-load signal scan. An executor/infra failure is reported as
 *    NOT reproduced, never as a pass.
 *  - For a FEATURE: label the investigation honestly. The codebase-read is
 *    still a stub; the BRD is drafted from the request text alone.
 *
 * Screenshots and steps from whichever path ran are persisted as evidence.
 */

/**
 * Build a replayable scenario from the report. The final assertion must state
 * the CORRECT behaviour so that a failed assertion means "bug present".
 */
function buildBugReproScenario(ctx: AgentContext): string {
  return `Replay the following reported bug in the running app.

Title: ${ctx.request.title}
Description: ${ctx.request.description}

Reproduce the user actions the report describes. Then assert the CORRECT
expected behaviour (what the user should see when the product works). The
scenario FAILS when the bug is present, so the final assertion must state the
expected result, not the broken one.`;
}

export async function runUxCheck(ctx: AgentContext): Promise<UxCheckResult> {
  const { title, description } = ctx.request;
  const text = `${title}\n${description}`.toLowerCase();

  const bugSignals = [
    "bug",
    "defect",
    "broken",
    "error",
    "crash",
    "not working",
    "doesn't work",
    "does not work",
    "fails",
    "failing",
    "regression",
    "500",
    "404",
    "exception",
    "cannot",
    "can't",
    "incorrect",
    "incorrectly",
    "wrong",
    "does not match",
    "doesn't match",
    "not match",
    "mismatch",
    "rounded wrong",
    "rounding",
    "penny out",
    "penny off",
  ];
  const isBug =
    bugSignals.some((s) => text.includes(s)) ||
    /^\s*(fix|resolve|correct)\b/i.test(title) ||
    /\b(should not|shouldn't|instead of)\b/i.test(text) && /\b(shown|displayed|calculated|total|invoice|amount)\b/i.test(text);
  // Requests that start with "Add/Show/..." are changes even if the description
  // mentions an existing workaround (e.g. "today they screenshot the report").
  const isExplicitChange = /^\s*(add|show|let|allow|create|build|introduce|export|display)\b/i.test(title);
  const classifiedBug = isExplicitChange ? false : isBug;

  await ctx.log(
    `Classified request as ${classifiedBug ? "BUG" : "FEATURE"} from intake text.`
  );

  if (classifiedBug) {
    // Prefer a URL mentioned in the request; otherwise use the company's app.
    const targetUrl = extractUrl(`${title}\n${description}`) ?? ctx.appBaseUrl ?? null;
    const auth = browserAuthFromContext(ctx);

    if (!targetUrl) {
      // No target URL available — record that we couldn't drive anything.
      await ctx.log(
        "No target URL on the request and no company app URL set — skipping browser reproduction."
      );
      return {
        classifiedType: "BUG",
        reproduced: false,
        summary: `Classified as a bug, but there's no app URL to drive. Set the company's app URL in Settings (or include a link in the request) so the UX-check agent can reproduce it in a browser.`,
        steps: [
          "Classify request as a bug",
          "Look for a URL to drive — none found",
        ],
        screenshots: [],
      };
    }

    // Preferred path: replay the report through the LLM planner + browser.
    if (canDriveBrowser()) {
      await ctx.log(
        `Replaying the report with a generated browser scenario at ${targetUrl}.`
      );
      const result = await runScenario(
        targetUrl,
        buildBugReproScenario(ctx),
        ctx.request.id,
        "repro",
        auth
      );
      const screenshots = result.screenshot ? [result.screenshot] : [];

      if (result.infraFailure) {
        // We never actually observed the app — do not claim a reproduction.
        await ctx.log(
          `Could not drive the reported scenario: ${result.detail}`,
          { steps: result.steps, infraFailure: true }
        );
        return {
          classifiedType: "BUG",
          reproduced: false,
          summary: `Attempted to replay the report at ${targetUrl}, but the browser executor could not complete (${result.detail}). This is NOT a confirmed reproduction — check the environment and test-account settings, or replay the steps by hand.`,
          steps: result.steps,
          screenshots,
        };
      }

      const reproduced = !result.passed;
      await ctx.log(
        reproduced
          ? `Replay failed as expected for the reported bug: ${result.detail}`
          : `Replay passed; the reported bug did not reproduce: ${result.detail}`,
        { steps: result.steps }
      );
      return {
        classifiedType: "BUG",
        reproduced,
        summary: reproduced
          ? `Replayed the report at ${targetUrl} and the generated scenario failed (${result.detail}) — the reported bug reproduces. Screenshot captured for review.`
          : `Replayed the report at ${targetUrl}; the generated scenario passed, so the reported bug did not reproduce in this environment. Screenshot captured for review.`,
        steps: result.steps,
        screenshots,
      };
    }

    // Fallback (e.g. no AI key): passive page-load signal scan.
    await ctx.log(`Driving the app in a headless browser at ${targetUrl} (passive signal scan).`);
    const obs = await reproduceInBrowser(targetUrl, ctx.request.id, auth);

    if (obs.error) {
      // The browser pass itself failed to reach/sign in to the app — report
      // honestly rather than claiming a reproduction.
      await ctx.log(`Browser pass could not complete: ${obs.error}`, obs);
      return {
        classifiedType: "BUG",
        reproduced: false,
        summary: `Attempted to reproduce by loading ${targetUrl}, but the browser pass failed (${obs.error}). A human should confirm the environment and test-account settings are usable.`,
        steps: obs.steps,
        screenshots: obs.screenshotWebPath ? [obs.screenshotWebPath] : [],
      };
    }

    const signals: string[] = [];
    if (obs.status !== null && obs.status >= 400) signals.push(`HTTP ${obs.status}`);
    if (obs.consoleErrors.length) signals.push(`${obs.consoleErrors.length} console error(s)`);
    if (obs.pageErrors.length) signals.push(`${obs.pageErrors.length} page error(s)`);
    if (obs.errorTextFound) signals.push("error text on page");
    const reproduced = signals.length > 0;

    await ctx.log(
      reproduced
        ? `Observed failure signals: ${signals.join(", ")}.`
        : "Loaded the page cleanly; no obvious failure signals from a general pass.",
      obs
    );

    return {
      classifiedType: "BUG",
      reproduced,
      summary: reproduced
        ? `Drove the app at ${targetUrl} and observed failure signals (${signals.join(
            ", "
          )}). Screenshot captured for review.`
        : `Drove the app at ${targetUrl} (HTTP ${obs.status ?? "?"}, "${
            obs.title ?? ""
          }") but a general pass surfaced no obvious error. The specific reported steps may need a human to replay; screenshot captured.`,
      steps: obs.steps,
      screenshots: obs.screenshotWebPath ? [obs.screenshotWebPath] : [],
    };
  }

  // Feature investigation is still a stub. Keep the shape, but say plainly that
  // no code was read so the BRD is not treated as codebase-grounded.
  const steps = [
    "NOT INVESTIGATED — codebase-read is not implemented yet",
    "Classification and BRD rely on the request text only",
    "Identify the user-facing gap the feature fills",
  ];
  await ctx.log(
    "Feature investigation skipped — the codebase-read is still a labelled stub.",
    { steps }
  );
  return {
    classifiedType: "FEATURE",
    reproduced: false,
    summary:
      "Request is a new capability rather than a defect. No codebase investigation was performed (labelled stub), so this summary and the BRD are based on the request text alone.",
    steps,
    screenshots: [],
  };
}
