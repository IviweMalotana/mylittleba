import { db } from "./db";

/**
 * Workspace notifications power the alert bell in the app shell and the
 * /notifications list. Every message is company-scoped.
 */

export interface NotificationInput {
  companyId: string;
  userId?: string | null;
  kind?: "integration" | "sync" | "run" | "pipeline" | "info";
  title: string;
  body?: string;
  href?: string | null;
}

export async function notifyCompany(input: NotificationInput): Promise<void> {
  try {
    await db.notification.create({
      data: {
        companyId: input.companyId,
        userId: input.userId ?? null,
        kind: input.kind ?? "info",
        title: input.title.slice(0, 200),
        body: (input.body ?? "").slice(0, 1000),
        href: input.href ?? null,
      },
    });
  } catch (err) {
    console.warn(`[notifications] could not create notification: ${(err as Error).message}`);
  }
}

export async function unreadNotificationCount(companyId: string): Promise<number> {
  try {
    return await db.notification.count({
      where: { companyId, readAt: null },
    });
  } catch {
    return 0;
  }
}
