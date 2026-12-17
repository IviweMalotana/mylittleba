"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { logout } from "@/app/actions/auth";
import { APP_NAME } from "@/lib/brand";
import { NotificationBell, type BellNotification } from "@/components/NotificationBell";

const NAV = [
  { href: "/dashboard", label: "Home" },
  { href: "/design", label: "Design" },
  { href: "/activity", label: "Activity" },
  { href: "/settings", label: "Settings" },
] as const;

export function AppShell({
  user,
  companyName,
  attentionCount = 0,
  notificationCount = 0,
  notifications = [],
  isAdmin = false,
  deletionScheduledFor = null,
  children,
}: {
  user: { name: string | null; email: string; initials: string };
  companyName: string;
  attentionCount?: number;
  notificationCount?: number;
  notifications?: BellNotification[];
  isAdmin?: boolean;
  deletionScheduledFor?: Date | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="appv2">
      <header className="appv2-bar">
        <div className="appv2-inner">
          <Link href="/dashboard" className="brand" aria-label={`${APP_NAME} home`}>
            {APP_NAME}
          </Link>

          <nav className="appv2-nav" aria-label="Workspace">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={isActive(item.href) ? "active" : undefined}
                aria-current={isActive(item.href) ? "page" : undefined}
              >
                {item.label}
                {item.href === "/dashboard" && attentionCount > 0 ? (
                  <span
                    aria-label={`${attentionCount} waiting`}
                    style={{
                      marginLeft: 5,
                      fontSize: 9,
                      letterSpacing: 0,
                      color: "#777777",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {` (${attentionCount})`}
                  </span>
                ) : null}
              </Link>
            ))}
            {isAdmin && (
              <Link
                href="/admin"
                className={isActive("/admin") ? "active" : undefined}
                aria-current={isActive("/admin") ? "page" : undefined}
              >
                Admin
              </Link>
            )}
            {isAdmin && (
              <a href="https://admin.bedifferentpackaging.com/console">
                Console
              </a>
            )}
          </nav>

          <div className="appv2-user">
            <NotificationBell
              unreadCount={notificationCount}
              items={notifications}
            />
            <span className="avatar" aria-hidden>
              {user.initials}
            </span>
            <span className="user-email muted small">{companyName}</span>
            <form action={logout}>
              <button className="link-button" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      {deletionScheduledFor && (
        <div className="notice" role="status" style={{ margin: "0 24px" }}>
          <p className="small" style={{ margin: 0 }}>
            <strong>This workspace is scheduled for deletion.</strong> It will be
            permanently removed on{" "}
            {deletionScheduledFor.toLocaleDateString("en-GB", {
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
            . New pipeline work is blocked.{" "}
            <Link href="/settings">Cancel in Settings</Link>.
          </p>
        </div>
      )}

      <main className="appv2-body">{children}</main>
    </div>
  );
}
