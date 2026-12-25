"use client";

import { useEffect, useId, useRef, useState } from "react";

export interface UmlDiagramView {
  kind: string;
  label: string;
  source: string;
  notes: string;
}

/** Mermaid sequence aliases cannot contain raw punctuation like "(store)/". */
function renderableSource(source: string): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  if (!lines.some((line) => line.trim().startsWith("sequenceDiagram"))) return source;
  return lines
    .map((line) => {
      if (!/^\s*(participant|actor)\s+\S+\s+as\s+/.test(line)) return line;
      return line.replace(/\s+as\s+(.+)$/, (_match, label: string) => {
        const clean = label
          .replace(/[()[\]{}"`]/g, "")
          .replace(/[\/,]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        return ` as ${clean || "Participant"}`;
      });
    })
    .join("\n");
}

function MermaidDiagram({
  source,
  label,
  onRendered,
}: {
  source: string;
  label: string;
  onRendered?: () => void;
}) {
  const uid = useId().replace(/[^A-Za-z0-9]/g, "");
  const [svg, setSvg] = useState<string>("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function render() {
      try {
        setFailed(false);
        setSvg("");
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "neutral",
          securityLevel: "strict",
          fontFamily: "ui-sans-serif, system-ui, sans-serif",
        });
        const safeSource = renderableSource(source);
        let result: { svg: string };
        try {
          result = await mermaid.render(`mermaid-${uid}-${Date.now()}`, safeSource);
        } catch {
          result = await mermaid.render(`mermaid-${uid}-${Date.now()}-fallback`, source);
        }
        if (!cancelled) {
          setSvg(result.svg);
          onRendered?.();
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    render();
    return () => {
      cancelled = true;
    };
  }, [source, uid]);

  if (failed) {
    return (
      <div>
        <p className="small muted" style={{ marginTop: 0 }}>
          Could not draw this diagram automatically; showing the Mermaid source.
        </p>
        <pre style={{ whiteSpace: "pre-wrap", margin: 0, fontFamily: "ui-monospace, monospace", fontSize: 12.5 }}>
          {source}
        </pre>
      </div>
    );
  }
  if (!svg) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        Drawing {label}…
      </p>
    );
  }
  return (
    <div
      className="uml-svg"
      style={{ overflowX: "auto", width: "100%" }}
      aria-label={`${label} diagram`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

const KIND_HELP: Record<string, string> = {
  context: "System context — the app as one box, who uses it, and which outside services and database it talks to.",
  usecase: "Use cases — who can reach which screens and actions in the running app.",
  component: "Components — the main code modules and how many files each contains.",
  class: "Class model — the real data models, their fields and relationships.",
  erd: "Data model (ERD) — database tables, columns, primary keys and relations.",
  api: "API routes — the server endpoints the interface can call.",
  sequence: "Sequence — the order of calls through pages, auth, Prisma and the database.",
  "ui-state": "UI state machine — transitions recorded from real dialogs, hovers and click states.",
  workflow: "Workflow states — status values defined in the schema.",
  deployment: "Deployment — where the app runs and which external services it connects to.",
};

export function UmlViewer({ diagrams }: { diagrams: UmlDiagramView[] }) {
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [svgReady, setSvgReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const movedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSvgReady(false);
  }, [active, expanded, isFullscreen]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    return () => {
      dragRef.current = null;
    };
  }, []);

  async function toggleFullscreen() {
    const node = rootRef.current;
    if (!node) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await node.requestFullscreen();
      }
    } catch {
      /* fall back to the expanded panel when fullscreen is unavailable */
    }
  }

  function downloadSvg() {
    const svg = rootRef.current?.querySelector(".uml-svg svg") as SVGSVGElement | null;
    if (!svg) return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const raw = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([raw], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const name = `uml-${(diagrams[active]?.label ?? "diagram")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 70) || "diagram"}.svg`;
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function changeZoom(delta: number) {
    setZoom((value) => Math.min(3, Math.max(0.4, Math.round((value + delta) * 100) / 100)));
  }

  function resetView() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    movedRef.current = false;
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (
      Math.abs(event.clientX - drag.x) > 4 ||
      Math.abs(event.clientY - drag.y) > 4
    ) {
      movedRef.current = true;
    }
    setPan({
      x: drag.panX + (event.clientX - drag.x),
      y: drag.panY + (event.clientY - drag.y),
    });
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
  }

  if (diagrams.length === 0) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        No UML diagrams were generated yet. Resync the UMLs step from the
        Workspace.
      </p>
    );
  }
  const current = diagrams[Math.min(active, diagrams.length - 1)];
  const help = KIND_HELP[current.kind] ?? current.notes;
  const content = (
    <div
      ref={rootRef}
      className="panel"
      style={
        expanded
          ? {
              margin: 0,
              position: "fixed",
              inset: 0,
              zIndex: 150,
              borderRadius: 0,
              border: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              background: "#fff",
            }
          : { margin: 0, background: "#fff" }
      }
    >
      <div className="panel-head">
        <div>
          <h2 style={{ margin: 0, fontSize: expanded ? 20 : 16 }}>{current.label}</h2>
          <p className="muted small" style={{ margin: "4px 0 0" }}>
            {help} {current.notes && current.notes !== help ? current.notes : ""}
          </p>
        </div>
        <div className="design-preview-actions">
          <button
            type="button"
            className="btn secondary small"
            onClick={downloadSvg}
            disabled={!svgReady}
            data-tip="Download diagram as SVG"
          >
            Download SVG
          </button>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => void toggleFullscreen()}
            data-tip={isFullscreen ? "Exit full screen" : "Go full screen"}
          >
            {isFullscreen ? "Exit full screen" : "Full screen"}
          </button>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "Minimise" : "Expand"}
          </button>
        </div>
      </div>
      <div
        className="panel-body"
        style={
          expanded
            ? { flex: 1, overflow: "hidden", display: "flex", flexDirection: "column", minHeight: 0 }
            : undefined
        }
      >
        <div className="uml-zoom-toolbar" role="toolbar" aria-label="Diagram zoom controls">
          <button type="button" className="btn secondary small" onClick={() => changeZoom(-0.2)} aria-label="Zoom out">
            -
          </button>
          <span className="small muted uml-zoom-value">{Math.round(zoom * 100)}%</span>
          <button type="button" className="btn secondary small" onClick={() => changeZoom(0.2)} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="btn secondary small" onClick={resetView}>
            Reset
          </button>
          <span className="small muted uml-zoom-hint">Click to full screen · Drag to pan · Ctrl + wheel to zoom</span>
        </div>
        <div
          className={`uml-zoom-viewport${expanded ? " expanded" : ""}${dragging ? " dragging" : ""}`}
          title="Click to go full screen"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={endDrag}
          onClick={() => {
            if (!movedRef.current) void toggleFullscreen();
          }}
          onWheel={(event) => {
            if (event.ctrlKey || event.metaKey) {
              event.preventDefault();
              changeZoom(event.deltaY > 0 ? -0.12 : 0.12);
            }
          }}
        >
          <div
            className="uml-zoom-content"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "top left",
              width: expanded ? 900 : "100%",
            }}
          >
            <MermaidDiagram
              key={`${current.kind}-${expanded ? "full" : "inline"}-${isFullscreen ? "fs" : "normal"}`}
              source={current.source}
              label={current.label}
              onRendered={() => setSvgReady(true)}
            />
          </div>
        </div>
        <details style={{ marginTop: 16 }}>
          <summary className="small muted" style={{ cursor: "pointer" }}>
            Mermaid source
          </summary>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 8 }}>
            {current.source}
          </pre>
        </details>
      </div>
    </div>
  );

  return (
    <div className="stack">
      {!expanded && (
        <div
          role="tablist"
          aria-label="Diagram types"
          style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
        >
          {diagrams.map((diagram, index) => (
            <button
              key={`${diagram.kind}-${index}`}
              type="button"
              role="tab"
              aria-selected={index === active}
              className={`btn small ${index === active ? "" : "secondary"}`}
              onClick={() => setActive(index)}
            >
              {diagram.label}
            </button>
          ))}
        </div>
      )}
      {content}
    </div>
  );
}
