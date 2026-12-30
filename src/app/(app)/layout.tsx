import type { ReactNode } from "react";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { countAttention } from "@/lib/attention";
import { unreadNotificationCount } from "@/lib/notifications";
import { AppShell } from "@/components/AppShell";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";

function initials(name: string | null, email: string): string {
  const base = (name || email).trim();
  const parts = base.split(/[\s/]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const [company, features, attentionCount, notificationCount, memberships, notifications] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { name: true, deletionScheduledFor: true, deletionRequestedAt: true, githubDefaultRepo: true },
    }),
    db.request
      .findMany({
        where: { companyId: user.companyId },
        orderBy: { updatedAt: "desc" },
        take: 60,
        select: { id: true, title: true },
      })
      .catch(() => []),
    countAttention(user.companyId),
    unreadNotificationCount(user.companyId),
    db.membership
      .findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
        include: { company: { select: { id: true, name: true } } },
      })
      .catch(() => []),
    db.notification
      .findMany({
        where: { companyId: user.companyId },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: {
          id: true,
          kind: true,
          title: true,
          body: true,
          href: true,
          readAt: true,
          createdAt: true,
        },
      })
      .catch(() => []),
  ]);

  return (
    <AppShell
      user={{
        name: user.name,
        email: user.email,
        initials: initials(user.name, user.email),
      }}
      companyName={company?.name ?? "Workspace"}
      attentionCount={attentionCount}
      notificationCount={notificationCount}
      workspaces={memberships.map((membership) => ({
        id: membership.company.id,
        name: membership.company.name,
        role: membership.role,
      }))}
      notifications={notifications.map((item) => ({
        id: item.id,
        kind: item.kind,
        title: item.title,
        body: item.body,
        href: item.href,
        read: Boolean(item.readAt),
        createdAt: item.createdAt.toISOString(),
      }))}
      isAdmin={user.isPlatformAdmin}
      deletionScheduledFor={company?.deletionScheduledFor ?? null}
      features={features}
      workspaceSlot={<WorkspaceHeader compact />}
    >
      {children}
    </AppShell>
  );
}
