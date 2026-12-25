"use client";

import { useState } from "react";
import { CopyButton } from "./CopyButton";

export interface CodeProposalFileView {
  path: string;
  isNew: boolean;
  change: string;
  changedLines: number;
  beforeText: string;
  afterText: string;
}

/**
 * Code proposal rows: each row has Copy code and a View code trigger whose
 * Before / After buttons appear on hover/focus and open a code dialog.
 */
export function CodeProposalFiles({ files }: { files: CodeProposalFileView[] }) {
  const [view, setView] = useState<{ index: number; mode: "before" | "after" } | null>(null);
  const active = view ? files[view.index] : null;
  const code = view && active ? (view.mode === "before" ? active.beforeText : active.afterText) : "";

  return (
    <>
      <div className="ws-code-row-list">
        {files.map((file, index) => (
          <div key={`${file.path}-${index}`} className="ws-code-row">
            <div className="ws-code-row-main">
              <div className="ws-code-summary-row">
                <span className="mono small ws-code-summary-path">{file.path}</span>
                <span className={`badge${file.isNew ? " ok" : ""}`}>
                  {file.isNew ? "new file" : "update"}
                </span>
                {file.changedLines > 0 && (
                  <span className="small muted">
                    {file.changedLines} line{file.changedLines === 1 ? "" : "s"} changed
                  </span>
                )}
              </div>
              <span className="ws-code-summary-note">
                {file.change || "Update this file for the requested change."}
              </span>
            </div>
            <div className="ws-code-row-actions">
              <CopyButton
                text={file.afterText}
                label="Copy code"
                className="btn secondary small"
              />
              <span className="ws-code-view-wrap">
                <button
                  type="button"
                  className="btn secondary small ws-code-view-trigger"
                  onClick={() => setView({ index, mode: "after" })}
                >
                  View code
                </button>
                <span className="ws-code-view-actions" role="group" aria-label={`View ${file.path}`}>
                  <button
                    type="button"
                    className="btn secondary small"
                    onClick={() => setView({ index, mode: "before" })}
                  >
                    Before
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setView({ index, mode: "after" })}
                  >
                    After
                  </button>
                </span>
              </span>
            </div>
          </div>
        ))}
      </div>

      {view && active && (
        <div
          className="ws-code-modal-backdrop"
          role="presentation"
          onClick={() => setView(null)}
        >
          <div
            className="ws-code-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`${view.mode === "before" ? "Before" : "After"} code for ${active.path}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ws-code-modal-head">
              <div>
                <p className="ws-info-eyebrow">
                  {view.mode === "before" ? "Before — baseline code" : "After — proposed code"}
                </p>
                <strong className="mono small">{active.path}</strong>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <CopyButton
                  text={code}
                  label="Copy code"
                  className="btn secondary small"
                />
                <button
                  type="button"
                  className="btn secondary small"
                  onClick={() => setView(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <pre className="ws-code-block ws-code-modal-code">
              {code ||
                (view.mode === "before"
                  ? "New file — does not exist in the baseline snapshot."
                  : "No proposed code was stored for this file.")}
            </pre>
          </div>
        </div>
      )}
    </>
  );
}
