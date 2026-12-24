/**
 * Unit test for the Implement gating and proposal file rules (pure, no DB).
 */

import {
  evaluateScenario,
  extractThenAssertions,
  findScenarioRoute,
  implementationRoutePaths,
  isImplementationReady,
  isImplementationStale,
  isImplementationVerified,
  parseProposalFiles,
  safeProposalPath,
  scenarioRoutePaths,
  type RouteEvidence,
} from "../src/lib/implementation-policy";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

console.log("implementation policy\n");

check("normal proposal path is allowed", safeProposalPath("./src/lib/countries.ts") === "src/lib/countries.ts");
check("absolute path is rejected", safeProposalPath("/etc/passwd") === null);
check("parent traversal is rejected", safeProposalPath("src/../../etc/passwd") === null);
check("backslash path is rejected", safeProposalPath("src\\lib\\x.ts") === null);
check("git metadata is rejected", safeProposalPath(".git/config") === null);

const files = parseProposalFiles(
  JSON.stringify({
    files: [
      { path: "src/app/page.tsx", fullContents: "export default function Page(){return null}" },
      { path: "src/lib/diff-only.ts", hunks: [{ after: [{ text: "x" }] }] },
      { path: "../escape.ts", fullContents: "bad" },
    ],
  })
);
check("complete files are returned", files.files.length === 1 && files.files[0].path === "src/app/page.tsx");
check("diff-only files are flagged as incomplete", files.missingFullContents.includes("src/lib/diff-only.ts"));
check("unsafe paths are flagged and never pushed", files.invalidPaths.includes("../escape.ts"));

const build = { status: "pushed", prNumber: 12, codeVersion: 2 };
check("tests unlock after implement for the current proposal version", isImplementationReady(build, 2));
check("tests stay locked before implement", !isImplementationReady(null, 2));
check("tests stay locked while pushing", !isImplementationReady({ ...build, status: "running" }, 2));
check("tests lock again when the proposal changes", !isImplementationReady(build, 3));
check("stale implementation is detected", isImplementationStale(build, 3));
check("current implementation is not stale", !isImplementationStale(build, 2));

check(
  "static page routes are derived from proposal files",
  implementationRoutePaths(
    JSON.stringify({ files: [{ path: "src/app/(store)/page.tsx" }, { path: "src/app/checkout/page.tsx" }] })
  ).join(",") === "/,/checkout"
);
check(
  "dynamic routes are skipped for automatic navigation",
  implementationRoutePaths(JSON.stringify({ files: [{ path: "src/app/sessions/[id]/page.tsx" }] })).length === 0
);
check(
  "scenario routes are extracted from text",
  scenarioRoutePaths([{ when: "I open /checkout and pay", then: "I see /order/123" }]).join(",") === "/checkout,/order/123"
);

const evidence = new Map<string, RouteEvidence>([
  ["/", { route: "/", passed: true, status: 200, bodyText: "Welcome to the store" }],
  ["/checkout", { route: "/checkout", passed: true, status: 200, bodyText: "Order summary and Pay now" }],
]);

check("the When route is preferred", findScenarioRoute({ given: "I am on /", when: "I open /checkout" }) === "/checkout");
const assertions = extractThenAssertions('I see "Order summary" but not "Free shipping"');
check("quoted assertions are extracted with negation", assertions.length === 2 && assertions[0].negated === false && assertions[1].negated === true);
check(
  "quoted text present on the route passes",
  evaluateScenario({ when: "I open /checkout", then: 'I see "Order summary"' }, 0, evidence).status === "passed"
);
check(
  "quoted text absent on the route fails",
  evaluateScenario({ when: "I open /checkout", then: 'I see "Free shipping"' }, 0, evidence).status === "failed"
);
check(
  "negated quoted text passes when absent",
  evaluateScenario({ when: "I open /checkout", then: 'I do not see "Free shipping"' }, 0, evidence).status === "passed"
);
check(
  "a scenario with no quoted assertion is marked not automated",
  evaluateScenario({ when: "I open /checkout", then: "I can pay" }, 0, evidence).status === "not_automated"
);
check(
  "a scenario on a route without evidence is not automated",
  evaluateScenario({ when: "I open /missing", then: 'I see "Order summary"' }, 0, evidence).status === "not_automated"
);
check(
  "a scenario without an explicit route is not automated even if / was checked",
  evaluateScenario({ when: "I open the product page", then: 'I see "Welcome"' }, 0, evidence).status === "not_automated"
);
check(
  "an interaction scenario is not automated from a static page load",
  evaluateScenario({ when: "I select United Kingdom on /checkout", then: 'I see "Order summary"' }, 0, evidence).status === "not_automated"
);
check(
  "a template placeholder assertion is not automated",
  evaluateScenario({ when: "I open /checkout", then: 'I see "Arrives in {range} days"' }, 0, evidence).status === "not_automated"
);
check(
  "a failed route fails its scenario",
  evaluateScenario(
    { when: "I open /broken", then: 'I see "Order summary"' },
    0,
    new Map([["/broken", { route: "/broken", passed: false, status: 500, bodyText: "", error: "HTTP 500" }]])
  ).status === "failed"
);

const verification = {
  implementationReady: true,
  qaStatus: "passed",
  qaTarget: "implementation",
  prReviewState: "waiting",
  prChecksState: "passing",
};
check("verified requires passing implementation tests and non-failing checks", isImplementationVerified(verification));
check("verified allows pending checks", isImplementationVerified({ ...verification, prChecksState: "pending" }));
check("verified rejects failing PR checks", !isImplementationVerified({ ...verification, prChecksState: "failing" }));
check("verified rejects changes requested", !isImplementationVerified({ ...verification, prReviewState: "changes_requested" }));
check("verified rejects closed PRs", !isImplementationVerified({ ...verification, prReviewState: "closed" }));
check("verified rejects failed UX tests", !isImplementationVerified({ ...verification, qaStatus: "failed" }));
check("verified rejects stale implementation", !isImplementationVerified({ ...verification, implementationReady: false }));

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: implement gating, proposal files and route extraction behave correctly.");
