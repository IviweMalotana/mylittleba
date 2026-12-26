/**
 * Domain string-literal types.
 *
 * SQLite has no native enums, so these columns are stored as plain strings in
 * Prisma. This module is the single source of truth for their allowed values,
 * replacing the enums we'd otherwise import from `@prisma/client`.
 */

export type Role =
  | "OWNER"
  | "ADMIN"
  | "BA"
  | "PRODUCT"
  | "DEVELOPER"
  | "QA"
  | "VIEWER"
  // Legacy — pre-expanded role set, kept so existing seeds / rows still read.
  | "COLLABORATOR"
  | "STAKEHOLDER";

export const ROLES: Role[] = [
  "OWNER",
  "ADMIN",
  "BA",
  "PRODUCT",
  "DEVELOPER",
  "QA",
  "VIEWER",
  "COLLABORATOR",
  "STAKEHOLDER",
];

export type RequestType = "UNKNOWN" | "BUG" | "FEATURE";

/**
 * Full ticket lifecycle from the product spec.
 *
 * The legacy MyLittleBA pipeline (INTAKE / UX_CHECK / BRD_DRAFTING / ...) is kept
 * so existing rows still parse; the new stages (ANALYSIS, QUESTIONS,
 * REQUIREMENTS_DRAFT, ACCEPTED, BUILD_READY, DESIGN_UX, VERIFICATION) match
 * the canonical chain in `docs/PRODUCT-SPEC.md`.
 *
 * A build cannot begin until the relevant requirements are accepted. The
 * orchestrator enforces this by refusing to transition past
 * AWAITING_APPROVAL / AWAITING_ACCEPTANCE without an ACCEPTED decision.
 */
export type RequestStatus =
  // Discovery (stakeholder interview before any drafting)
  | "DISCOVERY"
  // New (spec)
  | "INTAKE"
  | "ANALYSIS"
  | "QUESTIONS"
  | "REQUIREMENTS_DRAFT"
  | "AWAITING_ACCEPTANCE"
  | "ACCEPTED"
  | "BUILD_READY"
  | "DESIGN_UX"
  | "TEAM_PLANNING"
  | "AWAITING_TEAM_VALIDATION"
  | "READY_FOR_DEV"
  | "BUILDING"
  | "QA"
  | "REGRESSION"
  | "VERIFICATION"
  | "DONE"
  // Legacy MyLittleBA statuses (still emitted by the current orchestrator)
  | "UX_CHECK"
  | "BRD_DRAFTING"
  | "AWAITING_APPROVAL"
  | "PLANNING"
  | "TESTING"
  | "BUGFIX_REVIEW"
  | "PR_CREATED"
  | "REJECTED"
  | "FAILED";

export const LIFECYCLE_ORDER: RequestStatus[] = [
  "DISCOVERY",
  "INTAKE",
  "ANALYSIS",
  "QUESTIONS",
  "REQUIREMENTS_DRAFT",
  "AWAITING_ACCEPTANCE",
  "ACCEPTED",
  "BUILD_READY",
  "DESIGN_UX",
  "TEAM_PLANNING",
  "AWAITING_TEAM_VALIDATION",
  "READY_FOR_DEV",
  "BUILDING",
  "QA",
  "REGRESSION",
  "VERIFICATION",
  "DONE",
];

export type ApprovalDecision = "ACCEPTED" | "REJECTED" | "ALTERED";

/**
 * The agent roles that can be assigned a specific provider:model via
 * `Company.modelRouting`. Keep this list in sync with the model-routing UI.
 */
export type AgentRole =
  | "ba"
  | "product"
  | "ux"
  | "copy"
  | "frontend"
  | "backend"
  | "devops"
  | "qa"
  | "release"
  | "docs"
  | "impact"
  | "questions"
  | "process_architect";

export const AGENT_ROLES: AgentRole[] = [
  "ba",
  "product",
  "ux",
  "copy",
  "frontend",
  "backend",
  "devops",
  "qa",
  "release",
  "docs",
  "impact",
  "questions",
  "process_architect",
];

export type ClarifyingQuestionState = "open" | "answered" | "dismissed";

/** Product-owner triage outcomes. `REVIEW` means no decision has been made. */
export type ProductDecisionValue = "NOW" | "NEXT" | "LATER" | "NO";

export const PRODUCT_DECISIONS: ProductDecisionValue[] = ["NOW", "NEXT", "LATER", "NO"];

/** Display order for the product queue; `REVIEW` sorts last. */
export const PRODUCT_DECISION_ORDER: Record<string, number> = {
  NOW: 0,
  NEXT: 1,
  LATER: 2,
  NO: 3,
  REVIEW: 4,
};

export type ReleaseAudience = "user" | "technical" | "internal";

export type EvidenceConfidence =
  | "observed"
  | "inferred"
  | "unknown"
  | "confirmed";
