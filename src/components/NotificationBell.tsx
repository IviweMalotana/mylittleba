"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/app/actions/notifications";

export interface BellNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  read: boolean;
  createdAt: string;
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(Math.max(0, ms) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function NotificationBell({
  unreadCount,
  items,
}: {
  unreadCount: number;
  items: BellNotification[];
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const cancelClose = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const scheduleOpen = () => {
    cancelClose();
    timer.current = setTimeout(() => setOpen(true), 120);
  };
  const scheduleClose = () => {
    cancelClose();
    timer.current = setTimeout(() => setOpen(false), 180);
  };

  useEffect(() => {
    cancelClose();
    return () => cancelClose();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div
      ref={rootRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        aria-label={
          unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"
        }
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{
          position: "relative",
          display: "inline-flex",
          alignItems: "center",
          background: "none",
          border: 0,
          padding: 4,
          marginRight: 0,
          color: "#111",
          cursor: "pointer",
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
        {unreadCount > 0 && (
          <span
            style={{
              position: "absolute",
              top: -4,
              right: -6,
              minWidth: 14,
              height: 14,
              padding: "0 4px",
              borderRadius: 7,
              background: "#111",
              color: "#fff",
              fontSize: 9,
              lineHeight: "14px",
              textAlign: "center",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          style={{
            position: "fixed",
            top: 58,
            right: "max(14px, calc((100vw - 1080px) / 2 + 14px))",
            width: "min(340px, calc(100vw - 24px))",
            maxHeight: "min(420px, calc(100vh - 80px))",
            overflowY: "auto",
            background: "#fff",
            border: "1px solid #e3e1da",
            borderRadius: 10,
            boxShadow: "0 12px 32px rgba(0,0,0,.14)",
            zIndex: 80,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "10px 14px",
              borderBottom: "1px solid #efede7",
              position: "sticky",
              top: 0,
              background: "#fff",
            }}
          >
            <strong style={{ fontSize: 12.5, fontWeight: 600 }}>
              Notifications
              {unreadCount > 0 && (
                <span className="muted" style={{ fontWeight: 400 }}>
                  {" "}
                  · {unreadCount} unread
                </span>
              )}
            </strong>
            {unreadCount > 0 && (
              <form action={markAllNotificationsRead}>
                <button
                  type="submit"
                  className="link-button"
                  style={{ fontSize: 11.5 }}
                >
                  Mark all read
                </button>
              </form>
            )}
          </div>

          {items.length === 0 ? (
            <p className="small muted" style={{ margin: 0, padding: "18px 14px" }}>
              No notifications yet.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {items.map((item) => {
                const inner = (
                  <>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 7,
                        fontSize: 12.5,
                        lineHeight: 1.35,
                      }}
                    >
                      {!item.read && (
                        <span
                          aria-label="Unread"
                          style={{
                            flex: "0 0 auto",
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            background: "#111",
                            display: "inline-block",
                            transform: "translateY(-1px)",
                          }}
                        />
                      )}
                      <span style={{ fontWeight: item.read ? 400 : 600 }}>
                        {item.title}
                      </span>
                      <span
                        className="muted"
                        style={{ marginLeft: "auto", fontSize: 10.5, flex: "0 0 auto" }}
                      >
                        {timeAgo(item.createdAt)}
                      </span>
                    </div>
                    {item.body && (
                      <p
                        className="muted"
                        style={{
                          margin: "3px 0 0",
                          fontSize: 11.5,
                          lineHeight: 1.4,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {item.body}
                      </p>
                    )}
                  </>
                );
                return (
                  <li
                    key={item.id}
                    style={{
                      borderBottom: "1px solid #f2f0ea",
                      background: item.read ? "#fff" : "#faf9f6",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {item.href ? (
                          <Link
                            href={item.href}
                            onClick={() => setOpen(false)}
                            style={{
                              display: "block",
                              padding: "9px 6px 9px 14px",
                              color: "inherit",
                              textDecoration: "none",
                            }}
                          >
                            {inner}
                          </Link>
                        ) : (
                          <div style={{ padding: "9px 6px 9px 14px" }}>{inner}</div>
                        )}
                      </div>
                      {!item.read && (
                        <form
                          action={markNotificationRead}
                          style={{ flex: "0 0 auto", padding: "10px 10px 0 0" }}
                        >
                          <input type="hidden" name="id" value={item.id} />
                          <button
                            type="submit"
                            className="link-button"
                            aria-label={`Mark ${item.title} read`}
                            title="Mark read"
                            style={{ fontSize: 11 }}
                          >
                            ✓
                          </button>
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div
            style={{
              padding: "9px 14px",
              borderTop: "1px solid #efede7",
              textAlign: "center",
              position: "sticky",
              bottom: 0,
              background: "#fff",
            }}
          >
            <Link
              href="/notifications"
              onClick={() => setOpen(false)}
              className="small muted"
            >
              View all
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
