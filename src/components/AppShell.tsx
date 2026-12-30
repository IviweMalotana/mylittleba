"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { APP_NAME } from "@/lib/brand";
import { NotificationBell, type BellNotification } from "@/components/NotificationBell";
import { deleteRequest } from "@/app/actions/requests";

const NAV: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/dashboard", label: "Home" },
  { href: "/priorities", label: "Priorities" },
  { href: "/activity", label: "Activity" },
  { href: "/settings", label: "Settings" },
];

export function AppShell({
  user,
  companyName,
  notificationCount = 0,
  notifications = [],
  workspaces = [],
  isAdmin = false,
  deletionScheduledFor = null,
  features = [],
  workspaceSlot,
  children,
}: {
  user: { name: string | null; email: string; initials: string };
  companyName: string;
  attentionCount?: number;
  notificationCount?: number;
  notifications?: BellNotification[];
  workspaces?: Array<{ id: string; name: string; role: string }>;
  isAdmin?: boolean;
  deletionScheduledFor?: Date | null;
  features?: Array<{ id: string; title: string }>;
  workspaceSlot?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const isActive = (href: string) =>
    href === "/dashboard"
      ? pathname === "/dashboard"
      : pathname === href || pathname.startsWith(`${href}/`);

  const selectedFeatureId =
    pathname === "/dashboard" ? searchParams.get("feature") : null;
  const newFeatureActive =
    pathname === "/dashboard" && !selectedFeatureId && searchParams.get("new") !== null;

  function pickFeature(event: React.MouseEvent, id: string | null) {
    if (pathname !== "/dashboard") return;
    event.preventDefault();
    window.dispatchEvent(new CustomEvent("mlb:feature", { detail: { id } }));
    try {
      window.history.replaceState(null, "", id ? `/dashboard?feature=${id}` : "/dashboard?new=1");
    } catch {
      /* ignore */
    }
    setMenuOpen(false);
  }

  return (
    <div className="appv2 app-shell">
      {menuOpen && (
        <div className="app-side-backdrop" onClick={() => setMenuOpen(false)} />
      )}

      <aside className={`app-side${menuOpen ? " open" : ""}`} aria-label="Workspace">
        <div className="app-side-head">
          <Link
            href="/dashboard"
            className="brand app-side-brand"
            aria-label={`${APP_NAME} home`}
            onClick={() => setMenuOpen(false)}
          >
            {APP_NAME}
          </Link>
          <button
            type="button"
            className="app-side-close"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
          >
            ×
          </button>
        </div>

        <div className="app-side-workspace">
          {workspaceSlot ?? <span className="ws-workspace-compact-label">{companyName}</span>}
        </div>

        <Link
          href="/dashboard?new=1"
          className={`ws-new-feature${newFeatureActive ? " active" : ""}`}
          onClick={(event) => pickFeature(event, null)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New feature</span>
        </Link>

        <div className="app-side-features">
          <div className="ws-home-side-head">
            <strong>Features</strong>
            <span>{features.length}</span>
          </div>
          <div className="ws-home-feature-scroll">
            {features.length === 0 ? (
              <p className="small muted" style={{ margin: "0 8px" }}>No features yet.</p>
            ) : (
              features.map((row) => (
                <div
                  key={row.id}
                  className={`ws-home-feature-row${selectedFeatureId === row.id ? " active" : ""}`}
                >
                  <Link
                    href={`/dashboard?feature=${row.id}`}
                    className="ws-home-feature-item"
                    title={row.title}
                    onClick={(event) => pickFeature(event, row.id)}
                  >
                    <span className="ws-home-feature-title">{row.title}</span>
                  </Link>
                  <form
                    action={deleteRequest}
                    onSubmit={(event) => {
                      if (!window.confirm("Delete this feature?")) event.preventDefault();
                    }}
                  >
                    <input type="hidden" name="requestId" value={row.id} />
                    <input type="hidden" name="next" value="/dashboard" />
                    <button
                      className="ws-feature-del"
                      type="submit"
                      title="Delete feature"
                      aria-label={`Delete ${row.title}`}
                    >
                      ×
                    </button>
                  </form>
                </div>
              ))
            )}
          </div>
        </div>

        <nav className="app-side-nav" aria-label="Workspace">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={isActive(item.href) ? "active" : undefined}
              aria-current={isActive(item.href) ? "page" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              {item.label}
            </Link>
          ))}
          {isAdmin && (
            <Link
              href="/admin"
              className={isActive("/admin") ? "active" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              Admin
            </Link>
          )}
          {isAdmin && (
            <a href="https://admin.bedifferentpackaging.com/console">Console</a>
          )}
          {workspaces.length > 1 && (
            <button
              type="button"
              className="app-side-switch"
              onClick={() => setSwitcherOpen(true)}
            >
              Switch workspace
            </button>
          )}
        </nav>

        <div className="app-side-user">
          <NotificationBell unreadCount={notificationCount} items={notifications} />
          <span className="avatar" title={user.name || user.email}>
            {user.initials}
          </span>
          <span className="app-side-user-name">{user.name || user.email}</span>
          <form action="/api/logout" method="post">
            <button className="link-button" type="submit" title="Sign out">
              Sign out
            </button>
          </form>
        </div>
      </aside>

      {switcherOpen && (
        <div className="app-side-backdrop" onClick={() => setSwitcherOpen(false)}>
          <div
            className="ws-drawer app-workspace-switcher"
            role="dialog"
            aria-label="Workspaces"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ws-drawer-head">
              <div>
                <p className="ws-drawer-eyebrow">MyLittleBA</p>
                <strong>Workspaces</strong>
              </div>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Close workspaces"
                onClick={() => setSwitcherOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="stack ws-drawer-list">
              {workspaces.map((workspace) => (
                <form key={workspace.id} action="/api/workspace/switch" method="post">
                  <input type="hidden" name="companyId" value={workspace.id} />
                  <input type="hidden" name="next" value="/dashboard" />
                  <button
                    type="submit"
                    className={`ws-ws-btn${workspace.name === companyName ? " active" : ""}`}
                  >
                    <span>{workspace.name}</span>
                    <span>{workspace.role}</span>
                  </button>
                </form>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="app-frame">
        <header className="app-mobile-bar">
          <button
            type="button"
            className="app-mobile-menu"
            aria-label="Open menu"
            onClick={() => setMenuOpen(true)}
          >
            <span />
            <span />
            <span />
          </button>
          <Link href="/dashboard" className="brand">
            {APP_NAME}
          </Link>
          <NotificationBell unreadCount={notificationCount} items={notifications} />
        </header>

        {deletionScheduledFor && (
          <div className="notice" role="status" style={{ margin: "12px 20px 0" }}>
            <p className="small" style={{ margin: 0 }}>
              <strong>This workspace is scheduled for deletion.</strong> It will be
              permanently removed on{" "}
              {deletionScheduledFor.toLocaleDateString("en-GB", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
              . New pipeline work is blocked. <Link href="/settings">Cancel in Settings</Link>.
            </p>
          </div>
        )}

        <main className={`app-main${pathname === "/dashboard" ? " app-main-chat" : ""}`}>
          {children}
        </main>
      </div>
    </div>
  );
}
