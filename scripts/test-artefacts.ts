/**
 * Unit test for the BA artefacts added for the job-market gap:
 * business case, UAT pack, change pack and traceability.
 *
 * Run: npx tsx scripts/test-artefacts.ts
 */

import {
  buildTraceability,
  fallbackBusinessCase,
  fallbackChangePack,
  fallbackUatPack,
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  traceabilityCsv,
  traceabilitySummary,
  uatSummary,
  type ArtefactSeed,
} from "../src/lib/artefacts";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ✅ ${name}`);
  else {
    failures++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const seed: ArtefactSeed = {
  title: "Discount code on checkout",
  description: "Customers cannot apply a discount code on mobile.",
  type: "FEATURE",
  brief: "Allow discount codes at checkout on mobile, with a clear error when the code is invalid.",
  brdNarrative: "Customers need to apply a discount code on mobile checkout.",
  gherkin: "Feature: discount code",
  criteria: [
    "A valid code reduces the order total.",
    "An invalid code shows a clear error and leaves the total unchanged.",
  ],
  stories: [
    {
      key: "ST-1",
      title: "Apply a code",
      asA: "customer",
      iWant: "apply a code",
      soThat: "I pay the discounted price",
      acceptance: ["A valid code reduces the order total."],
    },
  ],
  planSummary: "Add the code field and validation.",
  planSteps: ["Add the field", "Validate the code", "Update the total"],
  productDecision: "NOW",
  companyName: "Northwind",
  companyAbout: "Coffee retailer",
  companyVoice: "Plain",
  writingStyleBlock: "",
  methodologyBlock: "",
  routing: null,
};

console.log("BA artefacts\n");

const businessCase = fallbackBusinessCase(seed);
check("business case always offers doing nothing", businessCase.options[0]?.name === "Do nothing");
check("business case recommends an option", businessCase.options.some((option) => option.recommended));
check("business case keeps costs qualitative", businessCase.options.every((option) => option.cost.length > 0));
check("business case records success measures", businessCase.successMeasures.length > 0);
check("business case round-trips through JSON", parseBusinessCase(JSON.stringify(businessCase))?.problem === businessCase.problem);

const uat = fallbackUatPack(seed);
check("UAT generates one scenario per criterion", uat.scenarios.length === seed.criteria.length);
check("UAT scenarios start pending", uat.scenarios.every((scenario) => scenario.status === "pending"));
check("UAT scenarios carry steps and expected result", uat.scenarios.every((scenario) => scenario.steps.length > 0 && scenario.expected.length > 0));
check("UAT summary only completes when every scenario passes", !uatSummary(uat).complete);
const passed = {
  ...uat,
  scenarios: uat.scenarios.map((scenario) => ({ ...scenario, status: "passed" as const })),
};
check("all-passed UAT is ready for sign-off", uatSummary(passed).complete);
check("UAT round-trips through JSON", parseUatPack(JSON.stringify(passed))?.scenarios[0]?.status === "passed");

const change = fallbackChangePack(seed);
check("change pack has guide, training and comms", Boolean(change.userGuide && change.trainingOutline && change.commsEmail));
check("change pack has an FAQ", change.faq.length > 0);
check("change pack round-trips through JSON", parseChangePack(JSON.stringify(change))?.userGuide === change.userGuide);

const rows = buildTraceability({
  criteria: seed.criteria,
  stories: [
    {
      key: "ST-1",
      title: "Apply a code",
      acceptance: seed.criteria.slice(0, 1),
      qaRuleCount: 1,
    },
  ],
  tasks: [{ role: "qa", status: "validated", title: "Test plan" }],
  runs: [{ storyId: "ST-1", status: "passed", phase: "after" }],
  approved: true,
});
check("traceability links a BRD criterion to its story", rows[0]?.storyKey === "ST-1");
check("traceability counts a story criterion once", rows.filter((row) => row.requirement === seed.criteria[0]).length === 1);
check("a validated test plan and passing run cover a criterion", rows[0]?.covered === true);
check("an unlinked criterion is not covered", rows.find((row) => row.requirement === seed.criteria[1])?.covered === false);
check("traceability summary reports coverage", traceabilitySummary(rows).covered === 1 && traceabilitySummary(rows).total === 2);
check("traceability completes only when every row is covered", !traceabilitySummary(rows).complete);

const noTests = buildTraceability({
  criteria: seed.criteria,
  stories: [],
  tasks: [],
  runs: [],
  approved: false,
});
check("no stories means no criterion is covered", noTests.every((row) => !row.covered));
check("empty stories still produce BRD rows", noTests.length === 2);

const emptyStory = buildTraceability({
  criteria: [],
  stories: [{ key: "ST-9", title: "No criteria", acceptance: [], qaRuleCount: 0 }],
  tasks: [],
  runs: [],
  approved: false,
});
check("a story with no acceptance criteria is flagged uncovered", emptyStory[0]?.covered === false);

const csv = traceabilityCsv(rows);
check("CSV has a header and one line per row", csv.split("\n").length === rows.length + 1);
check("CSV quotes values", csv.startsWith('"Source"'));
check(
  "CSV escapes embedded quotes",
  traceabilityCsv([
    {
      id: "quote",
      source: "BRD",
      requirement: 'Show "exact" wording',
      storyKey: null,
      storyTitle: null,
      qaRules: 0,
      testPlan: "missing",
      validation: "none",
      approval: "pending",
      covered: false,
    },
  ]).includes('"Show ""exact"" wording"')
);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: business case, UAT, change pack and traceability behave as specified.");
