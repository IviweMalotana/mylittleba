import { db } from "./db";
import { auditEvent } from "./audit";

/**
 * Workspace erasure.
 *
 * A deletion request freezes the workspace and schedules a hard delete after a
 * grace period the owner can still cancel. The purge is idempotent and is run
 * by the worker loop, so it does not depend on anyone visiting the app.
 *
 * Evidence survives: `AuditEvent.companyId` is `SetNull`, so the deletion row
 * (time, slug, who asked) remains after the workspace's own data is gone.
 */

export const DELETION_GRACE_DAYS = 7;

/** Pure: when a request made at `now` will actually purge. */
export function deletionScheduleFrom(now: Date): Date {
  return new Date(now.getTime() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

export interface PendingDeletion {
  id: string;
  slug: string;
  name: string;
  deletionRequestedAt: Date | null;
  deletionScheduledFor: Date;
}

/** Companies whose grace period has elapsed. */
export async function dueDeletions(now: Date = new Date()): Promise<PendingDeletion[]> {
  const rows = await db.company.findMany({
    where: { deletionScheduledFor: { not: null, lte: now } },
    select: {
      id: true,
      slug: true,
      name: true,
      deletionRequestedAt: true,
      deletionScheduledFor: true,
    },
  });
  return rows.flatMap((row) =>
    row.deletionScheduledFor
      ? [{ ...row, deletionScheduledFor: row.deletionScheduledFor }]
      : []
  );
}

/**
 * Hard-delete every workspace whose grace period has passed. Returns the number
 * purged. Safe to call on every worker tick.
 */
export async function purgeDueCompanies(now: Date = new Date()): Promise<number> {
  const due = await dueDeletions(now);
  let purged = 0;

  for (const company of due) {
    try {
      const { cleanupCompanyPreviewEnvironments } = await import("./preview-environments");
      await cleanupCompanyPreviewEnvironments(company.id);
    } catch {
      /* preview cleanup is best effort */
    }
    // Write the evidence first; the companyId becomes null when the row goes.
    await auditEvent({
      companyId: company.id,
      action: "workspace.purged",
      target: company.slug,
      metadata: {
        name: company.name,
        slug: company.slug,
        requestedAt: company.deletionRequestedAt,
        scheduledFor: company.deletionScheduledFor,
        purgedAt: now,
      },
    });
    try {
      await db.company.delete({ where: { id: company.id } });
      purged += 1;
    } catch (err) {
      console.error(
        `[deletion] failed to purge workspace ${company.slug}: ${(err as Error).message}`
      );
    }
  }

  return purged;
}

/**
 * The message to show when a workspace is frozen. Null when it is active.
 * Used by the pages that would otherwise start new work.
 */
export async function deletionBlockMessage(companyId: string): Promise<string | null> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { deletionScheduledFor: true },
  });
  if (!company?.deletionScheduledFor) return null;
  return `This workspace is scheduled for deletion on ${company.deletionScheduledFor.toDateString()}. Cancel the deletion in Settings to start new work.`;
}
