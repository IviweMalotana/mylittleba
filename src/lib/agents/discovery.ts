/**
 * Discovery agent: the senior-BA interview.
 *
 * The pipeline used to jump from a free-text request straight to a BRD. This
 * agent makes MyLittleBA behave like a real BA: it listens to the stakeholder
 * (Deepgram live transcript or typed notes), asks one question at a time, and
 * only marks the brief ready when every decision it would otherwise have to
 * assume has been answered.
 *
 * DeepSeek answers by default (see lib/ai/text.ts). With no key, a
 * deterministic interviewer still walks the six dimensions so the flow is
 * usable offline.
 */

import { features } from "../env";
import { runAgentJson } from "../ai/providers";
import { activeModel } from "../ai/text";

export interface DiscoveryTurnInput {
  role: "agent" | "stakeholder" | "system" | string;
  content: string;
  stakeholder?: string;
}

export interface DiscoveryDecision {
  status: "question" | "ready";
  question: string | null;
  reason: string | null;
  forStakeholder: string | null;
  suggestedStakeholders: string[];
  options: string[];
  recommendation: string | null;
  summary: string;
  openItems: string[];
  model: string;
}

export interface DiscoveryInput {
  title: string;
  description: string;
  transcript: string;
  turns: DiscoveryTurnInput[];
  routing?: string | null;
  companyContext?: string;
  methodologyPrompt?: string;
  writingStylePrompt?: string;
}

const SYSTEM = `You are MyLittleBA, a senior business analyst interviewing a stakeholder about a change.

Your job is to turn a rough request into a brief that is confirmed, not assumed.

Rules:
- Ask ONE question at a time. Never stack two questions in one turn.
- Address every question to ONE named stakeholder role best placed to answer it (for example Marketing, Finance, Operations, Support, Engineering, Design, Legal/Compliance, Data or Product). Phrase it so it is clearly for that role.
- Return 2-4 suggestedStakeholders — other roles who should weigh in on this change — so the BA can answer as each of them using chips.
- Start from the problem, not the proposed solution. If the request is solution-first, ask what problem it solves and how they will know it worked.
- Ask only what you cannot infer from the request or the answers so far, and only what would change what gets built.
- Prefer decisions: who the user is, the business outcome, what is in and out of scope, what happens on empty/error/permission paths, the data and rules involved, and how success is measured.
- Use the stakeholder's own words. If an answer is vague ("fast", "simple", "better"), ask for the number, the example or the boundary.
- If an answer contradicts an earlier answer, ask which one is correct instead of guessing.
- Never invent a requirement, number, date, price or constraint.
- Treat "I don't know" as an answer: ask who would know or what the safe default is.
- Never ask the same point twice, even rephrased. If the stakeholder has answered it, treat it as settled.
- When there are real choices, offer 2-4 concrete options (with the trade-off in the label) and recommend one. If the answer must be free text, return an empty options list.
- Mark the brief ready only when the problem, users, outcome, scope, important states/rules and success measure are clear and consistent. Do not chase perfection for a narrow copy or visual change.
- After six stakeholder answers you must return status "ready" with the best summary you have.
- A question must be under 32 words. The summary must be under 220 words.

Reply with JSON only, exactly this shape:
{
  "status": "question" | "ready",
  "question": string | null,
  "reason": string | null,
  "forStakeholder": string | null,
  "suggestedStakeholders": string[],
  "options": string[],
  "recommendation": string | null,
  "summary": string,
  "openItems": string[]
}

When status is "ready", "question", "reason", "forStakeholder", "recommendation" and "options" are null/empty, "suggestedStakeholders" is empty, and "summary" is the confirmed brief the BRD will be written from.
When status is "question", "summary" is your current understanding (it may be incomplete), "forStakeholder" names the one role the question is directed to, "suggestedStakeholders" lists 2-4 other roles who should weigh in, "options" lists 2-4 concrete choices when applicable, "recommendation" names the one you recommend (or null), and "openItems" lists what is still unknown.`;

export async function nextDiscoveryStep(input: DiscoveryInput): Promise<DiscoveryDecision> {
  const stakeholderTurns = input.turns.filter((t) => t.role === "stakeholder").length;

  if (!features.ai) {
    return fallback(input, stakeholderTurns);
  }

  const conversation = input.turns
    .filter((t) => t.role !== "system")
    .map((t) => {
      if (t.role === "agent") {
        return `MyLittleBA${t.stakeholder ? ` (to ${t.stakeholder})` : ""}: ${t.content}`;
      }
      return `Stakeholder${t.stakeholder ? ` (${t.stakeholder})` : ""}: ${t.content}`;
    })
    .join("\n")
    .slice(-9000);

  const user = `Request title: ${input.title}

Company context (read this before asking anything):
"""
${(input.companyContext || "").slice(0, 7000) || "(not provided)"}
"""

Team methodology (use its terminology, required artefacts and gates):
"""
${(input.methodologyPrompt || "(not configured)").slice(0, 4000)}
"""

Company writing style (apply to every question and summary):
"""
${(input.writingStylePrompt || "(not configured)").slice(0, 3000)}
"""

Original request:
"""
${input.description.slice(0, 4000)}
"""

Stakeholder transcript (verbatim, may be empty):
"""
${(input.transcript || "").slice(-6000)}
"""

Interview so far:
"""
${conversation || "(no questions asked yet)"}
"""

Stakeholder answers recorded: ${stakeholderTurns}

Decide the next step.`;

  try {
    const parsed = await runAgentJson<Partial<DiscoveryDecision>>({
      role: "ba",
      routing: input.routing ?? null,
      req: { system: SYSTEM, user, maxTokens: 900 },
    });
    const status = parsed.status === "ready" ? "ready" : "question";
    const cleanQuestion = typeof parsed.question === "string" ? parsed.question.trim() : null;
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : null;
    const forStakeholder =
      typeof parsed.forStakeholder === "string" && parsed.forStakeholder.trim()
        ? parsed.forStakeholder.trim().slice(0, 80)
        : null;
    const suggestedStakeholders = Array.isArray(parsed.suggestedStakeholders)
      ? parsed.suggestedStakeholders
          .map(String)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 4)
      : [];
    const options = Array.isArray(parsed.options)
      ? parsed.options.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 4)
      : [];
    const recommendation =
      typeof parsed.recommendation === "string" && parsed.recommendation.trim()
        ? parsed.recommendation.trim().slice(0, 180)
        : null;
    const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    const openItems = Array.isArray(parsed.openItems)
      ? parsed.openItems.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 8)
      : [];

    // A model must not close the interview before it has heard the stakeholder,
    // and it must not repeat the question already on the table. The interview
    // always stops after six stakeholder answers: a stakeholder should never be
    // trapped in a loop because the model keeps finding a slightly new question.
    if (status === "question" && stakeholderTurns >= MAX_INTERVIEW_ANSWERS) {
      return {
        status: "ready",
        question: null,
        reason: null,
        forStakeholder: null,
        suggestedStakeholders: [],
        options: [],
        recommendation: null,
        summary: summary || fallbackSummary(input),
        openItems: [],
        model: activeModel(),
      };
    }
    if (status === "ready" && stakeholderTurns < 2) {
      return { ...fallback(input, stakeholderTurns), summary: summary || fallbackSummary(input) };
    }
    if (status === "question" && !cleanQuestion) {
      return { ...fallback(input, stakeholderTurns), summary: summary || fallbackSummary(input) };
    }
    if (status === "question" && cleanQuestion && isRepeat(cleanQuestion, input.turns)) {
      return { ...fallback(input, stakeholderTurns), summary: summary || fallbackSummary(input) };
    }

    return {
      status,
      question: status === "question" ? cleanQuestion : null,
      reason: status === "question" ? reason : null,
      forStakeholder: status === "question" ? forStakeholder || "Stakeholder" : null,
      suggestedStakeholders: status === "question" ? suggestedStakeholders : [],
      options: status === "question" ? options : [],
      recommendation: status === "question" ? recommendation : null,
      summary: summary || fallbackSummary(input),
      openItems: status === "question" ? openItems : [],
      model: activeModel(),
    };
  } catch (err) {
    console.error("[discovery] model call failed:", err);
    return fallback(input, stakeholderTurns);
  }
}

/** After this many stakeholder answers the interview closes with the summary so far. */
const MAX_INTERVIEW_ANSWERS = 6;

function normaliseQuestion(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

function questionTokens(value: string): Set<string> {
  return new Set(
    normaliseQuestion(value)
      .split(" ")
      .filter((word) => word.length > 3)
  );
}

function isRepeat(question: string, turns: DiscoveryTurnInput[]): boolean {
  const normalised = normaliseQuestion(question);
  const asked = turns.filter((t) => t.role === "agent");
  if (asked.some((turn) => normaliseQuestion(turn.content) === normalised)) return true;

  const candidate = questionTokens(question);
  if (candidate.size === 0) return false;
  return asked.some((turn) => {
    const previous = questionTokens(turn.content);
    if (previous.size === 0) return false;
    let shared = 0;
    for (const word of candidate) if (previous.has(word)) shared += 1;
    const union = new Set([...candidate, ...previous]).size;
    return shared / union >= 0.6;
  });
}

interface Dimension {
  key: string;
  question: string;
  reason: string;
  stakeholder: string;
  suggestedStakeholders: string[];
  keywords: string[];
  options: string[];
  recommendation?: string;
}

const DIMENSIONS: Dimension[] = [
  {
    key: "users",
    question: "Who is the primary person affected by this, and what are they doing today?",
    reason: "The brief needs a named user and the current workaround.",
    stakeholder: "Marketing",
    suggestedStakeholders: ["Product", "Support", "Design"],
    keywords: ["who", "role", "team", "customer", "visitor", "user", "staff", "admin", "finance", "manager"],
    options: ["Customers / visitors", "Internal staff", "Admins / operators"],
  },
  {
    key: "outcome",
    question: "What problem should this solve, and how would you notice it worked?",
    reason: "A change without a measurable outcome cannot be accepted or rejected.",
    stakeholder: "Product",
    suggestedStakeholders: ["Commercial", "Finance", "Data"],
    keywords: ["problem", "outcome", "why", "goal", "save", "reduce", "faster", "conversion", "revenue", "cost", "because"],
    options: [],
  },
  {
    key: "scope",
    question: "What is explicitly in scope here, and what must not change?",
    reason: "Scope boundaries stop the build growing beyond the request.",
    stakeholder: "Product",
    suggestedStakeholders: ["Design", "Engineering", "Operations"],
    keywords: ["scope", "only", "include", "exclude", "not change", "keep", "also"],
    options: ["Only this screen / flow", "This screen plus related pages", "All screens that share this pattern"],
  },
  {
    key: "states",
    question: "What should happen on the awkward paths: no data, invalid input, or no permission?",
    reason: "Error and empty states belong in the requirements, not the implementation.",
    stakeholder: "Engineering",
    suggestedStakeholders: ["Support", "Design", "QA"],
    keywords: ["error", "empty", "invalid", "permission", "denied", "offline", "fail", "missing"],
    options: ["Keep existing behaviour", "Show a clear error message", "Hide or disable the action"],
  },
  {
    key: "rules",
    question: "Which data, calculations or permissions decide what this shows or allows?",
    reason: "The rules are where a plausible implementation usually goes wrong.",
    stakeholder: "Engineering",
    suggestedStakeholders: ["Data", "Legal / Compliance", "Operations"],
    keywords: ["data", "field", "price", "vat", "calculate", "rule", "access", "permission", "status"],
    options: [],
  },
  {
    key: "success",
    question: "How will you confirm this is correct before it goes live?",
    reason: "The acceptance check needs a concrete, observable success condition.",
    stakeholder: "Data",
    suggestedStakeholders: ["Product", "Finance", "Support"],
    keywords: ["test", "confirm", "success", "measure", "kpi", "number", "percent", "minutes", "days"],
    options: ["Visible check on the affected screen", "Existing regression checks still pass", "Both"],
  },
];

function corpus(input: DiscoveryInput): string {
  return [
    input.description,
    input.transcript,
    ...input.turns.filter((t) => t.role === "stakeholder").map((t) => t.content),
  ]
    .join(" ")
    .toLowerCase();
}

function fallback(input: DiscoveryInput, stakeholderTurns: number): DiscoveryDecision {
  const text = corpus(input);
  const missing = DIMENSIONS.filter((d) => !d.keywords.some((k) => text.includes(k)));

  if (missing.length === 0 || stakeholderTurns >= DIMENSIONS.length) {
    return {
      status: "ready",
      question: null,
      reason: null,
      forStakeholder: null,
      suggestedStakeholders: [],
      options: [],
      recommendation: null,
      summary: fallbackSummary(input),
      openItems: [],
      model: "fallback",
    };
  }

  const next = missing[0];
  return {
    status: "question",
    question: next.question,
    reason: next.reason,
    forStakeholder: next.stakeholder,
    suggestedStakeholders: next.suggestedStakeholders,
    options: next.options,
    recommendation: next.recommendation ?? null,
    summary: fallbackSummary(input),
    openItems: missing.map((d) => d.key),
    model: "fallback",
  };
}

function fallbackSummary(input: DiscoveryInput): string {
  const answers = input.turns.filter((t) => t.role === "stakeholder").map((t) => t.content.trim());
  const parts = [
    input.description.trim(),
    input.transcript.trim(),
    ...answers,
  ].filter(Boolean);
  return parts.join("\n\n").slice(0, 4000);
}
