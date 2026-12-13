/**
 * Record the MyLittleBA demo clips against the seeded workspace.
 *
 * Each scenario is a short, continuous screen recording: the pointer moves,
 * things are clicked and typed, and the narration follows what is on screen.
 *
 * Prerequisites:
 *   - a production build running (see README)
 *   - `npx tsx scripts/seed-video-demo.ts`
 *   - `npx tsx scripts/demo-voiceover.ts`
 *
 * Run: APP_URL=http://127.0.0.1:3100 npx tsx scripts/demo-video.ts [--scenario ask]
 * Output: tmp/demo-video/<scenario>-voiced.mp4
 */

import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { db } from "../src/lib/db";
import {
  Director,
  OUT_DIR,
  VO_DIR,
  endCard,
  newRecordingContext,
  renderVoicedVideo,
  startFrameGrabber,
  type Segment,
  type TimelineEntry,
} from "./demo-lib";

const BASE = (process.env.APP_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const EMAIL = process.env.DEMO_EMAIL ?? "alex@northwind.test";
const PASSWORD = process.env.DEMO_PASSWORD ?? "demo-northwind-2026";

function chromiumPath(): string {
  const candidates = [
    process.env.CHROMIUM_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright", "chromium-1234", "chrome-win64", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright", "chromium-1234", "chrome-win", "chrome.exe"),
  ].filter(Boolean) as string[];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chromium not found; set CHROMIUM_PATH.");
  return found;
}

function loadNarration(slug: string): Segment[] {
  const file = path.join(VO_DIR, slug, "timings.json");
  if (!fs.existsSync(file)) {
    throw new Error(`No narration for ${slug}; run scripts/demo-voiceover.ts first.`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as Segment[];
}

async function signIn(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.fill('input[name="email"]', EMAIL);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([
    page.waitForURL(/\/dashboard/, { timeout: 25000 }),
    page.click('button[type="submit"]'),
  ]);
  const storage = await context.storageState();
  await context.close();
  return storage;
}

async function seededRequestId(title: string): Promise<string> {
  const request = await db.request.findFirst({
    where: { title: { contains: title } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!request) throw new Error(`seeded request not found: ${title}`);
  return request.id;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const args = process.argv.slice(2);
  const only = args.includes("--scenario") ? args[args.indexOf("--scenario") + 1] : null;

  const executablePath = chromiumPath();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
  });
  const storage = await signIn(browser);

  const reorderId = await seededRequestId("Wholesale reorder");
  const artworkId = await seededRequestId("Artwork approvals");

  const scenarios: Record<string, (d: Director) => Promise<void>> = {
    // 1. A CFO request becomes a brief, criteria and stories.
    ask: async (d) => {
      const { page } = d;

      await d.chapter("The ask", "One request, in the CFO's own words");
      await d.click(page.getByRole("link", { name: /New request/i }).first());
      await page.waitForURL(/\/requests\/new/, { timeout: 15000 });
      await page.waitForTimeout(400);
      await d.finish();

      await d.chapter("Filed in plain language", "No template, no blank brief");
      await d.type(page.locator("#title"), "Wholesale reorder for stockists");
      await d.type(
        page.locator("#description"),
        "Our CFO wants wholesale customers to repeat a past order from the portal. Keep their tier price, MOQ and artwork, and show what changed before they confirm."
      );
      await d.scroll(300, 6);
      await d.finish();
      await d.click(page.getByRole("button", { name: /File request/i }));
      await page.waitForTimeout(600);

      await d.goto(`${BASE}/requests/${reorderId}`);
      await d.chapter("The brief", "The problem, the outcome, and what done means");
      await d.scrollTo(page.getByText("Business Requirements (BRD)").first(), "center");
      await d.finish();

      await d.chapter("Acceptance criteria", "Written as tests, not adjectives");
      await d.scrollTo(page.getByText("Acceptance criteria").first(), "center");
      await d.finish();

      await d.chapter("Stories", "Split, sized and ready for grooming");
      await d.scrollTo(page.getByRole("heading", { name: /^Stories$/i }).first(), "start");
      await d.finish();

      await d.chapter("Close");
      await endCard(page, {
        kicker: "What the CFO gets back",
        headline: "A brief. The criteria. The stories.",
        sub: "One conversation, written up the way a delivery team can actually use it.",
      });
      await d.finish(1200);
    },

    // 2. The repository is the map: design truth, then the proposed change.
    repo: async (d) => {
      const { page } = d;

      await d.chapter("Connected", "Read-only access to the repository");
      await d.scroll(220, 5);
      await d.finish();

      await d.goto(`${BASE}/design`);
      await d.chapter("Design truth", "Screens, components and states, from the code");
      await d.scrollTo(page.getByRole("heading", { name: /^Screens$/i }).first(), "center");
      await d.finish();

      await d.goto(`${BASE}/requests/${reorderId}`);
      await d.chapter("The change", "What is new, what is reused, what moves");
      await d.scrollTo(page.getByText("Design proposal").first(), "start");
      await d.finish();

      await d.chapter("Close");
      await endCard(page, {
        kicker: "Grounded in the code",
        headline: "Fewer surprises in review.",
        sub: "The map is the repository, not a workshop drawing that was true six months ago.",
      });
      await d.finish(1200);
    },

    // 3. The handover pack: tasks, dependencies, stories and tests.
    handover: async (d) => {
      const { page } = d;

      await d.chapter("Handover", "A brief the team can start on Monday");
      await d.scrollTo(page.getByText("Delivery team").first(), "start");
      await d.finish();

      await d.chapter("The plan", "Every role, with dependencies worked out");
      await d.scrollTo(page.getByText("Approval queue flow").first(), "center");
      await d.finish();

      await d.goto(`${BASE}/delivery`);
      await d.chapter("The pack", "Stories, diagrams, tests and release notes");
      await d.scroll(360, 7);
      await d.finish();

      await d.chapter("Close");
      await endCard(page, {
        kicker: "Handover, done",
        headline: "By Monday, they are building.",
        sub: "Tasks, dependencies, stories, test cases and release notes, in one pack.",
      });
      await d.finish(1200);
    },
  };

  const order = Object.keys(scenarios).filter((slug) => !only || slug === only);

  const startUrls: Record<string, string> = {
    ask: `${BASE}/requests`,
    repo: `${BASE}/integrations`,
    handover: `${BASE}/requests/${artworkId}`,
  };

  for (const slug of order) {
    const narration = loadNarration(slug);
    const context = await newRecordingContext(browser, storage);
    const page = await context.newPage();
    const director = new Director(page, narration);

    // Load the opening page before the clock starts, so the recording does not
    // spend its first seconds on a blank load.
    await page.goto(startUrls[slug], { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    await page.mouse.move(720, 430);
    await page.waitForTimeout(300);
    const grabber = await startFrameGrabber(page);
    director.markStart();

    console.log(`recording ${slug}…`);
    await scenarios[slug](director);

    const frames = await grabber.stop();
    const timeline: TimelineEntry[] = director.timeline;
    await context.close();

    const output = renderVoicedVideo({ frames, timeline, narration, slug });
    fs.rmSync(frames.dir, { recursive: true, force: true });
    console.log(`  ${slug}: ${output}`);
  }

  await browser.close();
  await db.$disconnect();
}

void main().catch(async (error) => {
  console.error(error);
  await db.$disconnect().catch(() => undefined);
  process.exit(1);
});
