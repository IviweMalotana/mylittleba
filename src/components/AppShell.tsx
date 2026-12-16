"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { logout } from "@/app/actions/auth";
import { APP_NAME } from "@/lib/brand";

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
  isAdmin = false,
  deletionScheduledFor = null,
  children,
}: {
  user: { name: string | null; email: string; initials: string };
  companyName: string;
  attentionCount?: number;
  notificationCount?: number;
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
            <Link
              href="/notifications"
              aria-label={
                notificationCount > 0
                  ? `Notifications, ${notificationCount} unread`
                  : "Notifications"
              }
              style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                color: "#111",
                marginRight: 4,
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.7 21a2 2 0 0 1-3.4 0" />
              </svg>
              {notificationCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: -7,
                    right: -10,
                    minWidth: 15,
                    height: 15,
                    padding: "0 4px",
                    borderRadius: 8,
                    background: "#111",
                    color: "#fff",
                    fontSize: 9,
                    lineHeight: "15px",
                    textAlign: "center",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {notificationCount > 99 ? "99+" : notificationCount}
                </span>
              )}
            </Link>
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
