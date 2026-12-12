/**
 * Synthesize the narration for every demo scenario with Piper (local neural
 * TTS, no key, no network) and record each segment's duration.
 *
 * Run: npx tsx scripts/demo-voiceover.ts [--scenario ask]
 * Output: tmp/demo-video/vo/<scenario>/<n>.wav and timings.json
 */

import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mediaDurationMs, VO_DIR } from "./demo-lib";

const SCRIPT = path.join(process.cwd(), "scripts", "demo-narration.json");
const PIPER = path.join(process.cwd(), "tmp", "piper", "piper.exe");
const MODEL =
  process.env.PIPER_MODEL ??
  path.join(process.cwd(), "tmp", "piper", "en_US-lessac-medium.onnx");

interface Segment {
  chapter: string;
  text: string;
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

async function main() {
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

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
