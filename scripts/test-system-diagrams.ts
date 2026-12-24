/**
 * Unit test for baseline Sync UML definitions/validation (pure, no DB).
 */

import {
  SYSTEM_DIAGRAM_DEFINITIONS,
  validateSystemDiagram,
} from "../src/lib/system-diagram-definitions";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

const valid: Array<{ kind: string; label: string; source: string }> = [
  {
    kind: "context",
    label: "System context",
    source: "flowchart LR\n U[User] --> APP[Next.js app]\n A[Admin] --> APP\n APP --> DB[(PostgreSQL)]",
  },
  {
    kind: "usecase",
    label: "Use cases",
    source: 'flowchart LR\n R1(["Visitor"])\n UC1["Home (/)" ]\n R1 --> UC1',
  },
  {
    kind: "component",
    label: "Components",
    source: 'flowchart TD\n APP["repo"]\n M1["lib (2 files)"]\n APP --> M1',
  },
  {
    kind: "class",
    label: "Class model",
    source: "classDiagram\n class Order {\n +string id\n }\n class Item {\n +string id\n }\n Order --> Item : items",
  },
  {
    kind: "erd",
    label: "Data model (ERD)",
    source: 'erDiagram\n ORDER ||--o{ ITEM : "contains"',
  },
  {
    kind: "api",
    label: "API routes",
    source: 'flowchart LR\n CLIENT[Browser / UI] --> API[All API route handlers]\n API --> E1["GET /api/orders"]\n API --> DB[(PostgreSQL)]',
  },
  {
    kind: "sequence",
    label: "Sequence - /checkout",
    source: "sequenceDiagram\n actor User\n participant UI as Web UI\n participant PAGE as Route handler / page\n participant DB as PostgreSQL\n User->>UI: Open /checkout\n UI->>PAGE: Render Checkout\n PAGE->>DB: Query\n DB-->>PAGE: Rows\n PAGE-->>UI: Render screen\n UI-->>User: Show Checkout",
  },
  {
    kind: "ui-state",
    label: "UI state machine",
    source: "stateDiagram-v2\n [*] --> R1Default\n R1Default --> S1: Open dialog\n S1 --> R1Default: close / reset\n R1Default --> [*]",
  },
  {
    kind: "workflow",
    label: "Workflow states",
    source: "stateDiagram-v2\n state OrderStatus {\n [*] --> NEW\n NEW --> PAID\n }\n",
  },
  {
    kind: "deployment",
    label: "Deployment",
    source: "flowchart LR\n Browser[Browser] --> Edge[Hosting / edge]\n Edge --> Web[\"Next.js server\"]\n Web --> ORM[Prisma]\n ORM --> DB[(PostgreSQL)]",
  },
];

console.log("baseline system diagram definitions\n");
check(
  "every baseline kind has a definition",
  Object.keys(SYSTEM_DIAGRAM_DEFINITIONS).length === 10 &&
    Object.values(SYSTEM_DIAGRAM_DEFINITIONS).every((value) => value.length > 20)
);
for (const diagram of valid) {
  const result = validateSystemDiagram(diagram);
  check(`${diagram.kind} valid sample passes`, result.ok, result.reason);
}

check("unknown kinds are rejected", !validateSystemDiagram({ kind: "bogus", label: "x", source: "flowchart TD\nA-->B" }).ok);
check("sequence cannot be a flowchart", !validateSystemDiagram({ kind: "sequence", label: "Sequence", source: "flowchart TD\nA-->B\nB-->C" }).ok);
check("ERD needs cardinality", !validateSystemDiagram({ kind: "erd", label: "ERD", source: "erDiagram\nORDER" }).ok);
check("API map needs real routes", !validateSystemDiagram({ kind: "api", label: "API", source: 'flowchart LR\nCLIENT[UI] --> API[API]\nAPI --> E1["route"]' }).ok);
check("deployment needs Browser, Prisma and data store", !validateSystemDiagram({ kind: "deployment", label: "Deployment", source: "flowchart LR\nA-->B\nB-->C" }).ok);
check("unsafe active content is rejected", !validateSystemDiagram({ kind: "context", label: "System context", source: "flowchart LR\nA[<script>alert(1)</script>]-->B[(DB)]" }).ok);

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: baseline Sync UMLs meet their per-kind definitions.");
