import { db } from "./db";
import { decryptSecret } from "./crypto";
import { chromiumExecutablePath, CHROMIUM_LAUNCH } from "./agents/chromium";
import type { Page } from "playwright-core";

export interface DesignState {
  id: string;
  name: string;
  route: string;
  state: string;
  kind: "page" | "dialog" | "menu" | "hover" | "state" | "role" | "auth";
  role?: string;
  description?: string;
  screenshot: string;
}

interface RoleAccount {
  role: string;
  email: string;
  password: string;
}

const MAX_PAGES = 22;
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

const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  "dialog[open]",
  '[aria-modal="true"]',
  '[data-radix-popper-content-wrapper]',
  '[data-state="open"]',
  ".modal",
  ".dialog",
  ".popover",
  ".dropdown-menu",
  ".drawer",
].join(":visible, ") + ":visible";

const HOVER_TRIGGER_SELECTOR = [
  '[aria-haspopup]',
  '[title]',
  '[data-tooltip]',
  "[data-tip]",
  "summary",
  '[aria-expanded]',
  '[class*="tooltip"]',
  '[class*="popover"]',
  '[class*="dropdown"]',
  '[class*="menu-trigger"]',
].join(":visible, ") + ":visible";

async function visibleOverlay(page: Page): Promise<boolean> {
  return (await page.locator(OVERLAY_SELECTOR).count().catch(() => 0)) > 0;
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
  // Public apps may have no login at all; only require an account when the
  // signed-out crawl turns out to be limited to auth screens (checked below).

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
    const grab = async () =>
      page.screenshot({ type: "jpeg", quality: JPEG_QUALITY });
    const toData = (buf: Buffer) => `data:image/jpeg;base64,${buf.toString("base64")}`;

    // 1. Dialogs / menus / visible state changes opened by buttons.
    const buttons = page.locator('button:visible, [role="button"]:visible');
    const buttonCount = Math.min(await buttons.count().catch(() => 0), 24);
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
      const hasPopup =
        (await buttons.nth(i).getAttribute("aria-haspopup").catch(() => null)) !== null;
      const expanded = await buttons.nth(i).getAttribute("aria-expanded").catch(() => null);
      if (
        hasPopup ||
        expanded !== null ||
        /(new|add|create|edit|delete|remove|archive|invite|upload|share|menu|options|more|filter|sort|account|profile|settings|help|plan|upgrade|billing|manage|export|disconnect|connect|open|view|show|reset|confirm|cancel|toggle|switch|tab|theme|dark|light|copy|clear|select|apply)/i.test(
          text
        )
      ) {
        candidates.push({ index: i, text });
      }
    }
    candidates.sort(
      (a, b) =>
        Number(/delete|remove|archive|reset|disconnect/i.test(a.text)) -
        Number(/delete|remove|archive|reset|disconnect/i.test(b.text))
    );
    for (const candidate of candidates.slice(0, limit + 1)) {
      if (states.length >= MAX_STATES) break;
      const guard = async (r: import("playwright-core").Route) => {
        const method = r.request().method();
        if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
          await r.continue().catch(() => null);
        } else {
          await r.abort().catch(() => null);
        }
      };
      try {
        const button = buttons.nth(candidate.index);
        if (!(await button.isVisible().catch(() => false))) continue;
        const beforeBuf = await grab();
        const beforeOverlay = await page.locator(OVERLAY_SELECTOR).count().catch(() => 0);
        await page.route("**/*", guard);
        await button.click({ timeout: 2000 }).catch(() => null);
        await page.waitForTimeout(450);
        const afterBuf = await grab();
        const afterOverlay = await page.locator(OVERLAY_SELECTOR).count().catch(() => 0);
        const changedUrl = routePath(page.url(), baseUrl) !== route;
        if (!changedUrl && afterOverlay > beforeOverlay && (await visibleOverlay(page))) {
          const heading = await page
            .locator('[role="dialog"] h2, [role="dialog"] h3, [role="dialog"] [role="heading"], dialog h2, [role="menu"] [role="menuitem"]')
            .first()
            .innerText({ timeout: 700 })
            .catch(() => "");
          addState({
            name: (heading || candidate.text).replace(/\s+/g, " ").slice(0, 70),
            route,
            state: "Dialog - " + candidate.text,
            kind: "dialog",
            role,
            description: "Opened from " + candidate.text,
            screenshot: toData(afterBuf),
          });
          await closeOverlay(page);
        } else if (
          !changedUrl &&
          !beforeBuf.equals(afterBuf) &&
          !(await visibleOverlay(page))
        ) {
          // Any visible state change (colour, toggled classes, tabs, validation
          // message) is recorded as its own screen state.
          addState({
            name: "State change - " + candidate.text,
            route,
            state: "Action - " + candidate.text,
            kind: "state",
            role,
            description: "Visible result after clicking " + candidate.text,
            screenshot: toData(afterBuf),
          });
        }
        await page.unroute("**/*", guard).catch(() => null);
        if (changedUrl) {
          await page.goto(`${baseUrl}${route}`, {
            waitUntil: "domcontentloaded",
            timeout: 15000,
          }).catch(() => null);
        } else if (await visibleOverlay(page)) {
          await closeOverlay(page);
        }
        await page.waitForTimeout(200);
      } catch {
        await page.unroute("**/*", guard).catch(() => null);
        await page.goto(`${baseUrl}${route}`, {
          waitUntil: "domcontentloaded",
          timeout: 15000,
        }).catch(() => null);
      }
    }

    // 2. Hover states: overlays, tooltips, or any computed-style change.
    const hoverables = page.locator(
      HOVER_TRIGGER_SELECTOR + ', button:visible, a:visible, [role="button"]:visible'
    );
    const hoverCount = Math.min(await hoverables.count().catch(() => 0), 14);
    let hovered = 0;
    for (let i = 0; i < hoverCount && hovered < 3; i++) {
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
        const styleBefore = await target
          .evaluate((el) => {
            const s = getComputedStyle(el);
            return [
              s.backgroundColor,
              s.color,
              s.borderColor,
              s.boxShadow,
              s.transform,
              s.opacity,
              s.textDecorationLine,
              s.outlineColor,
              s.cursor,
            ].join("|");
          })
          .catch(() => "");
        const beforeBuf = await grab();
        const beforeOverlay = await page.locator(OVERLAY_SELECTOR).count().catch(() => 0);
        await target.hover({ timeout: 1500 }).catch(() => null);
        await page.waitForTimeout(400);
        const styleAfter = await target
          .evaluate((el) => {
            const s = getComputedStyle(el);
            return [
              s.backgroundColor,
              s.color,
              s.borderColor,
              s.boxShadow,
              s.transform,
              s.opacity,
              s.textDecorationLine,
              s.outlineColor,
              s.cursor,
            ].join("|");
          })
          .catch(() => "");
        const afterBuf = await grab();
        const afterOverlay = await page.locator(OVERLAY_SELECTOR).count().catch(() => 0);
        const overlay = afterOverlay > beforeOverlay && (await visibleOverlay(page));
        const styleChanged = styleBefore !== styleAfter && Boolean(styleBefore);
        if ((overlay || styleChanged) && !beforeBuf.equals(afterBuf)) {
          addState({
            name: "Hover - " + label,
            route,
            state: "Hover - " + label,
            kind: "hover",
            role,
            description: overlay ? "Hover popover/tooltip" : "Hover style state",
            screenshot: toData(afterBuf),
          });
          hovered++;
        }
        await page.mouse.move(2, 2).catch(() => null);
        await page.waitForTimeout(150);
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
          await page
            .waitForLoadState("networkidle", { timeout: 2500 })
            .catch(() => null);
          await page.waitForTimeout(700);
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
  if (
    roles.length === 0 &&
    states.every((state) =>
      /^\/(login|signin|sign-in|register|signup|forgot|reset|verify|auth)(\/|$)/i.test(state.route)
    )
  ) {
    throw new Error(
      "The preview app only exposed sign-in screens. Add a demo test account in Workspace → Live preview app so Design can capture the signed-in screens."
    );
  }

  return { states, previewUrl: baseUrl, signedOutPages, rolePages };
}
