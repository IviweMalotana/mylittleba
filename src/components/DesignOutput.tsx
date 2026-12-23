"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export interface DesignStateView {
  id: string;
  name: string;
  route: string;
  state: string;
  kind: string;
  role?: string;
  description?: string;
  screenshot: string;
}

const KIND_LABEL: Record<string, string> = {
  page: "Screen",
  auth: "Signed out",
  role: "Role landing",
  dialog: "Dialog",
  menu: "Menu",
  hover: "Hover",
  state: "State change",
  scroll: "Scroll",
};

function downloadName(state: DesignStateView): string {
  const base = `${state.name}-${state.state}-${state.route}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${base || "screenshot"}.jpg`;
}

export function DesignOutput({ states }: { states: DesignStateView[] }) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    if (zoomed === null && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => null);
    }
  }, [zoomed]);

  async function toggleFullscreen() {
    const node = dialogRef.current;
    if (!node) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await node.requestFullscreen();
      }
    } catch {
      /* fall back to the large modal when fullscreen is unavailable */
    }
  }

  const filters = useMemo(() => {
    const counts = new Map<string, number>();
    for (const state of states) counts.set(state.kind, (counts.get(state.kind) ?? 0) + 1);
    return [["all", states.length] as const, ...[...counts.entries()]];
  }, [states]);

  const visible = useMemo(
    () => (filter === "all" ? states : states.filter((state) => state.kind === filter)),
    [states, filter]
  );

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Screens &amp; states</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              Real captured states of the running app — pages, auth screens,
              dialogs, menus, hover popovers and role landings. Click a screenshot
              to open it full screen or download it.
            </p>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {filters.map(([kind, count]) => (
              <button
                key={kind}
                type="button"
                className={`btn small ${filter === kind ? "" : "secondary"}`}
                onClick={() => setFilter(kind)}
              >
                {kind === "all" ? "All" : KIND_LABEL[kind] ?? kind} · {count}
              </button>
            ))}
          </div>
        </div>
        <div className="panel-body">
          {visible.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>
              No states captured yet. Resync design against the live preview app.
            </p>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))",
                gap: 18,
              }}
            >
              {visible.map((state) => {
                const index = states.indexOf(state);
                return (
                  <div key={state.id} style={{ position: "relative", minWidth: 0 }}>
                    <button
                      type="button"
                      className="design-state-open"
                      onClick={() => setZoomed(index)}
                      aria-label={`Open ${state.name} full screen`}
                      data-tip="Open full screen"
                    >
                      <div className="design-state-thumb">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={state.screenshot}
                          alt={`${state.name} — ${state.state}`}
                        />
                      </div>
                      <span className="design-state-title-row">
                        <strong>{state.name}</strong>
                        <span className="badge">{KIND_LABEL[state.kind] ?? state.kind}</span>
                      </span>
                      <span className="small muted design-state-meta">
                        {state.state} · <span className="mono">{state.route}</span>
                      </span>
                    </button>
                    <a
                      className="design-state-download"
                      href={state.screenshot}
                      download={downloadName(state)}
                      aria-label={`Download ${state.name} screenshot`}
                      data-tip="Download screenshot"
                    >
                      ↓
                    </a>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {zoomed !== null && states[zoomed] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${states[zoomed].name} preview`}
          onClick={() => setZoomed(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(15,15,14,.62)",
            display: "grid",
            placeItems: "center",
            padding: isFullscreen ? 0 : 20,
          }}
        >
          <div
            ref={dialogRef}
            onClick={(event) => event.stopPropagation()}
            style={{
              width: isFullscreen ? "100%" : "min(1180px, 100%)",
              height: isFullscreen ? "100vh" : undefined,
              maxHeight: isFullscreen ? "none" : "calc(100vh - 40px)",
              overflowY: isFullscreen ? "hidden" : "auto",
              background: "#fff",
              borderRadius: isFullscreen ? 0 : 12,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxShadow: isFullscreen ? "none" : "0 24px 60px rgba(0,0,0,.25)",
            }}
          >
            <div className="design-preview-head">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 550 }}>{states[zoomed].name}</h2>
                <p className="small muted" style={{ margin: "3px 0 0" }}>
                  {states[zoomed].state} · <span className="mono">{states[zoomed].route}</span>
                  {states[zoomed].role ? ` · ${states[zoomed].role}` : ""}
                </p>
              </div>
              <div className="design-preview-actions">
                <a
                  className="btn secondary small"
                  href={states[zoomed].screenshot}
                  download={downloadName(states[zoomed])}
                  data-tip="Download screenshot"
                >
                  Download
                </a>
                <button
                  className="btn secondary small"
                  type="button"
                  onClick={() => void toggleFullscreen()}
                  data-tip={isFullscreen ? "Exit full screen" : "Go full screen"}
                >
                  {isFullscreen ? "Exit full screen" : "Full screen"}
                </button>
                <button
                  className="btn secondary small"
                  type="button"
                  onClick={() => setZoomed(null)}
                >
                  Close
                </button>
              </div>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={states[zoomed].screenshot}
              alt={`${states[zoomed].name} full screenshot`}
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? "Click to exit full screen" : "Click to go full screen"}
              style={{
                width: "100%",
                height: isFullscreen ? "auto" : "auto",
                maxHeight: isFullscreen ? "calc(100vh - 92px)" : undefined,
                objectFit: isFullscreen ? "contain" : undefined,
                border: "1px solid #e3e1da",
                borderRadius: isFullscreen ? 0 : 8,
                display: "block",
                cursor: "zoom-in",
                background: "#fff",
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
