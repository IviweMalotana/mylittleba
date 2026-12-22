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
      if (!file) continue;
      // Always show the real export names even when the file is long: models
      // otherwise invent imports such as `getSession` and the preview build fails.
      const exportLines = file.contents
        .split(/\r?\n/)
        .filter((line) => /^export\s/.test(line.trim()))
        .slice(0, 60)
        .join("\n");
      parts.push(
        `=== ${path} (existing convention sample) ===\n` +
          (exportLines ? `Available exports (import only these names):\n${exportLines}\n\n` : "") +
          file.contents.slice(0, 5000)
      );
    }
    if (parts.length > 0) {
      realConventionBlock = `\n\nFollow these real repository conventions closely (database helpers, auth/session, imports, styling):\n${parts.join("\n\n")}`;
    }
  }
  const json = await completeJson(
    allPlannedNew
      ? {
          system: `You are a senior engineer adding focused new files to an existing Next.js App Router + TypeScript app. Reply with one JSON object only: { "summary": string, "files": [{ "path": string, "contents": string }] }. Use the exact planned paths. Keep each new file concise and minimal (roughly 30-90 lines, no comments or boilerplate). Follow the existing repository conventions from the samples. Only import symbols that are explicitly exported by the provided samples or context — never invent names such as getSession.`,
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
  targetFilePath?: string;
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

  // If the request names an existing screen (e.g. "sessions page"), make sure
  // the real page file is in context and map guessed sibling paths into that
  // real route directory instead of creating a parallel route.
  const requestWords = `${input.title} ${input.description}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4);
  const existingRoutePage =
    sourceFiles
      .filter((file) => /\/page\.tsx?$/.test(file))
      .find((file) =>
        requestWords.some((word) => file.toLowerCase().split("/").slice(0, -1).includes(word))
      ) ?? null;
  const existingRouteDir = existingRoutePage
    ? existingRoutePage.slice(0, existingRoutePage.lastIndexOf("/") + 1)
    : "";
  const existingRouteSegment = existingRoutePage
    ? existingRoutePage.split("/").slice(-2, -1)[0]
    : "";
  const dirRewrites: Array<[string, string]> = [];
  if (existingRoutePage && existingRouteSegment) {
    dirRewrites.push([`src/app/${existingRouteSegment}/`, existingRouteDir]);
  }
  const existingPageSuffix = (path: string) => path.split("/").slice(-2).join("/");
  const forcedPageTarget =
    input.targetFilePath && sourceFiles.includes(input.targetFilePath)
      ? input.targetFilePath
      : "";
  const mapProposedPath = (rawPath: string): string => {
    let path = rawPath.replace(/^\.\//, "").replace(/^\/+/, "").trim();
    if (!path || /\s/.test(path)) return path;
    if (forcedPageTarget && /\/page\.tsx?$/.test(path) && !sourceFiles.includes(path)) {
      const plannedDir = path.slice(0, path.lastIndexOf("/") + 1);
      const targetDir = forcedPageTarget.slice(0, forcedPageTarget.lastIndexOf("/") + 1);
      if (!dirRewrites.some(([fromDir]) => fromDir === plannedDir)) {
        dirRewrites.push([plannedDir, targetDir]);
      }
      path = forcedPageTarget;
    }
    if (/\/page\.tsx?$/.test(path) && !sourceFiles.includes(path)) {
      const suffix = existingPageSuffix(path);
      const match = sourceFiles
        .filter((file) => /\/page\.tsx?$/.test(file) && existingPageSuffix(file) === suffix)
        .sort((a, b) => a.length - b.length)[0];
      if (match) {
        const plannedDir = path.slice(0, path.lastIndexOf("/") + 1);
        const existingDir = match.slice(0, match.lastIndexOf("/") + 1);
        if (!dirRewrites.some(([fromDir]) => fromDir === plannedDir)) {
          dirRewrites.push([plannedDir, existingDir]);
        }
        path = match;
      }
    }
    for (const [fromDir, toDir] of dirRewrites) {
      if (path.startsWith(fromDir)) {
        path = path.replace(fromDir, toDir);
        break;
      }
    }
    return path;
  };
  const targetFilePath =
    input.targetFilePath && sourceFiles.includes(input.targetFilePath)
      ? input.targetFilePath
      : existingRoutePage ?? "";
  const mappedPlanFiles: string[] = [];
  for (const rawPath of input.planFiles.map(String)) {
    const path = mapProposedPath(rawPath);
    if (path) mappedPlanFiles.push(path);
  }
  if (targetFilePath && !mappedPlanFiles.includes(targetFilePath)) {
    mappedPlanFiles.unshift(targetFilePath);
  }
  if (targetFilePath && !chosen.includes(targetFilePath) && chosen.length < MAX_CONTEXT_FILES) {
    chosen.push(targetFilePath);
  }
  const schemaPath = sourceFiles.find((path) => /^prisma\/schema\.prisma$/.test(path));
  if (
    schemaPath &&
    /\b(archive|archived|invite|invites|field|column|table|model|store|save|duplicate|copy|recent|activity|history|template|record|status|filter|search)\b/i.test(
      `${input.title} ${input.description}`
    ) &&
    !chosen.includes(schemaPath)
  ) {
    if (chosen.length >= MAX_CONTEXT_FILES) chosen.pop();
    chosen.push(schemaPath);
  }
  if (chosen.length === 0) {
    chosen = mappedPlanFiles.filter((p) => sourceFiles.includes(p)).slice(0, MAX_CONTEXT_FILES);
  } else {
    for (const planPath of mappedPlanFiles) {
      if (sourceFiles.includes(planPath) && !chosen.includes(planPath) && chosen.length < MAX_CONTEXT_FILES) {
        chosen.push(planPath);
      }
    }
  }
  if (existingRoutePage && !chosen.includes(existingRoutePage) && chosen.length < MAX_CONTEXT_FILES) {
    chosen.push(existingRoutePage);
  }
  const context: Array<{ path: string; contents: string }> = [];
  for (const path of chosen) {
    const file = await getFile(client, path, base);
    if (file) context.push({ path, contents: file.contents });
  }

  const pathLike = (value: string) =>
    !/\s/.test(value) && (value.includes("/") || /\.[a-z0-9]{1,6}$/i.test(value));
  const rawInputPlanFiles = mappedPlanFiles.filter(Boolean);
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
  // Large multi-file + schema changes cannot fit in a single JSON response:
  // the model truncates the schema or omits files. Run those through the
  // multi-pass path (plan + schema delta, then one file per call) and only use
  // the fast single-pass prompt for smaller edits.
  const schemaIntent = Boolean(schemaPath) && (
    mappedPlanFiles.some((path) => path === schemaPath) ||
    /\b(archive|archived|invite|invites|field|column|table|model|store|duplicate|copy|pending|role|roles|membership|permission|permissions|notification|notifications|billing|subscription|payment|refund|credit|minutes|usage|deleted|password|token|expires?|enabled|disabled|category|categories|tag|tags|assignee|assign|priority|due|completed|complete|pinned|favorite|starred)\b/i.test(
      `${input.title} ${input.description}`
    )
  );
  const multiPassReason =
    schemaIntent || useNewFilePrompt || plannedFilesClean.length > 1 || allNewRequest
      ? "complex"
      : "";
  let json: Record<string, unknown> | null = null;
  let multiPassFailure: unknown = null;
  if (multiPassReason) {
    try {
      const multi = await proposeMultiPass({
        client,
        base,
        sourceFiles,
        treeList,
        requestBlock,
        input,
        context,
        schemaPath: schemaPath || "",
        allPlannedNew,
        plannedFilesClean,
        mapProposedPath,
        targetFilePath,
        existingRoutePage,
        conventionBlock,
      });
      if (multi.files.length > 0) {
        return { summary: multi.summary, files: multi.files };
      }
    } catch (error) {
      multiPassFailure = error;
      console.warn("[builder] multi-pass proposal failed, trying single-pass:", (error as Error).message);
    }
  }
  try {
    json = useNewFilePrompt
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
- If the change needs new database fields or tables, update prisma/schema.prisma in the same response.
- Return at most 4 files.`,
          user: `${requestBlock}

Repository file list:
${treeList.join("\n")}

Current contents of the relevant files${context.length ? ":" : " - none could be read; be conservative."}
${context.map((f) => `\n=== ${f.path} ===\n${f.contents}`).join("\n")}

Return the file changes as JSON.`,
          maxTokens: 8000,
        });
  } catch (error) {
    if (multiPassFailure) {
      throw new Error(
        `Code proposal failed: ${(multiPassFailure as Error).message}; fallback: ${(error as Error).message}`
      );
    }
    throw error;
  }
  const raw = Array.isArray(json.files)
    ? (json.files as unknown[])
        .map((f) => f as { path?: unknown; contents?: unknown })
        .filter((f) => typeof f.path === "string" && typeof f.contents === "string")
        .map((f) => ({ path: String(f.path), contents: String(f.contents) }))
    : [];
  // Normalize model-chosen paths too (covers the new-file prompt branch): map
  // guessed page paths to real routes, then remap siblings into that directory.
  const rawMapped = raw
    .map((file) => ({ ...file, path: mapProposedPath(file.path) }))
    .map((file) => ({ ...file, path: mapProposedPath(file.path) }));
  const { accepted } = filterProposedFiles(rawMapped, sourceFiles);
  const loadBaseFile = (path: string) => getFile(client, path, base).then((file) => file?.contents ?? "");
  const repaired = await repairInventedImports(accepted, {
    sourceFiles,
    loadFile: loadBaseFile,
    proposedFiles: accepted,
  });
  const importErrors = await validateLocalImports(repaired, {
    sourceFiles,
    loadFile: loadBaseFile,
    proposedFiles: repaired,
  });
  if (importErrors.size > 0) {
    const details = Array.from(importErrors.entries())
      .map(([file, errs]) => `${file}: ${errs.map((e) => e.message).join(", ")}`)
      .join("; ");
    throw new Error(`Generated code has invalid local imports: ${details}`);
  }
  const schemaFile = repaired.find((file) => file.path === schemaPath);
  if (schemaFile) {
    const missing = repaired.flatMap((file) =>
      file.path === schemaPath ? [] : findUnknownPrismaFields(file.contents, schemaFile.contents)
    );
    if (missing.length > 0) {
      throw new Error(
        `Generated code references missing Prisma fields: ${Array.from(
          new Set(missing.map((item) => `${item.model}.${item.field}`))
        ).join(", ")}`
      );
    }
  }
  return {
    summary: String(json.summary ?? "").trim() || `Implement "${input.title}".`,
    files: repaired,
  };
}

/**
 * Deterministically repair imports that name a symbol the target module does
 * not export (the model sometimes invents `getSession` when the codebase's auth
 * helper is `getCurrentUser`). Without this the preview branch fails at build
 * time before a BA can ever click through it.
 */
export async function repairInventedImports(
  files: { path: string; contents: string }[],
  options: {
    sourceFiles: string[];
    loadFile: (path: string) => Promise<string>;
    proposedFiles?: { path: string; contents: string }[];
  }
): Promise<{ path: string; contents: string }[]> {
  const proposedContents = new Map(
    (options.proposedFiles ?? []).map((file) => [file.path, file.contents])
  );
  const existing = new Set([...options.sourceFiles, ...proposedContents.keys()]);
  const cache = new Map<string, string>(proposedContents);
  const read = async (path: string) => {
    if (!cache.has(path)) cache.set(path, (await options.loadFile(path).catch(() => "")) ?? "");
    return cache.get(path)!;
  };
  const resolve = (fromPath: string, spec: string): string[] => {
    let base = spec;
    if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
    else if (spec.startsWith(".")) {
      const dir = fromPath.split("/").slice(0, -1);
      for (const part of spec.split("/")) {
        if (part === ".") continue;
        if (part === "..") dir.pop();
        else dir.push(part);
      }
      base = dir.join("/");
    } else return [];
    base = base.replace(/\.(tsx?|jsx?)$/, "");
    return [`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}/index.ts`, `${base}/index.tsx`];
  };
  const exportsOf = (contents: string): Set<string> => {
    const names = new Set<string>();
    for (const m of contents.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z0-9_$]+)/g)) {
      names.add(m[1]);
    }
    for (const m of contents.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(",")) {
        const pieces = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
        const exported = (pieces[1] ?? pieces[0] ?? "").trim();
        if (exported) names.add(exported);
      }
    }
    if (/export\s+default\b/.test(contents)) names.add("default");
    return names;
  };
  const repairName = (missing: string, exports: Set<string>): string => {
    const candidates = Array.from(exports).filter((name) => name !== "default");
    if (/session|auth|user/i.test(missing)) {
      for (const preferred of ["getCurrentUser", "requireUser", "readSession", "getCurrentUserForSession", "getCurrentUserFromRequest"]) {
        if (exports.has(preferred)) return preferred;
      }
      const semantic = candidates.find((name) => /(user|session)/i.test(name));
      if (semantic) return semantic;
    }
    const fuzzy = candidates.find((name) => name.toLowerCase() === missing.toLowerCase());
    return fuzzy ?? "";
  };

  const authPath =
    options.sourceFiles.find((path) => /^src\/lib\/(auth|session)\.ts$/.test(path)) ?? "";
  const authExports = authPath ? exportsOf(await read(authPath)) : new Set<string>();
  const authSpecifier = () => "@/lib/auth";
  const output: { path: string; contents: string }[] = [];
  for (const file of files) {
    let contents = file.contents;
    let importsUserHelper = false;
    const imports = Array.from(contents.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["'];?/g));
    for (const match of imports) {
      const originalSpec = match[2];
      // Only repair local imports. Never touch package imports like react/next.
      if (!originalSpec.startsWith("@/") && !originalSpec.startsWith(".")) continue;
      const rawNames = match[1]
        .split(",")
        .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "")
        .filter(Boolean);
      let spec = originalSpec;
      let candidates = resolve(file.path, spec);
      let target = candidates.find((candidate) => existing.has(candidate));
      if (target && authPath && target !== authPath) {
        const targetExports = exportsOf(await read(target));
        const missing = rawNames.filter((name) => !targetExports.has(name));
        if (missing.length > 0 && missing.some((name) => authExports.has(name) || /session|auth|user/i.test(name))) {
          // Some helpers (e.g. createSession, requireUser) live in auth.ts, not
          // in the module the model guessed. Re-point the whole import when
          // auth.ts provides the missing names or their canonical replacement.
          if (missing.every((name) => authExports.has(name) || repairName(name, authExports))) {
            spec = authSpecifier();
            candidates = resolve(file.path, spec);
            target = authPath;
          }
        }
      }
      if (!target && authPath && rawNames.length > 0) {
        // Non-existent local module (e.g. @/components/getCurrentUser or
        // @/lib/guards) whose symbols are actually exported by auth.ts.
        const canResolveWithAuth = rawNames.every(
          (name) => authExports.has(name) || Boolean(repairName(name, authExports))
        );
        if (
          canResolveWithAuth &&
          (/\/(auth|guards|session|getCurrentUser|currentUser)$/i.test(originalSpec) ||
            rawNames.some((name) => authExports.has(name)))
        ) {
          spec = authSpecifier();
          candidates = resolve(file.path, spec);
          target = authPath;
        }
      }
      if (!target) continue;
      const targetContents = await read(target);
      const exports = exportsOf(targetContents);
      if (exports.size === 0) continue;
      let changed = false;
      const rebuiltParts = match[1]
        .split(",")
        .map((rawPart) => {
          const part = rawPart.trim();
          if (!part) return "";
          const isType = /^type\s+/.test(part);
          const body = part.replace(/^type\s+/, "");
          const [imported, alias] = body.split(/\s+as\s+/).map((s) => s.trim());
          if (!imported || exports.has(imported)) {
            if (imported === "getCurrentUser") importsUserHelper = true;
            return part;
          }
          const replacement = repairName(imported, exports);
          if (!replacement) return part;
          changed = true;
          if (replacement === "getCurrentUser") importsUserHelper = true;
          if (!alias) {
            contents = contents.replace(new RegExp(`\\b${imported.replace(/[$]/g, "\\$")}\\b`, "g"), replacement);
          }
          return `${isType ? "type " : ""}${replacement}${alias ? ` as ${alias}` : ""}`;
        })
        .filter(Boolean);
      // Dedupe `getCurrentUser, type getCurrentUser`: keep the value import.
      const seenImportNames = new Set<string>();
      const deduped = rebuiltParts.filter((part) => {
        const body = part.replace(/^type\s+/, "");
        const imported = body.split(/\s+as\s+/)[0]?.trim() ?? "";
        if (!imported) return false;
        if (seenImportNames.has(imported)) return false;
        seenImportNames.add(imported);
        return true;
      });
      const rebuilt = deduped.join(", ");
      if (changed || spec !== originalSpec || rebuilt !== match[1].trim()) {
        const nextImport = `import { ${rebuilt} } from "${spec}";`;
        contents = contents.replace(match[0], nextImport);
      }
    }
    // Property grounding: getCurrentUser() returns CurrentUser with `id`, not
    // `userId`. Repair the common `.userId` access after mapping getSession.
    if (importsUserHelper) {
      contents = contents.replace(/\.userId\b/g, ".id");
    }
    output.push({ path: file.path, contents });
  }
  return output;
}

// --- Multi-pass proposal helpers (schema delta + per-file generation) ---

type ProposedFile = { path: string; contents: string };

export interface PrismaModelInfo {
  name: string;
  fields: Map<string, { raw: string; type: string; isList: boolean }>;
}

export interface SchemaDelta {
  schema?: string;
  addFields?: Array<{
    model?: string;
    field?: string;
    name?: string;
    type?: string;
    definition?: string;
    line?: string;
    value?: string;
  }>;
  updateFields?: Array<{
    model?: string;
    field?: string;
    name?: string;
    type?: string;
    definition?: string;
    line?: string;
    value?: string;
  }>;
  removeFields?: Array<{ model?: string; field?: string }>;
  addModels?: Array<{ name?: string; definition?: string; body?: string }>;
}

/** Parse top-level Prisma models and their field names/types from schema text. */
export function parsePrismaSchema(schema: string): Map<string, PrismaModelInfo> {
  const models = new Map<string, PrismaModelInfo>();
  const modelRe = /\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = modelRe.exec(schema))) {
    const name = match[1];
    const open = schema.indexOf("{", match.index + match[0].length - 1);
    if (open < 0) continue;
    let depth = 0;
    let close = -1;
    for (let i = open; i < schema.length; i++) {
      const ch = schema[i];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close < 0) continue;
    const body = schema.slice(open + 1, close);
    const info: PrismaModelInfo = { name, fields: new Map() };
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.replace(/\/\/.*$/, "").trim();
      if (!line || line.startsWith("@") || line.startsWith("///")) continue;
      const fieldMatch = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?/);
      if (!fieldMatch) continue;
      info.fields.set(fieldMatch[1], {
        raw: line,
        type: fieldMatch[2],
        isList: Boolean(fieldMatch[3]),
      });
    }
    models.set(name, info);
    modelRe.lastIndex = close + 1;
  }
  return models;
}

function modelBlockRange(schema: string, name: string): { open: number; close: number } | null {
  const re = new RegExp(`\\bmodel\\s+${name}\\s*\\{`);
  const match = re.exec(schema);
  if (!match) return null;
  const open = schema.indexOf("{", match.index + match[0].length - 1);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < schema.length; i++) {
    if (schema[i] === "{") depth++;
    else if (schema[i] === "}") {
      depth--;
      if (depth === 0) return { open, close: i };
    }
  }
  return null;
}

function fieldNameOfDefinition(definition: string): string {
  const trimmed = definition.replace(/\/\/.*$/, "").trim();
  const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+[A-Za-z_][A-Za-z0-9_]*(?:\[\])?\??/);
  return match?.[1] ?? "";
}

/**
 * Deterministically apply a model-authored schema delta to the existing
 * schema. Additive only: never rewrites or drops existing models/fields, so a
 * truncated or malformed model answer cannot corrupt the schema. Also adds
 * missing opposite relation fields so Prisma validates relation pairs.
 */
export function applySchemaDelta(
  baseSchema: string,
  delta: SchemaDelta | null | undefined
): { schema: string; changed: boolean; errors: string[] } {
  if (!delta || typeof delta !== "object") return { schema: baseSchema, changed: false, errors: [] };
  const errors: string[] = [];
  const baseModels = parsePrismaSchema(baseSchema);

  // The model occasionally replies with the full updated schema instead of a
  // delta. Accept only if it keeps every existing model and is not truncated.
  if (typeof delta.schema === "string" && delta.schema.trim().length > 0) {
    const candidate = delta.schema.trim();
    const parsed = parsePrismaSchema(candidate);
    let braceBalance = 0;
    for (const ch of candidate) {
      if (ch === "{") braceBalance++;
      else if (ch === "}") braceBalance--;
    }
    const keepsAll =
      candidate.includes("model ") &&
      !candidate.includes("```") &&
      braceBalance === 0 &&
      Array.from(baseModels.keys()).every((name) => parsed.has(name)) &&
      candidate.length >= baseSchema.length - 200;
    if (keepsAll) {
      const ensured = ensureRelationBackReferences(candidate);
      return {
        schema: ensured.schema,
        changed: ensured.schema !== baseSchema,
        errors: ensured.errors,
      };
    }
    errors.push("full schema response was truncated or dropped existing models");
  }

  let schema = baseSchema;
  let changed = false;
  const addFields = Array.isArray(delta.addFields) ? delta.addFields : [];
  const updateFields = Array.isArray(delta.updateFields) ? delta.updateFields : [];
  const removeFields = Array.isArray(delta.removeFields) ? delta.removeFields : [];
  const addModels = Array.isArray(delta.addModels) ? delta.addModels : [];

  const normalizeFieldDefinition = (item: {
    definition?: unknown;
    field?: unknown;
    line?: unknown;
    value?: unknown;
    name?: unknown;
    type?: unknown;
  }): string => {
    let definition = String(
      item.definition ?? item.field ?? item.line ?? item.value ?? ""
    ).trim();
    const type = item.type === undefined ? "" : String(item.type).trim();
    if (type && definition && !/\s/.test(definition)) {
      definition = `${definition} ${type}`;
    } else if (!definition && item.name) {
      definition = `${String(item.name).trim()}${type ? ` ${type}` : ""}`;
    }
    return definition
      .replace(/\r/g, "")
      .replace(/```[a-z]*\n?|```/gi, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => Boolean(line) && !line.startsWith("//"))
      .join("\n")
      .trim();
  };

  const replaceFieldLine = (model: string, field: string, definition: string): boolean => {
    const range = modelBlockRange(schema, model);
    if (!range) return false;
    const block = schema.slice(range.open + 1, range.close);
    const lines = block.split(/\r?\n/);
    const index = lines.findIndex((line) => new RegExp(`^\\s*${field}\\s`).test(line));
    if (index < 0) return false;
    const cleanDefinition = definition
      .replace(/```[a-z]*\n?|```/gi, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0];
    if (!cleanDefinition) return false;
    const indent = lines[index].match(/^\s*/)?.[0] ?? "  ";
    lines[index] = `${indent}${cleanDefinition}`;
    schema = schema.slice(0, range.open + 1) + lines.join("\n") + schema.slice(range.close);
    return true;
  };

  for (const item of updateFields) {
    if (!item || typeof item !== "object") continue;
    const model = String(item.model ?? "").trim();
    const field = String(item.field ?? item.name ?? "").trim();
    const definition = normalizeFieldDefinition(item);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(model) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) continue;
    if (!fieldNameOfDefinition(definition)) {
      errors.push(`invalid update definition for ${model}.${field}`);
      continue;
    }
    const currentLine = parsePrismaSchema(schema).get(model)?.fields.get(field)?.raw ?? "";
    const cleanDefinition = definition.split(/\r?\n/)[0].trim();
    if (currentLine === cleanDefinition) continue;
    if (replaceFieldLine(model, field, definition)) changed = true;
    else errors.push(`field ${model}.${field} does not exist for update`);
  }

  for (const item of removeFields) {
    if (!item || typeof item !== "object") continue;
    const model = String(item.model ?? "").trim();
    const field = String(item.field ?? "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(model) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) continue;
    const range = modelBlockRange(schema, model);
    if (!range) continue;
    const block = schema.slice(range.open + 1, range.close);
    const lines = block.split(/\r?\n/);
    const nextLines = lines.filter((line) => !new RegExp(`^\\s*${field}\\s`).test(line));
    if (nextLines.length !== lines.length) {
      schema = schema.slice(0, range.open + 1) + nextLines.join("\n") + schema.slice(range.close);
      changed = true;
    }
  }

  for (const item of addFields) {
    if (!item || typeof item !== "object") continue;
    const model = String(item.model ?? "").trim();
    const definition = normalizeFieldDefinition(item);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(model)) continue;
    const fieldName = fieldNameOfDefinition(definition);
    if (!fieldName) {
      errors.push(
        `invalid field definition for ${model || "unknown model"} (${JSON.stringify(item).slice(0, 180)})`
      );
      continue;
    }
    const range = modelBlockRange(schema, model);
    if (!range) {
      errors.push(`model ${model} does not exist`);
      continue;
    }
    const current = parsePrismaSchema(schema).get(model);
    if (current?.fields.has(fieldName)) continue;
    const block = schema.slice(range.open + 1, range.close).replace(/\s+$/, "");
    const indent = "  ";
    const fieldLine = definition
      .replace(/```[a-z]*|```/gi, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `${indent}${line}`)
      .join("\n");
    // Insert fields before block attributes (@@index / @@unique) if present.
    const blockLines = block.split(/\r?\n/);
    const attributeIndex = blockLines.findIndex((line) => /^\s*@@/.test(line));
    if (attributeIndex >= 0) {
      const before = blockLines.slice(0, attributeIndex).join("\n").replace(/\s+$/, "");
      const after = blockLines.slice(attributeIndex).join("\n");
      schema =
        schema.slice(0, range.open + 1) +
        `${before}\n${fieldLine}\n${after}\n` +
        schema.slice(range.close);
    } else {
      schema =
        schema.slice(0, range.open + 1) +
        `${block}\n${fieldLine}\n` +
        schema.slice(range.close);
    }
    changed = true;
  }

  for (const item of addModels) {
    if (!item || typeof item !== "object") continue;
    let definition = String(item.definition ?? item.body ?? "")
      .replace(/\r/g, "")
      .replace(/```[a-z]*\n?|```/gi, "")
      .trim();
    let name = String(item.name ?? "").trim();
    const headerMatch = /\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(definition);
    if (headerMatch) {
      // The definition may include doc comments before `model X {`. Extract the
      // exact model block (never wrap an already-complete model definition in a
      // second `model X { ... }`, which produces nested invalid schema).
      const headerName = headerMatch[1];
      const headerStart = headerMatch.index;
      const openBrace = definition.indexOf("{", headerStart);
      let depth = 0;
      let closeBrace = -1;
      for (let i = openBrace; i < definition.length; i++) {
        if (definition[i] === "{") depth++;
        else if (definition[i] === "}") {
          depth--;
          if (depth === 0) {
            closeBrace = i;
            break;
          }
        }
      }
      if (closeBrace < 0) {
        errors.push(`model ${headerName} definition is not closed`);
        continue;
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) name = headerName;
      definition = definition.slice(headerStart, closeBrace + 1);
    } else {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      const body = definition
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `  ${line}`)
        .join("\n");
      definition = `model ${name} {\n${body}\n}`;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    if (parsePrismaSchema(schema).has(name)) continue;
    schema = `${schema.replace(/\s+$/, "")}\n\n${definition}\n`;
    changed = true;
  }

  const ensured = ensureRelationBackReferences(schema);
  if (ensured.schema !== schema) {
    schema = ensured.schema;
    changed = true;
  }
  return { schema, changed, errors: [...errors, ...ensured.errors] };
}

/**
 * Prisma requires both sides of a relation. When a delta adds a relation field
 * on one side only, add a deterministic list back-relation on the target model.
 */
function ensureRelationBackReferences(schema: string): { schema: string; errors: string[] } {
  let next = schema;
  const errors: string[] = [];
  for (let pass = 0; pass < 3; pass++) {
    const models = parsePrismaSchema(next);
    let added = false;
    for (const model of models.values()) {
      for (const [fieldName, field] of model.fields) {
        if (!/@relation\b/.test(field.raw)) continue;
        const target = models.get(field.type);
        if (!target || target.name === model.name) continue;
        const hasOpposite = Array.from(target.fields.values()).some(
          (candidate) => candidate.type === model.name
        );
        if (hasOpposite) continue;
        const targetRange = modelBlockRange(next, target.name);
        if (!targetRange) continue;
        let backName = `${model.name[0].toLowerCase()}${model.name.slice(1)}s`;
        let suffix = 1;
        const original = backName;
        while (target.fields.has(backName)) {
          backName = `${original}${suffix++}`;
        }
        const block = next.slice(targetRange.open + 1, targetRange.close).replace(/\s+$/, "");
        next =
          next.slice(0, targetRange.open + 1) +
          `${block}\n  ${backName} ${model.name}[]\n` +
          next.slice(targetRange.close);
        added = true;
        break;
      }
      if (added) break;
    }
    if (!added) break;
  }
  return { schema: next, errors };
}

const PRISMA_OPERATOR_KEYS = new Set([
  "OR", "AND", "NOT", "equals", "in", "notIn", "lt", "lte", "gt", "gte", "contains",
  "startsWith", "endsWith", "mode", "search", "is", "isNot", "some", "every", "none",
  "has", "hasSome", "hasEvery", "isEmpty", "set", "increment", "decrement", "multiply",
  "divide", "push", "pop", "shift", "unshift", "connect", "disconnect", "connectOrCreate",
  "create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany",
  "setNull", "_count", "_sum", "_avg", "_min", "_max", "_relevance", "_all",
  "skip", "take", "cursor", "distinct", "orderBy", "select", "include", "omit", "where",
  "data", "createManyAndReturn", "updateManyAndReturn",
]);

function splitObjectEntries(objectBody: string): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  let depth = 0;
  let quote = "";
  let escaped = false;
  let start = 0;
  const segments: string[] = [];
  for (let i = 0; i < objectBody.length; i++) {
    const ch = objectBody[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      segments.push(objectBody.slice(start, i));
      start = i + 1;
    }
  }
  segments.push(objectBody.slice(start));
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (!trimmed || trimmed.startsWith("...")) continue;
    let depthKey = 0;
    let q = "";
    let esc = false;
    let colon = -1;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (q) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === q) q = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        q = ch;
        continue;
      }
      if (ch === "{" || ch === "[" || ch === "(") depthKey++;
      else if (ch === "}" || ch === "]" || ch === ")") depthKey--;
      else if (ch === ":" && depthKey === 0) {
        colon = i;
        break;
      }
    }
    if (colon < 0) {
      // Shorthand property (`{ title, archivedAt }`): validate the identifier.
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
        entries.push({ key: trimmed, value: trimmed });
      }
      continue;
    }
    const rawKey = trimmed.slice(0, colon).trim().replace(/^["']|["']$/g, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawKey)) continue;
    entries.push({ key: rawKey, value: trimmed.slice(colon + 1).trim() });
  }
  return entries;
}

function innerObject(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return trimmed.slice(1, i);
    }
  }
  return null;
}

function arrayObjectBodies(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[")) return [];
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let escaped = false;
  let itemStart = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{" && depth === 0) itemStart = i;
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      if (ch === "}" && depth === 0 && itemStart >= 0) {
        out.push(trimmed.slice(itemStart + 1, i));
        itemStart = -1;
      }
    }
  }
  return out;
}

function balancedCall(text: string, openParenIndex: number): { body: string; end: number } | null {
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = openParenIndex; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return { body: text.slice(openParenIndex + 1, i), end: i };
    }
  }
  return null;
}

export interface MissingPrismaReference {
  model: string;
  field: string;
}

function checkObjectForModel(
  objectBody: string,
  modelName: string,
  mode: "where" | "data" | "select",
  models: Map<string, PrismaModelInfo>,
  missing: MissingPrismaReference[],
  depth = 0
): void {
  if (depth > 8) return;
  const model = models.get(modelName);
  if (!model) return;
  for (const entry of splitObjectEntries(objectBody)) {
    const { key, value } = entry;
    if (mode === "select") {
      if (key === "_count") {
        const nested = innerObject(value);
        if (nested) {
          for (const countEntry of splitObjectEntries(nested)) {
            if (countEntry.key === "select") {
              const countSelect = innerObject(countEntry.value);
              if (countSelect) checkObjectForModel(countSelect, modelName, "select", models, missing, depth + 1);
            }
          }
        }
        continue;
      }
      const fieldInfo = model.fields.get(key);
      if (!fieldInfo) {
        missing.push({ model: modelName, field: key });
        continue;
      }
      if (models.has(fieldInfo.type)) {
        const nested = innerObject(value);
        if (nested) {
          for (const nestedEntry of splitObjectEntries(nested)) {
            if (nestedEntry.key === "select" || nestedEntry.key === "include" || nestedEntry.key === "omit") {
              const inner = innerObject(nestedEntry.value);
              if (inner) checkObjectForModel(inner, fieldInfo.type, "select", models, missing, depth + 1);
            }
          }
        }
      }
      continue;
    }
    if (key === "OR" || key === "AND" || key === "NOT") {
      const nested = innerObject(value);
      if (nested) checkObjectForModel(nested, modelName, mode, models, missing, depth + 1);
      for (const item of arrayObjectBodies(value)) {
        checkObjectForModel(item, modelName, mode, models, missing, depth + 1);
      }
      continue;
    }
    if (PRISMA_OPERATOR_KEYS.has(key)) continue;
    const fieldInfo = model.fields.get(key);
    if (!fieldInfo) {
      missing.push({ model: modelName, field: key });
      continue;
    }
    if (models.has(fieldInfo.type)) {
      const targetModel = fieldInfo.type;
      const nested = innerObject(value);
      if (nested) {
        const nestedEntries = splitObjectEntries(nested);
        const opKeys = new Set([
          "some", "every", "none", "is", "isNot", "connect", "create", "connectOrCreate",
          "update", "upsert", "delete", "disconnect", "set", "createMany", "updateMany", "deleteMany",
        ]);
        const hasOps = nestedEntries.some((e) => opKeys.has(e.key));
        if (hasOps) {
          for (const relEntry of nestedEntries) {
            if (relEntry.key === "some" || relEntry.key === "every" || relEntry.key === "none" || relEntry.key === "is" || relEntry.key === "isNot") {
              const inner = innerObject(relEntry.value);
              if (inner) checkObjectForModel(inner, targetModel, "where", models, missing, depth + 1);
            } else if (relEntry.key === "connect" || relEntry.key === "disconnect" || relEntry.key === "delete") {
              const inner = innerObject(relEntry.value);
              if (inner) checkObjectForModel(inner, targetModel, "where", models, missing, depth + 1);
            } else if (relEntry.key === "create" || relEntry.key === "update" || relEntry.key === "upsert" || relEntry.key === "connectOrCreate") {
              const inner = innerObject(relEntry.value);
              if (inner) checkObjectForModel(inner, targetModel, "data", models, missing, depth + 1);
            } else if (PRISMA_OPERATOR_KEYS.has(relEntry.key)) {
              continue;
            } else {
              missing.push({ model: targetModel, field: relEntry.key });
            }
          }
        } else {
          checkObjectForModel(nested, targetModel, mode, models, missing, depth + 1);
        }
      }
      for (const item of arrayObjectBodies(value)) {
        checkObjectForModel(item, targetModel, mode, models, missing, depth + 1);
      }
    }
  }
}

/**
 * Heuristically validate Prisma model/field references in generated TypeScript
 * against the final schema. Catches `archivedAt`/`isDefault`-style fields the
 * code uses but the schema never gained.
 */
export function findUnknownPrismaFields(
  contents: string,
  schema: string
): MissingPrismaReference[] {
  const models = parsePrismaSchema(schema);
  if (models.size === 0) return [];
  const byClientProp = new Map<string, string>();
  for (const name of models.keys()) {
    byClientProp.set(name, name);
    byClientProp.set(`${name[0].toLowerCase()}${name.slice(1)}`, name);
  }
  const missing: MissingPrismaReference[] = [];
  const callRe = /\b(?:db|prisma)\.([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(contents))) {
    const modelName = byClientProp.get(match[1]);
    if (!modelName) continue;
    const openParen = match.index + match[0].length - 1;
    const call = balancedCall(contents, openParen);
    if (!call) continue;
    const argTrimmed = call.body.trim();
    let argObject = argTrimmed.startsWith("{") ? innerObject(argTrimmed) : null;
    if (!argObject) {
      // Find the first object argument, e.g. db.x.findMany({ ... }).
      const brace = argTrimmed.indexOf("{");
      if (brace >= 0) argObject = innerObject(argTrimmed.slice(brace));
    }
    if (!argObject) continue;
    for (const entry of splitObjectEntries(argObject)) {
      if (entry.key === "where") {
        const inner = innerObject(entry.value);
        if (inner) checkObjectForModel(inner, modelName, "where", models, missing);
      } else if (entry.key === "data") {
        const inner = innerObject(entry.value);
        if (inner) checkObjectForModel(inner, modelName, "data", models, missing);
      } else if (entry.key === "select" || entry.key === "include" || entry.key === "omit") {
        const inner = innerObject(entry.value);
        if (inner) checkObjectForModel(inner, modelName, "select", models, missing);
      } else if (entry.key === "orderBy") {
        const inner = innerObject(entry.value);
        if (inner) {
          for (const orderEntry of splitObjectEntries(inner)) {
            if (orderEntry.key === "_count" || orderEntry.key === "_relevance") continue;
            const fieldInfo = models.get(modelName)!.fields.get(orderEntry.key);
            if (!fieldInfo) {
              missing.push({ model: modelName, field: orderEntry.key });
            } else if (models.has(fieldInfo.type)) {
              const nested = innerObject(orderEntry.value);
              if (nested) checkObjectForModel(nested, fieldInfo.type, "select", models, missing);
            }
          }
        }
      } else if (entry.key === "cursor" || entry.key === "distinct" || entry.key === "create" || entry.key === "update" || entry.key === "createMany" || entry.key === "updateMany") {
        const inner = innerObject(entry.value);
        if (inner) checkObjectForModel(inner, modelName, entry.key === "create" || entry.key === "update" || entry.key === "createMany" || entry.key === "updateMany" ? "data" : "where", models, missing);
      } else if (entry.key === "upsert") {
        const inner = innerObject(entry.value);
        if (inner) {
          for (const upsertEntry of splitObjectEntries(inner)) {
            const nested = innerObject(upsertEntry.value);
            if (!nested) continue;
            if (upsertEntry.key === "where") checkObjectForModel(nested, modelName, "where", models, missing);
            else if (upsertEntry.key === "create" || upsertEntry.key === "update") {
              checkObjectForModel(nested, modelName, "data", models, missing);
            }
          }
        }
      }
    }
  }
  const deduped = new Map<string, MissingPrismaReference>();
  for (const item of missing) deduped.set(`${item.model}.${item.field}`, item);
  return Array.from(deduped.values());
}

export interface ImportValidationError {
  message: string;
}

/** Validate local imports resolve to real files and exported symbols. */
export async function validateLocalImports(
  files: { path: string; contents: string }[],
  options: {
    sourceFiles: string[];
    loadFile: (path: string) => Promise<string>;
    proposedFiles?: { path: string; contents: string }[];
  }
): Promise<Map<string, ImportValidationError[]>> {
  const proposed = new Map((options.proposedFiles ?? files).map((f) => [f.path, f.contents]));
  const known = new Set([...options.sourceFiles, ...proposed.keys()]);
  const cache = new Map<string, string>(proposed);
  const read = async (path: string) => {
    if (!cache.has(path)) cache.set(path, (await options.loadFile(path).catch(() => "")) ?? "");
    return cache.get(path)!;
  };
  const resolve = (fromPath: string, spec: string): string[] => {
    let base = spec;
    if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
    else if (spec.startsWith(".")) {
      const dir = fromPath.split("/").slice(0, -1);
      for (const part of spec.split("/")) {
        if (part === ".") continue;
        if (part === "..") dir.pop();
        else dir.push(part);
      }
      base = dir.join("/");
    } else return [];
    base = base.replace(/\.(tsx?|jsx?)$/, "");
    return [`${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}/index.ts`, `${base}/index.tsx`];
  };
  const exportsOf = (contents: string): { names: Set<string>; wildcard: boolean } => {
    const names = new Set<string>();
    for (const m of contents.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z0-9_$]+)/g)) {
      names.add(m[1]);
    }
    for (const m of contents.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(",")) {
        const pieces = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
        const exported = (pieces[1] ?? pieces[0] ?? "").trim();
        if (exported) names.add(exported);
      }
    }
    if (/export\s+default\b/.test(contents)) names.add("default");
    return { names, wildcard: /export\s+\*\s+from\s+/.test(contents) };
  };
  const result = new Map<string, ImportValidationError[]>();
  for (const file of files) {
    const errors: ImportValidationError[] = [];
    for (const match of file.contents.matchAll(/import\s+([\s\S]*?)\s+from\s*["']([^"']+)["'];?/g)) {
      const clause = match[1].trim();
      const spec = match[2];
      if (!spec.startsWith("@/") && !spec.startsWith(".")) continue;
      if (/\.(css|scss|json|svg|png|jpg|jpeg|webp)$/i.test(spec)) continue;
      const candidates = resolve(file.path, spec);
      const target = candidates.find((candidate) => known.has(candidate));
      if (!target) {
        errors.push({ message: `Cannot find local module "${spec}"` });
        continue;
      }
      const targetExports = exportsOf(await read(target));
      if (targetExports.wildcard) continue;
      const namedMatch = clause.match(/\{([\s\S]*?)\}/);
      if (namedMatch) {
        for (const rawPart of namedMatch[1].split(",")) {
          const part = rawPart.trim().replace(/^type\s+/, "");
          if (!part) continue;
          const imported = part.split(/\s+as\s+/)[0]?.trim() ?? "";
          if (imported.startsWith("*")) continue;
          if (imported && !targetExports.names.has(imported)) {
            errors.push({ message: `Module "${spec}" does not export "${imported}"` });
          }
        }
      }
      const defaultPart = clause.replace(/\{[\s\S]*?\}/, "").replace(/,/g, "").trim();
      if (defaultPart && !/^\*/.test(defaultPart) && !/^type\b/.test(defaultPart)) {
        if (!targetExports.names.has("default")) {
          errors.push({ message: `Module "${spec}" has no default export` });
        }
      }
    }
    if (errors.length > 0) result.set(file.path, errors);
  }
  return result;
}

async function proposeMultiPass(args: {
  client: GhClient;
  base: string;
  sourceFiles: string[];
  treeList: string[];
  requestBlock: string;
  input: {
    token: string;
    repo: string;
    title: string;
    description: string;
    acceptanceCriteria: string[];
    planSummary: string;
    planSteps: string[];
    planFiles: string[];
    targetFilePath?: string;
  };
  context: Array<{ path: string; contents: string }>;
  schemaPath: string;
  allPlannedNew: boolean;
  plannedFilesClean: string[];
  mapProposedPath: (path: string) => string;
  targetFilePath: string;
  existingRoutePage: string | null;
  conventionBlock: string;
}): Promise<{ summary: string; files: ProposedFile[] }> {
  const { client, base, sourceFiles, treeList, requestBlock, input } = args;
  const loadFile = async (path: string) => (await getFile(client, path, base))?.contents ?? "";
  const proposedMap = new Map<string, string>();

  // Pass 1: plan exact files + additive schema delta in one small JSON reply.
  const baseSchema = args.schemaPath ? await loadFile(args.schemaPath) : "";
  const contextDigest = args.context
    .map((f) => `\n=== ${f.path} ===\n${f.contents.slice(0, 2200)}`)
    .join("\n");
  let planResponse: Record<string, unknown> = {};
  try {
    planResponse = await completeJson({
      system: `You are a senior engineer planning a focused change in an existing Next.js App Router + TypeScript + Prisma app.
You are NOT writing full files in this step. Reply with ONE JSON object only:
{
  "summary": string,
  "files": [{ "path": string, "purpose": string }],
  "schema": {
    "addFields": [{ "model": string, "definition": string }],
    "updateFields": [{ "model": string, "field": string, "definition": string }],
    "removeFields": [{ "model": string, "field": string }],
    "addModels": [{ "name": string, "definition": string }]
  }
}
Rules:
- Choose the minimal file set (at most 5 files) needed to satisfy the request. Prefer editing existing files. New files must follow the existing repository structure.
- For small UI additions (badges, labels, copy, buttons), prefer existing components/classes or inline styles in the page/component; do not list stylesheet files unless the request explicitly changes CSS.
- Include every existing page/component/action file that must change. A request about a page must include that page file.
- Do NOT include prisma/schema.prisma in "files"; schema changes go in "schema".
- Only propose schema changes that are genuinely required. addFields definitions use Prisma syntax such as "archivedAt DateTime?" or "name String?". addModels definitions contain the model body (field lines), not a code block.
- Use updateFields to CHANGE an existing field line, e.g. dropping @unique: { "model": "Playbook", "field": "companyId", "definition": "companyId String" }, or renaming a relation field: { "model": "Company", "field": "playbook", "definition": "playbooks Playbook[]" }. Use removeFields to delete an existing field. Do not add a second field that duplicates an existing relation — update the existing one in place.
- If a new model relates to an existing model with @relation, include the matching relation field on the existing model too.
- If no schema change is needed use empty arrays.
- Use only models/fields/imports that exist in the repository.`,
      user: `${requestBlock}

Repository file list:
${treeList.join("\n")}

Current relevant files (excerpts):
${contextDigest || "(none)"}
${args.schemaPath ? `\nCurrent ${args.schemaPath}:\n${baseSchema}` : ""}
${args.targetFilePath ? `\nPrimary screen file: ${args.targetFilePath}` : ""}

Return the plan JSON now.`,
      maxTokens: 1600,
    });
  } catch (error) {
    console.warn("[builder] file plan pass failed:", (error as Error).message);
  }

  const isTestPath = (path: string) =>
    /(^|\/)(__tests__|tests?)\//.test(path) || /\.(test|spec)\.(tsx?|jsx?)$/i.test(path);
  const planned: Array<{ path: string; purpose: string }> = [];
  if (Array.isArray(planResponse.files)) {
    for (const raw of planResponse.files as unknown[]) {
      const item = raw as { path?: unknown; purpose?: unknown };
      if (typeof item.path !== "string") continue;
      let path = args.mapProposedPath(item.path);
      if (!path || path === args.schemaPath || isTestPath(path)) continue;
      if (!sourceFiles.includes(path) && !/^[\w./()[\]@-]+\.[a-z0-9]+$/i.test(path)) continue;
      if (!planned.some((existing) => existing.path === path)) {
        planned.push({ path, purpose: typeof item.purpose === "string" ? item.purpose : "" });
      }
    }
  }
  if (planned.length === 0) {
    const seed = [
      args.targetFilePath,
      args.existingRoutePage ?? "",
      ...args.plannedFilesClean,
      ...args.context.map((f) => f.path),
    ].filter((path): path is string => Boolean(path && sourceFiles.includes(path) && path !== args.schemaPath && !isTestPath(path)));
    for (const path of seed) {
      if (!planned.some((existing) => existing.path === path)) planned.push({ path, purpose: "" });
      if (planned.length >= 5) break;
    }
  }
  if (args.targetFilePath && !planned.some((entry) => entry.path === args.targetFilePath)) {
    planned.unshift({ path: args.targetFilePath, purpose: "primary screen" });
  }
  if (planned.length === 0) {
    throw new Error("Planner selected no editable files");
  }
  const limitedPlan = planned.slice(0, baseSchema ? 5 : 6);

  // Apply the additive schema delta before generating any code so every file
  // pass sees the real field/model names.
  let schema = baseSchema;
  let schemaChanged = false;
  if (baseSchema) {
    const delta = (planResponse.schema ?? {}) as SchemaDelta;
    const applied = applySchemaDelta(baseSchema, delta);
    if (applied.errors.length > 0) {
      console.warn("[builder] schema delta issues:", applied.errors.join("; "));
    }
    schema = applied.schema;
    schemaChanged = applied.changed;
    if (schemaChanged) proposedMap.set(args.schemaPath, schema);
  }

  const generated: ProposedFile[] = [];
  const summaryParts: string[] = [];
  if (typeof planResponse.summary === "string" && planResponse.summary.trim()) {
    summaryParts.push(planResponse.summary.trim());
  }

  // Support files (actions/lib/components/API) first, page files last, so the
  // page pass can import real symbols emitted by the earlier passes.
  const rank = (path: string): number => {
    if (path === args.targetFilePath) return 5;
    if (/\/page\.tsx?$/.test(path)) return 4;
    if (/\/components\//.test(path)) return 3;
    if (/\/app\/actions\//.test(path)) return 2;
    if (/\/lib\//.test(path)) return 1;
    if (/\/api\//.test(path)) return 2;
    return 3;
  };
  limitedPlan.sort((a, b) => rank(a.path) - rank(b.path));

  const repoExports = async (): Promise<string> => {
    const want = sourceFiles.filter((path) =>
      /^src\/lib\/(auth|guards|db|utils|files|retrieval|ai)\.ts$/.test(path) ||
      /^src\/components\/(ui|SubmitButton|ConfirmButton)\.tsx$/.test(path)
    );
    const chunks: string[] = [];
    for (const path of want.slice(0, 8)) {
      const contents = await loadFile(path);
      if (!contents) continue;
      const exports = contents
        .split(/\r?\n/)
        .filter((line) => /^export\s/.test(line.trim()))
        .slice(0, 40)
        .join("\n");
      if (exports) chunks.push(`=== ${path} exports ===\n${exports}`);
    }
    return chunks.join("\n\n");
  };
  const exportsBlock = await repoExports();

  for (const entry of limitedPlan) {
    const path = entry.path;
    const exists = sourceFiles.includes(path);
    const oldContents = exists ? await loadFile(path) : "";
    const generatedPaths = new Set(generated.map((f) => f.path));
    const otherContext = [
      ...generated.map((f) => ({ path: f.path, contents: f.contents })),
      ...args.context.filter(
        (f) => f.path !== path && f.path !== args.schemaPath && !generatedPaths.has(f.path)
      ),
    ]
      .filter((f, index, arr) => arr.findIndex((x) => x.path === f.path) === index)
      .slice(0, 8);
    const contextBlock = otherContext
      .map((f) => {
        const body =
          f.contents.length > 4200
            ? `${f.contents.slice(0, 3200)}\n... [truncated] ...\n${f.contents.slice(-900)}`
            : f.contents;
        return `\n=== ${f.path} ===\n${body}`;
      })
      .join("\n");

    // Rewriting a large existing file (for example a long stylesheet) in one
    // JSON string overflows the model output budget and truncates the JSON.
    // Ask for small exact find/replace edits instead and apply them locally.
    const useEdits = exists && oldContents.length > 12000;
    const buildUser = (validationErrors: string[]): string =>
      `${requestBlock}

File plan:
${limitedPlan.map((item) => `- ${item.path}${item.purpose ? ` (${item.purpose})` : ""}`).join("\n")}

Assigned file: ${path} (${exists ? "existing file — edit it" : "new file — create it"})
${validationErrors.length > 0 ? `\nPrevious attempt had these problems — fix them in this file:\n${validationErrors.map((err) => `- ${err}`).join("\n")}\n` : ""}
${args.schemaPath && schema ? `\nPrisma schema (authoritative — use ONLY these models and fields):\n${schema}\n` : ""}
${exportsBlock ? `\nExisting module exports (import only these symbols):\n${exportsBlock}\n` : ""}
${exists ? `\nCurrent contents of ${path}:\n${oldContents}` : `\nNew file: follow the repository's existing patterns${args.conventionBlock ? `\n${args.conventionBlock}` : ""}`}
${contextBlock ? `\nOther relevant / already-generated files:\n${contextBlock}` : ""}

${
  useEdits
    ? `This file is large, so return ONLY the minimal edits for ${path} as JSON:
{ "summary": string, "path": "${path}", "edits": [{ "find": string, "replace": string }] }`
    : `Return the JSON with the complete new contents for exactly ${path}.`
}`;

    const systemPrompt = useEdits
      ? `You are a senior software engineer implementing one file of an approved change in an existing Next.js App Router + TypeScript + Prisma app.
You are assigned EXACTLY ONE large existing file. Reply with ONE JSON object only:
{ "summary": string, "path": "${path}", "edits": [{ "find": string, "replace": string }] }
Rules:
- Each "find" must be an exact, unique substring copied verbatim from the current file, and "replace" is what it becomes.
- Keep edits minimal and include enough surrounding context for uniqueness.
- Only edit what the request requires; preserve all unrelated existing code, exports, styles and imports.
- Do not return the whole file; do not explain your reasoning; output only the JSON object.`
      : `You are a senior software engineer implementing one file of an approved change in an existing Next.js App Router + TypeScript + Prisma app.
You are assigned EXACTLY ONE file. Reply with ONE JSON object only:
{ "summary": string, "files": [{ "path": "${path}", "contents": string }] }
Rules:
- "contents" must be the COMPLETE final file, not a diff or snippet.
- Only edit what the request requires; preserve all unrelated existing code, exports, styles and imports.
- Only import symbols that are explicitly exported by the provided files or standard packages. Never invent helper modules or exports.
- Only reference Prisma models/fields that exist in the provided schema. Never invent fields or models.
- Fill every required field of Prisma create/update calls; do not leave placeholders.
- Keep the file compact and production-ready; avoid unnecessary comments.
- Do not explain your reasoning; output only the JSON object.`;

    let acceptedContents = "";
    let lastErrors: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      console.log(`[builder] generating file pass for ${path} (attempt ${attempt + 1})`);
      let response: Record<string, unknown>;
      try {
        response = await completeJson({
          system: systemPrompt,
          user: buildUser(lastErrors),
          maxTokens: useEdits ? 2500 : 6000,
        });
      } catch (error) {
        lastErrors = [`model did not return valid JSON: ${(error as Error).message}`];
        // Empty/length answers already exhausted the token-budget ladder; retrying
        // just burns minutes, so let the caller fall back immediately.
        if (/empty answer|timed out/i.test((error as Error).message)) break;
        continue;
      }
      let contents: string;
      if (useEdits) {
        const rawEdits = Array.isArray(response.edits)
          ? (response.edits as unknown[])
          : Array.isArray(response.files)
            ? (((response.files as Array<{ edits?: unknown }>)[0]?.edits as unknown[]) ?? [])
            : [];
        const editErrors: string[] = [];
        let nextContents = oldContents.replace(/\r\n/g, "\n");
        let appliedCount = 0;
        for (const rawEdit of rawEdits) {
          const edit = rawEdit as { find?: unknown; replace?: unknown };
          const find = typeof edit?.find === "string" ? edit.find : "";
          const replace = typeof edit?.replace === "string" ? edit.replace : "";
          if (!find) {
            editErrors.push("an edit had no find text");
            continue;
          }
          const first = nextContents.indexOf(find);
          if (first < 0) {
            editErrors.push(`find text was not found verbatim: ${find.slice(0, 80)}`);
            continue;
          }
          if (nextContents.indexOf(find, first + find.length) >= 0) {
            editErrors.push(`find text matched more than once: ${find.slice(0, 80)}`);
            continue;
          }
          nextContents =
            nextContents.slice(0, first) + replace + nextContents.slice(first + find.length);
          appliedCount++;
        }
        if (appliedCount === 0 || editErrors.length > 0) {
          lastErrors =
            editErrors.length > 0
              ? editErrors
              : ["response did not contain any applicable edits"];
          continue;
        }
        contents = nextContents;
      } else {
        const candidates = Array.isArray(response.files) ? (response.files as unknown[]) : [];
        let picked: { path?: unknown; contents?: unknown } | null = null;
        for (const raw of candidates) {
          const file = raw as { path?: unknown; contents?: unknown };
          if (typeof file.contents !== "string") continue;
          if (typeof file.path === "string") {
            const mapped = args.mapProposedPath(file.path);
            if (mapped === path || file.path === path) picked = file;
          }
          if (!picked && candidates.length === 1) picked = file;
        }
        if (!picked && candidates.length > 0) {
          const first = candidates[0] as { path?: unknown; contents?: unknown };
          if (typeof first.contents === "string") picked = first;
        }
        if (!picked || typeof picked.contents !== "string" || picked.contents.trim().length < 20) {
          lastErrors = ["response did not contain the complete assigned file contents"];
          continue;
        }
        contents = picked.contents.replace(/\r\n/g, "\n");
      }
      const candidateFiles = [
        ...generated,
        { path, contents },
      ];
      const repaired = await repairInventedImports(candidateFiles, {
        sourceFiles,
        loadFile,
        proposedFiles: candidateFiles,
      });
      contents = repaired.find((f) => f.path === path)?.contents ?? contents;

      const errors: string[] = [];
      if (schema) {
        const missingFields = findUnknownPrismaFields(contents, schema);
        for (const missing of missingFields) {
          errors.push(`Prisma field "${missing.field}" does not exist on model ${missing.model}`);
        }
      }
      const importErrors = await validateLocalImports([{ path, contents }], {
        sourceFiles,
        loadFile,
        proposedFiles: [...generated, { path, contents }],
      });
      for (const err of importErrors.get(path) ?? []) errors.push(err.message);
      if (errors.length === 0) {
        acceptedContents = contents;
        break;
      }
      lastErrors = errors;

      // If the only failure is a schema field, ask for a schema extension and
      // apply it before retrying the file with the corrected schema.
      const missingSchemaFields = schema
        ? findUnknownPrismaFields(contents, schema).filter(
            (item) => !modelsFieldExists(schema, item.model, item.field)
          )
        : [];
      if (missingSchemaFields.length > 0) {
        try {
          const schemaFix = await completeJson({
            system: `You are a Prisma schema editor. Add the missing fields/models required by the code without removing anything. Reply with ONE JSON object only: { "addFields": [{ "model": string, "definition": string }], "addModels": [{ "name": string, "definition": string }] }. Use valid Prisma field definitions.`,
            user: `Schema:\n${schema}\n\nThe generated code references these missing fields:\n${missingSchemaFields
              .map((item) => `- ${item.model}.${item.field}`)
              .join("\n")}\n\nRelevant code excerpt:\n${contents.slice(0, 2500)}\n\nReturn the schema additions JSON.`,
            maxTokens: 1200,
          });
          const applied = applySchemaDelta(schema, schemaFix as SchemaDelta);
          if (applied.changed) {
            schema = applied.schema;
            schemaChanged = true;
            proposedMap.set(args.schemaPath, schema);
          }
        } catch (error) {
          console.warn("[builder] schema repair pass failed:", (error as Error).message);
        }
      }
    }
    if (!acceptedContents) {
      throw new Error(
        `Could not generate valid ${path}: ${lastErrors.join("; ") || "unknown error"}`
      );
    }
    generated.push({ path, contents: acceptedContents });
    proposedMap.set(path, acceptedContents);
  }

  // Final pass: repair local imports across all proposed new files together.
  const withSchema: ProposedFile[] = schemaChanged
    ? [{ path: args.schemaPath, contents: schema }, ...generated]
    : [...generated];
  const repaired = await repairInventedImports(withSchema, {
    sourceFiles,
    loadFile,
    proposedFiles: withSchema,
  });
  const importErrors = await validateLocalImports(repaired, {
    sourceFiles,
    loadFile,
    proposedFiles: repaired,
  });
  if (importErrors.size > 0) {
    const details = Array.from(importErrors.entries())
      .map(([file, errs]) => `${file}: ${errs.map((e) => e.message).join(", ")}`)
      .join("; ");
    throw new Error(`Generated code still has invalid local imports: ${details}`);
  }
  if (schema) {
    const finalMissing = repaired.flatMap((file) =>
      file.path === args.schemaPath ? [] : findUnknownPrismaFields(file.contents, schema)
    );
    if (finalMissing.length > 0) {
      throw new Error(
        `Generated code references missing Prisma fields: ${Array.from(
          new Set(finalMissing.map((item) => `${item.model}.${item.field}`))
        ).join(", ")}`
      );
    }
  }
  const summary =
    summaryParts.join(" ").trim() ||
    `Implemented "${input.title}" across ${repaired.length} file(s).`;
  return { summary, files: repaired };
}

function modelsFieldExists(schema: string, model: string, field: string): boolean {
  const models = parsePrismaSchema(schema);
  return Boolean(models.get(model)?.fields.has(field));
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
