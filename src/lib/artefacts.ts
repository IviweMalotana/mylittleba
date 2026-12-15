import { aiReady, activeModel, pickModel, runAgentJson } from "./ai/providers";
import type { AgentRole } from "./domain";

/**
 * BA artefacts the market expects and the pipeline does not otherwise produce:
 * a business case with options, a UAT pack with testable scenarios, and a
 * change/training pack. Plus the traceability matrix, which is computed from
 * artefacts that already exist (BRD, stories, QA handoff, validation runs).
 *
 * Every generator has a deterministic fallback so the pages still work with no
 * AI provider. Fallbacks never invent money: costs stay qualitative.
 */

export const ARTEFACT_KINDS = ["business-case", "uat-pack", "change-pack"] as const;
export type ArtefactKind = (typeof ARTEFACT_KINDS)[number];

export interface BusinessCaseOption {
  name: string;
  description: string;
  cost: string;
  benefit: string;
  risk: string;
  recommended: boolean;
}

export interface BusinessCasePayload {
  problem: string;
  options: BusinessCaseOption[];
  recommendation: string;
  benefits: string[];
  risks: string[];
  successMeasures: string[];
  assumptions: string[];
}

export type UatStatus = "pending" | "passed" | "failed" | "blocked";

export interface UatScenario {
  id: string;
  criterion: string;
  title: string;
  steps: string[];
  expected: string;
  data: string;
  status: UatStatus;
  notes: string;
  testedBy: string | null;
  testedAt: string | null;
}

export interface UatPayload {
  intro: string;
  scenarios: UatScenario[];
}

export interface ChangePackPayload {
  audience: string;
  userGuide: string;
  trainingOutline: string;
  commsEmail: string;
  faq: { question: string; answer: string }[];
}

export interface ArtefactSeed {
  title: string;
  description: string;
  type: string;
  brief: string;
  brdNarrative: string;
  gherkin: string;
  criteria: string[];
  stories: {
    key: string;
    title: string;
    asA: string;
    iWant: string;
    soThat: string;
    acceptance: string[];
  }[];
  planSummary: string;
  planSteps: string[];
  productDecision: string | null;
  companyName: string;
  companyAbout: string;
  companyVoice: string;
  writingStyleBlock: string;
  methodologyBlock: string;
  routing: string | null;
}

export interface Generated<T> {
  payload: T;
  model: string;
  /** Present when a model call failed and the deterministic fallback was used. */
  error?: string;
}

function compact(value: string, limit: number): string {
  const flat = value.trim().replace(/\s+/g, " ");
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function strings(value: unknown, limit = 12): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .slice(0, limit);
}

function text(value: unknown, limit = 6000): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

export function parseBusinessCase(raw: string | null | undefined): BusinessCasePayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const options = Array.isArray(value.options)
      ? (value.options as Record<string, unknown>[]).map((option) => ({
          name: text(option.name, 120),
          description: text(option.description, 800),
          cost: text(option.cost, 300),
          benefit: text(option.benefit, 500),
          risk: text(option.risk, 500),
          recommended: Boolean(option.recommended),
        }))
      : [];
    return {
      problem: text(value.problem, 4000),
      options: options.filter((option) => option.name),
      recommendation: text(value.recommendation, 3000),
      benefits: strings(value.benefits),
      risks: strings(value.risks),
      successMeasures: strings(value.successMeasures),
      assumptions: strings(value.assumptions),
    };
  } catch {
    return null;
  }
}

export function parseUatPack(raw: string | null | undefined): UatPayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const scenarios = Array.isArray(value.scenarios)
      ? (value.scenarios as Record<string, unknown>[]).map((item, index) => ({
          id: text(item.id, 60) || `s${index + 1}`,
          criterion: text(item.criterion, 500),
          title: text(item.title, 200) || `Scenario ${index + 1}`,
          steps: strings(item.steps, 12),
          expected: text(item.expected, 1000),
          data: text(item.data, 500),
          status: (["pending", "passed", "failed", "blocked"] as UatStatus[]).includes(
            item.status as UatStatus
          )
            ? (item.status as UatStatus)
            : "pending",
          notes: text(item.notes, 1000),
          testedBy: text(item.testedBy, 160) || null,
          testedAt: text(item.testedAt, 40) || null,
        }))
      : [];
    return { intro: text(value.intro, 1000), scenarios };
  } catch {
    return null;
  }
}

export function parseChangePack(raw: string | null | undefined): ChangePackPayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const faq = Array.isArray(value.faq)
      ? (value.faq as Record<string, unknown>[])
          .map((item) => ({
            question: text(item.question, 300),
            answer: text(item.answer, 1500),
          }))
          .filter((item) => item.question)
      : [];
    return {
      audience: text(value.audience, 300),
      userGuide: text(value.userGuide, 12000),
      trainingOutline: text(value.trainingOutline, 12000),
      commsEmail: text(value.commsEmail, 8000),
      faq,
    };
  } catch {
    return null;
  }
}

export function uatSummary(payload: UatPayload | null): {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  pending: number;
  complete: boolean;
} {
  const scenarios = payload?.scenarios ?? [];
  const count = (status: UatStatus) =>
    scenarios.filter((scenario) => scenario.status === status).length;
  return {
    total: scenarios.length,
    passed: count("passed"),
    failed: count("failed"),
    blocked: count("blocked"),
    pending: count("pending"),
    complete: scenarios.length > 0 && scenarios.every((scenario) => scenario.status === "passed"),
  };
}

/* -------------------------------------------------------------------------- */
/* Business case                                                              */
/* -------------------------------------------------------------------------- */

export function fallbackBusinessCase(seed: ArtefactSeed): BusinessCasePayload {
  const change = compact(seed.title, 120);
  const outcome = compact(seed.brief || seed.description, 400);
  return {
    problem:
      seed.brdNarrative ||
      `Stakeholders need "${change}". ${outcome}`,
    options: [
      {
        name: "Do nothing",
        description:
          "Keep the current process and absorb the cost of the workaround, delay or manual effort.",
        cost: "No build cost; ongoing operational cost of the current workaround.",
        benefit: "No delivery risk, no change effort.",
        risk: "The underlying problem persists and may grow.",
        recommended: false,
      },
      {
        name: "Change the product (this request)",
        description: `Deliver the requested change: ${change}.`,
        cost: "One delivery cycle; effort sized by the stories and delivery handoffs.",
        benefit: outcome || "Removes the current blocker and improves the affected journey.",
        risk: "Delivery effort and adoption depend on the team validating the handoffs.",
        recommended: seed.productDecision !== "NO",
      },
      {
        name: "Buy or configure a third-party tool",
        description:
          "Adopt an existing product instead of building, if one covers the need without heavy integration.",
        cost: "Licence or subscription plus integration and training; pricing must be supplied by the buyer.",
        benefit: "Faster to adopt if a close fit already exists.",
        risk: "Integration effort, vendor lock-in and process fit.",
        recommended: false,
      },
    ],
    recommendation:
      seed.productDecision === "NO"
        ? "Do not invest now. The product decision is NO; revisit only if the problem becomes urgent."
        : `Proceed with the in-product change, subject to BRD approval and delivery-team validation. Costs are deliberately unquantified until finance supplies rates.`,
    benefits: [
      "The affected journey works without the current workaround.",
      "Requirements, stories and acceptance criteria are reviewable before development.",
      "The change is traceable to the requirement it updates.",
    ],
    risks: [
      "Effort and cost are not quantified in this draft; add finance estimates before approval.",
      "Adoption depends on training and communication landing with the affected users.",
    ],
    successMeasures: [
      "Every acceptance criterion passes in UAT.",
      "The affected users can complete the journey without the workaround.",
      "No regression in the related requirements recorded in the corpus.",
    ],
    assumptions: [
      "The problem statement reflects the confirmed discovery brief.",
      "No regulatory approval is required beyond the buyer's normal change process.",
    ],
  };
}

export async function generateBusinessCase(
  seed: ArtefactSeed
): Promise<Generated<BusinessCasePayload>> {
  if (!aiReady()) {
    return { payload: fallbackBusinessCase(seed), model: "template-fallback" };
  }

  const system = `You are a senior business analyst writing a business case for a change.
Be concrete about the problem and the options, but NEVER invent monetary figures,
percentages or dates. Where a cost or benefit is unknown, say what must be
supplied and by whom (for example "finance to supply build cost"). Always include
a "Do nothing" option. Recommend one option and say why. Reply with one JSON object:
{
  "problem": string,
  "options": [{ "name": string, "description": string, "cost": string, "benefit": string, "risk": string, "recommended": boolean }],
  "recommendation": string,
  "benefits": string[],
  "risks": string[],
  "successMeasures": string[],
  "assumptions": string[]
}`;

  const user = `Change: ${seed.title}
Type: ${seed.type}
Workspace: ${seed.companyName}

Description:
${seed.description.slice(0, 3000)}

Confirmed brief:
${seed.brief.slice(0, 3000) || "(none)"}

BRD narrative:
${seed.brdNarrative.slice(0, 3000) || "(none)"}

Acceptance criteria:
${seed.criteria.map((criterion) => `- ${criterion}`).join("\n") || "(none)"}

Stories:
${seed.stories.map((story) => `- ${story.key} ${story.title}: ${story.acceptance.join("; ")}`).join("\n") || "(none)"}

Implementation plan:
${seed.planSummary}
${seed.planSteps.map((step, index) => `${index + 1}. ${step}`).join("\n")}

Product decision: ${seed.productDecision ?? "not recorded"}

Company context:
${seed.companyAbout.slice(0, 2000) || "(none)"}

Writing style:
${seed.writingStyleBlock}

Methodology:
${seed.methodologyBlock.slice(0, 2000)}

Write the business case JSON.`;

  try {
    const json = await runAgentJson<Record<string, unknown>>({
      role: "ba",
      routing: seed.routing,
      req: { system, user, jsonShape: "business case", maxTokens: 6000 },
    });
    const parsed = parseBusinessCase(JSON.stringify(json));
    if (!parsed || !parsed.problem || parsed.options.length === 0 || !parsed.recommendation) {
      throw new Error("Model returned an incomplete business case");
    }
    return { payload: parsed, model: activeModel() };
  } catch (err) {
    console.warn("[artefacts] business case fell back:", (err as Error).message);
    return {
      payload: fallbackBusinessCase(seed),
      model: "template-fallback",
      error: (err as Error).message,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* UAT pack                                                                   */
/* -------------------------------------------------------------------------- */

function scenarioFromCriterion(criterion: string, index: number): UatScenario {
  const title = compact(criterion, 90);
  return {
    id: `ac-${index + 1}`,
    criterion,
    title,
    steps: [
      "Sign in with a test account that has access to the affected area.",
      `Set up the data described by: ${compact(criterion, 160)}`,
      "Perform the scenario described by the acceptance criterion.",
      "Observe the result and capture a screenshot or note.",
    ],
    expected: criterion,
    data: "Use non-production test data that matches the criterion.",
    status: "pending",
    notes: "",
    testedBy: null,
    testedAt: null,
  };
}

export function fallbackUatPack(seed: ArtefactSeed): UatPayload {
  const criteria =
    seed.criteria.length > 0
      ? seed.criteria
      : seed.stories.flatMap((story) => story.acceptance);
  const scenarios = criteria.slice(0, 12).map(scenarioFromCriterion);
  return {
    intro: `Business acceptance for ${seed.title}. Each scenario traces to an acceptance criterion. Test in a non-production environment and record the outcome.`,
    scenarios:
      scenarios.length > 0
        ? scenarios
        : [
            {
              id: "ac-1",
              criterion: "The requested change works end to end for a first-time user.",
              title: "End-to-end acceptance",
              steps: [
                "Sign in as a user who can reach the affected area.",
                "Complete the journey the request describes.",
                "Confirm the outcome and capture evidence.",
              ],
              expected: "The journey completes without error and the outcome matches the request.",
              data: "Non-production test account and data.",
              status: "pending",
              notes: "",
              testedBy: null,
              testedAt: null,
            },
          ],
  };
}

export async function generateUatPack(seed: ArtefactSeed): Promise<Generated<UatPayload>> {
  const fallback = fallbackUatPack(seed);
  if (!aiReady()) return { payload: fallback, model: "template-fallback" };

  const system = `You are a QA lead writing a business UAT pack a non-technical
stakeholder can execute. Produce one scenario per acceptance criterion (merge
duplicates, maximum 12). Steps must be concrete actions a tester can follow,
including the data they need. Do not invent integrations or environments.
Reply with one JSON object:
{
  "intro": string,
  "scenarios": [{
    "id": string,
    "criterion": string,
    "title": string,
    "steps": string[],
    "expected": string,
    "data": string
  }]
}`;

  const user = `Change: ${seed.title}
Type: ${seed.type}

Acceptance criteria:
${seed.criteria.map((criterion) => `- ${criterion}`).join("\n") || "(none)"}

Stories and their acceptance criteria:
${seed.stories.map((story) => `- ${story.key} ${story.title}: ${story.acceptance.join("; ")}`).join("\n") || "(none)"}

BRD:
${seed.brdNarrative.slice(0, 2500)}

Gherkin:
${seed.gherkin.slice(0, 2500)}

Write the UAT pack JSON.`;

  try {
    const json = await runAgentJson<Record<string, unknown>>({
      role: "qa",
      routing: seed.routing,
      req: { system, user, jsonShape: "UAT pack", maxTokens: 5000 },
    });
    const parsed = parseUatPack(JSON.stringify(json));
    if (!parsed || parsed.scenarios.length === 0) {
      throw new Error("Model returned an incomplete UAT pack");
    }
    return { payload: parsed, model: activeModel() };
  } catch (err) {
    console.warn("[artefacts] UAT pack fell back:", (err as Error).message);
    return { payload: fallback, model: "template-fallback", error: (err as Error).message };
  }
}

/* -------------------------------------------------------------------------- */
/* Change and training pack                                                   */
/* -------------------------------------------------------------------------- */

export function fallbackChangePack(seed: ArtefactSeed): ChangePackPayload {
  const title = seed.title;
  const criteria =
    seed.criteria.length > 0
      ? seed.criteria
      : seed.stories.flatMap((story) => story.acceptance);
  const guideSteps = criteria.length
    ? criteria
    : ["Open the affected area and complete the journey described in the request."];
  return {
    audience: "The people who use the affected process or screen, and the team that supports them.",
    userGuide: [
      `# ${title}`,
      "",
      "## What changed",
      seed.brdNarrative || seed.description,
      "",
      "## How to use it",
      ...guideSteps.map((step, index) => `${index + 1}. ${step}`),
      "",
      "## If something looks wrong",
      "Record what you saw, the steps you took and the time. Raise it with the change owner so it can be logged as a UAT defect.",
    ].join("\n"),
    trainingOutline: [
      `# Training outline — ${title}`,
      "",
      "## Who needs it",
      "Everyone who performs the affected task, plus first-line support.",
      "",
      "## Session plan (30 minutes)",
      "1. Why the change exists — the problem it solves (5 min).",
      "2. Walk through the new journey end to end (10 min).",
      "3. Hands-on practice with test data (10 min).",
      "4. What to do when something fails, and where to raise it (5 min).",
      "",
      "## Materials",
      "- This user guide.",
      "- The UAT scenarios, reused as practice exercises.",
      "- A named change owner and support contact.",
    ].join("\n"),
    commsEmail: [
      `Subject: ${title} — what changes for you`,
      "",
      "Hello,",
      "",
      `We are changing part of the product: ${compact(seed.brief || seed.description, 300)}`,
      "",
      "What you need to know:",
      ...guideSteps.slice(0, 4).map((step) => `- ${step}`),
      "",
      "The change owner will share a short walkthrough before it goes live. If you hit a problem, reply to this note with what you saw and the steps you took.",
      "",
      `— ${seed.companyName}`,
    ].join("\n"),
    faq: [
      {
        question: "Do I need to do anything before the change?",
        answer: "No. Review the walkthrough and bring questions to the session.",
      },
      {
        question: "What if the new behaviour is wrong for my case?",
        answer:
          "Raise it with the change owner. If it is a genuine defect it is logged in the UAT defect register and triaged before sign-off.",
      },
    ],
  };
}

export async function generateChangePack(
  seed: ArtefactSeed
): Promise<Generated<ChangePackPayload>> {
  if (!aiReady()) {
    return { payload: fallbackChangePack(seed), model: "template-fallback" };
  }

  const system = `You are a change manager and release writer preparing the people
side of a product change: a user guide, a training outline, an internal comms
email and a short FAQ. Write for the people who have to use the change, not for
engineers. No invented dates, names or contact details — use placeholders like
[change owner]. Reply with one JSON object:
{
  "audience": string,
  "userGuide": string,        // markdown
  "trainingOutline": string,  // markdown, with timings
  "commsEmail": string,       // subject + body
  "faq": [{ "question": string, "answer": string }]
}`;

  const user = `Change: ${seed.title}
Type: ${seed.type}
Workspace: ${seed.companyName}

BRD narrative:
${seed.brdNarrative.slice(0, 3000)}

Acceptance criteria:
${seed.criteria.map((criterion) => `- ${criterion}`).join("\n") || "(none)"}

Stories:
${seed.stories.map((story) => `- ${story.key} ${story.title}`).join("\n") || "(none)"}

Company voice:
${seed.companyVoice.slice(0, 1500) || "(none)"}

Writing style:
${seed.writingStyleBlock}

Write the change pack JSON.`;

  try {
    const json = await runAgentJson<Record<string, unknown>>({
      role: "docs",
      routing: seed.routing,
      req: { system, user, jsonShape: "change pack", maxTokens: 6000 },
    });
    const parsed = parseChangePack(JSON.stringify(json));
    if (!parsed || !parsed.userGuide || !parsed.trainingOutline || !parsed.commsEmail) {
      throw new Error("Model returned an incomplete change pack");
    }
    return { payload: parsed, model: activeModel() };
  } catch (err) {
    console.warn("[artefacts] change pack fell back:", (err as Error).message);
    return {
      payload: fallbackChangePack(seed),
      model: "template-fallback",
      error: (err as Error).message,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Traceability                                                               */
/* -------------------------------------------------------------------------- */

export interface TraceabilityStory {
  key: string;
  title: string;
  acceptance: string[];
  qaRuleCount: number;
}

export interface TraceabilityTask {
  role: string;
  status: string;
  title: string;
}

export interface TraceabilityRun {
  storyId: string | null;
  status: string;
  phase: string;
}

export interface TraceabilityRow {
  id: string;
  source: "BRD" | "Story";
  requirement: string;
  storyKey: string | null;
  storyTitle: string | null;
  qaRules: number;
  testPlan: "validated" | "drafted" | "missing";
  validation: "passed" | "failed" | "pending" | "none";
  approval: "accepted" | "pending";
  covered: boolean;
}

export function buildTraceability(input: {
  criteria: string[];
  stories: TraceabilityStory[];
  tasks: TraceabilityTask[];
  runs: TraceabilityRun[];
  approved: boolean;
}): TraceabilityRow[] {
  const qaTasks = input.tasks.filter((task) => task.role === "qa");
  const qaValidated = qaTasks.some((task) => task.status === "validated");
  const qaDrafted = qaTasks.length > 0;
  const testPlan: TraceabilityRow["testPlan"] = qaValidated
    ? "validated"
    : qaDrafted
      ? "drafted"
      : "missing";

  const validationFor = (storyKey: string | null): TraceabilityRow["validation"] => {
    if (!storyKey) {
      if (input.runs.some((run) => run.status === "passed")) return "passed";
      if (input.runs.some((run) => run.status === "failed")) return "failed";
      if (input.runs.some((run) => run.status === "queued" || run.status === "running"))
        return "pending";
      return "none";
    }
    const storyRuns = input.runs.filter((run) => run.storyId === storyKey);
    if (storyRuns.some((run) => run.status === "passed")) return "passed";
    if (storyRuns.some((run) => run.status === "failed")) return "failed";
    if (storyRuns.some((run) => run.status === "queued" || run.status === "running"))
      return "pending";
    return "none";
  };

  const rows: TraceabilityRow[] = [];
  const storyByTitle = new Map(
    input.stories.map((story) => [story.title.toLowerCase(), story])
  );

  input.criteria.forEach((criterion, index) => {
    const match =
      input.stories.find((story) =>
        story.acceptance.some(
          (item) => item.trim().toLowerCase() === criterion.trim().toLowerCase()
        )
      ) ??
      storyByTitle.get(criterion.trim().toLowerCase()) ??
      null;
    const validation = validationFor(match?.key ?? null);
    rows.push({
      id: `brd-${index + 1}`,
      source: "BRD",
      requirement: criterion,
      storyKey: match?.key ?? null,
      storyTitle: match?.title ?? null,
      qaRules: match?.qaRuleCount ?? 0,
      testPlan: match ? testPlan : "missing",
      validation,
      approval: input.approved ? "accepted" : "pending",
      covered: Boolean(match) && (validation !== "none" || testPlan === "validated"),
    });
  });

  input.stories.forEach((story) => {
    const validation = validationFor(story.key);
    if (story.acceptance.length === 0) {
      rows.push({
        id: `story-${story.key}`,
        source: "Story",
        requirement: `${story.key} has no acceptance criteria`,
        storyKey: story.key,
        storyTitle: story.title,
        qaRules: story.qaRuleCount,
        testPlan,
        validation,
        approval: input.approved ? "accepted" : "pending",
        covered: false,
      });
      return;
    }
    story.acceptance.forEach((criterion, index) => {
      const duplicated = input.criteria.some(
        (item) => item.trim().toLowerCase() === criterion.trim().toLowerCase()
      );
      if (duplicated) return;
      rows.push({
        id: `story-${story.key}-${index + 1}`,
        source: "Story",
        requirement: criterion,
        storyKey: story.key,
        storyTitle: story.title,
        qaRules: story.qaRuleCount,
        testPlan,
        validation,
        approval: input.approved ? "accepted" : "pending",
        covered: validation !== "none" || testPlan === "validated",
      });
    });
  });

  return rows;
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function traceabilityCsv(rows: TraceabilityRow[]): string {
  const header = [
    "Source",
    "Requirement",
    "Story key",
    "Story title",
    "QA rules",
    "Test plan",
    "Validation",
    "Approval",
    "Covered",
  ];
  const body = rows.map((row) =>
    [
      row.source,
      row.requirement,
      row.storyKey ?? "",
      row.storyTitle ?? "",
      String(row.qaRules),
      row.testPlan,
      row.validation,
      row.approval,
      row.covered ? "yes" : "no",
    ]
      .map(csvCell)
      .join(",")
  );
  return [header.map(csvCell).join(","), ...body].join("\n");
}

export function traceabilitySummary(rows: TraceabilityRow[]): {
  total: number;
  covered: number;
  coverage: number;
  complete: boolean;
} {
  const total = rows.length;
  const covered = rows.filter((row) => row.covered).length;
  return {
    total,
    covered,
    coverage: total === 0 ? 0 : Math.round((covered / total) * 100),
    complete: total > 0 && covered === total,
  };
}

/** Model label used on artefact cards when the row has not been generated yet. */
export function modelLabel(model: string | null | undefined): string {
  return model && model !== "template-fallback" ? model : "deterministic";
}

/** Resolved model for a role, exposed for the UI's "generated by" line. */
export function routedModel(role: AgentRole, routing: string | null | undefined): string {
  try {
    return pickModel(role, routing).model;
  } catch {
    return activeModel();
  }
}
