import { db } from "./db";
import { enqueue } from "./queue";

const DONE_STATUSES = ["READY_FOR_DEV", "DONE", "AWAITING_TEAM_VALIDATION"];

/**
 * Make sure a request has a background proposal run producing its affected
 * changes. Idempotent: if a proposal/pipeline job is already active, or the
 * request is already finished, nothing is queued. Pass `force` from a Retry
 * button to restart a failed request.
 */
export async function startProposal(
  requestId: string,
  options?: { force?: boolean }
): Promise<void> {
  const request = await db.request.findUnique({
    where: { id: requestId },
    select: { id: true, status: true },
  });
  if (!request) return;

  if (!options?.force && DONE_STATUSES.includes(request.status)) return;

  const active = await db.job.findFirst({
    where: {
      requestId,
      kind: { in: ["proposal", "to_approval", "after_approval", "design_proposal"] },
      status: { in: ["queued", "running"] },
    },
    select: { id: true },
  });
  if (active && !options?.force) return;

  if (options?.force) {
    await db.job.updateMany({
      where: {
        requestId,
        kind: { in: ["proposal", "to_approval", "after_approval", "design_proposal"] },
        status: { in: ["queued", "running"] },
      },
      data: { status: "error", error: "Superseded by retry", nextAttemptAt: null },
    });
  }

  await db.request.update({
    where: { id: requestId },
    data: {
      discoveryState: "confirmed",
      ...(options?.force || request.status === "FAILED" ? { status: "DISCOVERY" as const } : {}),
    },
  });
  await enqueue("proposal", requestId);
}
