"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { notifyCompany } from "@/lib/notifications";

/** Mark one notification read (company-scoped). */
export async function markNotificationRead(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await db.notification.updateMany({
    where: { id, companyId: user.companyId, readAt: null },
    data: { readAt: new Date() },
  });
  revalidatePath("/notifications");
  revalidatePath("/dashboard");
  revalidatePath("/", "layout");
}

/** Mark all notifications read for this workspace. */
export async function markAllNotificationsRead(): Promise<void> {
  const user = await requireUser();
  await db.notification.updateMany({
    where: { companyId: user.companyId, readAt: null },
    data: { readAt: new Date() },
  });
  revalidatePath("/notifications");
  revalidatePath("/dashboard");
  revalidatePath("/", "layout");
}

/**
 * End onboarding. When a client skips connecting GitHub, Jira or Figma, raise
 * unread bell notifications reminding them what to connect, then open the
 * Workspace.
 */
export async function finishOnboarding(): Promise<void> {
  const user = await requireUser();
  const [company, jira, figma] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { githubConnected: true, githubDefaultRepo: true },
    }),
    db.jiraConnection.findUnique({
      where: { companyId: user.companyId },
      select: { id: true },
    }),
    db.figmaConnection.findUnique({
      where: { companyId: user.companyId },
      select: { id: true },
    }),
  ]);

  // Avoid stacking duplicate reminders on repeated visits.
  const existing = await db.notification.findMany({
    where: {
      companyId: user.companyId,
      kind: "integration",
      readAt: null,
      title: { in: ["Connect GitHub", "Connect Jira", "Connect Figma"] },
    },
    select: { title: true },
  });
  const already = new Set(existing.map((row) => row.title));

  const reminders: Array<{ title: string; body: string; href: string }> = [];
  if (!company?.githubConnected) {
    reminders.push({
      title: "Connect GitHub",
      body: "Connect GitHub and choose a repository so MyLittleBA can sync your code, design, UMLs, stories and tests.",
      href: "/settings#github",
    });
  } else if (!company.githubDefaultRepo) {
    reminders.push({
      title: "Choose a GitHub repository",
      body: "Pick the single repository this workspace reads from so Sync can start.",
      href: "/settings#github",
    });
  }
  if (!jira) {
    reminders.push({
      title: "Connect Jira",
      body: "Connect your Jira site so delivery tickets can be filed under your project.",
      href: "/settings#jira",
    });
  }
  if (!figma) {
    reminders.push({
      title: "Connect Figma",
      body: "Connect Figma so briefs, stories and prototypes can reference your design file.",
      href: "/settings#figma",
    });
  }

  for (const reminder of reminders) {
    if (already.has(reminder.title)) continue;
    await notifyCompany({
      companyId: user.companyId,
      userId: user.id,
      kind: "integration",
      title: reminder.title,
      body: reminder.body,
      href: reminder.href,
    });
  }

  revalidatePath("/dashboard");
  redirect("/dashboard");
}
