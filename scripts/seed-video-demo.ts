/**
 * Seed a clean, presentable workspace for the demo video.
 *
 * Idempotent: removes and recreates the demo company and user, so a recording
 * run always starts from the same state. Local/staging only — it writes a known
 * password and fabricated product data.
 *
 * Run: npx tsx scripts/seed-video-demo.ts
 */

import "./load-env";
import bcrypt from "bcryptjs";
import { db } from "../src/lib/db";
import { encryptSecret } from "../src/lib/crypto";
import { generateShareToken, shareTokenColumns } from "../src/lib/share-token";

const DEMO = {
  company: "Northwind Coffee",
  slug: "video-demo",
  email: "alex@northwind.test",
  password: "demo-northwind-2026",
  name: "Alex Meyer",
};

const SCREENS = [
  ["Storefront home", "/", "Featured lots and current offers", ["loading", "empty", "error"]],
  ["Catalogue", "/catalogue", "Browse green coffee by origin and process", ["default", "empty", "error"]],
  ["Product detail", "/catalogue/:slug", "Lot detail, tasting notes and price breaks", ["default", "loading"]],
  ["Basket", "/basket", "Review lines before checkout", ["empty", "default", "error"]],
  ["Checkout", "/checkout", "Address, delivery and payment", ["default", "error", "success"]],
  ["Account", "/account", "Orders, invoices and saved addresses", ["default"]],
  ["Order detail", "/account/orders/:id", "Status, documents and reorder", ["loading", "default"]],
  ["Wholesale reorder", "/account/reorder/:id", "Repeat a past order at current prices", ["default", "empty", "error"]],
  ["Credit application", "/wholesale/apply", "Apply for wholesale terms", ["default", "success"]],
  ["Admin orders", "/admin/orders", "Operations view of every order", ["default", "empty"]],
] as const;

const COMPONENTS = [
  ["Header", "src/components/Header.tsx", "Global navigation with account and basket"],
  ["ProductCard", "src/components/ProductCard.tsx", "Lot card with origin, process and price"],
  ["PriceTable", "src/components/PriceTable.tsx", "Tiered pricing by quantity"],
  ["QuantityStepper", "src/components/QuantityStepper.tsx", "Accessible numeric input"],
  ["OrderTimeline", "src/components/OrderTimeline.tsx", "Fulfilment states for an order"],
  ["InvoiceBadge", "src/components/InvoiceBadge.tsx", "Paid, due and overdue states"],
  ["EmptyState", "src/components/EmptyState.tsx", "Shared empty-state block"],
  ["FormField", "src/components/FormField.tsx", "Label, hint and error wrapper"],
] as const;

const NOW = Date.now();

async function main() {
  const existing = await db.company.findUnique({ where: { slug: DEMO.slug } });
  if (existing) {
    await db.company.delete({ where: { id: existing.id } });
  }
  const oldUser = await db.user.findUnique({ where: { email: DEMO.email } });
  if (oldUser) {
    await db.user.delete({ where: { id: oldUser.id } });
  }
  await db.user.deleteMany({ where: { email: "sam@northwind.test" } });

  const passwordHash = await bcrypt.hash(DEMO.password, 12);
  const user = await db.user.create({
    data: { email: DEMO.email, name: DEMO.name, passwordHash },
  });
  await db.user.update({ where: { id: user.id }, data: { isPlatformAdmin: true } });

  const company = await db.company.create({
    data: {
      name: DEMO.company,
      slug: DEMO.slug,
      about:
        "A specialty green-coffee importer supplying independent roasters and cafes across southern Africa.",
      voice:
        "Warm, plain-spoken, practical. Talks about lots, harvests and roast profiles rather than marketing claims.",
      githubConnected: true,
      githubLogin: "northwind-coffee",
      githubDefaultRepo: "northwind/storefront",
    },
  });

  await db.membership.create({
    data: { userId: user.id, companyId: company.id, role: "OWNER" },
  });

  // A connected Jira makes the demo read like a real workspace in screenshots.
  await db.jiraConnection.create({
    data: {
      companyId: company.id,
      baseUrl: "https://northwind.atlassian.net",
      email: "ops@northwind.test",
      apiTokenCipher: encryptSecret("demo-token-not-a-real-jira-key"),
    },
  });

  const project = await db.project.create({
    data: {
      companyId: company.id,
      name: "Storefront",
      slug: "storefront",
      repoFullName: "northwind/storefront",
      jiraProjectKey: "SHOP",
      baselineAt: new Date(NOW - 1000 * 60 * 60 * 26),
    },
  });

  // ---- Current design truth -------------------------------------------------
  const graph = {
    repo: "northwind/storefront",
    capturedAt: new Date(NOW - 1000 * 60 * 60 * 26).toISOString(),
    screens: SCREENS.map(([name, route, purpose, states], index) => ({
      id: `screen-${index}`,
      name,
      route,
      purpose,
      states: [...states],
      confidence: "observed",
    })),
    routes: SCREENS.map(([, route]) => ({ path: route, kind: "page", method: "GET" })),
    components: COMPONENTS.map(([name, filePath, summary], index) => ({
      id: `component-${index}`,
      name,
      filePath,
      summary,
    })),
    entities: [],
    apis: [{ method: "POST", path: "/api/orders", summary: "Create an order" }],
    modules: [
      { name: "catalogue", summary: "Browsing and lot detail" },
      { name: "account", summary: "Orders, invoices and reorders" },
      { name: "admin", summary: "Operations" },
    ],
    counts: {
      screens: SCREENS.length,
      routes: SCREENS.length,
      components: COMPONENTS.length,
      entities: 0,
      apis: 1,
      modules: 3,
    },
  };

  const version = await db.designVersion.create({
    data: {
      companyId: company.id,
      projectId: project.id,
      label: "Code snapshot 10 Dec 2026",
      source: "code",
      graphJson: JSON.stringify(graph),
      hash: "a41f9c2e7b3d5011",
      commitSha: "9f2c1ab",
    },
  });

  // ---- Requests -------------------------------------------------------------
  const reorder = await db.request.create({
    data: {
      title: "Wholesale reorder for stockists",
      description:
        "Stockists still phone or email to repeat a regular order. Give them a reorder flow in the portal that keeps their tier price, MOQ and artwork choice, and tells them when something has changed.",
      type: "FEATURE",
      status: "AWAITING_APPROVAL",
      priority: "high",
      companyId: company.id,
      projectId: project.id,
      createdById: user.id,
      repoFullName: "northwind/storefront",
      discoveryState: "confirmed",
      discoveryBrief:
        "Rebuild repeat ordering for wholesale customers. Today it is a phone call; the goal is a two-minute reorder that respects current pricing.",
      discoveryTranscript:
        "Alex: Most stockists order the same three or four lots every month.\nBA: What breaks today?\nAlex: They email a list, we re-key it, and tier prices change without anyone noticing.",
    },
    include: {},
  });

  await db.brd.create({
    data: {
      requestId: reorder.id,
      narrative:
        "Wholesale customers repeat the same orders every few weeks. Today that means a phone call or an email, and the operations team re-keys it into the portal. Prices move with the harvest, so a repeat order can quietly be placed at last season's tier.\n\nThis change gives stockists a reorder action on any past order. It keeps the lines they had, applies current tier pricing and MOQ, and shows exactly what changed before they confirm. Anything discontinued is removed with a reason. The order is then identical in every other respect to a normal checkout.",
      gherkin: `Feature: Reorder a previous order
  As a wholesale stockist
  I want to repeat a past order
  So that a regular pack run takes minutes instead of a phone call

  Scenario: Reorder with a tier change
    Given I am signed in as a stockist with a past order
    When I choose to reorder it
    Then I see the current tier price for every line
    And I am told which lines changed price or MOQ
    And I can confirm or adjust quantities before checkout

  Scenario: A discontinued line
    Given a line on the past order is discontinued
    When I reorder
    Then that line is removed and explained
    And the rest of the order still goes through`,
      acceptanceCriteria: JSON.stringify([
        "A past order can be reordered in one action from the order detail page.",
        "Current tier price and MOQ are shown for every line before confirmation.",
        "Changed lines are highlighted with the previous value and the new one.",
        "Discontinued lines are removed with a reason and do not block the order.",
        "The reorder creates a normal order with the same delivery address and artwork.",
      ]),
      devOpsNotes: JSON.stringify([
        "No infrastructure change: reuses the existing order API and price tables.",
      ]),
      model: "deepseek-flash",
    },
  });

  const diagramSpecs = [
    [
      "process",
      "Reorder process",
      `flowchart LR
  A[Order history] --> B[Open past order]
  B --> C{Reorder}
  C --> D[Re-price at current tier]
  D --> E{Changes?}
  E -- Yes --> F[Show changes]
  E -- No --> G[Confirm]
  F --> G
  G --> H[Create order]`,
    ],
    [
      "state",
      "Reorder states",
      `stateDiagram-v2
  [*] --> Reviewing
  Reviewing --> Adjusted: change quantity
  Adjusted --> Reviewing: recalculate
  Reviewing --> Confirmed: confirm
  Confirmed --> [*]`,
    ],
    [
      "bpmn",
      "Who does what",
      `flowchart TD
  subgraph Stockist
    S1[Open order] --> S2[Review changes]
    S2 --> S3[Confirm]
  end
  subgraph Operations
    O1[Order lands in queue]
    O2[Pick and pack]
  end
  S3 --> O1 --> O2`,
    ],
    [
      "architecture",
      "Reuse, not rebuild",
      `flowchart LR
  UI[Portal] --> API[Order API]
  API --> PRICE[Pricing service]
  API --> DB[(Orders)]
  UI --> ART[Artwork store]`,
    ],
  ] as const;

  for (const [kind, title, source] of diagramSpecs) {
    await db.diagram.create({
      data: {
        companyId: company.id,
        requestId: reorder.id,
        kind,
        title,
        source,
        model: "deepseek-flash",
      },
    });
  }

  await db.prototype.create({
    data: {
      companyId: company.id,
      requestId: reorder.id,
      title: "Reorder walkthrough",
      model: "deepseek-flash",
      html: `<!doctype html><html><head><meta charset="utf-8"><style>
        body{font-family:system-ui,sans-serif;margin:0;background:#f6f4f1;color:#1a1a1a}
        .wrap{max-width:520px;margin:0 auto;padding:24px}
        h1{font-size:20px;margin:0 0 4px}p.sub{margin:0 0 18px;color:#666;font-size:13px}
        .card{background:#fff;border:1px solid #e3ded7;padding:16px;margin-bottom:12px}
        .row{display:flex;justify-content:space-between;font-size:14px;padding:6px 0;border-bottom:1px solid #f0ece6}
        .row:last-child{border:0}.old{color:#a33;text-decoration:line-through;font-size:12px}
        .note{background:#fdf6e6;border:1px solid #f0dfae;padding:10px;font-size:12px;margin:12px 0}
        button{width:100%;padding:12px;background:#1a1a1a;color:#fff;border:0;font-size:14px}
      </style></head><body><div class="wrap">
        <h1>Reorder NW-1042</h1><p class="sub">6 lines · delivery to Cape Town</p>
        <div class="card">
          <div class="row"><span>Ethiopia Guji · 60kg</span><span>R 28,400</span></div>
          <div class="row"><span>Colombia Huila · 30kg</span><span>R 13,950 <span class="old">R 12,600</span></span></div>
          <div class="row"><span>Brazil Cerrado · 60kg</span><span>R 21,300</span></div>
        </div>
        <div class="note">Colombia Huila moved to Tier 3: the 30kg line meets the new 30kg MOQ, price updated.</div>
        <button>Confirm reorder</button>
      </div></body></html>`,
    },
  });

  const storySpecs = [
    ["SHOP-1", "Reorder a previous order", "stockist", "repeat a past order", "a regular pack run takes minutes", "S"],
    ["SHOP-2", "See changed prices before confirming", "stockist", "see which lines changed", "I am not surprised at checkout", "S"],
    ["SHOP-3", "Remove discontinued lines automatically", "stockist", "have discontinued lines removed", "I do not have to work out what is gone", "XS"],
    ["SHOP-4", "Keep the original artwork", "stockist", "reuse the artwork on the order", "production does not need a new file", "S"],
  ] as const;

  const storyAcceptance = [
    ["A past order can be reordered in one action from the order detail page."],
    [
      "Current tier price and MOQ are shown for every line before confirmation.",
      "Changed lines are highlighted with the previous value and the new one.",
    ],
    ["Discontinued lines are removed with a reason and do not block the order."],
    ["The reorder creates a normal order with the same delivery address and artwork."],
  ];

  for (const [key, title, asA, iWant, soThat, size] of storySpecs) {
    const index = storySpecs.findIndex((s) => s[0] === key);
    await db.story.create({
      data: {
        companyId: company.id,
        requestId: reorder.id,
        key,
        title,
        asA,
        iWant,
        soThat,
        size,
        acceptance: JSON.stringify(storyAcceptance[index] ?? []),
        status: "approved",
        sortOrder: index,
      },
    });
  }

  // ---- Proposed truth for that request --------------------------------------
  const proposedScreens = [
    ["Order detail", "/account/orders/:id", "Existing screen: add the reorder action", "changed"],
    ["Wholesale reorder", "/account/reorder/:id", "New screen: review current prices and confirm", "new"],
    ["Basket", "/basket", "Existing screen: accepts reordered lines", "reused"],
    ["Reorder confirmed", "/account/orders/:id?reordered=1", "Success state on the order detail", "new"],
  ] as const;

  await db.designProposal.create({
    data: {
      companyId: company.id,
      requestId: reorder.id,
      baseVersionId: version.id,
      status: "approved",
      version: 2,
      summary:
        "Reuse the order detail, basket and pricing table. Add one reorder screen and a confirmation state; no new components are needed beyond a change-summary row.",
      proposedJson: JSON.stringify({
        screens: proposedScreens.map(([name, route, purpose, change], index) => ({
          id: `proposal-${index}`,
          name,
          route,
          purpose,
          states: ["default", "empty", "error"],
          confidence: "proposed",
          change,
        })),
        components: [
          { name: "OrderTimeline", change: "reused", detail: "Unchanged; the timeline already covers the new order." },
          { name: "PriceTable", change: "reused", detail: "Adds an optional previous-price column." },
          { name: "QuantityStepper", change: "reused", detail: "Used as-is for changing quantities." },
          { name: "ChangeSummaryRow", change: "new", detail: "Shows previous and current price or MOQ for one line." },
        ],
        flows: [
          "Order detail → Reorder → Review changes → Confirm → Order detail (success)",
        ],
      }),
      diffJson: JSON.stringify(
        proposedScreens.map(([name, , , change]) => ({
          type: change,
          target: name,
          detail:
            change === "new"
              ? "New screen proposed by this request."
              : change === "reused"
                ? "Existing screen reused without changes."
                : "Existing screen affected by this request.",
        }))
      ),
      model: "deepseek-flash",
    },
  });

  // ---- A request further along the pipeline ---------------------------------
  const artwork = await db.request.create({
    data: {
      title: "Artwork approvals for print runs",
      description:
        "Every print run needs a signed-off artwork version. Today that happens over WhatsApp and versions get mixed up; give operations a queue with an audit trail.",
      type: "FEATURE",
      status: "READY_FOR_DEV",
      priority: "normal",
      companyId: company.id,
      projectId: project.id,
      createdById: user.id,
      repoFullName: "northwind/storefront",
      discoveryState: "confirmed",
      teamValidatedAt: new Date(NOW - 1000 * 60 * 60 * 5),
    },
  });

  const taskSpecs = [
    ["ba", "spec", "Validate the artwork states", "Draft the state model and the rules that move artwork between draft, submitted, approved and rejected.", []],
    ["ux", "flow", "Approval queue flow", "Queue, detail and decision states for operations.", ["ba-spec"]],
    ["copy", "labels", "Approval copy", "Buttons, empty states and rejection reasons.", ["ux-flow"]],
    ["frontend", "queue", "Build the approval queue", "List, filters and status chips using existing components.", ["ux-flow", "copy-labels"]],
    ["frontend", "detail", "Artwork detail and versions", "Version list with download and compare.", ["ux-flow", "copy-labels"]],
    ["backend", "states", "Artwork state machine", "Transitions, audit rows and order hold.", ["ba-spec"]],
    ["devops", "config", "Storage for artwork versions", "Object storage lifecycle and retention.", ["backend-states"]],
    ["qa", "tests", "Approval regression", "Approve, reject and resubmit paths.", ["frontend-queue", "backend-states"]],
    ["docs", "runbook", "Operations runbook", "How to handle a disputed approval.", ["qa-tests"]],
  ] as const;

  for (const [role, key, title, brief, dependsOn] of taskSpecs) {
    await db.deliveryTask.create({
      data: {
        requestId: artwork.id,
        role,
        key,
        title,
        brief,
        status: "validated",
        dependsOn: JSON.stringify(dependsOn),
        sortOrder: taskSpecs.findIndex((t) => t[0] === role && t[1] === key),
        validatedAt: new Date(NOW - 1000 * 60 * 60 * 6),
      },
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Rich data for the full feature tour                                     */
  /* ---------------------------------------------------------------------- */

  // Discovery interview in progress.
  const gift = await db.request.create({
    data: {
      title: "Gift notes on wholesale invoices",
      description:
        "Stockists want to add a short gift note to an order so the roaster can include it in the box.",
      type: "FEATURE",
      status: "DISCOVERY",
      priority: "normal",
      companyId: company.id,
      projectId: project.id,
      createdById: user.id,
      repoFullName: "northwind/storefront",
      discoveryState: "questioning",
    },
  });
  const turns = [
    ["agent", "Who needs to add the note: the stockist or the roaster's team?"],
    ["stakeholder", "The stockist, when they place a wholesale order."],
    ["agent", "Should the note appear on the invoice, the packing slip, or both?"],
    ["stakeholder", "Packing slip only. Invoices stay clean for accounts."],
    ["agent", "What is the longest note you would want to allow?"],
  ] as const;
  for (const [role, content] of turns) {
    await db.discoveryTurn.create({
      data: { requestId: gift.id, role, content, source: "text" },
    });
  }

  // Analysis artefacts for the reorder request.
  await db.uxCheck.create({
    data: {
      requestId: reorder.id,
      classifiedType: "FEATURE",
      reproduced: false,
      summary:
        "Feature, not a bug. The order detail screen already has the past-order data; the change adds a reorder action and a review step.",
      steps: JSON.stringify([
        "Reviewed the order detail screen and pricing table in the code snapshot.",
        "Confirmed no existing reorder route or action.",
      ]),
      screenshots: "[]",
    },
  });
  await db.requirementImpact.create({
    data: {
      requestId: reorder.id,
      summary:
        "Adds one new customer-facing requirement for reordering and updates the existing checkout requirement so basket totals stay visible.",
      related: JSON.stringify([
        {
          reqId: "REQ-3fa9c2b1",
          title: "Checkout keeps the basket visible on every step",
          category: "ux",
          affected: true,
          reason: "The reorder review step reuses the basket summary.",
        },
        {
          reqId: "REQ-9b2e4d70",
          title: "Wholesale tier pricing is applied at checkout",
          category: "backend",
          affected: true,
          reason: "Reorder must re-price at current tier before confirmation.",
        },
      ]),
      drafts: JSON.stringify([
        {
          op: "new",
          category: "ux",
          title: "Stockists can reorder a past order with current pricing",
          filePath: "requirements/ux/REQ-re024a1c.feature",
          body: "Feature: Reorder a previous order\n  Scenario: Reorder with a tier change\n    Given a stockist with a past order\n    When they reorder it\n    Then current tier prices and MOQ are shown before confirmation.",
          codeAreas: ["src/app/account/orders/**"],
        },
      ]),
    },
  });

  // Business case, UAT pack and change pack for both requests.
  const reorderBusinessCase = {
    problem:
      "Wholesale stockists repeat the same order every few weeks by phone or email, and operations re-keys it. Because prices move with the harvest, a repeat order can quietly go through at last season's tier.",
    options: [
      {
        name: "Do nothing",
        description: "Keep phone and email reorders with manual re-keying.",
        cost: "No build cost; operations time keeps growing with each stockist.",
        benefit: "No delivery risk or change effort.",
        risk: "Order errors and stale pricing continue; stockists wait longer.",
        recommended: false,
      },
      {
        name: "Change the product (this request)",
        description:
          "Add a reorder action on past orders that re-prices lines and shows what changed.",
        cost: "One delivery cycle using existing order and pricing APIs.",
        benefit: "Two-minute reorders with current pricing and fewer keying errors.",
        risk: "Adoption depends on stockists finding the action and trusting the review step.",
        recommended: true,
      },
      {
        name: "Buy a distributor portal add-on",
        description: "Licence a third-party wholesale portal with repeat ordering.",
        cost: "Licence and integration cost; quotes to be supplied by procurement.",
        benefit: "Adds a ready-made portal if the storefront were being replaced.",
        risk: "Duplicate catalogue and pricing logic to keep in sync.",
        recommended: false,
      },
    ],
    recommendation:
      "Proceed with the in-product reorder change. It reuses the order API and pricing service, so the cost is one delivery cycle and the benefit lands directly on the stockist's regular pack run.",
    benefits: [
      "Stockists repeat a regular order without a phone call.",
      "Tier prices and MOQ are current before confirmation.",
      "Discontinued lines are explained instead of causing a failed order.",
    ],
    risks: [
      "Build cost is not yet estimated; add delivery estimates before approval.",
      "Stockists who rely on phone orders need a short walkthrough.",
    ],
    successMeasures: [
      "Reorder completes for a past order in under two minutes.",
      "Price changes are visible before confirmation on every reordered line.",
      "Every acceptance criterion passes UAT.",
    ],
    assumptions: [
      "Tier pricing can be read from the existing pricing service per line.",
      "Artwork choices are stored on the past order and can be copied.",
    ],
  };

  const reorderUat = {
    intro:
      "Business acceptance for wholesale reorder. Each scenario traces to an acceptance criterion. Record a result per scenario and log any defect.",
    scenarios: [
      {
        id: "ac-1",
        criterion: "A past order can be reordered in one action from the order detail page.",
        title: "Reorder from order detail",
        steps: [
          "Sign in as a stockist with at least one past order.",
          "Open the past order from account orders.",
          "Choose Reorder and review the lines.",
        ],
        expected: "The reorder review opens with the same lines from the past order.",
        data: "Stockist account with order NW-1042.",
        status: "passed",
        notes: "Opened NW-1042 and reached the review step in one click.",
        testedBy: "Alex Meyer",
        testedAt: new Date(NOW - 1000 * 60 * 60 * 3).toISOString(),
      },
      {
        id: "ac-2",
        criterion: "Current tier price and MOQ are shown for every line before confirmation.",
        title: "Current tier price and MOQ shown",
        steps: [
          "Open a past order that includes a line whose tier changed.",
          "Review every line before confirming.",
        ],
        expected: "Each line shows the current tier price and MOQ.",
        data: "Order whose Colombia Huila line moved to Tier 3.",
        status: "passed",
        notes: "All six lines show current tier pricing.",
        testedBy: "Alex Meyer",
        testedAt: new Date(NOW - 1000 * 60 * 60 * 3).toISOString(),
      },
      {
        id: "ac-3",
        criterion: "Changed lines are highlighted with the previous value and the new one.",
        title: "Changed line summary",
        steps: [
          "Open a past order with a price change since it was placed.",
          "Look at the changed line in the review step.",
        ],
        expected: "The line shows the previous price struck through and the new price.",
        data: "Colombia Huila 30kg line.",
        status: "failed",
        notes: "Previous price is shown but the new MOQ is not displayed. Defect logged.",
        testedBy: "Alex Meyer",
        testedAt: new Date(NOW - 1000 * 60 * 60 * 2).toISOString(),
      },
      {
        id: "ac-4",
        criterion: "Discontinued lines are removed with a reason and do not block the order.",
        title: "Discontinued line removed",
        steps: [
          "Use a past order containing one discontinued lot.",
          "Reorder and confirm.",
        ],
        expected: "The discontinued line is removed with a reason and the order proceeds.",
        data: "Past order with a discontinued lot.",
        status: "pending",
        notes: "",
        testedBy: null,
        testedAt: null,
      },
      {
        id: "ac-5",
        criterion: "The reorder creates a normal order with the same delivery address and artwork.",
        title: "Reorder keeps address and artwork",
        steps: ["Reorder a past order and confirm.", "Open the new order and check address and artwork."],
        expected: "A normal order is created with the same delivery address and artwork choice.",
        data: "Stockist with stored artwork on the past order.",
        status: "pending",
        notes: "",
        testedBy: null,
        testedAt: null,
      },
    ],
  };

  const reorderChangePack = {
    audience:
      "Wholesale stockists who order regularly, plus the operations team who key phone and email orders.",
    userGuide: [
      "# Reordering a past order",
      "",
      "## What changed",
      "You can now repeat a past wholesale order from the portal instead of phoning or emailing it. Prices and minimum order quantities are always the current ones.",
      "",
      "## How to use it",
      "1. Open Account → Orders and choose the order you want to repeat.",
      "2. Select Reorder. The review screen lists every line at today's tier price and MOQ.",
      "3. Lines whose price or MOQ changed are highlighted with the old and new value.",
      "4. Anything discontinued is removed with a reason and does not block the order.",
      "5. Confirm to create a normal order with the same delivery address and artwork.",
      "",
      "## If something looks wrong",
      "Note the line and what you expected, then raise it with the change owner so it can be logged as a UAT defect.",
    ].join("\n"),
    trainingOutline: [
      "# Training outline — wholesale reorder",
      "",
      "## Who needs it",
      "All stockist accounts and the operations team who handle repeat orders.",
      "",
      "## Session plan (30 minutes)",
      "1. Why reorder exists — fewer phone calls and no stale pricing (5 min).",
      "2. Walk through order detail → reorder review → confirm (10 min).",
      "3. Hands-on: each stockist reorders their own last order (10 min).",
      "4. What to do when a line changes or is discontinued (5 min).",
      "",
      "## Materials",
      "- This user guide.",
      "- The UAT scenarios, reused as practice exercises.",
      "- A named change owner for questions.",
    ].join("\n"),
    commsEmail: [
      "Subject: Reorder your regular wholesale order in the portal",
      "",
      "Hello,",
      "",
      "You can now repeat a past wholesale order directly from your account. The portal shows today's tier prices and MOQ before you confirm, and highlights anything that changed since the last order.",
      "",
      "What you need to know:",
      "- Open Account → Orders and choose the order you want to repeat.",
      "- Review any highlighted price or MOQ changes before confirming.",
      "- Discontinued lines are removed with a reason and do not block the order.",
      "",
      "We will run a short walkthrough before launch. Reply to this note if anything is unclear.",
      "",
      "— Northwind Coffee",
    ].join("\n"),
    faq: [
      {
        question: "Will I be charged last season's price?",
        answer:
          "No. Every reorder is re-priced at today's tier price and MOQ, and any change is shown before you confirm.",
      },
      {
        question: "What happens to a discontinued line?",
        answer:
          "It is removed from the reorder with a reason and the rest of the order continues.",
      },
    ],
  };

  const reorderArtefacts = [
    ["business-case", reorderBusinessCase],
    ["uat-pack", reorderUat],
    ["change-pack", reorderChangePack],
  ] as const;
  for (const [kind, payload] of reorderArtefacts) {
    await db.requestArtefact.create({
      data: {
        requestId: reorder.id,
        kind,
        payload: JSON.stringify(payload),
        model: "deepseek-flash",
        status: kind === "uat-pack" ? "draft" : "ready",
      },
    });
  }
  await db.defect.create({
    data: {
      requestId: reorder.id,
      title: "New MOQ is not shown on a changed reorder line",
      severity: "high",
      status: "open",
      steps: "Open order NW-1042 → Reorder → look at the Colombia Huila line.",
      expected: "Previous and new MOQ are both shown.",
      actual: "Only the previous MOQ is shown; the new 30kg MOQ is missing.",
      ownerName: "Frontend",
      createdById: user.id,
    },
  });
  await db.defect.create({
    data: {
      requestId: reorder.id,
      title: "Reorder button label missing on narrow screens",
      severity: "low",
      status: "fixed",
      steps: "Resize the order detail page below 360px.",
      expected: "The Reorder action stays visible.",
      actual: "The label is clipped.",
      ownerName: "UX",
      createdById: user.id,
      resolvedAt: new Date(NOW - 1000 * 60 * 60),
    },
  });

  // Stakeholder link with one recorded decision.
  const shareToken = "demo-share-northwind-2026";
  const shareLink = await db.stakeholderLink.create({
    data: {
      ...shareTokenColumns(shareToken),
      companyId: company.id,
      requestId: reorder.id,
      expiresAt: new Date(NOW + 14 * 24 * 60 * 60 * 1000),
    },
  });
  await db.stakeholderFeedback.create({
    data: {
      requestId: reorder.id,
      linkId: shareLink.id,
      name: "Maya Naidoo",
      email: "maya@northwind.test",
      decision: "CHANGES_REQUESTED",
      comment:
        "Please make sure the reorder review also shows the new MOQ, not only the new price.",
      createdAt: new Date(NOW - 1000 * 60 * 60 * 4),
    },
  });

  /* ---- Artwork approvals: further along the pipeline ---------------------- */

  await db.brd.create({
    data: {
      requestId: artwork.id,
      narrative:
        "Every print run needs a signed-off artwork version. Today approvals happen over WhatsApp and versions get mixed up. This change gives operations a queue with an audit trail, so any artwork on a print run can be traced to the version that was approved.",
      gherkin: `Feature: Artwork approvals
  Scenario: Approve an artwork version
    Given an artwork is submitted for approval
    When operations approve the version
    Then the version is locked and recorded in the audit trail
    And the linked print run can proceed`,
      acceptanceCriteria: JSON.stringify([
        "Operations see a queue of artworks waiting for approval.",
        "Approving a version locks it and records who approved it and when.",
        "Rejecting a version requires a reason and returns it to the submitter.",
        "Every print run links to the exact artwork version that was approved.",
      ]),
      devOpsNotes: JSON.stringify([
        "Artwork files move to object storage with a lifecycle rule; no other infrastructure change.",
      ]),
      model: "deepseek-flash",
    },
  });
  await db.uxCheck.create({
    data: {
      requestId: artwork.id,
      classifiedType: "FEATURE",
      reproduced: false,
      summary: "Feature. No approval queue exists in the current code snapshot.",
      steps: JSON.stringify(["Checked admin routes: orders exist, artwork approvals do not."]),
      screenshots: "[]",
    },
  });
  await db.plan.create({
    data: {
      requestId: artwork.id,
      summary: "Add an approvals queue, lock approved versions and link them to print runs.",
      steps: JSON.stringify([
        "Add artwork version states and transitions with an audit row per change.",
        "Build the operations queue and detail screen using existing table and status components.",
        "Lock approved versions and expose the approved version on the print run record.",
      ]),
      files: JSON.stringify([
        "src/app/admin/artworks/**",
        "src/lib/artwork/states.ts",
        "tests/artwork-approval.spec.ts",
      ]),
    },
  });
  await db.requirementImpact.create({
    data: {
      requestId: artwork.id,
      summary: "Adds one new requirements group for artwork approvals; no existing requirement changes.",
      related: JSON.stringify([]),
      drafts: JSON.stringify([
        {
          op: "new",
          category: "backend",
          title: "Artwork versions are locked once approved",
          filePath: "requirements/backend/REQ-a7c31e02.feature",
          body: "Feature: Lock approved artwork\n  Scenario: Approval locks the version\n    Given an artwork version is submitted\n    When operations approve it\n    Then the version cannot be edited",
          codeAreas: ["src/lib/artwork/states.ts"],
        },
      ]),
    },
  });
  await db.productDecision.create({
    data: {
      requestId: artwork.id,
      decision: "NOW",
      rationale:
        "Print-run delays caused by lost approvals are costing operations time every week. The change reuses existing components and has no dependency on other work.",
      value: 4,
      risk: 2,
      confidence: 4,
      dependencies: JSON.stringify(["Object storage lifecycle rule for artwork files"]),
      model: "deepseek-flash",
      portfolioRank: 1,
      validatedById: user.id,
      validatedAt: new Date(NOW - 1000 * 60 * 60 * 8),
    },
  });
  await db.approval.create({
    data: {
      requestId: artwork.id,
      userId: user.id,
      decision: "ACCEPTED",
      note: "Approved after checking the state rules with operations.",
      createdAt: new Date(NOW - 1000 * 60 * 60 * 9),
    },
  });

  const artworkCriteria = [
    "Operations see a queue of artworks waiting for approval.",
    "Approving a version locks it and records who approved it and when.",
    "Rejecting a version requires a reason and returns it to the submitter.",
    "Every print run links to the exact artwork version that was approved.",
  ];
  const artworkStorySpecs = [
    ["ART-1", "Approval queue for operations", "operations user", "see every artwork waiting for approval", "nothing gets lost in chat", artworkCriteria[0]],
    ["ART-2", "Approve and lock a version", "operations lead", "approve a version and lock it", "the approved file cannot change afterwards", artworkCriteria[1]],
    ["ART-3", "Reject with a reason", "operations lead", "reject a version with a reason", "the submitter knows what to fix", artworkCriteria[2]],
    ["ART-4", "Link the approved version to the print run", "production planner", "see the approved version on the print run", "we print the right file", artworkCriteria[3]],
  ] as const;
  const artworkStories = [];
  for (const [key, title, asA, iWant, soThat, criterion] of artworkStorySpecs) {
    const order = artworkStorySpecs.findIndex((s) => s[0] === key);
    artworkStories.push(
      await db.story.create({
        data: {
          companyId: company.id,
          requestId: artwork.id,
          key,
          title,
          asA,
          iWant,
          soThat,
          size: order === 0 ? "S" : "M",
          points: order === 0 ? 3 : 5,
          confidence: "high",
          acceptance: JSON.stringify([criterion]),
          qaRules: JSON.stringify([
            {
              criterion,
              given: "the user is signed in with the right role",
              when: "they complete the action",
              then: "the expected result is visible and recorded",
            },
          ]),
          playwright: `test("${title}", async ({ page }) => {\n  await page.goto("/admin/artworks");\n  await expect(page.getByText("${key}")).toBeVisible();\n});`,
          status: "approved",
          sortOrder: order,
        },
      })
    );
  }

  for (const [kind, title, source] of [
    [
      "process",
      "Artwork approval process",
      `flowchart LR
  A[Submitter uploads artwork] --> B[Submitted]
  B --> C{Operations review}
  C -- Approve --> D[Locked version]
  C -- Reject --> E[Returned with reason]
  D --> F[Print run links to version]`,
    ],
    [
      "state",
      "Artwork states",
      `stateDiagram-v2
  [*] --> Draft
  Draft --> Submitted: submit
  Submitted --> Approved: approve
  Submitted --> Rejected: reject with reason
  Rejected --> Draft: resubmit
  Approved --> [*]`,
    ],
  ] as const) {
    await db.diagram.create({
      data: {
        companyId: company.id,
        requestId: artwork.id,
        kind,
        title,
        source,
        model: "deepseek-flash",
      },
    });
  }

  const beforeRun = await db.validationRun.create({
    data: {
      companyId: company.id,
      requestId: artwork.id,
      storyId: artworkStories[1].id,
      phase: "before",
      url: "https://storefront.example.com/admin/artworks",
      scenario: "Approve and lock a version",
      status: "failed",
      detail: "No approvals route exists in the baseline build.",
      steps: JSON.stringify(["Open /admin/artworks", "Expected the approvals queue", "Not found"]),
      startedAt: new Date(NOW - 1000 * 60 * 90),
      finishedAt: new Date(NOW - 1000 * 60 * 89),
    },
  });
  const afterRun = await db.validationRun.create({
    data: {
      companyId: company.id,
      requestId: artwork.id,
      storyId: artworkStories[1].id,
      phase: "after",
      url: "https://preview-approvals.example.com/admin/artworks",
      scenario: "Approve and lock a version",
      status: "passed",
      detail: "Queue loaded; approving ART-2 locked the version and recorded the approver.",
      steps: JSON.stringify([
        "Open /admin/artworks",
        "Queue shows ART-1 to ART-4",
        "Approve ART-2; status becomes Approved and locked",
      ]),
      startedAt: new Date(NOW - 1000 * 60 * 60),
      finishedAt: new Date(NOW - 1000 * 60 * 59),
    },
  });
  await db.validationEvidence.create({
    data: {
      companyId: company.id,
      requestId: artwork.id,
      storyId: artworkStories[1].id,
      beforeRunId: beforeRun.id,
      afterRunId: afterRun.id,
      verdict: "PASS",
      note: "Approval locks the version and records the approver.",
      approvedById: user.id,
      approvedAt: new Date(NOW - 1000 * 60 * 55),
      createdAt: new Date(NOW - 1000 * 60 * 58),
    },
  });

  const ticketSpecs = [
    ["product", "SHOP-401", "Artwork approvals for print runs"],
    ["design", "SHOP-402", "Approval queue and detail design"],
    ["backend", "SHOP-403", "Artwork state machine and audit rows"],
    ["frontend", "SHOP-404", "Build the approval queue"],
  ] as const;
  for (const [kind, issueKey, title] of ticketSpecs) {
    await db.deliveryTicket.create({
      data: {
        requestId: artwork.id,
        kind,
        parentKey: kind === "product" ? null : "SHOP-401",
        issueKey,
        url: `https://northwind.atlassian.net/browse/${issueKey}`,
        title,
        body: `Delivery ticket for ${title}.`,
        status: "created",
      },
    });
  }

  const artworkUat = {
    intro: "Business acceptance for artwork approvals. All four scenarios passed.",
    scenarios: artworkCriteria.map((criterion, index) => ({
      id: `ac-${index + 1}`,
      criterion,
      title: [
        "Operations approval queue",
        "Approving locks the version",
        "Rejecting requires a reason",
        "Print run links to approved version",
      ][index],
      steps: [
        "Sign in with operations access.",
        "Open Admin → Artwork approvals.",
        "Perform the action the criterion describes and record the result.",
      ],
      expected: criterion,
      data: "Operations test account and sample artwork.",
      status: "passed",
      notes: "Verified against the preview build.",
      testedBy: "Alex Meyer",
      testedAt: new Date(NOW - 1000 * 60 * 60 * 4).toISOString(),
    })),
  };
  const artworkBusinessCase = {
    ...reorderBusinessCase,
    problem:
      "Artwork sign-off happens over WhatsApp. Versions get mixed up and operations cannot prove which artwork was approved for a print run.",
    recommendation:
      "Proceed with the in-product approval queue. It reuses existing tables and status components, and locks approved versions so the print run always points at the approved file.",
    successMeasures: [
      "Every print run links to an approved artwork version.",
      "Approval records who approved, and when.",
      "All four UAT scenarios pass.",
    ],
  };
  const artworkChangePack = {
    ...reorderChangePack,
    audience: "Operations, production planners and the studio team who submit artwork.",
    userGuide: [
      "# Approving artwork in the portal",
      "",
      "## What changed",
      "Artwork approvals now happen in the portal instead of WhatsApp. Approved versions are locked and print runs link to the exact approved file.",
      "",
      "## How to use it",
      "1. Open Admin → Artwork approvals to see everything waiting.",
      "2. Open a version to review the file and its history.",
      "3. Approve to lock the version, or reject with a reason so the studio can fix it.",
      "4. Production planners see the approved version on the print run.",
    ].join("\n"),
  };
  for (const [kind, payload] of [
    ["business-case", artworkBusinessCase],
    ["uat-pack", artworkUat],
    ["change-pack", artworkChangePack],
  ] as const) {
    await db.requestArtefact.create({
      data: {
        requestId: artwork.id,
        kind,
        payload: JSON.stringify(payload),
        model: "deepseek-flash",
        status: "ready",
      },
    });
  }

  /* ---- Releases, knowledge, requirements, activity ------------------------ */

  const release = await db.release.create({
    data: {
      companyId: company.id,
      projectId: project.id,
      version: "2026.12.1",
      summary:
        "Wholesale reorder and artwork approvals, with a new validation and UAT trail.",
      publishedAt: new Date(NOW - 1000 * 60 * 60 * 20),
      ticketLinks: JSON.stringify([
        {
          requestId: artwork.id,
          prUrl: null,
          title: "Artwork approvals for print runs",
        },
      ]),
    },
  });
  for (const [audience, body] of [
    [
      "user",
      "## Wholesale reorder\n\nYou can now repeat a past wholesale order from the portal. Current tier pricing and MOQ are shown before you confirm, and discontinued lines are explained instead of blocking the order.\n\n## Artwork approvals\n\nPrint runs now link to the exact artwork version that was approved.",
    ],
    [
      "technical",
      "### Added\n- Wholesale reorder review step with re-pricing against the pricing service.\n- Artwork approval queue and version lock with audit rows.\n- Validation and UAT artefacts on the request page.\n\n### Changed\n- Print run records now reference the approved artwork version.",
    ],
    [
      "internal",
      "Scope: reorder flow and artwork approvals. QA evidence sealed for artwork approvals; reorder has one open high defect on the MOQ display. Risks: stockist adoption depends on the walkthrough.",
    ],
  ] as const) {
    await db.releaseNote.create({ data: { releaseId: release.id, audience, body } });
  }

  const knowledgeItems = [
    [
      "note",
      "Pricing rules",
      "Wholesale tiers move with the harvest. A stockist's tier is set by the total volume on the order, and MOQ is checked per line after the tier is applied.",
    ],
    [
      "note",
      "Artwork approval policy",
      "Only operations leads can approve artwork. A rejected version must carry a reason so the studio can resubmit without guessing.",
    ],
    [
      "document",
      "Brand voice notes",
      "Warm and practical. Talk about lots, harvests and roast profiles. Never claim a price is fixed for the season.",
    ],
  ] as const;
  for (const [kind, title, content] of knowledgeItems) {
    await db.knowledgeItem.create({
      data: { companyId: company.id, kind, title, content, createdById: user.id },
    });
  }
  for (const [kind, title, content] of [
    [
      "design-rule",
      "Reorder review uses plain tables",
      "Keep price-change summaries in the existing table style; no new card component.",
    ],
    [
      "copy-rule",
      "Errors explain what changed",
      "When a line is removed or re-priced, say what changed and why in the same sentence.",
    ],
  ] as const) {
    await db.companyAsset.create({
      data: { companyId: company.id, kind, title, content, createdById: user.id },
    });
  }

  const requirementDocs = [
    [
      "ux",
      "REQ-3fa9c2b1",
      "Checkout keeps the basket visible on every step",
      "Feature: Checkout keeps the basket visible\n\n  Scenario: Basket summary on the payment step\n    Given I am at any checkout step\n    Then the basket summary is visible without scrolling\n    And the total matches the server-calculated total",
      "requirements/ux/REQ-3fa9c2b1.feature",
    ],
    [
      "backend",
      "REQ-9b2e4d70",
      "Wholesale tier pricing is applied at checkout",
      "Feature: Wholesale tier pricing\n\n  Scenario: Stockist tier applied\n    Given a stockist with tier 2 pricing\n    When they check out\n    Then each line uses the tier 2 price",
      "requirements/backend/REQ-9b2e4d70.feature",
    ],
    [
      "ux",
      "REQ-5c81d0aa",
      "Order detail shows delivery address and artwork",
      "Feature: Order detail\n\n  Scenario: Stockist opens a past order\n    Given the stockist has a past order\n    Then the delivery address and artwork are visible",
      "requirements/ux/REQ-5c81d0aa.feature",
    ],
  ] as const;
  for (const [category, reqId, title, body, filePath] of requirementDocs) {
    await db.requirementDoc.create({
      data: {
        companyId: company.id,
        repo: "northwind/storefront",
        reqId,
        category,
        title,
        body,
        filePath,
      },
    });
  }

  await db.promptRun.create({
    data: {
      companyId: company.id,
      requestId: reorder.id,
      role: "ba",
      prompt: "Outline the business rules for reordering a past order at current tier pricing.",
      output:
        "1. A reorder reads the past order lines and re-prices each line at the stockist's current tier.\n2. MOQ is checked per line after the tier is applied.\n3. Discontinued lines are removed with a reason and do not block the order.\n4. The new order copies delivery address and artwork from the original.",
      status: "done",
      model: "deepseek-flash",
      createdById: user.id,
      finishedAt: new Date(NOW - 1000 * 60 * 30),
    },
  });

  const runSpecs = [
    [reorder.id, "ba", "done", "Drafting the BRD", "deepseek-flash", 50],
    [reorder.id, "ux", "done", "UX check", "deepseek-flash", 48],
    [reorder.id, "product", "done", "Decomposing into stories", "deepseek-flash", 40],
    [artwork.id, "ba", "done", "Validating the artwork states", "deepseek-flash", 26],
    [artwork.id, "frontend", "done", "Building the approval queue", "deepseek-flash", 20],
    [artwork.id, "qa", "done", "Acceptance regression", "deepseek-flash", 12],
  ] as const;
  for (const [requestId, role, status, step, model, minutesAgo] of runSpecs) {
    await db.agentRun.create({
      data: {
        requestId,
        role,
        status,
        step,
        model,
        startedAt: new Date(NOW - minutesAgo * 60 * 1000),
        finishedAt: new Date(NOW - minutesAgo * 60 * 1000 + 45000),
      },
    });
  }
  for (const [requestId, stage, message] of [
    [reorder.id, "ux_check", "Classified as FEATURE; scoped against the order detail screen."],
    [reorder.id, "brd", "BRD drafted with 5 acceptance criteria."],
    [reorder.id, "impact", "2 related requirements reviewed; 1 draft prepared."],
    [artwork.id, "approval", "BRD accepted by Alex Meyer."],
    [artwork.id, "team", "8 specialist handoffs validated."],
    [artwork.id, "delivery", "Marked ready for development."],
  ] as const) {
    await db.pipelineEvent.create({
      data: { requestId, stage, message },
    });
  }

  const teammate = await db.user.create({
    data: {
      email: "sam@northwind.test",
      name: "Sam Dlamini",
      passwordHash,
    },
  });
  await db.membership.create({
    data: { userId: teammate.id, companyId: company.id, role: "COLLABORATOR" },
  });

  console.log("Seeded video demo:");
  console.log(`  company ${company.name} (${company.slug})`);
  console.log(`  login  ${DEMO.email} / ${DEMO.password}`);
  console.log(`  request ${reorder.title}`);
  console.log(`  request ${artwork.title}`);
}

void main().finally(() => db.$disconnect());
