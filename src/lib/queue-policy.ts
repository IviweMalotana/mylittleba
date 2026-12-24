/**
 * Pure retry/lease policy for the durable job queue.
 *
 * Kept separate from `queue.ts` so the timing rules can be unit-tested without
 * importing Prisma or the agent pipeline.
 */

export const MAX_ATTEMPTS = 3;
export const BASE_RETRY_DELAY_MS = 30_000;
export const MAX_RETRY_DELAY_MS = 10 * 60_000;

/**
 * How long a worker owns a claimed job before another worker may reclaim it.
 * The owner renews the lease on a heartbeat while it is still running, so this
 * only expires when the worker process has actually died or frozen.
 */
export const LEASE_DURATION_MS = 5 * 60_000;
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const STALE_SWEEP_INTERVAL_MS = 60_000;

/** Delay before retrying the given attempt number (1-based). */
export function retryDelayMs(attempt: number): number {
  const exponential = BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attempt - 1);
  return Math.min(exponential, MAX_RETRY_DELAY_MS);
}

/**
 * Decide what happens after a failed attempt.
 *
 * `attempt` is the 1-based attempt that just failed. A job retries until
 * `MAX_ATTEMPTS`; only then does it become terminal.
 */
export function retryDecision(attempt: number): {
  retry: boolean;
  delayMs: number;
} {
  if (attempt < MAX_ATTEMPTS) {
    return { retry: true, delayMs: retryDelayMs(attempt) };
  }
  return { retry: false, delayMs: 0 };
}

/** The timestamp a newly claimed (or heartbeated) job lease expires at. */
export function leaseExpiry(now = Date.now(), durationMs = LEASE_DURATION_MS): Date {
  return new Date(now + Math.max(1, durationMs));
}

/** A running job with no lease or an expired lease is eligible for recovery. */
export function isLeaseStale(
  leaseExpiresAt: Date | string | null | undefined,
  now = Date.now()
): boolean {
  if (!leaseExpiresAt) return true;
  const expires = leaseExpiresAt instanceof Date ? leaseExpiresAt : new Date(leaseExpiresAt);
  return Number.isNaN(expires.getTime()) || expires.getTime() <= now;
}

/**
 * Decide what to do with a running job whose worker lease expired.
 *
 * Claiming already incremented `attempts` for the crashed run. If retries are
 * exhausted the job becomes terminal instead of being requeued forever.
 */
export function staleJobOutcome(
  attempts: number,
  maxAttempts = MAX_ATTEMPTS
): "requeue" | "error" {
  return attempts >= maxAttempts ? "error" : "requeue";
}
