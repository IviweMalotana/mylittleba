import { db } from "./db";
import { decryptSecret } from "./crypto";
import { chromiumExecutablePath, CHROMIUM_LAUNCH } from "./agents/chromium";
import type { Page } from "playwright-core";

export interface DesignState {
  id: string;
  name: string;
  route: string;
  state: string;
  kind: "page" | "dialog" | "menu" | "hover" | "role" | "auth";
  role?: string;
  description?: string;
  screenshot: string;
}

interface RoleAccount {
  role: string;
  email: string;
  password: string;
}

const MAX_PAGES = 18;
const MAX_STATES = 64;
const JPEG_QUALITY = 45;

function routePath(url: string, baseUrl: string): string {
  try {
    const u = new URL(url);
    const base = new URL(baseUrl);
    if (u.origin !== base.origin) return "";
    return `${u.pathname}${u.search}`;
  } catch {
    return "";
  }
}

async function screenshotData(page: Page): Promise<string> {
  const buffer = await page.screenshot({ type: "jpeg", quality: JPEG_QUALITY });
  return `data:image/jpeg;base64,${buffer.toString("base64")}`;
}

async function pageHeading(page: Page): Promise<string> {
  const heading = await page
    .locator("h1, h2")
    .first()
    .innerText({ timeout: 800 })
    .catch(() => "");
  const clean = heading.replace(/\s+/g, " ").trim();
  if (clean) return clean.slice(0, 70);
  const title = await page.title().catch(() => "");
  return (title.split(" - ")[0] || title || "Screen").slice(0, 70);
}

async function discoverLinks(page: Page, baseUrl: string): Promise<string[]> {
  const hrefs = await page
    .locator("a[href]")
    .evaluateAll((els) =>
      els
        .map((el) => (el as HTMLAnchorElement).getAttribute("href") ?? "")
        .filter(Boolean)
    )
    .catch(() => [] as string[]);
  const base = new URL(baseUrl);
  const out: string[] = [];
  for (const href of hrefs) {
    if (/^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    try {
      const url = new URL(href, baseUrl);
      if (url.origin !== base.origin) continue;
      const path = `${url.pathname}${url.search}`;
      if (
        /^\/(api|_next|logout|signout|download)|\/api\/|\.(pdf|zip|exe|png|jpg|svg|ico|xml|txt)$/i.test(
          path
        )
      ) {
        continue;
      }
      if (!out.includes(path)) out.push(path);
    } catch {
      // ignore malformed hrefs
    }
  }
  return out;
}

async function visibleOverlay(page: Page): Promise<boolean> {
  const selectors = [
    '[role="dialog"]:visible',
    '[role="alertdialog"]:visible',
    '[role="menu"]:visible',
    '[role="tooltip"]:visible',
    "dialog[open]:visible",
    '[aria-modal="true"]:visible',
    '[data-radix-popper-content-wrapper]:visible',
    '[data-state="open"]:visible',
  ];
  for (const selector of selectors) {
    if ((await page.locator(selector).count().catch(() => 0)) > 0) return true;
  }
  return false;
}

async function closeOverlay(page: Page): Promise<void> {
  await page.keyboard.press("Escape").catch(() => null);
  const cancel = page
    .locator("button:visible")
    .filter({ hasText: /^(cancel|close|dismiss|back|no|keep)$/i })
    .first();
  if ((await cancel.count().catch(() => 0)) > 0) {
    await cancel.click({ timeout: 1200 }).catch(() => null);
  }
  await page.keyboard.press("Escape").catch(() => null);
}

/**
 * Capture the real screens and UI states of the configured live preview app:
 * pages, auth screens, dialogs/menus opened by actions, hover popovers, and
 * role-specific landings. No generated or file-tree screens are produced.
 */
export async function captureDesignStates(companyId: string): Promise<{
  states: DesignState[];
  previewUrl: string;
  signedOutPages: number;
  rolePages: number;
}> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      githubDefaultRepo: true,
      appBaseUrl: true,
      appLoginPath: true,
      appTestEmail: true,
      appTestPasswordCipher: true,
      previewRolesCipher: true,
      previewDevice: true,
    },
  });
  const baseUrl = (company?.appBaseUrl ?? "").trim().replace(/\/$/, "");
  if (!baseUrl) {
    throw new Error(
      "No live preview app URL is configured for this repository. Set it in Workspace → Live preview app before syncing Design."
    );
  }

  const password = company?.appTestPasswordCipher
    ? decryptSecret(company.appTestPasswordCipher)
    : null;
  const roles: RoleAccount[] = [];
  if (company?.previewRolesCipher) {
    try {
      const raw = decryptSecret(company.previewRolesCipher);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          const item = row as { role?: string; email?: string; password?: string };
          if (item.role && item.email) {
            roles.push({
              role: item.role,
              email: item.email,
              password: item.password ?? password ?? "",
            });
          }
        }
      }
    } catch {
      // fall through to the single test account
    }
  }
  if (
    roles.length === 0 &&
    company?.appTestEmail &&
    password
  ) {
    roles.push({ role: "Owner", email: company.appTestEmail, password });
  }
  if (roles.length === 0) {
    throw new Error(
      "Live preview has no demo login configured. Add a demo test account in Workspace → Live preview app."
    );
  }

  const states: DesignState[] = [];
  const seen = new Set<string>();
  const addState = (state: Omit<DesignState, "id">) => {
    if (states.length >= MAX_STATES) return;
    const key = `${state.kind}|${state.role ?? ""}|${state.route}|${state.state}`;
    if (seen.has(key)) return;
    seen.add(key);
    states.push({ ...state, id: `state-${states.length + 1}` });
  };

  const viewport =
    company?.previewDevice === "mobile"
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 };

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({
    ...CHROMIUM_LAUNCH,
    executablePath: chromiumExecutablePath(),
  });

  let signedOutPages = 0;
  let rolePages = 0;

  const captureInteractive = async (
    page: Page,
    route: string,
    role: string | undefined,
    limit: number
  ) => {
    // 1. Dialogs / menus opened by buttons.
    const buttons = page.locator('button:visible, [role="button"]:visible');
    const buttonCount = Math.min(await buttons.count().catch(() => 0), 18);
    const candidates: Array<{ index: number; text: string }> = [];
    for (let i = 0; i < buttonCount; i++) {
      const text = (await buttons.nth(i).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      if (!text || text.length > 40) continue;
      if (
        /^(sign in|log in|submit|explore the demo workspace|send|save|continue with email|create account|create workspace)$/i.test(
          text
        )
      ) {
        continue;
      }
      if (
        /(new|add|create|edit|delete|remove|archive|invite|upload|share|menu|options|more|filter|sort|account|profile|settings|help|plan|upgrade|billing|manage|export|disconnect|connect|open|view|show|reset|confirm|cancel)/i.test(
          text
        )
      ) {
        candidates.push({ index: i, text });
      }
    }
    for (const candidate of candidates.slice(0, limit)) {
      if (states.length >= MAX_STATES) break;
      try {
        const button = buttons.nth(candidate.index);
        if (!(await button.isVisible().catch(() => false))) continue;
        const before = await page.locator('[role="dialog"]:visible, [role="menu"]:visible').count().catch(() => 0);
        await button.click({ timeout: 2000 }).catch(() => null);
        await page.waitForTimeout(350);
        const after = await page.locator('[role="dialog"]:visible, [role="menu"]:visible').count().catch(() => 0);
        const changedUrl = routePath(page.url(), baseUrl) !== route;
        if (!changedUrl && after > before && (await visibleOverlay(page))) {
          const heading = await page
            .locator('[role="dialog"] h2, [role="dialog"] h3, [role="dialog"] [role="heading"], dialog h2, [role="menu"] [role="menuitem"]')
            .first()
            .innerText({ timeout: 700 })
            .catch(() => "");
          addState({
            name: (heading || candidate.text).replace(/\s+/g, " ").slice(0, 70),
            route,
            state: `Dialog · ${candidate.text}`,
            kind: "dialog",
            role,
            description: `Opened from “${candidate.text}”`,
            screenshot: await screenshotData(page),
          });
          await closeOverlay(page);
        }
        if (changedUrl) {
          await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null);
        } else if (await visibleOverlay(page)) {
          await closeOverlay(page);
        }
        await page.waitForTimeout(200);
      } catch {
        await page.goto(`${baseUrl}${route}`, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null);
      }
    }

    // 2. Hover popovers / tooltips / menus.
    const hoverables = page.locator(
      '[aria-haspopup]:visible, [title]:visible, [data-tooltip]:visible, summary:visible, nav [aria-expanded]:visible'
    );
    const hoverCount = Math.min(await hoverables.count().catch(() => 0), 10);
    let hovered = 0;
    for (let i = 0; i < hoverCount && hovered < 2; i++) {
      if (states.length >= MAX_STATES) break;
      try {
        const target = hoverables.nth(i);
        if (!(await target.isVisible().catch(() => false))) continue;
        const label = (
          (await target.getAttribute("aria-label")) ||
          (await target.getAttribute("title")) ||
          (await target.innerText().catch(() => ""))
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 50);
        if (!label) continue;
        const before = await page.locator('[role="tooltip"]:visible, [role="menu"]:visible').count().catch(() => 0);
        await target.hover({ timeout: 1500 }).catch(() => null);
        await page.waitForTimeout(450);
        const after = await page.locator('[role="tooltip"]:visible, [role="menu"]:visible').count().catch(() => 0);
        if (after > before && (await visibleOverlay(page))) {
          addState({
            name: `Hover · ${label}`,
            route,
            state: `Hover · ${label}`,
            kind: "hover",
            role,
            description: "Hover state/popover",
            screenshot: await screenshotData(page),
          });
          hovered++;
          await page.mouse.move(2, 2).catch(() => null);
          await page.waitForTimeout(200);
        }
      } catch {
        // ignore hover failures
      }
    }
  };

  const crawlContext = async (
    label: string | undefined,
    kindDefault: DesignState["kind"],
    login: RoleAccount | null,
    startRoute: string,
    maxPages: number
  ): Promise<number> => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    let count = 0;
    try {
      if (login) {
        const { signIn } = await import("./agents/browser");
        const outcome = await signIn(page, baseUrl, {
          loginPath: company?.appLoginPath ?? "/login",
          email: login.email,
          password: login.password,
        });
        if (outcome.attempted && !outcome.ok) {
          throw new Error(
            `Could not sign in as ${login.role} on the preview app: ${outcome.error ?? "login failed"}`
          );
        }
      }
      const queue: string[] = [startRoute];
      const visited = new Set<string>();
      while (queue.length > 0 && count < maxPages && states.length < MAX_STATES) {
        const route = queue.shift() as string;
        if (visited.has(route)) continue;
        visited.add(route);
        try {
          const res = await page.goto(`${baseUrl}${route}`, {
            waitUntil: "domcontentloaded",
            timeout: 15000,
          });
          if (res && res.status() >= 400) continue;
          await page.waitForTimeout(650);
          const finalRoute = routePath(page.url(), baseUrl) || route;
          if (/^\/(login|register)\b/i.test(finalRoute) && login) continue;
          if (visited.has(finalRoute) && finalRoute !== route) continue;
          visited.add(finalRoute);
          const heading = await pageHeading(page);
          addState({
            name: heading,
            route: finalRoute,
            state: login ? `Default · ${login.role}` : "Default · Signed out",
            kind: login ? (count === 0 ? "role" : kindDefault) : kindDefault,
            role: login?.role ?? "Signed out",
            description: finalRoute,
            screenshot: await screenshotData(page),
          });
          count++;
          if (login) rolePages++;
          else signedOutPages++;

          await captureInteractive(page, finalRoute, login?.role, 3);

          const links = await discoverLinks(page, baseUrl);
          for (const link of links) {
            if (!visited.has(link) && !queue.includes(link) && queue.length < 30) {
              queue.push(link);
            }
          }
        } catch {
          // skip unreachable route
        }
      }
    } finally {
      await context.close().catch(() => null);
    }
    return count;
  };

  try {
    // 1. Signed-out pages (landing, login, register, forgot, legal etc.).
    await crawlContext(undefined, "auth", null, "/", 10);

    // 2. Signed-in crawl for each configured role.
    for (const role of roles) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      const page = await context.newPage();
      try {
        const { signIn } = await import("./agents/browser");
        const outcome = await signIn(page, baseUrl, {
          loginPath: company?.appLoginPath ?? "/login",
          email: role.email,
          password: role.password,
        });
        if (outcome.attempted && !outcome.ok) {
          throw new Error(
            `Could not sign in as ${role.role} on the preview app: ${outcome.error ?? "login failed"}`
          );
        }
        const startRoute = routePath(page.url(), baseUrl) || "/app";
        await context.close().catch(() => null);
        await crawlContext(role.role, "page", role, startRoute, MAX_PAGES);
      } finally {
        await context.close().catch(() => null);
      }
    }
  } finally {
    await browser.close().catch(() => null);
  }

  if (states.length === 0) {
    throw new Error(
      "The live preview app was reachable but no real screens could be captured. Check the preview URL and demo login."
    );
  }

  return { states, previewUrl: baseUrl, signedOutPages, rolePages };
}
