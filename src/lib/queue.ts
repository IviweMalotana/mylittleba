import { purgeDueCompanies } from "./company-deletion";
import { runRetentionSweep } from "./retention";
import { db } from "./db";
import { runAfterApproval, runGenerateKind, runProposal, runToApproval } from "./agents/orchestrator";
import { seedRequirementsForCompany } from "./requirements/seed";
import { extractDesignSystem } from "./agents/design";
import { runValidationRun } from "./agents/validation";
import { runPromptRun } from "./agents/prompt";
import { scanRepoBaseline } from "./knowledge/scanner";
import { runBaselineJob } from "./baseline/runner";
import { generateDesignProposal } from "./design/proposal";
import { getCompanyGithubToken } from "./github-token";
import {
  HEARTBEAT_INTERVAL_MS,
  MAX_ATTEMPTS,
  STALE_SWEEP_INTERVAL_MS,
  leaseExpiry,
  retryDecision,
  staleJobOutcome,
} from "./queue-policy";
import { withAiUsage } from "./ai/usage";

/**
 * Minimal durable job queue with an in-process worker.
 *
 * Filing a request / approving a BRD enqueues a Job and returns immediately;
 * the worker drains the queue off the request path. Jobs are persisted, so a
 * restart resumes queued work.
 *
 * Multiple workers may drain the same table safely: each claim takes an atomic
 * lease (`lockedBy` + `leaseExpiresAt`) and heartbeats it while running. A job
 * whose worker crashed is only reclaimed once its lease expires, and a worker
 * that loses its lease cannot overwrite the new owner's result.
 */

/**
 * Identity recorded on jobs this process claims. Avoids node:* imports so the
 * edge/webpack bundle (which also sees this module) stays buildable.
 */
const WORKER_ID =
  process.env.WORKER_ID?.trim() ||
  `worker-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export type JobKind =
  | "proposal"
  | "to_approval"
  | "after_approval"
  | "seed_requirements"
  | "extract_design"
  | "baseline"
  | "design_proposal"
  | "design_refresh"
  | "feature_qa"
  | "demo_build"
  | "generate_kind"
  | "validate"
  | "prompt"
  | "sync_all"
  | "sync_code"
  | "sync_design"
  | "sync_uml"
  | "sync_stories"
  | "sync_tests"
  | "sync_release"
  | "sync_bugs";

const g = globalThis as unknown as { MyLittleBAWorkerStarted?: boolean };

export async function enqueue(kind: JobKind, requestId: string): Promise<void> {
  await db.job.create({ data: { kind, requestId, status: "queued" } });
  ensureWorker();
}

/** Queue on-demand generation of one request output kind. */
export async function enqueueGenerateKind(kind: string, requestId: string): Promise<void> {
  await db.job.create({
    data: {
      kind: "generate_kind",
      requestId,
      payload: JSON.stringify({ kind }),
      status: "queued",
    },
  });
  ensureWorker();
}

/** Queue a click-to-start demo branch build + PR. */
export async function enqueueDemoBuild(buildId: string, requestId: string): Promise<void> {
  await db.job.create({
    data: { kind: "demo_build", requestId, payload: buildId, status: "queued" },
  });
  ensureWorker();
}

/** Queue a click-to-start Playwright QA run against a feature demo. */
export async function enqueueFeatureQa(runId: string, requestId: string): Promise<void> {
  await db.job.create({
    data: { kind: "feature_qa", requestId, payload: runId, status: "queued" },
  });
  ensureWorker();
}

/** Enqueue a prompt-started agent run. */
export async function enqueuePrompt(runId: string, requestId: string): Promise<void> {
  await db.job.create({
    data: { kind: "prompt", requestId, payload: runId, status: "queued" },
  });
  ensureWorker();
}

/** Enqueue a Playwright validation run. */
export async function enqueueValidation(runId: string, requestId: string): Promise<void> {
  await db.job.create({
    data: { kind: "validate", requestId, payload: runId, status: "queued" },
  });
  ensureWorker();
}

/** Generate a design proposal from a request/user story. `force` re-runs it. */
export async function enqueueDesignProposal(
  requestId: string,
  force = false
): Promise<void> {
  const request = await db.request.findUnique({
    where: { id: requestId },
    select: { companyId: true },
  });
  await db.job.create({
    data: {
      kind: "design_proposal",
      requestId,
      companyId: request?.companyId ?? null,
      payload: JSON.stringify({ requestId, force }),
      status: "queued",
    },
  });
  ensureWorker();
}

/** Enqueue a design-truth refresh for a repository push. */
export async function enqueueDesignRefresh(
  companyId: string,
  repo: string
): Promise<void> {
  await db.job.create({
    data: {
      kind: "design_refresh",
      companyId,
      payload: JSON.stringify({ companyId, repo }),
      status: "queued",
    },
  });
  ensureWorker();
}

/** Enqueue a company-scoped job (no request), e.g. seeding the requirements corpus. */
export async function enqueueCompanyJob(kind: JobKind, companyId: string): Promise<void> {
  await db.job.create({ data: { kind, companyId, status: "queued" } });
  ensureWorker();
}

/** Start the worker loop once per process (idempotent). */
export function ensureWorker(): void {
  if (g.MyLittleBAWorkerStarted) return;
  g.MyLittleBAWorkerStarted = true;
  void bootstrapAndLoop();
}

async function bootstrapAndLoop(): Promise<void> {
  // Recover only jobs whose worker lease has expired (including legacy
  // "running" rows with no lease from before leases existed). Live jobs owned
  // by another worker are left untouched.
  try {
    await reclaimStaleJobs();
  } catch {
    // DB may not be ready yet on cold boot; the loop will retry.
  }
  loop().catch(() => {
    // If the loop dies unexpectedly, allow a future enqueue to restart it.
    g.MyLittleBAWorkerStarted = false;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loop(): Promise<void> {
  let lastPurge = 0;
  let lastRetention = 0;
  let lastReclaim = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    // Recover jobs whose worker died without releasing its lease. This runs on
    // every worker, so a crashed peer's job resumes even if this worker was
    // already running before the crash.
    if (Date.now() - lastReclaim > STALE_SWEEP_INTERVAL_MS) {
      lastReclaim = Date.now();
      await reclaimStaleJobs().catch((err) => {
        console.error(`[queue] lease sweep failed: ${(err as Error).message}`);
        return 0;
      });
    }

    // Erasure must happen even when nobody opens the app, so the worker sweeps
    // scheduled deletions about once a minute. Retention runs hourly.
    if (Date.now() - lastPurge > 60_000) {
      lastPurge = Date.now();
      await purgeDueCompanies().catch((err) => {
        console.error(`[deletion] sweep failed: ${(err as Error).message}`);
        return 0;
      });
    }
    if (Date.now() - lastRetention > 60 * 60_000) {
      lastRetention = Date.now();
      await runRetentionSweep().catch((err) => {
        console.error(`[retention] sweep failed: ${(err as Error).message}`);
      });
    }

    const job = await claimNext().catch(() => null);
    if (!job) {
      await sleep(1500);
      continue;
    }
    const stopHeartbeat = startLeaseHeartbeat(job.id);
    try {
      let result: string | undefined;
      const companyId = await jobCompanyId(job);
      // Record the tenant for the lifetime of the job. Inert today; it is the
      // hook the RLS cutover uses to set `app.company_id` per transaction.
      const { runWithTenant } = await import("./tenant");
      await runWithTenant(companyId, () =>
        withAiUsage(
          { companyId, requestId: job.requestId || null, kind: job.kind },
          async () => {
          if (job.kind === "proposal") await runProposal(job.requestId);
          else if (job.kind === "to_approval") await runToApproval(job.requestId);
          else if (job.kind === "after_approval") await runAfterApproval(job.requestId);
          else if (job.kind === "seed_requirements") result = await runSeedJob(job.companyId);
          else if (job.kind === "extract_design") result = await runDesignJob(job.companyId);
          else if (job.kind === "baseline") result = await runBaselineJob(job.payload ?? "");
          else if (job.kind === "design_proposal") {
            const payload = job.payload
              ? (JSON.parse(job.payload) as { force?: boolean })
              : {};
            result = JSON.stringify(
              await generateDesignProposal(job.requestId, Boolean(payload.force))
            );
          }
          else if (job.kind === "feature_qa") {
            const { runFeatureQa } = await import("./feature-qa");
            result = await runFeatureQa(job.payload ?? "");
          }
          else if (job.kind === "demo_build") {
            const { runDemoBuild } = await import("./demo-build");
            result = await runDemoBuild(job.payload ?? "");
          }
          else if (job.kind === "generate_kind") {
            let kind = "";
            try {
              kind = String((JSON.parse(job.payload ?? "{}") as { kind?: string }).kind ?? "");
            } catch {
              kind = "";
            }
            if (job.requestId && kind) await runGenerateKind(job.requestId, kind);
            result = JSON.stringify({ kind });
          }
          else if (job.kind === "design_refresh") {
            const payload = job.payload
              ? (JSON.parse(job.payload) as { companyId?: string; repo?: string })
              : {};
            if (payload.companyId && payload.repo) {
              const { refreshDesignTruth } = await import("./design/refresh");
              result = JSON.stringify(
                await refreshDesignTruth({
                  companyId: payload.companyId,
                  repo: payload.repo,
                })
              );
            }
          }
          else if (job.kind === "validate") result = await runValidationRun(job.payload ?? "");
          else if (job.kind === "prompt") result = await runPromptRun(job.payload ?? "");
          else if (job.kind.startsWith("sync_")) {
            const { isSyncKind, runSyncJob, runCodeSync, runWorkspaceSync } = await import("./sync");
            const kind = job.kind.slice(5);
            if (!job.companyId) throw new Error(`${job.kind} job has no companyId`);
            if (kind === "all") {
              result = await runWorkspaceSync(job.companyId);
            } else if (kind === "code") {
              const done = await runCodeSync(job.companyId);
              result = JSON.stringify(done);
            } else if (isSyncKind(kind)) {
              result = await runSyncJob(job.companyId, kind);
            }
          }
          }
        )
      );
      const finished = await db.job.updateMany({
        where: { id: job.id, status: "running", lockedBy: WORKER_ID },
        data: {
          status: "done",
          result: result ?? null,
          error: null,
          nextAttemptAt: null, // success clears any backoff schedule
          lockedBy: null,
          leaseExpiresAt: null,
        },
      });
      if (finished.count === 0) {
        console.warn(`[queue] lease lost before ${job.id} (${job.kind}) finished; result not written`);
      }
      // Alert the workspace when a background run completes (sync steps raise
      // their own notifications inside runSyncJob).
      if (companyId && !job.kind.startsWith("sync_")) {
        const { notifyCompany } = await import("./notifications");
        const labels: Record<string, string> = {
          generate_kind: "Request output ready",
          demo_build: "Demo branch + PR ready",
          feature_qa: "Demo QA run finished",
          proposal: "Proposed changes ready",
          to_approval: "BRD ready for review",
          after_approval: "Delivery team ready for validation",
          validate: "Validation run finished",
          prompt: "Agent prompt completed",
        };
        const title = labels[job.kind];
        if (title) {
          const request = job.requestId
            ? await db.request
                .findUnique({ where: { id: job.requestId }, select: { title: true } })
                .catch(() => null)
            : null;
          await notifyCompany({
            companyId,
            kind: job.kind === "prompt" ? "run" : "pipeline",
            title,
            body: request ? `${request.title} — open the request to review.` : "",
            href: job.requestId ? `/requests/${job.requestId}` : "/dashboard",
          });
        }
      }
    } catch (err) {
      const message = String(err).slice(0, 500);
      // claimNext() incremented attempts, so the persisted count is job.attempts + 1.
      const attempt = job.attempts + 1;
      const decision = retryDecision(attempt);

      if (decision.retry) {
        const delay = decision.delayMs;
        const updated = await db.job.updateMany({
          where: { id: job.id, status: "running", lockedBy: WORKER_ID },
          data: {
            status: "queued",
            attempts: attempt,
            error: message,
            nextAttemptAt: new Date(Date.now() + delay),
            lockedBy: null,
            leaseExpiresAt: null,
          },
        });
        if (updated.count === 1) {
          console.warn(
            `[queue] job ${job.id} (${job.kind}) failed attempt ${attempt}/${MAX_ATTEMPTS}; retrying in ${delay}ms: ${message}`
          );
        } else {
          console.warn(`[queue] lease lost before ${job.id} (${job.kind}) could be retried`);
        }
      } else {
        const updated = await db.job.updateMany({
          where: { id: job.id, status: "running", lockedBy: WORKER_ID },
          data: {
            status: "error",
            attempts: attempt,
            error: message,
            nextAttemptAt: null,
            lockedBy: null,
            leaseExpiresAt: null,
          },
        });
        if (updated.count === 1) {
          console.error(
            `[queue] job ${job.id} (${job.kind}) failed attempt ${attempt}/${MAX_ATTEMPTS}; giving up: ${message}`
          );
        } else {
          console.warn(`[queue] lease lost before ${job.id} (${job.kind}) could be marked failed`);
        }
      }
    } finally {
      stopHeartbeat();
    }
  }
}

/** Run the requirements-seed job for a company; returns a JSON result summary. */
async function runSeedJob(companyId: string | null): Promise<string> {
  if (!companyId) throw new Error("seed_requirements job has no companyId");
  const company = await db.company.findUnique({ where: { id: companyId } });
  // The token is stored ENCRYPTED at rest (see crypto.ts); decrypt it before
  // use, exactly like the orchestrator does — passing the ciphertext straight
  // to GitHub yields a 401 "Bad credentials".
  const token = await getCompanyGithubToken(companyId);
  const repo = company?.githubDefaultRepo;
  if (!company || !token || !repo) {
    throw new Error("Company is missing a connected GitHub repo/token");
  }
  const res = await seedRequirementsForCompany({ companyId, repo, token });
  await stampProjectBaseline(companyId, repo);
  return JSON.stringify(res);
}

/** Record that the knowledge baseline for this repo just ran. */
async function stampProjectBaseline(companyId: string, repo: string): Promise<void> {
  await db.project.updateMany({
    where: { companyId, repoFullName: repo },
    data: { baselineAt: new Date() },
  });
}

/** Run the design-system extraction job for a company; returns a JSON summary. */
async function runDesignJob(companyId: string | null): Promise<string> {
  if (!companyId) throw new Error("extract_design job has no companyId");
  const company = await db.company.findUnique({ where: { id: companyId } });
  const token = await getCompanyGithubToken(companyId);
  const repo = company?.githubDefaultRepo;
  if (!company || !token || !repo) {
    throw new Error("Company is missing a connected GitHub repo/token");
  }
  const res = await extractDesignSystem({ companyId, repo, token });

  // The design extraction PR updates the design corpus; the scanner also
  // refreshes the deterministic product map (routes/screens/entities/APIs)
  // for matching projects. A scanner failure must not lose the design result.
  let baseline: unknown = null;
  try {
    baseline = await scanRepoBaseline({
      client: { token, repo },
      companyId,
      repoFullName: repo,
    });
  } catch (err) {
    console.warn(`[queue] product baseline scan failed for ${repo}:`, err);
  }

  await stampProjectBaseline(companyId, repo);
  return JSON.stringify({ ...res, baseline });
}

/** The workspace that pays for this job's AI calls. */
async function jobCompanyId(job: {
  companyId: string | null;
  requestId: string;
}): Promise<string | null> {
  if (job.companyId) return job.companyId;
  if (!job.requestId) return null;
  const request = await db.request.findUnique({
    where: { id: job.requestId },
    select: { companyId: true },
  });
  return request?.companyId ?? null;
}

/**
 * Atomically claim the oldest queued job whose backoff window has elapsed.
 * Jobs with a future `nextAttemptAt` are skipped by the query, so a retry
 * doesn't spin immediately. The updateMany condition on status is the compare-
 * and-swap: if another worker claimed the same row first, count is 0.
 */
async function claimNext() {
  const now = new Date();
  const claimable = {
    status: "queued",
    OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
  };
  const job = await db.job.findFirst({
    where: claimable,
    orderBy: { createdAt: "asc" },
  });
  if (!job) return null;
  const res = await db.job.updateMany({
    where: { id: job.id, ...claimable },
    data: {
      status: "running",
      attempts: { increment: 1 },
      nextAttemptAt: null,
      lockedBy: WORKER_ID,
      leaseExpiresAt: leaseExpiry(),
    },
  });
  return res.count === 1 ? { ...job, attempts: job.attempts + 1, lockedBy: WORKER_ID } : null;
}

/** Renew this worker's lease on a running job until the returned stop fn runs. */
function startLeaseHeartbeat(jobId: string): () => void {
  const timer = setInterval(() => {
    void db.job
      .updateMany({
        where: { id: jobId, status: "running", lockedBy: WORKER_ID },
        data: { leaseExpiresAt: leaseExpiry() },
      })
      .catch((err) => {
        console.warn(`[queue] lease heartbeat failed for ${jobId}: ${(err as Error).message}`);
      });
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Requeue (or terminally fail) running jobs whose worker lease has expired.
 * The conditional updateMany re-checks the lease so two sweepers cannot both
 * recover the same row, and a slow heartbeat that just renewed it wins.
 */
async function reclaimStaleJobs(now = new Date()): Promise<number> {
  const staleWhere = {
    status: "running",
    OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
  };
  const stale = await db.job.findMany({
    where: staleWhere,
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  let recovered = 0;
  for (const job of stale) {
    const outcome = staleJobOutcome(job.attempts);
    const res = await db.job.updateMany({
      where: { id: job.id, ...staleWhere },
      data:
        outcome === "requeue"
          ? {
              status: "queued",
              nextAttemptAt: null,
              lockedBy: null,
              leaseExpiresAt: null,
            }
          : {
              status: "error",
              error: `Worker lease expired after ${job.attempts} attempt(s)`,
              nextAttemptAt: null,
              lockedBy: null,
              leaseExpiresAt: null,
            },
    });
    if (res.count === 1) {
      recovered++;
      if (outcome === "error") {
        console.error(
          `[queue] job ${job.id} (${job.kind}) lease expired with retries exhausted; marked error`
        );
      } else {
        console.warn(`[queue] reclaimed stale job ${job.id} (${job.kind}) after lease expiry`);
      }
    }
  }
  return recovered;
}
