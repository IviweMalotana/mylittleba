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
  /** What this diagram must actually communicate; used in prompts and validation. */
  definition: string;
}

export const DIAGRAM_SPECS: DiagramSpec[] = [
  {
    kind: "process",
    label: "Process flow",
    step: "Drawing the end-to-end process flow",
    root: "flowchart",
    definition:
      "The actual user/system workflow for this change through real screens, routes and services, with trigger, outcome and error/rework branch.",
  },
  {
    kind: "journey",
    label: "User journey",
    step: "Drawing the user journey",
    root: "journey",
    definition:
      "The affected user's stages and sentiment inside the product, with real screen touchpoints and scored steps.",
  },
  {
    kind: "bpmn",
    label: "BPMN lanes",
    step: "Drawing the BPMN-style swimlanes",
    root: "flowchart",
    definition:
      "Swimlanes across the real user roles and application layers (UI, route/action, service/lib, data) that execute the change.",
  },
  {
    kind: "state",
    label: "State machine",
    step: "Drawing the state machine",
    root: "stateDiagram-v2",
    definition:
      "Real application/domain states and named transitions for the affected feature, with an initial and terminal/error state — not a ticket lifecycle.",
  },
  {
    kind: "sequence",
    label: "Sequence",
    step: "Drawing the interaction sequence",
    root: "sequenceDiagram",
    definition:
      "Runtime call order Actor -> UI page/component -> route/server action/API -> service/lib -> data store or real external dependency, including responses and side effects.",
  },
  {
    kind: "erd",
    label: "Data model",
    step: "Drawing the entity relationship model",
    root: "erDiagram",
    definition:
      "Real records/tables (attributes, keys, cardinality) that this change reads, writes or reuses; never invented project-management entities.",
  },
  {
    kind: "class",
    label: "Class model",
    step: "Drawing the class model",
    root: "classDiagram",
    definition:
      "Real classes/modules/components/services with their key fields, functions/methods and relationships from the affected code.",
  },
  {
    kind: "architecture",
    label: "Architecture",
    step: "Drawing the architecture view",
    root: "flowchart",
    definition:
      "Runtime architecture from UI components -> routes/actions/APIs -> services/lib -> data store, including only integrations evidenced by this repository.",
  },
  {
    kind: "org",
    label: "Org chart",
    step: "Drawing the organisation chart",
    root: "flowchart",
    definition:
      "The product's real user roles/actors and where they interact with the affected screens or feature — not the software delivery team.",
  },
  {
    kind: "capability",
    label: "Capability map",
    step: "Mapping business capabilities",
    root: "flowchart",
    definition:
      "The product capabilities/screens/modules touched by this change, grouped into domains that exist in this repository.",
  },
  {
    kind: "mindmap",
    label: "Scope mind map",
    step: "Drawing the scope mind map",
    root: "mindmap",
    definition:
      "A scope tree rooted at the change, branching into the real affected files/modules, behaviours, states, data and risks.",
  },
  {
    kind: "cross-org",
    label: "Cross-org impact",
    step: "Mapping departments, training and process changes",
    root: "flowchart",
    definition:
      "Customer touchpoints and business functions affected by this application change, plus the operational/copy/process updates each needs.",
  },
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

export interface DiagramValidationOptions {
  /** Require at least one repo/request-specific term in the diagram. */
  groundingTerms?: string[];
  /** Set true only when the request itself is about delivery tooling. */
  allowTooling?: boolean;
}

/**
 * Check that a Mermaid source actually is the kind of diagram promised by the
 * catalogue: correct Mermaid root, required structural markers, no project
 * tooling (unless requested) and grounded in real repository terms.
 */
export function validateDiagramDraft(
  kind: DiagramKind | string,
  rawSource: unknown,
  title = "",
  options: DiagramValidationOptions = {}
): { ok: boolean; reason?: string } {
  const spec = DIAGRAM_SPECS.find((item) => item.kind === kind);
  if (!spec) return { ok: false, reason: `unknown diagram kind: ${kind}` };
  const source = sanitizeDiagramSource(rawSource);
  if (!source) return { ok: false, reason: "invalid or unsafe Mermaid source" };
  if (!new RegExp(`^${spec.root}\\b`).test(source)) {
    return { ok: false, reason: `${kind} must start with ${spec.root}` };
  }
  const hasArrow = /-->|-.->|==>/.test(source);
  switch (kind) {
    case "sequence":
      if (!/^\s*(?:participant|actor)\b/m.test(source)) {
        return { ok: false, reason: "sequence needs participant/actor declarations" };
      }
      if (!/->>/.test(source) || !/-->>/.test(source)) {
        return { ok: false, reason: "sequence needs calls and responses (->> and -->>)" };
      }
      break;
    case "erd":
      if (!/(\|\|--o\{|\|\|--o\||\}o--\|\||\|\|--\|\|)/.test(source)) {
        return { ok: false, reason: "ERD needs a relationship with cardinality" };
      }
      break;
    case "class":
      if (!/^\s*class\s+\w+/m.test(source)) {
        return { ok: false, reason: "class model needs at least one class" };
      }
      if (!/(-->|--\|>|\.\.>|--\*|o--)/.test(source)) {
        return { ok: false, reason: "class model needs relationships between classes" };
      }
      break;
    case "state":
      if (!/\[\*\]/.test(source) || !/-->/.test(source)) {
        return { ok: false, reason: "state machine needs [*] and transitions" };
      }
      break;
    case "journey":
      if (!/^\s*section\b/m.test(source) || !/:\s*\d+\s*:/.test(source)) {
        return { ok: false, reason: "user journey needs sections and scored steps" };
      }
      break;
    case "mindmap":
      if (!/root\(\(/.test(source)) {
        return { ok: false, reason: "mindmap needs a root((...)) node" };
      }
      break;
    default:
      if (!hasArrow) return { ok: false, reason: `${kind} needs connected nodes` };
      if (source.split(/\r?\n/).filter((line) => line.trim()).length < 3) {
        return { ok: false, reason: `${kind} is too thin to explain the workflow` };
      }
  }
  if (!options.allowTooling && mentionsProjectTooling(`${title} ${source}`)) {
    return { ok: false, reason: "application diagram must not mention delivery/project tooling" };
  }
  if (options.groundingTerms && options.groundingTerms.length > 0) {
    const haystack = `${title} ${source}`.toLowerCase();
    const grounded = options.groundingTerms.some(
      (term) => term.length >= 3 && haystack.includes(term.toLowerCase())
    );
    if (!grounded) {
      return { ok: false, reason: "diagram is not grounded in repository or request terms" };
    }
  }
  return { ok: true };
}

export function diagramMeetsDefinition(
  kind: string,
  source: unknown,
  title = "",
  options: DiagramValidationOptions = {}
): boolean {
  return validateDiagramDraft(kind, source, title, options).ok;
}

/**
 * Merge model drafts with deterministic fallbacks: every kind is present
 * exactly once, in the canonical order, with a valid Mermaid root and shape.
 */
export function normalizeDiagramDrafts(
  json: unknown,
  input: DiagramInput,
  options: DiagramValidationOptions = {}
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
    const validation = validateDiagramDraft(spec.kind, source, title, options);
    if (!validation.ok) return fallbacks[index];
    return {
      kind: spec.kind,
      title,
      source,
      notes: String(match.notes ?? "").trim().slice(0, 400),
    };
  });
}

const DIAGRAM_SYSTEM = `You are a senior software architect and business analyst drawing UML/diagrams of the ACTUAL application code and how it works at runtime.
Return Mermaid source only (no images, no HTML).
Core rule: every diagram must describe the repository under change — its real pages, components, API routes, server actions, services/lib modules, database models and runtime call flow — NOT the software-delivery process or project-management tools.
- NEVER include GitHub, GitLab, Bitbucket, Jira, CI/CD pipelines, pull requests, code review, sprint/backlog, BA/developer/delivery-team roles or project tracking as nodes or participants unless the user's request explicitly asks to change those tools or integrations. Do not diagram the tools used to build the app.
- Use real names grounded in the code context, changed files and request (e.g. real page/component/module/model names) instead of generic filler. Do not invent modules, tables or integrations that are not in the context.
Kind rules:
- process: "flowchart TD" showing the actual user/system workflow this feature runs through, from trigger to outcome, including the error/rework branch.
- journey: "journey" with the user's real interaction stages and a score per step inside the product.
- bpmn: "flowchart LR" with swimlanes for the real user roles and application layers (UI, route/action, service, data store) that participate in this flow.
- state: "stateDiagram-v2" with the real application/domain states for this feature and named transitions (not a ticket/project lifecycle).
- sequence: "sequenceDiagram" with the real runtime call order: Actor -> UI page/component -> route/server action/API -> service/lib -> data model/database, including responses and side effects.
- erd: "erDiagram" with the real records/tables, keys and cardinality this change touches or reuses.
- class: "classDiagram" with the real classes/modules/components/services, their key fields/methods and relationships.
- architecture: "flowchart LR" showing the real runtime architecture: UI components -> routes/actions/APIs -> services/lib -> data store, plus only integrations that actually exist in this codebase. No delivery tooling.
- org: "flowchart TD" showing the product's real user roles/actors and how they use the affected area of the app.
- capability: "flowchart TD" grouping the product capabilities/screens/modules and how this change touches them.
- mindmap: "mindmap" rooted at the change, branching into the real affected files/modules, behaviours, states and risks.
- cross-org: "flowchart TD" showing the business functions/customer touchpoints affected by this app change and the operational changes each needs.
Keep each diagram under 40 nodes, use clear human labels, and prefer concrete code/module/model names from the codebase context.

Reply with one JSON object only:
{ "diagrams": [ { "kind": "process" | "journey" | "bpmn" | "state" | "sequence" | "erd" | "class" | "architecture" | "org" | "capability" | "mindmap" | "cross-org", "title": string, "source": string, "notes": string } ] }
Include each requested kind exactly once.`;

/** Project/delivery tooling that should not leak into application UMLs. */
export function mentionsProjectTooling(text: string): boolean {
  return /\b(github|gitlab|bitbucket|jira|jenkins|sprint|backlog|pull request|pull requests|delivery team|ci\/cd|ci pipeline)\b/i.test(
    text
  ) || /\bCI\b/.test(text);
}

/** Load the synced repository code model so diagrams describe real code, not generic BA process. */
async function loadCodeContext(companyId: string, requestTitle: string, requestDescription: string): Promise<{
  repo: string;
  files: string[];
  baseline: Array<{ label: string; source: string }>;
}> {
  try {
    const outputs = await db.workspaceOutput.findMany({
      where: { companyId, kind: { in: ["code", "uml"] } },
      select: { kind: true, dataJson: true, sourceSha: true },
    });
    const codeRow = outputs.find((row) => row.kind === "code");
    const umlRow = outputs.find((row) => row.kind === "uml");
    let repo = "";
    let files: string[] = [];
    if (codeRow?.dataJson) {
      const data = JSON.parse(codeRow.dataJson) as { repo?: unknown; paths?: unknown };
      if (typeof data.repo === "string") repo = data.repo;
      if (Array.isArray(data.paths)) {
        const requestWords = `${requestTitle} ${requestDescription}`
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((word) => word.length >= 4);
        const paths = data.paths.filter((p): p is string => typeof p === "string");
        const scored = paths
          .map((path) => {
            const lower = path.toLowerCase();
            if (/^(node_modules|\.next|docs\/|public\/|package-lock\.json|bun\.lock)/.test(lower)) return { path, score: -1 };
            if (/\.(png|jpe?g|webp|gif|svg|ico|mp4|lock)$/i.test(lower)) return { path, score: -1 };
            let score = /^(src|app|pages|components|lib|server|prisma|api)\//.test(lower) ? 2 : 0;
            if (/schema\.prisma$|package\.json$/.test(lower)) score += 4;
            // Prefer files whose names match the request vocabulary.
            for (const word of requestWords) {
              if (lower.includes(word)) score += 3;
            }
            return { path, score };
          })
          .filter((item) => item.score >= 0)
          .sort((a, b) => b.score - a.score);
        files = scored.slice(0, 70).map((item) => item.path);
      }
    }
    let baseline: Array<{ label: string; source: string }> = [];
    if (umlRow?.dataJson) {
      const data = JSON.parse(umlRow.dataJson) as {
        diagrams?: Array<{ label?: unknown; source?: unknown }>;
      };
      baseline = (Array.isArray(data.diagrams) ? data.diagrams : [])
        .filter(
          (diagram) =>
            typeof diagram?.label === "string" &&
            typeof diagram?.source === "string" &&
            /system context|components|data model|class model|api routes/i.test(diagram.label)
        )
        .slice(0, 3)
        .map((diagram) => ({
          label: String(diagram.label),
          source: String(diagram.source).slice(0, 1100),
        }));
    }
    return { repo, files, baseline };
  } catch {
    return { repo: "", files: [], baseline: [] };
  }
}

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

const GROUNDING_STOP = new Set([
  "flowchart", "graph", "subgraph", "end", "class", "classdiagram", "sequencediagram",
  "erdiagram", "statediagram", "participant", "actor", "autonumber", "string", "number",
  "boolean", "datetime", "optional", "section", "title", "journey", "mindmap", "root",
  "edge", "node", "nodes", "label", "labels", "style", "link", "click", "that", "this",
  "with", "from", "into", "when", "then", "should", "must", "have", "been", "will", "your",
  "their", "they", "them", "about", "after", "before", "under", "over", "also", "only",
  "more", "most", "each", "such", "than", "true", "false", "null", "none", "user", "users",
  "system", "systems", "page", "pages", "screen", "screens", "component", "components",
  "service", "services", "module", "modules", "route", "routes", "data", "database", "store",
  "app", "application", "interface", "request", "response", "client", "server", "state",
  "states", "flow", "process", "feature", "change", "update", "updates", "add", "adds",
  "added", "make", "makes", "using", "used", "work", "works", "working", "actual", "real",
  "runtime", "existing", "current", "new", "src", "lib", "components", "prisma", "schema",
  "index", "layout", "page", "route", "file", "files",
]);

function addGroundingTerms(target: Set<string>, text: string): void {
  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9]{3,}/g)) {
    const term = match[0];
    if (!GROUNDING_STOP.has(term)) target.add(term);
  }
}

function buildGroundingTerms(
  codeContext: { repo: string; files: string[]; baseline: Array<{ label: string; source: string }> },
  design: { components: string[]; screens: string[] },
  input: DiagramInput
): string[] {
  const terms = new Set<string>();
  addGroundingTerms(terms, `${input.title} ${input.description}`);
  addGroundingTerms(terms, `${input.components.join(" ")} ${input.screens.join(" ")}`);
  addGroundingTerms(terms, `${codeContext.repo} ${codeContext.files.join(" ")}`);
  for (const diagram of codeContext.baseline) {
    addGroundingTerms(terms, `${diagram.label} ${diagram.source}`);
  }
  return [...terms].slice(0, 400);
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
  const codeContext = await loadCodeContext(
    ctx.request.companyId,
    ctx.request.title,
    ctx.request.description
  );
  // Never inject GitHub/Jira/delivery tooling into application UMLs. Real
  // integrations should be evidenced by the repository code context instead.
  const integrations: string[] = [];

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
              "Repository code context (ground every diagram in this real code):",
              codeContext.repo ? `Repository: ${codeContext.repo}` : "Repository: (synced code snapshot)",
              "Real source files (prioritised for this request):",
              codeContext.files.length
                ? codeContext.files.map((file) => `- ${file}`).join("\n")
                : "(no source file list available)",
              "",
              ...(codeContext.baseline.length
                ? [
                    "Existing code-grounded baseline diagrams (keep the same real system vocabulary):",
                    ...codeContext.baseline.flatMap((diagram) => [
                      `### ${diagram.label}`,
                      diagram.source,
                    ]),
                    "",
                  ]
                : []),
              "Important: describe the application's code and runtime workings. Do NOT include GitHub, Jira, CI/CD, pull requests, sprints, backlogs, BA/developer/delivery-team roles or project tracking unless the user request explicitly changes those tools.",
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
    const allowTooling = mentionsProjectTooling(`${input.title} ${input.description}`);
    drafts = normalizeDiagramDrafts({ diagrams: collected }, input, {
      allowTooling,
      groundingTerms: buildGroundingTerms(codeContext, design, input),
    });
    // Guard against project-tooling leaking into application UMLs.
    if (!allowTooling) {
      const fallbacks = fallbackDiagrams(input);
      drafts = drafts.map((draft) => {
        if (!mentionsProjectTooling(`${draft.title} ${draft.source} ${draft.notes}`)) return draft;
        const fallback = fallbacks.find((item) => item.kind === draft.kind);
        return fallback
          ? {
              ...fallback,
              notes: `${fallback.notes} (Model draft referenced delivery tooling, so the code-grounded fallback was used.)`,
            }
          : draft;
      });
    }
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
