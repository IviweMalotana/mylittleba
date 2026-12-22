import { completeJson, aiReady, activeModel } from "../ai/text";
import { features } from "../env";
import type { AgentContext, BrdResult, PlanResult } from "./types";

/**
 * Planner agent.
 *
 * Turns the approved BRD + acceptance criteria into a concrete, ordered
 * technical implementation plan and the set of files it expects to touch.
 *
 * Uses the configured AI provider (DeepSeek by default) when a key is set;
 * falls back to a deterministic plan derived from the acceptance criteria
 * otherwise, so the pipeline always completes.
 */

const SYSTEM = `You are a pragmatic senior engineer turning approved requirements into an
implementation plan for another engineer (or a coding agent) to execute.

Given a request and its acceptance criteria, produce a concrete, ordered plan.
Be specific and technical, but do not invent details of a codebase you cannot
see â€” when a location is unknown, say what to look for. Include a testing step.

Reply with a single JSON object only, matching exactly this shape:
{
  "summary": string,     // one or two sentences
  "steps": string[],     // 3-8 ordered, actionable steps
  "files": string[]      // likely files/areas to change (best-effort)
}`;

export async function runPlanner(
  ctx: AgentContext,
  brd: BrdResult
): Promise<PlanResult> {
  const { title, description, type } = ctx.request;

  const methodology = ctx.methodology?.promptBlock ?? "(not configured)";
  const writingStyle = ctx.writingStyle?.promptBlock ?? "(not configured)";
  const userPrompt = `Request type: ${type}
Title: ${title}

Description:
${description}

Team methodology (use its artefacts, gates and terminology):
"""
${methodology}
"""

Company writing style:
"""
${writingStyle}
"""

${ctx.baseline ? `Existing product style and conventions (follow them):\n"""\n${ctx.baseline}\n"""\n` : ""}

Approved acceptance criteria:
${brd.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}

${ctx.repo ? `Target repository: ${ctx.repo}` : ""}

Write the implementation plan as JSON.`;

  if (!features.ai || !aiReady()) {
    await ctx.log("No AI provider key set â€” using deterministic plan template.");
    return fallbackPlan(ctx, brd);
  }

  try {
    const json = await completeJson({ system: SYSTEM, user: userPrompt, maxTokens: 1500 });
    const result: PlanResult = {
      summary: String(json.summary ?? "").trim(),
      steps: Array.isArray(json.steps) ? json.steps.map(String) : [],
      files: Array.isArray(json.files) ? json.files.map(String) : [],
    };
    if (!result.summary || result.steps.length === 0) {
      throw new Error("Model returned an incomplete plan");
    }
    await ctx.log(`Plan drafted by ${activeModel()}.`, { steps: result.steps.length });
    return result;
  } catch (err) {
    await ctx.log(`Planner fell back to template after model error: ${(err as Error).message}`);
    return fallbackPlan(ctx, brd);
  }
}

function fallbackPlan(ctx: AgentContext, brd: BrdResult): PlanResult {
  const steps = [
    "Confirm the affected area of the codebase against the acceptance criteria",
    ...brd.acceptanceCriteria.map((c, i) => `Implement change ${i + 1}: ${c}`),
    "Add or update automated tests to cover the acceptance criteria",
    "Update user-facing copy/docs if behavior changes",
  ];
  return {
    summary: `Plan covering ${brd.acceptanceCriteria.length} acceptance criteria for "${ctx.request.title}".`,
    steps,
    // Never invent placeholder paths. With no indexed baseline the planner has
    // no grounded file list, so leave it empty and let the code change explain
    // that a re-sync or a human implementation plan is needed.
    files: [],
  };
}
