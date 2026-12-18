"use client";

import { useEffect, useId, useState } from "react";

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
        style={expanded ? { flex: 1, overflow: "auto" } : undefined}
      >
        <div style={expanded ? { minWidth: 900, maxWidth: "100%" } : undefined}>
          <MermaidDiagram key={`${current.kind}-${expanded ? "full" : "inline"}`} source={current.source} label={current.label} />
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
