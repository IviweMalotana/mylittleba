/**
 * Unit test for the methodology compliance checklist.
 *
 * Run: npx tsx scripts/test-compliance.ts
 */

import {
  DEFAULT_METHODOLOGY,
  resolveMethodology,
  type ResolvedMethodology,
} from "../src/lib/methodology/catalog";
import {
  computeCompliance,
  type ComplianceRequest,
} from "../src/lib/methodology/compliance";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ✅ ${name}`);
  else {
    failures++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function evidence(overrides: Partial<ComplianceRequest> = {}): ComplianceRequest {
  return {
    discoveryState: "capturing",
    brd: null,
    uxCheck: null,
    impact: null,
    plan: null,
    build: null,
    checks: [],
    pullReq: null,
    approvals: [],
    designPrototypeUrl: null,
    stories: false,
    diagrams: false,
    businessCase: false,
    uatPack: false,
    changePack: false,
    traceability: false,
    defects: false,
    ...overrides,
  };
}

const brd = {
  narrative: "Stakeholders can approve a brief.",
  gherkin: "Feature: approval",
  acceptanceCriteria: "[]",
};

const full = evidence({
  discoveryState: "confirmed",
  brd,
  uxCheck: { summary: "Feature, no reproduction needed." },
  impact: { summary: "One requirement affected." },
  plan: { summary: "Three steps." },
  build: { summary: "Branch opened." },
  checks: [{ kind: "acceptance", passed: true }],
  pullReq: { url: "https://github.com/acme/repo/pull/1" },
  approvals: [{ decision: "ACCEPTED" }],
  stories: true,
  diagrams: true,
  businessCase: true,
  uatPack: true,
  changePack: true,
  traceability: true,
  defects: true,
});

console.log("methodology compliance\n");

const methodology = resolveMethodology(DEFAULT_METHODOLOGY);
const empty = computeCompliance(methodology, evidence());

check(
  "empty request scores zero",
  empty.score === 0 && empty.satisfiedArtifacts === 0 && empty.satisfiedGates === 0
);
check(
  "counts match the resolved pack",
  empty.totalArtifacts === methodology.artifacts.length &&
    empty.totalGates === methodology.gates.length
);
check(
  "empty request reports missing or unsupported items",
  empty.artifacts.length > 0 &&
    empty.artifacts.every(
      (a) => a.status === "missing" || a.status === "unsupported"
    )
);

const complete = computeCompliance(methodology, full);
check(
  "fully evidenced request satisfies every supported item",
  complete.satisfiedArtifacts === complete.supportedArtifacts &&
    complete.satisfiedGates === complete.supportedGates &&
    complete.score === 100
);
check(
  "built-in artefacts the product does not produce are unsupported, not done",
  complete.artifacts.find((a) => a.key === "stakeholder-map")?.status ===
    "unsupported" &&
    computeCompliance(
      {
        ...methodology,
        artifacts: [
          { key: "risk-register", label: "Risk register", stage: "plan" },
          { key: "glossary", label: "Glossary", stage: "requirements" },
        ],
      },
      full
    ).artifacts.every((a) => a.status === "unsupported")
);
check(
  "unsupported items are excluded from the score denominator",
  complete.supportedArtifacts < complete.totalArtifacts &&
    complete.unsupportedArtifacts > 0
);
check(
  "artefact statuses carry key, label and stage",
  complete.artifacts.every((a) => a.key && a.label && a.stage)
);

const noApproval = computeCompliance(
  methodology,
  evidence({ ...full, approvals: [] })
);
check(
  "requirements gates need an ACCEPTED approval",
  noApproval.gates.find((g) => g.key === "requirements-approved")?.status === "missing" &&
    noApproval.gates.find((g) => g.key === "approval")?.status === "missing"
);
check(
  "a BRD alone does not satisfy the traceability matrix",
  computeCompliance(
    methodology,
    evidence({ ...full, traceability: false })
  ).artifacts.find((a) => a.key === "requirements-traceability")?.status ===
    "missing"
);
check(
  "a completed traceability matrix satisfies it",
  complete.artifacts.find((a) => a.key === "requirements-traceability")?.status ===
    "satisfied"
);
check(
  "a rejected approval does not satisfy the gate",
  computeCompliance(methodology, evidence({ ...full, approvals: [{ decision: "REJECTED" }] }))
    .gates.find((g) => g.key === "requirements-approved")?.status === "missing"
);

const failedChecks = computeCompliance(
  methodology,
  evidence({
    ...full,
    checks: [{ kind: "regression", passed: false }],
  })
);
check(
  "QA gates require a passing check",
  failedChecks.gates.find((g) => g.key === "acceptance-passed")?.status === "missing"
);
check(
  "a failing check is not treated as QA evidence",
  failedChecks.artifacts.find((a) => a.key === "acceptance-tests")?.status === "missing"
);
check(
  "traceability-complete needs the matrix, not just a passing check",
  computeCompliance(
    methodology,
    evidence({ ...full, traceability: false })
  ).gates.find((g) => g.key === "traceability-complete")?.status === "missing"
);

const noPr = computeCompliance(methodology, evidence({ ...full, pullReq: null }));
check(
  "release artefacts are unsupported in a preparation-only product",
  noPr.artifacts.find((a) => a.key === "increment")?.status === "unsupported"
);

const prototypeOnly = computeCompliance(
  methodology,
  evidence({ ...full, uxCheck: null, designPrototypeUrl: "https://figma.com/file/x" })
);
check(
  "a design prototype satisfies UX evidence",
  prototypeOnly.artifacts.find((a) => a.key === "usability-findings")?.status ===
    "satisfied" &&
    prototypeOnly.gates.find((g) => g.key === "solution-validated")?.status ===
      "satisfied"
);

const newArtefacts = computeCompliance(
  {
    ...methodology,
    artifacts: [
      { key: "business-case", label: "Business case", stage: "analysis" },
      { key: "test-plan", label: "Test plan", stage: "plan" },
      { key: "change-enablement", label: "Change enablement", stage: "plan" },
    ],
  },
  evidence({ ...full, businessCase: false, uatPack: false, changePack: false })
);
check(
  "business case is missing until generated",
  newArtefacts.artifacts.find((a) => a.key === "business-case")?.status === "missing"
);
check(
  "UAT and change handoffs are missing until generated",
  newArtefacts.artifacts.find((a) => a.key === "test-plan")?.status === "missing" &&
    newArtefacts.artifacts.find((a) => a.key === "change-enablement")?.status ===
      "missing"
);
check(
  "the new artefacts satisfy their items once generated",
  computeCompliance(
    {
      ...methodology,
      artifacts: [
        { key: "business-case", label: "Business case", stage: "analysis" },
        { key: "test-plan", label: "Test plan", stage: "plan" },
        { key: "change-enablement", label: "Change enablement", stage: "plan" },
      ],
    },
    full
  ).artifacts.every((a) => a.status === "satisfied")
);

const custom: ResolvedMethodology = {
  ...methodology,
  artifacts: [
    { key: "brand-new-artefact", label: "Brand-new artefact", stage: "build" },
  ],
  gates: [
    { key: "brand-new-gate", label: "Brand-new gate", stage: "qa", approver: "QA" },
  ],
};
const customCovered = computeCompliance(custom, full);
check(
  "unknown artefact keys fall back to their stage evidence",
  customCovered.artifacts[0]?.status === "satisfied"
);
check(
  "unknown gate keys fall back to their stage evidence",
  customCovered.gates[0]?.status === "satisfied"
);
check(
  "stage fallbacks report missing evidence too",
  computeCompliance(custom, evidence()).artifacts[0]?.status === "missing"
);

const partial = computeCompliance(
  methodology,
  evidence({ brd, approvals: [{ decision: "ACCEPTED" }] })
);
const satisfied = partial.satisfiedArtifacts + partial.satisfiedGates;
const supported = partial.supportedArtifacts + partial.supportedGates;
check(
  "score is the rounded share of supported items",
  partial.score === Math.round((satisfied / supported) * 100)
);
check(
  "partial evidence is not reported as compliant",
  partial.score > 0 && partial.score < 100
);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: compliance maps methodology artefacts and gates to real evidence.");
