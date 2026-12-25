import { aiReady, activeModel, runAgentJson } from "./ai/providers";
import type { ArtefactSeed } from "./artefacts";

/**
 * Extended BA workspace capabilities that live alongside the change pack:
 * measurement plan, compliance/risk accountability, adoption plan and
 * cross-system process dependencies. Stored as a RequestArtefact ("ba-plan")
 * so no schema migration is needed.
 */

export const BA_PLAN_KIND = "ba-plan";

export interface BaMetric {
  metric: string;
  baseline: string;
  target: string;
  current: string;
  source: string;
  owner: string;
  reviewDate: string;
  status: string; // planned | measuring | on_track | off_track | achieved
}

export interface BaComplianceItem {
  area: string;
  requirement: string;
  status: string; // not_assessed | in_review | cleared | risk | not_applicable
  owner: string;
  evidence: string;
  notes: string;
}

export interface BaAdoptionItem {
  audience: string;
  impact: string;
  channel: string;
  trainingPlan: string;
  owner: string;
  status: string; // planned | in_progress | complete
}

export interface BaSystemItem {
  system: string;
  role: string;
  dataExchanged: string;
  owner: string;
  status: string; // existing | change_needed | new | unknown
  failureImpact: string;
}

export interface BaWorkspacePayload {
  problem: string;
  measurement: BaMetric[];
  compliance: BaComplianceItem[];
  adoption: BaAdoptionItem[];
  systems: BaSystemItem[];
}

function text(value: unknown, limit = 500): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

export function parseBaWorkspace(raw: string | null | undefined): BaWorkspacePayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const arr = (key: string) => (Array.isArray(value[key]) ? (value[key] as Record<string, unknown>[]) : []);
    return {
      problem: text(value.problem, 3000),
      measurement: arr("measurement")
        .map((item) => ({
          metric: text(item.metric, 220),
          baseline: text(item.baseline, 220),
          target: text(item.target, 220),
          current: text(item.current, 220),
          source: text(item.source, 220),
          owner: text(item.owner, 160),
          reviewDate: text(item.reviewDate, 60),
          status: text(item.status, 40) || "planned",
        }))
        .filter((item) => item.metric),
      compliance: arr("compliance")
        .map((item) => ({
          area: text(item.area, 160),
          requirement: text(item.requirement, 600),
          status: text(item.status, 40) || "not_assessed",
          owner: text(item.owner, 160),
          evidence: text(item.evidence, 600),
          notes: text(item.notes, 600),
        }))
        .filter((item) => item.area || item.requirement),
      adoption: arr("adoption")
        .map((item) => ({
          audience: text(item.audience, 220),
          impact: text(item.impact, 500),
          channel: text(item.channel, 220),
          trainingPlan: text(item.trainingPlan, 600),
          owner: text(item.owner, 160),
          status: text(item.status, 40) || "planned",
        }))
        .filter((item) => item.audience),
      systems: arr("systems")
        .map((item) => ({
          system: text(item.system, 220),
          role: text(item.role, 500),
          dataExchanged: text(item.dataExchanged, 500),
          owner: text(item.owner, 160),
          status: text(item.status, 40) || "unknown",
          failureImpact: text(item.failureImpact, 500),
        }))
        .filter((item) => item.system),
    };
  } catch {
    return null;
  }
}

export function fallbackBaWorkspace(seed: ArtefactSeed): BaWorkspacePayload {
  const source = `${seed.title} ${seed.description} ${seed.brief}`.toLowerCase();
  const criteria = seed.criteria.length
    ? seed.criteria
    : seed.stories.flatMap((story) => story.acceptance);
  const measures = criteria.length ? criteria.slice(0, 4) : [seed.title];

  const complianceAreas: Array<[string, string]> = [
    ["Legal / terms", "Confirm contractual, terms-of-service or regulatory obligations are reviewed."],
    ["Privacy / data protection", "Confirm what personal or sensitive data is read, stored or exposed and that lawful basis/consent is covered."],
    ["Accessibility", "Confirm keyboard access, contrast, labels and responsive behaviour meet the team's accessibility standard."],
    ["Operational resilience", "Confirm support, rollback and incident ownership are documented before launch."],
    ["Financial / commercial controls", "Confirm pricing, billing, refunds or financial reporting are unaffected or explicitly approved."],
  ];
  if (/health|clinic|patient|medical|hospital|care/.test(source)) {
    complianceAreas.push(["Clinical / safety", "Confirm clinical safety, human review and escalation paths are signed off by the clinical owner."]);
  } else {
    complianceAreas.push(["Safety / user harm", "Confirm the change cannot mislead, exclude or harm a user group."]);
  }

  return {
    problem: seed.brdNarrative || seed.brief || seed.description,
    measurement: measures.map((measure, index) => ({
      metric: `Success measure ${index + 1}`,
      baseline: "To be captured before release",
      target: measure.slice(0, 220),
      current: "",
      source: "Product analytics, UAT evidence or manual check",
      owner: "[BA / product owner]",
      reviewDate: "Agree review date before launch",
      status: "planned",
    })),
    compliance: complianceAreas.map(([area, requirement]) => ({
      area,
      requirement,
      status: "not_assessed",
      owner: "[Accountable owner]",
      evidence: "",
      notes: "",
    })),
    adoption: [
      {
        audience: "Affected end users",
        impact: "They need to understand what changed and complete the updated journey.",
        channel: "In-product release note and email",
        trainingPlan: "Short walkthrough plus FAQ; record quick reference guide.",
        owner: "[Change owner]",
        status: "planned",
      },
      {
        audience: "Support / operations",
        impact: "They handle questions, exceptions and escalations after release.",
        channel: "Team briefing and knowledge-base update",
        trainingPlan: "Review FAQ, demo the changed flow, agree escalation route.",
        owner: "[Support lead]",
        status: "planned",
      },
    ],
    systems: [
      {
        system: "Target web application",
        role: "Renders the affected screens and captures user input.",
        dataExchanged: "User input, session/account state and page content.",
        owner: "Product / engineering",
        status: "existing",
        failureImpact: "Affected journey is unavailable or shows incorrect content.",
      },
      {
        system: "GitHub repository",
        role: "Source of truth for the code and proposed change.",
        dataExchanged: "Code, configuration and proposed files.",
        owner: "Engineering",
        status: "existing",
        failureImpact: "Change cannot be reviewed or deployed.",
      },
      {
        system: "Workspace data store",
        role: "Stores requests, requirements, test evidence and decisions.",
        dataExchanged: "Requirement text, artefacts and audit history.",
        owner: "Platform / delivery team",
        status: "existing",
        failureImpact: "Evidence and handover records are incomplete.",
      },
      {
        system: "External integrations",
        role: "Any third-party system touched by the affected process.",
        dataExchanged: "To be confirmed during discovery.",
        owner: "[Integration owner]",
        status: "unknown",
        failureImpact: "If unavailable, the affected process may block or fall back to manual handling.",
      },
    ],
  };
}

export async function generateBaWorkspace(
  seed: ArtefactSeed
): Promise<{ payload: BaWorkspacePayload; model: string; error?: string }> {
  if (!aiReady()) {
    return { payload: fallbackBaWorkspace(seed), model: "template-fallback" };
  }
  const system = `You are a senior business analyst completing the operational BA toolkit for a change.
Produce one JSON object with:
{
  "problem": string,
  "measurement": [{ "metric": string, "baseline": string, "target": string, "current": string, "source": string, "owner": string, "reviewDate": string, "status": "planned" }],
  "compliance": [{ "area": string, "requirement": string, "status": "not_assessed", "owner": string, "evidence": string, "notes": string }],
  "adoption": [{ "audience": string, "impact": string, "channel": string, "trainingPlan": string, "owner": string, "status": "planned" }],
  "systems": [{ "system": string, "role": string, "dataExchanged": string, "owner": string, "status": "existing" | "change_needed" | "new" | "unknown", "failureImpact": string }]
}
Rules:
- Never invent numeric baselines, targets or dates. Say what must be measured or supplied and by whom.
- Compliance must cover legal/terms, privacy, accessibility, operational resilience, financial controls and safety/clinical if relevant.
- Adoption must name affected audiences, training and communication channels.
- Systems must include the target app, repository, data store and any third-party/system dependencies implied by the request.`;
  const user = `Change: ${seed.title}

Request: ${seed.description}

Confirmed brief:
${seed.brief.slice(0, 3000) || "(not captured)"}

BRD narrative:
${seed.brdNarrative.slice(0, 3000) || "(not drafted)"}

Acceptance criteria:
${seed.criteria.map((item) => `- ${item}`).join("\n") || "(none)"}

Stories:
${seed.stories.map((story) => `- ${story.key}: ${story.title}`).join("\n") || "(none)"}

Workspace: ${seed.companyName}
${seed.methodologyBlock.slice(0, 1500)}`;

  try {
    const json = await runAgentJson<Record<string, unknown>>({
      role: "ba",
      routing: seed.routing,
      req: { system, user, jsonShape: "BA workspace plan", maxTokens: 6000 },
    });
    const parsed = parseBaWorkspace(JSON.stringify(json));
    if (!parsed || parsed.measurement.length === 0 || parsed.compliance.length === 0) {
      throw new Error("Model returned an incomplete BA workspace plan");
    }
    return { payload: parsed, model: activeModel() };
  } catch (err) {
    console.warn("[ba-workspace] fell back:", (err as Error).message);
    return {
      payload: fallbackBaWorkspace(seed),
      model: "template-fallback",
      error: (err as Error).message,
    };
  }
}
