import { db } from "./db";
import { decryptSecret } from "./crypto";
import { chromiumExecutablePath, CHROMIUM_LAUNCH } from "./agents/chromium";
import type { Page } from "playwright-core";

export interface DesignState {
  id: string;
  name: string;
  route: string;
  state: string;
  kind: "page" | "dialog" | "menu" | "hover" | "state" | "role" | "auth" | "scroll";
  role?: string;
  description?: string;
  screenshot: string;
}

export type GenericEditAction =
  | "remove"
  | "replace_text"
  | "style"
  | "add_control"
  | "add_section"
  | "set_attribute"
  | "hide"
  | "none";

export interface GenericEditStep {
  action: GenericEditAction;
  targetText?: string;
  replacementText?: string;
  selector?: string;
  styleProperty?: string;
  styleValue?: string;
  styles?: Record<string, string>;
  controlType?: string;
  controlLabel?: string;
  controlPlaceholder?: string;
  nearText?: string;
  attribute?: string;
  attributeValue?: string;
  sectionTitle?: string;
  sectionText?: string;
  bullets?: string[];
  all?: boolean;
  position?: string;
}

export interface GenericDesignEdit extends GenericEditStep {
  route?: string;
  edits?: GenericEditStep[];
}

interface RoleAccount {
  role: string;
  email: string;
  password: string;
}

const MAX_PAGES = 120;
const MAX_STATES = 420;
const MAX_SCROLL_STATES = 3;
const JPEG_QUALITY = 42;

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

async function screenshotData(page: Page, fullPage = false): Promise<string> {
  const buffer = await page.screenshot({
    type: "jpeg",
    quality: JPEG_QUALITY,
    fullPage,
  });
  return `data:image/jpeg;base64,${buffer.toString("base64")}`;
}

/**
 * Browser script that scrolls to the block matching the request's target copy
 * or keywords. Quoted target phrases carry extra weight, then the element with
 * the most keyword hits, with ties going to the tightest block.
 */
function focusScrollScript(terms: string[]): string {
  return `(() => {
    const terms = ${JSON.stringify(terms)};
    const phraseTerms = terms.filter((term) => term.includes(" ") || term.length >= 12);
    const wordTerms = terms.filter((term) => !phraseTerms.includes(term));
    const norm = (el) => ((el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase());
    const all = Array.from(document.querySelectorAll("h1, h2, h3, h4, p, a, button, label, li, strong, em, span, div, section, article, main"));
    const scored = [];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 8) continue;
      const text = norm(el);
      if (!text || text.length > 700) continue;
      const phraseHits = phraseTerms.filter((term) => text.includes(term)).length;
      const wordHits = wordTerms.filter((term) => text.includes(term)).length;
      if (phraseHits === 0 && wordHits === 0) continue;
      scored.push({ el, score: phraseHits * 20 + wordHits, len: text.length });
    }
    scored.sort((a, b) => b.score - a.score || a.len - b.len);
    let target = scored.length ? scored[0].el : null;
    if (target && ["STRONG", "EM", "SPAN", "B"].includes(target.tagName)) {
      const block = target.closest("div, p, li, article");
      if (block && block !== document.body && norm(block).length <= 360) target = block;
    }
    if (target) {
      target.scrollIntoView({ block: "center" });
      return 1;
    }
    window.scrollTo(0, 0);
    return 0;
  })()`;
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
export interface LivePaletteColor {
  value: string;
  count: number;
  roles: Record<string, number>;
  samples: string[];
}

export interface LiveDesignObservations {
  palette: LivePaletteColor[];
  fonts: string[];
  typeScale: number[];
  radius: string | null;
}

export async function captureDesignStates(
  companyId: string,
  options?: { baseUrl?: string; knownRoutes?: string[] }
): Promise<{
  states: DesignState[];
  previewUrl: string;
  signedOutPages: number;
  rolePages: number;
  observations: LiveDesignObservations;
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
  const baseUrl = ((options?.baseUrl ?? company?.appBaseUrl) ?? "").trim().replace(/\/$/, "");
  if (!baseUrl) {
    throw new Error(
      "No live preview app URL is configured for this repository. Set it in Workspace → Live preview app before syncing Design."
    );
  }
  const knownRoutes = Array.from(
    new Set(
      (options?.knownRoutes ?? [])
        .map((route) => route.trim())
        .filter((route) => route.startsWith("/") && !route.includes(":") && !route.includes("*"))
    )
  );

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
  const paletteMap = new Map<string, LivePaletteColor>();
  const fontSet = new Set<string>();
  const sizeSet = new Set<number>();
  const radiusCounts = new Map<string, number>();

  const collectObservations = async (page: Page) => {
    try {
      const obs = await page.evaluate(() => {
        const out: Array<{ value: string; role: string; sample: string }> = [];
        const norm = (raw: string): string | null => {
          if (!raw) return null;
          const m = raw.match(/rgba?\(([^)]+)\)/i);
          if (!m) {
            if (/^#[0-9a-f]{3,8}$/i.test(raw.trim())) return raw.trim().toUpperCase();
            return null;
          }
          const parts = m[1].split(",").map((v) => parseFloat(v.trim()));
          if (parts.length >= 4 && parts[3] < 0.55) return null;
          const hex = parts
            .slice(0, 3)
            .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
            .join("");
          return `#${hex.toUpperCase()}`;
        };
        const add = (raw: string, role: string, sample: string) => {
          const value = norm(raw);
          if (!value) return;
          out.push({ value, role, sample });
        };
        const elements = document.querySelectorAll(
          'body, header, nav, aside, main, button, a, input, select, textarea, h1, h2, h3, h4, p, label, th, td, [role="button"], [role="tab"], [class*="card"], [class*="badge"], [class*="btn"], [class*="active"], [class*="selected"], [class*="primary"]'
        );
        let count = 0;
        for (const el of Array.from(elements)) {
          if (count >= 650) break;
          const html = el as HTMLElement;
          const rect = html.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const s = getComputedStyle(html);
          if (s.display === "none" || s.visibility === "hidden") continue;
          count++;
          const tag = html.tagName.toLowerCase();
          const cls = typeof html.className === "string" ? html.className : "";
          const sample = (html.innerText || html.getAttribute("aria-label") || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 32);
          const isButton =
            tag === "button" ||
            html.getAttribute("role") === "button" ||
            /(^|\s)(btn|button)(\s|$)/i.test(cls);
          const isSecondaryButton =
            /(^|\s)(secondary|ghost|outline|tertiary|btn-secondary|btn-ghost|btn-outline|link-button)(\s|$)/i.test(
              cls
            );
          const selected =
            html.getAttribute("aria-pressed") === "true" ||
            html.getAttribute("aria-selected") === "true" ||
            html.getAttribute("aria-current") !== null ||
            /(^|\s)(active|selected|current|btn-primary|primary)(\s|$)/i.test(cls) ||
            (isButton && !isSecondaryButton);
          const isCard = /(^|\s)(card|panel)(\s|$)/i.test(cls) || tag === "main" || tag === "aside";
          const isBadge = /(^|\s)(badge|pill|chip|tag)(\s|$)/i.test(cls);

          if (tag === "body" || tag === "html") {
            add(s.backgroundColor, "Canvas", "page");
            add(s.color, "Text", "body");
          } else if (isButton) {
            add(s.backgroundColor, selected ? "Button selected bg" : "Button unselected bg", sample);
            add(s.color, selected ? "Button selected text" : "Button unselected text", sample);
            add(s.borderTopColor, selected ? "Button selected border" : "Button unselected border", sample);
          } else if (tag === "a") {
            add(s.color, selected ? "Nav selected text" : "Link text", sample);
            if (selected) add(s.backgroundColor, "Nav selected bg", sample);
          } else if (tag === "input" || tag === "select" || tag === "textarea") {
            add(s.backgroundColor, "Input background", sample);
            add(s.color, "Input text", sample);
            add(s.borderTopColor, "Input border", sample);
          } else if (/^h[1-4]$/.test(tag)) {
            add(s.color, "Heading text", sample);
          } else if (isBadge) {
            add(s.backgroundColor, "Badge background", sample);
            add(s.color, "Badge text", sample);
          } else if (isCard) {
            add(s.backgroundColor, "Surface", sample);
            add(s.borderTopColor, "Border", sample);
          } else if (tag === "p" || tag === "label" || tag === "span" || tag === "td" || tag === "th") {
            if (sample) add(s.color, "Text", sample);
          }
        }
        const fonts: string[] = [];
        const sizes: number[] = [];
        const radii: string[] = [];
        const bodyStyle = getComputedStyle(document.body);
        if (bodyStyle.fontFamily) fonts.push(bodyStyle.fontFamily.split(",")[0].replace(/["']/g, "").trim());
        for (const h of Array.from(document.querySelectorAll("h1, h2, h3, p, button"))) {
          const hs = getComputedStyle(h as Element);
          const fam = hs.fontFamily.split(",")[0].replace(/["']/g, "").trim();
          if (fam && !fonts.includes(fam)) fonts.push(fam);
          const px = Math.round(parseFloat(hs.fontSize));
          if (Number.isFinite(px) && px >= 10 && px <= 72) sizes.push(px);
        }
        for (const el of Array.from(document.querySelectorAll("button, input, [class*='card'], [class*='panel']"))) {
          const r = getComputedStyle(el as Element).borderTopLeftRadius;
          if (r && r !== "0px") radii.push(r);
        }
        return { colors: out, fonts, sizes, radii };
      });
      for (const item of obs.colors) {
        let entry = paletteMap.get(item.value);
        if (!entry) {
          entry = { value: item.value, count: 0, roles: {}, samples: [] };
          paletteMap.set(item.value, entry);
        }
        entry.count++;
        entry.roles[item.role] = (entry.roles[item.role] ?? 0) + 1;
        if (entry.samples.length < 4 && item.sample && !entry.samples.includes(item.sample)) {
          entry.samples.push(item.sample);
        }
      }
      for (const font of obs.fonts) if (font) fontSet.add(font);
      for (const size of obs.sizes) if (size) sizeSet.add(size);
      for (const radius of obs.radii) {
        radiusCounts.set(radius, (radiusCounts.get(radius) ?? 0) + 1);
      }
    } catch {
      // observation failures must never break capture
    }
  };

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
    const hoverCount = Math.min(await hoverables.count().catch(() => 0), 24);
    let hovered = 0;
    for (let i = 0; i < hoverCount && hovered < 5; i++) {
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
      const queue: string[] = [startRoute, ...knownRoutes].filter(
        (route, index, arr) => arr.indexOf(route) === index
      );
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
          await collectObservations(page);
          const heading = await pageHeading(page);
          addState({
            name: heading,
            route: finalRoute,
            state: login ? `Default · ${login.role}` : "Default · Signed out",
            kind: login ? (count === 0 ? "role" : kindDefault) : kindDefault,
            role: login?.role ?? "Signed out",
            description: finalRoute,
            screenshot: await screenshotData(page, true),
          });
          count++;
          if (login) rolePages++;
          else signedOutPages++;

          // Scroll states: long pages are captured below the fold too, as
          // separate viewport states alongside the full-page default.
          const scrollInfo = await page
            .evaluate(() => ({
              height: document.documentElement.scrollHeight,
              viewport: window.innerHeight,
              width: document.documentElement.scrollWidth,
              clientWidth: window.innerWidth,
            }))
            .catch(() => ({ height: 0, viewport: 0, width: 0, clientWidth: 0 }));
          if (
            scrollInfo.height > scrollInfo.viewport * 1.18 &&
            scrollInfo.viewport > 0
          ) {
            const maxSteps = Math.min(
              MAX_SCROLL_STATES,
              Math.ceil((scrollInfo.height - scrollInfo.viewport) / (scrollInfo.viewport * 0.8))
            );
            for (let step = 1; step <= maxSteps && states.length < MAX_STATES; step++) {
              const y = Math.min(
                scrollInfo.height - scrollInfo.viewport,
                Math.round(step * scrollInfo.viewport * 0.8)
              );
              await page.evaluate((top) => window.scrollTo(0, top), y).catch(() => null);
              await page.waitForTimeout(250);
              addState({
                name: `${heading} - scroll ${step + 1}`,
                route: finalRoute,
                state: `Scroll ${step + 1} · ${login?.role ?? "Signed out"}`,
                kind: "scroll",
                role: login?.role ?? "Signed out",
                description: `Scrolled section at ${Math.round((y / Math.max(1, scrollInfo.height - scrollInfo.viewport)) * 100)}%`,
                screenshot: await screenshotData(page),
              });
            }
            await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
            await page.waitForTimeout(150);
          }

          await captureInteractive(page, finalRoute, login?.role, 5);

          const links = await discoverLinks(page, baseUrl);
          for (const link of links) {
            if (!visited.has(link) && !queue.includes(link)) {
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
    await crawlContext(
      undefined,
      "auth",
      null,
      "/",
      Math.min(MAX_PAGES, Math.max(40, knownRoutes.length + 10))
    );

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

  const radiusTop = [...radiusCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    states,
    previewUrl: baseUrl,
    signedOutPages,
    rolePages,
    observations: {
      palette: [...paletteMap.values()].sort((a, b) => b.count - a.count),
      fonts: [...fontSet].slice(0, 4),
      typeScale: [...sizeSet].sort((a, b) => a - b).slice(0, 10),
      radius: radiusTop,
    },
  };
}

/**
 * Capture the live baseline app at each proposed screen route, apply the
 * request's removal intent to the real DOM, and screenshot the result. This
 * gives the design-change view an authentic "after" in the app's own style
 * instead of a generic mock. Returns { [screenKey]: dataUrl }.
 */
export async function captureProposedDesignScreens(args: {
  previewUrl: string;
  screens: Array<{
    name: string;
    route?: string | null;
    changes?: string[];
    purpose?: string;
    change?: string;
    baselineId?: string;
  }>;
  designSystem?: { primary?: string; radius?: string; brand?: string };
  focusTerms: string[];
  removalIntent: boolean;
  replacement?: { from: string; to: string; type?: "text" | "color" } | null;
  addField?: string;
  styleFix?: {
    kind?: "padding" | "buttons";
    property: string;
    terms: string[];
    rounded?: boolean;
    larger?: boolean;
  } | null;
  navAdd?: { label: string; href: string } | null;
  searchAdd?: { placeholder: string; pageTerm?: string } | null;
  navScope?: boolean;
  validationFix?: { message: string } | null;
  genericEdit?: GenericDesignEdit | null;
}): Promise<{ shots: Record<string, string>; beforeShots: Record<string, string> }> {
  const baseUrl = (args.previewUrl || "").trim().replace(/\/$/, "");
  const hasNewScreen = args.screens.some((screen) => screen.change === "new");
  const hasGenericEdit = Boolean(
    args.genericEdit && args.genericEdit.action && args.genericEdit.action !== "none"
  );
  if (
    (!baseUrl && !hasNewScreen) ||
    args.screens.length === 0 ||
    (!args.removalIntent &&
      !args.replacement &&
      !args.addField &&
      !args.styleFix &&
      !args.navAdd &&
      !args.searchAdd &&
      !args.validationFix &&
      !hasNewScreen &&
      !hasGenericEdit)
  ) {
    return { shots: {}, beforeShots: {} };
  }
  const terms = Array.from(
    new Set(
      args.focusTerms
        .map((term) => term.toLowerCase().trim())
        .filter((term) => term.length >= 3)
    )
  );
  if (args.removalIntent && terms.length === 0) return { shots: {}, beforeShots: {} };
  if (
    !args.removalIntent &&
    !args.replacement &&
    !args.addField &&
    !args.styleFix &&
    !args.navAdd &&
    !args.searchAdd &&
    !args.validationFix &&
    !hasNewScreen &&
    !hasGenericEdit
  ) {
    return { shots: {}, beforeShots: {} };
  }

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({
    ...CHROMIUM_LAUNCH,
    executablePath: chromiumExecutablePath(),
  });
  const shots: Record<string, string> = {};
  const beforeShots: Record<string, string> = {};
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    for (const screen of args.screens.slice(0, 3)) {
      const route = (screen.route || "/").trim();
      if (screen.change === "new") {
        const key = route || screen.name;
        if (!route.startsWith("/")) continue;
        try {
          const esc = (value: string) =>
            value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
          const primary = args.designSystem?.primary || "#111111";
          const radius = args.designSystem?.radius || "12px";
          const brand = args.designSystem?.brand || "App";
          const name = esc(screen.name || route);
          const purpose = esc(screen.purpose || `New screen for ${route}`);
          const html = `<!doctype html><html><head><meta charset="utf-8"><style>
            *{box-sizing:border-box}body{margin:0;font-family:'Plus Jakarta Sans',system-ui,sans-serif;background:#faf9f6;color:#111}
            .top{display:flex;justify-content:space-between;align-items:center;padding:20px 44px;border-bottom:1px solid #e5e5e5;background:#fff}
            .brand{font-weight:700;letter-spacing:.14em;text-transform:uppercase;font-size:13px}
            nav{display:flex;gap:18px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#555}
            main{max-width:1040px;margin:0 auto;padding:48px 44px}
            .eyebrow{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#777;margin:0 0 10px}
            h1{font-size:38px;margin:0 0 12px;font-weight:600}
            .sub{color:#666;max-width:640px;line-height:1.6;margin:0 0 28px;font-size:15px}
            .card{background:#fff;border:1px solid #e6e6e6;border-radius:${radius};padding:24px;margin-bottom:18px}
            .row{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:16px}
            .tile{border:1px solid #ededed;border-radius:${radius};padding:16px;background:#fff}
            .line{height:10px;background:#ececec;border-radius:4px;margin:8px 0}
            .accent{height:34px;width:130px;background:${primary};border-radius:${radius}}
            .bar{height:12px;width:42%;background:${primary};border-radius:${radius}}
          </style></head><body>
          <div class="top"><span class="brand">${esc(brand)}</span><nav><span>Home</span><span>Explore</span><span>Account</span></nav></div>
          <main>
            <p class="eyebrow">New screen · ${esc(route)}</p>
            <h1>${name}</h1>
            <p class="sub">${purpose}</p>
            <div class="card">
              <div class="bar"></div>
              <div class="row">
                ${[1, 2, 3].map(() => `<div class="tile"><div class="line" style="width:46%"></div><div class="line" style="width:82%"></div><div class="line" style="width:64%"></div></div>`).join("")}
              </div>
            </div>
            <div class="card">
              <div class="line" style="width:30%"></div>
              <div class="line" style="width:72%"></div>
              <div class="accent" style="margin-top:16px"></div>
            </div>
          </main></body></html>`;
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.setContent(html, { waitUntil: "load" });
          await page.waitForTimeout(150);
          const buffer = await page.screenshot({ type: "jpeg", quality: 55 });
          shots[key] = `data:image/jpeg;base64,${buffer.toString("base64")}`;
          if (screen.name) shots[screen.name] = shots[key];
        } catch (err) {
          console.warn("[design-capture] new-screen mock failed:", (err as Error).message);
        }
        continue;
      }
      if (!baseUrl || !route.startsWith("/")) continue;
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle", timeout: 25000 });
        await page.waitForTimeout(500);
        // Start from the affected section named by the request, not page top.
        await page.evaluate(focusScrollScript(terms)).catch(() => 0);
        await page.waitForTimeout(180);
        let removed = 0;
        let editBefore: Buffer | null = null;
        const genericSteps = args.genericEdit
          ? args.genericEdit.edits && args.genericEdit.edits.length > 0
            ? args.genericEdit.edits
            : [args.genericEdit]
          : [];
        if (
          args.genericEdit &&
          genericSteps.some((step) => step && step.action && step.action !== "none")
        ) {
          const geRoot = args.genericEdit;
          let genericTotal = 0;
          for (const step of genericSteps.slice(0, 6)) {
            if (!step || !step.action || step.action === "none") continue;
            const ge = { ...geRoot, ...step } as GenericDesignEdit;
          const genericStop = new Set([
            "the", "and", "for", "with", "this", "that", "from", "into", "onto",
            "button", "buttons", "link", "links", "page", "pages", "screen",
            "screens", "site", "add", "remove", "removed", "change", "make",
            "style", "color", "colour", "text", "near", "below", "above",
            "field", "input", "form", "section", "area", "should", "look",
          ]);
          const geTerms = Array.from(
            new Set(
              ((ge.targetText || "").toLowerCase().match(/[a-z0-9']+/g) ?? []).filter(
                (word) => word.length >= 3 && !genericStop.has(word)
              )
            )
          );
          const locator = `(() => {
            const rawSelector = ${JSON.stringify(ge.selector || "")};
            const genericSelector = /^(a|button|input|div|span|p|section|form|button\\s*,\\s*a|a\\s*,\\s*button)$/i.test(rawSelector.trim());
            const selector = genericSelector ? "" : rawSelector;
            const terms = ${JSON.stringify(geTerms)};
            const norm = (el) => ((el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase());
            const findTarget = () => {
              if (selector) { try { const el = document.querySelector(selector); if (el) return el; } catch (e) {} }
              if (terms.length === 0) return null;
              const all = Array.from(document.querySelectorAll("a, button, input, textarea, select, h1, h2, h3, h4, p, li, label, strong, span, div, section, article"));
              const phraseTerms = terms.filter((k) => k.includes(" ") || k.length >= 12);
              const wordTerms = terms.filter((k) => !phraseTerms.includes(k));
              const scored = [];
              for (const el of all) {
                const text = norm(el);
                if (!text || text.length > 700) continue;
                const phraseHits = phraseTerms.filter((k) => text.includes(k)).length;
                const wordHits = wordTerms.filter((k) => text.includes(k)).length;
                if (phraseHits === 0 && wordHits === 0) continue;
                scored.push({ el, hits: phraseHits * 20 + wordHits, len: text.length });
              }
              // Prefer quoted target-copy matches then most keyword hits; ties go
              // to the tightest block, so screenshots frame the affected section.
              scored.sort((a, b) => b.hits - a.hits || a.len - b.len);
              let found = scored.length ? scored[0].el : null;
              if (found && ["STRONG", "EM", "SPAN", "B", "SMALL", "LABEL"].includes(found.tagName)) {
                const block = found.closest("div, p, li");
                if (block && block !== document.body && norm(block).length <= 320) found = block;
              }
              return found;
            };`;
          const located = Number(
            await page.evaluate(`${locator}
              const el = findTarget();
              if (!el) return 0;
              el.scrollIntoView({ block: "center" });
              return 1;
            })()`)
          );
          if (located > 0) {
            if (!editBefore) {
              await page.waitForTimeout(200);
              editBefore = await page.screenshot({ type: "jpeg", quality: 55 });
            }
            if (ge.action === "remove" || ge.action === "hide") {
              removed = Number(
                await page.evaluate(`${locator}
                  const removeSelector = genericSelector ? "" : ${JSON.stringify(ge.selector || "")};
                  const removeAll = ${JSON.stringify(Boolean(ge.all))} && Boolean(removeSelector);
                  const targets = [];
                  if (removeAll) {
                    try { document.querySelectorAll(removeSelector).forEach((el) => targets.push(el)); } catch (e) {}
                  } else {
                    const el = findTarget();
                    if (el) targets.push(el);
                  }
                  let count = 0;
                  for (const el of targets) {
                    if (!el || el === document.body || el === document.documentElement) continue;
                    if (${JSON.stringify(ge.action)} === "hide") {
                      el.style.display = "none";
                    } else {
                      const parentLi = el.closest("li");
                      el.remove();
                      if (parentLi && !(parentLi.innerText || "").trim()) parentLi.remove();
                    }
                    count++;
                  }
                  return count;
                })()`)
              );
            } else if (ge.action === "replace_text") {
              const from = ge.targetText || "";
              const to = ge.replacementText || "";
              if (from && to) {
                removed = Number(
                  await page.evaluate(`${locator}
                    const from = ${JSON.stringify(from)};
                    const to = ${JSON.stringify(to)};
                    const words = from.trim().split(/\\s+/).filter(Boolean).map(function (w) {
                      return w.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
                    });
                    const re = new RegExp(words.join("\\\\s+"), "i");
                    let count = 0;
                    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                    const nodes = [];
                    while (walker.nextNode()) nodes.push(walker.currentNode);
                    for (const node of nodes) {
                      const value = node.nodeValue || "";
                      if (re.test(value)) {
                        node.nodeValue = value.replace(re, to);
                        count++;
                      }
                    }
                    if (count === 0) {
                      const el = findTarget();
                      if (el) { el.textContent = to; count = 1; }
                    }
                    return count;
                  })()`)
                );
              }
            } else if (ge.action === "style") {
              const cleanProp = (value: string) => value.replace(/[^a-z-]/gi, "");
              const cleanVal = (value: string) => value.replace(/[;{}]/g, "");
              const styleEntries: Array<[string, string]> = [];
              if (ge.styles && typeof ge.styles === "object") {
                for (const [key, value] of Object.entries(ge.styles)) {
                  if (key && value != null) styleEntries.push([cleanProp(key), cleanVal(String(value))]);
                }
              }
              if (ge.styleProperty && ge.styleValue) {
                styleEntries.push([cleanProp(ge.styleProperty), cleanVal(ge.styleValue)]);
              }
              const entries = styleEntries.filter(([prop, val]) => prop && val);
              if (entries.length > 0) {
                removed = Number(
                  await page.evaluate(`${locator}
                    const entries = ${JSON.stringify(entries)};
                    const styleSelector = genericSelector ? "" : ${JSON.stringify(ge.selector || "")};
                    const applyAll = ${JSON.stringify(Boolean(ge.all))} && Boolean(styleSelector);
                    const targets = [];
                    if (applyAll) {
                      try { document.querySelectorAll(styleSelector).forEach((el) => targets.push(el)); } catch (e) {}
                    } else {
                      const el = findTarget();
                      if (el) targets.push(el);
                    }
                    let count = 0;
                    for (const el of targets) {
                      for (const pair of entries) el.style.setProperty(pair[0], pair[1]);
                      count++;
                    }
                    return count;
                  })()`)
                );
              }
            } else if (ge.action === "set_attribute") {
              const attr = (ge.attribute || "").replace(/[^a-z0-9_-]/gi, "").toLowerCase();
              const allowed = ["href", "src", "placeholder", "title", "alt", "aria-label", "target", "rel", "value", "name", "type", "disabled", "required"];
              if (allowed.includes(attr)) {
                removed = Number(
                  await page.evaluate(`${locator}
                    const el = findTarget();
                    if (!el) return 0;
                    ${ge.attributeValue != null ? "el.setAttribute(" + JSON.stringify(attr) + ", " + JSON.stringify(String(ge.attributeValue)) + ");" : "el.removeAttribute(" + JSON.stringify(attr) + ");"}
                    return 1;
                  })()`)
                );
              }
            } else if (ge.action === "add_section") {
              const title = ge.sectionTitle || ge.controlLabel || "New section";
              const text = ge.sectionText || ge.controlPlaceholder || "";
              const bullets = Array.isArray(ge.bullets) ? ge.bullets.filter((x) => typeof x === "string" && x.trim()).slice(0, 8) : [];
              const palette = args.designSystem || {};
              removed = Number(
                await page.evaluate(`${locator}
                  const title = ${JSON.stringify(title)};
                  const text = ${JSON.stringify(text)};
                  const bullets = ${JSON.stringify(bullets)};
                  const primary = ${JSON.stringify(palette.primary || "#111111")};
                  const radius = ${JSON.stringify(palette.radius || "12px")};
                  const nearEl = findTarget();
                  const host = nearEl && nearEl.parentElement ? nearEl.parentElement : (document.querySelector("main") || document.body);
                  if (!host) return 0;
                  const section = document.createElement("section");
                  section.style.cssText = "margin:28px 0;padding:24px;border:1px solid #e6e6e6;border-radius:" + radius + ";background:#fff;";
                  const heading = document.createElement("h2");
                  heading.textContent = title;
                  heading.style.cssText = "margin:0 0 10px;font-size:22px;line-height:1.3;color:#111;";
                  section.appendChild(heading);
                  if (text) {
                    const p = document.createElement("p");
                    p.textContent = text;
                    p.style.cssText = "margin:0 0 12px;font-size:14px;line-height:1.6;color:#555;";
                    section.appendChild(p);
                  }
                  if (bullets.length > 0) {
                    const ul = document.createElement("ul");
                    ul.style.cssText = "margin:0;padding-left:18px;font-size:14px;line-height:1.7;color:#333;";
                    for (const b of bullets) {
                      const li = document.createElement("li");
                      li.textContent = b;
                      ul.appendChild(li);
                    }
                    section.appendChild(ul);
                  }
                  const accent = document.createElement("div");
                  accent.style.cssText = "height:4px;width:64px;background:" + primary + ";border-radius:" + radius + ";margin-top:16px;";
                  section.appendChild(accent);
                  if (nearEl && nearEl.parentElement) {
                    if (${JSON.stringify(ge.position || "after")} === "before") nearEl.parentElement.insertBefore(section, nearEl);
                    else nearEl.parentElement.insertBefore(section, nearEl.nextSibling);
                  } else {
                    host.appendChild(section);
                  }
                  section.scrollIntoView({ block: "center" });
                  return 1;
                })()`)
              );
            } else if (ge.action === "add_control") {
              const controlType = (ge.controlType || "text").toLowerCase();
              const label = ge.controlLabel || ge.targetText || "New field";
              const placeholder = ge.controlPlaceholder || label;
              const near = ge.nearText || ge.targetText || "";
              removed = Number(
                await page.evaluate(`${locator}
                  const type = ${JSON.stringify(controlType)};
                  const labelText = ${JSON.stringify(label)};
                  const placeholder = ${JSON.stringify(placeholder)};
                  const nearText = ${JSON.stringify(near)};
                  const nearEl = nearText ? findTarget() : null;
                  let host = nearEl ? (nearEl.closest("form") || nearEl.parentElement) : null;
                  if (!host) host = document.querySelector("form") || document.querySelector("main") || document.body;
                  if (!host) return 0;
                  const isButton = type === "button";
                  const tag = isButton ? "button" : type === "textarea" ? "textarea" : "select";
                  const input = document.createElement(isButton || type === "textarea" || type === "select" ? tag : "input");
                  if (isButton) {
                    input.textContent = labelText;
                    input.type = "button";
                    input.style.cssText = "display:inline-block;margin:12px 0;padding:12px 18px;border:0;border-radius:8px;font:inherit;background:#111;color:#fff;cursor:pointer;";
                  } else {
                    if (input.tagName === "INPUT") {
                      input.type = ["text", "email", "number", "tel", "search", "date"].includes(type) ? type : "text";
                    }
                    input.placeholder = placeholder;
                    input.setAttribute("aria-label", labelText);
                    input.style.cssText = "display:block;width:100%;max-width:420px;margin:12px 0;padding:12px 14px;border:1px solid #bdbdbd;border-radius:8px;font:inherit;background:#fff;color:#111;box-sizing:border-box;";
                  }
                  if (host.tagName === "FORM") {
                    const submit = host.querySelector("button[type='submit'], button:not([type]), input[type='submit']");
                    const anchor = submit || null;
                    if (anchor && anchor.parentElement) {
                      anchor.parentElement.insertBefore(input, anchor);
                      if (!isButton && anchor.parentElement !== host) {
                        const lab = document.createElement("label");
                        lab.textContent = labelText;
                        lab.style.cssText = "display:block;font-size:12px;margin:10px 0 4px;color:#333;";
                        anchor.parentElement.insertBefore(lab, input);
                      }
                    } else {
                      host.appendChild(input);
                    }
                  } else {
                    host.insertBefore(input, host.firstChild);
                  }
                  input.scrollIntoView({ block: "center" });
                  return 1;
                })()`)
              );
            }
          }
          genericTotal += removed;
          removed = 0;
          }
          removed = genericTotal;
        } else if (args.removalIntent) {
        await page.evaluate(`(() => {
          const keywords = ${JSON.stringify(terms)};
          const navScope = ${JSON.stringify(Boolean(args.navScope))};
          const norm = (el) => ((el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase());
          const requiredMatches = keywords.length >= 2 ? Math.max(2, Math.ceil(keywords.length * 0.6)) : 1;
          const matches = (el) => {
            const text = norm(el);
            if (!text || text.length > 260) return false;
            const hits = keywords.filter((keyword) => text.includes(keyword)).length;
            return hits >= Math.min(requiredMatches, keywords.length);
          };
          const all = Array.from(document.querySelectorAll("button, a, form, p, label, div, span, li, h1, h2, h3, h4, strong, b, em, small"));
          const candidates = all.filter((el) => matches(el) && !Array.from(el.querySelectorAll("*")).some((child) => matches(child)));
          for (const el of candidates) {
            if (!navScope && el.closest("header, nav, footer")) continue;
            el.scrollIntoView({ block: "center" });
            return 1;
          }
          return 0;
        })()`);
        await page.waitForTimeout(200);
        editBefore = await page.screenshot({ type: "jpeg", quality: 55 });
        removed = Number(await page.evaluate(`(() => {
          const keywords = ${JSON.stringify(terms)};
          const navScope = ${JSON.stringify(Boolean(args.navScope))};
          const norm = (el) => ((el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().toLowerCase());
          const requiredMatches = keywords.length >= 2 ? Math.max(2, Math.ceil(keywords.length * 0.6)) : 1;
          const matches = (el) => {
            const text = norm(el);
            if (!text || text.length > 260) return false;
            const hits = keywords.filter((keyword) => text.includes(keyword)).length;
            return hits >= Math.min(requiredMatches, keywords.length);
          };
          const all = Array.from(document.querySelectorAll("button, a, form, p, label, div, span, li, h1, h2, h3, h4, strong, b, em, small"));
          const candidates = all.filter((el) => matches(el) && !Array.from(el.querySelectorAll("*")).some((child) => matches(child)));
          const removedTargets = [];
          for (const el of candidates) {
            if (!el.isConnected) continue;
            if (!navScope && el.closest("header, nav, footer")) continue;
            const text = norm(el);
            const form = el.closest("form");
            let target = null;
            if (el.matches("button, a")) target = form || el;
            else if (form && keywords.some((k) => text.includes(k))) target = form;
            else if (["STRONG", "EM", "SPAN", "B", "SMALL", "LABEL"].includes(el.tagName)) {
              const block = el.closest("div, p, li");
              const blockText = block ? norm(block) : "";
              target =
                block &&
                block !== document.body &&
                blockText.length <= 320 &&
                keywords.some((k) => blockText.includes(k))
                  ? block
                  : el;
            } else target = el;
            if (target && target !== document.body && target !== document.documentElement) {
              const parentLi = target.closest("li");
              target.remove();
              if (parentLi && !(parentLi.innerText || "").trim()) parentLi.remove();
              removedTargets.push(target);
            }
          }
          if (removedTargets.length > 0) {
            document.querySelectorAll(".auth-divider, [class*='divider']").forEach((el) => {
              const text = norm(el);
              if (text === "or" || text === "") el.remove();
            });
          }
          return removedTargets.length;
        })()`));
        } else if (!args.replacement && args.navAdd) {
          removed = Number(
            await page.evaluate(`(() => {
              const label = ${JSON.stringify(args.navAdd!.label)};
              const href = ${JSON.stringify(args.navAdd!.href)};
              const nav = document.querySelector("header nav, header, nav");
              if (!nav) return 0;
              const links = Array.from(nav.querySelectorAll("a[href]"));
              const template = links[links.length - 1];
              if (template && template.parentElement) {
                const clone = template.cloneNode(true);
                clone.textContent = label;
                clone.setAttribute("href", href);
                template.parentElement.insertBefore(clone, template.nextSibling);
              } else {
                const a = document.createElement("a");
                a.href = href;
                a.textContent = label;
                a.style.marginLeft = "16px";
                nav.appendChild(a);
              }
              return 1;
            })()`)
          );
        } else if (!args.replacement && args.searchAdd) {
          removed = Number(
            await page.evaluate(`(() => {
              const placeholder = ${JSON.stringify(args.searchAdd!.placeholder)};
              if (document.querySelector(".ws-injected-search")) return 1;
              const main = document.querySelector("main") || document.body;
              const input = document.createElement("input");
              input.type = "search";
              input.className = "ws-injected-search";
              input.placeholder = placeholder;
              input.setAttribute("aria-label", placeholder);
              input.style.cssText = "display:block;width:100%;max-width:420px;margin:16px 0;padding:12px 14px;border:1px solid #bdbdbd;border-radius:8px;font:inherit;background:#fff;color:#111;box-sizing:border-box;";
              const existing = Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=file])")).find((el) => {
                const rect = el.getBoundingClientRect();
                return rect.width > 40 && rect.height > 12;
              });
              if (existing && existing.className) input.className = existing.className + " ws-injected-search";
              const anchor = main.querySelector("h1");
              if (anchor && anchor.parentElement) {
                anchor.parentElement.insertBefore(input, anchor.nextSibling);
              } else {
                main.insertBefore(input, main.firstChild);
              }
              return 1;
            })()`)
          );
        } else if (!args.replacement && args.validationFix) {
          removed = Number(
            await page.evaluate(`(() => {
              const message = ${JSON.stringify(args.validationFix!.message)};
              const input = document.querySelector('input[type="email"], input[name*="email" i], input[placeholder*="email" i]');
              if (!input) return 0;
              input.value = "not-an-email";
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.style.borderColor = "#b42318";
              const existing = input.parentElement ? input.parentElement.querySelector(".ws-injected-error") : null;
              if (existing) existing.remove();
              const error = document.createElement("div");
              error.className = "ws-injected-error";
              error.textContent = message;
              error.style.color = "#b42318";
              error.style.fontSize = "12px";
              error.style.marginTop = "6px";
              error.style.lineHeight = "1.4";
              (input.parentElement || input).insertBefore(error, input.nextSibling);
              return 1;
            })()`)
          );
        } else if (!args.replacement && !args.addField && args.styleFix?.kind === "buttons") {
          removed = Number(
            await page.evaluate(`(() => {
              const rounded = ${JSON.stringify(Boolean(args.styleFix?.rounded))};
              const larger = ${JSON.stringify(Boolean(args.styleFix?.larger))};
              let buttons = Array.from(document.querySelectorAll(".btn-primary, .btn"));
              if (buttons.length === 0) buttons = Array.from(document.querySelectorAll("button"));
              for (const el of buttons) {
                const cs = getComputedStyle(el);
                if (rounded) el.style.borderRadius = "999px";
                if (larger) {
                  el.style.paddingTop = (parseFloat(cs.paddingTop) || 8) + 2 + "px";
                  el.style.paddingBottom = (parseFloat(cs.paddingBottom) || 8) + 2 + "px";
                  el.style.paddingLeft = (parseFloat(cs.paddingLeft) || 12) + 4 + "px";
                  el.style.paddingRight = (parseFloat(cs.paddingRight) || 12) + 4 + "px";
                  el.style.fontSize = (parseFloat(cs.fontSize) || 14) * 1.08 + "px";
                }
              }
              return buttons.length;
            })()`)
          );
        } else if (!args.replacement && !args.addField && !args.navAdd && !args.validationFix && args.styleFix) {
          removed = Number(
            await page.evaluate(`(() => {
              const terms = ${JSON.stringify(args.styleFix.terms)};
              const preferred = Array.from(document.querySelectorAll('[class*="upload-target"], [class*="dropzone"], [class*="upload-card"], [class*="upload"]'));
              const candidates = preferred.length > 0 ? preferred : Array.from(document.querySelectorAll('[class*="card"], section, form, [role="button"]'));
              let target = null;
              let bestScore = -1;
              for (const el of candidates) {
                const rect = el.getBoundingClientRect();
                if (rect.width < 80 || rect.height < 40) continue;
                const cls = ((el.className || "") + " " + (el.id || "")).toString().toLowerCase();
                const text = (el.innerText || "").toLowerCase();
                let score = 0;
                if (/upload-target|dropzone|upload-card/.test(cls)) score += 5;
                for (const term of terms) {
                  if (cls.includes(term)) score += 3;
                  if (text.includes(term)) score += 1;
                }
                if (score > bestScore) { bestScore = score; target = el; }
              }
              if (!target) return 0;
              const style = getComputedStyle(target);
              const top = parseFloat(style.paddingTop) || 0;
              const bottom = parseFloat(style.paddingBottom) || 0;
              const equal = Math.max(top, bottom) > 0 ? Math.max(top, bottom) : 32;
              target.style.paddingTop = equal + "px";
              target.style.paddingBottom = equal + "px";
              target.style.justifyContent = "center";
              target.style.alignItems = "center";
              return 1;
            })()`)
          );
        } else if (!args.replacement && args.addField) {
          removed = Number(
            await page.evaluate(`(() => {
              const labelText = ${JSON.stringify(args.addField)};
              const forms = Array.from(document.querySelectorAll("form"));
              for (const form of forms) {
                const inputs = Array.from(form.querySelectorAll("input, textarea, select")).filter(function (el) {
                  return el.type !== "hidden" && el.type !== "submit" && el.type !== "checkbox" && el.type !== "radio";
                });
                if (inputs.length === 0) continue;
                let wrapper = inputs[0].parentElement;
                for (let i = 0; i < 3 && wrapper && wrapper.parentElement && wrapper.parentElement !== form; i++) {
                  if (wrapper.querySelectorAll("input, textarea, select").length > 1) break;
                  wrapper = wrapper.parentElement;
                }
                if (!wrapper || wrapper === form) continue;
                const clone = wrapper.cloneNode(true);
                clone.querySelectorAll("label").forEach(function (label) {
                  label.textContent = labelText.charAt(0).toUpperCase() + labelText.slice(1);
                });
                clone.querySelectorAll("input, textarea, select").forEach(function (field) {
                  const el = field;
                  el.value = "";
                  el.setAttribute("placeholder", labelText);
                  el.setAttribute("name", labelText.toLowerCase().replace(/[^a-z0-9]+/g, "_"));
                  el.setAttribute("required", "required");
                  if (el.tagName === "INPUT") el.setAttribute("type", /phone|tel/i.test(labelText) ? "tel" : "text");
                });
                clone.querySelectorAll("[id]").forEach(function (node) { node.removeAttribute("id"); });
                const submit = form.querySelector("button[type='submit'], button:not([type])");
                if (submit && submit.parentElement) {
                  if (submit.parentElement === form) form.insertBefore(clone, submit);
                  else if (submit.parentElement.parentElement) submit.parentElement.parentElement.insertBefore(clone, submit.parentElement);
                  else form.appendChild(clone);
                } else {
                  form.appendChild(clone);
                }
                return 1;
              }
              return 0;
            })()`)
          );
        } else if (args.replacement) {
          const repl = args.replacement;
          if (repl.type === "color") {
            removed = Number(
              await page.evaluate(`(() => {
                const fromHex = ${JSON.stringify(repl.from)};
                const toHex = ${JSON.stringify(repl.to)};
                function rgb(hex) {
                  let h = hex.replace("#", "");
                  if (h.length === 3) h = h.split("").map(function (c) { return c + c; }).join("");
                  return "rgb(" + parseInt(h.slice(0,2),16) + ", " + parseInt(h.slice(2,4),16) + ", " + parseInt(h.slice(4,6),16) + ")";
                }
                const fromRgb = rgb(fromHex);
                const props = ["color","backgroundColor","borderTopColor","borderRightColor","borderBottomColor","borderLeftColor","fill","stroke"];
                let count = 0;
                document.querySelectorAll("*").forEach(function (el) {
                  if (count > 800) return;
                  const cs = getComputedStyle(el);
                  for (const prop of props) {
                    const value = cs[prop];
                    if (value === fromRgb) {
                      el.style[prop] = toHex;
                      count++;
                    }
                  }
                });
                return count;
              })()`)
            );
          } else {
            const foundText = Number(
              await page.evaluate(`(() => {
                const from = ${JSON.stringify(repl.from)};
                const words = from.trim().split(/\\s+/).filter(Boolean).map(function (w) {
                  return w.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
                });
                const re = new RegExp(words.join("\\\\s+"), "i");
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  const node = walker.currentNode;
                  const value = node.nodeValue || "";
                  if (re.test(value) && node.parentElement) {
                    node.parentElement.scrollIntoView({ block: "center" });
                    return 1;
                  }
                }
                const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
                const targetNorm = norm(from);
                let best = null;
                let bestLen = Infinity;
                document.querySelectorAll("h1, h2, h3, h4, p, a, button, li, span, strong, em, label, div").forEach((el) => {
                  const t = norm(el.innerText || el.textContent);
                  if (t && t.includes(targetNorm) && t.length < bestLen) {
                    best = el;
                    bestLen = t.length;
                  }
                });
                if (best) {
                  best.scrollIntoView({ block: "center" });
                  return 1;
                }
                return 0;
              })()`)
            );
            if (foundText > 0) {
              await page.waitForTimeout(200);
              editBefore = await page.screenshot({ type: "jpeg", quality: 55 });
            }
            removed = Number(
              await page.evaluate(`(() => {
                const from = ${JSON.stringify(repl.from)};
                const to = ${JSON.stringify(repl.to)};
                const words = from.trim().split(/\\s+/).filter(Boolean).map(function (w) {
                  return w.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
                });
                const re = new RegExp(words.join("\\\\s+"), "i");
                let count = 0;
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                const nodes = [];
                while (walker.nextNode()) nodes.push(walker.currentNode);
                for (const node of nodes) {
                  const value = node.nodeValue || "";
                  if (re.test(value)) {
                    node.nodeValue = value.replace(re, to);
                    count++;
                  }
                }
                if (count === 0) {
                  const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
                  const targetNorm = norm(from);
                  let best = null;
                  let bestLen = Infinity;
                  document.querySelectorAll("h1, h2, h3, h4, p, a, button, li, span, strong, em, label, div").forEach((el) => {
                    const t = norm(el.innerText || el.textContent);
                    if (t && t.includes(targetNorm) && t.length < bestLen) {
                      best = el;
                      bestLen = t.length;
                    }
                  });
                  if (best) {
                    best.textContent = to;
                    count = 1;
                  }
                }
                return count;
              })()`)
            );
          }
        }
        if (removed > 0) {
          await page.waitForTimeout(250);
          await page.evaluate(focusScrollScript(terms)).catch(() => 0);
          await page.waitForTimeout(120);
          const buffer = await page.screenshot({ type: "jpeg", quality: 55 });
          if (editBefore && Buffer.compare(buffer, editBefore) === 0) {
            console.warn("[design-capture] no visual difference after edit; rejecting shot");
            continue;
          }
          const key = route || screen.name;
          shots[key] = `data:image/jpeg;base64,${buffer.toString("base64")}`;
          if (screen.name) shots[screen.name] = shots[key];
          if (editBefore) {
            beforeShots[key] = `data:image/jpeg;base64,${editBefore.toString("base64")}`;
            if (screen.name) beforeShots[screen.name] = beforeShots[key];
          }
        }
      } catch (err) {
        console.warn("[design-capture] capture failed:", (err as Error).message);
      }
    }
    await context.close();
  } finally {
    await browser.close().catch(() => null);
  }
  return { shots, beforeShots };
}

/**
 * Capture Before from the live baseline and After from a real deployed branch
 * preview at the same route and scrolled to the same target area.
 */
export async function captureBranchPreviewScreens(args: {
  beforeUrl: string;
  afterUrl: string;
  screens: Array<{ name: string; route?: string | null }>;
  focusTerms: string[];
  auth?: { loginPath?: string; email: string; password: string } | null;
}): Promise<{
  shots: Record<string, string>;
  beforeShots: Record<string, string>;
  routes: Record<string, { before: string; after: string }>;
}> {
  const shots: Record<string, string> = {};
  const beforeShots: Record<string, string> = {};
  const routes: Record<string, { before: string; after: string }> = {};
  const terms = Array.from(
    new Set(
      args.focusTerms
        .map((term) => term.toLowerCase().trim())
        .filter((term) => term.length >= 3)
    )
  );
  if (!args.beforeUrl || !args.afterUrl || args.screens.length === 0) {
    return { shots, beforeShots, routes };
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({
    ...CHROMIUM_LAUNCH,
    executablePath: chromiumExecutablePath(),
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const signInFor = async (baseUrl: string) => {
      if (!args.auth) return;
      try {
        const { signIn } = await import("./agents/browser");
        await context.clearCookies();
        await page.goto(`${baseUrl.replace(/\/$/, "")}${args.auth.loginPath || "/login"}`, {
          waitUntil: "domcontentloaded",
          timeout: 20000,
        });
        await signIn(page, baseUrl, {
          loginPath: args.auth.loginPath || "/login",
          email: args.auth.email,
          password: args.auth.password,
        });
      } catch {
        /* capture proceeds with whatever session we have */
      }
    };
    const scrollScript = focusScrollScript(terms);
    const resolveLiveRoute = async (baseUrl: string, route: string, name?: string) => {
      const base = baseUrl.replace(/\/$/, "");
      const segments = route.split("/").filter(Boolean);
      const last = segments[segments.length - 1] || "";
      const looksDynamic = /^[a-z0-9]{12,}$/i.test(last) || /^[0-9a-f-]{16,}$/i.test(last);
      if (!looksDynamic) return route;
      const parent = `/${segments.slice(0, -1).join("/")}`;
      try {
        await page.goto(`${base}${parent}`, { waitUntil: "networkidle", timeout: 30000 });
        const nameWords = (name || "")
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((word) => word.length >= 3);
        const href = await page.evaluate(
          ({ parentPath, words }) => {
            const links = Array.from(document.querySelectorAll("a"))
              .map((anchor) => ({
                href: anchor.getAttribute("href") || "",
                text: (anchor.textContent || "").replace(/\s+/g, " ").trim().toLowerCase(),
              }))
              .filter((item) => item.href.startsWith(`${parentPath}/`));
            if (links.length === 0) return "";
            if (words.length > 0) {
              const best = links
                .map((item) => ({
                  ...item,
                  score: words.filter((word) => item.text.includes(word)).length,
                }))
                .sort((a, b) => b.score - a.score)[0];
              if (best && best.score > 0) return best.href;
            }
            return links[0].href;
          },
          { parentPath: parent, words: nameWords }
        );
        if (href && href.startsWith("/")) return href;
      } catch {
        /* fall through */
      }
      return route;
    };
    for (const screen of args.screens.slice(0, 6)) {
      const route = (screen.route || "/").trim();
      if (!route.startsWith("/")) continue;
      try {
        if (args.auth) await signInFor(args.beforeUrl);
        const beforeRoute = await resolveLiveRoute(args.beforeUrl, route, screen.name);
        await page.goto(`${args.beforeUrl.replace(/\/$/, "")}${beforeRoute}`, { waitUntil: "networkidle", timeout: 30000 });
        await page.waitForTimeout(500);
        await page.evaluate(scrollScript);
        await page.waitForTimeout(350);
        const beforeBuf = await page.screenshot({ type: "jpeg", quality: 60 });
        if (args.auth) await signInFor(args.afterUrl);
        const afterRoute = await resolveLiveRoute(args.afterUrl, route, screen.name);
        await page.goto(`${args.afterUrl.replace(/\/$/, "")}${afterRoute}`, { waitUntil: "networkidle", timeout: 30000 });
        await page.waitForTimeout(500);
        await page.evaluate(scrollScript);
        await page.waitForTimeout(350);
        const afterBuf = await page.screenshot({ type: "jpeg", quality: 60 });
        if (Buffer.compare(beforeBuf, afterBuf) === 0) {
          console.warn("[design-capture] branch preview screenshots are identical; rejecting");
          continue;
        }
        const key = route || screen.name;
        beforeShots[key] = `data:image/jpeg;base64,${beforeBuf.toString("base64")}`;
        shots[key] = `data:image/jpeg;base64,${afterBuf.toString("base64")}`;
        routes[key] = { before: beforeRoute, after: afterRoute };
        if (screen.name) {
          beforeShots[screen.name] = beforeShots[key];
          shots[screen.name] = shots[key];
          routes[screen.name] = routes[key];
        }
      } catch (err) {
        console.warn("[design-capture] branch preview capture failed:", (err as Error).message);
      }
    }
    await context.close().catch(() => null);
  } finally {
    await browser.close().catch(() => null);
  }
  return { shots, beforeShots, routes };
}
