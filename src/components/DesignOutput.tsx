"use client";

import { useMemo, useRef, useState } from "react";

export interface ScreenView {
  id: string;
  name: string;
  route: string | null;
  purpose: string;
  states: string[];
  confidence: string;
}

type LayoutKind = "auth" | "conversation" | "settings" | "form" | "list" | "dashboard";

function layoutFor(screen: ScreenView): LayoutKind {
  const key = `${screen.name} ${screen.route ?? ""}`.toLowerCase();
  if (/(login|sign.?in|sign.?up|register|onboarding|auth|password)/.test(key)) return "auth";
  if (/(conversation|chat|inbox|messages|thread)/.test(key)) return "conversation";
  if (/(setting|account|profile|admin|preference|team|member)/.test(key)) return "settings";
  if (/(new|create|edit|add|checkout|claim|bulk|upload|form|request)/.test(key)) return "form";
  if (/(dashboard|home|overview|analytics|report|stats)/.test(key) || screen.route === "/") return "dashboard";
  if (/(list|orders?|products?|projects?|requests?|claims?|items?|history|activity)/.test(key)) return "list";
  return "list";
}

function Bar({
  w = "100%",
  h = 6,
  dark = false,
  round = true,
}: {
  w?: string | number;
  h?: number;
  dark?: boolean;
  round?: boolean;
}) {
  return (
    <div
      style={{
        width: typeof w === "number" ? `${w}%` : w,
        height: h,
        background: dark ? "#222220" : "#dcd9d0",
        borderRadius: round ? 999 : 3,
        flex: "0 0 auto",
      }}
    />
  );
}

function Sidebar({ compact }: { compact: boolean }) {
  return (
    <div
      style={{
        width: compact ? 34 : 62,
        flex: "0 0 auto",
        borderRight: "1px solid #e9e6de",
        background: "#f2f0ea",
        padding: compact ? "8px 6px" : "10px 8px",
        display: "flex",
        flexDirection: "column",
        gap: compact ? 5 : 7,
      }}
    >
      <div
        style={{
          width: compact ? 16 : 26,
          height: compact ? 16 : 20,
          borderRadius: 5,
          background: "#222220",
          marginBottom: compact ? 4 : 8,
        }}
      />
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: compact ? 4 : 6,
            width: i === 1 ? "80%" : i === 3 ? "62%" : "100%",
            background: i === 1 ? "#8f8b81" : "#d5d1c8",
            borderRadius: 99,
          }}
        />
      ))}
    </div>
  );
}

function ScreenVisual({
  screen,
  large = false,
}: {
  screen: ScreenView;
  large?: boolean;
}) {
  const layout = layoutFor(screen);
  const compact = !large;
  const gap = compact ? 5 : 10;
  const pad = compact ? 8 : 16;

  const main = (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        padding: pad,
        display: "flex",
        flexDirection: "column",
        gap,
        background: "#fff",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: compact ? 9 : 15,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "#1b1b19",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {screen.name}
          </div>
          {large && (
            <div style={{ fontSize: 11, color: "#888", marginTop: 2 }}>
              {screen.route ?? "screen"}
            </div>
          )}
        </div>
        <div
          style={{
            width: compact ? 34 : 68,
            height: compact ? 12 : 22,
            borderRadius: 99,
            background: "#222220",
          }}
        />
      </div>

      {layout === "dashboard" && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap }}>
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                style={{
                  border: "1px solid #e9e6de",
                  borderRadius: 5,
                  padding: compact ? 6 : 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: compact ? 4 : 7,
                }}
              >
                <Bar w="52%" h={compact ? 4 : 6} />
                <Bar w="70%" h={compact ? 8 : 13} dark />
              </div>
            ))}
          </div>
          <div style={{ display: "flex", gap, flex: 1, minHeight: 0 }}>
            <div
              style={{
                flex: 1.7,
                border: "1px solid #e9e6de",
                borderRadius: 5,
                padding: compact ? 6 : 10,
                display: "flex",
                flexDirection: "column",
                gap: compact ? 5 : 8,
              }}
            >
              <Bar w="38%" h={compact ? 4 : 6} dark />
              {[0, 1, 2, 3].map((i) => (
                <div key={i} style={{ display: "flex", gap: 5, alignItems: "center" }}>
                  <div style={{ width: compact ? 8 : 14, height: compact ? 8 : 14, borderRadius: 99, background: "#ece9e1" }} />
                  <Bar w={`${62 - i * 8}%`} h={compact ? 4 : 6} />
                </div>
              ))}
            </div>
            <div
              style={{
                flex: 1,
                border: "1px solid #e9e6de",
                borderRadius: 5,
                padding: compact ? 6 : 10,
                display: "flex",
                flexDirection: "column",
                gap: compact ? 5 : 8,
              }}
            >
              <Bar w="48%" h={compact ? 4 : 6} dark />
              {[0, 1, 2].map((i) => (
                <Bar key={i} w={`${90 - i * 14}%`} h={compact ? 4 : 6} />
              ))}
            </div>
          </div>
        </>
      )}

      {layout === "list" && (
        <>
          <div style={{ display: "flex", gap: compact ? 4 : 8 }}>
            <div
              style={{
                flex: 1,
                height: compact ? 14 : 26,
                borderRadius: 5,
                border: "1px solid #e2dfd7",
                background: "#faf9f6",
              }}
            />
            <div
              style={{
                width: compact ? 34 : 62,
                height: compact ? 14 : 26,
                borderRadius: 99,
                background: "#222220",
              }}
            />
          </div>
          <div
            style={{
              border: "1px solid #e9e6de",
              borderRadius: 5,
              flex: 1,
              minHeight: 0,
              padding: compact ? 5 : 10,
              display: "flex",
              flexDirection: "column",
              gap: compact ? 6 : 10,
            }}
          >
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} style={{ display: "flex", gap: compact ? 5 : 10, alignItems: "center" }}>
                <div
                  style={{
                    width: compact ? 10 : 18,
                    height: compact ? 10 : 18,
                    borderRadius: 99,
                    background: "#ece9e1",
                    flex: "0 0 auto",
                  }}
                />
                <Bar w={`${44 - (i % 3) * 7}%`} h={compact ? 4 : 6} />
                <Bar w={`${18 + (i % 2) * 9}%`} h={compact ? 4 : 6} />
                <div
                  style={{
                    marginLeft: "auto",
                    width: compact ? 18 : 34,
                    height: compact ? 8 : 14,
                    borderRadius: 99,
                    background: i % 2 ? "#ece9e1" : "#d4d0c6",
                    flex: "0 0 auto",
                  }}
                />
              </div>
            ))}
          </div>
        </>
      )}

      {layout === "form" && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap }}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} style={{ display: "flex", flexDirection: "column", gap: compact ? 3 : 5 }}>
                <Bar w="42%" h={compact ? 3.5 : 5} />
                <div
                  style={{
                    height: compact ? 13 : 24,
                    border: "1px solid #e2dfd7",
                    borderRadius: 4,
                    background: "#faf9f6",
                  }}
                />
              </div>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: compact ? 3 : 5 }}>
            <Bar w="30%" h={compact ? 3.5 : 5} />
            <div
              style={{
                height: compact ? 20 : 40,
                border: "1px solid #e2dfd7",
                borderRadius: 4,
                background: "#faf9f6",
              }}
            />
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
            <div style={{ width: compact ? 38 : 76, height: compact ? 13 : 24, borderRadius: 99, background: "#222220" }} />
            <div
              style={{
                width: compact ? 32 : 64,
                height: compact ? 13 : 24,
                borderRadius: 99,
                border: "1px solid #d9d6ce",
              }}
            />
          </div>
        </>
      )}

      {layout === "settings" && (
        <>
          <div style={{ display: "flex", gap: compact ? 5 : 10, flex: 1, minHeight: 0 }}>
            <div style={{ width: compact ? 34 : 74, display: "flex", flexDirection: "column", gap: compact ? 5 : 8 }}>
              {[0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  style={{
                    height: compact ? 6 : 11,
                    borderRadius: 99,
                    background: i === 0 ? "#222220" : "#e4e1d9",
                    width: i === 0 ? "88%" : "72%",
                  }}
                />
              ))}
            </div>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: compact ? 5 : 9 }}>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  style={{
                    border: "1px solid #e9e6de",
                    borderRadius: 5,
                    padding: compact ? 6 : 10,
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: compact ? 3 : 5 }}>
                    <Bar w="48%" h={compact ? 4 : 6} dark />
                    <Bar w="72%" h={compact ? 3.5 : 5} />
                  </div>
                  <div
                    style={{
                      width: compact ? 18 : 32,
                      height: compact ? 10 : 16,
                      borderRadius: 99,
                      background: i === 0 ? "#222220" : "#e4e1d9",
                      flex: "0 0 auto",
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {layout === "conversation" && (
        <>
          <div style={{ display: "flex", gap: compact ? 5 : 10, flex: 1, minHeight: 0 }}>
            <div
              style={{
                width: compact ? 30 : 68,
                borderRight: "1px solid #eeece5",
                display: "flex",
                flexDirection: "column",
                gap: compact ? 5 : 8,
                paddingRight: compact ? 4 : 8,
              }}
            >
              {[0, 1, 2, 3].map((i) => (
                <Bar key={i} w={`${92 - i * 12}%`} h={compact ? 5 : 8} dark={i === 0} />
              ))}
            </div>
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: compact ? 5 : 8 }}>
              <div
                style={{
                  alignSelf: "flex-start",
                  width: "62%",
                  height: compact ? 12 : 24,
                  borderRadius: 6,
                  background: "#f0eee7",
                }}
              />
              <div
                style={{
                  alignSelf: "flex-end",
                  width: "48%",
                  height: compact ? 12 : 24,
                  borderRadius: 6,
                  background: "#222220",
                }}
              />
              <div
                style={{
                  alignSelf: "flex-start",
                  width: "72%",
                  height: compact ? 12 : 24,
                  borderRadius: 6,
                  background: "#f0eee7",
                }}
              />
              <div
                style={{
                  marginTop: "auto",
                  height: compact ? 14 : 28,
                  border: "1px solid #e2dfd7",
                  borderRadius: 99,
                  background: "#faf9f6",
                }}
              />
            </div>
          </div>
        </>
      )}

      {layout === "auth" && (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#faf9f6",
            borderRadius: 6,
            minHeight: 0,
          }}
        >
          <div
            style={{
              width: compact ? "62%" : "54%",
              background: "#fff",
              border: "1px solid #e6e3db",
              borderRadius: 6,
              padding: compact ? 7 : 14,
              display: "flex",
              flexDirection: "column",
              gap: compact ? 5 : 8,
            }}
          >
            <Bar w="52%" h={compact ? 5 : 8} dark />
            <div style={{ height: compact ? 11 : 20, border: "1px solid #e2dfd7", borderRadius: 4, background: "#faf9f6" }} />
            <div style={{ height: compact ? 11 : 20, border: "1px solid #e2dfd7", borderRadius: 4, background: "#faf9f6" }} />
            <div style={{ height: compact ? 12 : 22, borderRadius: 99, background: "#222220", marginTop: compact ? 1 : 3 }} />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      style={{
        borderRadius: large ? 10 : 7,
        border: "1px solid #dfdcd3",
        background: "#fff",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        aspectRatio: "16 / 10",
        width: "100%",
        boxShadow: large ? "0 12px 32px rgba(0,0,0,.08)" : "0 1px 2px rgba(0,0,0,.04)",
      }}
    >
      <div
        style={{
          height: compact ? 18 : 28,
          flex: "0 0 auto",
          borderBottom: "1px solid #e9e6de",
          background: "#f5f3ed",
          display: "flex",
          alignItems: "center",
          gap: compact ? 3 : 5,
          padding: compact ? "0 6px" : "0 10px",
        }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            style={{
              width: compact ? 4 : 7,
              height: compact ? 4 : 7,
              borderRadius: 99,
              background: "#d5d1c8",
              flex: "0 0 auto",
            }}
          />
        ))}
        <div
          style={{
            flex: 1,
            height: compact ? 9 : 15,
            marginLeft: compact ? 4 : 8,
            borderRadius: 99,
            background: "#fff",
            border: "1px solid #e6e3db",
            fontSize: compact ? 6 : 10,
            color: "#8b877d",
            display: "flex",
            alignItems: "center",
            padding: `0 ${compact ? 4 : 8}px`,
            overflow: "hidden",
            whiteSpace: "nowrap",
          }}
        >
          {screen.route ?? ""}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {layout !== "auth" && <Sidebar compact={compact} />}
        {main}
      </div>
    </div>
  );
}

export function DesignOutput({
  screens,
  components,
  prototypeSrc,
}: {
  screens: ScreenView[];
  components: string[];
  prototypeSrc: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [zoomed, setZoomed] = useState<number | null>(null);
  const [active, setActive] = useState(0);

  const visualScreens = useMemo(() => screens.slice(0, 60), [screens]);

  const openInPrototype = (index: number) => {
    setActive(index);
    setZoomed(null);
    const frame = iframeRef.current;
    if (frame?.contentWindow) {
      frame.contentWindow.postMessage({ type: "mlba-screen", index }, "*");
    }
    frame?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Clickable prototype</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              {screens.length} screen{screens.length === 1 ? "" : "s"} — click through
              the app or pick a screen below.
            </p>
          </div>
          {screens.length > 0 && (
            <span className="badge">{active + 1}/{Math.min(screens.length, 40)}</span>
          )}
        </div>
        <div className="panel-body">
          <iframe
            ref={iframeRef}
            title="Clickable app prototype"
            src={prototypeSrc}
            sandbox="allow-scripts"
            style={{
              width: "100%",
              height: "min(72vh, 680px)",
              border: "1px solid #e3e1da",
              borderRadius: 8,
              background: "#fff",
              display: "block",
            }}
          />
        </div>
      </section>

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Screens</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              A visual of every screen found in the repository. Click one to preview
              it or open it in the prototype.
            </p>
          </div>
          <span className="badge">{visualScreens.length}</span>
        </div>
        <div className="panel-body">
          {visualScreens.length === 0 ? (
            <p className="small muted" style={{ margin: 0 }}>
              No screens were detected in the repository file tree.
            </p>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
                gap: 14,
              }}
            >
              {visualScreens.map((screen, index) => (
                <button
                  key={screen.id}
                  type="button"
                  onClick={() => setZoomed(index)}
                  aria-label={`Preview ${screen.name}`}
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
                  <ScreenVisual screen={screen} />
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                    <strong style={{ fontWeight: 500, fontSize: 13 }}>{screen.name}</strong>
                    <span className="mono small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {screen.route ?? ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {components.length > 0 && (
            <p className="small muted" style={{ margin: "14px 0 0" }}>
              Components detected: {components.join(", ")}
            </p>
          )}
        </div>
      </section>

      {zoomed !== null && visualScreens[zoomed] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${visualScreens[zoomed].name} preview`}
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
              width: "min(920px, 100%)",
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
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 550 }}>{visualScreens[zoomed].name}</h2>
                <p className="small muted" style={{ margin: "3px 0 0" }}>
                  {visualScreens[zoomed].route ?? "screen"} · {visualScreens[zoomed].purpose}
                </p>
              </div>
              <button className="btn secondary small" type="button" onClick={() => setZoomed(null)}>
                Close
              </button>
            </div>
            <ScreenVisual screen={visualScreens[zoomed]} large />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                className="btn small"
                type="button"
                onClick={() => openInPrototype(zoomed)}
              >
                Open in clickable prototype
              </button>
              {visualScreens[zoomed].states?.length > 0 && (
                <span className="small muted">
                  States: {visualScreens[zoomed].states.join(" · ")}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
