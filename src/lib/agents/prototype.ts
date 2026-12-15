import type { Prototype } from "@prisma/client";
import { runAgentText, aiReady, pickModel } from "../ai/providers";
import { db } from "../db";
import { features } from "../env";
import type { AgentContext, BrdResult, PlanResult } from "./types";
import { loadDesignContext } from "./diagrams";

/**
 * Clickable prototype.
 *
 * Generates one self-contained HTML file that implements the brief closely
 * enough for a stakeholder to click through before development starts. Inline
 * CSS/JS only: the file is rendered in a sandboxed iframe with a strict CSP, so
 * it cannot call the network or reach the parent page.
 *
 * A deterministic fallback always exists, so the request page never promises a
 * prototype that is not there.
 */

export interface PrototypeInput {
  title: string;
  description: string;
  acceptanceCriteria: string[];
  screens: string[];
  components: string[];
  assets: { kind: string; title: string; url?: string | null }[];
}

const MAX_HTML = 80_000;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Deterministic wireframe: real navigation, states and acceptance checks. */
export function fallbackPrototype(input: PrototypeInput): string {
  const screens = input.screens.length ? input.screens.slice(0, 4) : ["Overview", "Details", "Confirm"];
  const nav = screens
    .map(
      (screen, index) =>
        `<button class="tab${index === 0 ? " active" : ""}" data-screen="${index}">${escapeHtml(screen)}</button>`
    )
    .join("");

  const panels = screens
    .map(
      (screen, index) => `
    <section class="panel${index === 0 ? " active" : ""}" data-panel="${index}">
      <h2>${escapeHtml(screen)}</h2>
      <p class="muted">${escapeHtml(input.description || input.title)}</p>
      <div class="field"><label>Search</label><input placeholder="Type to filter…" /></div>
      <div class="row">
        <button class="primary" type="button" onclick="showState('loading')">Primary action</button>
        <button class="ghost" type="button" onclick="showState('empty')">Show empty state</button>
        <button class="ghost" type="button" onclick="showState('error')">Show error state</button>
      </div>
      <div class="state" id="state">Ready.</div>
      <h3>Acceptance checks</h3>
      <ul class="checks">
        ${(input.acceptanceCriteria.length ? input.acceptanceCriteria : ["Acceptance criteria not drafted"])
          .map((criterion) => `<li><label><input type="checkbox" /> ${escapeHtml(criterion)}</label></li>`)
          .join("")}
      </ul>
    </section>`
    )
    .join("");

  const components = input.components.length
    ? `<p class="muted small">Reuses: ${input.components.map(escapeHtml).join(" · ")}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(input.title)} — prototype</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: #111; background: #fff; }
  header { padding: 20px 24px; border-bottom: 1px solid #e6e6e6; display: flex; gap: 16px; align-items: baseline; }
  header h1 { font-size: 18px; margin: 0; font-weight: 500; letter-spacing: -0.02em; }
  header .tag { font-size: 11px; color: #777; border: 1px solid #ddd; padding: 2px 6px; }
  nav { display: flex; gap: 0; border-bottom: 1px solid #e6e6e6; padding: 0 24px; }
  .tab { border: 0; background: none; padding: 12px 14px; font: inherit; color: #777; cursor: pointer; border-bottom: 2px solid transparent; }
  .tab.active { color: #111; border-bottom-color: #111; }
  main { padding: 24px; max-width: 880px; }
  .panel { display: none; }
  .panel.active { display: block; }
  h2 { font-size: 22px; font-weight: 500; letter-spacing: -0.03em; margin: 0 0 8px; }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.14em; color: #777; margin: 24px 0 8px; }
  .muted { color: #666; }
  .small { font-size: 12px; }
  .field { margin: 18px 0; display: grid; gap: 6px; }
  label { font-size: 12px; color: #555; }
  input { padding: 10px 12px; border: 1px solid #ddd; font: inherit; width: 100%; max-width: 420px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 16px 0; }
  button.primary, button.ghost { font: inherit; padding: 9px 14px; border: 1px solid #111; background: #111; color: #fff; cursor: pointer; }
  button.ghost { background: #fff; color: #111; }
  .state { border: 1px dashed #ccc; padding: 12px; color: #555; }
  .checks { list-style: none; padding: 0; display: grid; gap: 8px; }
  .checks input { width: auto; margin-right: 8px; }
  footer { padding: 24px; color: #999; font-size: 11px; border-top: 1px solid #e6e6e6; }
</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(input.title)}</h1>
    <span class="tag">prototype</span>
  </header>
  <nav>${nav}</nav>
  <main>
    ${panels}
    ${components}
  </main>
  <footer>Deterministic wireframe — connect an AI key for a richer, brief-specific prototype.</footer>
<script>
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    tabs.forEach((t) => t.classList.remove('active'));
    panels.forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.querySelector('[data-panel="' + tab.dataset.screen + '"]').classList.add('active');
  }));
  function showState(kind) {
    const el = document.getElementById('state');
    if (!el) return;
    el.textContent = kind === 'loading' ? 'Loading…' : kind === 'empty' ? 'Nothing here yet. Add your first record.' : 'Something went wrong. Try again.';
  }
</script>
</body>
</html>`;
}

/**
 * Make model HTML safe to serve: strip external references, network APIs and
 * nested frames. The sandbox is the real control; this is defence in depth.
 */
export function sanitizePrototypeHtml(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let html = raw.trim();
  if (!html) return null;

  if (!/<html[\s>]/i.test(html)) {
    html = `<!doctype html><html><head><meta charset="utf-8" /></head><body>${html}</body></html>`;
  }

  html = html
    .replace(/<script[^>]+src=[^>]*>\s*<\/script>/gi, "")
    .replace(/<script[^>]+src=[^>]*\/?>/gi, "")
    .replace(/<link[^>]*>/gi, "")
    .replace(/<base[^>]*>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe[^>]*\/?>/gi, "")
    .replace(/@import[^;]+;/gi, "")
    .replace(/url\(\s*['"]?https?:[^)]*\)/gi, "none")
    .replace(/https?:\/\/[^\s"'<>)]+/gi, "#")
    .replace(/\bfetch\s*\(/gi, "blocked(")
    .replace(/\bXMLHttpRequest\b/gi, "blocked")
    .replace(/\bWebSocket\b/gi, "blocked")
    .replace(/\bwindow\.(top|parent|opener)\b/gi, "window.self")
    .replace(/\b(top|parent)\.location\b/gi, "location");

  if (html.length > MAX_HTML) html = html.slice(0, MAX_HTML);
  return html;
}

const PROTOTYPE_SYSTEM = `You are a product designer prototyping a business application from an approved brief.
Return ONE compact, self-contained HTML file under 8,000 characters. Rules:
- Inline CSS and vanilla JS only. No external fonts, images, scripts, stylesheets or network calls.
- Implement at most 2-3 screens: the primary screen plus its key states (default, empty, error, success where relevant), with working navigation between them.
- Use a calm, monochrome, high-contrast interface; system fonts; accessible labels.
- Reuse the named design-system components and follow the recorded design rules.
- Do not include comments about being a prototype inside the UI.
- Do not access window.top, cookies, localStorage or storage APIs.
Output the HTML document only. Do not explain or reason first.`;

export interface PrototypeDraft {
  html: string;
  model: string;
  fallback: boolean;
}

/** Generate (or regenerate) the prototype for a request. */
export async function runPrototype(
  ctx: AgentContext,
  plan: PlanResult,
  brd: BrdResult
): Promise<Prototype> {
  const design = await loadDesignContext(ctx.request.companyId);
  const assets = await db.companyAsset.findMany({
    where: {
      companyId: ctx.request.companyId,
      status: "active",
      kind: { in: ["prototype", "screenshot", "component", "design-rule", "brand"] },
    },
    take: 12,
    select: { kind: true, title: true, url: true },
  });

  const input: PrototypeInput = {
    title: ctx.request.title,
    description: ctx.request.description,
    acceptanceCriteria: brd.acceptanceCriteria,
    screens: design.screens,
    components: design.components,
    assets,
  };

  const model = pickModel("ux", ctx.modelRouting).model;
  const draft = await generatePrototype(ctx, input, model);

  return db.prototype.upsert({
    where: { requestId: ctx.request.id },
    create: {
      companyId: ctx.request.companyId,
      requestId: ctx.request.id,
      title: ctx.request.title,
      html: draft.html,
      model: draft.model,
    },
    update: { title: ctx.request.title, html: draft.html, model: draft.model },
  });
}

async function generatePrototype(
  ctx: AgentContext,
  input: PrototypeInput,
  model: string
): Promise<PrototypeDraft> {
  try {
    if (!features.ai || !aiReady()) throw new Error("no AI provider is configured");

    const html = await runAgentText({
      role: "ux",
      routing: ctx.modelRouting ?? null,
      req: {
        system: PROTOTYPE_SYSTEM,
        user: [
          `Brief: ${input.title}`,
          input.description,
          "",
          "Acceptance criteria:",
          ...input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`),
          "",
          "Screens (pick the 2-3 most relevant):",
          ...(input.screens.length ? input.screens.slice(0, 8).map((s) => `- ${s}`) : ["- (not recorded; infer from the brief)"]),
          "",
          "Design-system components and assets:",
          ...(input.components.length ? input.components.map((c) => `- ${c}`) : ["- (none recorded)"]),
          "",
          "Prototype/screenshot references:",
          ...(input.assets.length
            ? input.assets.map((a) => `- [${a.kind}] ${a.title}${a.url ? ` — ${a.url}` : ""}`)
            : ["- (none)"]),
          "",
          "Build the compact clickable prototype now (under 8,000 characters, HTML only).",
        ].join("\n"),
        maxTokens: 3500,
      },
    });

    const safe = sanitizePrototypeHtml(html);
    if (!safe) throw new Error("the model returned no usable HTML");
    await ctx.log("Prototype generated — stakeholders can click through it before the build.");
    return { html: safe, model, fallback: false };
  } catch (err) {
    await ctx.log(
      `Prototype agent failed (${(err as Error).message}); deterministic wireframe recorded — review before sharing.`
    );
    return { html: fallbackPrototype(input), model: "fallback", fallback: true };
  }
}
