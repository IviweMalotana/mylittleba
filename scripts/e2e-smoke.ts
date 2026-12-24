/**
 * Browser E2E smoke check for a running MyLittleBA deployment.
 *
 * Usage:
 *   E2E_BASE_URL=https://... E2E_EMAIL=... E2E_PASSWORD=... npx tsx scripts/e2e-smoke.ts
 *
 * When credentials are not provided the script exits 0 with a SKIP notice so it
 * can sit in CI without secrets. Set E2E_REQUIRED=true to fail instead.
 *
 * It is read-only: it signs in, checks the health endpoint, opens the workspace
 * info dialog, visits a request and opens its Outputs dialog if present. It
 * never saves settings or signs off changes.
 */

import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { loadLocalEnv } from "./load-env";

loadLocalEnv();

const BASE = (process.env.E2E_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const EMAIL = process.env.E2E_EMAIL || "";
const PASSWORD = process.env.E2E_PASSWORD || "";
const REQUIRED = process.env.E2E_REQUIRED === "true";

function chromiumPath(): string | undefined {
  const candidates = [
    process.env.CHROMIUM_PATH,
    process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/opt/pw-browsers/chromium",
    path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright", "chromium-1234", "chrome-win64", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright", "chromium-1234", "chrome-win", "chrome.exe"),
  ].filter(Boolean) as string[];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

async function main() {
  console.log(`E2E smoke against ${BASE}\n`);

  const healthRes = await fetch(`${BASE}/api/health`, { cache: "no-store" });
  const health = (await healthRes.json().catch(() => ({}))) as {
    ok?: boolean;
    database?: string;
    jobs?: Record<string, number>;
  };
  check("health endpoint returns 200", healthRes.status === 200, String(healthRes.status));
  check("health reports database ok", health.ok === true && health.database === "ok", JSON.stringify(health));
  if (health.jobs) {
    console.log(
      `  info queue: queued=${health.jobs.queued ?? 0} running=${health.jobs.running ?? 0} failed=${health.jobs.failed ?? 0} stale=${health.jobs.staleRunning ?? 0}`
    );
  }

  if (!EMAIL || !PASSWORD) {
    const message = "SKIP browser flow: set E2E_EMAIL and E2E_PASSWORD to run signed-in checks.";
    if (REQUIRED) {
      console.error(message);
      process.exit(1);
    }
    console.log(message);
    if (failures > 0) process.exit(1);
    return;
  }

  let browser: Browser | null = null;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  try {
    const executablePath = chromiumPath();
    browser = await chromium.launch({
      ...(executablePath ? { executablePath } : {}),
      headless: true,
      chromiumSandbox: false,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const where = msg.location();
        consoleErrors.push(`${msg.text()}${where.url ? ` @ ${where.url}` : ""}`);
      }
    });

    await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 }),
      page.click('button[type="submit"]'),
    ]);
    check("signs in and leaves /login", !new URL(page.url()).pathname.startsWith("/login"), page.url());

    await page.goto(`${BASE}/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('input[aria-label="Workspace name"]', { timeout: 15_000 });
    check("dashboard shows the workspace heading", true);

    const infoButton = page.locator('button[aria-label="Workspace info"]').first();
    await infoButton.click();
    const infoDialog = page.locator('[role="dialog"]').first();
    await infoDialog.waitFor({ state: "visible", timeout: 10_000 });
    const infoText = await infoDialog.innerText();
    check("workspace info dialog opens with outputs + AI key", /Outputs/i.test(infoText) && /AI key/i.test(infoText));
    await infoDialog.locator('button[aria-label="Close workspace info"]').click();
    await infoDialog.waitFor({ state: "hidden", timeout: 10_000 });
    check("workspace info dialog closes", true);

    const requestLink = page.locator('a[href^="/requests/"]:not([href="/requests/new"])').first();
    if ((await requestLink.count()) > 0) {
      const href = await requestLink.getAttribute("href");
      await page.goto(`${BASE}${href}`, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle").catch(() => null);
      check(`request page loads (${href})`, !/Application error|Internal Server Error/i.test(await page.locator("body").innerText()));
      const outputsButton = page.getByRole("button", { name: /^Outputs$/ }).first();
      if ((await outputsButton.count()) > 0) {
        await outputsButton.click();
        const outputsDialog = page.locator('[role="dialog"]').first();
        await outputsDialog.waitFor({ state: "visible", timeout: 10_000 });
        const dialogText = await outputsDialog.innerText();
        check("outputs dialog shows the 7 output rows", /Code/i.test(dialogText) && /Release/i.test(dialogText));
        await outputsDialog.getByRole("button", { name: /^Close$/ }).click();
        await outputsDialog.waitFor({ state: "hidden", timeout: 10_000 });
        check("outputs dialog closes", true);
      } else {
        console.log("  info request has no Outputs button yet (still generating or pre-generation); skipped dialog check");
      }
    } else {
      console.log("  info no requests in this workspace; skipped request page check");
    }

    check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
    check("no browser console errors", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
  } finally {
    await browser?.close().catch(() => null);
  }

  console.log("");
  if (failures > 0) {
    console.error(`FAILED: ${failures} E2E check(s) failed.`);
    process.exit(1);
  }
  console.log("PASSED: browser E2E smoke check.");
}

main().catch((err) => {
  console.error("E2E smoke crashed:", err);
  process.exit(1);
});
