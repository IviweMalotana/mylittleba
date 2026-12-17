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

export function UmlViewer({ diagrams }: { diagrams: UmlDiagramView[] }) {
  const [active, setActive] = useState(0);
  if (diagrams.length === 0) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        No UML diagrams were generated yet. Resync the UMLs step from the
        Workspace.
      </p>
    );
  }
  const current = diagrams[Math.min(active, diagrams.length - 1)];
  return (
    <div className="stack">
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
      <div className="panel" style={{ margin: 0 }}>
        <div className="panel-head">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>{current.label}</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>
              {current.notes}
            </p>
          </div>
        </div>
        <div className="panel-body">
          <MermaidDiagram key={current.kind} source={current.source} label={current.label} />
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
    </div>
  );
}
