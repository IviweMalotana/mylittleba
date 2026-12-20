import { completeJson, aiReady, activeModel } from "../ai/text";
import { features } from "../env";
import {
  forceBranch,
  getDefaultBranch,
  getFile,
  getTree,
  putFile,
  type GhClient,
} from "../github";
import { APP_NAME, BRANCH_PREFIX } from "../brand";
import type { AgentContext, BrdResult, BuildResult, PlanResult } from "./types";

/**
 * Builder agent â€” GROUNDED in the real repo.
 *
 * When a GitHub repo + token are connected and an AI provider is configured
 * (DeepSeek is the default), it performs a real build in three grounded steps:
 *   1. List the repo's actual source files (git tree).
 *   2. Ask the configured model to pick which existing files the change lives
 *      in; read them.
 *   3. Ask the configured model for the concrete file changes and commit them
 *      to the branch.
 *
 * The branch is force-reset to the base at the start of every build, so reruns
 * start clean instead of stacking on a previous attempt's commits. Proposed
 * paths are validated against the real tree â€” editing a file that doesn't
 * exist is only allowed as an explicit new file, and is logged as such.
 */

const PICK_SYSTEM = `You are a senior engineer locating where a change should be made in an
existing codebase. You are given the request, the plan, and the repository's
actual file list. Choose the files (max 5) most likely to need reading/editing.
Only choose paths that appear in the provided file list â€” never invent paths.
Reply with a single JSON object only: { "files": string[] }`;

const BUILD_SYSTEM = `You are a senior software engineer implementing an approved change in an
existing codebase. You are given the plan, acceptance criteria, the repository's
file list, and the current contents of the most relevant files. When the BA has
validated delivery-team handoffs, they appear too: treat them as approved
requirements for the UI, copy, data, deploy and test behaviour.

Produce the MINIMAL set of file changes that satisfies the acceptance criteria,
consistent with the existing code's style and conventions.
- STRONGLY prefer editing the provided existing files.
- Only create a new file if the change genuinely requires one; if you do, its
  path must fit the repository's existing structure (see the file list).
- Never touch unrelated code.
- Before adding any user-visible text (headings, labels, copy), CHECK whether
  the same or nearly-identical text already exists in the file. If it does,
  edit the existing element instead of inserting a second, duplicate one.

Reply with a single JSON object only, matching exactly this shape:
{
  "summary": string,                      // what you changed, in 1-3 sentences
  "files": [ { "path": string, "contents": string } ]  // FULL new content per file
}
Include at most 6 files. "contents" must be the complete file, not a diff.`;

const MAX_TREE_PATHS = 400;
const MAX_CONTEXT_FILES = 5;
const MAX_CHANGED_FILES = 6;

const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|css|scss|html|json|prisma|md|py|rb|go|rs|java|vue|svelte)$/i;
const EXCLUDED = /^(node_modules|\.next|dist|build|coverage|public\/artifacts)\/|package-lock\.json$/;

export async function runBuilder(
  ctx: AgentContext,
  plan: PlanResult,
  brd: BrdResult
): Promise<BuildResult> {
  const branch = `${BRANCH_PREFIX}/${ctx.request.id.slice(0, 8)}`;

  const canBuildForReal = Boolean(ctx.githubToken && ctx.repo && features.ai && aiReady());
  if (canBuildForReal) {
    try {
      return await realBuild(ctx, plan, brd, branch);
    } catch (err) {
      await ctx.log(`Real build failed (${(err as Error).message}); falling back to stub.`);
    }
  } else {
    await ctx.log(
      "Builder running as a stub — needs a connected GitHub repo + an AI provider key to write real code."
    );
  }
  return stubBuild(ctx, branch);
}

async function realBuild(
  ctx: AgentContext,
  plan: PlanResult,
  brd: BrdResult,
  branch: string
): Promise<BuildResult> {
  const client: GhClient = { token: ctx.githubToken!, repo: ctx.repo! };
  await ctx.log(`Builder working on ${ctx.repo} branch ${branch}.`);

  // Start every build from a clean base â€” reruns must not inherit junk commits.
  const { base, baseSha } = await getDefaultBranch(client);
  await forceBranch(client, branch, baseSha);

  // Ground in the repo's REAL file list.
  const { entries, truncated } = await getTree(client, base);
  const sourceFiles = entries
    .filter((e) => e.type === "blob" && SOURCE_EXT.test(e.path) && !EXCLUDED.test(e.path))
    .map((e) => e.path);
  const treeList = prioritize(sourceFiles).slice(0, MAX_TREE_PATHS);
  await ctx.log(
    `Repo tree: ${sourceFiles.length} source file(s)${truncated ? " (tree truncated by GitHub)" : ""}.`
  );

  // The BA approved these specialist handoffs before the build was allowed to
  // start — they are instructions, not suggestions.
  const teamBlock = ctx.deliveryNotes?.trim()
    ? `\n\nValidated delivery-team handoffs (approved by the BA - implement them):\n${ctx.deliveryNotes.trim()}`
    : "";

  const diagramBlock = ctx.diagramNotes?.trim()
    ? `\n\nDiagrams for the approved brief (keep the code consistent with these; Mermaid):\n${ctx.diagramNotes.trim()}`
    : "";

  const requestBlock = `Request: ${ctx.request.title}
${ctx.request.description}

Acceptance criteria:
${brd.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}

Plan:
${plan.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}${teamBlock}${diagramBlock}`;

  // Step 1: pick the real files to read (planner guesses are only a hint).
  const pick = await completeJson({
    system: PICK_SYSTEM,
    user: `${requestBlock}

Planner's guesses (may be wrong): ${plan.files.join(", ") || "(none)"}

Repository file list:
${treeList.join("\n")}

Return the files to read as JSON.`,
    maxTokens: 400,
  });
  let chosen = (Array.isArray(pick.files) ? pick.files.map(String) : [])
    .filter((p) => sourceFiles.includes(p))
    .slice(0, MAX_CONTEXT_FILES);
  if (chosen.length === 0) {
    chosen = plan.files.filter((p) => sourceFiles.includes(p)).slice(0, MAX_CONTEXT_FILES);
  }

  const context: { path: string; contents: string }[] = [];
  for (const path of chosen) {
    const file = await getFile(client, path, base);
    if (file) context.push({ path, contents: file.contents });
  }
  await ctx.log(`Read ${context.length} file(s) for context.`, {
    files: context.map((f) => f.path),
  });

  // Step 2: generate the concrete changes, grounded in tree + real contents.
  const pathLikeValue = (value: string) =>
    !/\s/.test(value) && (value.includes("/") || /\.[a-z0-9]{1,6}$/i.test(value));
  const rawPlanFiles = plan.files.map((p) => String(p).trim()).filter(Boolean);
  const plannedPaths = rawPlanFiles
    .map((p) => p.replace(/^\.\//, "").replace(/^\/+/, ""))
    .filter((p) => pathLikeValue(p));
  const hasProsePlanFiles = rawPlanFiles.some((p) => !pathLikeValue(p));
  const allPlannedNew =
    !hasProsePlanFiles &&
    plannedPaths.length > 0 &&
    plannedPaths.every((path) => !sourceFiles.includes(path));
  let realConventionBlock = "";
  if (allPlannedNew) {
    const samples = [
      sourceFiles.find((path) => /^src\/app\/api\/.+\/route\.tsx?$/.test(path)),
      sourceFiles.find((path) => /^src\/lib\/(db|orders|offers|auth)\.ts$/.test(path)),
      sourceFiles.find((path) => /^src\/app\/\(store\)\/[^/]+\/page\.tsx$/.test(path)),
    ].filter((path): path is string => Boolean(path));
    const parts: string[] = [];
    for (const path of samples.slice(0, 3)) {
      const file = await getFile(client, path, base);
      if (file) parts.push(`=== ${path} (existing convention sample) ===\n${file.contents.slice(0, 3500)}`);
    }
    if (parts.length > 0) {
      realConventionBlock = `\n\nFollow these real repository conventions closely (database helpers, auth/session, imports, styling):\n${parts.join("\n\n")}`;
    }
  }
  const json = await completeJson(
    allPlannedNew
      ? {
          system: `You are a senior engineer adding focused new files to an existing Next.js App Router + TypeScript app. Reply with one JSON object only: { "summary": string, "files": [{ "path": string, "contents": string }] }. Use the exact planned paths. Keep each new file concise and minimal (roughly 30-90 lines, no comments or boilerplate). Follow the existing repository conventions from the samples.`,
          user: `${requestBlock}

Create these new files:
${plannedPaths.join("\n")}${realConventionBlock}

Return the file changes as JSON.`,
          maxTokens: 6000,
        }
      : {
          system: BUILD_SYSTEM,
          user: `${requestBlock}

Repository file list:
${treeList.join("\n")}

Current contents of the relevant files${context.length ? ":" : " - none could be read; be conservative."}
${context.map((f) => `\n=== ${f.path} ===\n${f.contents}`).join("\n")}

Return the file changes as JSON.`,
          maxTokens: 8000,
        }
  );

  const raw = Array.isArray(json.files)
    ? (json.files as unknown[])
        .map((f) => f as { path?: unknown; contents?: unknown })
        .filter((f) => typeof f.path === "string" && typeof f.contents === "string")
        .map((f) => ({ path: String(f.path), contents: String(f.contents) }))
    : [];
  const { accepted: proposed, rejected } = filterProposedFiles(raw, sourceFiles);
  if (rejected.length > 0) {
    await ctx.log(`Rejected ${rejected.length} unsafe proposed path(s).`, { rejected });
  }
  if (proposed.length === 0) {
    throw new Error(
      raw.length === 0
        ? "Model proposed no file changes"
        : `All proposed paths were rejected as unsafe: ${raw.map((f) => f.path).join(", ")}`
    );
  }

  // Validate against the real tree; new files are allowed but called out.
  const newFiles = proposed.filter((f) => !sourceFiles.includes(f.path)).map((f) => f.path);
  if (newFiles.length > 0) {
    await ctx.log(`Builder is creating ${newFiles.length} NEW file(s).`, { newFiles });
  }
  if (
    newFiles.length === proposed.length &&
    context.length > 0 &&
    !newFiles.every((path) => plannedPaths.includes(path))
  ) {
    // Everything new while real files were readable is likely hallucinated;
    // planned new files are allowed.
    throw new Error(
      `All proposed paths are new despite existing context (${newFiles.join(", ")}) - likely ungrounded`
    );
  }

  // Duplicate-copy guard: flag user-visible text the change ADDS to a file that
  // already displays the same (or near-identical) text â€” the kind of sloppy
  // duplication a human reviewer would reject (e.g. a second "Welcome back").
  const oldByPath = new Map(context.map((c) => [c.path, c.contents]));
  const dupWarnings: string[] = [];
  for (const f of proposed) {
    if (!sourceFiles.includes(f.path)) continue; // brand-new file â€” nothing to duplicate
    const old = oldByPath.get(f.path) ?? (await getFile(client, f.path, base))?.contents ?? "";
    if (!old) continue;
    for (const d of detectDuplicateCopy(old, f.contents)) {
      dupWarnings.push(`${f.path}: adds "${d.added}" but "${d.existing}" already exists on the page`);
    }
  }
  if (dupWarnings.length > 0) {
    await ctx.log(
      `âš ï¸ Possible duplicate copy â€” the change repeats text already on the page. Review before merge.`,
      { duplicates: dupWarnings }
    );
  }

  for (const f of proposed) {
    const existing = await getFile(client, f.path, branch);
    await putFile(client, {
      filePath: f.path,
      contents: f.contents,
      message: `${APP_NAME} build: ${ctx.request.title} (${f.path})`,
      branch,
      sha: existing?.sha,
    });
  }
  const changed = proposed.map((f) => f.path);
  await ctx.log(`Committed ${changed.length} file(s) to ${branch}.`, { files: changed });

  const baseSummary = String(json.summary ?? "").trim() || `Implemented "${ctx.request.title}".`;
  const summary = dupWarnings.length
    ? `${baseSummary}\n\nâš ï¸ Possible duplicate copy: ${dupWarnings.join("; ")}`
    : baseSummary;
  const diff = [
    `Committed ${changed.length} file(s) to \`${branch}\` (by ${activeModel()}):`,
    ...changed.map((p) => `- ${p}`),
    "",
    summary,
  ].join("\n");

  return { branch, summary, diff, committed: true, filesChanged: changed };
}

/**
 * Propose real file edits for a request without committing them. Reuses the
 * same grounded pick/read/generate flow as the builder so the request proposal
 * can show actual before/after code for additive and behavioural changes.
 */
export async function proposeCodeEdits(input: {
  token: string;
  repo: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  planSummary: string;
  planSteps: string[];
  planFiles: string[];
}): Promise<{ summary: string; files: Array<{ path: string; contents: string }> }> {
  const client: GhClient = { token: input.token, repo: input.repo };
  const { base } = await getDefaultBranch(client);
  const { entries } = await getTree(client, base);
  const sourceFiles = entries
    .filter((e) => e.type === "blob" && SOURCE_EXT.test(e.path) && !EXCLUDED.test(e.path))
    .map((e) => e.path);
  const treeList = prioritize(sourceFiles).slice(0, 220);
  const requestBlock = `Request: ${input.title}
${input.description}

Acceptance criteria:
${input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}

Plan:
${input.planSummary}
${input.planSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;

  const pick = await completeJson({
    system: PICK_SYSTEM,
    user: `${requestBlock}

Planner's guesses: ${input.planFiles.join(", ") || "(none)"}

Repository file list:
${treeList.join("\n")}

Return the files to read as JSON.`,
    maxTokens: 400,
  });
  let chosen = (Array.isArray(pick.files) ? pick.files.map(String) : [])
    .filter((p) => sourceFiles.includes(p))
    .slice(0, MAX_CONTEXT_FILES);
  if (chosen.length === 0) {
    chosen = input.planFiles
      .filter((p) => sourceFiles.includes(p))
      .slice(0, MAX_CONTEXT_FILES);
  }
  const context: Array<{ path: string; contents: string }> = [];
  for (const path of chosen) {
    const file = await getFile(client, path, base);
    if (file) context.push({ path, contents: file.contents });
  }

  const pathLike = (value: string) =>
    !/\s/.test(value) && (value.includes("/") || /\.[a-z0-9]{1,6}$/i.test(value));
  const rawInputPlanFiles = input.planFiles.map((path) => String(path).trim()).filter(Boolean);
  const plannedFilesClean = rawInputPlanFiles
    .map((path) => path.replace(/^\.\//, "").replace(/^\/+/, ""))
    .filter((path) => path && pathLike(path));
  const hasProseInputPlanFiles = rawInputPlanFiles.some((p) => !pathLike(p));
  const allPlannedNew =
    !hasProseInputPlanFiles &&
    plannedFilesClean.length > 0 &&
    plannedFilesClean.every((path) => !sourceFiles.includes(path));
  const allNewRequest =
    /\b(add|new|create)\b/i.test(`${input.title} ${input.description}`) &&
    /\b(page|screen|dashboard|feature|module|section)\b/i.test(`${input.title} ${input.description}`);
  const useNewFilePrompt =
    allPlannedNew || (plannedFilesClean.length === 0 && allNewRequest);
  let conventionBlock = "";
  if (useNewFilePrompt) {
    const samples = [
      sourceFiles.find((path) => /^src\/app\/api\/.+\/route\.tsx?$/.test(path) && path !== "src/app/api/requirements/route.ts"),
      sourceFiles.find((path) => /^src\/lib\/(db|orders|offers|auth)\.ts$/.test(path)),
      sourceFiles.find((path) => /^src\/app\/\(store\)\/[^/]+\/page\.tsx$/.test(path)),
    ].filter((path): path is string => Boolean(path));
    const parts: string[] = [];
    for (const path of samples.slice(0, 3)) {
      const file = await getFile(client, path, base);
      if (file) {
        parts.push(`=== ${path} (existing convention sample) ===\n${file.contents.slice(0, 2600)}`);
      }
    }
    if (parts.length > 0) {
      conventionBlock = `\n\nFollow these real repository conventions closely (database helpers, auth/session, imports, styling):\n${parts.join("\n\n")}`;
    }
    if (!allPlannedNew) {
      const routeExamples = sourceFiles
        .filter((path) => /^src\/app\/[^/]+\/.+\/page\.tsx$/.test(path) || /^src\/app\/api\/.+\/route\.ts$/.test(path))
        .slice(0, 8);
      if (routeExamples.length > 0) {
        conventionBlock += `\n\nExample existing route paths to match structure:\n${routeExamples.join("\n")}`;
      }
    }
  }
  const newFileBlock = `Request: ${input.title}
${input.description}

Acceptance criteria:
${input.acceptanceCriteria.slice(0, 4).map((c, i) => `${i + 1}. ${c}`).join("\n") || "(none)"}

Plan summary: ${input.planSummary || input.title}`;
  const json = useNewFilePrompt
    ? await completeJson({
        system: `You are a senior engineer adding focused new files to an existing Next.js App Router + TypeScript app. Reply with one JSON object only: { "summary": string, "files": [{ "path": string, "contents": string }] }. ${allPlannedNew ? "Use the exact planned paths." : "Choose the new file path(s) yourself following the repository's App Router structure (page.tsx + api route where relevant)."} Return at most 3 files: the page, one small client component if needed, and one API route. Keep each new file concise and minimal (roughly 30-90 lines, no comments or boilerplate). Use the existing repository conventions from the samples rather than inventing new libraries or storage. Respond with the JSON object only; do not reason in the output.`,
        user: `${newFileBlock}

${allPlannedNew ? `Create these new files:\n${plannedFilesClean.join("\n")}` : "Create the new page and supporting API file(s)."}${conventionBlock}

Return the JSON now.`,
        maxTokens: 8000,
      })
    : await completeJson({
        system: `${BUILD_SYSTEM}

Proposal mode: keep the reply compact so it fits comfortably in one response.
- For existing files, keep unchanged code exactly as it was and limit edits to what the request needs.
- For new files, write a focused minimal implementation (aim for 60-120 lines per file, no boilerplate comments).
- Return at most 4 files.`,
        user: `${requestBlock}

Repository file list:
${treeList.join("\n")}

Current contents of the relevant files${context.length ? ":" : " - none could be read; be conservative."}
${context.map((f) => `\n=== ${f.path} ===\n${f.contents}`).join("\n")}

Return the file changes as JSON.`,
        maxTokens: 8000,
      });
  const raw = Array.isArray(json.files)
    ? (json.files as unknown[])
        .map((f) => f as { path?: unknown; contents?: unknown })
        .filter((f) => typeof f.path === "string" && typeof f.contents === "string")
        .map((f) => ({ path: String(f.path), contents: String(f.contents) }))
    : [];
  const { accepted } = filterProposedFiles(raw, sourceFiles);
  return {
    summary: String(json.summary ?? "").trim() || `Implement "${input.title}".`,
    files: accepted,
  };
}

/**
 * Validate proposed file paths against the REAL repo tree.
 *
 * A path that exists in the tree is always acceptable â€” including Next.js
 * route-group paths like `src/app/(auth)/login/page.tsx` (an earlier regex
 * guard rejected any parentheses and silently discarded correct edits).
 * A new path is acceptable only if it looks like a sane relative repo path.
 */
export function filterProposedFiles(
  proposed: { path: string; contents: string }[],
  sourceFiles: string[]
): { accepted: { path: string; contents: string }[]; rejected: string[] } {
  const existing = new Set(sourceFiles);
  const saneNewPath = (p: string) =>
    !/\s/.test(p) &&
    !p.includes("..") &&
    !p.startsWith("/") &&
    /^[\w\-./()[\]@]+$/.test(p) &&
    /\.[a-z0-9]+$/i.test(p.split("/").pop() ?? ""); // real files have extensions

  const accepted: { path: string; contents: string }[] = [];
  const rejected: string[] = [];
  for (const f of proposed) {
    if (existing.has(f.path) || saneNewPath(f.path)) accepted.push(f);
    else rejected.push(f.path);
  }
  return { accepted: accepted.slice(0, MAX_CHANGED_FILES), rejected };
}

// --- Duplicate-copy detection (pure, unit-tested) ---

/** Extract user-visible JSX text nodes from source (`>text<`), normalized-ready. */
export function extractVisibleText(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/>([^<>{}]+)</g)) {
    const t = m[1].replace(/\s+/g, " ").trim();
    if (t.length >= 3 && /[a-zA-Z]/.test(t)) out.push(t);
  }
  return out;
}

/** Normalize copy for comparison: lowercase, collapse spaces, drop edge punctuation. */
function normalizeCopy(t: string): string {
  return t
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s.,!?;:"'â€”â€“-]+|[\s.,!?;:"'â€”â€“-]+$/g, "")
    .trim();
}

function countBy(items: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) m.set(it, (m.get(it) ?? 0) + 1);
  return m;
}

export interface DuplicateCopy {
  added: string; // the near-identical text the change introduces
  existing: string; // the text already present in the old file
}

/**
 * Detect user-visible text the new version ADDS that duplicates (exactly or
 * nearly) text already present in the old version. Catches the "second Welcome
 * back" class of regression where a copy request is fulfilled by inserting a new
 * element instead of noticing the phrase already renders on the page.
 *
 * "Added" = a normalized phrase that occurs more times in the new file than the
 * old. "Near-identical" = normalized-equal, or one phrase contains the other
 * (guarded by a min length so short words don't false-positive).
 */
export function detectDuplicateCopy(oldSrc: string, newSrc: string): DuplicateCopy[] {
  const oldTexts = extractVisibleText(oldSrc);
  const newTexts = extractVisibleText(newSrc);
  const oldNormList = oldTexts.map(normalizeCopy).filter(Boolean);
  const oldCounts = countBy(oldNormList);
  const newCounts = countBy(newTexts.map(normalizeCopy).filter(Boolean));
  const oldOriginalByNorm = new Map<string, string>();
  oldTexts.forEach((t) => {
    const n = normalizeCopy(t);
    if (n && !oldOriginalByNorm.has(n)) oldOriginalByNorm.set(n, t);
  });

  const seen = new Set<string>();
  const out: DuplicateCopy[] = [];
  // Near-identical: exactly equal after normalization, or one fully contains the
  // other AND the shorter is most of the longer (so a whole sentence doesn't
  // "match" a short phrase like "sign in" embedded in it).
  const near = (a: string, b: string) => {
    if (a === b) return true;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return long.includes(short) && short.length >= 8 && short.length >= 0.8 * long.length;
  };

  for (const [norm, count] of newCounts) {
    if (seen.has(norm)) continue;
    const addedInstances = count - (oldCounts.get(norm) ?? 0);
    if (addedInstances <= 0) continue; // not newly added text
    // Find an existing (old) phrase this duplicates â€” but only when that phrase
    // is still RETAINED in the new file. If the old phrase was replaced/edited
    // away (its count dropped), the new text is an edit, not a duplicate.
    for (const [oldNorm, oldOriginal] of oldOriginalByNorm) {
      if (norm === oldNorm && addedInstances <= 0) continue;
      const oldCount = oldCounts.get(oldNorm) ?? 0;
      const retained = oldCount > 0 && (newCounts.get(oldNorm) ?? 0) >= oldCount;
      if (retained && near(norm, oldNorm)) {
        const added = [...newTexts].find((t) => normalizeCopy(t) === norm) ?? norm;
        out.push({ added, existing: oldOriginal });
        seen.add(norm);
        break;
      }
    }
  }
  return out;
}

/** Put likely-app code first so a capped list keeps the important paths. */
function prioritize(paths: string[]): string[] {
  const score = (p: string) =>
    p.startsWith("src/") || p.startsWith("app/") || p.startsWith("pages/")
      ? 0
      : p.startsWith("lib/") || p.startsWith("components/")
        ? 1
        : 2;
  return [...paths].sort((a, b) => score(a) - score(b) || a.localeCompare(b));
}

function stubBuild(ctx: AgentContext, branch: string): BuildResult {
  const diff = `diff --git a/CHANGES.md b/CHANGES.md
new file mode 100644
--- /dev/null
+++ b/CHANGES.md
@@ -0,0 +1,3 @@
+# ${ctx.request.title}
+
+Implemented per approved acceptance criteria (builder stub).`;
  return {
    branch,
    summary: `Applied the plan on ${branch}. (Builder stub — no real code changes.)`,
    diff,
    committed: false,
    stubbed: true,
    filesChanged: [],
  };
}
