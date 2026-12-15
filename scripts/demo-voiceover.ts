/**
 * Narration synthesis for the demo recordings.
 *
 * Two modes:
 *  - Default (scenario demos): synthesize `scripts/demo-narration.json` with
 *    Piper (local neural TTS, no key, no network) into
 *    `tmp/demo-video/vo/<scenario>/`.
 *  - Feature tour: when `DEMO_SCRIPT` is set (an array script such as
 *    `scripts/demo-tour.json`), use Edge TTS and write into `DEMO_OUT`.
 *
 * Run: npx tsx scripts/demo-voiceover.ts [--scenario ask]
 *      DEMO_SCRIPT=scripts/demo-tour.json DEMO_OUT=tmp/demo-tour/vo npx tsx scripts/demo-voiceover.ts
 */

import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mediaDurationMs, VO_DIR } from "./demo-lib";

const SCRIPT = process.env.DEMO_SCRIPT
  ? path.resolve(process.cwd(), process.env.DEMO_SCRIPT)
  : path.join(process.cwd(), "scripts", "demo-narration.json");
const PIPER = path.join(process.cwd(), "tmp", "piper", "piper.exe");
const MODEL =
  process.env.PIPER_MODEL ??
  path.join(process.cwd(), "tmp", "piper", "en_US-lessac-medium.onnx");

interface Segment {
  chapter: string;
  text: string;
  [key: string]: unknown;
}

type Script = Record<string, Segment[]>;

/** Soft, unhurried delivery: slower, a little breathier, generous pauses. */
function synthesize(text: string, target: string): void {
  const result = spawnSync(
    PIPER,
    [
      "--model",
      MODEL,
      "--output_file",
      target,
      "--length_scale",
      "1.12",
      "--noise_scale",
      "0.62",
      "--noise_w",
      "0.8",
      "--sentence_silence",
      "0.35",
    ],
    { input: text, encoding: "utf8" }
  );
  if (result.status !== 0 || !fs.existsSync(target)) {
    throw new Error(
      `piper failed for "${text.slice(0, 40)}…":\n${(result.stderr ?? "").slice(-400)}`
    );
  }
}

async function runPiperScenarios(): Promise<void> {
  const args = process.argv.slice(2);
  const only = args.includes("--scenario") ? args[args.indexOf("--scenario") + 1] : null;

  if (!fs.existsSync(PIPER)) throw new Error(`piper not found at ${PIPER}`);
  if (!fs.existsSync(MODEL)) throw new Error(`piper model not found at ${MODEL}`);

  const script = JSON.parse(fs.readFileSync(SCRIPT, "utf8")) as Script;
  const scenarios = Object.keys(script).filter((key) => !only || key === only);
  if (scenarios.length === 0) throw new Error(`no scenario named ${only}`);

  for (const scenario of scenarios) {
    const out = path.join(VO_DIR, scenario);
    fs.mkdirSync(out, { recursive: true });
    const segments = script[scenario];
    const timings: Array<Segment & { file: string; durationMs: number }> = [];

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const target = path.join(out, `${index}.wav`);
      synthesize(segment.text, target);
      timings.push({ ...segment, file: target, durationMs: mediaDurationMs(target) });
      console.log(
        `  ${scenario} ${index + 1}/${segments.length}  ${(timings[index].durationMs / 1000).toFixed(1)}s  ${segment.chapter}`
      );
    }

    fs.writeFileSync(path.join(out, "timings.json"), JSON.stringify(timings, null, 2));
  }

  console.log(`wrote ${VO_DIR}`);
}

async function runEdgeTour(): Promise<void> {
  const require = createRequire(import.meta.url);
  const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts") as {
    MsEdgeTTS: new () => {
      setMetadata: (voice: string, format: string) => Promise<void>;
      toFile: (dir: string, text: string) => Promise<unknown>;
    };
    OUTPUT_FORMAT: { AUDIO_24KHZ_96KBITRATE_MONO_MP3: string };
  };
  const ffprobePath = require("ffprobe-static").path as string;
  const voice = process.env.DEMO_VOICE ?? "en-ZA-LukeNeural";
  const out = process.env.DEMO_OUT
    ? path.resolve(process.cwd(), process.env.DEMO_OUT)
    : path.join(process.cwd(), "tmp", "demo-tour", "vo");

  const durationMs = (file: string): number => {
    const result = spawnSync(
      ffprobePath,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
      { encoding: "utf8" }
    );
    const seconds = Number.parseFloat((result.stdout ?? "").trim());
    if (!Number.isFinite(seconds)) throw new Error(`could not read duration of ${file}`);
    return Math.round(seconds * 1000);
  };

  const segments = JSON.parse(fs.readFileSync(SCRIPT, "utf8")) as Segment[];
  fs.mkdirSync(out, { recursive: true });

  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);

  const timings: Array<Segment & { file: string; durationMs: number }> = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const scratch = path.join(out, `scratch-${index}`);
    fs.mkdirSync(scratch, { recursive: true });
    await tts.toFile(scratch, segment.text);
    const produced = path.join(scratch, "audio.mp3");
    if (!fs.existsSync(produced)) throw new Error(`no audio for segment ${index}`);
    const target = path.join(out, `${index}.mp3`);
    fs.copyFileSync(produced, target);
    fs.rmSync(scratch, { recursive: true, force: true });
    timings.push({ ...segment, file: target, durationMs: durationMs(target) });
    console.log(
      `${index + 1}/${segments.length}  ${(timings[index].durationMs / 1000).toFixed(1)}s  ${segment.chapter}`
    );
  }

  fs.writeFileSync(path.join(out, "timings.json"), JSON.stringify(timings, null, 2));
  console.log(`wrote ${path.join(out, "timings.json")}`);
}

async function main() {
  if (process.env.DEMO_SCRIPT) {
    await runEdgeTour();
  } else {
    await runPiperScenarios();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
