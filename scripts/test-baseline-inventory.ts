/**
 * Unit tests for the complete baseline repository inventory.
 * Run: npx tsx scripts/test-baseline-inventory.ts
 */

import {
  buildBaselineReleaseMarkdown,
  buildBaselineStories,
  buildBaselineStoriesMarkdown,
  buildBaselineTestsMarkdown,
  buildRepoInventory,
  inventorySourcePaths,
  routeEntryFromPath,
  staticRoutesFromPaths,
} from "../src/lib/baseline-inventory";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

const paths = [
  "src/app/page.tsx",
  "src/app/(app)/settings/page.tsx",
  "src/app/orders/[id]/page.tsx",
  "src/app/api/orders/route.ts",
  "src/app/api/orders/[id]/route.ts",
  "src/app/actions/orders.ts",
  "src/components/OrderForm.tsx",
  "prisma/schema.prisma",
  "src/app/orders/page.test.tsx",
];

const sources = new Map<string, string>([
  [
    "src/app/page.tsx",
    `import { OrderForm } from "@/components/OrderForm";
     export default function Home() {
       return <main><h1>Welcome to Shop</h1><a href="/orders">View orders</a><button>Start order</button></main>;
     }`,
  ],
  [
    "src/app/(app)/settings/page.tsx",
    `import { requireUser } from "@/lib/guards";
     export default async function Settings() {
       return <div><h1>Account settings</h1><form><input placeholder="Display name" /><button>Save settings</button></form></div>;
     }`,
  ],
  [
    "src/app/orders/[id]/page.tsx",
    `export default function OrderDetail() { return <h1>Order detail</h1>; }`,
  ],
  [
    "src/app/api/orders/route.ts",
    `import { requireUser } from "@/lib/guards";
     export async function GET() { return Response.json({}); }
     export async function POST() { return Response.json({}); }`,
  ],
  [
    "src/app/api/orders/[id]/route.ts",
    `export async function DELETE() { return new Response(null, { status: 204 }); }`,
  ],
  [
    "src/app/actions/orders.ts",
    `"use server";
     import { requireUser } from "@/lib/guards";
     export async function createOrder(formData: FormData) { await requireUser(); }
     export async function cancelOrder(formData: FormData) {}`,
  ],
  [
    "prisma/schema.prisma",
    `model Order {
       id String @id
       customerName String
       total Decimal?
       items OrderItem[]
     }
     model OrderItem {
       id String @id
       orderId String
       order Order @relation(fields: [orderId], references: [id])
     }`,
  ],
]);

console.log("baseline inventory\n");

check("parses App Router page route", routeEntryFromPath("src/app/page.tsx")?.route === "/");
check(
  "strips route groups",
  routeEntryFromPath("src/app/(app)/settings/page.tsx")?.route === "/settings"
);
check(
  "normalizes dynamic segments",
  routeEntryFromPath("src/app/orders/[id]/page.tsx")?.route === "/orders/:id"
);
check(
  "reads API route and methods",
  routeEntryFromPath("src/app/api/orders/route.ts")?.kind === "api"
);
check(
  "ignores test files",
  routeEntryFromPath("src/app/orders/page.test.tsx") === null
);
check(
  "static routes seed design crawl and exclude dynamic routes",
  JSON.stringify(staticRoutesFromPaths(paths)) === JSON.stringify(["/", "/settings"])
);
check(
  "source paths include pages, API handlers, actions and schema",
  (() => {
    const selected = inventorySourcePaths(paths);
    return (
      selected.includes("src/app/page.tsx") &&
      selected.includes("src/app/api/orders/route.ts") &&
      selected.includes("src/app/actions/orders.ts") &&
      selected.includes("prisma/schema.prisma") &&
      !selected.includes("src/components/OrderForm.tsx")
    );
  })()
);

const inventory = buildRepoInventory({
  repo: "acme/shop",
  sha: "abc123456789",
  paths,
  sources,
  designStates: [
    { name: "Shop home", route: "/", state: "Default", kind: "page", role: "Signed out" },
    { name: "Account settings", route: "/settings", state: "Default", kind: "page", role: "Owner" },
  ],
});

check("inventory includes every page route", inventory.pages.length === 3);
check(
  "page name comes from captured live heading",
  inventory.pages.find((page) => page.route === "/")?.name === "Shop home"
);
check(
  "page extracts headings, controls and form fields",
  (() => {
    const root = inventory.pages.find((page) => page.route === "/");
    return Boolean(
      root?.headings.includes("Welcome to Shop") &&
        root?.interactions.some((item) => /Start order/.test(item)) &&
        root?.importedComponents.includes("src/components/OrderForm.tsx")
    );
  })()
);
check(
  "signed-in route infers role and form fields",
  (() => {
    const settings = inventory.pages.find((page) => page.route === "/settings");
    return Boolean(
      settings?.role === "Owner" &&
        settings?.hasForm &&
        settings?.fields.includes("Display name")
    );
  })()
);
check(
  "API inventory keeps all handlers and methods",
  inventory.apis.length === 2 &&
    JSON.stringify(inventory.apis.find((api) => api.route === "/api/orders")?.methods) ===
      JSON.stringify(["GET", "POST"])
);
check("API auth detection works", inventory.apis.find((api) => api.route === "/api/orders")?.auth === true);
check(
  "server actions are inventoried",
  inventory.actions.length === 2 &&
    inventory.actions.some((action) => action.name === "createOrder" && action.auth)
);
check(
  "Prisma models include all fields and relations",
  (() => {
    const order = inventory.models.find((model) => model.name === "Order");
    const item = inventory.models.find((model) => model.name === "OrderItem");
    return Boolean(
      order?.fields.length === 4 &&
        item?.fields.length === 3 &&
        item?.relations.some((relation) => relation.to === "Order")
    );
  })()
);
check("modules list includes app and api source areas", inventory.modules.some((m) => m.name === "app/api"));

const stories = buildBaselineStories(inventory);
const apiStoryCount = inventory.apis.reduce((sum, api) => sum + api.methods.length, 0);
check(
  "baseline stories cover every page, API method, action and model",
  stories.length === inventory.pages.length + apiStoryCount + inventory.actions.length + inventory.models.length
);
check(
  "every story has role, goal and acceptance criteria",
  stories.every(
    (story) =>
      /^As an? /.test(story.story) &&
      story.criteria.length > 0 &&
      story.criteria.every((criterion) => /^(Given|When|Then)\b/.test(criterion))
  )
);
const markdown = buildBaselineStoriesMarkdown(inventory, stories);
check(
  "stories markdown includes every feature title",
  inventory.pages.every((page) => markdown.includes(page.name)) &&
    inventory.actions.every((action) => markdown.includes(action.name)) &&
    inventory.models.every((model) => markdown.includes(`Data: ${model.name}`)) &&
    inventory.apis.every((api) => markdown.includes(api.route))
);
const tests = buildBaselineTestsMarkdown(inventory);
check(
  "tests markdown covers pages, APIs, actions and models",
  tests.includes("/settings") &&
    tests.includes("POST /api/orders") &&
    tests.includes("createOrder") &&
    tests.includes("OrderItem")
);
const release = buildBaselineReleaseMarkdown(inventory);
check(
  "release notes list every screen",
  inventory.pages.every((page) => release.includes(page.route)) &&
    release.includes("complete as-is baseline")
);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: baseline inventory covers every route, handler, action and model.");
