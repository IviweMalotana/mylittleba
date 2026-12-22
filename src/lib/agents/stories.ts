import type { Story } from "@prisma/client";
import { runAgentJson, aiReady, pickModel } from "../ai/providers";
import { db } from "../db";
import { features } from "../env";
import type { AgentContext, BrdResult, PlanResult } from "./types";

/**
 * Code-aware story planning.
 *
 * The point is preparation, not code generation. Before anything is built, the
 * stories must know the existing codebase: which modules, screens, components,
 * routes, entities and APIs the change touches, so sizing and the per-discipline
 * changes are grounded rather than guessed.
 *
 * Each story also carries QA validation rules and a Playwright draft, so the
 * tester can verify before/after behaviour against the acceptance criterion.
 */

export type StorySize = "XS" | "S" | "M" | "L" | "XL";

export const STORY_SIZES: StorySize[] = ["XS", "S", "M", "L", "XL"];

const POINTS: Record<StorySize, number> = { XS: 1, S: 2, M: 3, L: 5, XL: 8 };

export interface QaRule {
  criterion: string;
  given: string;
  when: string;
  then: string;
}

export interface StoryDraft {
  key: string;
  epic: string;
  title: string;
  asA: string;
  iWant: string;
  soThat: string;
  acceptance: string[];
  size: StorySize;
  points: number;
  confidence: "low" | "medium" | "high";
  frontend: string;
  backend: string;
  ux: string;
  testing: string;
  qaRules: QaRule[];
  playwright: string;
  files: string[];
}

export interface CodebaseContext {
  repo: string | null;
  modules: string[];
  screens: string[];
  components: string[];
  routes: string[];
  entities: string[];
  apis: string[];
  rules: string[];
  journeys: string[];
}

const MAX_ITEMS = 20;

export async function loadCodebaseContext(
  companyId: string,
  repo: string | null
): Promise<CodebaseContext> {
  const projects = await db.project.findMany({
    where: {
      companyId,
      ...(repo ? { repoFullName: repo } : {}),
    },
    select: { id: true },
    take: 5,
  });
  const projectIds = projects.map((project) => project.id);
  const empty: CodebaseContext = {
    repo,
    modules: [],
    screens: [],
    components: [],
    routes: [],
    entities: [],
    apis: [],
    rules: [],
    journeys: [],
  };
  if (projectIds.length === 0) return empty;

  const where = { projectId: { in: projectIds } };
  const [modules, screens, components, routes, entities, apis, rules, journeys] =
    await Promise.all([
      db.module.findMany({ where, select: { name: true }, take: MAX_ITEMS }),
      db.screen.findMany({ where, select: { name: true }, take: MAX_ITEMS }),
      db.uiComponent.findMany({ where, select: { name: true }, take: MAX_ITEMS }),
      db.route.findMany({ where, select: { path: true, kind: true }, take: MAX_ITEMS }),
      db.entity.findMany({ where, select: { name: true }, take: MAX_ITEMS }),
      db.api.findMany({ where, select: { method: true, path: true }, take: MAX_ITEMS }),
      db.businessRule.findMany({ where, select: { rule: true }, take: MAX_ITEMS }),
      db.userJourney.findMany({ where, select: { name: true }, take: MAX_ITEMS }),
    ]);

  return {
    repo,
    modules: modules.map((m) => m.name),
    screens: screens.map((s) => s.name),
    components: components.map((c) => c.name),
    routes: routes.map((r) => `${r.kind === "api" ? "api " : ""}${r.path}`),
    entities: entities.map((e) => e.name),
    apis: apis.map((a) => `${a.method} ${a.path}`),
    rules: rules.map((r) => r.rule),
    journeys: journeys.map((j) => j.name),
  };
}

export function codebaseContextText(context: CodebaseContext): string {
  const section = (label: string, values: string[]) =>
    values.length ? `${label}: ${values.join(", ")}` : `${label}: none indexed`;
  return [
    `Repository: ${context.repo ?? "(not set)"}`,
    section("Modules", context.modules),
    section("Screens", context.screens),
    section("Components", context.components),
    section("Routes", context.routes),
    section("Entities", context.entities),
    section("APIs", context.apis),
    section("Business rules", context.rules),
    section("Journeys", context.journeys),
  ].join("\n");
}

/** Infer the primary actor from the request wording instead of defaulting to "site visitor". */
export function inferStoryRole(text: string): string {
  const lower = text.toLowerCase();
  if (/\b(finance|accounts|accounting|bookkeep\w*|payroll)\b/.test(lower)) return "finance team member";
  if (/\b(admin|administrator|owner)\b/.test(lower)) return "administrator";
  if (/\b(staff|operator|operations|warehouse|agent|support)\b/.test(lower)) return "operations team member";
  if (/\b(developer|engineer)\b/.test(lower)) return "developer";
  if (/\b(returning customers?|shoppers?|customers?|guests?|visitors?|buyers?|clients?)\b/.test(lower)) return "customer";
  if (/\b(manager|director|lead)\b/.test(lower)) return "manager";
  return "user";
}

/**
 * Deterministic UX rule used when no model is available. It never invents a
 * route: if the baseline has no matching indexed screen it describes the
 * affected screen in words rather than sending every story to "/".
 */
export function buildUxRule(input: {
  criterion: string;
  title: string;
  context: CodebaseContext;
  role?: string;
}): QaRule {
  const criterion = input.criterion.replace(/\s+/g, " ").trim();
  const cleanCriterion = criterion
    .replace(/\s*Verified by:.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const criterionLower = criterion.toLowerCase();
  const titleLower = input.title.toLowerCase();
  const routes = input.context.routes.filter(Boolean);
  const matchRoute = (text: string) => {
    const matching = routes
      .filter((route) => route !== "/")
      .find((route) =>
        route
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((part) => part.length >= 3)
          .some((part) => text.includes(part))
      );
    return matching || "";
  };
  const mentionsHome = /\b(landing|homepage|home page)\b/.test(criterionLower + " " + titleLower);
  const route = mentionsHome
    ? routes.includes("/") ? "/" : routes[0] ?? ""
    : matchRoute(criterionLower) || matchRoute(titleLower);
  const role = input.role || inferStoryRole(`${input.title} ${criterion}`);

  const actionText = `${criterionLower} ${titleLower}`;
  const screenshotAction = /\b(upload|screenshot|drop|drag|file|image)\b/.test(actionText);
  let action = "I follow the steps in the acceptance criterion on the affected screen";
  if (screenshotAction && /\b(reject|invalid|unsupported|too large|error|message)\b/.test(actionText)) {
    action = "I click the upload area and choose an unsupported or oversized image file";
  } else if (screenshotAction) {
    action = "I click the upload area and choose a screenshot image file";
  } else if (/\b(remove|removed|hidden|no longer|not shown)\b/.test(actionText)) {
    action = "I look at the area where the removed element used to appear";
  } else if (/\b(wishlist|wish list|save for later|saved item)\b/.test(actionText)) {
    action = "I find the wishlist control on the product and save the item for later";
  } else if (/\b(export|csv|download)\b/.test(actionText)) {
    action = "I click Export and download the file";
  } else if (/\b(vat|invoice|rounding|tax|total)\b/.test(actionText)) {
    action = "I open an invoice with several lines and compare the VAT shown with the total";
  } else if (/\b(delivery estimate|postcode|postal|shipping)\b/.test(actionText)) {
    action = "I enter a postcode and check the delivery estimate shown on the page";
  } else if (/\b(link|navigation|header|footer|menu)\b/.test(actionText)) {
    action = "I click the affected link in the navigation";
  } else if (/\b(form|field|input|email|submit)\b/.test(actionText)) {
    action = "I fill in the visible form fields and click the submit button";
  } else if (/\b(button|click|cta)\b/.test(actionText)) {
    action = "I click the affected button";
  } else if (/\b(colour|color|style|look|design|layout|padding|spacing)\b/.test(actionText)) {
    action = "I look at the affected visual area on screen";
  }

  const place = route
    ? route === "/"
      ? "the landing page (/)"
      : `the ${route} page`
    : `the screen affected by "${input.title.trim().slice(0, 80)}"`;
  const given = `I am on ${place} as a ${role} in a desktop browser`;
  const when = route ? `I open ${route} and ${action.replace(/^I\s+/, "")}` : action;
  return {
    criterion: cleanCriterion,
    given,
    when,
    then: cleanCriterion.replace(/^./, (c) => c.toUpperCase()),
  };
}

export function fallbackStories(
  input: { title: string; acceptanceCriteria: string[]; files: string[]; description?: string },
  context: CodebaseContext
): StoryDraft[] {
  const criteria = input.acceptanceCriteria.length
    ? input.acceptanceCriteria
    : [`The requested change works end to end: ${input.title}`];
  const role = inferStoryRole(`${input.title} ${input.description ?? ""} ${criteria.join(" ")}`);

  return criteria.slice(0, 8).map((criterion, index) => {
    const size: StorySize = input.files.length > 4 ? "L" : input.files.length > 1 ? "M" : "S";
    const rule = buildUxRule({ criterion, title: input.title, context, role });
    const want = rule.criterion.replace(/^The\s+/i, "the ");
    return {
      key: `S${index + 1}`,
      epic: input.title,
      title: criterion.length > 90 ? `${criterion.slice(0, 89)}.` : criterion,
      asA: role,
      iWant: want,
      soThat: `I can complete this step for "${input.title.trim().slice(0, 70)}" without errors`,
      acceptance: [criterion],
      size,
      points: POINTS[size],
      confidence: "low",
      frontend: context.components.length
        ? `Update the screens/components involved: ${context.components.slice(0, 4).join(", ")}.`
        : "Identify the affected screens and components from the synced baseline before development.",
      backend: context.apis.length
        ? `Check the routes/APIs involved: ${context.apis.slice(0, 4).join(", ")}.`
        : "Confirm whether the data model or an API contract changes.",
      ux: `Open ${rule.given.replace(/^I am on /, "")} and verify the visible result by clicking through the flow as a user.`,
      testing: `In a real browser: ${rule.given}. ${rule.when}. Confirm: ${rule.then}`,
      qaRules: [rule],
      playwright: playwrightDraft(rule, index + 1),
      files: input.files.slice(0, 6),
    };
  });
}

function playwrightDraft(rule: QaRule, index: number): string {
  const safe = rule.then.replace(/'/g, "\\'").slice(0, 160);
  const title = `S${index}: ${rule.criterion.replace(/'/g, "\\'").slice(0, 80)}`;
  return `import { test, expect } from '@playwright/test';

test('${title}', async ({ page }) => {
  // UX-first Playwright check: drive the browser like a customer.
  await page.goto(process.env.BASE_URL ?? 'http://localhost:3000');
  // ${rule.given}
  // ${rule.when}
  await expect(page.getByText('${safe}', { exact: false })).toBeVisible();
});`;
}

function clamp(value: string, max: number): string {
  const clean = value.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function normalizeSize(raw: unknown): StorySize {
  const value = String(raw ?? "").trim().toUpperCase();
  return STORY_SIZES.find((size) => size === value) ?? "M";
}

function isGenericUxRule(rule: QaRule): boolean {
  const text = `${rule.given} ${rule.when} ${rule.then}`.toLowerCase();
  return (
    /deployed to the test environment|exercise the affected flow|baseline app is available|user performs the feature action|expected result is shown|user follows the feature path/.test(
      text
    ) || !rule.given || !rule.when || !rule.then
  );
}

function normalizeRules(
  raw: unknown,
  criterion: string,
  fallbackRule?: QaRule
): QaRule[] {
  if (!Array.isArray(raw)) return fallbackRule ? [fallbackRule] : [];
  const rules = raw
    .map((entry) => {
      const value = entry as Record<string, unknown>;
      return {
        criterion: clamp(String(value.criterion ?? criterion), 300),
        given: clamp(String(value.given ?? ""), 300),
        when: clamp(String(value.when ?? ""), 300),
        then: clamp(String(value.then ?? ""), 300),
      };
    })
    .filter((rule) => rule.given || rule.when || rule.then)
    .slice(0, 6)
    .map((rule) =>
      isGenericUxRule(rule) && fallbackRule
        ? { ...fallbackRule, criterion: rule.criterion || fallbackRule.criterion }
        : rule
    );
  if (rules.length === 0 && fallbackRule) return [fallbackRule];
  return rules;
}

/** Validate and normalize the model's stories against the real code context. */
export function normalizeStories(
  json: unknown,
  input: { title: string; acceptanceCriteria: string[]; files: string[] },
  context: CodebaseContext
): StoryDraft[] {
  const fallback = fallbackStories(input, context);
  const raw = (json as { stories?: unknown } | null)?.stories;
  if (!Array.isArray(raw) || raw.length === 0) return fallback;

  const seen = new Set<string>();
  const drafts: StoryDraft[] = [];

  raw.slice(0, 10).forEach((entry, index) => {
    if (!entry || typeof entry !== "object") return;
    const value = entry as Record<string, unknown>;
    let key = String(value.key ?? `S${index + 1}`).trim().slice(0, 12) || `S${index + 1}`;
    while (seen.has(key)) key = `${key}-${index + 1}`;
    seen.add(key);

    const size = normalizeSize(value.size);
    const acceptance = Array.isArray(value.acceptance)
      ? value.acceptance.map((item) => clamp(String(item), 400)).filter(Boolean)
      : [];
    const files = Array.isArray(value.files)
      ? value.files.map((item) => clamp(String(item), 200)).filter(Boolean).slice(0, 12)
      : [];
    const criterion = acceptance[0] ?? String(value.title ?? "");
    const title = clamp(String(value.title ?? ""), 120);
    if (!title) return;

    drafts.push({
      key,
      epic: clamp(String(value.epic ?? ""), 120),
      title,
      asA: clamp(String(value.asA ?? ""), 160),
      iWant: clamp(String(value.iWant ?? ""), 300),
      soThat: clamp(String(value.soThat ?? ""), 300),
      acceptance,
      size,
      points: Number.isFinite(Number(value.points))
        ? Math.max(1, Math.min(21, Math.round(Number(value.points))))
        : POINTS[size],
      confidence:
        value.confidence === "low" || value.confidence === "high" ? value.confidence : "medium",
      frontend: clamp(String(value.frontend ?? ""), 600),
      backend: clamp(String(value.backend ?? ""), 600),
      ux: clamp(String(value.ux ?? ""), 600),
      testing: clamp(String(value.testing ?? ""), 600),
      qaRules: (() => {
        const fallbackRule = buildUxRule({ criterion, title: input.title, context });
        const rules = normalizeRules(value.qaRules, criterion, fallbackRule);
        return rules.map((rule) => {
          const paths = `${rule.given} ${rule.when}`.match(/\/[a-z0-9][a-z0-9/_-]*/gi) ?? [];
          const badRoute = paths.some((path) => {
            const clean = path.replace(/[.,;:)]+$/, "");
            return clean.length > 1 && !context.routes.includes(clean);
          });
          return badRoute
            ? { ...fallbackRule, criterion: rule.criterion || fallbackRule.criterion }
            : rule;
        });
      })(),
      playwright: String(value.playwright ?? "").slice(0, 4000),
      files,
    });
  });

  // Do not drop a story just because the persona is a business analyst or
  // developer: for a BA/developer tool those are the real users. Only filter
  // stories that are about internal process work rather than product behaviour.
  const isInternalProcessStory = (draft: StoryDraft) =>
    /\b(traceability|requirement ids?|req-[a-z0-9-]+|blast[- ]radius|scope decision|implementation plan|acceptance process|code structure|reuse decision)\b/i.test(
      `${draft.title} ${draft.iWant} ${draft.acceptance.join(" ")} ${draft.asA}`
    );
  const uxDrafts = drafts.filter((draft) => !isInternalProcessStory(draft)).slice(0, 6);
  return uxDrafts.length > 0 ? uxDrafts : fallback;
}

const STORY_SYSTEM = `You are a senior business analyst writing UX-first user stories that a real customer, visitor or admin experiences in the browser.
Do not write implementation code. Do not invent modules, screens, components, routes or APIs that are not in the context.
Do NOT create internal process/BA/developer/QA stories about traceability, requirement IDs, blast radius, scope decisions, implementation plans, code structure or acceptance-process work. Every story must be about visible product behaviour a customer can click through.

For each story (maximum 6 stories):
- write it from the customer/visitor/admin point of view: "As a <role>, I want <visible goal>, so that <user benefit>";
- ground acceptance and files in the named code areas; list the exact files or components you expect to change;
- size it from the actual surface area (XS 1, S 2, M 3, L 5, XL 8 points) and say what makes it that size;
- describe the frontend, backend, UX and testing work separately;
- write 1-3 concrete QA rules as UX Playwright Given/When/Then scenarios: Given names the exact page/route and customer state; When uses a real visible action ("I click ...", "I type ...", "I upload ...", "I drag ...", "I open ..."); Then states the observable visible outcome. Never use placeholder phrases like "exercise the affected flow".
- write a concrete Playwright test draft using human-visible locators (getByRole/getByLabel/getByPlaceholder/getByText), real page.goto routes and real click/fill/setInputFiles actions (import { test, expect } from '@playwright/test'; use process.env.BASE_URL).

Return one JSON object:
{ "stories": [ {
  "key": "S1", "epic": string, "title": string,
  "asA": string, "iWant": string, "soThat": string,
  "acceptance": string[], "size": "XS"|"S"|"M"|"L"|"XL", "points": number,
  "confidence": "low"|"medium"|"high",
  "frontend": string, "backend": string, "ux": string, "testing": string,
  "qaRules": [ { "criterion": string, "given": string, "when": string, "then": string } ],
  "playwright": string, "files": string[]
} ] }`;

/** Generate and persist code-aware stories for a request. */
export async function runStories(
  ctx: AgentContext,
  plan: PlanResult,
  brd: BrdResult
): Promise<Story[]> {
  const requestId = ctx.request.id;
  const context = await loadCodebaseContext(ctx.request.companyId, ctx.repo ?? null);
  const input = {
    title: ctx.request.title,
    description: ctx.request.description,
    acceptanceCriteria: brd.acceptanceCriteria,
    files: plan.files,
  };
  const model = pickModel("product", ctx.modelRouting).model;
  const run = await db.agentRun.create({
    data: {
      requestId,
      role: "product",
      status: "running",
      step: "Sizing code-aware stories and writing QA rules",
      model,
    },
  });

  let drafts: StoryDraft[];
  let runError: string | null = null;

  try {
    if (!features.ai || !aiReady()) throw new Error("no AI provider is configured");
    const json = await runAgentJson<unknown>({
      role: "product",
      routing: ctx.modelRouting ?? null,
      req: {
        system: STORY_SYSTEM,
        user: [
          `Request: ${input.title}`,
          ctx.request.description,
          "",
          "Acceptance criteria:",
          ...input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`),
          "",
          "Implementation plan:",
          plan.summary,
          ...plan.steps.map((s, i) => `${i + 1}. ${s}`),
          plan.files.length ? `Likely files: ${plan.files.join(", ")}` : "",
          "",
          "Indexed codebase (the only code you may reference):",
          codebaseContextText(context),
          "",
          ctx.baseline ? `Existing product style and conventions (follow them):\n${ctx.baseline}` : "",
          "Write the stories.",
        ].join("\n"),
        maxTokens: 5000,
      },
    });
    drafts = normalizeStories(json, input, context);
  } catch (err) {
    runError = (err as Error).message;
    drafts = fallbackStories(input, context);
    await ctx.log(
      `Story agent failed (${runError}); deterministic stories recorded — size them before build.`,
      { error: runError }
    );
  }

  const saved: Story[] = [];
  for (const [index, draft] of drafts.entries()) {
    const row = await db.story.upsert({
      where: { requestId_key: { requestId, key: draft.key } },
      create: {
        companyId: ctx.request.companyId,
        requestId,
        key: draft.key,
        epic: draft.epic,
        title: draft.title,
        asA: draft.asA,
        iWant: draft.iWant,
        soThat: draft.soThat,
        acceptance: JSON.stringify(draft.acceptance),
        size: draft.size,
        points: draft.points,
        confidence: draft.confidence,
        frontend: draft.frontend,
        backend: draft.backend,
        ux: draft.ux,
        testing: draft.testing,
        qaRules: JSON.stringify(draft.qaRules),
        playwright: draft.playwright,
        files: JSON.stringify(draft.files),
        model: runError ? "fallback" : model,
        sortOrder: index,
      },
      update: {
        epic: draft.epic,
        title: draft.title,
        asA: draft.asA,
        iWant: draft.iWant,
        soThat: draft.soThat,
        acceptance: JSON.stringify(draft.acceptance),
        size: draft.size,
        points: draft.points,
        confidence: draft.confidence,
        frontend: draft.frontend,
        backend: draft.backend,
        ux: draft.ux,
        testing: draft.testing,
        qaRules: JSON.stringify(draft.qaRules),
        playwright: draft.playwright,
        files: JSON.stringify(draft.files),
        model: runError ? "fallback" : model,
        sortOrder: index,
      },
    });
    saved.push(row);
  }

  const keep = new Set(drafts.map((draft) => draft.key));
  await db.story.deleteMany({
    where: { requestId, key: { notIn: [...keep] }, status: { not: "approved" } },
  });

  await db.agentRun.update({
    where: { id: run.id },
    data: { status: runError ? "error" : "done", finishedAt: new Date(), error: runError },
  });
  await ctx.log(
    `${saved.length} code-aware stories prepared (${runError ? "fallback" : model}).`,
    { stories: saved.map((story) => story.key) }
  );

  return saved;
}

/** Compact story block for the delivery notes / builder context. */
export function storyNotes(stories: Story[]): string {
  return stories
    .map((story) => {
      const files = JSON.parse(story.files || "[]") as string[];
      return [
        `### ${story.key} · ${story.title} (${story.size}, ${story.points ?? "?"} pts)`,
        story.asA ? `As ${story.asA}, I want ${story.iWant}, so that ${story.soThat}.` : "",
        ...(JSON.parse(story.acceptance || "[]") as string[]).map((item) => `- ${item}`),
        story.frontend ? `Frontend: ${story.frontend}` : "",
        story.backend ? `Backend: ${story.backend}` : "",
        story.ux ? `UX: ${story.ux}` : "",
        story.testing ? `Testing: ${story.testing}` : "",
        files.length ? `Files: ${files.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}
