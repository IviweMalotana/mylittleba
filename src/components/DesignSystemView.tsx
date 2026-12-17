import type { DesignSystemTokens } from "@/lib/design-system";

const SECTIONS = [
  ["logo", "Logo"],
  ["color", "Color"],
  ["typography", "Typography"],
  ["components", "Components"],
  ["spacing", "Spacing & radius"],
  ["voice", "Voice"],
  ["usage", "Usage"],
] as const;

function contrastText(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.5 ? "#111111" : "#FFFFFF";
}

export function DesignSystemView({ ds }: { ds: DesignSystemTokens }) {
  const primaryText = contrastText(ds.primary);
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(180px, 220px) minmax(0, 1fr)",
        gap: 28,
        alignItems: "start",
      }}
    >
      <aside
        style={{
          position: "sticky",
          top: 84,
          border: "1px solid #e5e2d9",
          borderRadius: 12,
          padding: 18,
          background: "#fff",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            color: ds.primary,
            fontWeight: 650,
            fontSize: 15,
            letterSpacing: "-0.03em",
            marginBottom: 8,
          }}
        >
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: 7,
              background: ds.primary,
              color: primaryText,
              display: "grid",
              placeItems: "center",
              fontSize: 11,
            }}
          >
            {ds.brandName.slice(0, 1).toUpperCase()}
          </span>
          {ds.brandName}
        </div>
        {SECTIONS.map(([id, label]) => (
          <a
            key={id}
            href={`#ds-${id}`}
            className="small"
            style={{ color: "#6f6c64", textDecoration: "none", padding: "4px 0" }}
          >
            {label}
          </a>
        ))}
        <div
          style={{
            borderTop: "1px solid #e5e2d9",
            marginTop: 10,
            paddingTop: 12,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <a
            href="/api/workspace/design-system?download=1"
            className="btn secondary small"
            style={{ textAlign: "center" }}
          >
            Download HTML
          </a>
          <a
            href="/api/workspace/design-system"
            target="_blank"
            rel="noreferrer"
            className="btn secondary small"
            style={{ textAlign: "center" }}
          >
            Open standalone ↗
          </a>
          <span className="muted small">
            Generated from {ds.source}
          </span>
        </div>
      </aside>

      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
        <section className="panel" id="ds-logo" style={{ margin: 0 }}>
          <div className="panel-body stack" style={{ gap: 16 }}>
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Design guidelines</p>
              <h2 style={{ margin: "8px 0 6px", fontSize: 34, fontWeight: 500, letterSpacing: "-0.05em" }}>
                {ds.brandName} design system
              </h2>
              <p className="muted small" style={{ margin: 0 }}>{ds.tagline}</p>
            </div>
            <div
              style={{
                borderRadius: 18,
                background: ds.primary,
                color: primaryText,
                padding: "34px 30px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                flexWrap: "wrap",
                gap: 18,
              }}
            >
              <div style={{ fontSize: 42, fontWeight: 550, letterSpacing: "-0.06em", lineHeight: 0.95 }}>
                {ds.brandName}
              </div>
              <p style={{ margin: 0, maxWidth: 280, fontSize: 12.5, opacity: 0.82 }}>
                Logos use the brand primary with clear space on every side. Keep one
                lockup and one mark.
              </p>
            </div>
            <div>
              <h3 className="small muted" style={{ textTransform: "uppercase", letterSpacing: ".1em", margin: "0 0 8px" }}>
                Primary lockup
              </h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                {[
                  { bg: "#f6f4ef", color: ds.primary, label: "On light" },
                  { bg: "#151514", color: "#ffffff", label: "On dark" },
                  { bg: ds.primary, color: primaryText, label: "On primary" },
                ].map((item) => (
                  <div
                    key={item.label}
                    style={{
                      background: item.bg,
                      border: "1px solid #e5e2d9",
                      borderRadius: 10,
                      padding: "22px 14px",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span style={{ color: item.color, fontWeight: 650, fontSize: 20, letterSpacing: "-0.04em" }}>
                      {ds.brandName}
                    </span>
                    <span className="small" style={{ color: item.color, opacity: 0.6 }}>{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="panel" id="ds-color" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Foundations</p>
              <h2 style={{ margin: "4px 0 0" }}>Color</h2>
            </div>
            <span className="badge">{ds.colors.length}</span>
          </div>
          <div className="panel-body">
            <p className="muted small" style={{ marginTop: 0 }}>
              Palette extracted from the repository styles. Use semantic roles, not raw
              hex values, when adding new UI.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))", gap: 12 }}>
              {ds.colors.map((color) => (
                <div key={`${color.name}-${color.value}`} style={{ border: "1px solid #e5e2d9", borderRadius: 10, overflow: "hidden", background: "#fff" }}>
                  <div
                    style={{
                      background: color.value,
                      color: color.textOn,
                      minHeight: 86,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ fontSize: 9.5, textTransform: "uppercase", letterSpacing: ".12em", opacity: 0.75 }}>
                      {color.role}
                    </span>
                    <strong style={{ fontSize: 14.5, fontWeight: 550 }}>{color.name}</strong>
                  </div>
                  <div style={{ padding: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                      <code className="small">{color.value}</code>
                      <span className="badge">{color.role}</span>
                    </div>
                    <p className="small muted" style={{ margin: "5px 0 0" }}>{color.usage}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="panel" id="ds-typography" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Foundations</p>
              <h2 style={{ margin: "4px 0 0" }}>Typography</h2>
            </div>
          </div>
          <div className="panel-body">
            <p className="muted small" style={{ marginTop: 0 }}>
              Primary families: <strong>{ds.fonts.join(" · ")}</strong>. Sizes follow a
              restrained scale for clear hierarchy.
            </p>
            <div>
              {ds.typeScale.map((size) => (
                <div
                  key={size}
                  style={{
                    display: "flex",
                    gap: 18,
                    alignItems: "baseline",
                    padding: "10px 0",
                    borderBottom: "1px solid #efede7",
                  }}
                >
                  <span className="small muted mono" style={{ width: 42, flex: "0 0 auto" }}>{size}px</span>
                  <span
                    style={{
                      fontSize: Math.min(size, 36),
                      lineHeight: 1.15,
                      letterSpacing: "-0.02em",
                      fontWeight: size >= 24 ? 500 : 400,
                    }}
                  >
                    The quick brown fox — {ds.brandName}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="panel" id="ds-components" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Library</p>
              <h2 style={{ margin: "4px 0 0" }}>Components</h2>
            </div>
            <span className="badge">{ds.components.length}</span>
          </div>
          <div className="panel-body">
            <p className="muted small" style={{ marginTop: 0 }}>
              Reusable building blocks detected in the codebase. New screens should
              compose these rather than introducing parallel patterns.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {ds.components.map((component) => (
                <span
                  key={component}
                  style={{
                    padding: "7px 12px",
                    border: "1px solid #e5e2d9",
                    borderRadius: 999,
                    background: "#f7f5f0",
                    fontSize: 12.5,
                  }}
                >
                  {component}
                </span>
              ))}
            </div>
          </div>
        </section>

        <section className="panel" id="ds-spacing" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Foundations</p>
              <h2 style={{ margin: "4px 0 0" }}>Spacing &amp; radius</h2>
            </div>
            <span className="badge">radius {ds.radius}</span>
          </div>
          <div className="panel-body">
            <p className="muted small" style={{ marginTop: 0 }}>
              Default corner radius: <code>{ds.radius}</code>. Use the spacing scale for
              padding, gaps and layout rhythm.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {ds.spacing.map((value) => (
                <div key={value} style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <code className="small muted" style={{ width: 42 }}>{value}px</code>
                  <div
                    style={{
                      height: 10,
                      width: Math.min(320, value * 4),
                      borderRadius: 999,
                      background: ds.primary,
                      opacity: 0.85,
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="panel" id="ds-voice" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Content</p>
              <h2 style={{ margin: "4px 0 0" }}>Voice &amp; tone</h2>
            </div>
          </div>
          <div className="panel-body">
            <ul style={{ margin: 0, paddingLeft: 18, color: "#555" }}>
              {ds.voice.map((line) => (
                <li key={line} style={{ marginBottom: 6 }}>{line}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="panel" id="ds-usage" style={{ margin: 0 }}>
          <div className="panel-head">
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>Guardrails</p>
              <h2 style={{ margin: "4px 0 0" }}>Incorrect usage</h2>
            </div>
          </div>
          <div className="panel-body">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
              {[
                ["Don't alter the logo", "Never rotate, outline, stretch or add effects to the mark or wordmark."],
                ["Don't invent colors", "Use the palette tokens above; don't introduce one-off hex values for new UI."],
                ["Don't mix type styles", "Stay within the families and sizes shown in Typography."],
              ].map(([title, body]) => (
                <div key={title} style={{ border: "1px solid #f0d3cb", background: "#fff7f5", borderRadius: 10, padding: 12 }}>
                  <strong style={{ display: "block", fontSize: 12.5, marginBottom: 4 }}>{title}</strong>
                  <p className="small muted" style={{ margin: 0 }}>{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
