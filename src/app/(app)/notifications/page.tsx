import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/app/actions/notifications";

export const dynamic = "force-dynamic";

function formatWhen(date: Date): string {
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function NotificationsPage() {
  const user = await requireUser();
  const notifications = await db.notification.findMany({
    where: { companyId: user.companyId },
    orderBy: { createdAt: "desc" },
    take: 80,
  });
  const unread = notifications.filter((item) => !item.readAt).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Workspace</p>
          <h1>Notifications</h1>
          <p className="lede">
            {unread > 0
              ? `${unread} unread notification${unread === 1 ? "" : "s"}.`
              : "You are all caught up."}
          </p>
        </div>
        {unread > 0 && (
          <form action={markAllNotificationsRead}>
            <button className="btn secondary small" type="submit">
              Mark all read
            </button>
          </form>
        )}
      </header>

      {notifications.length === 0 ? (
        <p className="muted">No notifications yet.</p>
      ) : (
        <div className="stack" style={{ gap: 0 }}>
          {notifications.map((item) => {
            const content = (
              <>
                <div className="row" style={{ gap: 8, alignItems: "baseline" }}>
                  {!item.readAt && (
                    <span className="dot on" aria-label="Unread" style={{ flex: "0 0 auto" }} />
                  )}
                  <strong style={{ fontWeight: item.readAt ? 400 : 600 }}>
                    {item.title}
                  </strong>
                </div>
                {item.body && (
                  <p className="small muted" style={{ margin: "4px 0 0" }}>
                    {item.body}
                  </p>
                )}
                <p className="small muted" style={{ margin: "4px 0 0" }}>
                  {formatWhen(item.createdAt)}
                </p>
              </>
            );
            return (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 16,
                  padding: "14px 0",
                  borderTop: "1px solid #e6e6e6",
                  background: item.readAt ? "transparent" : "#fafafa",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  {item.href ? (
                    <Link href={item.href} style={{ color: "inherit", textDecoration: "none" }}>
                      {content}
                    </Link>
                  ) : (
                    content
                  )}
                </div>
                {!item.readAt && (
                  <form action={markNotificationRead}>
                    <input type="hidden" name="id" value={item.id} />
                    <button className="btn secondary small" type="submit">
                      Mark read
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
