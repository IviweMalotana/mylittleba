/**
 * Methodology compliance checklist.
 *
 * The methodology catalog declares the artefacts and gates a process pack
 * expects. This module maps those expectations onto the evidence a request
 * actually carries so the request page can show what is evidenced and what is
 * still missing.
 *
 * Honesty rule: an artefact or gate is only "satisfied" when the product
 * produces or records that evidence. Built-in methodology keys with no mapping
 * are reported as "unsupported" — they are not counted as done and are excluded
 * from the score. Unknown keys introduced by a custom pack still fall back to
 * their stage evidence.
 *
 * Read-only by design: a low score is information for the team, not a pipeline
 * blocker. The result is a pure projection of its inputs.
 */

import {
  METHODOLOGY_PROFILES,
  type MyLittleBAStage,
  type ResolvedMethodology,
} from "./catalog";

export type ComplianceStatus = "satisfied" | "missing" | "unsupported";

export interface ComplianceArtifactStatus {
  key: string;
  label: string;
  stage: MyLittleBAStage;
  status: ComplianceStatus;
}

export interface ComplianceGateStatus {
  key: string;
  label: string;
  stage: MyLittleBAStage;
  approver: string;
  status: ComplianceStatus;
}

export interface ComplianceResult {
  artifacts: ComplianceArtifactStatus[];
  gates: ComplianceGateStatus[];
  /** Percentage (0–100) of *supported* artefacts + gates that are evidenced. */
  score: number;
  satisfiedArtifacts: number;
  totalArtifacts: number;
  supportedArtifacts: number;
  satisfiedGates: number;
  totalGates: number;
  supportedGates: number;
  unsupportedArtifacts: number;
  unsupportedGates: number;
}

/**
 * The slice of a request that counts as evidence. Kept structural (not tied to
 * the Prisma types) so callers can pass the loaded relations directly and the
 * function stays pure.
 */
export interface ComplianceRequest {
  discoveryState: string;
  brd: { narrative: string; gherkin: string; acceptanceCriteria: string } | null;
  uxCheck: { summary: string } | null;
  impact: { summary: string } | null;
  plan: { summary: string } | null;
  build: { summary: string } | null;
  checks: ReadonlyArray<{ kind: string; passed: boolean }>;
  pullReq: { url: string } | null;
  approvals: ReadonlyArray<{ decision: string }>;
  designPrototypeUrl?: string | null;
  /** True when at least one story exists. */
  stories?: boolean;
  /** True when at least one diagram exists. */
  diagrams?: boolean;
  /** True when a business case artefact has been generated. */
  businessCase?: boolean;
  /** True when a UAT pack has been generated. */
  uatPack?: boolean;
  /** True when a change/training pack has been generated. */
  changePack?: boolean;
  /** True when every acceptance criterion is traced to a test or a run. */
  traceability?: boolean;
  /** True when at least one UAT defect has been logged. */
  defects?: boolean;
}

interface Evidence {
  discoveryConfirmed: boolean;
  brd: boolean;
  ux: boolean;
  designPrototype: boolean;
  impact: boolean;
  plan: boolean;
  build: boolean;
  anyCheck: boolean;
  passingCheck: boolean;
  pullRequest: boolean;
  acceptedApproval: boolean;
  analysis: boolean;
  stories: boolean;
  diagrams: boolean;
  businessCase: boolean;
  uatPack: boolean;
  changePack: boolean;
  traceability: boolean;
  defects: boolean;
}

function collectEvidence(request: ComplianceRequest): Evidence {
  const checks = request.checks ?? [];
  const brd = Boolean(request.brd);
  return {
    discoveryConfirmed: request.discoveryState === "confirmed",
    brd,
    ux: Boolean(request.uxCheck) || Boolean(request.designPrototypeUrl?.trim()),
    designPrototype: Boolean(request.designPrototypeUrl?.trim()),
    impact: Boolean(request.impact),
    plan: Boolean(request.plan),
    build: Boolean(request.build),
    anyCheck: checks.length > 0,
    passingCheck: checks.some((check) => check.passed),
    pullRequest: Boolean(request.pullReq),
    acceptedApproval: (request.approvals ?? []).some(
      (approval) => approval.decision.toUpperCase() === "ACCEPTED"
    ),
    analysis: brd || Boolean(request.impact),
    stories: Boolean(request.stories),
    diagrams: Boolean(request.diagrams),
    businessCase: Boolean(request.businessCase),
    uatPack: Boolean(request.uatPack),
    changePack: Boolean(request.changePack),
    traceability: Boolean(request.traceability),
    defects: Boolean(request.defects),
  };
}

/**
 * Artefact key -> evidence the product actually holds. Everything mapped here
 * is a real artefact or a computed projection of real data.
 */
const ARTIFACT_EVIDENCE: Record<string, keyof Evidence> = {
  // Analysis framing. The problem and scope live in the BRD narrative.
  "problem-statement": "brd",
  "problem-definition": "brd",
  "scope-statement": "brd",
  "solution-scope": "brd",
  "discovery-evidence": "discoveryConfirmed",
  "agile-ba-approach": "discoveryConfirmed",
  "ba-plan": "plan",

  // Commercial.
  "business-case": "businessCase",
  "risk-list": "businessCase",

  // Requirements.
  "requirements-document": "brd",
  "requirements-specification": "brd",
  "requirements-structure": "brd",
  "business-rules": "brd",
  "example-map": "brd",
  "feature-file": "brd",
  "requirements-traceability": "traceability",
  "traceability-matrix": "traceability",
  "decision-log": "acceptedApproval",

  // UX.
  "usability-findings": "ux",
  prototype: "ux",
  "prototype-test": "uatPack",

  // Plan / backlog. These are represented by the implementation plan, the
  // stories and the delivery handoffs the product actually stores.
  "product-backlog": "plan",
  "backlog-ready": "plan",
  "team-backlog": "plan",
  "requirement-areas": "plan",
  features: "plan",
  "dependency-map": "stories",
  "test-plan": "uatPack",
  "test-conditions": "uatPack",
  "quality-plan": "uatPack",
  "change-enablement": "changePack",

  // QA / acceptance.
  "acceptance-tests": "passingCheck",
  "definition-of-done": "passingCheck",
  "coverage-matrix": "traceability",
  "defect-report": "defects",
};

/** Gates the product can genuinely evidence. */
const GATE_EVIDENCE: Record<string, keyof Evidence> = {
  // Discovery.
  "context-confirmed": "discoveryConfirmed",
  "problem-validated": "discoveryConfirmed",
  "discovery-complete": "discoveryConfirmed",
  "job-validated": "discoveryConfirmed",
  "charter-approved": "discoveryConfirmed",
  "business-approval": "acceptedApproval",

  // Analysis.
  "scope-agreed": "analysis",
  "approach-agreed": "analysis",
  "lean-portfolio": "analysis",
  "definition-approved": "analysis",
  "problem-framed": "analysis",
  initiation: "analysis",
  "scope-baseline": "analysis",

  // Requirements approvals.
  "requirements-approved": "acceptedApproval",
  "requirements-baseline": "acceptedApproval",
  "requirements-accepted": "acceptedApproval",
  "examples-agreed": "acceptedApproval",
  approval: "acceptedApproval",

  // UX.
  "solution-validated": "ux",
  "prototype-tested": "ux",

  // Plan.
  "change-approved": "plan",
  "solution-approval": "plan",
  "backlog-ready": "plan",
  "backlog-refined": "plan",
  ready: "plan",
  "requirement-area-agreed": "plan",
  "test-strategy-approved": "plan",
  "architecture-review": "plan",

  // QA.
  "traceability-complete": "traceability",
  "acceptance-passed": "passingCheck",
  "exit-criteria-met": "passingCheck",
  "flow-review": "uatPack",
};

/**
 * Built-in keys the catalogue knows about. A key in this set with no explicit
 * evidence mapping is reported as unsupported rather than guessed from its
 * stage. Custom pack keys are not in this set and keep the stage fallback.
 */
const BUILTIN_ARTEFACT_KEYS = new Set(
  Object.values(METHODOLOGY_PROFILES).flatMap((profile) =>
    profile.artifacts.map((artifact) => artifact.key)
  )
);
const BUILTIN_GATE_KEYS = new Set(
  Object.values(METHODOLOGY_PROFILES).flatMap((profile) =>
    profile.gates.map((gate) => gate.key)
  )
);

function artifactFallback(stage: MyLittleBAStage, evidence: Evidence): boolean {
  switch (stage) {
    case "intake":
      return true;
    case "discovery":
      return evidence.discoveryConfirmed;
    case "analysis":
      return evidence.analysis;
    case "requirements":
      return evidence.brd;
    case "ux":
      return evidence.ux;
    case "plan":
      return evidence.plan;
    case "build":
      return evidence.build;
    case "qa":
      return evidence.anyCheck;
    case "release":
      return evidence.pullRequest;
  }
}

function gateFallback(stage: MyLittleBAStage, evidence: Evidence): boolean {
  switch (stage) {
    case "intake":
      return true;
    case "discovery":
      return evidence.discoveryConfirmed;
    case "analysis":
      return evidence.analysis;
    case "requirements":
      return evidence.acceptedApproval;
    case "ux":
      return evidence.ux;
    case "plan":
      return evidence.plan;
    case "build":
      return evidence.build;
    case "qa":
      return evidence.passingCheck;
    case "release":
      return evidence.pullRequest;
  }
}

function evaluate(input: {
  key: string;
  stage: MyLittleBAStage;
  mapping: Record<string, keyof Evidence>;
  builtin: Set<string>;
  fallback: (stage: MyLittleBAStage, evidence: Evidence) => boolean;
  evidence: Evidence;
}): ComplianceStatus {
  const evidenceKey = input.mapping[input.key];
  if (evidenceKey) return input.evidence[evidenceKey] ? "satisfied" : "missing";
  if (input.builtin.has(input.key)) return "unsupported";
  return input.fallback(input.stage, input.evidence) ? "satisfied" : "missing";
}

export function computeCompliance(
  methodology: ResolvedMethodology,
  request: ComplianceRequest
): ComplianceResult {
  const evidence = collectEvidence(request);

  const artifacts: ComplianceArtifactStatus[] = methodology.artifacts.map((artifact) => ({
    key: artifact.key,
    label: artifact.label,
    stage: artifact.stage,
    status: evaluate({
      key: artifact.key,
      stage: artifact.stage,
      mapping: ARTIFACT_EVIDENCE,
      builtin: BUILTIN_ARTEFACT_KEYS,
      fallback: artifactFallback,
      evidence,
    }),
  }));

  const gates: ComplianceGateStatus[] = methodology.gates.map((gate) => ({
    key: gate.key,
    label: gate.label,
    stage: gate.stage,
    approver: gate.approver,
    status: evaluate({
      key: gate.key,
      stage: gate.stage,
      mapping: GATE_EVIDENCE,
      builtin: BUILTIN_GATE_KEYS,
      fallback: gateFallback,
      evidence,
    }),
  }));

  const supportedArtifacts = artifacts.filter((item) => item.status !== "unsupported").length;
  const supportedGates = gates.filter((item) => item.status !== "unsupported").length;
  const satisfiedArtifacts = artifacts.filter((item) => item.status === "satisfied").length;
  const satisfiedGates = gates.filter((item) => item.status === "satisfied").length;
  const supported = supportedArtifacts + supportedGates;
  const satisfied = satisfiedArtifacts + satisfiedGates;

  return {
    artifacts,
    gates,
    // A pack with nothing the product can evidence is trivially compliant.
    score: supported === 0 ? 100 : Math.round((satisfied / supported) * 100),
    satisfiedArtifacts,
    totalArtifacts: artifacts.length,
    supportedArtifacts,
    satisfiedGates,
    totalGates: gates.length,
    supportedGates,
    unsupportedArtifacts: artifacts.length - supportedArtifacts,
    unsupportedGates: gates.length - supportedGates,
  };
}
