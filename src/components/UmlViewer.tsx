"use client";

import { useEffect, useId, useRef, useState } from "react";

export interface UmlDiagramView {
  kind: string;
  label: string;
  source: string;
  notes: string;
}

function MermaidDiagram({ source, label }: { source: string; label: string }) {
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
        const result = await mermaid.render(`mermaid-${uid}-${Date.now()}`, source);
        if (!cancelled) setSvg(result.svg);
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
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [active, expanded]);

  useEffect(() => {
    return () => {
      dragRef.current = null;
    };
  }, []);

  function changeZoom(delta: number) {
    setZoom((value) => Math.min(3, Math.max(0.4, Math.round((value + delta) * 100) / 100)));
  }

  function resetView() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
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
            }
          : { margin: 0 }
      }
    >
      <div className="panel-head">
        <div>
          <h2 style={{ margin: 0, fontSize: expanded ? 20 : 16 }}>{current.label}</h2>
          <p className="muted small" style={{ margin: "4px 0 0" }}>
            {help} {current.notes && current.notes !== help ? current.notes : ""}
          </p>
        </div>
        <button
          type="button"
          className="btn secondary small"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Minimise" : "Expand"}
        </button>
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
          <span className="small muted uml-zoom-hint">Drag to pan · Ctrl + wheel to zoom</span>
        </div>
        <div
          className={`uml-zoom-viewport${expanded ? " expanded" : ""}${dragging ? " dragging" : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={endDrag}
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
            <MermaidDiagram key={`${current.kind}-${expanded ? "full" : "inline"}`} source={current.source} label={current.label} />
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
              key={diagram.kind}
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
