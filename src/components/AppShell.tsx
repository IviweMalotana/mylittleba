"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { APP_NAME } from "@/lib/brand";
import { NotificationBell, type BellNotification } from "@/components/NotificationBell";

const NAV: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/dashboard", label: "Home" },
  { href: "/design", label: "Design" },
  { href: "/activity", label: "Activity" },
  { href: "/settings", label: "Settings" },
];

export function AppShell({
  user,
  companyName,
  attentionCount = 0,
  notificationCount = 0,
  notifications = [],
  workspaces = [],
  isAdmin = false,
  deletionScheduledFor = null,
  children,
}: {
  user: { name: string | null; email: string; initials: string };
  companyName: string;
  workspaces?: Array<{ id: string; name: string; role: string }>;
  attentionCount?: number;
  notificationCount?: number;
  notifications?: BellNotification[];
  isAdmin?: boolean;
  deletionScheduledFor?: Date | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="appv2">
      {menuOpen && (
        <div
          onClick={() => setMenuOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15,15,14,.35)",
            zIndex: 90,
          }}
        />
      )}
      <aside
        aria-label="Workspaces"
        className="ws-drawer"
        style={{
          boxShadow: menuOpen ? "12px 0 40px rgba(0,0,0,.16)" : "none",
          transform: menuOpen ? "translateX(0)" : "translateX(-105%)",
        }}
      >
        <div className="ws-drawer-head">
          <div>
            <p className="ws-drawer-eyebrow">MyLittleBA</p>
            <strong>Workspaces</strong>
          </div>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Close workspaces menu"
            onClick={() => setMenuOpen(false)}
          >
            {"\u2715"}
          </button>
        </div>
        <div className="stack ws-drawer-list">
          {workspaces.map((workspace) => {
            const active = workspace.name === companyName;
            return (
              <form key={workspace.id} action="/api/workspace/switch" method="post">
                <input type="hidden" name="companyId" value={workspace.id} />
                <input type="hidden" name="next" value="/dashboard" />
                <button
                  type="submit"
                  onClick={() => setMenuOpen(false)}
                  className={`ws-ws-btn${active ? " active" : ""}`}
                >
                  <span>{workspace.name}</span>
                  <span>{workspace.role}</span>
                </button>
              </form>
            );
          })}
        </div>

      </aside>

      <header className="appv2-bar">
        <div className="appv2-inner">
          <button
            type="button"
            className="appv2-menu-btn"
            aria-label="Open workspaces menu"
            aria-expanded={menuOpen}
            data-tip="Workspaces"
            onClick={() => setMenuOpen(true)}
          >
            <span />
            <span />
            <span />
          </button>
          <Link href="/dashboard" className="brand" aria-label={`${APP_NAME} home`}>
            {APP_NAME}
          </Link>
          <button
            type="button"
            className="appv2-workspace-chip"
            onClick={() => setMenuOpen(true)}
            title="Switch workspace"
          >
            <span className="appv2-workspace-dot" aria-hidden />
            <span>{companyName}</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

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
            <span className="avatar" title={user.name || user.email}>
              {user.initials}
            </span>
            <form action="/api/logout" method="post">
              <button className="link-button" type="submit" data-tip="Sign out">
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
