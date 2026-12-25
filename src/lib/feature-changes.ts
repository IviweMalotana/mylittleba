import { db } from "./db";
import { decryptSecret } from "./crypto";
import { getCompanyGithubToken } from "./github-token";
import {
  captureBranchPreviewScreens,
  captureProposedDesignScreens,
  type GenericDesignEdit,
  type GenericEditStep,
} from "./design-capture";
import { features } from "./env";
import { aiReady, completeJson } from "./ai/text";
import { buildUxRule } from "./agents/stories";
import { diagramMeetsDefinition, mentionsProjectTooling } from "./agents/diagrams";
import {
  buildFeatureDemoHtml,
  type DemoBaselineScreen,
  type DemoDesignSystem,
  type DemoProposedScreen,
} from "./feature-demo";

/**
 * Per-request affected-change bundle.
 *
 * The baseline Sync outputs (code/design/UMLs/stories/tests/release/bugs) are
 * frozen point-in-time snapshots. A feature request never mutates them: this
 * module derives a versioned delta for the request across every affected
 * dimension from the baseline snapshot plus the request's BRD, stories,
 * diagrams, plan and prototype. The demo is built from the baseline design
 * tokens/screens plus the proposed changes. No repository or deployment is
 * touched.
 */

export const FEATURE_CHANGE_KINDS = [
  "code",
  "design",
  "demo",
  "uml",
  "stories",
  "tests",
  "release",
  "bugs",
] as const;

export type FeatureChangeKind = (typeof FEATURE_CHANGE_KINDS)[number];

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function asStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }
  return [];
}

const STOP_WORDS = new Set([
  "about", "after", "again", "also", "and", "any", "are", "because", "been", "before", "being",
  "between", "both", "but", "can", "could", "did", "does", "doing", "done", "each", "from",
  "have", "having", "here", "into", "itself", "just", "more", "most", "must", "need", "needs",
  "only", "other", "over", "same", "should", "some", "such", "than", "that", "their", "them",
  "then", "there", "these", "they", "this", "those", "through", "under", "until", "very",
  "want", "when", "where", "which", "while", "will", "with", "would", "your", "user", "users",
  "feature", "request", "system", "page", "able", "using", "used", "make", "made", "like",
  "option", "options",
]);

export function extractKeywords(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
  return Array.from(new Set(words)).slice(0, 24);
}

function scoreText(text: string, keywords: string[]): number {
  const lower = text.toLowerCase();
  let score = 0;
  for (const keyword of keywords) {
    if (!keyword) continue;
    if (lower.includes(keyword)) score += keyword.length >= 6 ? 2 : 1;
  }
  return score;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

interface BaselineDesign {
  previewUrl: string;
  demoRoles: Array<{ role: string; email: string; password: string }>;
  states: DemoBaselineScreen[];
  designSystem: DemoDesignSystem | null;
  sha: string;
}

function parseBaselineDesign(raw: string | undefined): BaselineDesign {
  const data = parseJson<{
    previewUrl?: unknown;
    demoRoles?: unknown;
    states?: unknown;
    designSystem?: DemoDesignSystem;
    sha?: unknown;
  }>(raw, {});
  const states = Array.isArray(data.states)
    ? (data.states as DemoBaselineScreen[]).filter(
        (state) =>
          state &&
          typeof state.name === "string" &&
          typeof state.route === "string" &&
          typeof state.screenshot === "string"
      )
    : [];
  const demoRoles = Array.isArray(data.demoRoles)
    ? (data.demoRoles as unknown[])
        .filter(
          (row): row is { role: string; email: string; password?: string } =>
            Boolean(row) &&
            typeof (row as { role?: unknown }).role === "string" &&
            typeof (row as { email?: unknown }).email === "string"
        )
        .map((row) => ({ role: row.role, email: row.email, password: row.password ?? "" }))
    : [];
  return {
    previewUrl: typeof data.previewUrl === "string" ? data.previewUrl : "",
    demoRoles,
    states,
    designSystem: data.designSystem ?? null,
    sha: typeof data.sha === "string" ? data.sha : "",
  };
}

interface ProposedScreen extends DemoProposedScreen {}

export interface CodeHunk {
  start: number;
  score: number;
  blockRemoved: boolean;
  before: Array<{ line: number; text: string; removed: boolean }>;
  after: Array<{ line: number; text: string; added?: boolean }>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parse "change <old> to <new>" / "replace <old> with <new>" request wording. */
export function extractColorReplacement(
  text: string
): { from: string; to: string } | null {
  const clean = text.replace(/\s+/g, " ").trim();
  const match =
    clean.match(/\bchange\b[^#]*?(#[0-9a-fA-F]{3,8})\b.*?\bto\b[^#]*?(#[0-9a-fA-F]{3,8})/i) ||
    clean.match(/\breplace\b[^#]*?(#[0-9a-fA-F]{3,8})\b.*?\bwith\b[^#]*?(#[0-9a-fA-F]{3,8})/i);
  if (!match) return null;
  const from = match[1].toUpperCase();
  const to = match[2].toUpperCase();
  if (from === to) return null;
  return { from, to };
}

/** Build diffs replacing one colour value across every matching line. */
function buildColorHunks(
  content: string,
  replacement: { from: string; to: string }
): CodeHunk[] {
  const lines = content.split(/\r?\n/);
  const fromLower = replacement.from.toLowerCase();
  const hunks: CodeHunk[] = [];
  const consumed = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (consumed.has(i)) continue;
    if (!lines[i].toLowerCase().includes(fromLower)) continue;
    const start = Math.max(0, i - 1);
    const end = Math.min(lines.length - 1, i + 1);
    const before: CodeHunk["before"] = [];
    const after: CodeHunk["after"] = [];
    for (let j = start; j <= end; j++) {
      consumed.add(j);
      const changed = j === i;
      const newLine = lines[j].replace(
        new RegExp(replacement.from.replace("#", "#"), "gi"),
        replacement.to
      );
      before.push({ line: j + 1, text: lines[j], removed: changed });
      after.push({ line: j + 1, text: changed ? newLine : lines[j], added: changed });
    }
    hunks.push({ start: start + 1, score: 100, blockRemoved: false, before, after });
    if (hunks.length >= 4) break;
  }
  return hunks;
}

export function extractCopyReplacement(
  text: string
): { from: string; to: string } | null {
  const clean = text.replace(/\s+/g, " ").trim();
  const isChange = /^change\s+/i.test(clean);
  const isReplace = /^replace\s+/i.test(clean);
  if (!isChange && !isReplace) return null;
  const quoted = clean.match(
    /\b(?:change|replace)\b[^"“'`]*["“'`]([^"”'`]{3,})["”'`].*?\b(?:to|with)\b[^"“'`]*["“'`]([^"”'`]{2,})["”'`]/i
  );
  if (quoted) {
    const fromQuoted = quoted[1].trim();
    const toQuoted = quoted[2].trim();
    if (fromQuoted.toLowerCase() !== toQuoted.toLowerCase()) {
      return { from: fromQuoted, to: toQuoted };
    }
  }
  const body = clean.replace(/^(change|replace)\s+/i, "").trim();
  const sep = isReplace ? /\s+with\s+/i : /\s+to\s+/i;
  let from = "";
  let to = "";
  if (isChange) {
    // Prefer the unambiguous sentence boundary form: "change <old>. to <new>"
    const dotTo = body.search(/\.\s+to\s+/i);
    if (dotTo > 0) {
      from = body.slice(0, dotTo + 1).trim();
      to = body.slice(dotTo).replace(/^\.\s+to\s+/i, "").trim();
    }
  }
  if (!from || !to) {
    const matches = Array.from(body.matchAll(new RegExp(sep.source, "gi")));
    let bestScore = -Infinity;
    for (const match of matches) {
      if (typeof match.index !== "number") continue;
      const left = body.slice(0, match.index).trim();
      const right = body.slice(match.index + match[0].length).trim();
      if (!left || !right) continue;
      if (right.toLowerCase().startsWith(left.toLowerCase())) continue;
      if (left.toLowerCase().endsWith(right.toLowerCase())) continue;
      const leftWords = new Set(left.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
      const rightWords = new Set(right.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
      const shared = [...leftWords].filter((word) => rightWords.has(word)).length;
      const sharedRatio = shared / Math.max(1, Math.min(leftWords.size, rightWords.size));
      const balance = 1 - Math.abs(left.length - right.length) / Math.max(left.length, right.length);
      const sameStart =
        left.toLowerCase().split(/\s+/).slice(0, 3).join(" ") ===
        right.toLowerCase().split(/\s+/).slice(0, 3).join(" ")
          ? 1
          : 0;
      const score = sharedRatio * 2 + balance + sameStart * 1.5;
      if (score > bestScore) {
        bestScore = score;
        from = left;
        to = right;
      }
    }
  }
  from = from.replace(/^["'`]|["'`]$/g, "").trim();
  to = to.replace(/^["'`]|["'`]$/g, "").trim();
  if (from.length < 8 || to.length < 4 || from.toLowerCase() === to.toLowerCase()) return null;
  return { from, to };
}

/**
 * Fallback for wording requests without an explicit quoted replacement, e.g.
 * "change '<quoted copy>' ... not reference South Africa only ... worldwide".
 * Used only for the design screenshot's live DOM edit; the code proposal keeps
 * its own real diff.
 */
export function deriveDesignCopyReplacement(
  text: string
): { from: string; to: string } | null {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!/\b(worldwide|world[- ]wide|global|everywhere|anywhere)\b/i.test(clean)) return null;
  if (!/\b(not reference|only|remove|replace|change|wording|mention)\b/i.test(clean)) return null;
  const quoted = clean.match(/["\u201c]([^"\u201d]{8,320})["\u201d]/);
  if (!quoted) return null;
  const full = quoted[1].trim();
  const regionMatch = clean.match(
    /\b(?:not reference|not mention|remove|drop|without|no longer)\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})\s+only\b/i
  );
  let region = regionMatch?.[1]?.trim() || "";
  if (!region) {
    const trail = full.match(
      /\bto\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})(?=[.,!?]|$)/
    );
    region = trail?.[1]?.trim() || "";
  }
  if (!region) return null;
  const sentences = full.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  const regionRe = new RegExp(`\\b${escapeRegExp(region)}\\b`, "i");
  const from = sentences.find((sentence) => regionRe.test(sentence)) || full;
  let to = from.replace(
    new RegExp(`\\s+to\\s+${escapeRegExp(region)}\\b`, "ig"),
    ""
  );
  to = to.replace(
    new RegExp(`\\b${escapeRegExp(region)}\\s+only\\b`, "ig"),
    "worldwide"
  );
  to = to.replace(new RegExp(`\\b${escapeRegExp(region)}\\b`, "ig"), "worldwide");
  to = to.replace(/\s+([.,!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  return to && to !== from ? { from, to } : null;
}

function phraseRegex(phrase: string): RegExp {
  const words = phrase.trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
  return new RegExp(words.join("\\s+"), "i");
}

/** Build one before/after hunk for a changed existing file (prefix/suffix diff). */
function buildWholeFileHunks(oldContent: string, newContent: string): CodeHunk[] {
  const oldLines = oldContent.split(/\r?\n/);
  const newLines = newContent.split(/\r?\n/);
  if (oldContent === newContent) return [];
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const contextBefore = Math.min(2, prefix);
  const start = prefix - contextBefore;
  const oldChangedEnd = oldLines.length - suffix;
  const newChangedEnd = newLines.length - suffix;
  const beforeEnd = Math.min(oldLines.length, oldChangedEnd + 2);
  const afterEnd = Math.min(newLines.length, newChangedEnd + 2);
  const before: CodeHunk["before"] = [];
  const after: CodeHunk["after"] = [];
  for (let i = start; i < beforeEnd; i++) {
    before.push({
      line: i + 1,
      text: oldLines[i],
      removed: i >= prefix && i < oldChangedEnd,
    });
  }
  for (let i = start; i < afterEnd; i++) {
    after.push({
      line: i + 1,
      text: newLines[i],
      added: i >= prefix && i < newChangedEnd,
    });
  }
  return [{ start: start + 1, score: 90, blockRemoved: false, before, after }];
}

/** Build an "added file" hunk showing the new file contents. */
function buildNewFileHunks(contents: string): CodeHunk[] {
  const lines = contents.split(/\r?\n/);
  if (lines.length === 0) return [];
  const shown = lines.slice(0, 120);
  return [
    {
      start: 1,
      score: 90,
      blockRemoved: false,
      before: [],
      after: shown.map((text, index) => ({ line: index + 1, text, added: true })),
    },
  ];
}

/** Apply a deterministic button style change (rounded / slightly larger) to CSS. */
function applyButtonStyleCss(
  content: string,
  opts: { rounded: boolean; larger: boolean }
): string {
  return content.replace(/([^{}]+)\{([^{}]*)\}/g, (full, head: string, body: string) => {
    const selector = head.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!/(^|,)\s*\.btn(?:-primary|-sm|-lg)?(?:\s*$|,|:)/.test(selector)) return full;
    if (/:(?:hover|active|disabled|focus)/.test(selector)) return full;
    let next = body;
    if (opts.rounded && /border-radius\s*:/i.test(next)) {
      next = next.replace(/border-radius\s*:[^;]+;/i, "border-radius: 999px;");
    }
    if (opts.larger) {
      next = next.replace(/min-height\s*:\s*([\d.]+)px\s*;/i, (_m, num: string) => {
        return `min-height: ${Math.round((parseFloat(num) + 4) * 10) / 10}px;`;
      });
      next = next.replace(/padding\s*:\s*([^;]+);/i, (match, value: string) => {
        const adjusted = value.replace(/(-?\d+(?:\.\d+)?)px/g, (_m, num: string) => {
          const n = parseFloat(num);
          if (n === 0) return num;
          return `${Math.round((n + (n >= 14 ? 4 : 2)) * 10) / 10}px`;
        });
        return adjusted === value ? match : `padding: ${adjusted};`;
      });
      next = next.replace(/font-size\s*:\s*([\d.]+)px\s*;/i, (_m, num: string) => {
        return `font-size: ${Math.round(parseFloat(num) * 1.08 * 10) / 10}px;`;
      });
    }
    if (next === body) return full;
    return `${head}{${next}}`;
  });
}

/** Insert a new navigation link following the file's existing nav item pattern. */
function insertNavLink(content: string, label: string, href: string): string {
  const arrayItem = /^(\s*)\{\s*href:\s*["'][^"']+["'],\s*label:\s*["'][^"']+["']\s*\},?\s*$/m;
  const lines = content.split(/\r?\n/);
  let lastIndex = -1;
  let indent = "  ";
  for (let i = 0; i < lines.length; i++) {
    const match = arrayItem.exec(lines[i]);
    if (match) {
      lastIndex = i;
      indent = match[1];
    }
  }
  if (lastIndex >= 0) {
    const entry = `${indent}{ href: "${href}", label: "${label}" },`;
    lines.splice(lastIndex + 1, 0, entry);
    return lines.join("\n");
  }
  const linkPattern = /^(\s*)<Link\s+href=["'][^"']+["'][^>]*>[^<]+<\/Link>/m;
  for (let i = 0; i < lines.length; i++) {
    const match = linkPattern.exec(lines[i]);
    if (match) {
      lastIndex = i;
      indent = match[1];
    }
  }
  if (lastIndex >= 0) {
    lines.splice(lastIndex + 1, 0, `${indent}<Link href="${href}">${label}</Link>`);
    return lines.join("\n");
  }
  return content;
}

/** Build a concrete before/after hunk that replaces the old copy with new copy. */
function buildReplacementHunks(
  content: string,
  replacement: { from: string; to: string }
): CodeHunk[] {
  const regex = phraseRegex(replacement.from);
  const match = regex.exec(content);
  if (!match || typeof match.index !== "number") return [];
  const lines = content.split(/\r?\n/);
  const startLine = content.slice(0, match.index).split("\n").length; // 1-based
  const matchedLineCount = match[0].split("\n").length;
  const endLine = startLine + matchedLineCount - 1;
  const contextStart = Math.max(0, startLine - 1 - 2);
  const contextEnd = Math.min(lines.length - 1, endLine - 1 + 2);
  const cleanNew = replacement.to.replace(/\s+/g, " ").trim();
  const updatedContent =
    content.slice(0, match.index) + cleanNew + content.slice(match.index + match[0].length);
  const updatedLines = updatedContent.split(/\r?\n/);
  const trailingContext = lines.length - 1 - contextEnd;
  const updatedContextEnd = updatedLines.length - 1 - trailingContext;
  const before: CodeHunk["before"] = [];
  const after: CodeHunk["after"] = [];
  for (let i = contextStart; i <= contextEnd; i++) {
    const lineNumber = i + 1;
    const removed = lineNumber >= startLine && lineNumber <= endLine;
    before.push({ line: lineNumber, text: lines[i], removed });
  }
  for (let i = contextStart; i <= updatedContextEnd; i++) {
    const added = i >= startLine - 1 && i < startLine - 1 + Math.max(1, cleanNew.split("\n").length);
    after.push({ line: i + 1, text: updatedLines[i] ?? "", added });
  }
  return [{ start: contextStart + 1, score: 100, blockRemoved: false, before, after }];
}

interface CodeFileContent {
  path: string;
  content: string;
}

/**
 * Read one baseline file at the pinned commit. Returns "" when the file is
 * binary, missing, or the token cannot read it, so change generation degrades
 * to the path-only view instead of failing.
 */
async function readBaselineSource(
  token: string,
  repo: string,
  path: string,
  ref: string
): Promise<string> {
  try {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(
      `https://api.github.com/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
          "User-Agent": "MyLittleBA",
        },
      }
    );
    if (!res.ok) return "";
    const text = await res.text();
    return /\u0000/.test(text.slice(0, 2000)) ? "" : text.slice(0, 120000);
  } catch {
    return "";
  }
}

/**
 * Turn a request's intent into concrete before/after code hunks. We locate the
 * strongest matching lines in the real baseline files, show the surrounding
 * code before, and for removal/hide requests show the exact lines that would
 * be taken out. Nothing is written to the repository.
 */
function buildCodeHunks(args: {
  content: string;
  fileKeywords: string[];
  removalIntent: boolean;
  changeCopy: string;
}): CodeHunk[] {
  const lines = args.content.split(/\r?\n/);
  if (lines.length === 0 || !args.removalIntent) return [];
  const lowerKeywords = args.fileKeywords
    .map((k) => k.toLowerCase())
    .filter((k) => k.length >= 3);
  if (lowerKeywords.length === 0) return [];
  const scored = lines.map((text, index) => {
    const lower = text.toLowerCase();
    let score = 0;
    for (const keyword of lowerKeywords) {
      if (lower.includes(keyword)) score += keyword.length >= 6 ? 2 : 1;
    }
    for (let i = 0; i < lowerKeywords.length - 1; i++) {
      const pair = `${lowerKeywords[i]} ${lowerKeywords[i + 1]}`;
      if (lower.includes(pair)) score += 3;
    }
    if (/\bdemo owner\b/i.test(text)) score += 3;
    if (/\bsign in as demo\b/i.test(text)) score += 3;
    return { line: index + 1, text, score };
  });
  const top = Math.max(...scored.map((item) => item.score));
  if (top <= 0) return [];
  // Keep only the strongest-matching lines; this filters out incidental
  // mentions in unrelated files (READMEs, seed data, docs).
  const threshold = Math.max(2, Math.ceil(top * 0.75));
  const hitIndexes = scored
    .filter((item) => item.score >= threshold)
    .map((item) => item.line - 1);
  if (hitIndexes.length === 0) return [];

  // Merge nearby hit lines into clusters.
  const clusters: Array<{ start: number; end: number }> = [];
  for (const idx of hitIndexes) {
    const last = clusters[clusters.length - 1];
    if (last && idx <= last.end + 4) last.end = Math.max(last.end, idx);
    else clusters.push({ start: idx, end: idx });
  }

  const hunks: CodeHunk[] = [];
  for (const cluster of clusters.slice(0, 3)) {
    const removedIdx = new Set(
      scored
        .filter(
          (item) =>
            item.line - 1 >= cluster.start &&
            item.line - 1 <= cluster.end &&
            item.score >= threshold
        )
        .map((item) => item.line - 1)
    );
    let blockRemoved = false;
    // Removal/hide requests should take out the whole visible option/block,
    // not just the one text line that happened to match.
    if (args.removalIntent) {
      let s = cluster.start;
      let e = cluster.end;
      // Expand to the surrounding paragraph/button if the match is its text.
      for (let i = s; i >= Math.max(0, s - 4); i--) {
        if (/<p\b|<button\b|<a\b|<Link\b/i.test(lines[i])) {
          s = i;
          break;
        }
      }
      for (let i = e; i <= Math.min(lines.length - 1, e + 4); i++) {
        if (/<\/p>|<\/button>|<\/a>|<\/Link>/i.test(lines[i])) {
          e = i;
          break;
        }
      }
      // If the matched text sits inside a small wrapper element (for example a
      // notice/alert div), remove the wrapper along with its contents.
      for (let i = s - 1; i >= Math.max(0, s - 3); i--) {
        if (/<div\b/i.test(lines[i])) {
          let divEnd = -1;
          for (let j = e + 1; j <= Math.min(lines.length - 1, e + 5); j++) {
            if (/^\s*<\/div>\s*$/i.test(lines[j])) {
              divEnd = j;
              break;
            }
          }
          if (divEnd >= 0 && divEnd - i <= 8) {
            s = i;
            e = divEnd;
          }
          break;
        }
      }
      // If a demo/shortcut <form> sits immediately around or before the match,
      // remove that whole form too.
      let formStart = -1;
      for (let i = s; i >= Math.max(0, s - 12); i--) {
        if (/<form\b/i.test(lines[i])) {
          formStart = i;
          break;
        }
      }
      if (formStart >= 0) {
        let formEnd = -1;
        for (let i = formStart; i <= Math.min(lines.length - 1, e + 6); i++) {
          if (/<\/form>/i.test(lines[i])) {
            formEnd = i;
            break;
          }
        }
        if (formEnd >= 0) {
          s = Math.min(s, formStart);
          e = Math.max(e, formEnd);
        }
      }
      // Include the "or" divider directly above the removed option when present.
      for (let i = s - 1; i >= Math.max(0, s - 4); i--) {
        if (/auth-divider/i.test(lines[i])) {
          s = i;
          break;
        }
      }
      cluster.start = s;
      cluster.end = e;
      blockRemoved = true;
      for (let i = s; i <= e; i++) removedIdx.add(i);
    }
    const contextStart = Math.max(0, cluster.start - 2);
    const contextEnd = Math.min(lines.length - 1, cluster.end + 2);
    const before: CodeHunk["before"] = [];
    const after: CodeHunk["after"] = [];
    for (let i = contextStart; i <= contextEnd; i++) {
      const item = scored[i];
      const removed = args.removalIntent && removedIdx.has(i);
      before.push({ line: item.line, text: item.text, removed });
      if (!removed) after.push({ line: item.line, text: item.text });
    }
    hunks.push({ start: contextStart + 1, score: top, blockRemoved, before, after });
  }
  return hunks;
}

interface ProposedScreen extends DemoProposedScreen {}

interface BundleContext {
  companyId: string;
  requestId: string;
  baseSha: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  narrative: string;
  gherkin: string;
  repo: string;
  keywords: string[];
  scopeKeywords: string[];
  baselinePaths: string[];
  design: BaselineDesign;
  proposedScreens: ProposedScreen[];
  affectedStates: DemoBaselineScreen[];
  affectedFiles: Array<{
    path: string;
    action: "update" | "new";
    change: string;
    hunks?: CodeHunk[];
    fullContents?: string;
  }>;
  baselineDesignNotes: string[];
  planSteps: string[];
  stories: Array<{
    key: string;
    title: string;
    asA: string;
    iWant: string;
    soThat: string;
    acceptance: string[];
    frontend: string;
    backend: string;
    ux: string;
    testing: string;
    size: string;
    files: string[];
    playwright: string;
    qaRules: Array<{ criterion?: string; given?: string; when?: string; then?: string }>;
  }>;
  diagrams: Array<{ kind: string; title: string; source: string; notes: string }>;
  baselineDiagrams: Array<{ id?: string; label: string; kind?: string; source: string }>;
  baselineBugs: Array<{ title: string; severity: string; detail: string; source: string }>;
  baselineTestsExcerpt: string;
  planSummary: string;
  methodologyNotes: string[];
  designShots: Record<string, string>;
  designBeforeShots: Record<string, string>;
  notFound: boolean;
  alreadyPresent: boolean;
  alreadyPresentReason: string;
  fallback: boolean;
  playground: {
    url: string;
    branch: string;
    commitSha: string;
    environmentId: string;
    baselineUrl: string;
  } | null;
}

function buildProposedScreens(args: {
  requestTitle: string;
  acceptanceCriteria: string[];
  keywords: string[];
  baselineStates: DemoBaselineScreen[];
  proposal: {
    screens?: Array<{
      id?: string;
      name?: string;
      route?: string | null;
      purpose?: string;
      states?: string[];
      change?: string;
    }>;
    components?: Array<{ name?: string; change?: string; detail?: string }>;
    flows?: string[];
  } | null;
  designDiff: Array<{ type?: string; target?: string; detail?: string }>;
}): { proposed: ProposedScreen[]; affected: DemoBaselineScreen[] } {
  const baselinePages = args.baselineStates.filter(
    (state) =>
      (state.kind === "page" || state.kind === "role" || state.kind === "dialog" || state.kind === "auth") &&
      !state.route.includes("[") &&
      !state.route.includes(":")
  );
  const rawScored = baselinePages
    .map((state) => {
      const main = scoreText(`${state.name} ${state.route} ${state.state}`, args.keywords);
      const description = scoreText(state.description ?? "", args.keywords);
      return { state, score: main * 3 + description };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  // Only keep screens close to the strongest match; incidental keyword hits in
  // page descriptions (e.g. a "Sign in" link in the footer of every page) must
  // not pull unrelated screens into the change.
  const topScreenScore = rawScored[0]?.score ?? 0;
  const scored = rawScored.filter(
    (item) => item.score >= Math.max(1, Math.ceil(topScreenScore * 0.5))
  );
  const affected: DemoBaselineScreen[] = [];
  const seenRoutes = new Set<string>();
  for (const item of scored) {
    const key = `${item.state.route}::${item.state.state}`;
    if (seenRoutes.has(key)) continue;
    seenRoutes.add(key);
    affected.push(item.state);
    if (affected.length >= 6) break;
  }

  const diffByTarget = (name: string): string[] =>
    args.designDiff
      .filter((d) => d && typeof d.target === "string" && d.target.toLowerCase().includes(name.toLowerCase()))
      .map((d) => [d.type ? `${d.type.toUpperCase()}: ` : "", d.target, d.detail ? ` — ${d.detail}` : ""].join(""))
      .filter(Boolean)
      .slice(0, 6);

  const proposed: ProposedScreen[] = [];
  const allProposalScreens = Array.isArray(args.proposal?.screens) ? args.proposal!.screens! : [];
  // Drop proposal screens that have nothing to do with this request; they are
  // usually boilerplate carried over from the whole design proposal.
  const proposalScreens = allProposalScreens.filter((screen) => {
    if (!screen || typeof screen.name !== "string") return false;
    const text = `${screen.name} ${screen.route ?? ""} ${screen.purpose ?? ""}`;
    return scoreText(text, args.keywords) > 0;
  });
  for (const screen of proposalScreens) {
    if (!screen || typeof screen.name !== "string" || !screen.name.trim()) continue;
    const route = typeof screen.route === "string" ? screen.route : "";
    // Dynamic template routes (e.g. /requests/[id]) are not concrete screens a
    // BA can click through; keep them out of proposed screen/release mappings.
    if (route.includes("[") || route.includes(":")) continue;
    const exactBaseline = args.baselineStates.find(
      (state) => route && state.route === route && (state.kind === "page" || state.kind === "role")
    );
    const fuzzyBaseline =
      exactBaseline ??
      args.baselineStates.find(
        (state) =>
          (state.kind === "page" || state.kind === "role") &&
          state.name.toLowerCase() === screen.name!.toLowerCase()
      );
    const changes = diffByTarget(screen.name);
    if (changes.length === 0) {
      if (typeof screen.purpose === "string" && screen.purpose.trim()) changes.push(screen.purpose);
      for (const ac of args.acceptanceCriteria.slice(0, 3)) changes.push(ac);
    }
    proposed.push({
      name: screen.name,
      route: route || (fuzzyBaseline?.route ?? ""),
      change: fuzzyBaseline ? "changed" : screen.change === "changed" ? "changed" : "new",
      purpose:
        typeof screen.purpose === "string" && screen.purpose.trim()
          ? screen.purpose
          : `Screen affected by "${args.requestTitle}".`,
      changes: changes.slice(0, 8),
      states: asStringArray(screen.states).length
        ? asStringArray(screen.states)
        : ["Default", "Empty", "Loading", "Error", "Success"],
      baselineId: fuzzyBaseline?.id ?? "",
    });
  }

  // If no design proposal exists yet (or matched nothing), fall back to the
  // affected baseline screens as "changed" and a new flow screen if needed.
  if (proposed.length === 0) {
    const affectedUnique: DemoBaselineScreen[] = [];
    const seen = new Set<string>();
    for (const state of affected) {
      if (seen.has(state.route)) continue;
      if (state.route.includes("[") || state.route.includes(":")) continue;
      seen.add(state.route);
      affectedUnique.push(state);
      if (affectedUnique.length >= 4) break;
    }
    if (affectedUnique.length > 0) {
      for (const state of affectedUnique) {
        const changes = [
          `Update "${state.name}" (${state.route}) for: ${truncate(args.requestTitle, 160)}.`,
          ...args.acceptanceCriteria.slice(0, 3),
        ];
        proposed.push({
          name: state.name,
          route: state.route,
          change: "changed",
          purpose: `This existing screen is affected by "${args.requestTitle}".`,
          changes,
          states: ["Default", "Empty", "Loading", "Error", "Success"],
          baselineId: state.id ?? "",
        });
      }
    } else {
      // Do not invent a route for an unmatched screen. Without a baseline
      // screen or a live capture the honest output is "screen not resolved".
      proposed.push({
        name: truncate(args.requestTitle, 60) || "Requested change",
        route: "",
        change: "new",
        purpose: `No existing baseline screen matched "${args.requestTitle}".`,
        changes: args.acceptanceCriteria.slice(0, 6).length
          ? args.acceptanceCriteria.slice(0, 6)
          : [truncate(args.acceptanceCriteria[0] ?? args.requestTitle, 200)],
        states: ["Default", "Empty", "Loading", "Error", "Success"],
        baselineId: "",
      });
    }
  }
  return { proposed, affected };
}

function featureBundleData(ctx: BundleContext, kind: FeatureChangeKind): {
  summary: string;
  content: string;
  dataJson: string;
} {
  if (kind !== "code" && kind !== "design" && (ctx.notFound || ctx.alreadyPresent)) {
    const message = ctx.alreadyPresent
      ? `${ctx.alreadyPresentReason || "The requested change is already present in the synced baseline source."} No separate change document was generated.`
      : "The element or behaviour named in this request was not found in the synced baseline source, so no change document was generated for it.";
    return {
      summary: ctx.alreadyPresent ? "Already present in baseline" : "Target not found in baseline",
      content: `# ${ctx.title}\n\n${message}\n`,
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        notFound: ctx.notFound,
        alreadyPresent: ctx.alreadyPresent,
        notFoundMessage: message,
        pairs: [],
      }),
    };
  }
  const couldNotGenerate = (label: string, message: string) => ({
    summary: "Could not generate",
    content: `# Could not generate — ${label}\n\n${message}\n`,
    dataJson: JSON.stringify({
      baseSha: ctx.baseSha,
      couldNotGenerate: true,
      message,
      pairs: [] as unknown[],
    }),
  });
  const uxContext = {
    repo: ctx.repo,
    modules: [] as string[],
    screens: ctx.design.states.map((state) => state.name),
    components: ctx.design.designSystem?.components ?? [],
    routes: Array.from(
      new Set(
      ctx.baselinePaths
        .map(routeFromAppPagePath)
        .filter((route): route is string => Boolean(route) && !route.includes("[") && !route.includes(":"))
    )
    ),
    entities: [] as string[],
    apis: [] as string[],
    rules: [] as string[],
    journeys: [] as string[],
  };
  const uxRuleFor = (criterion: string, rule?: { criterion?: string; given?: string; when?: string; then?: string }) => {
    const text = `${rule?.given ?? ""} ${rule?.when ?? ""} ${rule?.then ?? ""}`.toLowerCase();
    const generic =
      !rule?.given ||
      !rule?.when ||
      !rule?.then ||
      /deployed to the test environment|exercise the affected flow|baseline app is available|performs the feature action|expected result is shown|follows the feature path/.test(
        text
      );
    if (!generic && rule) {
      return {
        criterion: rule.criterion || criterion,
        given: rule.given as string,
        when: rule.when as string,
        then: rule.then as string,
      };
    }
    return buildUxRule({ criterion, title: ctx.title, context: uxContext });
  };
  if (kind === "code") {
    const files = ctx.affectedFiles;
    const withDiffs = files.filter((file) => (file.hunks ?? []).length > 0);
    const shown = withDiffs.length > 0 ? withDiffs : files;
    const lines = [
      `# Code changes - ${ctx.title}`,
      "",
      "This is the expected code change for review. MyLittleBA is preparation-only and has not edited, committed or pushed the repository.",
      "",
      "## Affected files",
      "",
      ...(shown.length
        ? shown.flatMap((file) => [
            `- \`${file.path}\` - **${file.action === "new" ? "new file" : "update"}**: ${file.change}`,
            ...(file.hunks ?? []).flatMap((hunk) => [
              "",
              "```diff",
              ...hunk.before.map(
                (line) => `${line.removed ? "-" : " "}${line.text}`
              ),
              "```",
            ]),
          ])
        : [
            ctx.alreadyPresent
              ? "- The requested change is already present in the synced baseline source, so no diff was generated."
              : ctx.notFound
                ? "- The element or behaviour named in this request was not found in the synced baseline source, so no diff was invented. Check the wording or re-sync if the code changed."
                : "- Could not generate a concrete diff grounded in the baseline files. Re-sync code or refine the request wording.",
          ]),
      "",
      ...(ctx.planSteps.length
        ? ["## Implementation steps", "", ...ctx.planSteps.slice(0, 12).map((step, i) => `${i + 1}. ${step}`), ""]
        : []),
    ];
    return {
      summary: withDiffs.length
        ? `${withDiffs.length} file${withDiffs.length === 1 ? "" : "s"} with proposed edits`
        : ctx.alreadyPresent
          ? "Already present in baseline"
          : ctx.notFound
            ? "Target not found in baseline"
            : "Could not generate",
      content: lines.join("\n"),
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        repo: ctx.repo,
        files: shown,
        steps: ctx.planSteps,
      }),
    };
  }

  if (kind === "design") {
    if (ctx.notFound || ctx.alreadyPresent) {
      const message = ctx.alreadyPresent
        ? `${ctx.alreadyPresentReason || "The requested change is already present in the synced baseline source."} No before/after screen is shown and no visual change is proposed.`
        : "The element or behaviour named in this request was not found in the synced baseline source, so no before/after screen is shown and no visual change is proposed.";
      return {
        summary: ctx.alreadyPresent ? "Already present in baseline" : "Target not found in baseline",
        content: `# Design changes — ${ctx.title}\n\n${message}\n`,
        dataJson: JSON.stringify({
          baseSha: ctx.baseSha,
          previewUrl: ctx.design.previewUrl,
          notFound: ctx.notFound,
          alreadyPresent: ctx.alreadyPresent,
          notFoundMessage: message,
          baselineStates: [],
          affectedStateIds: [],
          proposedScreens: [],
          proposedShots: {},
          designSystem: { affected: false, components: [], tokens: [] },
        }),
      };
    }
    const removalIntent = /\b(remove|removed|removing|removal|delete|deleting|don'?t want|do not want|hide|no longer|get rid|disable|not shown|isn'?t shown|should not show|shouldn'?t show)\b/i.test(
      `${ctx.title} ${ctx.description}`
    );
    // Only list real baseline design-system components here; proposed screen
    // names are not components and must not force a design-system review.
    const components = (ctx.design.designSystem?.components ?? [])
      .filter((name) => ctx.scopeKeywords.some((k) => name.toLowerCase().includes(k)))
      .slice(0, 8);
    const styleKeywords = [
      "color",
      "colour",
      "font",
      "style",
      "theme",
      "brand",
      "token",
      "component",
      "modal",
      "layout",
      "button",
      "buttons",
      "rounded",
      "larger",
    ];
    const copyOnlyChange =
      !extractColorReplacement(`${ctx.title} ${ctx.description}`) &&
      Boolean(extractCopyReplacement(ctx.description) || extractCopyReplacement(ctx.title));
    const dsAffected =
      !removalIntent &&
      !copyOnlyChange &&
      (ctx.keywords.some((k) => styleKeywords.includes(k)) || components.length > 0);
    const system = ctx.design.designSystem;
    const affectedTokens = dsAffected
      ? [
          system?.primary ? `Primary colour: ${system.primary}` : "",
          system?.fonts?.length ? `Fonts: ${system.fonts.slice(0, 3).join(", ")}` : "",
          system?.radius ? `Corner radius: ${system.radius}` : "",
          ...(ctx.baselineDesignNotes.length ? ctx.baselineDesignNotes : []),
        ].filter(Boolean)
      : [];
    const lines = [
      `# Design changes — ${ctx.title}`,
      "",
      ctx.playground?.baselineUrl || ctx.design.previewUrl
        ? `Baseline design captured from ${ctx.playground?.baselineUrl || ctx.design.previewUrl}. Only the affected screens and design-system impact are shown.`
        : "No baseline preview URL was captured in the design snapshot.",
      ...(ctx.playground?.url
        ? [
            "",
            `**Feature version:** ${ctx.playground.url} (branch \`${ctx.playground.branch}\`, commit \`${ctx.playground.commitSha.slice(0, 7)}\`) — click through the proposed feature while it is live.`,
          ]
        : []),
      "",
      "## Affected existing screens",
      "",
      ...(ctx.affectedStates.length
        ? ctx.affectedStates.map(
            (state) =>
              `- **${state.name}** (\`${state.route}\`, ${state.kind}/${state.state}) — ${state.description || "affected by this request"}`
          )
        : ["- No existing screen keyword matched. See proposed new screens below."]),
      "",
      "## Proposed screen changes",
      "",
      ...(ctx.proposedScreens.length
        ? ctx.proposedScreens.map(
            (screen) =>
              `- **${screen.name}**${screen.route ? ` (\`${screen.route}\`)` : ""} — ${screen.change === "new" ? "new screen" : "changed screen"}: ${screen.purpose}`
          )
        : ["- No screen changes were proposed."]),
      "",
      "## Design system impact",
      "",
      dsAffected
        ? [
            "Design-system review is required for this change.",
            ...(components.length ? [`- Components in the touched area: ${components.join(", ")}`] : []),
            ...affectedTokens.map((token) => `- ${token}`),
            "- Reuse existing tokens and components unless the item above explicitly changes them.",
          ].join("\n")
        : "No design-system token or component change is expected — the feature reuses the existing baseline tokens and components.",
      "",
    ];
    const capturedScreens = ctx.proposedScreens.filter(
      (screen) =>
        Boolean(screen.route && ctx.designShots[screen.route]) ||
        Boolean(screen.name && ctx.designShots[screen.name])
    ).length;
    const missingScreens = ctx.proposedScreens.length - capturedScreens;
    const couldNotGenerateReason =
      ctx.proposedScreens.length > 0 && missingScreens === 0
        ? ""
        : ctx.proposedScreens.length === 0
        ? "No affected screen could be resolved for this request."
        : !ctx.design.previewUrl
          ? "No live preview app was captured in the baseline, so an after screenshot could not be produced. The affected screens below are mapped from the baseline code and request only."
          : !aiReady()
            ? "No AI provider is configured, so a live page edit and after screenshot could not be captured. The affected screens below are mapped from the baseline and request only."
            : "The target element could not be located or changed on the live page.";
    const designSummary =
      capturedScreens === 0
        ? `Could not generate — ${couldNotGenerateReason}`
        : `${capturedScreens} screen${capturedScreens === 1 ? "" : "s"} · ${dsAffected ? "design system review" : "design system unchanged"}${
            missingScreens > 0 ? ` · ${missingScreens} could not generate` : ""
          }`;
    return {
      summary: designSummary,
      content: lines.join("\n"),
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        previewUrl: ctx.playground?.baselineUrl || ctx.design.previewUrl,
        playground: ctx.playground,
        baselineStates: ctx.affectedStates.map((state) => ({
          id: state.id ?? "",
          name: state.name,
          route: state.route,
          state: state.state,
          kind: state.kind,
          role: state.role ?? "",
          description: state.description ?? "",
        })),
        affectedStateIds: ctx.affectedStates.map((state) => state.id ?? "").filter(Boolean),
        proposedScreens: ctx.proposedScreens,
        proposedShots: ctx.designShots,
        proposedBeforeShots: ctx.designBeforeShots,
        couldNotGenerateReason,
        designSystem: {
          affected: dsAffected,
          components: dsAffected ? components : [],
          tokens: affectedTokens,
        },
      }),
    };
  }

  if (kind === "uml") {
    const requestText = `${ctx.title} ${ctx.description}`.toLowerCase();
    const copyOnlyChange = Boolean(
      extractCopyReplacement(ctx.description) || extractCopyReplacement(ctx.title)
    );
    const touchesDataModel =
      /\b(data model|database|schema|table|entity|erd|class model|field|column|relation|migration|prisma)\b/.test(
        requestText
      );
    const rawRequestText = `${ctx.title} ${ctx.description}`;
    const visualStyleChange =
      /\b(buttons?|padding|spacing|margin)\b/i.test(rawRequestText) &&
      /\b(round(?:ed|er)?|radius|larger|bigger|size|equal|same|balanced)\b/i.test(rawRequestText);
    const validationOnly = /\b(validation error|error message|clearer error|invalid email)\b/i.test(
      rawRequestText
    );
    const visualOnlyChange =
      copyOnlyChange ||
      Boolean(extractColorReplacement(rawRequestText)) ||
      visualStyleChange ||
      validationOnly;
    const umlKeywords = Array.from(
      new Set([
        ...ctx.scopeKeywords,
        ...extractKeywords(
          `${ctx.affectedFiles.map((file) => file.path).join(" ")} ${ctx.proposedScreens
            .map((screen) => `${screen.name} ${screen.route ?? ""}`)
            .join(" ")}`
        ),
      ])
    );
    const nonDataBaselines = ctx.baselineDiagrams.filter(
      (diagram) =>
        touchesDataModel ||
        !/data model|class model|\berd\b/i.test(`${diagram.label} ${diagram.source.slice(0, 240)}`)
    );
    let affected = nonDataBaselines
      .map((diagram) => ({
        diagram,
        score: scoreText(`${diagram.label} ${diagram.kind ?? ""} ${diagram.source}`, umlKeywords),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((item) => item.diagram);
    // Copy/visual-only changes still touch real runtime behaviour and screens;
    // never emit "0 affected diagrams" just because no data model changed.
    if (affected.length === 0) {
      const routeHints = Array.from(
        new Set(
          [
            ...ctx.proposedScreens.map((screen) => screen.route || ""),
            ...ctx.affectedStates.map((state) => state.route || ""),
          ].filter(Boolean)
        )
      );
      affected = nonDataBaselines
        .map((diagram) => {
          let score = 0;
          const haystack = `${diagram.label} ${diagram.source}`;
          for (const route of routeHints) {
            if (route === "/") continue;
            if (haystack.includes(route)) score += 6;
          }
          const labelText = `${diagram.label} ${diagram.kind ?? ""}`.toLowerCase();
          if (/sequence/.test(labelText)) score += 4;
          else if (/component/.test(labelText)) score += 3;
          else if (/use case|usecase/.test(labelText)) score += 2;
          else if (/api/.test(labelText)) score += 1;
          return { diagram, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 2)
        .map((item) => item.diagram);
    }
    const addsNewThing =
      /\b(add|new|create)\b/.test(requestText) &&
      /\b(page|feature|model|entity|table|database|api|section|flow|wishlist|wish list)\b/.test(requestText);
    if (addsNewThing && !copyOnlyChange) {
      const diagramRank = (diagram: { label: string; kind?: string }) => {
        const text = `${diagram.label} ${diagram.kind ?? ""}`.toLowerCase();
        if (/data model|class model|\berd\b/.test(text)) return 0;
        if (/component/.test(text)) return 1;
        if (/\bapi\b|endpoint|route/.test(text)) return 2;
        if (/context|architecture/.test(text)) return 3;
        if (/use case|usecase|sequence/.test(text)) return 4;
        return 5;
      };
      const dataModels = ctx.baselineDiagrams
        .filter((diagram) => /data model|class model|\berd\b/i.test(`${diagram.label} ${diagram.kind ?? ""}`))
        .sort((a, b) => diagramRank(a) - diagramRank(b));
      const pool =
        affected.length > 0
          ? [...dataModels, ...affected].filter(
              (diagram, index, arr) => arr.findIndex((item) => item.label === diagram.label) === index
            )
          : ctx.baselineDiagrams.filter((diagram) =>
              /data model|class model|\berd\b|component|\bapi\b|endpoint|context|use case|usecase/i.test(
                `${diagram.label} ${diagram.kind ?? ""}`
              )
            );
      affected = pool.sort((a, b) => diagramRank(a) - diagramRank(b)).slice(0, 2);
    }

    const usedAfter = new Set<string>();
    // Application UMLs must model the product's real code/runtime. Filter out
    // project-tooling diagrams (GitHub/Jira/CI/sprints) unless the request
    // itself is explicitly about those tools.
    const allowTooling = mentionsProjectTooling(rawRequestText);
    const candidateDiagrams = ctx.diagrams.filter((diagram) => {
      if (!diagramMeetsDefinition(diagram.kind, diagram.source, diagram.title, { allowTooling })) {
        return false;
      }
      return allowTooling || !mentionsProjectTooling(`${diagram.notes}`);
    });
    const rawPairs = affected.map((baseline) => {
      const key = `${baseline.label} ${baseline.source}`.toLowerCase();
      const kindScore = (diagram: { kind: string; title: string }) => {
        const text = `${diagram.kind} ${diagram.title}`.toLowerCase();
        if (/sequence|flow/.test(key)) return /sequence|flow/.test(text) ? 0 : 8;
        if (/use case|usecase/.test(key)) {
          return /usecase|use case|process|journey|capability|scope/.test(text) ? 0 : 8;
        }
        if (/component|context|architecture/.test(key)) {
          return /component|context|architecture|deployment/.test(text) ? 0 : 8;
        }
        return /state|workflow|data|class|erd/.test(text) ? 0 : 6;
      };
      const candidates = [...candidateDiagrams].sort((a, b) => {
        const usedA = usedAfter.has(`${a.kind}|${a.title}`) ? 3 : 0;
        const usedB = usedAfter.has(`${b.kind}|${b.title}`) ? 3 : 0;
        return (
          kindScore(a) + usedA - (kindScore(b) + usedB) ||
          scoreText(`${b.title} ${b.source}`, ctx.scopeKeywords) -
            scoreText(`${a.title} ${a.source}`, ctx.scopeKeywords)
        );
      });
      const after = candidates[0] ?? null;
      if (after) usedAfter.add(`${after.kind}|${after.title}`);
      return {
        label: baseline.label,
        kind: baseline.kind || "diagram",
        before: {
          kind: baseline.kind || "baseline",
          label: baseline.label,
          source: baseline.source,
          notes: "Baseline diagram from the last Sync.",
        },
        after: after
          ? {
              kind: after.kind || baseline.kind || "diagram",
              label: after.title || baseline.label,
              source: after.source,
              notes: after.notes || "Updated for this request.",
            }
          : null,
      };
    });
    const pairs = rawPairs.filter(
      (pair) =>
        Boolean(pair.after?.source?.trim()) &&
        pair.after!.source.trim() !== pair.before.source.trim()
    );
    if (affected.length > 0 && pairs.length === 0) {
      return couldNotGenerate(
        "UMLs",
        "Updated diagrams could not be generated for the affected baseline diagrams."
      );
    }

    const content = [
      `# UML changes - ${ctx.title}`,
      "",
      "## Affected diagrams - before vs after",
      "",
      ...pairs.flatMap((pair) => [`### ${pair.label}`, "", "**Before**", "", "```mermaid", pair.before.source, "```", "", "**After**", "", "```mermaid", pair.after?.source ?? "", "```", ""]),
      "",
    ].join("\n");
    return {
      summary: `${pairs.length} affected diagram${pairs.length === 1 ? "" : "s"} - before vs after`,
      content,
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        pairs,
      }),
    };
  }

  if (kind === "stories") {
    if (ctx.stories.length === 0) {
      return couldNotGenerate(
        "User stories",
        "User stories could not be generated for this request."
      );
    }
    const stories = ctx.stories;
    const concreteFiles = ctx.affectedFiles.map((file) => file.path).filter(Boolean);
    const storyFilesFor = (story: { files: string[] }) =>
      concreteFiles.length > 0 ? concreteFiles : story.files;
    const content = [
      `# User stories - ${ctx.title}`,
      "",
      ...stories.flatMap((story) => {
        const rules = story.qaRules
          .filter((rule) => rule && (rule.criterion || rule.given || rule.when || rule.then))
          .map((rule) => uxRuleFor(rule.criterion || story.acceptance[0] || story.title, rule));
        const scenarios =
          rules.length > 0
            ? rules.slice(0, 4).map((rule, index) => ({
                title: rule.criterion || `UX scenario ${index + 1}`,
                given: rule.given,
                when: rule.when,
                then: rule.then,
              }))
            : story.acceptance.map((criterion) => {
                const rule = uxRuleFor(criterion);
                return { title: rule.criterion, given: rule.given, when: rule.when, then: rule.then };
              });
        return [
          `## ${story.key} - ${story.title}`,
          "",
          `**As a** ${story.asA || "user"}, **I want** ${story.iWant || story.title}, **so that** ${story.soThat || "the outcome is achieved"}.`,
          "",
          ...(scenarios.length
            ? scenarios.flatMap((scenario) => [
                `**${scenario.title}**`,
                `Given ${scenario.given}`,
                `When ${scenario.when}`,
                `Then ${scenario.then}`,
                "",
              ])
            : []),
          ...(storyFilesFor(story).length
            ? [`**Files:** ${storyFilesFor(story).map((f) => `\`${f}\``).join(", ")}`, ""]
            : []),
          ...(story.testing ? [`**Testing:** ${story.testing}`, ""] : []),
        ];
      }),
    ].join("\n");
    return {
      summary: `${stories.length} stor${stories.length === 1 ? "y" : "ies"} for this request`,
      content,
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        stories: stories.map((story) => ({
          key: story.key,
          title: story.title,
          asA: story.asA,
          iWant: story.iWant,
          soThat: story.soThat,
          acceptance: story.acceptance,
          size: story.size,
          files: storyFilesFor(story),
        })),
      }),
    };
  }

  if (kind === "tests") {
    if (ctx.stories.length === 0) {
      return couldNotGenerate(
        "Tests",
        "Tests could not be generated because no user stories are available."
      );
    }
    const scenarios: Array<{
      storyKey: string;
      name: string;
      given: string;
      when: string;
      then: string;
    }> = [];
    for (const story of ctx.stories) {
      const indexedRules = story.qaRules
        .map((rule, i) => ({ rule, i }))
        .filter(({ rule }) => rule && (rule.criterion || rule.given || rule.when || rule.then));
      for (const { rule, i } of indexedRules) {
        const ux = uxRuleFor(rule.criterion || story.acceptance[0] || story.title, rule);
        scenarios.push({
          storyKey: story.key,
          name: ux.criterion || `${story.title} check ${i + 1}`,
          given: ux.given,
          when: ux.when,
          then: ux.then,
        });
      }
      if (indexedRules.length === 0) {
        for (const ac of story.acceptance.slice(0, 3)) {
          const ux = uxRuleFor(ac);
          scenarios.push({
            storyKey: story.key,
            name: truncate(ux.criterion, 120),
            given: ux.given,
            when: ux.when,
            then: ux.then,
          });
        }
      }
    }
    if (scenarios.length === 0) {
      return couldNotGenerate(
        "Tests",
        "Test scenarios could not be generated from the available user stories."
      );
    }
    const regression = [
      ...ctx.affectedStates.slice(0, 5).map(
        (state) => `Screen \`${state.route}\` (${state.name}) still renders and its existing states work.`
      ),
      ...ctx.proposedScreens.slice(0, 5).map(
        (screen) => `Proposed screen "${screen.name}"${screen.route ? ` (\`${screen.route}\`)` : ""}: ${screen.states.join(", ")}.`
      ),
    ];
    const playwright = ctx.stories
      .map((story) => story.playwright.trim())
      .filter(Boolean)
      .slice(0, 6);
    const uxScenarios = scenarios.slice(0, 14);
    const content = [
      `# Tests — ${ctx.title}`,
      "",
      "UX-first Playwright checks: drive every scenario in a real browser by clicking, typing, uploading and confirming what the customer sees — not just by reading the DOM.",
      "",
      "## UX Playwright scenarios",
      "",
      ...uxScenarios.flatMap((scenario) => [
        `### ${scenario.storyKey} · ${scenario.name}`,
        `Given ${scenario.given}`,
        `When ${scenario.when}`,
        `Then ${scenario.then}`,
        "",
      ]),
      "## Regression checks",
      "",
      ...(regression.length ? regression.map((r) => `- ${r}`) : ["- No matched baseline screens or files; re-check after Sync."]),
      "",
    ].join("\n");
    return {
      summary: `${uxScenarios.length} UX Playwright scenario${uxScenarios.length === 1 ? "" : "s"} · ${regression.length} regression check${regression.length === 1 ? "" : "s"}`,
      content,
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        scenarios: uxScenarios,
        regression,
        playwright,
      }),
    };
  }

  if (kind === "release") {
    if (
      ctx.acceptanceCriteria.length === 0 &&
      ctx.stories.length === 0 &&
      ctx.affectedFiles.length === 0 &&
      ctx.proposedScreens.length === 0
    ) {
      return couldNotGenerate(
        "Release notes",
        "Release notes could not be generated because there are no accepted changes to summarise."
      );
    }
    const highlights = ctx.acceptanceCriteria.length
      ? ctx.acceptanceCriteria
      : ctx.stories.map((story) => story.title);
    const requestText = `${ctx.title} ${ctx.description}`;
    const removal = /\b(remove|removed|removing|removal|delete|deleting|don'?t want|do not want|hide|no longer|get rid|disable)\b/i.test(requestText);
    const copyChange =
      extractCopyReplacement(ctx.description) || extractCopyReplacement(ctx.title);
    const requestSummary = copyChange
      ? `The copy is updated to: "${truncate(copyChange.to, 260)}"`
      : ctx.description.trim().toLowerCase() !== ctx.title.trim().toLowerCase()
        ? truncate(ctx.description, 320)
        : ctx.title;
    const screenList = ctx.proposedScreens.map(
      (screen) => `**${screen.name}**${screen.route ? ` (\`${screen.route}\`)` : ""}`
    );
    const affectedFiles = ctx.affectedFiles.map((file) => `\`${file.path}\` (${file.action})`);
    const changeType = /\b(bug|defect|fix|broken|error)\b/i.test(requestText)
      ? "Defect fix"
      : removal
        ? "Change to an existing flow (option removed)"
        : "Feature update";
    const whatToDo = removal
      ? "Continue using the standard flow. The removed option is no longer shown; the related account or feature remains available through the normal route."
      : "Use the updated flow described above; everything else works as before.";
    const scenariosCount = ctx.stories.reduce(
      (total, story) => total + (story.qaRules.length || story.acceptance.length),
      0
    );
    const releaseImages: Array<{ label: string; caption: string; src: string }> = [];
    for (const screen of ctx.proposedScreens) {
      const baseState = ctx.design.states.find(
        (state) =>
          (screen.baselineId && state.id === screen.baselineId) ||
          (Boolean(screen.route) && state.route === screen.route)
      );
      if (baseState?.screenshot) {
        releaseImages.push({
          label: `Before - ${screen.name}${screen.route ? ` (${screen.route})` : ""}`,
          caption: "Baseline screen",
          src: baseState.screenshot,
        });
      }
      const afterShot = ctx.designShots[screen.route] || ctx.designShots[screen.name];
      if (afterShot) {
        releaseImages.push({
          label: `After - ${screen.name}${screen.route ? ` (${screen.route})` : ""}`,
          caption: "Proposed change",
          src: afterShot,
        });
      }
    }
    const sentence = (value: string): string => {
      const clean = value.replace(/\s+/g, " ").trim();
      if (!clean) return "";
      return `${clean.charAt(0).toUpperCase()}${clean.slice(1)}${/[.!?]$/.test(clean) ? "" : "."}`;
    };
    const articleSentence = (value: string): string => {
      const cleaned = value
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[A-Z]{2,}-\d+\s*[\u2013\u2014-]\s*/, "")
        .replace(/\.\s+Verified by\s+/i, ". It will be verified by ");
      return sentence(cleaned);
    };
    const naturalList = (items: string[]): string => {
      if (items.length === 0) return "";
      if (items.length === 1) return items[0];
      if (items.length === 2) return `${items[0]} and ${items[1]}`;
      return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
    };
    const screenNames = ctx.proposedScreens.map(
      (screen) => `${screen.name}${screen.route ? ` (${screen.route})` : ""}`
    );
    const primaryScreens = screenNames.slice(0, 4);
    const articleLead = copyChange
      ? `The product now uses the wording "${copyChange.to}" in place of "${copyChange.from}". The change keeps the same action and placement, so it reads as a natural refresh rather than a new flow.`
      : removal
        ? `This release simplifies an existing flow by removing an option from ${primaryScreens[0] || "the product experience"}. The rest of the journey stays familiar, with fewer choices competing for attention.`
        : `This release brings a focused update to ${primaryScreens[0] || "the product"}: ${articleSentence(highlights[0] || ctx.title)}`;
    const changedParagraphs = (highlights.length ? highlights : [ctx.title])
      .slice(0, 4)
      .map((item) => articleSentence(item));
    const whereParagraph = primaryScreens.length
      ? `You will see the update on ${naturalList(primaryScreens)}${
          screenNames.length > primaryScreens.length
            ? `, along with ${screenNames.length - primaryScreens.length} other screen${
                screenNames.length - primaryScreens.length === 1 ? "" : "s"
              } where the same action appears`
            : ""
        }. Everything else on those screens keeps its existing layout and behaviour.`
      : "The update applies within the existing product experience; no new screens were added.";
    const impactParagraph = `${whatToDo} ${
      removal
        ? "Any saved links or bookmarks to the removed option should redirect to the standard flow, and old help articles or docs that mention it should be updated."
        : copyChange
          ? "Visitors do not need to do anything differently: the action stays in the same place and simply uses the new wording."
          : "No action is required for existing users, and existing data and permissions continue to work as before."
    }`;
    const behindParagraph = `${sentence(changeType)} delivered across ${affectedFiles.length || "the relevant"} file${
      affectedFiles.length === 1 ? "" : "s"
    } and ${ctx.stories.length || "the related"} user stor${ctx.stories.length === 1 ? "y" : "ies"}. The test plan covers ${scenariosCount} acceptance scenario${
      scenariosCount === 1 ? "" : "s"
    } plus regression checks; before release the team should run those checks and ${
      removal
        ? "confirm that old references to the removed option no longer send people to a broken flow."
        : "watch the affected screens after release to confirm they behave as expected."
    }`;
    const content = [
      articleLead,
      "",
      "## What changed",
      "",
      ...changedParagraphs.flatMap((paragraph) => [paragraph, ""]),
      "## Where you will find it",
      "",
      whereParagraph,
      "",
      "## What it means for you",
      "",
      impactParagraph,
      "",
      "## Behind the scenes",
      "",
      behindParagraph,
      "",
    ].join("\n");
    return {
      summary: `Release article - pending release`,
      content,
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        title: ctx.title,
        notes: highlights.slice(0, 10),
        screens: ctx.proposedScreens.map((screen) => screen.name),
        files: ctx.affectedFiles.slice(0, 10).map((file) => file.path),
        images: releaseImages,
      }),
    };
  }

  // bugs
  if (
    ctx.affectedFiles.length === 0 &&
    ctx.proposedScreens.length === 0 &&
    ctx.acceptanceCriteria.length === 0 &&
    ctx.baselineBugs.length === 0 &&
    !ctx.design.previewUrl
  ) {
    return couldNotGenerate(
      "Bugs and risks",
      "Bugs and risks could not be generated because there is no baseline or change data to analyse."
    );
  }
  const risks: Array<{ title: string; severity: string; detail: string; source: string }> = [];
  const bugRequestText = `${ctx.title} ${ctx.description}`;
  const removalRequest = /\b(remove|removed|removing|removal|delete|deleting|don'?t want|do not want|hide|no longer|get rid|disable|not shown|isn'?t shown|should not show|shouldn'?t show)\b/i.test(
    bugRequestText
  );
  const copyOnlyRequest = Boolean(
    extractCopyReplacement(ctx.description) || extractCopyReplacement(ctx.title)
  );
  const simpleVisualRequest =
    removalRequest ||
    copyOnlyRequest ||
    /\b(colour|color|#[0-9a-f]{3,8})\b/i.test(bugRequestText) ||
    /\b(buttons?|padding|spacing|margin)\b/i.test(bugRequestText) ||
    /\b(link|links|header|nav|navigation|menu)\b/i.test(bugRequestText) ||
    /\b(validation error|error message|clearer error|invalid email)\b/i.test(bugRequestText);
  const titleRule = uxRuleFor(ctx.title);
  if (!simpleVisualRequest) {
    for (const screen of ctx.proposedScreens.slice(0, 2)) {
      if (/[\[\]:]/.test(screen.route || "") || /[\[\]:]/.test(screen.name || "")) continue;
      const route = screen.route || "";
      const sharedCount = ctx.affectedFiles.filter(
        (file) => /shared|upload|component/i.test(file.path) || file.action === "new"
      ).length;
      const severity = sharedCount > 0 || ctx.affectedFiles.length > 2 ? "medium" : "low";
      const clickAction = titleRule.when
        .replace(/^I open \/[^\s,]*[,\s]*(?:and\s+)?/i, "")
        .replace(/^I\s+/i, "");
      risks.push({
        title: `Client click-through: ${screen.name}${route ? ` (${route})` : ""}`,
        severity,
        detail: route
          ? `As a ${/finance|invoice|vat/i.test(bugRequestText) ? "finance team member" : "user"} in a real browser, open ${route} and ${clickAction}. Confirm: ${titleRule.then}. Click through the affected controls and check there is no visual shift, broken link, dead end, console error or layout jump.`
          : `In a real browser, open the screen affected by "${ctx.title}" and ${clickAction}. Confirm: ${titleRule.then}. Check there is no visual shift, broken link, dead end, console error or layout jump. The exact route was not resolved from the baseline — verify it before testing.`,
        source: "ux",
      });
    }
    const platformText = `${ctx.title} ${ctx.description} ${ctx.affectedFiles.map((f) => f.path).join(" ")}`;
    if (/\b(upload|file|image|screenshot)\b/i.test(platformText) && /\b(component|new|shared|refactor|same|align|match)\b/i.test(platformText)) {
      risks.push({
        title: "File picker, preview and validation parity in the browser",
        severity: "medium",
        detail: "Click the upload area and try a valid image, an unsupported file type, an oversized file, four images, removing one preview and replacing one. Confirm the same accepted types, limits, previews and error messages appear on every screen using the shared uploader.",
        source: "ux-platform",
      });
    }
    const sensitiveFile = ctx.affectedFiles
      .map((file) => file.path)
      .find((path) =>
        /(^|\/)(auth|payments?|paystack|billing|checkout|orders?|prisma|db)(\/|\.|$)/i.test(path) ||
        /\/(login|signup|register|checkout|billing|payments?)\//i.test(path)
      );
    const apiFiles = ctx.affectedFiles
      .map((file) => file.path)
      .filter((path) => /\/api\//i.test(path));
    if (sensitiveFile) {
      risks.push({
        title: `Account, payment or data flow: ${sensitiveFile}`,
        severity: "high",
        detail: `Exercise the change end to end across ${sensitiveFile} and confirm the customer sees no permission error, failed request, duplicate submission or another account's data, and that state is saved correctly.`,
        source: "platform",
      });
    } else if (apiFiles.length > 0) {
      risks.push({
        title: `API contract and authorisation: ${apiFiles.slice(0, 2).join(", ")}`,
        severity: "medium",
        detail: `Call ${apiFiles[0]} as an authorised user and as a signed-out or other-workspace user. Confirm the response shape and status codes match the UI's expectations, invalid input is rejected clearly, and only rows/data belonging to the caller's workspace are returned.`,
        source: "platform",
      });
    }
  }
  const relatedBaselineBugs = simpleVisualRequest
    ? []
    : ctx.baselineBugs.filter(
        (bug) => scoreText(`${bug.title} ${bug.detail}`, ctx.keywords) > 0
      );
  for (const bug of relatedBaselineBugs.slice(0, 2)) {
    risks.push({
      title: `Known baseline issue: ${bug.title}`,
      severity: (bug.severity || "medium").toLowerCase(),
      detail: `${bug.detail} Open the affected page in the browser as a customer, follow the click path around "${ctx.title}" and confirm this baseline issue does not interfere with the change.`,
      source: `baseline-${bug.source || "scan"}`,
    });
  }
  const severityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const deduped = Array.from(
    new Map(risks.map((risk) => [`${risk.title}|${risk.detail}`, risk])).values()
  ).sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));
  const shownRisks = simpleVisualRequest ? [] : deduped.slice(0, 3);
  const content = shownRisks.length
    ? shownRisks
        .flatMap((risk) => [
          `**${risk.title}**`,
          "",
          `- Severity: ${risk.severity}`,
          `- Source: ${risk.source}`,
          "",
          risk.detail,
          "",
        ])
        .join("\n")
    : "No remaining bugs or risks - handled in the code change solution.";
  const highestRisk = shownRisks[0]?.severity?.toLowerCase() || "";
  return {
    summary: shownRisks.length
      ? `${shownRisks.length} risk${shownRisks.length === 1 ? "" : "s"} remaining · ${highestRisk} risk`
      : "No remaining risks",
    content,
    dataJson: JSON.stringify({
      baseSha: ctx.baseSha,
      bugs: shownRisks,
      baselineRelated: relatedBaselineBugs,
    }),
  };
}

const ROUTE_STOP_WORDS = new Set([
  "the", "and", "page", "heading", "change", "from", "to", "text", "label",
  "button", "link", "color", "colour", "style", "make", "remove", "add",
  "update", "this", "that", "with", "for", "site", "whole", "across", "look",
  "like", "one", "here", "all", "fields", "field", "input", "dropdown",
  "screenshot", "screenshots", "title", "copy", "hero", "section", "should",
  "want", "need", "please", "would", "could", "into", "onto", "your", "our",
]);

function routeFromAppPagePath(path: string): string {
  const match = path.replace(/\\/g, "/").match(/^(?:src\/)?app\/(.+)\/page\.tsx?$/i);
  if (!match) return "";
  return `/${match[1]
    .split("/")
    .filter((part) => !/^\(.+\)$/.test(part))
    .join("/")}`.replace(/\/+/g, "/");
}

const SCREEN_MATCH_STOP = new Set([
  "change", "changes", "label", "text", "button", "buttons", "page", "heading",
  "title", "copy", "add", "remove", "update", "make", "small", "helper", "note",
  "under", "next", "beside", "near", "workspace", "users", "user", "texts",
]);

/**
 * Match a request to an existing captured screen by its visible name or route
 * (e.g. "Calls page" -> Calls screen at /app/sessions). This bridges the gap
 * between a business screen name and its actual App Router path.
 */
function resolveScreenTarget(
  text: string,
  designStates: Array<{ name: string; route: string; kind?: string }>,
  baselinePaths: string[]
): { route: string; filePath: string; name: string } | null {
  const words = Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 4 && !SCREEN_MATCH_STOP.has(word))
        .map((word) => word.replace(/s$/, ""))
    )
  );
  if (words.length === 0) return null;
  let best: { route: string; score: number; name: string } | null = null;
  for (const state of designStates) {
    if (state.kind !== "page" && state.kind !== "role") continue;
    if (!state.route || state.route === "/" || state.route.includes("[") || state.route.includes(":")) continue;
    const nameTokens = state.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((token) => token.replace(/s$/, ""));
    const routeTokens = state.route
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((token) => token.replace(/s$/, ""));
    let score = 0;
    for (const word of words) {
      if (nameTokens.includes(word)) score += 5;
      if (routeTokens.includes(word)) score += 4;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { route: state.route, score, name: state.name };
    }
  }
  if (!best) return null;
  const filePath =
    baselinePaths.find((path) => routeFromAppPagePath(path) === best!.route) ?? "";
  return { route: best.route, filePath, name: best.name };
}

function resolveRequestRoutes(
  text: string,
  baselinePaths: string[],
  designStates: Array<{ route: string; kind?: string; name?: string }>
): { hintRoute: string; referenceRoute: string } {
  const urls = Array.from(text.matchAll(/https?:\/\/[^\s)]+/gi)).map((m) => m[0]);
  let referenceRoute = "";
  if (urls.length > 0) {
    try {
      const path = new URL(urls[0]).pathname || "/";
      const known = new Set(
        baselinePaths.map(routeFromAppPagePath).filter(Boolean).concat(designStates.map((s) => s.route))
      );
      if (known.has(path)) referenceRoute = path;
    } catch {
      referenceRoute = "";
    }
  }
  const withoutUrls = text.replace(/https?:\/\/[^\s)]+/gi, " ");
  const lower = withoutUrls
    .toLowerCase()
    .replace(/\bsign[\s-]?up\b/g, "signup")
    .replace(/\bsign[\s-]?in\b/g, "login")
    .replace(/\blog[\s-]?in\b/g, "login");
  const tokens = Array.from(new Set((lower.match(/[a-z0-9]+/g) ?? []).filter(
    (word) => word.length >= 3 && !ROUTE_STOP_WORDS.has(word)
  )));
  const firstPageRoute =
    designStates.find((state) => state.kind === "page" || state.kind === "auth")?.route || "/";
  if (tokens.some((token) => ["home", "homepage", "landing"].includes(token))) {
    return { hintRoute: firstPageRoute, referenceRoute };
  }
  const candidates = new Map<string, Set<string>>();
  for (const path of baselinePaths) {
    const route = routeFromAppPagePath(path);
    if (!route) continue;
    const words = new Set(
      route
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
        .flatMap((part) => [part, part.replace(/s$/, "")])
    );
    candidates.set(route, words);
  }
  for (const state of designStates) {
    if (!state.route || state.route === "/") continue;
    if (!candidates.has(state.route)) {
      candidates.set(
        state.route,
        new Set(state.route.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
      );
    }
  }
  if (!referenceRoute) {
    const refMatch =
      withoutUrls.match(
        /\bas\s+(?:the\s+)?(?:one\s+)?(?:in|on|at|from)?\s*["“”']([^"“”'\n]{2,80})["“”']/i
      ) ||
      withoutUrls.match(
        /\b(?:same|like|match(?:ing)?|consistent)\b[\s\S]{0,60}?\b(?:as|to|with)\s+(?:the\s+)?(?:one\s+)?(?:in|on|at|from)?\s*([a-z0-9][a-z0-9\s-]{2,50})/i
      );
    const refText = refMatch?.[1]?.trim() ?? "";
    if (refText) {
      const refTokens = Array.from(
        new Set(
          (refText.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
            (word) => word.length >= 3 && !ROUTE_STOP_WORDS.has(word)
          )
        )
      );
      let bestRef = "";
      let bestRefScore = 0;
      for (const [route, words] of candidates) {
        let score = 0;
        for (const token of refTokens) {
          if (words.has(token) || words.has(token.replace(/s$/, ""))) score += 2;
        }
        if (score > bestRefScore) {
          bestRefScore = score;
          bestRef = route;
        }
      }
      if (bestRef && bestRef !== firstPageRoute) referenceRoute = bestRef;
    }
  }
  let bestRoute = "";
  let bestScore = 0;
  for (const [route, words] of candidates) {
    let score = 0;
    for (const token of tokens) {
      const singular = token.replace(/s$/, "");
      if (words.has(token) || words.has(singular)) score += 2;
      else if (token.length >= 4 && Array.from(words).some((w) => w.length >= 4 && (w.includes(token) || token.includes(w)))) {
        score += 1;
      }
    }
    if (route === referenceRoute) score -= 1;
    if (score > bestScore) {
      bestScore = score;
      bestRoute = route;
    }
  }
  return { hintRoute: bestScore > 0 ? bestRoute : "", referenceRoute };
}

async function buildBundleContext(
  companyId: string,
  requestId: string,
  options?: {
    allowCodeWithoutStories?: boolean;
    includeDesignShots?: boolean;
    includeCodeProposal?: boolean;
  }
): Promise<BundleContext> {
  const request = await db.request.findFirst({
    where: { id: requestId, companyId },
    include: {
      brd: true,
      plan: true,
      stories: { orderBy: { sortOrder: "asc" } },
      diagrams: { orderBy: { kind: "asc" } },
      designProposals: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!request) throw new Error("Request not found.");
  const existingCodeChange =
    options?.includeCodeProposal === false
      ? await db.featureChange.findUnique({
          where: { requestId_kind: { requestId, kind: "code" } },
          select: { dataJson: true },
        })
      : null;

  const outputs = await db.workspaceOutput.findMany({
    where: { companyId, kind: { in: ["code", "design", "uml", "tests", "release", "bugs", "stories"] } },
  });
  const byKind = new Map(outputs.map((o) => [o.kind, o]));
  const codeOutput = byKind.get("code");
  const designOutput = byKind.get("design");
  const codeData = parseJson<{ paths?: unknown; repo?: unknown }>(codeOutput?.dataJson, {});
  const baselinePaths = asStringArray(codeData.paths);
  const design = parseBaselineDesign(designOutput?.dataJson);
  // Older design snapshots captured before demo roles were frozen into the
  // snapshot: fall back to the workspace's configured demo accounts once.
  if (design.demoRoles.length === 0) {
    const previewCompany = await db.company.findUnique({
      where: { id: companyId },
      select: { previewRolesCipher: true },
    });
    if (previewCompany?.previewRolesCipher) {
      try {
        const parsed = JSON.parse(decryptSecret(previewCompany.previewRolesCipher) || "[]") as unknown;
        if (Array.isArray(parsed)) {
          design.demoRoles = parsed
            .filter(
              (row): row is { role: string; email: string; password?: string } =>
                Boolean(row) &&
                typeof (row as { role?: unknown }).role === "string" &&
                typeof (row as { email?: unknown }).email === "string"
            )
            .map((row) => ({ role: row.role, email: row.email, password: row.password ?? "" }));
        }
      } catch {
        // ignore malformed preview roles
      }
    }
  }
  const baseSha = codeOutput?.sourceSha || design.sha || designOutput?.sourceSha || "";
  const repo =
    typeof codeData.repo === "string" && codeData.repo
      ? codeData.repo
      : request.repoFullName || "";
  const baselineEnvRow = await db.previewEnvironment
    .findFirst({
      where: { companyId, kind: "baseline", status: "ready", repoFullName: repo || undefined },
      orderBy: { createdAt: "desc" },
    })
    .catch(() => null);
  const baselinePreviewUrl = baselineEnvRow?.url || design.previewUrl;
  const screenTarget = resolveScreenTarget(
    `${request.title} ${request.description}`,
    design.states,
    baselinePaths
  );
  const baselineDesignNotes: string[] = [];
  for (const output of outputs) {
    if (output.kind === "code" || output.kind === "design") continue;
    if (baseSha && output.sourceSha && output.sourceSha !== baseSha) {
      baselineDesignNotes.push(
        `Baseline ${output.kind} is from commit ${output.sourceSha.slice(0, 7)}, not ${baseSha.slice(0, 7)} — re-sync before relying on it.`
      );
    }
  }
  if (designOutput?.sourceSha && codeOutput?.sourceSha && designOutput.sourceSha !== codeOutput.sourceSha) {
    baselineDesignNotes.push(
      `Design snapshot is from ${designOutput.sourceSha.slice(0, 7)} while code is ${codeOutput.sourceSha.slice(0, 7)} — re-sync design.`
    );
  }

  const acceptanceCriteria = parseJson<string[]>(request.brd?.acceptanceCriteria, []);
  const narrative = request.brd?.narrative ?? "";
  const gherkin = request.brd?.gherkin ?? "";
  const keywordSource = [
    request.title,
    request.description,
    narrative,
    gherkin,
    ...acceptanceCriteria,
    ...request.stories.map((story) => `${story.title} ${story.iWant} ${story.acceptance}`),
  ].join(" ");
  const baseKeywords = extractKeywords(keywordSource);
  const scopeSource = `${request.title} ${request.description}`;
  const scopeLower = scopeSource.toLowerCase();
  const scopeBase = extractKeywords(scopeSource);
  const aliases: string[] = [];
  if (/\bsign[\s-]*in\b|\bsignin\b|\blogin\b|\bauth\b/.test(scopeLower)) {
    aliases.push("login", "auth", "signin");
  }
  if (/\bdemo\b/.test(scopeLower)) aliases.push("demo", "seed");
  if (/\bowner\b/.test(scopeLower)) aliases.push("owner", "role", "admin");
  const keywords = Array.from(new Set([...baseKeywords, ...aliases]));
  const fileKeywords = Array.from(new Set([...scopeBase, ...aliases]));
  const screenKeywords = Array.from(
    new Set([
      ...scopeBase,
      ...aliases.filter((alias) => ["login", "auth", "signin", "demo"].includes(alias)),
    ])
  );

  const planSteps = parseJson<string[]>(request.plan?.steps, []);
  const planFiles = parseJson<string[]>(request.plan?.files, []);
  const changeCopy = truncate(
    request.description.trim() || request.title,
    200
  );

  const fileMap = new Map<string, BundleContext["affectedFiles"][number]>();
  const pathSet = new Set(baselinePaths);
  // Planners sometimes return prose descriptions instead of file paths; only
  // accept entries that actually look like repository paths.
  const looksLikePath = (value: string) =>
    !/\s/.test(value) && (value.includes("/") || /\.[a-z0-9]{1,6}$/i.test(value));
  let planFilePathCount = 0;
  for (const raw of planFiles) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const path = raw.trim().replace(/^\.\//, "").replace(/^\/+/, "");
    if (!looksLikePath(path) || path.length > 180) continue;
    planFilePathCount++;
    fileMap.set(path, {
      path,
      action: pathSet.has(path) ? "update" : "new",
      change: truncate(
        planSteps.find((step) => scoreText(`${step} ${path}`, fileKeywords) > 0) ||
          changeCopy,
        220
      ),
    });
  }
  const allMatchedPaths = baselinePaths
    .filter((path) => !/\.(md|txt|png|jpe?g|gif|webp|svg|mp4|mov|webm|pdf|zip|ico|woff2?|ttf)$/i.test(path))
    .map((path) => ({ path, score: scoreText(path, fileKeywords) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  const topPathScore = allMatchedPaths[0]?.score ?? 0;
  const matchedPaths =
    planFilePathCount > 0
      ? []
      : allMatchedPaths
          .filter((item) => item.score >= Math.max(1, Math.ceil(topPathScore * 0.6)))
          .slice(0, 10);
  for (const item of matchedPaths) {
    if (fileMap.has(item.path)) continue;
    fileMap.set(item.path, {
      path: item.path,
      action: "update",
      change: changeCopy,
    });
  }
  const affectedFiles = Array.from(fileMap.values()).slice(0, 14);

  // Read the strongest candidate files from the pinned baseline commit and
  // turn the request into real before/after hunks (not just file names).
  const removalIntent = /\b(remove|removed|removing|removal|delete|deleting|don'?t want|do not want|hide|no longer|get rid|disable|not shown|isn'?t shown|should not show|shouldn'?t show)\b/i.test(
    scopeSource
  );
  const multiActionText =
    /\b(and|then|also)\b/i.test(scopeSource) &&
    /\b(make|change|set|style|colour|color|add|insert|update|round|rounded|resize)\b/i.test(
      scopeSource
    );
  const removalPhrase =
    [request.description, request.title]
      .map((text) => {
        const match = text.match(
          /\b(?:remove|removed|removing|delete|deleted|deleting|hide|disable|get rid of|take out|take off)\b[\s,:;-]*(?:this|that|the|my)?[\s,:;-]*([\s\S]+)$/i
        );
        return match?.[1]?.trim() ?? "";
      })
      .find((value) => value.length >= 3) ?? "";
  const removalStopWords = new Set([
    "remove", "removed", "removing", "removal", "delete", "deleted", "deleting",
    "hide", "disable", "want", "dont", "don't", "from", "this", "that", "these",
    "those", "the", "and", "for", "with", "site", "page", "pages", "screen",
    "screens", "button", "buttons", "link", "links", "option", "options",
    "navigation", "header", "footer", "menu", "show", "shown", "quick", "sign",
    "signin", "login", "logout", "auth", "screenshot", "screenshots", "find",
    "item", "items",
    "you", "your", "we", "our", "us", "a", "an", "to", "of", "in", "on", "is",
    "are", "be", "as", "by", "it", "its", "at", "if", "or", "can", "will",
    "could", "would", "should", "about", "into", "onto", "what", "we're", "were",
    "have", "has", "had", "one", "next", "something", "someone", "love", "send",
  ]);
  const removalTargetTerms = Array.from(
    new Set(
      (removalPhrase.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter(
        (word) => word.length >= 3 && !removalStopWords.has(word)
      )
    )
  );
  const colorReplacement = extractColorReplacement(`${request.title} ${request.description}`);
  const copyReplacement = colorReplacement
    ? null
    : extractCopyReplacement(request.description) || extractCopyReplacement(request.title);
  const designCopyFallback = copyReplacement
    ? null
    : deriveDesignCopyReplacement(`${request.title} ${request.description}`);
  const captureCopyReplacement = copyReplacement ?? designCopyFallback;
  const addFieldMatch = `${request.title} ${request.description}`.match(
    /\badd\s+(?:a\s+)?(?:required\s+)?([a-z][a-z0-9 ]{1,30}?)\s+field\b/i
  );
  const addField = addFieldMatch ? addFieldMatch[1].trim() : "";
  const scopeText = `${request.title} ${request.description}`.toLowerCase();
  const equalPaddingFix =
    /\b(padding|spacing|margin)\b/.test(scopeText) &&
    /\b(equal|same|symmetr\w*|top and bottom|bottom and top|balanced)\b/.test(scopeText);
  const buttonStyleIntent =
    !equalPaddingFix &&
    /\bbuttons?\b/.test(scopeText) &&
    /\b(round(?:ed|er)?|radius|larger|bigger|size)\b/.test(scopeText);
  const styleFix = equalPaddingFix
    ? {
        kind: "padding" as const,
        property: "padding",
        rounded: false,
        larger: false,
        terms: scopeBase.filter(
          (word) =>
            !["padding", "equal", "same", "bottom", "spacing", "margin", "balanced"].includes(
              word
            )
        ),
      }
    : buttonStyleIntent
      ? {
          kind: "buttons" as const,
          property: "button",
          rounded: /round|radius/.test(scopeText),
          larger: /larger|bigger|size/.test(scopeText),
          terms: ["button", "btn"],
        }
      : null;
  const navLinkMatch = `${request.title} ${request.description}`.match(
    /\badd\s+(?:a\s+)?([a-z][a-z0-9 ]{1,24}?)\s+link\b/i
  );
  const navAdd =
    navLinkMatch && /\b(header|nav|navigation|menu)\b/i.test(scopeText)
      ? {
          label: navLinkMatch[1]
            .trim()
            .replace(/\b\w/g, (char) => char.toUpperCase()),
          href: `/${navLinkMatch[1]
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")}`,
        }
      : null;
  const validationFix =
    /\b(validation error|error message|clearer error|invalid email)\b/i.test(scopeText)
      ? {
          message: "Please enter a valid email address (for example name@example.com).",
        }
      : null;
  const searchBoxMatch = scopeText.match(/\badd\s+(?:a\s+)?search\s+(?:box|bar|field|input)\b/i);
  const searchPageTerm = scopeText.match(/\bon\s+the\s+([a-z0-9][a-z0-9 -]{1,24}?)\s+page\b/i)?.[1]?.trim() ?? "";
  const searchTargetTerm =
    scopeText.match(
      /\bto\s+search\s+([a-z0-9]+(?:\s+(?!(?:on|in|for|from|with|to|by|and|or|the|a|an)\b)[a-z0-9]+){0,2})/i
    )?.[1]?.trim() ?? "";
  const searchAdd = searchBoxMatch
    ? {
        placeholder: searchTargetTerm
          ? `Search ${searchTargetTerm.replace(/\b\w/g, (char) => char.toLowerCase())}`
          : "Search",
        pageTerm: searchPageTerm.toLowerCase(),
      }
    : null;
  let removalNotFound = false;
  let copyReplacementNotFound = false;
  let alreadyPresent = false;
  let alreadyPresentReason = "";
  const allNewPageIntent =
    /\bnew\s+(?:[\w-]+\s+){0,3}(?:page|screen|dashboard)\b/i.test(scopeSource) ||
    /^(?:create|build)\s+(?:a\s+|an\s+)?(?:[\w-]+\s+){0,3}(?:page|screen|dashboard)\b/i.test(
      scopeSource.trim()
    ) ||
    /^(?:add|create|build)\s+(?:a\s+|an\s+)?[\w-]+\s+(?:page|screen|dashboard)[.!]?$/i.test(
      scopeSource.trim()
    );
  if (allNewPageIntent) {
    const genericNewPageWords = new Set([
      "add",
      "new",
      "create",
      "page",
      "screen",
      "dashboard",
      "admin",
      "customer",
      "customers",
      "user",
      "users",
      "site",
      "view",
      "show",
      "display",
      "manage",
      "management",
      "feature",
      "module",
      "section",
      "where",
      "with",
      "their",
      "that",
      "this",
      "from",
      "into",
      "search",
      "list",
      "listing",
      "all",
      "status",
      "approval",
      "number",
      "email",
      "name",
      "order",
      "orders",
    ]);
    const specificWords = scopeBase.filter(
      (word) => word.length >= 4 && !genericNewPageWords.has(word)
    );
    if (specificWords.length > 0) {
      const existingPage = baselinePaths
        .filter((path) => /^(src\/)?app\/.+\/page\.tsx?$/i.test(path))
        .find((path) => {
          const segments = path
            .toLowerCase()
            .split("/")
            .filter(
              (part) =>
                !/^\(.*\)$/.test(part) &&
                !["src", "app", "page.tsx", "page.ts"].includes(part)
            );
          return segments.some((segment) =>
            specificWords.some(
              (word) =>
                segment === word ||
                segment === `${word}s` ||
                `${segment}s` === word ||
                (word.length >= 5 && (segment.startsWith(word) || word.startsWith(segment)))
            )
          );
        });
      if (existingPage) {
        alreadyPresent = true;
        alreadyPresentReason = `A matching page already exists in the baseline (${existingPage}).`;
      }
    }
  }
  if (repo) {
    const ref = baseSha || "HEAD";
    const token = await getCompanyGithubToken(companyId).catch(() => null);
    if (token) {
      let replacementMatches: BundleContext["affectedFiles"] = [];
      const contentActionWords = new Set([
        "remove",
        "removed",
        "removing",
        "removal",
        "hide",
        "delete",
        "deleting",
        "disable",
        "site",
        "option",
        "options",
        "button",
        "buttons",
        "link",
        "links",
        "what",
        "this",
        "that",
        "change",
        "replace",
        "from",
        "navigation",
        "header",
        "footer",
        "page",
        "screen",
        "want",
        "dont",
        "don't",
        "sign",
        "signin",
        "login",
        "logout",
        "auth",
        "shown",
        "show",
        "quick",
      ]);
      const removalKeywords =
        removalTargetTerms.length > 0
          ? removalTargetTerms.filter((word) => !contentActionWords.has(word))
          : scopeBase.filter((word) => !contentActionWords.has(word));
      if (copyReplacement) {
        // Copy changes: search real source content for the old text instead of
        // guessing from file paths.
        const textPaths = baselinePaths
          .filter((path) => /\.(tsx?|jsx?|html|vue|svelte|mdx?)$/i.test(path))
          .filter((path) => !/(node_modules|\.next|dist|build|package-lock)/i.test(path))
          .slice(0, 140);
        const regex = phraseRegex(copyReplacement.from);
        for (let i = 0; i < textPaths.length; i += 12) {
          const batch = textPaths.slice(i, i + 12);
          const contents = await Promise.all(
            batch.map(async (path) => ({
              path,
              content: await readBaselineSource(token, repo, path, ref),
            }))
          );
          for (const item of contents) {
            if (!item.content || !regex.test(item.content)) continue;
            const hunks = buildReplacementHunks(item.content, copyReplacement);
            if (hunks.length === 0) continue;
            const match = regex.exec(item.content);
            const fullContents =
              match && typeof match.index === "number"
                ? item.content.slice(0, match.index) +
                  copyReplacement.to.replace(/\s+/g, " ").trim() +
                  item.content.slice(match.index + match[0].length)
                : undefined;
            replacementMatches.push({
              path: item.path,
              action: "update",
              change: truncate(
                `Replace "${truncate(copyReplacement.from, 90)}" with "${truncate(copyReplacement.to, 90)}"`,
                220
              ),
              hunks,
              fullContents,
            });
          }
          if (replacementMatches.length >= 4) break;
        }
        if (replacementMatches.length === 0) copyReplacementNotFound = true;
      } else if (removalIntent && !multiActionText && removalKeywords.length > 0) {
        // Removal requests: search real source content for the text being
        // removed instead of trusting file-path keywords.
        const mentionsAdminSurface = /\b(admin|settings?|dashboard|backend|api)\b/i.test(scopeSource);
        const mentionsNonUiFile = /\b(email|emails|template|templates|api|backend|lib|function|server|database|faq|faqs)\b/i.test(scopeSource);
        const textPaths = baselinePaths
          .filter((path) => /\.(tsx?|jsx?|html|vue|svelte)$/i.test(path))
          .filter((path) => !/(node_modules|\.next|dist|build)/i.test(path))
          .filter(
            (path) =>
              mentionsNonUiFile ||
              /^(src\/)?(app|components?|content)\//i.test(path)
          )
          .filter(
            (path) =>
              mentionsAdminSurface ||
              !(/(^|\/)\(admin\)\//i.test(path) ||
                /(^|\/)admin\//i.test(path) ||
                /(^|\/)settings\//i.test(path) ||
                /\/actions\.ts$/i.test(path) ||
                /(^|\/)api\//i.test(path))
          )
          .slice(0, 140);
        let matches: Array<{ file: BundleContext["affectedFiles"][number]; score: number }> = [];
        for (let i = 0; i < textPaths.length; i += 12) {
          const batch = textPaths.slice(i, i + 12);
          const contents = await Promise.all(
            batch.map(async (path) => ({
              path,
              content: await readBaselineSource(token, repo, path, ref),
            }))
          );
          for (const item of contents) {
            if (!item.content) continue;
            if (removalKeywords.length >= 2) {
              const lower = item.content.toLowerCase();
              const matchedKeywords = removalKeywords.filter((keyword) =>
                lower.includes(keyword)
              ).length;
              const requiredMatches = Math.max(
                2,
                Math.ceil(removalKeywords.length * 0.6)
              );
              if (matchedKeywords < requiredMatches) continue;
            }
            const hunks = buildCodeHunks({
              content: item.content,
              fileKeywords: removalKeywords,
              removalIntent: true,
              changeCopy,
            });
            if (hunks.length === 0) continue;
            const score = Math.max(...hunks.map((hunk) => hunk.score));
            matches.push({
              score,
              file: {
                path: item.path,
                action: "update",
                change: truncate(
                  `Remove the matching element/reference; keep the rest of the file unchanged (${changeCopy})`,
                  220
                ),
                hunks,
              },
            });
          }
        }
        matches.sort((a, b) => b.score - a.score);
        if (/\b(nav|navigation|header|footer|menu)\b/i.test(scopeSource)) {
          const navMatches = matches.filter((item) =>
            /(header|footer|nav|menu)/i.test(item.file.path)
          );
          if (navMatches.length > 0) matches = navMatches;
        }
        replacementMatches = matches.slice(0, 4).map((item) => item.file);
        if (replacementMatches.length === 0) removalNotFound = true;
      } else if (styleFix?.kind === "buttons") {
        const cssPaths = baselinePaths
          .filter((path) => /\.(css|scss|less)$/i.test(path))
          .filter((path) => !/(node_modules|\.next|dist|build)/i.test(path))
          .slice(0, 12);
        for (const path of cssPaths) {
          const content = await readBaselineSource(token, repo, path, ref);
          if (!content) continue;
          const updated = applyButtonStyleCss(content, {
            rounded: styleFix.rounded,
            larger: styleFix.larger,
          });
          if (updated === content) continue;
          const hunks = buildWholeFileHunks(content, updated);
          if (hunks.length === 0) continue;
          replacementMatches.push({
            path,
            action: "update",
            change: `Update primary button style${styleFix.rounded ? " (rounded)" : ""}${styleFix.larger ? " (slightly larger)" : ""}`,
            hunks,
          });
        }
      } else if (navAdd) {
        const navPath =
          baselinePaths.find((path) => /(^|\/)header\.(tsx?|jsx?)$/i.test(path)) ||
          baselinePaths.find((path) => /(^|\/)(nav|navigation)\.(tsx?|jsx?)$/i.test(path));
        if (navPath) {
          const content = await readBaselineSource(token, repo, navPath, ref);
          if (content) {
            const existsInNav =
              new RegExp(`href\\s*[:=]\\s*["']${escapeRegExp(navAdd.href)}["']`).test(content) ||
              new RegExp(`label:\\s*["']${escapeRegExp(navAdd.label)}["']`, "i").test(content);
            if (existsInNav) {
              alreadyPresent = true;
              alreadyPresentReason = `The ${navAdd.label} link is already present in the header navigation.`;
            } else {
              const updated = insertNavLink(content, navAdd.label, navAdd.href);
              if (updated !== content) {
                const hunks = buildWholeFileHunks(content, updated);
                if (hunks.length > 0) {
                  replacementMatches.push({
                    path: navPath,
                    action: "update",
                    change: `Add ${navAdd.label} link (${navAdd.href}) to navigation`,
                    hunks,
                  });
                }
              }
            }
          }
        }
      } else if (colorReplacement) {
        const textPaths = baselinePaths
          .filter((path) => /\.(tsx?|jsx?|css|scss|less|html|json|svg|vue|svelte)$/i.test(path))
          .filter((path) => !/(node_modules|\.next|dist|build|package-lock)/i.test(path))
          .slice(0, 140);
        const fromLower = colorReplacement.from.toLowerCase();
        for (let i = 0; i < textPaths.length; i += 12) {
          const batch = textPaths.slice(i, i + 12);
          const contents = await Promise.all(
            batch.map(async (path) => ({
              path,
              content: await readBaselineSource(token, repo, path, ref),
            }))
          );
          for (const item of contents) {
            if (!item.content || !item.content.toLowerCase().includes(fromLower)) continue;
            const hunks = buildColorHunks(item.content, colorReplacement);
            if (hunks.length === 0) continue;
            replacementMatches.push({
              path: item.path,
              action: "update",
              change: `Replace ${colorReplacement.from} with ${colorReplacement.to}`,
              hunks,
            });
          }
        }
      }
      if (replacementMatches.length > 0) {
        affectedFiles.splice(0, affectedFiles.length, ...replacementMatches);
      } else if (removalNotFound) {
        affectedFiles.length = 0;
      } else {
      const candidates = affectedFiles
        .filter((file) => file.action === "update")
        .slice(0, 8);
      for (const file of candidates) {
        const content = await readBaselineSource(token, repo, file.path, ref);
        if (!content) continue;
        file.hunks = buildCodeHunks({
          content,
          fileKeywords,
          removalIntent: removalIntent && !multiActionText,
          changeCopy,
        });
      }
      const withHunks = affectedFiles.filter(
        (file) => file.hunks && file.hunks.length > 0
      );
      const maxHunkScore = withHunks.reduce(
        (max, file) => Math.max(max, ...(file.hunks ?? []).map((hunk) => hunk.score)),
        0
      );
      const strongest = withHunks.filter((file) => {
        const best = Math.max(0, ...(file.hunks ?? []).map((hunk) => hunk.score));
        return best >= Math.max(3, Math.ceil(maxHunkScore * 0.75));
      });
      // When real code matches exist, show only those files — otherwise the
      // list is noise from keyword-only path matches.
      if (strongest.length > 0) {
        const newFiles = affectedFiles.filter((file) => file.action === "new");
        affectedFiles.splice(
          0,
          affectedFiles.length,
          ...strongest.slice(0, 6),
          ...newFiles.slice(0, 6)
        );
        for (const file of affectedFiles) {
          file.change = removalIntent
            ? truncate(
                `Remove the matched UI block and clean up leftover references; keep the rest of the file unchanged (${changeCopy})`,
                220
              )
            : changeCopy;
        }
      }
      }
      if (
        options?.includeCodeProposal !== false &&
        !removalNotFound &&
        !alreadyPresent &&
        (!copyReplacement || copyReplacementNotFound) &&
        !removalIntent &&
        !colorReplacement &&
        styleFix?.kind !== "buttons" &&
        !navAdd &&
        features.ai &&
        aiReady() &&
        (request.stories.length > 0 || options?.allowCodeWithoutStories) &&
        (planFiles.length > 0 || planSteps.length > 0 || acceptanceCriteria.length > 0)
      ) {
        const attempts = 2;
        for (let attempt = 0; attempt < attempts; attempt++) {
          try {
            const { proposeCodeEdits } = await import("./agents/builder");
            const proposed = await proposeCodeEdits({
              token,
              repo,
              title: request.title,
              description: request.description,
              acceptanceCriteria,
              planSummary: request.plan?.summary ?? "",
              planSteps,
              planFiles: screenTarget?.filePath
                ? [screenTarget.filePath, ...planFiles.filter((file) => file !== screenTarget.filePath)]
                : planFiles,
              targetFilePath: screenTarget?.filePath || undefined,
            });
            if (proposed.files.length > 0) {
              const nextFiles: BundleContext["affectedFiles"] = [];
              for (const file of proposed.files.slice(0, 6)) {
                const exists = pathSet.has(file.path);
                let hunks: CodeHunk[] = [];
                if (exists) {
                  const oldContent = await readBaselineSource(token, repo, file.path, ref);
                  if (oldContent) hunks = buildWholeFileHunks(oldContent, file.contents);
                } else {
                  hunks = buildNewFileHunks(file.contents);
                }
                nextFiles.push({
                  path: file.path,
                  action: exists ? "update" : "new",
                  change: truncate(proposed.summary, 220),
                  hunks,
                  fullContents: file.contents,
                });
              }
              affectedFiles.splice(0, affectedFiles.length, ...nextFiles);
              break;
            }
          } catch {
            /* try again for all-new requests, otherwise keep planner proposal */
          }
        }
      }
    }
  }

  // Never present path-only guesses as a code proposal: a change needs a real
  // before/after diff grounded in the pinned baseline source.
  const groundedFiles = affectedFiles.filter((file) => (file.hunks ?? []).length > 0);
  affectedFiles.splice(0, affectedFiles.length, ...groundedFiles);
  if (existingCodeChange) {
    const existingData = parseJson<{
      files?: Array<{
        path?: string;
        action?: string;
        change?: string;
        hunks?: CodeHunk[];
        fullContents?: string;
      }>;
    }>(existingCodeChange.dataJson, {});
    for (const file of existingData.files ?? []) {
      if (!file?.path || affectedFiles.some((item) => item.path === file.path)) continue;
      if ((file.hunks ?? []).length === 0) continue;
      affectedFiles.push({
        path: file.path,
        action: file.action === "new" ? "new" : "update",
        change: file.change ?? changeCopy,
        hunks: file.hunks ?? [],
        fullContents: file.fullContents,
      });
    }
  }

  const designProposalRow = request.designProposals[0] ?? null;
  const proposal = designProposalRow
    ? parseJson<{
        screens?: Array<{
          id?: string;
          name?: string;
          route?: string | null;
          purpose?: string;
          states?: string[];
          change?: string;
        }>;
        components?: Array<{ name?: string; change?: string; detail?: string }>;
        flows?: string[];
      }>(designProposalRow.proposedJson, {})
    : null;
  const designDiff = designProposalRow
    ? parseJson<Array<{ type?: string; target?: string; detail?: string }>>(designProposalRow.diffJson, [])
    : [];
  const proposedResult = buildProposedScreens({
    requestTitle: request.title,
    acceptanceCriteria,
    keywords: screenKeywords,
    baselineStates: design.states,
    proposal,
    designDiff,
  });
  let proposed = proposedResult.proposed;
  const affected = proposedResult.affected;
  if (removalNotFound || alreadyPresent) {
    proposed = [];
    affected.length = 0;
  }
  if (removalIntent && !removalNotFound && !alreadyPresent) {
    const removalRoutes = Array.from(
      new Set(
        affectedFiles
          .map((file) => {
            const match = file.path.replace(/\\/g, "/").match(/^(?:src\/)?app\/(.+)\/page\.tsx?$/i);
            if (!match) return "";
            return `/${match[1]
              .split("/")
              .filter((part) => !/^\(.+\)$/.test(part))
              .join("/")}`.replace(/\/+/g, "/");
          })
          .filter(Boolean)
      )
    );
    if (removalRoutes.length > 0) {
      const chosenRoute = removalRoutes.includes("/") ? "/" : removalRoutes[0];
      const state = design.states.find(
        (item) =>
          item.route === chosenRoute && (item.kind === "auth" || item.kind === "page")
      );
      if (state) {
        proposed = [
          {
            name: state.name,
            route: state.route,
            change: "changed",
            purpose: `Remove the requested element from this screen: ${request.title}`,
            changes: acceptanceCriteria.slice(0, 4),
            states: [state.state],
            baselineId: state.id,
          },
        ];
        if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
      } else if (chosenRoute && chosenRoute !== "/feature") {
        const segment = chosenRoute.split("/").filter(Boolean).pop() || "Page";
        proposed = [
          {
            name: segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()),
            route: chosenRoute,
            change: "changed",
            purpose: `Remove the requested element from this screen: ${request.title}`,
            changes: acceptanceCriteria.slice(0, 4),
            states: ["Default"],
            baselineId: "",
          },
        ];
      }
    }
  }

  let routeSourceFiles = Array.from(
    new Set([...affectedFiles.map((file) => file.path), ...planFiles])
  );
  const componentPaths = affectedFiles
    .map((file) => file.path)
    .filter((path) => /^src\/(components?|lib)\//i.test(path));
  const consumerPages: string[] = [];
  if (componentPaths.length > 0 && repo) {
    const token = await getCompanyGithubToken(companyId).catch(() => null);
    if (token) {
      const moduleNames = componentPaths
        .map((path) => path.split("/").pop()?.replace(/\.[a-z0-9]+$/i, "") ?? "")
        .filter((name) => name.length >= 3);
      const pagePaths = baselinePaths
        .filter((path) => /^(src\/)?app\/.+\/page\.tsx?$/i.test(path))
        .slice(0, 200);
      const consumers: string[] = [];
      for (let i = 0; i < pagePaths.length; i += 8) {
        const batch = pagePaths.slice(i, i + 8);
        const contents = await Promise.all(
          batch.map(async (path) => ({
            path,
            content: await readBaselineSource(token, repo, path, baseSha || "HEAD"),
          }))
        );
        for (const item of contents) {
          if (!item.content) continue;
          if (
            moduleNames.some((name) =>
              new RegExp(`from\\s+["'][^"']*${escapeRegExp(name)}["']`).test(item.content)
            )
          ) {
            consumers.push(item.path);
          }
        }
      }
      if (consumers.length > 0) {
        consumerPages.push(...consumers);
        routeSourceFiles = Array.from(new Set([...routeSourceFiles, ...consumers]));
      }
    }
  }
  if (!copyReplacement && !removalIntent && !colorReplacement && routeSourceFiles.length > 0) {
    const planRoutes = Array.from(
      new Set(
        routeSourceFiles
          .map((file) => {
            const clean = file.replace(/\\/g, "/");
            const match = clean.match(/^(?:src\/)?app\/(.+)\/page\.tsx?$/i);
            if (!match) return "";
            const route = match[1]
              .split("/")
              .filter((part) => !/^\(.+\)$/.test(part))
              .join("/");
            if (route.startsWith("api/")) return "";
            return `/${route}`.replace(/\/+/g, "/");
          })
          .filter(Boolean)
      )
    );
    if (planRoutes.length > 0) {
      const matching = proposed.filter(
        (screen) =>
          screen.route &&
          planRoutes.some(
            (route) => screen.route === route || screen.route.startsWith(`${route}/`)
          )
      );
      if (matching.length > 0) {
        proposed = matching;
      } else {
        const routeStates = planRoutes
          .map((route) =>
            design.states.find(
              (state) =>
                state.route === route && (state.kind === "auth" || state.kind === "page")
            )
          )
          .filter((state): state is DemoBaselineScreen => Boolean(state));
        if (routeStates.length > 0) {
          for (const state of routeStates) {
            if (!affected.some((item) => item.id && item.id === state.id)) {
              affected.push(state);
            }
          }
          proposed = routeStates.slice(0, 2).map((state) => ({
            name: state.name,
            route: state.route,
            change: "changed",
            purpose: `Affected by: ${request.title}`,
            changes: acceptanceCriteria.slice(0, 3),
            states: [state.state],
            baselineId: state.id,
          }));
        } else {
          proposed = planRoutes.slice(0, 2).map((route) => {
            const segments = route.split("/").filter(Boolean);
            const staticSegments = segments.filter((part) => !/^\[.+\]$/.test(part));
            const segment = staticSegments[staticSegments.length - 1] || segments[0] || "New";
            const name = segment
              .replace(/^\[|\]$/g, "")
              .replace(/[-_]+/g, " ")
              .replace(/\b\w/g, (char) => char.toUpperCase());
            return {
              name,
              route,
              change: "new" as const,
              purpose: `New screen for: ${request.title}`,
              changes: acceptanceCriteria.length ? acceptanceCriteria.slice(0, 4) : [request.description || request.title],
              states: ["Default", "Empty", "Loading", "Error", "Success"],
              baselineId: "",
            };
          });
        }
      }
    }
  }

  const requestRoutes = resolveRequestRoutes(scopeSource, baselinePaths, design.states);
  if (requestRoutes.hintRoute) {
    const hintRoute = requestRoutes.hintRoute;
    const state = design.states.find(
      (item) =>
        item.route === hintRoute && (item.kind === "auth" || item.kind === "page")
    );
    if (state) {
      proposed = [
        {
          name: state.name,
          route: state.route,
          change: "changed",
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: [state.state],
          baselineId: state.id,
        },
      ];
      if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
    } else {
      const segment = hintRoute.split("/").filter(Boolean).pop() || "Page";
      proposed = [
        {
          name: segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()),
          route: hintRoute,
          change: "changed",
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: ["Default"],
          baselineId: "",
        },
      ];
    }
  }

  // Code is the source of truth for where the change lives. Derive affected
  // page routes from changed page files, pages that import changed components,
  // and component-name matches against synced routes. Design, branch preview
  // and downstream outputs share these resolved targets.
  const componentNameRouteMatches = componentPaths.flatMap((path) => {
    const base = (path.split("/").pop() ?? "")
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase();
    const tokens = base.split(/[-_\s]+/).filter((token) => token.length >= 3);
    return Array.from(
      new Set(
        design.states
          .filter((state) => (state.kind === "page" || state.kind === "auth") && state.route !== "/")
          .filter((state) => {
            const segments = (state.route || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
            return segments.some((segment) => tokens.includes(segment));
          })
          .map((state) => state.route as string)
      )
    );
  });
  const codeResolvedRoutes = Array.from(
    new Set([
      ...affectedFiles.map((file) => routeFromAppPagePath(file.path)).filter(Boolean),
      ...consumerPages.map(routeFromAppPagePath).filter(Boolean),
      ...componentNameRouteMatches,
    ])
  ).slice(0, 5);
  if (codeResolvedRoutes.length > 0 && !removalIntent) {
    const hinted = requestRoutes.hintRoute
      ? codeResolvedRoutes.filter((route) => route === requestRoutes.hintRoute)
      : [];
    const targetRoutes = hinted.length > 0 ? hinted : codeResolvedRoutes;
    const targetStates = targetRoutes
      .map((route) =>
        design.states.find(
          (state) =>
            state.route === route && (state.kind === "page" || state.kind === "auth")
        )
      )
      .filter((state): state is (typeof design.states)[number] => Boolean(state));
    if (targetStates.length > 0) {
      proposed = targetStates.map((state) => ({
        name: state.name,
        route: state.route,
        change: "changed" as const,
        purpose: `Requested change: ${request.title}`,
        changes: acceptanceCriteria.slice(0, 4),
        states: [state.state],
        baselineId: state.id,
      }));
      for (const state of targetStates) {
        if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
      }
    } else if (targetRoutes.length > 0 && !requestRoutes.hintRoute) {
      proposed = targetRoutes.map((route) => {
        const segment = route.split("/").filter(Boolean).pop() || "Page";
        return {
          name: segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()),
          route,
          change: "changed" as const,
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: ["Default"],
          baselineId: "",
        };
      });
    }
  }

  // Never let a specific request collapse to the landing page when a named
  // existing screen matches the request wording (e.g. "sessions page").
  if (proposed.length > 0 && proposed.every((screen) => !screen.route || screen.route === "/")) {
    const requestWordsForRoute = extractKeywords(`${request.title} ${request.description}`).filter(
      (word) => !["sales", "manager", "managers", "download", "chosen", "week", "history", "button"].includes(word)
    );
    const better = design.states.find(
      (state) =>
        (state.kind === "page" || state.kind === "role") &&
        state.route &&
        state.route !== "/" &&
        !state.route.includes("[") &&
        !state.route.includes(":") &&
        requestWordsForRoute.some((word) => {
          const routeWords = state.route.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
          return routeWords.includes(word) || routeWords.includes(word.replace(/s$/, "")) || routeWords.includes(`${word}s`);
        })
    );
    if (better) {
      proposed = [
        {
          name: better.name,
          route: better.route,
          change: "changed",
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: [better.state],
          baselineId: better.id,
        },
      ];
      if (!affected.some((item) => item.id && item.id === better.id)) affected.push(better);
    }
  }

  const visualFixFallback =
    styleFix?.kind === "buttons" ||
    Boolean(removalIntent) ||
    Boolean(navAdd) ||
    Boolean(searchAdd) ||
    Boolean(validationFix);
  if (searchAdd && searchAdd.pageTerm) {
    const narrowed = proposed.filter((screen) =>
      `${screen.route ?? ""} ${screen.name ?? ""}`.toLowerCase().includes(searchAdd.pageTerm)
    );
    if (narrowed.length > 0) proposed = narrowed;
  }
  if (visualFixFallback && design.states.length > 0) {
    const genericScreen =
      proposed.length === 0 || proposed.every((screen) => !screen.route || screen.route === "/feature");
    if (genericScreen || styleFix?.kind === "buttons" || navAdd) {
      const primaryStates = design.states
        .filter((state) => (state.kind === "auth" || state.kind === "page") && state.route)
        .filter((state, index, arr) => arr.findIndex((item) => item.route === state.route) === index)
        .slice(0, styleFix?.kind === "buttons" ? 2 : 1);
      if (primaryStates.length > 0) {
        for (const state of primaryStates) {
          if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
        }
        proposed = primaryStates.map((state) => ({
          name: state.name,
          route: state.route,
          change: "changed",
          purpose: `${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: [state.state],
          baselineId: state.id,
        }));
      }
    }
  }

  if (colorReplacement && design.states.length > 0) {
    const genericNew = proposed.length === 0 || proposed.every((screen) => !screen.route || screen.route === "/feature");
    if (genericNew) {
      const primaryStates = design.states
        .filter((state) => (state.kind === "auth" || state.kind === "page") && state.route)
        .filter((state, index, arr) => arr.findIndex((item) => item.route === state.route) === index)
        .slice(0, 2);
      if (primaryStates.length > 0) {
        for (const state of primaryStates) {
          if (!affected.some((item) => item.id && item.id === state.id)) {
            affected.push(state);
          }
        }
        proposed = primaryStates.map((state) => ({
          name: state.name,
          route: state.route,
          change: "changed",
          purpose: `Brand colour change applies to this screen.`,
          changes: [`Replace ${colorReplacement.from} with ${colorReplacement.to}`],
          states: [state.state],
          baselineId: state.id,
        }));
      }
    }
  }

  let genericEdit: GenericDesignEdit | null = null;
  const unquotedRequest = scopeSource.replace(/["“”`][^"“”`]*["“”`]/g, " ");
  const actionMatches = (
    unquotedRequest.toLowerCase().match(
      /\b(remove|removed|removing|delete|deleting|hide|make|change|set|style|colour|color|add|insert|create|replace|rename|move|round|rounded|resize|update)\b/g
    ) ?? []
  ).map((word) => {
    if (["remove", "removed", "removing", "delete", "deleting", "hide"].includes(word)) return "remove";
    if (["add", "insert", "create"].includes(word)) return "add";
    if (["replace", "rename"].includes(word)) return "replace";
    if (["move"].includes(word)) return "move";
    return "style";
  });
  const multiActionRequest = new Set(actionMatches).size >= 2;
  const hasDeterministicCapture = Boolean(
    !multiActionRequest &&
      (removalIntent ||
        copyReplacement ||
        designCopyFallback ||
        colorReplacement ||
        addField ||
        styleFix ||
        navAdd ||
        searchAdd ||
        validationFix ||
        proposed.some((screen) => screen.change === "new" && Boolean(screen.route) && screen.route !== "/feature"))
  );
  if (
    (options?.includeDesignShots !== false || affectedFiles.length === 0) &&
    design.previewUrl &&
    features.ai &&
    aiReady()
  ) {
    try {
      const requestTextAll = `${request.title} ${request.description}`;
      let hintedRoute =
        requestRoutes.hintRoute ||
        design.states.find((state) => state.kind === "page" || state.kind === "auth")?.route ||
        "/";
      let matchedRoutes: string[] = [];
      const referenceRoute = requestRoutes.referenceRoute;
      const routeList = design.states
        .filter((state) => (state.kind === "auth" || state.kind === "page") && state.route)
        .map((state) => `${state.route} :: ${state.name} :: ${state.kind}/${state.state}`)
        .slice(0, 40)
        .join("\n");
      const describeControls = async (routePath: string): Promise<string> => {
        try {
          const base = design.previewUrl.replace(/\/$/, "");
          const res = await fetch(`${base}${routePath}`, {
            signal: AbortSignal.timeout(6000),
            headers: { "User-Agent": "MyLittleBA" },
          });
          if (!res.ok) return "";
          const html = await res.text();
          const lines: string[] = [];
          for (const match of html.matchAll(/<(input|select|textarea|button)\b([^>]*)>/gi)) {
            const tag = match[1].toLowerCase();
            const attrs = match[2] ?? "";
            const pick = (name: string) =>
              attrs.match(new RegExp(`${name}=["']([^"']*)["']`, "i"))?.[1] ?? "";
            const type = pick("type");
            const cls = pick("class").slice(0, 90);
            const placeholder = pick("placeholder").slice(0, 45);
            const aria = pick("aria-label").slice(0, 45);
            const name = pick("name").slice(0, 40);
            lines.push(
              `<${tag}${type ? ` type="${type}"` : ""}${cls ? ` class="${cls}"` : ""}${
                name ? ` name="${name}"` : ""
              }${placeholder ? ` placeholder="${placeholder}"` : ""}${
                aria ? ` aria-label="${aria}"` : ""
              }>`
            );
            if (lines.length >= 35) break;
          }
          for (const match of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
            const tag = match[1].toLowerCase();
            const attrs = match[2] ?? "";
            const text = (match[3] ?? "")
              .replace(/<[^>]+>/g, " ")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 90);
            if (!text) continue;
            const pick = (name: string) =>
              attrs.match(new RegExp(`${name}=["']([^"']*)["']`, "i"))?.[1] ?? "";
            const href = pick("href").slice(0, 90);
            const cls = pick("class").slice(0, 90);
            const aria = pick("aria-label").slice(0, 60);
            lines.push(
              `<${tag}${href ? ` href="${href}"` : ""}${cls ? ` class="${cls}"` : ""}${
                aria ? ` aria-label="${aria}"` : ""
              }>${text}</${tag}>`
            );
            if (lines.length >= 65) break;
          }
          return lines.join("\n");
        } catch {
          return "";
        }
      };
      // When the request does not name a route, find the page(s) whose visible
      // main content actually contains the requested field/label/text. This
      // resolves semantic targets like "Budget per item" to the real screen and
      // supports changes that affect multiple screens.
      if (!requestRoutes.hintRoute) {
        const contentStop = new Set([
          "the","and","for","with","this","that","from","into","onto","page","pages",
          "screen","screens","site","placeholder","text","label","colour","color",
          "style","make","should","would","could","when","what","all","things",
          "default","rands","dollars","usd","currency","currencies","change","update",
          "button","link","field","input","dropdown","screenshot","screenshots",
          "same","look","like","behaviour","behavior","ensure","sure","please",
        ]);
        const terms = Array.from(
          new Set(
            (requestTextAll.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
              (word) => word.length >= 4 && !contentStop.has(word)
            )
          )
        ).some((w) => w === "budget")
          ? Array.from(
              new Set(
                (requestTextAll.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
                  (word) => word.length >= 3 && !contentStop.has(word)
                )
              )
            )
          : Array.from(
              new Set(
                (requestTextAll.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
                  (word) => word.length >= 4 && !contentStop.has(word)
                )
              )
            );
        const routePaths = Array.from(
          new Set(
            design.states
              .filter((state) => (state.kind === "auth" || state.kind === "page") && state.route)
              .map((state) => state.route as string)
          )
        ).slice(0, 24);
        if (terms.length > 0 && routePaths.length > 0) {
          const required = Math.min(2, terms.length);
          const base = design.previewUrl.replace(/\/$/, "");
          const scoredRoutes = await Promise.all(
            routePaths.map(async (routePath) => {
              try {
                const res = await fetch(`${base}${routePath}`, {
                  signal: AbortSignal.timeout(5000),
                  headers: { "User-Agent": "MyLittleBA" },
                });
                if (!res.ok) return { route: routePath, score: 0 };
                let html = await res.text();
                html = html
                  .replace(/<script[\s\S]*?<\/script>/gi, " ")
                  .replace(/<style[\s\S]*?<\/style>/gi, " ")
                  .replace(/<header[\s\S]*?<\/header>/gi, " ")
                  .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
                  .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
                  .replace(/<[^>]+>/g, " ")
                  .replace(/\s+/g, " ")
                  .toLowerCase();
                const score = terms.filter((term) => html.includes(term)).length;
                return { route: routePath, score };
              } catch {
                return { route: routePath, score: 0 };
              }
            })
          );
          const eligible = scoredRoutes.filter((item) => item.score >= required);
          const maxScore = eligible.reduce((max, item) => Math.max(max, item.score), 0);
          const best = eligible
            .filter((item) => item.score === maxScore)
            .map((item) => item.route)
            .slice(0, 5);
          if (best.length > 0) {
            matchedRoutes = best;
            hintedRoute = best[0];
          }
        }
      }
      const targetControls = await describeControls(hintedRoute);
      const referenceControls =
        referenceRoute && referenceRoute !== hintedRoute
          ? await describeControls(referenceRoute)
          : "";
      const json = await completeJson({
        system: `You convert a website UI change request into one compact JSON visual edit plan. Reply with JSON only using keys: route (pick an exact existing route from the list that contains the target) and edits (array of 1 to 5 edit objects; if the request asks for several changes, return each as a separate edit in order). Each edit object uses keys: action ("remove" | "hide" | "replace_text" | "style" | "add_control" | "add_section" | "set_attribute" | "none"), targetText (exact visible text or closest phrase from the request describing the element to target), replacementText, selector (precise CSS selector from the live DOM below - include tag plus href/class/aria-label when available, e.g. a[href="/example-path"] or header nav a[href="/example-path"]; never use bare selectors like "a" or "button" for a specific element), styleProperty (CSS property for style), styleValue (CSS value e.g. #1E3A8A, 999px, 24px, 18px), styles (optional object of CSS property/value pairs — for "make X look like Y" copy the relevant visual CSS properties such as background, color, border, border-radius, padding, font-size, height), controlType (text|email|search|button|textarea|select), controlLabel, controlPlaceholder, nearText, sectionTitle, sectionText, bullets (string array), attribute, attributeValue, position (before|after), all (boolean true to apply to every selector match). For consistency requests covering several fields use action "style" with selector targeting all matching controls and all=true. Map any phrasing like "make X blue", "round X", "bigger X", "hide X", "add a testimonial section", "change link target", "add a field" to these actions. Use exact visible text copied from the request for targetText. For multi-part requests return multiple edits instead of dropping parts.`,
        user: `Request: ${request.title}\n${request.description}\n\nLikely target route: ${hintedRoute}\nReference URL route: ${referenceRoute || "(none)"}\n\nExisting screens:\n${routeList || "/ :: Home :: page/Default"}\n\nLive controls on ${hintedRoute}:\n${targetControls || "(none detected)"}\n\nLive controls on reference ${referenceRoute || "(none)"}:\n${referenceControls || "(none detected)"}\n\nReturn JSON.`,
        maxTokens: 900,
      });
      const allowedActions = new Set([
        "remove",
        "hide",
        "replace_text",
        "style",
        "add_control",
        "add_section",
        "set_attribute",
      ]);
      const asString = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      const asStyles = (value: unknown): Record<string, string> => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        const out: Record<string, string> = {};
        for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
          if (typeof key === "string" && key.trim() && (typeof val === "string" || typeof val === "number")) {
            out[key.trim()] = String(val).trim();
          }
        }
        return out;
      };
      const parseStep = (raw: unknown): GenericEditStep | null => {
        if (!raw || typeof raw !== "object") return null;
        const obj = raw as Record<string, unknown>;
        const action = String(obj.action ?? "none");
        if (!allowedActions.has(action)) return null;
        return {
          action: action as GenericEditStep["action"],
          targetText: asString(obj.targetText),
          replacementText: asString(obj.replacementText),
          selector: asString(obj.selector),
          styleProperty: asString(obj.styleProperty),
          styleValue: asString(obj.styleValue),
          styles: asStyles(obj.styles),
          controlType: asString(obj.controlType),
          controlLabel: asString(obj.controlLabel),
          controlPlaceholder: asString(obj.controlPlaceholder),
          nearText: asString(obj.nearText),
          attribute: asString(obj.attribute),
          attributeValue: asString(obj.attributeValue),
          sectionTitle: asString(obj.sectionTitle),
          sectionText: asString(obj.sectionText),
          bullets: Array.isArray(obj.bullets) ? obj.bullets.map(String).filter(Boolean) : [],
          all: Boolean(obj.all),
          position: asString(obj.position),
        };
      };
      const rawSteps = Array.isArray(json.edits) ? json.edits : [json];
      const steps = rawSteps
        .map(parseStep)
        .filter((step): step is GenericEditStep => Boolean(step))
        .slice(0, 6);
      if (steps.length > 0) {
        let route = matchedRoutes[0] || asString(json.route) || hintedRoute;
        if (!route.startsWith("/")) route = hintedRoute || "/";
        const ge: GenericDesignEdit = { ...steps[0], route, edits: steps };
        if (!hasDeterministicCapture) {
          const homeState = design.states.find(
            (item) => item.route === "/" && (item.kind === "auth" || item.kind === "page")
          );
          const routesToShow = matchedRoutes.length > 0 ? matchedRoutes : [route];
          const states = routesToShow
            .map((routePath) =>
              design.states.find(
                (item) =>
                  item.route === routePath &&
                  (item.kind === "auth" || item.kind === "page")
              )
            )
            .filter((item): item is (typeof design.states)[number] => Boolean(item));
          if (states.length > 0) {
            route = states[0].route as string;
            ge.route = route;
            proposed = states.map((state) => ({
              name: state.name,
              route: state.route,
              change: "changed" as const,
              purpose: `Requested change: ${request.title}`,
              changes: acceptanceCriteria.slice(0, 4),
              states: [state.state],
              baselineId: state.id,
            }));
            for (const state of states) {
              if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
            }
          } else if (homeState) {
            route = "/";
            ge.route = route;
            proposed = [
              {
                name: homeState.name,
                route: homeState.route,
                change: "changed",
                purpose: `Requested change: ${request.title}`,
                changes: acceptanceCriteria.slice(0, 4),
                states: [homeState.state],
                baselineId: homeState.id,
              },
            ];
            if (!affected.some((item) => item.id && item.id === homeState.id)) affected.push(homeState);
          } else {
            const segment = route.split("/").filter(Boolean).pop() || "Page";
            proposed = [
              {
                name: segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase()),
                route,
                change: "changed",
                purpose: `Requested change: ${request.title}`,
                changes: acceptanceCriteria.slice(0, 4),
                states: ["Default"],
                baselineId: "",
              },
            ];
          }
          if (
            matchedRoutes.length === 0 &&
            route !== "/" &&
            homeState &&
            !proposed.some((screen) => screen.route === "/")
          ) {
            proposed.push({
              name: homeState.name,
              route: homeState.route,
              change: "changed",
              purpose: `Requested change: ${request.title}`,
              changes: acceptanceCriteria.slice(0, 4),
              states: [homeState.state],
              baselineId: homeState.id,
            });
          }
        }
        genericEdit = ge;
      }
    } catch {
      /* fall through to Could not generate if no visual edit can be resolved */
    }
  }
  // If the AI code proposer produced no grounded diff but the visual planner
  // resolved concrete CSS edits, emit the matching stylesheet change.
  const codeWasEmptyBeforePlanner = affectedFiles.length === 0;
  if (codeWasEmptyBeforePlanner && genericEdit) {
    const plannedSteps =
      genericEdit.edits && genericEdit.edits.length > 0
        ? genericEdit.edits
        : [genericEdit];
    const styleSteps = plannedSteps.filter(
      (step) =>
        step &&
        step.action === "style" &&
        (step.selector || step.targetText) &&
        ((step.styleProperty && step.styleValue) ||
          (step.styles && Object.keys(step.styles).length > 0))
    );
    if (styleSteps.length > 0 && repo) {
      const token = await getCompanyGithubToken(companyId).catch(() => null);
      const cssPath = baselinePaths.find(
        (path) => /\.css$/i.test(path) && !/(node_modules|\.next|dist|build)/i.test(path)
      );
      if (token && cssPath) {
        const oldCss = await readBaselineSource(token, repo, cssPath, baseSha || "HEAD");
        if (oldCss) {
          let addition = "\n\n/* Proposed visual consistency update */\n";
          for (const step of styleSteps) {
            const selector = (step.selector || `[data-target="${(step.targetText || "").replace(/"/g, "")}"]`).trim();
            const entries: string[] = [];
            if (step.styleProperty && step.styleValue) {
              entries.push(
                `  ${step.styleProperty.replace(/[^a-z-]/gi, "")}: ${String(step.styleValue).replace(/[;{}]/g, "")};`
              );
            }
            for (const [key, value] of Object.entries(step.styles ?? {})) {
              if (key && value != null) {
                entries.push(
                  `  ${key.replace(/[^a-z-]/gi, "")}: ${String(value).replace(/[;{}]/g, "")};`
                );
              }
            }
            if (entries.length > 0) {
              addition += `${selector} {\n${entries.join("\n")}\n}\n`;
            }
          }
          const updatedCss = `${oldCss}${addition}`;
          const hunks = buildWholeFileHunks(oldCss, updatedCss);
          if (hunks.length > 0) {
            affectedFiles.push({
              path: cssPath,
              action: "update",
              change: truncate(
                `Apply requested visual style to ${styleSteps
                  .map((step) => step.selector || step.targetText)
                  .filter(Boolean)
                  .join(", ")}`,
                220
              ),
              hunks,
            });
          }
        }
      }
    }
    // Planner-resolved non-CSS edits also produce grounded source diffs:
    // replace_text and remove/hide steps scan the client's UI files.
    const nonStyleSteps = plannedSteps.filter(
      (step) =>
        step &&
        (step.action === "replace_text" ||
          step.action === "remove" ||
          step.action === "hide") &&
        step.targetText
    );
    if (nonStyleSteps.length > 0 && repo) {
      const token = await getCompanyGithubToken(companyId).catch(() => null);
      if (token) {
        const ref = baseSha || "HEAD";
        const uiPaths = baselinePaths
          .filter((path) => /\.(tsx?|jsx?|ts|js|json|html|vue|svelte)$/i.test(path))
          .filter((path) => /^(src\/)?/i.test(path))
          .filter((path) => !/(node_modules|\.next|dist|build)/i.test(path))
          .filter(
            (path) =>
              /^(src\/)?components?\//i.test(path) ||
              !/(^|\/)\(admin\)\//i.test(path)
          )
          .slice(0, 140);
        for (const step of nonStyleSteps) {
          if (step.action === "replace_text" && step.replacementText) {
            const from = step.targetText || "";
            const to = step.replacementText;
            const regex = phraseRegex(from);
            for (const path of uiPaths) {
              if (affectedFiles.some((f) => f.path === path)) continue;
              const content = await readBaselineSource(token, repo, path, ref);
              if (!content || !regex.test(content)) continue;
              const hunks = buildReplacementHunks(content, { from, to });
              if (hunks.length === 0) continue;
              affectedFiles.push({
                path,
                action: "update",
                change: truncate(`Replace "${truncate(from, 80)}" with "${truncate(to, 80)}"`, 220),
                hunks,
              });
              break;
            }
          } else if (step.action === "remove" || step.action === "hide") {
            const stop = new Set([
              "the", "and", "for", "with", "this", "that", "from", "into", "onto",
              "button", "buttons", "link", "links", "page", "screen", "site",
              "hide", "remove", "removed", "change", "make", "field", "input",
              "label", "text", "near", "below", "above", "all", "one",
            ]);
            const terms = Array.from(
              new Set(
                ((step.targetText || "").toLowerCase().match(/[a-z0-9']+/g) ?? []).filter(
                  (word) => word.length >= 3 && !stop.has(word)
                )
              )
            );
            if (terms.length === 0) continue;
            const required = Math.max(1, Math.ceil(terms.length * 0.6));
            const hrefMatch = (step.selector || "").match(/href\s*=\s*["']([^"']+)["']/i);
            const hrefValue = hrefMatch?.[1] || "";
            const preferChrome =
              /link|nav|header|footer|menu/i.test(`${request.title} ${request.description}`) ||
              Boolean(hrefValue);
            const pathRank = (path: string) => {
              const chrome = /(header|footer|nav|menu|link)/i.test(path);
              const component = /(^|\/)components?\//i.test(path);
              if (preferChrome && chrome) return 0;
              if (component) return 1;
              if (chrome) return 2;
              return 3;
            };
            const orderedPaths = [...uiPaths].sort((a, b) => pathRank(a) - pathRank(b));
            for (const path of orderedPaths) {
              if (affectedFiles.some((f) => f.path === path)) continue;
              const content = await readBaselineSource(token, repo, path, ref);
              if (!content) continue;
              if (hrefValue) {
                const hrefRe = new RegExp(
                  `href\\s*[:=]\\s*["']${hrefValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`,
                  "i"
                );
                if (!hrefRe.test(content)) continue;
              }
              const lower = content.toLowerCase();
              const hits = terms.filter((word) => lower.includes(word)).length;
              if (hits < required) continue;
              const phraseWords = (step.targetText || "")
                .trim()
                .split(/\s+/)
                .filter(Boolean)
                .filter(
                  (word) =>
                    !/^(link|button|field|input|tab|option|menu|item|text|label|heading|section|the|a|an|this|that)$/i.test(
                      word
                    )
                );
              const phraseRe = new RegExp(
                (phraseWords.length > 0 ? phraseWords : [step.targetText || ""])
                  .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                  .join("\\s+"),
                "i"
              );
              if (!phraseRe.test(content)) continue;
              const hunks = buildCodeHunks({
                content,
                fileKeywords: terms,
                removalIntent: true,
                changeCopy: request.description || request.title,
              });
              if (hunks.length === 0) continue;
              affectedFiles.push({
                path,
                action: "update",
                change: truncate(
                  `Remove or hide the matching UI element; keep the rest of the file unchanged`,
                  220
                ),
                hunks,
              });
              break;
            }
          }
        }
      }
    }
  }
  // Final route authority: never let model route-picking collapse a concrete
  // request to the landing page when the changed code resolves to a real
  // existing screen (e.g. src/app/app/sessions/page.tsx -> /app/sessions).
  if (proposed.length === 0 || proposed.every((screen) => !screen.route || screen.route === "/")) {
    const codeRoutes = Array.from(
      new Set([
        ...(screenTarget?.route ? [screenTarget.route] : []),
        ...affectedFiles
          .map((file) => routeFromAppPagePath(file.path))
          .filter(
            (route) => route && route !== "/" && !route.includes("[") && !route.includes(":")
          ),
      ])
    );
    const fallbackWords = Array.from(
      new Set(
        `${request.title} ${request.description}`
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((word) => word.length >= 4)
      )
    ).filter(
      (word) => !["sales", "manager", "managers", "button", "copy", "clipboard", "change", "label"].includes(word)
    );
    const matchingStates = design.states
      .filter(
        (item) =>
          (item.kind === "page" || item.kind === "role") &&
          item.route &&
          item.route !== "/" &&
          !item.route.includes("[") &&
          !item.route.includes(":") &&
          (codeRoutes.includes(item.route) ||
            (screenTarget && item.route === screenTarget.route) ||
            item.route
              .toLowerCase()
              .split(/[^a-z0-9]+/)
              .some((part) => fallbackWords.includes(part) || fallbackWords.includes(part.replace(/s$/, ""))))
      )
      .sort((a, b) => (codeRoutes.includes(b.route) ? 1 : 0) - (codeRoutes.includes(a.route) ? 1 : 0));
    for (const state of matchingStates) {
      proposed = [
        {
          name: state.name,
          route: state.route,
          change: "changed",
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: [state.state],
          baselineId: state.id,
        },
      ];
      if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
      break;
    }
  }

  let designShots: Record<string, string> = {};
  let designBeforeShots: Record<string, string> = {};
  let playgroundInfo: BundleContext["playground"] = null;
  if (
    options?.includeDesignShots !== false &&
    (design.previewUrl || baselinePreviewUrl) &&
    proposed.length > 0 &&
    (removalIntent ||
      copyReplacement ||
      designCopyFallback ||
      colorReplacement ||
      addField ||
      styleFix ||
      navAdd ||
      searchAdd ||
      validationFix ||
      genericEdit ||
      affectedFiles.some((file) => Boolean(file.fullContents)) ||
      proposed.some((screen) => screen.change === "new" && Boolean(screen.route) && screen.route !== "/feature"))
  ) {
    // Code paths are the strongest signal for which captured screen to use.
    // This also maps dynamic routes like /app/sessions/[id] to a concrete
    // captured session detail state (/app/sessions/<id>).
    const rawCodeRoutes = affectedFiles
      .map((file) => routeFromAppPagePath(file.path))
      .filter((route) => route && route !== "/");
    let codeTargetState: (typeof design.states)[number] | null = null;
    for (const route of rawCodeRoutes) {
      if (route.includes("[") || route.includes(":")) {
        const prefix = route.replace(/\/\[[^\]]+\].*$/, "").replace(/\/:[^/]+.*$/, "");
        if (prefix) {
          codeTargetState =
            design.states.find(
              (state) =>
                (state.kind === "page" || state.kind === "role") &&
                typeof state.route === "string" &&
                state.route.startsWith(`${prefix}/`)
            ) ?? null;
        }
      } else {
        codeTargetState =
          design.states.find(
            (state) =>
              state.route === route && (state.kind === "page" || state.kind === "role")
          ) ?? null;
      }
      if (codeTargetState) break;
    }
    if (codeTargetState) {
      proposed = [
        {
          name: codeTargetState.name,
          route: codeTargetState.route,
          change: "changed",
          purpose: `Requested change: ${request.title}`,
          changes: acceptanceCriteria.slice(0, 4),
          states: [codeTargetState.state],
          baselineId: codeTargetState.id,
        },
      ];
      if (!affected.some((item) => item.id && item.id === codeTargetState!.id)) {
        affected.push(codeTargetState);
      }
    }
    const genericScreenTerms = new Set([
      "sign",
      "signin",
      "login",
      "logout",
      "auth",
      "page",
      "screen",
      "option",
      "component",
      "button",
      "form",
      "show",
      "display",
      "remove",
      "removed",
      "removing",
      "removal",
      "delete",
      "deleting",
      "hide",
      "disable",
      "site",
      "option",
      "options",
      "button",
      "buttons",
      "link",
      "links",
      "want",
      "navigation",
      "header",
      "footer",
      "create",
      "workspace",
      "account",
      "password",
      "email",
      "forgot",
    ]);
    // Quoted target copy from the request ("03 It arrives ...") is a strong
    // focus anchor for scrolling screenshots to the affected section.
    const quotedFocusPhrases = Array.from(
      new Set(
        (`${request.title} ${request.description}`.match(/["“]([^"”]{6,220})["”]/g) ?? []).flatMap(
          (raw) => {
            const inner = raw.slice(1, -1).trim();
            const parts = [inner, ...inner.split(/(?<=[.!?])\s+/).map((part) => part.trim())];
            return parts.filter((part) => part.length >= 6 && part.length <= 200);
          }
        )
      )
    );
    const baseFocusTerms =
      removalIntent && removalTargetTerms.length > 0
        ? removalTargetTerms
        : extractKeywords(scopeSource).filter((term) => !genericScreenTerms.has(term));
    const focusTerms = Array.from(
      new Set([...quotedFocusPhrases, ...baseFocusTerms])
    ).filter((term) => !genericScreenTerms.has(term.toLowerCase()));
    const captureBaseUrl = baselinePreviewUrl || design.previewUrl;

    // Deploy the proposed full-file code change as a persistent feature
    // playground. It stays alive for traversal and before/after capture.
    const completeFiles = affectedFiles.filter(
      (file) => typeof file.fullContents === "string" && file.fullContents.length > 0
    );
    if (repo && completeFiles.length > 0) {
      try {
        const githubToken = await getCompanyGithubToken(companyId).catch(() => null);
        if (githubToken) {
          const { ensureFeatureEnvironment } = await import("./preview-environments");
          const env = await ensureFeatureEnvironment({
            companyId,
            requestId,
            repo,
            baseSha: baseSha || "",
            githubToken,
            files: completeFiles.map((file) => ({
              path: file.path,
              contents: file.fullContents as string,
            })),
            title: request.title,
          });
          if (env?.url) {
            playgroundInfo = {
              url: env.url,
              branch: env.branch,
              commitSha: env.commitSha,
              environmentId: env.railwayEnvironmentId,
              baselineUrl: captureBaseUrl,
            };
            await db.pipelineEvent
              .create({
                data: {
                  requestId,
                  stage: "changes",
                  message: `Feature version ready at ${env.url} (${completeFiles.length} proposed file${completeFiles.length === 1 ? "" : "s"}).`,
                },
              })
              .catch(() => null);
          }
        }
      } catch (error) {
        console.warn(
          "[playground] feature environment unavailable:",
          (error as Error).message
        );
        await db.pipelineEvent
          .create({
            data: {
              requestId,
              stage: "changes",
              level: "warn",
              message: `Feature version could not be created: ${(error as Error).message}`,
            },
          })
          .catch(() => null);
      }
    }
    const runCapture = async (ge?: GenericDesignEdit) =>
      captureProposedDesignScreens({
        previewUrl: captureBaseUrl,
        screens: proposed.map((screen) => ({
          name: screen.name,
          route: screen.route,
          changes: screen.changes,
          purpose: screen.purpose,
          change: screen.change,
          baselineId: screen.baselineId,
        })),
        designSystem: {
          primary: design.designSystem?.primary,
          radius: design.designSystem?.radius,
          brand: design.designSystem?.brandName,
        },
        focusTerms: focusTerms.length > 0 ? focusTerms : scopeBase,
        removalIntent,
        replacement: captureCopyReplacement
          ? { from: captureCopyReplacement.from, to: captureCopyReplacement.to, type: "text" as const }
          : colorReplacement
            ? { from: colorReplacement.from, to: colorReplacement.to, type: "color" as const }
            : null,
        addField: addField || undefined,
        styleFix: styleFix || undefined,
        navAdd: navAdd || undefined,
        searchAdd: searchAdd || undefined,
        navScope: /\b(nav|navigation|header|footer|menu)\b/i.test(scopeSource),
        validationFix: validationFix || undefined,
        genericEdit: ge,
      }).catch(() => ({ shots: {}, beforeShots: {} }));
    let capturedDesign = await runCapture(
      !hasDeterministicCapture ? genericEdit || undefined : undefined
    );
    designShots = capturedDesign.shots ?? {};
    designBeforeShots = capturedDesign.beforeShots ?? {};
    if (
      Object.keys(designShots).length === 0 &&
      hasDeterministicCapture &&
      genericEdit
    ) {
      const homeState = design.states.find(
        (item) => item.route === "/" && (item.kind === "auth" || item.kind === "page")
      );
      // Prefer the already-resolved target screen over the model's guessed
      // genericEdit.route (which is often "/" on small copy/visual changes).
      const resolvedRoute =
        proposed.find((screen) => screen.route && screen.route !== "/")?.route ||
        (screenTarget && screenTarget.route !== "/" ? screenTarget.route : "") ||
        genericEdit.route ||
        "/";
      let state = design.states.find(
        (item) =>
          item.route === resolvedRoute &&
          (item.kind === "auth" || item.kind === "page" || item.kind === "role")
      );
      if (!state) state = homeState;
      if (state) {
        genericEdit.route = state.route;
        proposed = [
          {
            name: state.name,
            route: state.route,
            change: "changed",
            purpose: `Requested change: ${request.title}`,
            changes: acceptanceCriteria.slice(0, 4),
            states: [state.state],
            baselineId: state.id,
          },
        ];
        if (!affected.some((item) => item.id && item.id === state.id)) affected.push(state);
        if (
          state.route !== "/" &&
          homeState &&
          !proposed.some((screen) => screen.route === "/")
        ) {
          proposed.push({
            name: homeState.name,
            route: homeState.route,
            change: "changed",
            purpose: `Requested change: ${request.title}`,
            changes: acceptanceCriteria.slice(0, 4),
            states: [homeState.state],
            baselineId: homeState.id,
          });
        }
        capturedDesign = await runCapture(genericEdit);
        designShots = capturedDesign.shots ?? {};
        designBeforeShots = capturedDesign.beforeShots ?? {};
      }
    }
    // If live DOM capture produced no real visual diff, screenshot the affected
    // routes from the persisted baseline environment (Before) and the feature
    // playground (After). The playground is kept alive until cleanup.
    if (
      Object.keys(designShots).length === 0 &&
      proposed.length > 0 &&
      playgroundInfo?.url
    ) {
      try {
        const roleAccount = design.demoRoles.find((role) => role.email && role.password);
        const previewCompany = await db.company.findUnique({
          where: { id: companyId },
          select: {
            appLoginPath: true,
            appTestEmail: true,
            appTestPasswordCipher: true,
          },
        });
        const fallbackPassword = previewCompany?.appTestPasswordCipher
          ? decryptSecret(previewCompany.appTestPasswordCipher)
          : "";
        const auth = roleAccount
          ? {
              loginPath: previewCompany?.appLoginPath ?? "/login",
              email: roleAccount.email,
              password: roleAccount.password,
            }
          : previewCompany?.appTestEmail && fallbackPassword
            ? {
                loginPath: previewCompany.appLoginPath ?? "/login",
                email: previewCompany.appTestEmail,
                password: fallbackPassword,
              }
            : null;
        const branchCaptured = await captureBranchPreviewScreens({
          beforeUrl: playgroundInfo.baselineUrl || captureBaseUrl,
          afterUrl: playgroundInfo.url,
          screens: proposed.map((screen) => ({ name: screen.name, route: screen.route })),
          focusTerms: focusTerms.length > 0 ? focusTerms : scopeBase,
          auth,
        });
        designShots = branchCaptured.shots;
        designBeforeShots = branchCaptured.beforeShots;
        const routeMap = branchCaptured.routes || {};
        for (const screen of proposed) {
          const resolved = routeMap[screen.route || ""] ?? routeMap[screen.name || ""];
          if (resolved) {
            Object.assign(screen, {
              beforeRoute: resolved.before,
              afterRoute: resolved.after,
            });
          }
        }
      } catch (error) {
        console.warn("[playground] preview capture unavailable:", (error as Error).message);
      }
    }
    if (
      (copyReplacement ||
        designCopyFallback ||
        colorReplacement ||
        addField ||
        styleFix ||
        navAdd ||
        searchAdd ||
        validationFix ||
        genericEdit) &&
      proposed.length > 0
    ) {
      // For copy changes only keep screens where the old copy was actually
      // found and replaced on the live page.
      const matchingScreens = proposed.filter((screen) =>
        Boolean(designShots[screen.route] || designShots[screen.name])
      );
      if (matchingScreens.length > 0) proposed = matchingScreens;
    }
    if (Object.keys(designShots).length > 0 && proposed.length > 1) {
      const capturedScreens = proposed.filter((screen) =>
        Boolean(designShots[screen.route] || designShots[screen.name])
      );
      if (capturedScreens.length > 0) proposed = capturedScreens;
    }
    if (genericEdit && proposed.length > 1) {
      const primaryRoute = genericEdit.route || "";
      if (primaryRoute && primaryRoute !== "/" && designShots[primaryRoute]) {
        proposed = proposed.filter((screen) => screen.route === primaryRoute);
      } else if (designShots["/"]) {
        proposed = proposed.filter((screen) => screen.route === "/");
      }
    }
  }

  const baselineUml = parseJson<{ diagrams?: Array<{ id?: string; label?: string; source?: string }> }>(
    byKind.get("uml")?.dataJson,
    {}
  );
  const baselineDiagrams = (baselineUml.diagrams ?? [])
    .filter((d) => d && typeof d.source === "string")
    .map((d) => ({ id: d.id, label: d.label ?? "Diagram", kind: typeof (d as { kind?: unknown }).kind === "string" ? (d as { kind: string }).kind : undefined, source: d.source ?? "" }));
  const baselineBugsData = parseJson<{ bugs?: Array<{ title?: string; severity?: string; detail?: string; source?: string }> }>(
    byKind.get("bugs")?.dataJson,
    {}
  );
  const baselineBugs = (baselineBugsData.bugs ?? [])
    .filter((b) => b && typeof b.title === "string")
    .map((b) => ({
      title: b.title ?? "",
      severity: b.severity ?? "medium",
      detail: b.detail ?? "",
      source: b.source ?? "scan",
    }));

  const stories = request.stories.map((story) => ({
    key: story.key,
    title: story.title,
    asA: story.asA,
    iWant: story.iWant,
    soThat: story.soThat,
    acceptance: parseJson<string[]>(story.acceptance, []),
    frontend: story.frontend,
    backend: story.backend,
    ux: story.ux,
    testing: story.testing,
    size: story.size,
    files: parseJson<string[]>(story.files, []),
    playwright: story.playwright,
    qaRules: parseJson<Array<{ criterion?: string; given?: string; when?: string; then?: string }>>(
      story.qaRules,
      []
    ),
  }));

  return {
    companyId,
    requestId,
    baseSha,
    title: request.title,
    description: request.description,
    acceptanceCriteria,
    narrative,
    gherkin,
    repo,
    keywords,
    scopeKeywords: screenKeywords,
    baselinePaths,
    design,
    proposedScreens: proposed,
    affectedStates: affected,
    affectedFiles,
    baselineDesignNotes,
    planSteps,
    stories,
    diagrams: request.diagrams.map((d) => ({
      kind: d.kind,
      title: d.title,
      source: d.source,
      notes: d.notes,
    })),
    baselineDiagrams,
    baselineBugs,
    baselineTestsExcerpt: byKind.get("tests")?.content ?? "",
    planSummary: request.plan?.summary ?? "",
    methodologyNotes: baselineDesignNotes,
    designShots,
    designBeforeShots,
    notFound: removalNotFound,
    alreadyPresent,
    alreadyPresentReason,
    fallback:
      request.brd?.model === "template-fallback" ||
      request.stories.some((story) => story.model === "fallback"),
    playground: playgroundInfo,
  };
}

async function upsertChange(
  ctx: BundleContext,
  kind: FeatureChangeKind,
  payload: { summary: string; content: string; dataJson: string },
  model: string
): Promise<void> {
  const existing = await db.featureChange.findUnique({
    where: { requestId_kind: { requestId: ctx.requestId, kind } },
  });
  const version = existing ? existing.version + 1 : 1;
  const data = {
    companyId: ctx.companyId,
    kind,
    version,
    summary: payload.summary,
    content: payload.content.slice(0, 60000),
    dataJson: payload.dataJson,
    sourceSha: ctx.baseSha,
    model,
    generatedAt: new Date(),
  };
  if (existing) {
    await db.featureChange.update({ where: { id: existing.id }, data });
  } else {
    await db.featureChange.create({
      data: { ...data, requestId: ctx.requestId },
    });
  }
}

/**
 * Recompute every affected-change output and a new versioned feature demo for
 * one request. Called after the pipeline produces stories/diagrams/prototype
 * and whenever the BA/stakeholder asks to refresh the request outputs.
 */
export async function generateFeatureChanges(
  companyId: string,
  requestId: string,
  options?: { kinds?: FeatureChangeKind[]; allowCodeWithoutStories?: boolean }
): Promise<{ kinds: number; demoVersion: number }> {
  const kinds = options?.kinds ?? [...FEATURE_CHANGE_KINDS];
  const ctx = await buildBundleContext(companyId, requestId, {
    allowCodeWithoutStories: options?.allowCodeWithoutStories,
    includeDesignShots: kinds.includes("design") || kinds.includes("demo"),
    includeCodeProposal: kinds.includes("code"),
  });

  const fallbackMode = !aiReady() || ctx.fallback;
  for (const kind of kinds) {
    if (kind === "demo") continue;
    const payload = featureBundleData(ctx, kind);
    if (fallbackMode) {
      const data = parseJson<Record<string, unknown>>(payload.dataJson, {});
      data.fallback = true;
      payload.dataJson = JSON.stringify(data);
      const notice =
        "> **Draft — deterministic fallback.** No AI provider was available for this output. " +
        "It is derived from the request and the synced baseline without model review; " +
        "treat it as a starting point and verify every statement before sharing.";
      if (payload.content.startsWith("# ")) {
        const [heading, ...rest] = payload.content.split("\n");
        payload.content = `${heading}\n\n${notice}\n${rest.join("\n")}`;
      } else {
        payload.content = `${notice}\n\n${payload.content}`;
      }
    }
    const model = fallbackMode
      ? "fallback"
      : kind === "stories" && ctx.stories.length > 0
        ? "pipeline"
        : "derived";
    await upsertChange(ctx, kind, payload, model);
  }

  let demoVersion = 0;
  if (kinds.includes("demo")) {
  // Demo: baseline design snapshot + this request's proposed changes.
  const previousDemo = await db.featureDemo.findFirst({
    where: { requestId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  demoVersion = (previousDemo?.version ?? 0) + 1;
  const html = buildFeatureDemoHtml({
    requestTitle: ctx.title,
    requestDescription: ctx.description,
    version: demoVersion,
    baseSha: ctx.baseSha,
    previewUrl: ctx.design.previewUrl,
    designSystem: ctx.design.designSystem,
    baselineScreens: ctx.design.states,
    proposedScreens: ctx.proposedScreens,
    proposedShots: ctx.designShots,
    notes: ctx.affectedFiles.map(
      (file) => `${file.action === "new" ? "New" : "Update"} ${file.path} — ${file.change}`
    ),
    demoRoles: ctx.design.demoRoles,
    stories: ctx.stories.map((story) => ({
      key: story.key,
      title: story.title,
      asA: story.asA,
      iWant: story.iWant,
      soThat: story.soThat,
    })),
  });
  await db.featureDemo.create({
    data: {
      companyId,
      requestId,
      version: demoVersion,
      sourceSha: ctx.baseSha,
      summary: `Feature demo v${demoVersion} · ${ctx.proposedScreens.length} changed area${ctx.proposedScreens.length === 1 ? "" : "s"}`,
      html,
    },
  });
  await upsertChange(
    ctx,
    "demo",
    {
      summary: `Feature demo v${demoVersion} · ${ctx.proposedScreens.length} changed screen${ctx.proposedScreens.length === 1 ? "" : "s"}`,
      content: [
        `# Feature demo — ${ctx.title}`,
        "",
        `Speculative demo version ${demoVersion}, built from the baseline snapshot${ctx.baseSha ? ` at commit \`${ctx.baseSha.slice(0, 7)}\`` : ""} plus this request's intended changes.`,
        "",
        "Open the snapshot reference to compare the changed/new screens with the real baseline screenshots inside. The live branch deployment is linked separately in the Demo view; no production code was changed.",
        "",
        ...(ctx.proposedScreens.map(
          (screen) =>
            `- **${screen.name}**${screen.route ? ` (\`${screen.route}\`)` : ""} — ${screen.change === "new" ? "new" : "changed"}`
        )),
        "",
      ].join("\n"),
      dataJson: JSON.stringify({
        baseSha: ctx.baseSha,
        version: demoVersion,
        demoUrl: `/api/feature-demos/${requestId}`,
        proposedScreens: ctx.proposedScreens,
        baselineStateCount: ctx.design.states.length,
      }),
    },
    "derived"
  );
  }
  return { kinds: kinds.length, demoVersion };
}

export function featureChangeKindLabel(kind: string): string {
  switch (kind) {
    case "code":
      return "Code changes";
    case "design":
      return "Design changes";
    case "demo":
      return "Live demo";
    case "uml":
      return "UMLs";
    case "stories":
      return "User stories";
    case "tests":
      return "Tests";
    case "release":
      return "Release notes";
    case "bugs":
      return "Bugs & risks";
    default:
      return kind;
  }
}
