"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { decideProposal, reviseRequestProposal } from "@/app/actions/requests";
import { classifyIntake } from "@/lib/intake";

export interface RequestOutputItem {
  kind: string;
  label: string;
  summary: string;
  version: number | null;
  href: string;
  hasChanges: boolean;
  emptyMessage?: string;
}

export function RequestOutputsDialog({
  requestId,
  requestTitle,
  outputs,
  featureUrl,
  baselineUrl,
  featureStatus,
  canDecide,
  canRevise,
  initialError,
}: {
  requestId: string;
  requestTitle: string;
  outputs: RequestOutputItem[];
  featureUrl: string | null;
  baselineUrl: string | null;
  featureStatus: string | null;
  canDecide: boolean;
  canRevise: boolean;
  initialError?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [change, setChange] = useState("");
  const [error, setError] = useState<string | null>(initialError ?? null);

  useEffect(() => {
    if (!open) {
      setEditing(false);
      setChange("");
      setError(initialError ?? null);
    }
  }, [open, initialError]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  function onSubmitChange(event: FormEvent<HTMLFormElement>) {
    const decision = classifyIntake(change);
    if (decision.kind !== "change") {
      event.preventDefault();
      setError(decision.message);
    }
  }

  return (
    <>
      <div className="ws-outputs-launch">
        <div className="ws-ready-card">
          <div className="ws-ready-icon" aria-hidden>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </div>
          <div className="ws-ready-copy">
            <p className="ws-ready-kicker">Change pack ready</p>
            <h2>Everything is ready to review</h2>
            <p>
              {outputs.length} outputs prepared for this request — code, design, diagrams, stories,
              tests, release notes and risks.
            </p>
          </div>
          <button
            type="button"
            className="btn ws-outputs-btn"
            onClick={() => setOpen(true)}
            data-tip="Open all generated outputs"
          >
            Outputs
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M5 12h14" />
              <path d="m13 6 6 6-6 6" />
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <div
          className="ws-outputs-backdrop"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <div
            className="ws-outputs-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`Outputs for ${requestTitle}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ws-outputs-head">
              <div>
                <p className="ws-info-eyebrow">Request outputs</p>
                <h2>{requestTitle}</h2>
              </div>
              <button
                type="button"
                className="btn secondary small"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </div>

            <div className="ws-outputs-top">
              {baselineUrl && (
                <a
                  className="btn secondary small"
                  href={baselineUrl}
                  target="_blank"
                  rel="noreferrer"
                  data-tip="Open the live baseline demo"
                >
                  Open live baseline demo ↗
                </a>
              )}
              {featureUrl ? (
                <a
                  className="btn small"
                  href={featureUrl}
                  target="_blank"
                  rel="noreferrer"
                  data-tip="Open the live feature demo"
                >
                  Open live feature demo ↗
                </a>
              ) : featureStatus === "provisioning" ? (
                <span className="small muted">Feature version building…</span>
              ) : null}
              {canRevise && (
                <button
                  type="button"
                  className="btn secondary small"
                  data-tip="Describe the next change and regenerate every output"
                  onClick={() => {
                    setEditing((value) => !value);
                    setError(null);
                  }}
                >
                  Make changes
                </button>
              )}
            </div>

            {editing && (
              <form
                action={reviseRequestProposal}
                onSubmit={onSubmitChange}
                className="ws-outputs-change-form"
              >
                <input type="hidden" name="requestId" value={requestId} />
                <textarea
                  name="change"
                  className="form-input"
                  rows={3}
                  required
                  value={change}
                  onChange={(event) => setChange(event.target.value)}
                  placeholder="What should change next? Describe the next change in your own words…"
                  aria-label="Next change"
                />
                {error && (
                  <p className="small error-text" style={{ margin: 0 }} role="alert">
                    {error}
                  </p>
                )}
                <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn secondary small"
                    onClick={() => {
                      setEditing(false);
                      setChange("");
                      setError(null);
                    }}
                  >
                    Cancel
                  </button>
                  <button className="btn small" type="submit" disabled={!change.trim()}>
                    Regenerate outputs
                  </button>
                </div>
              </form>
            )}

            <ul className="knowledge-list ws-change-list ws-outputs-list">
              {outputs.map((item) => (
                <li key={item.kind}>
                  <div className="ws-change-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong style={{ fontWeight: 550 }}>{item.label}</strong>
                      <p className="small muted" style={{ margin: "2px 0 0" }}>
                        {item.summary}
                      </p>
                    </div>
                    <div className="ws-change-actions">
                      {item.hasChanges ? (
                        <>
                          {item.version !== null && (
                            <span className="small muted">v{item.version}</span>
                          )}
                          <Link
                            href={item.href}
                            className="btn small"
                            onClick={() => setOpen(false)}
                          >
                            View change
                          </Link>
                        </>
                      ) : (
                        <span className="small muted">{item.emptyMessage || "No changes"}</span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {canDecide && (
              <form
                action={decideProposal}
                className="ws-signoff-actions"
                aria-label="Sign off"
              >
                <input type="hidden" name="requestId" value={requestId} />
                <button
                  type="submit"
                  name="decision"
                  value="REJECTED"
                  className="ws-signoff-btn reject"
                  aria-label="Reject proposed changes"
                  data-tip="Reject proposed changes"
                  data-tip-pos="left"
                >
                  ✕
                </button>
                <button
                  type="submit"
                  name="decision"
                  value="ACCEPTED"
                  className="ws-signoff-btn approve"
                  aria-label="Approve — ready for dev"
                  data-tip="Approve — ready for dev"
                  data-tip-pos="left"
                >
                  ✓
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
