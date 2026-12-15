/**
 * Record a full, narrated feature tour as separate clips plus one full video.
 *
 * Prerequisites:
 *   - local production build running: `npx next start -H 127.0.0.1 -p 3100`
 *   - demo workspace seeded: `npx tsx scripts/seed-video-demo.ts`
 *   - narration generated:
 *     DEMO_SCRIPT=scripts/demo-tour.json DEMO_OUT=tmp/demo-tour/vo npx tsx scripts/demo-voiceover.ts
 *
 * Run: APP_URL=http://127.0.0.1:3100 npx tsx scripts/demo-tour.ts
 * Output: docs/assets/videos/<clip>.mp4 and mylittleba-full-tour.mp4
 */

import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { chromium, type Page } from "playwright-core";
import { chromiumExecutablePath } from "../src/lib/agents/chromium";

const BASE = (process.env.APP_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const EMAIL = process.env.DEMO_EMAIL ?? "alex@northwind.test";
const PASSWORD = process.env.DEMO_PASSWORD ?? "demo-northwind-2026";
const TOUR = path.join(process.cwd(), "scripts", "demo-tour.json");
const OUT_DIR = path.join(process.cwd(), "tmp", "demo-tour");
const VO_DIR = path.join(OUT_DIR, "vo");
const FINAL_DIR = path.join(process.cwd(), "docs", "assets", "videos");

interface TourChapter {
  clip: string;
  clipTitle: string;
  id: string;
  chapter: string;
  body: string;
  text: string;
  file?: string;
  durationMs?: number;
}

function ffmpegPath(): string {
  const candidates = [
    path.join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg.exe"),
    "/usr/bin/ffmpeg",
    "ffmpeg",
  ];
  const found = candidates.find((candidate) => candidate === "ffmpeg" || fs.existsSync(candidate));
  if (!found) throw new Error("ffmpeg not found");
  return found;
}

function chromiumPath(): string {
  try {
    const fromEnv = chromiumExecutablePath();
    if (fromEnv) return fromEnv;
  } catch {
    /* fall through */
  }
  const candidates = [
    process.env.CHROMIUM_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/opt/pw-browsers/chromium",
  ].filter(Boolean) as string[];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chromium not found; set PLAYWRIGHT_EXECUTABLE_PATH.");
  return found;
}

async function showCaption(page: Page, title: string, body: string): Promise<void> {
  await page.evaluate(
    ({ title, body }) => {
      let el = document.getElementById("demo-caption");
      if (!el) {
        el = document.createElement("div");
        el.id = "demo-caption";
        el.style.cssText = [
          "position:fixed",
          "left:50%",
          "bottom:36px",
          "transform:translateX(-50%)",
          "z-index:2147483647",
          "max-width:780px",
          "background:rgba(17,17,17,0.94)",
          "color:#fff",
          "padding:16px 22px",
          "border-left:3px solid #c8a96a",
          "font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif",
          "box-shadow:0 18px 50px rgba(0,0,0,0.35)",
          "pointer-events:none",
        ].join(";");
        document.body.appendChild(el);
      }
      el.innerHTML =
        `<div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#c8a96a;margin-bottom:6px">MyLittleBA</div>` +
        `<div style="font-size:16px;font-weight:600;line-height:1.3;margin-bottom:4px">${title}</div>` +
        `<div style="font-size:13px;line-height:1.5;color:#cfcfcf">${body}</div>`;
    },
    { title, body }
  );
}

async function scrollToHeading(page: Page, text: string): Promise<void> {
  try {
    const heading = page
      .getByRole("heading", { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") })
      .first();
    if ((await heading.count()) > 0) {
      await heading.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(650);
      return;
    }
  } catch {
    /* fall back to text */
  }
  try {
    await page
      .getByText(text, { exact: false })
      .first()
      .evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(650);
  } catch {
    console.warn(`[tour] could not find "${text}" on ${page.url()}`);
  }
}

async function openRequest(page: Page, title: RegExp): Promise<void> {
  await page.goto(`${BASE}/requests`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(400);
  const link = page.locator('a[href^="/requests/"]').filter({ hasText: title }).first();
  await link.click();
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(700);
}

async function runAction(page: Page, id: string): Promise<void> {
  switch (id) {
    case "dashboard":
      await page.goto(`${BASE}/dashboard`, { waitUntil: "domcontentloaded" });
      break;
    case "agent-prompt":
      await page.locator("a.agent-chip", { hasText: "Requirements" }).first().click();
      await page.waitForTimeout(700);
      await scrollToHeading(page, "Ask Requirements");
      break;
    case "requests-list":
      await page.goto(`${BASE}/requests`, { waitUntil: "domcontentloaded" });
      break;
    case "new-request":
      await page.goto(`${BASE}/requests/new`, { waitUntil: "domcontentloaded" });
      await page.fill('input[name="title"]', "Bulk CSV export for stockists");
      await page.fill(
        'textarea[name="description"]',
        "Stockists want to export their order history as a CSV so they can raise a purchase order from it."
      );
      await page.waitForTimeout(400);
      break;
    case "discovery":
      await openRequest(page, /Gift notes/i);
      await scrollToHeading(page, "Discovery");
      break;
    case "brd":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Business Requirements");
      break;
    case "brd-decision":
      await openRequest(page, /Wholesale reorder/i);
      await page.getByRole("button", { name: "Alter" }).first().click();
      await page.waitForTimeout(700);
      break;
    case "business-case":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Business case");
      break;
    case "stories":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Stories");
      break;
    case "impact":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Impact on requirements");
      break;
    case "traceability":
      await openRequest(page, /Artwork approvals/i);
      await scrollToHeading(page, "Traceability");
      break;
    case "diagrams":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Diagrams");
      break;
    case "prototype":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Prototype");
      break;
    case "design-truth":
      await page.goto(`${BASE}/design`, { waitUntil: "domcontentloaded" });
      await scrollToHeading(page, "Current truth");
      break;
    case "design-proposal":
      await page.goto(`${BASE}/design`, { waitUntil: "domcontentloaded" });
      await scrollToHeading(page, "Proposals");
      break;
    case "product-decision":
      await openRequest(page, /Artwork approvals/i);
      await scrollToHeading(page, "Product owner");
      break;
    case "delivery-team":
      await openRequest(page, /Artwork approvals/i);
      await scrollToHeading(page, "Delivery team");
      break;
    case "tickets-jira":
      await openRequest(page, /Artwork approvals/i);
      await scrollToHeading(page, "Delivery tickets");
      break;
    case "validation":
      await openRequest(page, /Artwork approvals/i);
      await scrollToHeading(page, "Validation");
      break;
    case "uat":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "UAT");
      break;
    case "change-pack":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Change and training pack");
      break;
    case "share-card":
      await openRequest(page, /Wholesale reorder/i);
      await scrollToHeading(page, "Stakeholder link");
      break;
    case "share-public":
      await page.goto(`${BASE}/share/demo-share-northwind-2026`, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => window.scrollBy({ top: 360, behavior: "smooth" }));
      await page.waitForTimeout(600);
      break;
    case "inbox":
      await page.goto(`${BASE}/inbox`, { waitUntil: "domcontentloaded" });
      break;
    case "knowledge":
      await page.goto(`${BASE}/knowledge`, { waitUntil: "domcontentloaded" });
      break;
    case "projects":
      await page.goto(`${BASE}/projects`, { waitUntil: "domcontentloaded" });
      break;
    case "requirements":
      await page.goto(`${BASE}/requirements`, { waitUntil: "domcontentloaded" });
      break;
    case "connections":
      await page.goto(`${BASE}/connections`, { waitUntil: "domcontentloaded" });
      break;
    case "releases":
      await page.goto(`${BASE}/releases`, { waitUntil: "domcontentloaded" });
      break;
    case "delivery":
      await page.goto(`${BASE}/delivery`, { waitUntil: "domcontentloaded" });
      break;
    case "activity":
      await page.goto(`${BASE}/activity`, { waitUntil: "domcontentloaded" });
      break;
    case "members":
      await page.goto(`${BASE}/members`, { waitUntil: "domcontentloaded" });
      break;
    case "settings":
      await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
      break;
    case "security":
      await page.goto(`${BASE}/settings/security`, { waitUntil: "domcontentloaded" });
      break;
    case "audit":
      await page.goto(`${BASE}/settings/audit`, { waitUntil: "domcontentloaded" });
      break;
    case "admin":
      await page.goto(`${BASE}/admin`, { waitUntil: "domcontentloaded" });
      break;
    case "landing":
      await page.goto(`${BASE}/terms`, { waitUntil: "domcontentloaded" });
      await scrollToHeading(page, "Free to use");
      break;
    case "closing":
      await page.goto(`${BASE}/dashboard`, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => {
        const card = document.createElement("div");
        card.style.cssText = [
          "position:fixed",
          "inset:0",
          "z-index:2147483647",
          "background:#0f0f0f",
          "color:#fff",
          "display:flex",
          "flex-direction:column",
          "align-items:center",
          "justify-content:center",
          "gap:14px",
          "font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif",
        ].join(";");
        card.innerHTML = `
          <div style="font-size:13px;letter-spacing:.32em;text-transform:uppercase;color:#c8a96a">MyLittleBA</div>
          <div style="font-size:38px;font-weight:600;letter-spacing:-0.02em">A senior BA, on tap.</div>
          <div style="font-size:15px;color:#bdbdbd">Free. No plans, no checkout, no card.</div>
          <div style="margin-top:18px;font-size:13px;color:#8f8f8f">mylittleba.bedifferentpackaging.com</div>
        `;
        document.body.appendChild(card);
      });
      break;
    default:
      console.warn(`[tour] no action for ${id}`);
  }
}

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) {
    console.warn(`[tour] ffmpeg failed: ${(result.stderr ?? "").split("\n").slice(-4).join(" | ")}`);
  }
}

async function main() {
  if (!fs.existsSync(TOUR)) throw new Error(`Tour script missing: ${TOUR}`);
  const chapters = JSON.parse(fs.readFileSync(TOUR, "utf8")) as TourChapter[];

  const timingsFile = path.join(VO_DIR, "timings.json");
  if (fs.existsSync(timingsFile)) {
    const timings = JSON.parse(fs.readFileSync(timingsFile, "utf8")) as TourChapter[];
    const byId = new Map(timings.map((segment) => [segment.id, segment]));
    for (const chapter of chapters) {
      const timing = byId.get(chapter.id);
      if (timing) {
        chapter.file = timing.file;
        chapter.durationMs = timing.durationMs;
      }
    }
  } else {
    console.warn("[tour] no narration timings found; recording silent clips at 5s per chapter");
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(FINAL_DIR, { recursive: true });
  const ffmpeg = ffmpegPath();

  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  // Sign in once so no clip shows the login form.
  const authContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const authPage = await authContext.newPage();
  await authPage.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await authPage.fill('input[name="email"]', EMAIL);
  await authPage.fill('input[name="password"]', PASSWORD);
  await authPage.click('button[type="submit"]');
  await authPage.waitForURL(/dashboard/, { timeout: 30000 });
  const storage = await authContext.storageState();
  await authContext.close();

  const clipOrder: string[] = [];
  for (const chapter of chapters) {
    if (!clipOrder.includes(chapter.clip)) clipOrder.push(chapter.clip);
  }

  const rendered: string[] = [];
  for (const clip of clipOrder) {
    const clipChapters = chapters.filter((chapter) => chapter.clip === clip && chapter.id !== "closing");
    const closing = chapters.find((chapter) => chapter.clip === clip && chapter.id === "closing");
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      storageState: storage,
      recordVideo: { dir: path.join(OUT_DIR, "raw"), size: { width: 1440, height: 900 } },
    });
    const page = await context.newPage();
    const video = page.video();
    const clipStart = Date.now();
    const timeline: Array<{ chapter: TourChapter; startMs: number }> = [];

    for (const chapter of clipChapters) {
      timeline.push({ chapter, startMs: Date.now() - clipStart });
      try {
        await runAction(page, chapter.id);
      } catch (err) {
        console.warn(`[tour] action ${chapter.id} failed: ${(err as Error).message}`);
      }
      await showCaption(page, chapter.chapter, chapter.body).catch(() => {});
      await page.waitForTimeout((chapter.durationMs ?? 4200) + 900);
    }
    if (closing) {
      timeline.push({ chapter: closing, startMs: Date.now() - clipStart });
      await runAction(page, closing.id).catch(() => {});
      await page.waitForTimeout((closing.durationMs ?? 3200) + 900);
    }

    await context.close();
    const webm = video ? await video.path() : null;
    if (!webm || !fs.existsSync(webm)) {
      console.warn(`[tour] no video for ${clip}`);
      continue;
    }

    const silent = path.join(OUT_DIR, `${clip}-silent.mp4`);
    run(ffmpeg, [
      "-y",
      "-i",
      webm,
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      silent,
    ]);

    const output = path.join(FINAL_DIR, `${clip}.mp4`);
    const voicedChapters = timeline.filter((entry) => entry.chapter.file && fs.existsSync(entry.chapter.file));
    if (voicedChapters.length > 0) {
      const inputs = ["-i", silent];
      const filters: string[] = [];
      voicedChapters.forEach((entry, index) => {
        inputs.push("-i", entry.chapter.file as string);
        filters.push(`[${index + 1}:a]adelay=${Math.max(0, entry.startMs)}|${Math.max(0, entry.startMs)}[a${index}]`);
      });
      const mix = `${voicedChapters.map((_, index) => `[a${index}]`).join("")}amix=inputs=${voicedChapters.length}:duration=longest:dropout_transition=0:normalize=0[aout]`;
      run(ffmpeg, [
        "-y",
        ...inputs,
        "-filter_complex",
        `${filters.join(";")};${mix}`,
        "-map",
        "0:v",
        "-map",
        "[aout]",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        output,
      ]);
    } else {
      fs.copyFileSync(silent, output);
    }
    if (fs.existsSync(output)) {
      rendered.push(output);
      console.log(`clip: ${path.basename(output)}`);
    }
  }

  await browser.close();

  if (rendered.length > 0) {
    const listFile = path.join(OUT_DIR, "concat.txt");
    fs.writeFileSync(
      listFile,
      rendered.map((file) => `file '${file.replace(/\\/g, "/")}'`).join("\n")
    );
    const full = path.join(FINAL_DIR, "mylittleba-full-tour.mp4");
    run(ffmpeg, [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      full,
    ]);
    console.log(`full: ${full}`);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
