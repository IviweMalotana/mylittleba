"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { WorkspaceIcon, type WorkspaceIconName } from "@/components/WorkspaceIcons";

export interface WorkspaceInfoOutput {
  kind: string;
  label: string;
  href: string;
  icon: WorkspaceIconName;
}

export interface WorkspaceInfoNav {
  href: string;
  label: string;
  icon: WorkspaceIconName;
}

export function WorkspaceInfoDialog({
  workspaceName,
  repoFullName,
  githubConnected,
  synced,
  outputs,
  navItems,
}: {
  workspaceName: string;
  repoFullName: string | null;
  githubConnected: boolean;
  synced: boolean;
  outputs: WorkspaceInfoOutput[];
  navItems: WorkspaceInfoNav[];
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const repoLabel = repoFullName || (githubConnected ? "No repository selected" : "No repository connected");
  const repoNote = repoFullName
    ? synced
      ? "Current repo synced"
      : "Last repo synced"
    : githubConnected
      ? "Choose a repository in Settings"
      : "Connect a repository in Settings";

  return (
    <>
      <button
        type="button"
        className="ws-icon-btn ws-info-trigger"
        aria-label="Workspace info"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip="Workspace info"
        onClick={() => setOpen(true)}
      >
        <WorkspaceIcon name="grid" />
      </button>

      {open && (
        <div
          className="ws-info-backdrop"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <div
            className="ws-info-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${workspaceName} workspace info`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ws-info-head">
              <div>
                <p className="ws-info-eyebrow">Workspace</p>
                <h2>{workspaceName}</h2>
              </div>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Close workspace info"
                data-tip="Close"
                data-tip-pos="left"
                onClick={() => setOpen(false)}
              >
                <WorkspaceIcon name="close" />
              </button>
            </div>

            <div className="ws-info-repo" data-tip={repoNote} data-tip-pos="bottom">
              <span className="ws-info-repo-icon" aria-hidden>
                <WorkspaceIcon name="github" size={20} />
              </span>
              <div className="ws-info-repo-text">
                <span className="ws-info-eyebrow">GitHub repo</span>
                <strong>{repoLabel}</strong>
                <span className="ws-info-repo-note">{repoNote}</span>
              </div>
            </div>

            <div className="ws-info-section">
              <p className="ws-info-eyebrow">Outputs</p>
              <div className="ws-info-grid ws-info-grid-outputs">
                {outputs.map((item) => (
                  <Link
                    key={item.kind}
                    href={item.href}
                    className="ws-info-btn ws-info-output-btn"
                    data-tip={`Open ${item.label}`}
                    onClick={() => setOpen(false)}
                  >
                    <WorkspaceIcon name={item.icon} size={15} />
                    <span>{item.label}</span>
                  </Link>
                ))}
              </div>
            </div>

            <div className="ws-info-section">
              <p className="ws-info-eyebrow">Workspace</p>
              <div className="ws-info-grid ws-info-grid-nav">
                {navItems.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="ws-info-btn"
                    data-tip={item.label}
                    onClick={() => setOpen(false)}
                  >
                    <WorkspaceIcon name={item.icon} size={15} />
                    <span>{item.label}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
