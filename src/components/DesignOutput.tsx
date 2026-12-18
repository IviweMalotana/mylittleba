"use client";

import { useMemo, useState } from "react";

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
};

export function DesignOutput({
  states,
  previewUrl,
}: {
  states: DesignStateView[];
  previewUrl: string | null;
}) {
  const [zoomed, setZoomed] = useState<number | null>(null);
  const [filter, setFilter] = useState<string>("all");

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
      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-body" style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <div>
            <p className="eyebrow" style={{ margin: 0 }}>Live prototype</p>
            <p className="small muted" style={{ margin: "4px 0 0" }}>
              {previewUrl ? (
                <>
                  Running rebuilt app at <span className="mono">{previewUrl}</span>. Use{" "}
                  <strong>Live app ↗</strong> above to open and test it with the demo roles.
                </>
              ) : (
                "No preview URL is attached to this design snapshot."
              )}
            </p>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Screens &amp; states</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              Real captured states of the running app — pages, auth screens,
              dialogs, menus, hover popovers and role landings. Click one to view
              it larger.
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
                gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
                gap: 16,
              }}
            >
              {visible.map((state) => {
                const index = states.indexOf(state);
                return (
                  <button
                    key={state.id}
                    type="button"
                    onClick={() => setZoomed(index)}
                    aria-label={`Preview ${state.name}`}
                    style={{
                      background: "none",
                      border: 0,
                      padding: 0,
                      textAlign: "left",
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        borderRadius: 7,
                        border: "1px solid #dfdcd3",
                        background: "#fff",
                        overflow: "hidden",
                        aspectRatio: "16 / 10",
                        width: "100%",
                        boxShadow: "0 1px 2px rgba(0,0,0,.04)",
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={state.screenshot}
                        alt={`${state.name} — ${state.state}`}
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "cover",
                          objectPosition: "top left",
                          display: "block",
                        }}
                      />
                    </div>
                    <span style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                      <strong style={{ fontWeight: 500, fontSize: 13 }}>{state.name}</strong>
                      <span className="badge">{KIND_LABEL[state.kind] ?? state.kind}</span>
                    </span>
                    <span className="small muted">
                      {state.state} · <span className="mono">{state.route}</span>
                    </span>
                  </button>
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
            background: "rgba(15,15,14,.55)",
            display: "grid",
            placeItems: "center",
            padding: 20,
          }}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(940px, 100%)",
              maxHeight: "calc(100vh - 40px)",
              overflowY: "auto",
              background: "#fff",
              borderRadius: 12,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              boxShadow: "0 24px 60px rgba(0,0,0,.25)",
            }}
          >
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 550 }}>{states[zoomed].name}</h2>
                <p className="small muted" style={{ margin: "3px 0 0" }}>
                  {states[zoomed].state} · <span className="mono">{states[zoomed].route}</span>
                  {states[zoomed].role ? ` · ${states[zoomed].role}` : ""}
                </p>
              </div>
              <button className="btn secondary small" type="button" onClick={() => setZoomed(null)}>
                Close
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={states[zoomed].screenshot}
              alt={`${states[zoomed].name} full screenshot`}
              style={{
                width: "100%",
                height: "auto",
                border: "1px solid #e3e1da",
                borderRadius: 8,
                display: "block",
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
