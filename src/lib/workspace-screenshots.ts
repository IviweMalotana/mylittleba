import { db } from "./db";
import { decryptSecret } from "./crypto";
import { chromiumExecutablePath, CHROMIUM_LAUNCH } from "./agents/chromium";

/**
 * Capture real screenshots of the configured live app for the screens in a
 * repository. Only runs when the workspace has an appBaseUrl (and optional QA
 * login). Returns route -> data URL; failures fall back to generated visuals.
 */
export async function captureAppScreenshots(
  companyId: string,
  routes: string[]
): Promise<Map<string, string>> {
  const shots = new Map<string, string>();
  const unique = [...new Set(routes)].filter((route) => {
    if (!route || route.includes("[") || route.includes("?")) return false;
    return !/^\/(login|register|signup|logout|forgot-password|reset-password|verify)/i.test(route);
  });
  if (unique.length === 0) return shots;

  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      appBaseUrl: true,
      appLoginPath: true,
      appTestEmail: true,
      appTestPasswordCipher: true,
    },
  });
  const baseUrl = (company?.appBaseUrl ?? "").trim().replace(/\/$/, "");
  if (!baseUrl) return shots;

  const password = company?.appTestPasswordCipher
    ? decryptSecret(company.appTestPasswordCipher)
    : null;
  const auth =
    company?.appTestEmail && password
      ? {
          loginPath: company.appLoginPath ?? "/login",
          email: company.appTestEmail,
          password,
        }
      : undefined;

  let browser: Awaited<ReturnType<typeof import("playwright-core")["chromium"]["launch"]>> | null = null;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({
      ...CHROMIUM_LAUNCH,
      executablePath: chromiumExecutablePath(),
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    if (auth) {
      const { signIn } = await import("./agents/browser");
      const outcome = await signIn(page, baseUrl, auth);
      if (outcome.attempted && !outcome.ok) {
        await browser.close();
        return shots;
      }
    }
    for (const route of unique.slice(0, 28)) {
      try {
        const response = await page.goto(`${baseUrl}${route}`, {
          waitUntil: "domcontentloaded",
          timeout: 15000,
        });
        if (response && response.status() >= 400) continue;
        await page.waitForTimeout(650);
        const path = new URL(page.url()).pathname;
        if (/^\/(login|register|signup)/i.test(path)) continue;
        const bodyText = await page.locator("body").innerText({ timeout: 1500 }).catch(() => "");
        if (/this page could not be found|404/i.test(bodyText.slice(0, 600))) continue;
        const buffer = await page.screenshot({ type: "jpeg", quality: 52 });
        shots.set(route, `data:image/jpeg;base64,${buffer.toString("base64")}`);
      } catch {
        // Skip a screen that fails to render; keep the generated fallback.
      }
    }
  } catch (err) {
    console.warn(`[sync] screenshot capture skipped: ${(err as Error).message}`);
  } finally {
    await browser?.close().catch(() => null);
  }
  return shots;
}
