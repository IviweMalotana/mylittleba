/**
 * Unit test for ops status freshness/presentation helpers (pure; no DB).
 */

import { opsFreshness, opsLabel, parseOpsDetail } from "../src/lib/ops";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

const now = new Date("2026-12-24T12:00:00.000Z");

console.log("ops status\n");

check("a recent ok check is healthy", opsFreshness("ok", new Date("2026-12-24T11:50:00.000Z"), now, 45) === "ok");
check("a failed check is failed", opsFreshness("fail", new Date("2026-12-24T11:59:00.000Z"), now, 45) === "fail");
check("an old ok check becomes stale", opsFreshness("ok", new Date("2026-12-24T10:00:00.000Z"), now, 45) === "stale");
check("an invalid timestamp is stale", opsFreshness("ok", "not-a-date", now, 45) === "stale");
check("labels cover every state", opsLabel("ok") === "Healthy" && opsLabel("fail") === "Failed" && opsLabel("stale") === "Stale" && opsLabel("missing") === "Not reported yet");
check("detail parses valid JSON", parseOpsDetail('{"rows":123}').rows === 123);
check("invalid detail becomes an empty object", Object.keys(parseOpsDetail("nope")).length === 0);
check("null detail becomes an empty object", Object.keys(parseOpsDetail(null)).length === 0);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: ops status freshness and detail parsing behave correctly.");
