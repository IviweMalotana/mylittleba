/**
 * Unit test for the queue retry + lease policy (pure, no DB).
 *
 * Run: npx tsx scripts/test-queue-policy.ts
 */

import {
  BASE_RETRY_DELAY_MS,
  HEARTBEAT_INTERVAL_MS,
  LEASE_DURATION_MS,
  MAX_ATTEMPTS,
  MAX_RETRY_DELAY_MS,
  STALE_SWEEP_INTERVAL_MS,
  isLeaseStale,
  leaseExpiry,
  retryDecision,
  retryDelayMs,
  staleJobOutcome,
} from "../src/lib/queue-policy";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

console.log("queue retry policy\n");

check("first retry waits the base delay", retryDelayMs(1) === BASE_RETRY_DELAY_MS);
check("retry delay doubles", retryDelayMs(2) === BASE_RETRY_DELAY_MS * 2);
check("retry delay is capped", retryDelayMs(99) === MAX_RETRY_DELAY_MS);

const first = retryDecision(1);
check("attempt 1 retries", first.retry === true && first.delayMs === BASE_RETRY_DELAY_MS);
const lastRetry = retryDecision(MAX_ATTEMPTS - 1);
check("last retryable attempt still retries", lastRetry.retry === true);
const exhausted = retryDecision(MAX_ATTEMPTS);
check(
  `attempt ${MAX_ATTEMPTS} is terminal`,
  exhausted.retry === false && exhausted.delayMs === 0
);

console.log("\nqueue lease policy\n");

const now = 1_800_000_000_000;
check(
  "a lease expires after the configured duration",
  leaseExpiry(now).getTime() === now + LEASE_DURATION_MS
);
check(
  "heartbeat runs comfortably before the lease expires",
  HEARTBEAT_INTERVAL_MS * 2 < LEASE_DURATION_MS
);
check(
  "stale sweep runs more often than the lease lasts",
  STALE_SWEEP_INTERVAL_MS < LEASE_DURATION_MS
);
check("missing lease is stale (legacy running rows recover)", isLeaseStale(null, now));
check("invalid lease timestamp is stale", isLeaseStale("not-a-date", now));
check(
  "a live lease is not stale",
  isLeaseStale(new Date(now + 1_000), now) === false
);
check("an expired lease is stale", isLeaseStale(new Date(now), now));
check("an old attempt is requeued after a crash", staleJobOutcome(1) === "requeue");
check("the final attempt becomes terminal after a crash", staleJobOutcome(MAX_ATTEMPTS) === "error");
check("an over-budget attempt is terminal", staleJobOutcome(MAX_ATTEMPTS + 5) === "error");

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: queue retries with backoff, worker leases heartbeat, and stale jobs recover safely.");
