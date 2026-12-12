/**
 * Shared plumbing for the demo recordings: a visible cursor, human-paced
 * pointer and keyboard input, captions, and the ffmpeg mux that lays the
 * narration over the captured video.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";

export const OUT_DIR = path.join(process.cwd(), "tmp", "demo-video");
export const VO_DIR = path.join(OUT_DIR, "vo");

export function ffmpegPath(): string {
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg.exe"),
    "ffmpeg",
  ].filter(Boolean) as string[];
  const found = candidates.find(
    (candidate) => candidate === "ffmpeg" || fs.existsSync(candidate)
  );
  if (!found) throw new Error("ffmpeg not found; set FFMPEG_PATH.");
  return found;
}

export function ffprobePath(): string {
  const candidates = [
    process.env.FFPROBE_PATH,
    "ffprobe",
  ].filter(Boolean) as string[];
  const found = candidates.find(
    (candidate) => candidate === "ffprobe" || fs.existsSync(candidate)
  );
  if (!found) throw new Error("ffprobe not found; set FFPROBE_PATH.");
  return found;
}

export function mediaDurationMs(file: string): number {
  const result = spawnSync(
    ffprobePath(),
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    { encoding: "utf8" }
  );
  const seconds = Number.parseFloat((result.stdout ?? "").trim());
  if (!Number.isFinite(seconds)) throw new Error(`could not read duration of ${file}`);
  return Math.round(seconds * 1000);
}

export interface Segment {
  chapter: string;
  text: string;
  file?: string;
  durationMs?: number;
}

export interface TimelineEntry {
  index: number;
  chapter: string;
  startMs: number;
}

/**
 * A visible cursor and a tap ripple, injected into every document. Playwright's
 * video capture does not include the OS pointer, so the recording would
 * otherwise look like a slideshow. Passed as a string on purpose: tsx adds
 * `__name()` helpers to functions, which do not exist in the page.
 */
const CURSOR_INIT = String.raw`(() => {
  const install = () => {
    if (document.getElementById("__demo_cursor")) return;
    const cursor = document.createElement("div");
    cursor.id = "__demo_cursor";
    cursor.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24">' +
      '<path d="M4 2 L4 20 L9.4 15 L12.6 21.6 L15.8 20.1 L12.6 13.6 L19.4 13.4 Z" ' +
      'fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    cursor.style.cssText =
      "position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;" +
      "pointer-events:none;transform:translate(-80px,-80px);" +
      "filter:drop-shadow(0 2px 3px rgba(0,0,0,.35));";
    document.body.appendChild(cursor);

    window.addEventListener("mousemove", (event) => {
      cursor.style.transform =
        "translate(" + (event.clientX - 2) + "px," + (event.clientY - 2) + "px)";
    }, true);

    window.addEventListener("mousedown", (event) => {
      const ripple = document.createElement("div");
      ripple.style.cssText =
        "position:fixed;left:" + (event.clientX - 20) + "px;top:" + (event.clientY - 20) + "px;" +
        "width:40px;height:40px;border-radius:50%;z-index:2147483646;pointer-events:none;" +
        "border:2px solid rgba(200,169,106,.95);";
      document.body.appendChild(ripple);
      ripple.animate(
        [{ transform: "scale(.25)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }],
        { duration: 520, easing: "ease-out" }
      ).addEventListener("finish", () => ripple.remove());
    }, true);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install);
  } else {
    install();
  }
})();`;

export async function newRecordingContext(
  browser: Browser,
  storage: Awaited<ReturnType<BrowserContext["storageState"]>>
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    storageState: storage,
    recordVideo: { dir: OUT_DIR, size: { width: 1440, height: 900 } },
  });
  await context.addInitScript({ content: CURSOR_INIT });
  return context;
}

/** A small director that keeps the cursor, captions and narration in sync. */
export class Director {
  readonly timeline: TimelineEntry[] = [];
  private index = 0;
  private started = 0;
  private chapterStarted = 0;
  private cursor = { x: 720, y: 420 };

  constructor(
    readonly page: Page,
    private readonly narration: Segment[]
  ) {}

  markStart(): void {
    this.started = Date.now();
  }

  private get elapsed(): number {
    return Date.now() - this.started;
  }

  /** Caption for this beat. Actions for the beat follow, then `finish()`. */
  async chapter(title: string, body = ""): Promise<void> {
    const index = this.index++;
    this.timeline.push({ index, chapter: title, startMs: this.elapsed });
    this.chapterStarted = this.elapsed;
    await this.caption(title, body);
    await this.page.waitForTimeout(450);
  }

  /** Wait out the rest of the narration line so the next beat starts after it. */
  async finish(minimumMs = 900): Promise<void> {
    const entry = this.timeline[this.timeline.length - 1];
    const vo = entry ? this.narration[entry.index] : undefined;
    const target = Math.max(minimumMs, vo?.durationMs ? vo.durationMs + 500 : 0);
    const spent = this.elapsed - this.chapterStarted;
    if (spent < target) await this.page.waitForTimeout(target - spent);
  }

  /** Hold a beat without changing the caption (end card). */
  async beat(fallbackMs = 3000): Promise<void> {
    const index = this.index++;
    const vo = this.narration[index];
    this.timeline.push({
      index,
      chapter: vo?.chapter ?? "Close",
      startMs: this.elapsed,
    });
    await this.page.waitForTimeout(vo?.durationMs ? vo.durationMs + 900 : fallbackMs);
  }

  private async caption(title: string, body: string): Promise<void> {
    await this.page.evaluate(
      ({ title, body }) => {
        let el = document.getElementById("demo-caption");
        if (!el) {
          el = document.createElement("div");
          el.id = "demo-caption";
          el.style.cssText =
            "position:fixed;right:36px;bottom:32px;z-index:2147483647;max-width:520px;" +
            "background:rgba(17,17,17,.94);color:#fff;padding:16px 20px 16px 18px;" +
            "border-left:3px solid #c8a96a;font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;" +
            "box-shadow:0 18px 50px rgba(0,0,0,.35);pointer-events:none;";
          document.body.appendChild(el);
        }
        el.innerHTML =
          '<div style="font-size:10.5px;letter-spacing:.2em;text-transform:uppercase;color:#c8a96a;margin-bottom:6px">MyLittleBA</div>' +
          `<div style="font-size:17px;font-weight:600;line-height:1.3">${title}</div>` +
          (body
            ? `<div style="font-size:12.5px;line-height:1.5;color:#cfcfcf;margin-top:3px">${body}</div>`
            : "");
      },
      { title, body }
    );
  }

  async hideCaption(): Promise<void> {
    await this.page.evaluate(() => {
      const el = document.getElementById("demo-caption");
      if (el) el.remove();
    });
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: "networkidle" });
    await this.page.waitForTimeout(350);
  }

  /** Move the pointer along an eased path so the recording shows travel. */
  async moveTo(x: number, y: number, ms = 420): Promise<void> {
    const steps = Math.max(8, Math.round(ms / 16));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      await this.page.mouse.move(
        this.cursor.x + (x - this.cursor.x) * eased,
        this.cursor.y + (y - this.cursor.y) * eased
      );
      await this.page.waitForTimeout(16);
    }
    this.cursor = { x, y };
  }

  async click(target: Locator, travelMs = 420): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error("target has no box");
    await this.moveTo(box.x + box.width / 2, box.y + box.height / 2, travelMs);
    await this.page.waitForTimeout(160);
    await this.page.mouse.down();
    await this.page.waitForTimeout(70);
    await this.page.mouse.up();
    await this.page.waitForTimeout(500);
  }

  async type(target: Locator, text: string, delay = 26): Promise<void> {
    await this.click(target);
    await this.page.waitForTimeout(200);
    await this.page.keyboard.type(text, { delay });
  }

  /** Smooth-scroll a section into view; more deliberate than a wheel burst. */
  async scrollTo(target: Locator, block: "start" | "center" = "start"): Promise<void> {
    await target.evaluate((el, where) => {
      el.scrollIntoView({ behavior: "smooth", block: where });
    }, block);
    await this.page.waitForTimeout(1000);
  }

  /** Wheel in small increments; a single jump reads as a cut. */
  async scroll(deltaY: number, steps = 10, pauseMs = 45): Promise<void> {
    for (let step = 0; step < steps; step += 1) {
      await this.page.mouse.wheel(0, deltaY / steps);
      await this.page.waitForTimeout(pauseMs);
    }
    await this.page.waitForTimeout(250);
  }

  async hold(ms: number): Promise<void> {
    await this.page.waitForTimeout(ms);
  }
}

/** Full-frame closing card, in the same voice as the captions. */
export async function endCard(
  page: Page,
  lines: { kicker: string; headline: string; sub: string }
): Promise<void> {
  await page.evaluate(({ kicker, headline, sub }) => {
    const card = document.createElement("div");
    card.id = "demo-endcard";
    card.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:#0f0f0f;color:#fff;" +
      "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;" +
      "font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;text-align:center;padding:0 80px;";
    card.innerHTML =
      '<div style="font-size:12px;letter-spacing:.34em;text-transform:uppercase;color:#c8a96a">' +
      kicker +
      "</div>" +
      '<div style="font-size:44px;font-weight:600;letter-spacing:-.03em;line-height:1.08;max-width:900px">' +
      headline +
      "</div>" +
      '<div style="font-size:16px;color:#bdbdbd;max-width:640px;line-height:1.5">' +
      sub +
      "</div>" +
      '<div style="margin-top:16px;font-size:13px;color:#8f8f8f">mylittleba.com</div>';
    document.body.appendChild(card);
  }, lines);
  await page.waitForTimeout(250);
}

/** Encode the webm and lay the narration segments over it at their marks. */
export function renderVoicedVideo(input: {
  webm: string;
  timeline: TimelineEntry[];
  narration: Segment[];
  slug: string;
}): string {
  const { webm, timeline, narration, slug } = input;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const silent = path.join(OUT_DIR, `${slug}.mp4`);
  const voiced = path.join(OUT_DIR, `${slug}-voiced.mp4`);
  const ffmpeg = ffmpegPath();

  const encode = spawnSync(
    ffmpeg,
    ["-y", "-i", webm, "-c:v", "libx264", "-preset", "medium", "-crf", "20",
     "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent],
    { encoding: "utf8" }
  );
  if (encode.status !== 0) {
    throw new Error(`ffmpeg could not encode ${slug}:\n${(encode.stderr ?? "").slice(-800)}`);
  }

  const segments = timeline
    .map((entry) => ({ entry, vo: narration[entry.index] }))
    .filter(({ vo }) => vo?.file && fs.existsSync(vo.file));

  if (segments.length === 0) return silent;

  const args: string[] = ["-y", "-i", silent];
  for (const { vo } of segments) args.push("-i", vo!.file!);

  const filters = segments.map(
    ({ entry }, i) =>
      `[${i + 1}:a]aformat=sample_rates=48000:channel_layouts=mono,adelay=${entry.startMs}|${entry.startMs}[a${i}]`
  );
  const mixInputs = segments.map((_, i) => `[a${i}]`).join("");
  // Soften the top end, lower the pitch a little and add a breath of room.
  filters.push(
    `${mixInputs}amix=inputs=${segments.length}:normalize=0[mixed]`,
    "[mixed]highpass=f=85,lowpass=f=10500,acompressor=threshold=-20dB:ratio=2.5:attack=8:release=180," +
      "aresample=48000,asetrate=48000*0.98,aresample=48000,atempo=1.0204," +
      "aecho=0.9:0.55:26:0.045,loudnorm=I=-16:TP=-1.5:LRA=11[aout]"
  );

  const mux = spawnSync(
    ffmpeg,
    [
      ...args,
      "-filter_complex",
      filters.join(";"),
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
      "-shortest",
      "-movflags",
      "+faststart",
      voiced,
    ],
    { encoding: "utf8" }
  );
  if (mux.status !== 0) {
    console.warn(`[mux] narration failed for ${slug}:\n${(mux.stderr ?? "").slice(-800)}`);
    return silent;
  }
  return voiced;
}
