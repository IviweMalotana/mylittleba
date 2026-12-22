/**
 * Unit test for code-aware story preparation: deterministic fallbacks, sizing,
 * normalization, QA rules and Playwright drafts. Pure logic; no DB/network.
 *
 * Run: npx tsx scripts/test-stories.ts
 */

import {
  STORY_SIZES,
  codebaseContextText,
  fallbackStories,
  normalizeStories,
  type CodebaseContext,
} from "../src/lib/agents/stories";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ✅ ${name}`);
  else {
    failures++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const context: CodebaseContext = {
  repo: "acme/storefront",
  modules: ["Orders", "Billing"],
  screens: ["Orders list", "Invoice"],
  components: ["OrdersTable", "Button"],
  routes: ["/orders", "api /api/orders/export"],
  entities: ["Order", "Invoice"],
  apis: ["GET /api/orders", "POST /api/orders/export"],
  rules: ["Only members can export"],
  journeys: ["Month-end export"],
};

const input = {
  title: "Add CSV export to orders",
  acceptanceCriteria: ["Export button is visible", "Only members can export"],
  files: ["src/app/api/orders/export/route.ts", "src/components/OrdersTable.tsx"],
};

console.log("\nstories\n");

console.log("sizes");
check("five sizes", STORY_SIZES.length === 5);
check("sizes are ordered", JSON.stringify(STORY_SIZES) === JSON.stringify(["XS", "S", "M", "L", "XL"]));

console.log("codebase context");
const text = codebaseContextText(context);
check("names the repository", text.includes("acme/storefront"));
check("lists modules and components", text.includes("Orders") && text.includes("OrdersTable"));
check("lists APIs and rules", text.includes("GET /api/orders") && text.includes("Only members can export"));
check("handles an empty index", codebaseContextText({ ...context, modules: [] }).includes("Modules: none indexed"));

console.log("fallback stories");
const fallback = fallbackStories(input, context);
check("one story per acceptance criterion", fallback.length === 2);
check("keys are sequential", fallback.map((s) => s.key).join(",") === "S1,S2");
check("acceptance is carried", fallback[0].acceptance[0] === "Export button is visible");
check("sizing uses the file surface", fallback[0].size === "M" && fallback[0].points === 3);
check("frontend references real components", fallback[0].frontend.includes("OrdersTable"));
check("backend references real APIs", fallback[0].backend.includes("GET /api/orders"));
check("every story has a QA rule", fallback.every((s) => s.qaRules.length === 1));
check("QA rule maps the criterion", fallback[0].qaRules[0].then === "Export button is visible");
check("every story has a Playwright draft", fallback.every((s) => s.playwright.includes("@playwright/test") && s.playwright.includes("test('S")));
check("Playwright uses BASE_URL", fallback[0].playwright.includes("process.env.BASE_URL"));
check("files are attached", fallback[0].files.length === 2);

const wishlist = fallbackStories(
  {
    title: "Add a wishlist button to product pages so customers can save items for later.",
    acceptanceCriteria: ["Customers can save items for later."],
    files: [],
  },
  { ...context, routes: [], screens: [] }
);
check("no invented landing route", !wishlist[0].qaRules[0].given.includes("landing page"));
check("infers the customer role", wishlist[0].asA === "customer");
check("does not use placeholder files", wishlist[0].files.length === 0);

console.log("normalization");
const normalized = normalizeStories(
  {
    stories: [
      {
        key: "S1",
        title: "Export button",
        asA: "finance user",
        iWant: "a CSV export",
        soThat: "month-end is quick",
        acceptance: ["Button visible"],
        size: "s",
        points: 2,
        confidence: "high",
        frontend: "Add button to OrdersTable",
        backend: "GET /api/orders/export",
        ux: "Toolbar placement",
        testing: "Click export",
        qaRules: [{ criterion: "Button visible", given: "orders exist", when: "I open orders", then: "export is visible" }],
        playwright: "test('S1', async () => {})",
        files: ["src/OrdersTable.tsx"],
      },
      { key: "S1", title: "Duplicate key", acceptance: ["x"], size: "XXL" },
      { title: "No key" },
    ],
  },
  input,
  context
);
check("keeps the model stories", normalized.length === 3);
check("uppercases sizes", normalized[0].size === "S");
check("keeps points", normalized[0].points === 2);
check("keeps confidence", normalized[0].confidence === "high");
check("dedupes keys", new Set(normalized.map((s) => s.key)).size === normalized.length);
check("normalizes unknown sizes to M", normalized[1].size === "M");
check("keeps QA rules", normalized[0].qaRules[0].then === "export is visible");

const empty = normalizeStories({ stories: [] }, input, context);
check("falls back with no stories", empty.length === 2);

const bad = normalizeStories({ stories: [{ key: "S1", acceptance: ["a"] }] }, input, context);
check("drops entries without a title and falls back", bad.length === 2);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: stories are code-aware, sized and carry QA/Playwright checks.");
