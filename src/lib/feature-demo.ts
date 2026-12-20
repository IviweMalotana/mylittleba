/**
 * Feature-request demo builder.
 *
 * A request demo is not the real code and never touches the repository. It is a
 * versioned, self-contained HTML snapshot that starts from the baseline app
 * design captured by Sync design and applies this request's intended changes:
 * changed screens (with the real baseline screen behind a toggle), new screens
 * rendered with the baseline design tokens, demo accounts, stories and notes.
 *
 * The HTML is untrusted from the browser's point of view: it runs only in a
 * sandboxed iframe with a deny-all CSP (meta + response header) and contains
 * no network calls.
 */

export interface DemoDesignSystem {
  brandName?: string;
  tagline?: string;
  primary?: string;
  colors?: Array<{ name?: string; value?: string; role?: string; usage?: string }>;
  fonts?: string[];
  radius?: string;
  components?: string[];
}

export interface DemoBaselineScreen {
  id?: string;
  name: string;
  route: string;
  state: string;
  kind: string;
  role?: string;
  description?: string;
  screenshot?: string;
}

export interface DemoProposedScreen {
  name: string;
  route: string;
  change: "changed" | "new";
  purpose: string;
  changes: string[];
  states: string[];
  baselineId?: string;
}

export interface FeatureDemoInput {
  requestTitle: string;
  requestDescription: string;
  version: number;
  baseSha: string;
  previewUrl: string;
  designSystem: DemoDesignSystem | null;
  baselineScreens: DemoBaselineScreen[];
  proposedScreens: DemoProposedScreen[];
  notes: string[];
  demoRoles: Array<{ role: string; email: string; password: string }>;
  stories: Array<{ key: string; title: string; asA?: string; iWant?: string; soThat?: string }>;
  proposedShots?: Record<string, string>;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function pickPrimary(ds: DemoDesignSystem | null): string {
  if (ds?.primary && /^#[0-9a-fA-F]{3,8}$/.test(ds.primary)) return ds.primary;
  const color = ds?.colors?.find(
    (c) => /primary/i.test(c.role ?? "") && /^#[0-9a-fA-F]{3,8}$/.test(c.value ?? "")
  );
  return color?.value ?? "#111111";
}

function pickFont(ds: DemoDesignSystem | null): string {
  const font = ds?.fonts?.find((f) => f && !/serif/i.test(f)) ?? ds?.fonts?.[0];
  return font ? font.replace(/[;"'<>\\]/g, "").slice(0, 80) : "system-ui, -apple-system, Segoe UI, sans-serif";
}

function pickRadius(ds: DemoDesignSystem | null): string {
  const value = ds?.radius ?? "";
  const match = value.match(/\d+(?:\.\d+)?(?:px|rem|em|%)/);
  return match ? match[0] : "10px";
}

function pickSurface(ds: DemoDesignSystem | null): string {
  const canvas = ds?.colors?.find(
    (c) => /canvas|page|background/i.test(`${c.name ?? ""} ${c.role ?? ""}`) &&
      /^#[0-9a-fA-F]{3,8}$/.test(c.value ?? "")
  );
  return canvas?.value ?? "#f7f7f5";
}

function pickInk(ds: DemoDesignSystem | null): string {
  const text = ds?.colors?.find(
    (c) => /text|ink/i.test(`${c.name ?? ""} ${c.role ?? ""}`) &&
      /^#[0-9a-fA-F]{3,8}$/.test(c.value ?? "") && !/^#fff/i.test(c.value ?? "")
  );
  return text?.value ?? "#161616";
}

/**
 * Cap embedded baseline screenshots so a demo stays a practical size. Page
 * screens are preferred because they show the whole real screen.
 */
export function selectDemoBaselineScreens(states: DemoBaselineScreen[]): {
  screens: DemoBaselineScreen[];
  omitted: number;
} {
  const withShot = states.filter(
    (s) => typeof s.screenshot === "string" && s.screenshot.startsWith("data:image/")
  );
  const ranked = [...withShot].sort((a, b) => {
    const score = (s: DemoBaselineScreen) =>
      (s.kind === "page" ? 0 : s.kind === "role" ? 1 : s.kind === "dialog" ? 2 : 3) +
      (s.screenshot && s.screenshot.length > 900_000 ? 4 : 0);
    return score(a) - score(b);
  });
  const selected: DemoBaselineScreen[] = [];
  let bytes = 0;
  const BUDGET = 1_400_000;
  for (const screen of ranked) {
    const size = screen.screenshot?.length ?? 0;
    if (selected.length >= 14) break;
    if (bytes + size > BUDGET && selected.length >= 1) continue;
    selected.push(screen);
    bytes += size;
  }
  return { screens: selected, omitted: withShot.length - selected.length };
}

export function buildFeatureDemoHtml(input: FeatureDemoInput): string {
  const ds = input.designSystem;
  const primary = pickPrimary(ds);
  const surface = pickSurface(ds);
  const ink = pickInk(ds);
  const font = pickFont(ds);
  const radius = pickRadius(ds);
  const brand = ds?.brandName || "App";
  const { screens: baselineScreens, omitted } = selectDemoBaselineScreens(input.baselineScreens);

  const screens = [
    ...input.proposedScreens.map((screen) => ({
      id: `${screen.change}-${screen.route || screen.name}`,
      name: screen.name,
      route: screen.route,
      kind: "proposed" as const,
      change: screen.change,
      purpose: screen.purpose,
      changes: screen.changes,
      states: screen.states,
      baselineId: screen.baselineId ?? "",
      screenshot: "",
    })),
    ...baselineScreens.map((screen) => ({
      id: `baseline-${screen.id || screen.route || screen.name}-${screen.state}`,
      name: screen.name,
      route: screen.route,
      kind: "baseline" as const,
      change: "baseline" as const,
      purpose: screen.description || `${screen.kind === "page" ? "Screen" : screen.kind}: ${screen.state}`,
      changes: [] as string[],
      states: [screen.state],
      baselineId: screen.id ?? "",
      screenshot: screen.screenshot ?? "",
    })),
  ];
  const proposedByBaseline = new Map<string, string>();
  for (const proposed of input.proposedScreens) {
    if (proposed.baselineId) proposedByBaseline.set(proposed.baselineId, proposed.name);
  }

  const data = {
    title: input.requestTitle,
    description: input.requestDescription,
    version: input.version,
    baseSha: input.baseSha,
    previewUrl: input.previewUrl,
    brand,
    primary,
    surface,
    ink,
    font,
    radius,
    screens,
    proposedByBaseline: Object.fromEntries(proposedByBaseline),
    notes: input.notes,
    demoRoles: input.demoRoles,
    stories: input.stories,
    proposedShots: input.proposedShots ?? {},
    omitted,
    designSystem: ds
      ? {
          colors: ds.colors ?? [],
          fonts: ds.fonts ?? [],
          components: ds.components ?? [],
        }
      : null,
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'" />
<title>${escapeHtml(input.requestTitle)} — feature demo v${input.version}</title>
<style>
  :root {
    --primary: ${primary};
    --surface: ${surface};
    --ink: ${ink};
    --radius: ${radius};
    --font: ${font};
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; font-family: var(--font); color: var(--ink); background: var(--surface); }
  button { font: inherit; cursor: pointer; }
  .app { display: grid; grid-template-columns: 270px 1fr; height: 100%; min-height: 100vh; }
  body.embed .app { grid-template-columns: 1fr; }
  body.embed aside { display: none; }
  body.embed main { padding: 0; }
  body.embed .frame { border: 0; border-radius: 0; box-shadow: none; }
  body.embed .frame-bar { display: none; }
  aside { border-right: 1px solid rgba(0,0,0,.1); padding: 18px 14px; overflow: auto; background: rgba(255,255,255,.72); }
  .brand { font-weight: 700; font-size: 16px; margin: 0 0 4px; }
  .demo-meta { font-size: 11px; opacity: .65; line-height: 1.45; margin-bottom: 14px; word-break: break-word; }
  .group-label { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; opacity: .55; margin: 16px 0 6px; }
  .screen-btn { display: block; width: 100%; text-align: left; border: 0; background: transparent; color: var(--ink); padding: 8px 10px; border-radius: calc(var(--radius) / 1.4); margin-bottom: 3px; }
  .screen-btn:hover { background: rgba(0,0,0,.05); }
  .screen-btn.active { background: var(--primary); color: #fff; }
  .screen-btn small { display: block; opacity: .65; font-size: 10px; margin-top: 2px; }
  .screen-btn.active small { opacity: .85; }
  .badge { display: inline-block; font-size: 9px; text-transform: uppercase; letter-spacing: .06em; border-radius: 999px; padding: 1px 6px; margin-left: 6px; vertical-align: middle; background: rgba(0,0,0,.08); }
  .screen-btn.active .badge { background: rgba(255,255,255,.22); }
  main { overflow: auto; padding: 22px 26px 60px; }
  .topline { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 14px; flex-wrap: wrap; }
  .topline h1 { font-size: 19px; margin: 0; }
  .topline p { margin: 4px 0 0; font-size: 12px; opacity: .7; }
  .tabs { display: inline-flex; border: 1px solid rgba(0,0,0,.14); border-radius: calc(var(--radius) / 1.3); overflow: hidden; }
  .tabs button { border: 0; background: transparent; padding: 7px 12px; font-size: 12px; color: var(--ink); }
  .tabs button.on { background: var(--primary); color: #fff; }
  .banner { background: #fff8e6; border: 1px solid #ecd9a4; border-radius: var(--radius); padding: 10px 12px; font-size: 12px; margin-bottom: 14px; line-height: 1.45; }
  .frame { border: 1px solid rgba(0,0,0,.12); border-radius: calc(var(--radius) * 1.2); background: #fff; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,.06); }
  .frame-bar { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-bottom: 1px solid rgba(0,0,0,.08); background: rgba(0,0,0,.02); }
  .dot { width: 8px; height: 8px; border-radius: 999px; background: rgba(0,0,0,.18); }
  .frame-url { margin-left: 8px; font-size: 11px; opacity: .65; font-family: ui-monospace, monospace; }
  .shot { display: block; width: 100%; height: auto; background: var(--surface); }
  .proposed { padding: 26px; }
  .proposed-nav { display: flex; align-items: center; justify-content: space-between; padding-bottom: 16px; border-bottom: 1px solid rgba(0,0,0,.08); margin-bottom: 24px; }
  .proposed-nav strong { font-size: 15px; }
  .nav-links { display: flex; gap: 14px; font-size: 12px; opacity: .7; }
  .proposed-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(220px, .65fr); gap: 24px; }
  .proposed h2 { margin: 0 0 6px; font-size: 22px; }
  .proposed .route { font-family: ui-monospace, monospace; font-size: 11px; opacity: .6; }
  .panel { border: 1px solid rgba(0,0,0,.1); border-radius: var(--radius); padding: 16px; background: rgba(0,0,0,.015); }
  .panel h3 { margin: 0 0 10px; font-size: 13px; }
  .change-list { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.55; }
  .change-list li { margin-bottom: 6px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .chip { font-size: 11px; padding: 3px 8px; border-radius: 999px; border: 1px solid rgba(0,0,0,.12); }
  .field { margin-bottom: 12px; }
  .field label { display: block; font-size: 11px; font-weight: 600; margin-bottom: 4px; opacity: .75; }
  .field input { width: 100%; padding: 9px 10px; border-radius: calc(var(--radius) / 1.4); border: 1px solid rgba(0,0,0,.18); font: inherit; font-size: 13px; background: #fff; }
  .btn-primary { display: inline-block; border: 0; background: var(--primary); color: #fff; padding: 9px 14px; border-radius: calc(var(--radius) / 1.4); font-size: 12px; font-weight: 600; }
  .btn-ghost { display: inline-block; border: 1px solid rgba(0,0,0,.16); background: transparent; color: var(--ink); padding: 8px 13px; border-radius: calc(var(--radius) / 1.4); font-size: 12px; }
  .info-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-top: 16px; }
  .info-card { border: 1px solid rgba(0,0,0,.1); border-radius: var(--radius); padding: 14px; background: #fff; font-size: 12px; line-height: 1.5; }
  .info-card h3 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; opacity: .65; }
  .mono { font-family: ui-monospace, monospace; font-size: 11px; }
  .muted { opacity: .65; }
  .roles { margin: 0; padding: 0; list-style: none; }
  .roles li { padding: 5px 0; border-bottom: 1px solid rgba(0,0,0,.06); }
  .missing { padding: 40px; text-align: center; opacity: .6; font-size: 13px; }
  @media (max-width: 860px) { .app { grid-template-columns: 1fr; } aside { border-right: 0; border-bottom: 1px solid rgba(0,0,0,.1); max-height: 240px; } .proposed-grid { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="app">
  <aside>
    <p class="brand" id="brand"></p>
    <div class="demo-meta" id="meta"></div>
    <div id="screen-list"></div>
  </aside>
  <main id="main"></main>
</div>
<script type="application/json" id="demo-data">${safeJson(data)}</script>
<script>
(function () {
  var data;
  try { data = JSON.parse(document.getElementById("demo-data").textContent || "{}"); } catch (e) { data = null; }
  if (!data) return;
  var embed = false;
  try { embed = new URLSearchParams(window.location.search).get("embed") === "1"; } catch (e) { embed = false; }
  if (embed) document.body.classList.add("embed");
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "class") node.className = attrs[k];
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (child) {
      if (child == null) return;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }
  document.getElementById("brand").textContent = data.brand;
  document.getElementById("meta").textContent =
    data.title + " — proposed change v" + data.version +
    (data.baseSha ? " · baseline " + String(data.baseSha).slice(0, 7) : "") +
    " · not deployed code";

  var activeIndex = 0;
  var mode = "proposed";
  var list = document.getElementById("screen-list");
  var main = document.getElementById("main");

  function renderList() {
    list.innerHTML = "";
    var proposed = data.screens.filter(function (s) { return s.kind === "proposed"; });
    var baseline = data.screens.filter(function (s) { return s.kind === "baseline"; });
    if (proposed.length) {
      list.appendChild(el("div", { class: "group-label", text: "Changed in this request" }));
      proposed.forEach(function (s) {
        var i = data.screens.indexOf(s);
        var btn = el("button", { class: "screen-btn" + (i === activeIndex ? " active" : ""), type: "button" }, [
          el("span", { text: s.name }),
          el("span", { class: "badge", text: s.change === "new" ? "New" : "Changed" }),
          el("small", { text: s.route || "flow" })
        ]);
        btn.addEventListener("click", function () { activeIndex = i; mode = "proposed"; render(); });
        list.appendChild(btn);
      });
    }
    if (baseline.length) {
      list.appendChild(el("div", { class: "group-label", text: "Baseline app screens" }));
      baseline.forEach(function (s) {
        var i = data.screens.indexOf(s);
        var btn = el("button", { class: "screen-btn" + (i === activeIndex ? " active" : ""), type: "button" }, [
          el("span", { text: s.name }),
          el("small", { text: s.route || s.states[0] || "screen" })
        ]);
        btn.addEventListener("click", function () { activeIndex = i; mode = "baseline"; render(); });
        list.appendChild(btn);
      });
    }
  }

  function proposedCard(screen, showTabs) {
    var wrap = el("div");
    var hasShot = screen.baselineId && data.screens.some(function (s) { return s.kind === "baseline" && s.baselineId === screen.baselineId && s.screenshot; });
    if (showTabs && hasShot) {
      var tabs = el("div", { class: "tabs" }, [
        el("button", { type: "button", class: mode === "proposed" ? "on" : "", text: "Proposed change" }),
        el("button", { type: "button", class: mode === "current" ? "on" : "", text: "Current screen" })
      ]);
      tabs.children[0].addEventListener("click", function () { mode = "proposed"; render(); });
      tabs.children[1].addEventListener("click", function () { mode = "current"; render(); });
      wrap.appendChild(tabs);
      wrap.appendChild(el("div", { style: "height:12px" }));
    }
    if (mode === "current" && showTabs && hasShot) {
      var base = data.screens.find(function (s) { return s.kind === "baseline" && s.baselineId === screen.baselineId && s.screenshot; });
      wrap.appendChild(screenFrame(base, screen));
      return wrap;
    }
    var frame = el("div", { class: "frame" });
    frame.appendChild(el("div", { class: "frame-bar" }, [
      el("span", { class: "dot" }), el("span", { class: "dot" }), el("span", { class: "dot" }),
      el("span", { class: "frame-url", text: (data.previewUrl || "demo") + (screen.route || "") + " · proposed" })
    ]));
    var proposedShot =
      (data.proposedShots && (data.proposedShots[screen.route || screen.name] || data.proposedShots[screen.name])) || "";
    if (proposedShot) {
      frame.appendChild(el("img", { class: "shot", src: proposedShot, alt: screen.name + " proposed design" }));
      wrap.appendChild(frame);
      return wrap;
    }
    var baselineShot = "";
    if (screen.baselineId && data.screens) {
      var base = data.screens.find(function (s) { return s.kind === "baseline" && s.baselineId === screen.baselineId && s.screenshot; });
      if (base) baselineShot = base.screenshot;
    }
    if (screen.change !== "new" && baselineShot) {
      frame.appendChild(el("img", { class: "shot", src: baselineShot, alt: screen.name + " existing screen" }));
      var retained = el("div", { class: "panel", style: "margin-top:12px" });
      retained.appendChild(el("h3", { text: "Existing screen retained" }));
      retained.appendChild(el("p", { class: "muted", style: "font-size:13px;line-height:1.5;margin:0",
        text: "Only the requested change applies. A live after preview was not captured for this change." }));
      frame.appendChild(retained);
      wrap.appendChild(frame);
      return wrap;
    }
    var body = el("div", { class: "proposed" });
    body.appendChild(el("div", { class: "proposed-nav" }, [
      el("strong", { text: data.brand })
    ]));
    var left = el("div");
    left.appendChild(el("h2", { text: screen.name }));
    left.appendChild(el("div", { class: "route", text: screen.route || "flow" }));
    left.appendChild(el("p", { class: "muted", style: "font-size:13px;line-height:1.5", text: screen.purpose || "" }));
    var mock = el("div", { class: "panel", style: "margin-top:16px" });
    mock.appendChild(el("h3", { text: screen.change === "new" ? "New screen mock" : "After preview unavailable" }));
    mock.appendChild(el("p", { class: "muted", style: "font-size:12px;line-height:1.5;margin:0 0 12px",
      text: "Rendered with the baseline design system (primary " + data.primary + ", radius " + data.radius + ")." }));
    mock.appendChild(el("div", { style: "height:12px;width:38%;background:" + data.primary + ";border-radius:" + data.radius + ";margin-bottom:12px" }));
    mock.appendChild(el("div", { style: "height:10px;width:78%;background:#ececec;border-radius:4px;margin-bottom:8px" }));
    mock.appendChild(el("div", { style: "height:10px;width:56%;background:#ececec;border-radius:4px;margin-bottom:14px" }));
    mock.appendChild(el("div", { style: "height:120px;width:100%;border:1px solid #e2e2e2;border-radius:" + data.radius + ";background:#fafafa" }));
    left.appendChild(mock);
    body.appendChild(left);
    frame.appendChild(body);
    wrap.appendChild(frame);
    return wrap;
  }

  function screenFrame(screen, proposed) {
    var frame = el("div", { class: "frame" });
    frame.appendChild(el("div", { class: "frame-bar" }, [
      el("span", { class: "dot" }), el("span", { class: "dot" }), el("span", { class: "dot" }),
      el("span", { class: "frame-url", text: screen.route || screen.name })
    ]));
    if (screen.screenshot) {
      frame.appendChild(el("img", { class: "shot", src: screen.screenshot, alt: screen.name + " baseline screen" }));
    } else {
      frame.appendChild(el("div", { class: "missing", text: "No baseline screenshot stored for this state." }));
    }
    return frame;
  }

  function infoCards() {
    var grid = el("div", { class: "info-grid" });
    if (data.notes && data.notes.length) {
      var c1 = el("div", { class: "info-card" });
      c1.appendChild(el("h3", { text: "Affected changes" }));
      var ul = el("ul", { class: "change-list" });
      data.notes.slice(0, 8).forEach(function (n) { ul.appendChild(el("li", { text: n })); });
      c1.appendChild(ul);
      grid.appendChild(c1);
    }
    if (data.stories && data.stories.length) {
      var c2 = el("div", { class: "info-card" });
      c2.appendChild(el("h3", { text: "User stories" }));
      data.stories.slice(0, 5).forEach(function (st) {
        c2.appendChild(el("div", { style: "margin-bottom:8px" }, [
          el("strong", { class: "mono", text: st.key + " " }),
          el("span", { text: st.title })
        ]));
      });
      grid.appendChild(c2);
    }
    if (data.demoRoles && data.demoRoles.length) {
      var c3 = el("div", { class: "info-card" });
      c3.appendChild(el("h3", { text: "Demo accounts" }));
      var roles = el("ul", { class: "roles" });
      data.demoRoles.forEach(function (r) {
        roles.appendChild(el("li", {}, [
          el("strong", { text: r.role + ": " }),
          el("span", { class: "mono", text: r.email + (r.password ? " / " + r.password : "") })
        ]));
      });
      c3.appendChild(roles);
      grid.appendChild(c3);
    }
    if (data.designSystem) {
      var c4 = el("div", { class: "info-card" });
      c4.appendChild(el("h3", { text: "Baseline design system" }));
      if (data.designSystem.colors && data.designSystem.colors.length) {
        var swatches = el("div", { class: "chips" });
        data.designSystem.colors.slice(0, 10).forEach(function (c) {
          if (!c.value) return;
          swatches.appendChild(el("span", { class: "chip" }, [
            el("span", { text: (c.name || c.value) + " " + c.value })
          ]));
        });
        c4.appendChild(swatches);
      }
      if (data.designSystem.fonts && data.designSystem.fonts.length) {
        c4.appendChild(el("p", { class: "muted", style: "font-size:12px;margin:8px 0 0", text: "Fonts: " + data.designSystem.fonts.slice(0, 4).join(", ") }));
      }
      grid.appendChild(c4);
    }
    return grid;
  }

  function render() {
    main.innerHTML = "";
    if (embed) {
      var focused = data.screens[activeIndex];
      if (!focused) return;
      if (focused.kind === "proposed") main.appendChild(proposedCard(focused, false));
      else main.appendChild(screenFrame(focused, null));
      return;
    }
    renderList();
    var screen = data.screens[activeIndex];
    if (!screen) {
      main.appendChild(el("div", { class: "banner", text: "Run Sync on the baseline workspace and regenerate this request's changes to build the demo." }));
      main.appendChild(infoCards());
      return;
    }
    var topline = el("div", { class: "topline" });
    var titleWrap = el("div");
    titleWrap.appendChild(el("h1", { text: screen.name }));
    titleWrap.appendChild(el("p", { text: (screen.route || screen.kind) + (screen.kind === "proposed" ? (screen.change === "new" ? " · new screen proposed by this request" : " · changed by this request") : " · baseline app screen") }));
    topline.appendChild(titleWrap);
    main.appendChild(topline);
    main.appendChild(el("div", { class: "banner", text: "Speculative feature demo — shows the intended change on top of the baseline snapshot. No code, branch or deployment was changed." }));
    if (screen.kind === "proposed") {
      if (screen.baselineId) {
        main.appendChild(proposedCard(screen, true));
      } else {
        main.appendChild(proposedCard(screen, false));
      }
    } else {
      var related = data.proposedByBaseline && data.proposedByBaseline[screen.baselineId];
      if (related) {
        main.appendChild(el("div", { class: "banner", text: "This baseline screen is changed by the request: " + related + ". Open it in the Changed list to see the proposed version." }));
      }
      main.appendChild(screenFrame(screen, null));
    }
    main.appendChild(infoCards());
  }
  render();
})();
</script>
</body>
</html>`;
}
