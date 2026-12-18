"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { APP_NAME } from "@/lib/brand";
import { NotificationBell, type BellNotification } from "@/components/NotificationBell";

const NAV: ReadonlyArray<{ href: string; label: string }> = [];

export function AppShell({
  user,
  companyName,
  attentionCount = 0,
  notificationCount = 0,
  notifications = [],
  workspaces = [],
  defaultRepo = null,
  isAdmin = false,
  deletionScheduledFor = null,
  children,
}: {
  user: { name: string | null; email: string; initials: string };
  companyName: string;
  workspaces?: Array<{ id: string; name: string; role: string }>;
  defaultRepo?: string | null;
  attentionCount?: number;
  notificationCount?: number;
  notifications?: BellNotification[];
  isAdmin?: boolean;
  deletionScheduledFor?: Date | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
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
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontWeight: 550, letterSpacing: "-0.02em" }}>Workspaces</strong>
          <button
            type="button"
            className="link-button"
            aria-label="Close workspaces menu"
            onClick={() => setMenuOpen(false)}
          >
            Close
          </button>
        </div>
        <div className="stack" style={{ gap: 6 }}>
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
        <button
          type="button"
          className="btn secondary small"
          onClick={() => {
            setMenuOpen(false);
            setCreateOpen(true);
          }}
          style={{ marginTop: 4, width: "100%" }}
        >
          + Create workspace
        </button>
      </aside>

      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create workspace"
          className="ws-dialog-backdrop"
          onClick={() => setCreateOpen(false)}
        >
          <div className="ws-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
              <h2>Create workspace</h2>
              <button type="button" className="link-button" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
            </div>
            <form action="/api/workspace/create" method="post" className="stack" style={{ gap: 12, marginTop: 16 }}>
              <label>
                Workspace name
                <input
                  name="name"
                  required
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  className="form-input"
                  placeholder="My product workspace"
                  autoFocus
                />
              </label>

              <div className="ws-dialog-section">
                <strong style={{ fontSize: 12.5 }}>GitHub &amp; Jira settings</strong>
                <label>
                  Repository (owner/name)
                  <input
                    name="repoFullName"
                    defaultValue={defaultRepo ?? ""}
                    className="form-input"
                    placeholder="owner/repo"
                  />
                </label>
                <label className="ws-check">
                  <input type="checkbox" name="copyGithub" value="1" defaultChecked />
                  Copy GitHub connection from this workspace
                </label>
                <label className="ws-check">
                  <input type="checkbox" name="copyJira" value="1" defaultChecked />
                  Copy Jira connection from this workspace
                </label>
                <label className="ws-check">
                  <input type="checkbox" name="copyPreview" value="1" defaultChecked />
                  Copy live preview app settings for this repository
                </label>
              </div>

              <div className="ws-dialog-section">
                <strong style={{ fontSize: 12.5 }}>Sync steps</strong>
                <div className="stack" style={{ gap: 7 }}>
                  {["Sync code", "Sync design", "Sync UMLs", "Sync user stories", "Sync tests", "Sync release notes", "Sync bugs"].map((step) => (
                    <div key={step} className="ws-step">
                      <span className={`ws-step-dot${newName.trim() ? " ready" : ""}`} />
                      {step}
                    </div>
                  ))}
                </div>
                <span className="small muted">
                  {newName.trim()
                    ? "Ready — the new workspace will start syncing these steps."
                    : "Name the workspace to enable creation."}
                </span>
              </div>

              <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn secondary small" onClick={() => setCreateOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn small" disabled={!newName.trim()}>
                  Create workspace
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <header className="appv2-bar">
        <div className="appv2-inner">
          <button
            type="button"
            aria-label="Open workspaces menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            style={{
              background: "none",
              border: 0,
              padding: 4,
              cursor: "pointer",
              display: "inline-flex",
              flexDirection: "column",
              gap: 3,
              marginRight: 2,
            }}
          >
            <span style={{ width: 16, height: 1.8, background: "#151514", display: "block" }} />
            <span style={{ width: 16, height: 1.8, background: "#151514", display: "block" }} />
            <span style={{ width: 16, height: 1.8, background: "#151514", display: "block" }} />
          </button>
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
            <form action="/api/logout" method="post">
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
