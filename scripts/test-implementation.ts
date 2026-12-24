/**
 * Unit test for the Implement gating and proposal file rules (pure, no DB).
 */

import {
  implementationRoutePaths,
  isImplementationReady,
  isImplementationStale,
  parseProposalFiles,
  safeProposalPath,
  scenarioRoutePaths,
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

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: implement gating, proposal files and route extraction behave correctly.");
