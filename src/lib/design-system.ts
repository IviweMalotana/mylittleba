export interface DesignSystemColor {
  name: string;
  value: string;
  role: string;
  usage: string;
  textOn: string;
}

import type { LiveDesignObservations } from "./design-capture";

export interface DesignSystemTokens {
  brandName: string;
  tagline: string;
  source: string;
  primary: string;
  colors: DesignSystemColor[];
  fonts: string[];
  typeScale: number[];
  radius: string;
  spacing: number[];
  components: string[];
  voice: string[];
}

function friendlyColor(value: string, roles: Record<string, number>): {
  name: string;
  role: string;
  usage: string;
  priority: number;
} {
  const ranked = Object.entries(roles).sort((a, b) => b[1] - a[1]);
  const top = ranked.map(([role]) => role).join(" ");
  if (/Canvas/i.test(top)) {
    return { name: "Canvas", role: "Surface", usage: "Page background behind every screen.", priority: 10 };
  }
  if (/Button selected bg|Nav selected bg/i.test(top)) {
    return { name: "Selected / primary action", role: "Primary", usage: "Selected controls and primary buttons.", priority: 12 };
  }
  if (/Button unselected bg/i.test(top)) {
    return { name: "Button — unselected", role: "Secondary", usage: "Unselected and secondary buttons.", priority: 11 };
  }
  if (/Button selected text|Nav selected text/i.test(top)) {
    return { name: "On selected", role: "Text", usage: "Text and icons on selected controls.", priority: 9 };
  }
  if (/Button unselected text/i.test(top)) {
    return { name: "Button text — unselected", role: "Text", usage: "Label colour on unselected buttons.", priority: 8 };
  }
  if (/Link text/i.test(top)) {
    return { name: "Link", role: "Accent", usage: "Links and interactive text.", priority: 8 };
  }
  if (/Heading text/i.test(top)) {
    return { name: "Heading", role: "Text", usage: "Headings and primary copy.", priority: 9 };
  }
  if (/Surface|Input background/i.test(top)) {
    return { name: "Surface", role: "Surface", usage: "Cards, panels and input surfaces.", priority: 9 };
  }
  if (/Border|Input border/i.test(top)) {
    return { name: "Border", role: "Border", usage: "Dividers, outlines and card borders.", priority: 7 };
  }
  if (/Badge background/i.test(top)) {
    return { name: "Chip / badge surface", role: "Surface", usage: "Badges, chips and status pills.", priority: 6 };
  }
  if (/Danger/i.test(top)) {
    return { name: "Danger", role: "Danger", usage: "Errors and destructive actions.", priority: 8 };
  }
  if (/Success/i.test(top)) {
    return { name: "Success", role: "Success", usage: "Completed and positive states.", priority: 8 };
  }
  if (/Warning/i.test(top)) {
    return { name: "Warning", role: "Warning", usage: "Pending and caution states.", priority: 8 };
  }
  if (/Text/i.test(top)) {
    return { name: "Text", role: "Text", usage: "Body copy and labels.", priority: 6 };
  }
  return { name: "Accent", role: "Accent", usage: "Supporting accent.", priority: 3 };
}

function normalizeHex(raw: string): string | null {
  let hex = raw.replace("#", "").toUpperCase();
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  if (hex.length === 8) hex = hex.slice(0, 6);
  if (hex.length !== 6) return null;
  if (!/^[0-9A-F]{6}$/.test(hex)) return null;
  return `#${hex}`;
}

function rgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastText(hex: string): string {
  return luminance(hex) > 0.5 ? "#111111" : "#FFFFFF";
}

function saturation(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function prettyTokenName(name: string): string {
  return name
    .replace(/^--/, "")
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function roleFor(name: string, value: string, primary: string): string {
  const key = name.toLowerCase();
  if (value === primary) return "Primary";
  if (/primary|brand|accent|action/.test(key)) return "Primary";
  if (/danger|error|destructive|red/.test(key)) return "Danger";
  if (/success|ok|positive|green/.test(key)) return "Success";
  if (/warn|pending|amber|orange/.test(key)) return "Warning";
  if (/ink|text|foreground/.test(key)) return "Text";
  if (/(bg|background|surface|paper|canvas)/.test(key)) return "Surface";
  if (/border|line|stroke|divider/.test(key)) return "Border";
  if (/muted|secondary|subtle/.test(key)) return "Muted";
  return saturation(value) < 0.15 ? "Neutral" : "Accent";
}

function usageFor(role: string): string {
  switch (role) {
    case "Primary":
      return "Primary buttons, links and active states.";
    case "Danger":
      return "Errors, destructive actions and alerts.";
    case "Success":
      return "Confirmations, completed states and positive feedback.";
    case "Warning":
      return "Pending work, caution and time-sensitive notices.";
    case "Text":
      return "Body copy, headings and icons.";
    case "Surface":
      return "Page backgrounds, cards and panels.";
    case "Border":
      return "Dividers, input outlines and card borders.";
    case "Muted":
      return "Secondary text, hints and metadata.";
    case "Accent":
      return "Highlights, charts and supporting accents.";
    default:
      return "Neutral surfaces and supporting elements.";
  }
}

export function buildDesignSystem(args: {
  brandName: string;
  description?: string;
  css: string[];
  components: string[];
  source: string;
  live?: LiveDesignObservations | null;
}): DesignSystemTokens {
  const css = args.css.join("\n");
  const brandName = args.brandName || "App";

  // Named tokens from CSS custom properties first.
  const named = new Map<string, string>();
  for (const match of css.matchAll(/--([a-zA-Z0-9_-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g)) {
    const hex = normalizeHex(match[2]);
    if (hex && !named.has(match[1])) named.set(match[1], hex);
  }

  // Frequency fallback for stylesheets without variables.
  const counts = new Map<string, number>();
  for (const match of css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    const hex = normalizeHex(match[0]);
    if (!hex) continue;
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }

  const colors: DesignSystemColor[] = [];
  const used = new Set<string>();
  let primaryCandidate = "#151514";

  const live = args.live && args.live.palette.length > 0 ? args.live : null;
  if (live) {
    // Prefer colours actually rendered on the live screens. This avoids
    // listing stale CSS tokens, unused themes or colours no screen shows.
    const ranked = live.palette
      .map((item) => {
        const friendly = friendlyColor(item.value, item.roles);
        return { ...item, ...friendly, total: item.count + friendly.priority * 2 };
      })
      .sort((a, b) => b.total - a.total);
    const chosen: typeof ranked = [];
    const ensure = (selector: (item: (typeof ranked)[number]) => boolean) => {
      const found = ranked.find((item) => selector(item) && !chosen.includes(item));
      if (found) chosen.push(found);
    };
    // Always include the key semantic UI shades first.
    ensure((item) => /Selected \/ primary/.test(item.name));
    ensure((item) => /unselected/.test(item.name) && /Button/.test(item.name));
    ensure((item) => /Canvas/.test(item.name));
    ensure((item) => /^Surface$/.test(item.name));
    ensure((item) => /Heading|^Text$|On selected/.test(item.name));
    ensure((item) => /Link/.test(item.name));
    ensure((item) => /Border/.test(item.name));
    ensure((item) => /Danger|Success|Warning/.test(item.name));
    for (const item of ranked) {
      if (chosen.length >= 10) break;
      if (!chosen.includes(item)) chosen.push(item);
    }
    const primaryItem =
      chosen.find((item) => /Selected \/ primary/.test(item.name) && saturation(item.value) > 0.08) ??
      chosen.find((item) => /Selected \/ primary/.test(item.name)) ??
      chosen.find((item) => saturation(item.value) > 0.25 && luminance(item.value) < 0.8) ??
      chosen[0];
    primaryCandidate = primaryItem?.value ?? primaryCandidate;
    for (const item of chosen.slice(0, 10)) {
      const value = item.value.toUpperCase();
      if (used.has(value)) continue;
      used.add(value);
      colors.push({
        name: item.name,
        value,
        role: item.role,
        usage: item.usage,
        textOn: contrastText(value),
      });
    }
  }

  if (colors.length === 0) {
    primaryCandidate =
      [...named.entries()].find(([name, value]) =>
        /primary|brand|accent|action/i.test(name) && saturation(value) > 0.15
      )?.[1] ??
      [...counts.entries()]
        .filter(([value]) => saturation(value) > 0.2 && luminance(value) < 0.85)
        .sort((a, b) => b[1] - a[1])[0]?.[0] ??
      "#151514";
    const pushColor = (name: string, value: string) => {
      if (used.has(value.toUpperCase())) return;
      used.add(value.toUpperCase());
      const role = roleFor(name, value, primaryCandidate);
      colors.push({
        name: prettyTokenName(name) || `Color ${colors.length + 1}`,
        value: value.toUpperCase(),
        role,
        usage: usageFor(role),
        textOn: contrastText(value),
      });
    };
    for (const [name, value] of named) {
      if (colors.length >= 10) break;
      if (/radius|shadow|font|size|space|duration|z-|width|height|max-|min-|breakpoint/i.test(name)) continue;
      pushColor(name, value);
    }
    for (const [value] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
      if (colors.length >= 10) break;
      pushColor(`token${colors.length + 1}`, value);
    }
    if (colors.length === 0) {
      pushColor("ink", "#151514");
      pushColor("surface", "#F7F5F0");
      pushColor("muted", "#6F6C64");
      pushColor("primary", "#151514");
    }
  }

  const fonts =
    live && live.fonts.length > 0
      ? live.fonts
      : [
          ...new Set(
            [...css.matchAll(/font-family\s*:\s*([^;}\n]+)/gi)]
              .map((m) =>
                m[1]
                  .replace(/!important/gi, "")
                  .replace(/["']/g, "")
                  .split(",")[0]
                  .trim()
              )
              .filter((f) => f && f.length < 50)
          ),
        ].slice(0, 5);
  if (fonts.length === 0) fonts.push("ui-sans-serif, system-ui, sans-serif");

  const actualSizes = [
    ...new Set(
      [...css.matchAll(/font-size\s*:\s*([0-9.]+)px/gi)]
        .map((m) => Math.round(Number(m[1])))
        .filter((n) => n >= 10 && n <= 72)
    ),
  ].sort((a, b) => a - b);
  const typeScale =
    live && live.typeScale.length >= 3
      ? live.typeScale.slice(0, 8)
      : actualSizes.length >= 3
        ? actualSizes.slice(0, 8)
        : [12, 14, 16, 20, 24, 32, 44];

  const radiusMatch = [...css.matchAll(/border-radius\s*:\s*([0-9.]+(?:px|rem))/gi)]
    .map((m) => m[1])
    .find(Boolean);
  const radius = live?.radius || radiusMatch || "8px";

  const spacing = [4, 8, 12, 16, 24, 32, 48, 64];

  const components = [...new Set(args.components.filter(Boolean))].slice(0, 24);
  if (components.length === 0) {
    components.push("Button", "Input", "Card", "Table", "Badge", "Navigation");
  }

  const voice = [
    args.description?.trim() || `${brandName} keeps interface copy clear, calm and specific.`,
    "Lead with the user's goal — say what they can do, then what happens next.",
    "Use plain verbs, short sentences and sentence case for headings and buttons.",
    "Errors explain what went wrong and how to fix it; confirmations state the outcome.",
  ];

  return {
    brandName,
    tagline: args.description?.trim() || `${brandName} design system`,
    source: args.source,
    primary: primaryCandidate.toUpperCase(),
    colors: colors.slice(0, 14),
    fonts,
    typeScale,
    radius,
    spacing,
    components,
    voice,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Standalone, downloadable design-guidelines document. */
export function renderDesignSystemHtml(ds: DesignSystemTokens): string {
  const nav = [
    ["logo", "Logo"],
    ["color", "Color"],
    ["typography", "Typography"],
    ["components", "Components"],
    ["spacing", "Spacing & radius"],
    ["voice", "Voice"],
    ["usage", "Usage"],
  ];
  const colorCards = ds.colors
    .map(
      (color) => `
      <div class="swatch">
        <div class="swatch-chip" style="background:${escapeHtml(color.value)};color:${escapeHtml(color.textOn)}">
          <span>${escapeHtml(color.role)}</span>
          <strong>${escapeHtml(color.name)}</strong>
        </div>
        <div class="swatch-meta">
          <div><code>${escapeHtml(color.value)}</code> <span class="pill">${escapeHtml(color.role)}</span></div>
          <p>${escapeHtml(color.usage)}</p>
        </div>
      </div>`
    )
    .join("");

  const typeRows = ds.typeScale
    .map(
      (size) => `
      <div class="type-row">
        <span class="type-meta">${size}px</span>
        <div style="font-size:${size}px;line-height:1.15;letter-spacing:-0.02em;font-weight:${size >= 28 ? 500 : 400}">
          The quick brown fox — ${escapeHtml(ds.brandName)}
        </div>
      </div>`
    )
    .join("");

  const componentPills = ds.components
    .map((component) => `<span class="component-pill">${escapeHtml(component)}</span>`)
    .join("");

  const spacingRows = ds.spacing
    .map(
      (value) => `
      <div class="space-row">
        <code>${value}px</code>
        <div class="space-bar" style="width:${Math.min(320, value * 4)}px"></div>
      </div>`
    )
    .join("");

  const voiceRows = ds.voice.map((line) => `<li>${escapeHtml(line)}</li>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(ds.brandName)} — Design system</title>
<style>
  :root { --brand: ${escapeHtml(ds.primary)}; --ink: #151514; --paper: #f6f4ef; --muted: #6f6c64; --line: #e5e2d9; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; color: var(--ink); background: #fff; }
  .layout { display: flex; min-height: 100vh; }
  aside { width: 240px; flex: 0 0 240px; border-right: 1px solid var(--line); padding: 28px 20px; position: sticky; top: 0; height: 100vh; overflow-y: auto; background: #fff; }
  .brand-mark { display: flex; align-items: center; gap: 10px; margin-bottom: 26px; color: var(--brand); font-weight: 650; font-size: 18px; letter-spacing: -.03em; }
  .brand-dot { width: 28px; height: 28px; border-radius: 8px; background: var(--brand); color: #fff; display: grid; place-items: center; font-size: 13px; }
  aside nav a { display: block; padding: 7px 9px; margin: 2px 0; color: var(--muted); text-decoration: none; border-radius: 6px; font-size: 13.5px; }
  aside nav a:hover { color: var(--ink); background: var(--paper); }
  .aside-foot { margin-top: 26px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); }
  .aside-foot button { width: 100%; margin-top: 10px; padding: 8px 10px; border-radius: 999px; border: 1px solid var(--ink); background: var(--ink); color: #fff; font: inherit; font-size: 12px; cursor: pointer; }
  main { flex: 1; min-width: 0; padding: 48px clamp(24px, 6vw, 72px) 90px; max-width: 1080px; }
  .eyebrow { margin: 0; text-transform: uppercase; letter-spacing: .14em; font-size: 11px; color: var(--muted); }
  h1 { font-size: clamp(34px, 5vw, 54px); font-weight: 500; letter-spacing: -.05em; line-height: 1; margin: 12px 0 14px; }
  h2 { font-size: 26px; font-weight: 500; letter-spacing: -.035em; margin: 0 0 8px; }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .12em; color: var(--muted); margin: 24px 0 10px; }
  section { padding: 38px 0; border-top: 1px solid var(--line); scroll-margin-top: 24px; }
  section:first-of-type { border-top: 0; padding-top: 0; }
  .lede { color: var(--muted); max-width: 620px; font-size: 15px; margin: 0; }
  .hero-card { margin-top: 26px; border-radius: 18px; background: var(--brand); color: #fff; padding: 44px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 24px; align-items: flex-end; }
  .hero-card .mark { font-size: clamp(36px, 6vw, 68px); font-weight: 550; letter-spacing: -.06em; line-height: .95; }
  .hero-card p { margin: 0; max-width: 300px; opacity: .84; font-size: 13.5px; }
  .logo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; }
  .logo-card { border: 1px solid var(--line); border-radius: 12px; padding: 26px; display: grid; place-items: center; min-height: 130px; background: var(--paper); }
  .logo-card.dark { background: var(--ink); color: #fff; }
  .logo-card .wordmark { font-weight: 650; font-size: 22px; letter-spacing: -.04em; }
  .swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
  .swatch { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: #fff; }
  .swatch-chip { min-height: 112px; padding: 16px; display: flex; flex-direction: column; justify-content: space-between; }
  .swatch-chip span { font-size: 10px; text-transform: uppercase; letter-spacing: .12em; opacity: .75; }
  .swatch-chip strong { font-size: 16px; font-weight: 550; }
  .swatch-meta { padding: 12px 14px; }
  .swatch-meta code { font-weight: 600; letter-spacing: .01em; }
  .swatch-meta p { margin: 6px 0 0; color: var(--muted); font-size: 12.5px; }
  .pill { display: inline-block; padding: 1px 7px; border: 1px solid var(--line); border-radius: 999px; font-size: 10.5px; color: var(--muted); }
  .type-row { display: flex; gap: 22px; align-items: baseline; padding: 14px 0; border-bottom: 1px solid var(--line); }
  .type-meta { width: 52px; flex: 0 0 auto; font-size: 11.5px; color: var(--muted); font-family: ui-monospace, monospace; }
  .components { display: flex; flex-wrap: wrap; gap: 8px; }
  .component-pill { padding: 8px 13px; border: 1px solid var(--line); border-radius: 999px; background: var(--paper); font-size: 13px; }
  .space-row { display: flex; align-items: center; gap: 16px; margin: 8px 0; }
  .space-row code { width: 48px; font-size: 12px; color: var(--muted); }
  .space-bar { height: 10px; border-radius: 999px; background: var(--brand); opacity: .85; }
  .do-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
  .do-card { border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .do-card.fail { background: #fff7f5; border-color: #f0d3cb; }
  .do-card strong { display: block; margin-bottom: 6px; font-size: 13px; }
  .do-card p { margin: 0; color: var(--muted); font-size: 12.5px; }
  ul { padding-left: 18px; color: var(--muted); }
  @media (max-width: 760px) { .layout { display: block; } aside { position: static; width: auto; height: auto; border-right: 0; border-bottom: 1px solid var(--line); } aside nav { display: flex; flex-wrap: wrap; gap: 4px; } }
  @media print { aside { display: none; } main { padding: 0; } }
</style>
</head>
<body>
<div class="layout">
  <aside>
    <div class="brand-mark"><span class="brand-dot">${escapeHtml(ds.brandName.slice(0, 1).toUpperCase())}</span>${escapeHtml(ds.brandName)}</div>
    <nav>${nav.map(([id, label]) => `<a href="#${id}">${label}</a>`).join("")}</nav>
    <div class="aside-foot">
      Generated from ${escapeHtml(ds.source)}<br/>
      ${ds.colors.length} colors · ${ds.components.length} components
      <button type="button" onclick="window.print()">Print / Save PDF</button>
    </div>
  </aside>
  <main>
    <section id="logo">
      <p class="eyebrow">Design guidelines</p>
      <h1>${escapeHtml(ds.brandName)} design system</h1>
      <p class="lede">${escapeHtml(ds.tagline)}</p>
      <div class="hero-card">
        <div class="mark">${escapeHtml(ds.brandName)}</div>
        <p>Logos use the brand primary with clear space on every side. Keep one lockup and one mark.</p>
      </div>
      <h3>Primary lockup</h3>
      <div class="logo-grid">
        <div class="logo-card"><span class="wordmark" style="color:var(--brand)">${escapeHtml(ds.brandName)}</span></div>
        <div class="logo-card dark"><span class="wordmark">${escapeHtml(ds.brandName)}</span></div>
        <div class="logo-card" style="background:var(--brand)"><span class="wordmark" style="color:${escapeHtml(contrastText(ds.primary))}">${escapeHtml(ds.brandName)}</span></div>
      </div>
      <h3>Clearspace & minimum size</h3>
      <p class="lede">Keep at least the height of the mark clear around the logo. Do not distort, rotate, outline or re-colour it.</p>
    </section>

    <section id="color">
      <p class="eyebrow">Foundations</p>
      <h2>Color</h2>
      <p class="lede">Palette extracted from the repository styles. Use semantic roles, not raw hex values, when adding new UI.</p>
      <div class="swatches" style="margin-top:22px">${colorCards}</div>
    </section>

    <section id="typography">
      <p class="eyebrow">Foundations</p>
      <h2>Typography</h2>
      <p class="lede">Primary families: ${escapeHtml(ds.fonts.join(" · "))}. Sizes follow a restrained scale for clear hierarchy.</p>
      <div style="margin-top:20px">${typeRows}</div>
    </section>

    <section id="components">
      <p class="eyebrow">Library</p>
      <h2>Components</h2>
      <p class="lede">Reusable building blocks detected in the codebase. New screens should compose these rather than introducing parallel patterns.</p>
      <div class="components" style="margin-top:20px">${componentPills}</div>
    </section>

    <section id="spacing">
      <p class="eyebrow">Foundations</p>
      <h2>Spacing &amp; radius</h2>
      <p class="lede">Default corner radius: <code>${escapeHtml(ds.radius)}</code>. Use the spacing scale for padding, gaps and layout rhythm.</p>
      <div style="margin-top:20px">${spacingRows}</div>
    </section>

    <section id="voice">
      <p class="eyebrow">Content</p>
      <h2>Voice &amp; tone</h2>
      <ul>${voiceRows}</ul>
    </section>

    <section id="usage">
      <p class="eyebrow">Guardrails</p>
      <h2>Incorrect usage</h2>
      <div class="do-grid" style="margin-top:20px">
        <div class="do-card fail"><strong>Don't alter the logo</strong><p>Never rotate, outline, stretch or add effects to the mark or wordmark.</p></div>
        <div class="do-card fail"><strong>Don't invent colors</strong><p>Use the palette tokens above; don't introduce one-off hex values for new UI.</p></div>
        <div class="do-card fail"><strong>Don't mix type styles</strong><p>Stay within the families and sizes shown in Typography.</p></div>
      </div>
    </section>
  </main>
</div>
</body>
</html>`;
}
