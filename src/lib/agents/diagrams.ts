import type { Diagram } from "@prisma/client";
import { runAgentJson, aiReady, pickModel } from "../ai/providers";
import { db } from "../db";
import { features } from "../env";
import type { AgentContext, BrdResult, PlanResult } from "./types";

/**
 * Diagram suite.
 *
 * Every approved brief gets the pictures a BA would normally draw by hand. The
 * catalogue is deliberately broad, because a BA manages more than a flow: the
 * journey, the lanes, the states, the sequence, the data, the classes, the
 * architecture, the org, the capabilities, the scope and the cross-org impact.
 *
 * Output is Mermaid source. That renders in GitHub, Jira, Confluence, Notion and
 * most docs tools, and the BA can edit it as text. Deterministic fallbacks mean
 * a suite always exists even when the model is unavailable.
 */

export type DiagramKind =
  | "process"
  | "journey"
  | "bpmn"
  | "state"
  | "sequence"
  | "erd"
  | "class"
  | "architecture"
  | "org"
  | "capability"
  | "mindmap"
  | "cross-org";

export interface DiagramSpec {
  kind: DiagramKind;
  label: string;
  step: string;
  /** Mermaid root keyword the source must start with. */
  root: string;
}

export const DIAGRAM_SPECS: DiagramSpec[] = [
  { kind: "process", label: "Process flow", step: "Drawing the end-to-end process flow", root: "flowchart" },
  { kind: "journey", label: "User journey", step: "Drawing the user journey", root: "journey" },
  { kind: "bpmn", label: "BPMN lanes", step: "Drawing the BPMN-style swimlanes", root: "flowchart" },
  { kind: "state", label: "State machine", step: "Drawing the state machine", root: "stateDiagram-v2" },
  { kind: "sequence", label: "Sequence", step: "Drawing the interaction sequence", root: "sequenceDiagram" },
  { kind: "erd", label: "Data model", step: "Drawing the entity relationship model", root: "erDiagram" },
  { kind: "class", label: "Class model", step: "Drawing the class model", root: "classDiagram" },
  { kind: "architecture", label: "Architecture", step: "Drawing the architecture view", root: "flowchart" },
  { kind: "org", label: "Org chart", step: "Drawing the organisation chart", root: "flowchart" },
  { kind: "capability", label: "Capability map", step: "Mapping business capabilities", root: "flowchart" },
  { kind: "mindmap", label: "Scope mind map", step: "Drawing the scope mind map", root: "mindmap" },
  { kind: "cross-org", label: "Cross-org impact", step: "Mapping departments, training and process changes", root: "flowchart" },
];

export const DIAGRAM_KINDS: DiagramKind[] = DIAGRAM_SPECS.map((spec) => spec.kind);

export function diagramLabel(kind: string): string {
  return DIAGRAM_SPECS.find((spec) => spec.kind === kind)?.label ?? kind;
}

export interface DiagramInput {
  title: string;
  description: string;
  acceptanceCriteria: string[];
  steps: string[];
  components: string[];
  screens: string[];
  integrations: string[];
}

export interface DiagramDraft {
  kind: DiagramKind;
  title: string;
  source: string;
  notes: string;
}

const MAX_SOURCE = 8000;

function sanitizeLabel(value: string, max = 60): string {
  const clean = value
    .replace(/[\r\n]+/g, " ")
    .replace(/["`<>{}[\]|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function nodeId(prefix: string, index: number): string {
  return `${prefix}${index}`;
}

function list(value: string[]): string[] {
  return value.map((item) => sanitizeLabel(item)).filter(Boolean);
}

/** Deterministic process flow from the plan steps. */
export function fallbackProcess(input: DiagramInput): DiagramDraft {
  const steps = list(input.steps).slice(0, 8);
  const body = steps.length
    ? steps
    : ["Confirm the brief", "Implement the change", "Verify acceptance criteria"];

  const lines = ["flowchart TD", `  S([${sanitizeLabel(input.title)}])`];
  let previous = "S";
  body.forEach((step, index) => {
    const id = nodeId("P", index + 1);
    lines.push(`  ${previous} --> ${id}[${step}]`);
    previous = id;
  });
  lines.push(`  ${previous} --> OK{Acceptance met?}`);
  lines.push("  OK -->|yes| DONE([Released])");
  lines.push("  OK -->|no| FIX[Fix and retest]");
  lines.push("  FIX --> OK");
  return {
    kind: "process",
    title: `Process flow — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "End-to-end flow from request to release, including the rework loop.",
  };
}

/** BPMN-style swimlanes. */
export function fallbackBpmn(input: DiagramInput): DiagramDraft {
  const criteria = list(input.acceptanceCriteria).slice(0, 3);
  const lines = [
    "flowchart LR",
    "  subgraph Customer",
    "    C1[Raise request]",
    "    C2[Review outcome]",
    "  end",
    "  subgraph BA",
    "    B1[Confirm brief]",
    "    B2[Draft requirements]",
    "  end",
    "  subgraph Delivery",
    "    D1[Implement]",
    "    D2[Verify]",
    "  end",
    "  C1 --> B1 --> B2 --> D1 --> D2 --> C2",
  ];
  criteria.forEach((criterion, index) => {
    lines.push(`  D2 -.->|check| Q${index + 1}[${criterion}]`);
  });
  return {
    kind: "bpmn",
    title: `BPMN lanes — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Swimlanes across customer, BA and delivery, with acceptance checks.",
  };
}

/** State machine for the request/feature lifecycle. */
export function fallbackState(input: DiagramInput): DiagramDraft {
  const lines = [
    "stateDiagram-v2",
    "  [*] --> Requested",
    "  Requested --> Analysed: Brief confirmed",
    "  Analysed --> Approved: BRD accepted",
    "  Approved --> InProgress: Build starts",
    "  InProgress --> InReview: Change submitted",
    "  InReview --> InProgress: Defect found",
    "  InReview --> Done: Checks pass",
    "  Done --> [*]",
  ];
  return {
    kind: "state",
    title: `State machine — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Lifecycle states and the transitions that move work forward or back.",
  };
}

/** Architecture view with real design-system and integration names. */
export function fallbackArchitecture(input: DiagramInput): DiagramDraft {
  const components = list(input.components).slice(0, 6);
  const integrations = list(input.integrations).slice(0, 5);
  const lines = [
    "flowchart LR",
    "  UI[Web interface]",
    "  API[Application API]",
    "  DB[(Database)]",
    "  UI --> API --> DB",
  ];
  components.forEach((component, index) => {
    const id = nodeId("C", index + 1);
    lines.push(`  UI --> ${id}[${component}]`);
  });
  integrations.forEach((integration, index) => {
    const id = nodeId("X", index + 1);
    lines.push(`  API --> ${id}[${integration}]`);
  });
  return {
    kind: "architecture",
    title: `Architecture — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Interface, API, data store and the components/integrations it touches.",
  };
}

/** Cross-organisation impact and training map. */
export function fallbackCrossOrg(input: DiagramInput): DiagramDraft {
  const title = sanitizeLabel(input.title, 70);
  const lines = [
    "flowchart TD",
    `  R[${title} release] --> OPS[Operations]`,
    "  R --> SUP[Support]",
    "  R --> FIN[Finance]",
    "  R --> SALES[Sales]",
    "  OPS --> O1[Update SOP]",
    "  OPS --> O2[Team training]",
    "  SUP --> S1[Support macros and FAQs]",
    "  FIN --> F1[Check reporting and controls]",
    "  SALES --> L1[Update collateral]",
  ];
  return {
    kind: "cross-org",
    title: `Cross-org impact — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Departments affected by the release and the training or process change each needs.",
  };
}

/** User journey: stages and the sentiment at each step. */
export function fallbackJourney(input: DiagramInput): DiagramDraft {
  const stages = list(input.steps)
    .slice(0, 3)
    .map((step) => step.replace(/:/g, " "));

  const lines = [
    "journey",
    `  title ${sanitizeLabel(input.title, 70).replace(/[():]/g, " ")}`,
    "  section Discover",
    "    Find the entry point: 3: User",
    "    Understand what it does: 3: User",
    "  section Use",
    ...(stages.length
      ? stages.map((step) => `    ${step}: 3: User`)
      : ["    Complete the task: 2: User"]),
    "  section Confirm",
    "    See the result: 4: User",
  ];
  return {
    kind: "journey",
    title: `User journey — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "The steps a user takes and where the experience is weakest.",
  };
}

/** Interaction sequence between the actors and systems. */
export function fallbackSequence(input: DiagramInput): DiagramDraft {
  const lines = [
    "sequenceDiagram",
    "  autonumber",
    "  actor User",
    "  participant UI as Interface",
    "  participant API as Application API",
    "  participant DB as Database",
    "  User->>UI: Start the change",
    "  UI->>API: Send the request",
    "  API->>DB: Read and write",
    "  DB-->>API: Result",
    "  API-->>UI: Response",
    "  UI-->>User: Show the outcome",
  ];
  return {
    kind: "sequence",
    title: `Sequence — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Who calls whom, in order, including the response path.",
  };
}

/** Entity relationship model for the data the change touches. */
export function fallbackErd(input: DiagramInput): DiagramDraft {
  const lines = [
    "erDiagram",
    "  REQUEST ||--o{ ACCEPTANCE_CRITERION : defines",
    "  REQUEST ||--o{ STORY : breaks_into",
    "  STORY ||--o{ TEST_CASE : verified_by",
    "  REQUEST ||--o{ DIAGRAM : documented_by",
    "  REQUEST ||--o{ VALIDATION_RUN : proved_by",
  ];
  return {
    kind: "erd",
    title: `Data model — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Entities, keys and cardinality for the records the change adds or edits.",
  };
}

/** Class model: the objects and the relationships between them. */
export function fallbackClass(input: DiagramInput): DiagramDraft {
  const lines = [
    "classDiagram",
    "  class Request {",
    "    +String title",
    "    +String status",
    "  }",
    "  class Story {",
    "    +String title",
    "    +Int points",
    "  }",
    "  class Diagram {",
    "    +String kind",
    "    +String source",
    "  }",
    "  class ValidationRun {",
    "    +String phase",
    "    +String verdict",
    "  }",
    "  Request \"1\" --> \"*\" Story : breaks into",
    "  Request \"1\" --> \"*\" Diagram : documents",
    "  Story \"1\" --> \"*\" ValidationRun : proved by",
  ];
  return {
    kind: "class",
    title: `Class model — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Objects, their attributes and how they relate.",
  };
}

/** Org chart: who owns the change and who receives it. */
export function fallbackOrg(input: DiagramInput): DiagramDraft {
  const lines = [
    "flowchart TD",
    `  SPONSOR[Executive sponsor] --> BA[Business analysis]`,
    "  SPONSOR --> PO[Product owner]",
    "  PO --> ENG[Engineering]",
    "  PO --> QA[Quality assurance]",
    "  BA --> OPS[Operations]",
    "  ENG --> OPS",
    "  OPS -.->|process change| TRAIN[Training and comms]",
  ];
  return {
    kind: "org",
    title: `Org chart — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "Reporting lines and the teams that own or receive the change.",
  };
}

/** Capability map: what the business does, grouped by domain. */
export function fallbackCapability(input: DiagramInput): DiagramDraft {
  const lines = [
    "flowchart TD",
    "  subgraph Customer",
    "    C1[Onboarding]",
    "    C2[Self-service]",
    "  end",
    "  subgraph Operations",
    "    O1[Fulfilment]",
    "    O2[Support]",
    "  end",
    "  subgraph Finance",
    "    F1[Billing]",
    "    F2[Reporting]",
    "  end",
    "  C2 --> O1",
    "  O1 --> O2",
    "  O2 --> F1",
    "  F1 --> F2",
  ];
  return {
    kind: "capability",
    title: `Capability map — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "The capabilities the change touches, by business domain.",
  };
}

/** Scope mind map: what is in, out and still open. */
export function fallbackMindmap(input: DiagramInput): DiagramDraft {
  const lines = [
    "mindmap",
    `  root((${sanitizeLabel(input.title, 40).replace(/[()[\]]/g, " ")}))`,
    "    Requirements",
    "      Functional",
    "      Non-functional",
    "    Stories",
    "      Acceptance",
    "      Edge cases",
    "    Risks",
    "      Integration",
    "      Change impact",
  ];
  return {
    kind: "mindmap",
    title: `Scope mind map — ${sanitizeLabel(input.title, 80)}`,
    source: lines.join("\n"),
    notes: "A one-page scope tree the BA can trim with the requester.",
  };
}

export function fallbackDiagrams(input: DiagramInput): DiagramDraft[] {
  return [
    fallbackProcess(input),
    fallbackJourney(input),
    fallbackBpmn(input),
    fallbackState(input),
    fallbackSequence(input),
    fallbackErd(input),
    fallbackClass(input),
    fallbackArchitecture(input),
    fallbackOrg(input),
    fallbackCapability(input),
    fallbackMindmap(input),
    fallbackCrossOrg(input),
  ];
}

const MERMAID_FENCE = /```(?:mermaid)?\s*([\s\S]*?)```/i;
const SAFE_ROOT =
  /^(flowchart|graph|stateDiagram-v2|stateDiagram|sequenceDiagram|classDiagram|erDiagram|journey|gantt|timeline|mindmap|pie|quadrantChart)\b/;

/** Clean model output: strip fences, reject active content, cap length. */
export function sanitizeDiagramSource(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const fenced = raw.match(MERMAID_FENCE);
  let source = (fenced ? fenced[1] : raw).trim();
  if (!source) return null;
  if (/<script|javascript:|on\w+\s*=/i.test(source)) return null;
  if (!SAFE_ROOT.test(source)) return null;
  if (source.length > MAX_SOURCE) source = source.slice(0, MAX_SOURCE);
  return source;
}

/**
 * Merge model drafts with deterministic fallbacks: every kind is present
 * exactly once, in the canonical order, with a valid Mermaid root.
 */
export function normalizeDiagramDrafts(
  json: unknown,
  input: DiagramInput
): DiagramDraft[] {
  const fallbacks = fallbackDiagrams(input);
  const raw = (json as { diagrams?: unknown } | null)?.diagrams;
  const entries = Array.isArray(raw) ? raw : [];

  return DIAGRAM_SPECS.map((spec, index) => {
    const match = entries.find((entry) => {
      const value = entry as { kind?: unknown };
      return String(value?.kind ?? "").trim() === spec.kind;
    }) as Record<string, unknown> | undefined;

    if (!match) return fallbacks[index];

    const source = sanitizeDiagramSource(match.source);
    if (!source) return fallbacks[index];

    const title = sanitizeLabel(String(match.title ?? "").trim(), 90) || fallbacks[index].title;
    return {
      kind: spec.kind,
      title,
      source,
      notes: String(match.notes ?? "").trim().slice(0, 400),
    };
  });
}

const DIAGRAM_SYSTEM = `You are a senior business analyst drawing the diagrams that belong in an approved brief.
Return Mermaid source only (no images, no HTML). Rules:
- process: "flowchart TD" from trigger to outcome, include the rework loop.
- journey: "journey" with stages and a score per step, from the user's point of view.
- bpmn: "flowchart LR" with subgraphs as swimlanes (customer, BA, delivery, operations).
- state: "stateDiagram-v2" with the real states and named transitions.
- sequence: "sequenceDiagram" with the actors, systems and ordered calls, including responses.
- erd: "erDiagram" with entities, keys and cardinality for the records involved.
- class: "classDiagram" with the objects, attributes and relationships.
- architecture: "flowchart LR" showing interface, API, data store, reused components and integrations.
- org: "flowchart TD" showing the reporting lines and the teams that own or receive the change.
- capability: "flowchart TD" grouping what the business does into capability domains, and how the change touches them.
- mindmap: "mindmap" rooted at the scope, with requirements, stories and risks as branches.
- cross-org: "flowchart TD" showing departments affected by the release and the training, SOP or comms change each needs.
Keep each diagram under 40 nodes, use clear human labels, and do not invent components that are not in the context.

Reply with one JSON object only:
{ "diagrams": [ { "kind": "process" | "journey" | "bpmn" | "state" | "sequence" | "erd" | "class" | "architecture" | "org" | "capability" | "mindmap" | "cross-org", "title": string, "source": string, "notes": string } ] }
Include each requested kind exactly once.`;

export async function loadDesignContext(companyId: string): Promise<{
  components: string[];
  screens: string[];
}> {
  const [components, screens, assets] = await Promise.all([
    db.uiComponent.findMany({
      where: { project: { companyId } },
      take: 20,
      select: { name: true },
    }),
    db.screen.findMany({
      where: { project: { companyId } },
      take: 12,
      select: { name: true },
    }),
    db.companyAsset.findMany({
      where: {
        companyId,
        status: "active",
        kind: { in: ["prototype", "component", "design-rule", "screenshot"] },
      },
      take: 10,
      select: { title: true },
    }),
  ]);

  return {
    components: [...components.map((c) => c.name), ...assets.map((a) => a.title)].slice(0, 20),
    screens: screens.map((s) => s.name),
  };
}

/** Generate (or regenerate) the diagram suite for a request. */
export async function runDiagramSuite(
  ctx: AgentContext,
  plan: PlanResult,
  brd: BrdResult,
  options: { onlyMissing?: boolean; lean?: boolean } = {}
): Promise<Diagram[]> {
  const requestId = ctx.request.id;
  const specs = options.lean
    ? DIAGRAM_SPECS.filter((spec) =>
        ["process", "sequence", "erd", "class", "architecture", "state"].includes(spec.kind)
      )
    : DIAGRAM_SPECS;
  const existing = options.onlyMissing
    ? await db.diagram.findMany({ where: { requestId } })
    : [];
  if (options.onlyMissing && existing.length >= specs.length) return existing;
  const keep = new Set(existing.map((diagram) => diagram.kind));
  const design = await loadDesignContext(ctx.request.companyId);
  const integrations = [
    ctx.repo ? `GitHub repo ${ctx.repo}` : "",
    "Jira",
  ].filter(Boolean);

  const input: DiagramInput = {
    title: ctx.request.title,
    description: ctx.request.description,
    acceptanceCriteria: brd.acceptanceCriteria,
    steps: plan.steps,
    components: design.components,
    screens: design.screens,
    integrations,
  };

  const model = pickModel("ba", ctx.modelRouting).model;
  const run = await db.agentRun.create({
    data: {
      requestId,
      role: "ba",
      status: "running",
      step: "Drawing the diagram suite — flow, journey, lanes, states, sequence, data, class, architecture, org, capability, scope and impact",
      model,
    },
  });

  let drafts: DiagramDraft[];
  let runError: string | null = null;

  try {
    if (!features.ai || !aiReady()) throw new Error("no AI provider is configured");

    // Two batches keep each completion inside the model's output budget; the
    // full suite is too large for one JSON reply.
    const batchSize = 6;
    const batches: DiagramSpec[][] = [];
    for (let index = 0; index < specs.length; index += batchSize) {
      batches.push(specs.slice(index, index + batchSize));
    }

    const collected: unknown[] = [];
    let failure: string | null = null;

    for (const batch of batches) {
      try {
        const json = await runAgentJson<unknown>({
          role: "ba",
          routing: ctx.modelRouting ?? null,
          req: {
            system: DIAGRAM_SYSTEM,
            user: [
              `Request: ${input.title}`,
              `Description: ${input.description}`,
              "",
              "Acceptance criteria:",
              ...input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`),
              "",
              "Implementation steps:",
              ...input.steps.map((s, i) => `${i + 1}. ${s}`),
              "",
              "Design-system components and assets:",
              input.components.length ? input.components.map((c) => `- ${c}`).join("\n") : "(none recorded)",
              "",
              "Screens:",
              input.screens.length ? input.screens.map((s) => `- ${s}`).join("\n") : "(none recorded)",
              "",
              `Integrations: ${integrations.join(", ")}`,
              "",
              `Draw these kinds: ${batch.map((spec) => spec.kind).join(", ")}.`,
            ].join("\n"),
            maxTokens: 3200,
          },
        });
        const raw = (json as { diagrams?: unknown } | null)?.diagrams;
        if (Array.isArray(raw)) collected.push(...raw);
      } catch (err) {
        failure = (err as Error).message;
      }
    }

    if (collected.length === 0) throw new Error(failure ?? "the model returned no diagrams");
    if (failure) {
      await ctx.log(
        `One diagram batch failed (${failure}); missing kinds were filled with deterministic drafts.`,
        { error: failure }
      );
    }
    drafts = normalizeDiagramDrafts({ diagrams: collected }, input);
  } catch (err) {
    runError = (err as Error).message;
    drafts = fallbackDiagrams(input);
    await ctx.log(
      `Diagram agent failed (${runError}); deterministic diagrams recorded — review before release.`,
      { error: runError }
    );
  }

  const saved: Diagram[] = [];
  for (const draft of drafts) {
    if (keep.has(draft.kind)) {
      const row = existing.find((diagram) => diagram.kind === draft.kind);
      if (row) saved.push(row);
      continue;
    }
    const row = await db.diagram.upsert({
      where: { requestId_kind: { requestId, kind: draft.kind } },
      create: {
        companyId: ctx.request.companyId,
        requestId,
        kind: draft.kind,
        title: draft.title,
        source: draft.source,
        notes: draft.notes,
        model: runError ? "fallback" : model,
      },
      update: {
        title: draft.title,
        source: draft.source,
        notes: draft.notes,
        model: runError ? "fallback" : model,
      },
    });
    saved.push(row);
    await ctx.log(`${diagramLabel(draft.kind)} diagram ready (${runError ? "fallback" : model}).`, {
      kind: draft.kind,
    });
  }

  await db.agentRun.update({
    where: { id: run.id },
    data: { status: runError ? "error" : "done", finishedAt: new Date(), error: runError },
  });

  return saved;
}

/** Mermaid blocks for the builder prompt and the pull-request body. */
export function diagramNotes(
  diagrams: { kind: string; title: string; source: string }[]
): string {
  return DIAGRAM_SPECS.map((spec) => {
    const diagram = diagrams.find((d) => d.kind === spec.kind);
    if (!diagram) return "";
    return `### ${spec.label}: ${diagram.title}\n\`\`\`mermaid\n${diagram.source}\n\`\`\``;
  })
    .filter(Boolean)
    .join("\n\n");
}
