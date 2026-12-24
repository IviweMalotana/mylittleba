/**
 * Unit test for the diagram suite — kinds, deterministic fallbacks, Mermaid
 * validation, normalization and the builder/PR notes. Pure logic; no DB/network.
 *
 * Run: npx tsx scripts/test-diagrams.ts
 */

import {
  DIAGRAM_KINDS,
  DIAGRAM_SPECS,
  diagramLabel,
  diagramNotes,
  fallbackDiagrams,
  mentionsProjectTooling,
  normalizeDiagramDrafts,
  sanitizeDiagramSource,
  validateDiagramDraft,
  type DiagramInput,
} from "../src/lib/agents/diagrams";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ✅ ${name}`);
  else {
    failures++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const input: DiagramInput = {
  title: "Add CSV export to orders",
  description: "Let stakeholders export the orders list.",
  acceptanceCriteria: ["Export button visible", "CSV contains every column"],
  steps: ["Add export route", "Add button", "Test permissions"],
  components: ["Button", "OrdersTable"],
  screens: ["Orders list"],
  integrations: ["Payments provider"],
};

console.log("\ndiagrams\n");

console.log("kinds");
check("twelve diagram kinds", DIAGRAM_KINDS.length === 12, `${DIAGRAM_KINDS.length}`);
check("kinds are unique", new Set(DIAGRAM_KINDS).size === DIAGRAM_KINDS.length);
check(
  "kinds cover the BA diagram catalogue",
  [
    "process",
    "journey",
    "bpmn",
    "state",
    "sequence",
    "erd",
    "class",
    "architecture",
    "org",
    "capability",
    "mindmap",
    "cross-org",
  ].every((k) => DIAGRAM_KINDS.includes(k as never))
);
check("every kind has a label and step", DIAGRAM_SPECS.every((s) => s.label && s.step));
check("diagramLabel maps a known kind", diagramLabel("bpmn") === "BPMN lanes");
check("diagramLabel maps an org chart", diagramLabel("org") === "Org chart");
check("diagramLabel passes through unknown kinds", diagramLabel("network") === "network");

console.log("\nfallbacks");
const fallbacks = fallbackDiagrams(input);
const byKind = (kind: string) => fallbacks.find((d) => d.kind === kind)!;
check("one fallback per kind", fallbacks.length === DIAGRAM_SPECS.length);
check(
  "fallbacks keep the canonical kind order",
  fallbacks.every((d, i) => d.kind === DIAGRAM_SPECS[i].kind)
);
check(
  "every fallback starts with a valid Mermaid root",
  fallbacks.every((d, i) => d.source.startsWith(DIAGRAM_SPECS[i].root))
);
check("process fallback uses the plan steps", byKind("process").source.includes("Add export route"));
check("process fallback includes a rework loop", /rework|Fix and retest/i.test(byKind("process").source));
check("journey fallback uses the journey root", byKind("journey").source.startsWith("journey"));
check("journey fallback has scored sections", /section Discover/.test(byKind("journey").source) && /: 3: User/.test(byKind("journey").source));
check("BPMN fallback has swimlanes", (byKind("bpmn").source.match(/subgraph/g) ?? []).length >= 3);
check("state fallback ends at the terminal state", byKind("state").source.includes("--> [*]"));
check("sequence fallback has actors and responses", byKind("sequence").source.includes("participant") && /-->>/.test(byKind("sequence").source));
check("ERD fallback declares entities and cardinality", byKind("erd").source.includes("||--o{"));
check("class fallback declares classes", byKind("class").source.includes("class Request"));
check("architecture fallback uses real components", byKind("architecture").source.includes("OrdersTable"));
check("architecture fallback uses integrations", byKind("architecture").source.includes("Payments provider"));
check("org fallback names the sponsor and teams", /sponsor/i.test(byKind("org").source) && /Engineering/.test(byKind("org").source));
check("capability fallback groups domains", (byKind("capability").source.match(/subgraph/g) ?? []).length >= 3);
check("mind map fallback has a root and branches", byKind("mindmap").source.startsWith("mindmap") && /root\(\(/.test(byKind("mindmap").source));
check("cross-org fallback names training", /training/i.test(byKind("cross-org").source));
check(
  "titles carry the request",
  fallbacks.every((d) => d.title.includes("Add CSV export to orders"))
);
check(
  "labels are stripped of unsafe characters",
  !fallbacks.some((d) => /[<>|]/.test(d.title))
);
const unsafe = fallbackDiagrams({ ...input, components: ['Bad <script> "component"'] });
check(
  "unsafe component text never reaches the source",
  !unsafe.find((d) => d.kind === "architecture")!.source.includes("<script") &&
    unsafe.find((d) => d.kind === "architecture")!.source.includes("Bad script component")
);
const awkward = fallbackDiagrams({ ...input, title: "Fix (VAT): rounding [v2]" });
check(
  "mind map roots survive parentheses and brackets",
  /root\(\([^()[\]]*\)\)/.test(awkward.find((d) => d.kind === "mindmap")!.source)
);
check(
  "journey titles survive colons",
  !awkward
    .find((d) => d.kind === "journey")!
    .source.split("\n")
    .find((line) => line.trim().startsWith("title "))!
    .includes(":")
);

console.log("\nsanitising model output");
check("rejects HTML", sanitizeDiagramSource("<script>alert(1)</script>") === null);
check("rejects javascript: URLs", sanitizeDiagramSource("flowchart TD\nA[javascript:alert(1)]") === null);
check("rejects non-Mermaid text", sanitizeDiagramSource("Here is a diagram!") === null);
check("accepts a valid flowchart", sanitizeDiagramSource("flowchart TD\nA-->B") === "flowchart TD\nA-->B");
check("strips mermaid fences", sanitizeDiagramSource("```mermaid\nflowchart TD\nA-->B\n```") === "flowchart TD\nA-->B");
check("accepts state diagrams", Boolean(sanitizeDiagramSource("stateDiagram-v2\n[*] --> A")));
check("accepts ER diagrams", Boolean(sanitizeDiagramSource("erDiagram\nA ||--o{ B : has")));
check("accepts journey diagrams", Boolean(sanitizeDiagramSource("journey\n  section A\n    Step: 3: User")));
check("accepts mind maps", Boolean(sanitizeDiagramSource("mindmap\n  root((Scope))\n    Branch")));
check("caps very long sources", (sanitizeDiagramSource("flowchart TD\n" + "A-->B\n".repeat(3000)) ?? "").length <= 8000);

console.log("\nproject tooling guard");
check("GitHub/Jira are detected as project tooling", mentionsProjectTooling("participant Jira") && mentionsProjectTooling("GitHub Repo CI"));
check("ordinary application wording is not flagged", !mentionsProjectTooling("participant Checkout and Delivery Formatter"));
check("participant is not mistaken for CI", !/\bCI\b/.test("participant"));

console.log("\nper-kind definitions");
check("sequence must be a sequenceDiagram", !validateDiagramDraft("sequence", "flowchart TD\nA-->B").ok);
check("valid sequence passes", validateDiagramDraft("sequence", "sequenceDiagram\nactor User\nparticipant UI\nUser->>UI: go\nUI-->>User: done").ok);
check("sequence without responses fails", !validateDiagramDraft("sequence", "sequenceDiagram\nparticipant A\nparticipant B\nA->>B: call").ok);
check("ERD needs cardinality", !validateDiagramDraft("erd", "erDiagram\nA ||--o{ B : has").ok === false);
check("ERD with cardinality passes", validateDiagramDraft("erd", "erDiagram\nA ||--o{ B : has").ok);
check("class needs classes and relations", !validateDiagramDraft("class", "flowchart TD\nA-->B").ok);
check("state needs initial marker and transitions", !validateDiagramDraft("state", "stateDiagram-v2\nA-->B").ok);
check("journey needs sections and scores", !validateDiagramDraft("journey", "journey\n  title x").ok);
check("mindmap needs root((...))", !validateDiagramDraft("mindmap", "mindmap\n  A").ok);
check("tooling is rejected unless allowed", !validateDiagramDraft("architecture", "flowchart LR\n UI-->GH[GitHub CI]\n UI-->J[Jira]").ok);
check("tooling allowed when explicitly requested", validateDiagramDraft("architecture", "flowchart LR\n UI-->GH[GitHub CI]\n UI-->J[Jira]", "", { allowTooling: true }).ok);
check("ungrounded generic diagram is rejected", !validateDiagramDraft("process", "flowchart TD\nA[Start]-->B[Do thing]\nB-->C[Done]", "", { groundingTerms: ["checkout", "delivery"] }).ok);
check("grounded diagram passes", validateDiagramDraft("process", "flowchart TD\nA[Checkout]-->B[Delivery]\nB-->C[Done]", "", { groundingTerms: ["checkout", "delivery"] }).ok);
check("every catalogue kind has a definition", DIAGRAM_SPECS.every((s) => typeof s.definition === "string" && s.definition.length > 20));

console.log("\nnormalizeDiagramDrafts");
const filled = normalizeDiagramDrafts({ diagrams: [{ kind: "process", title: "Custom", source: "flowchart TD\nX-->Y\nY-->Z", notes: "custom" }] }, input);
check("always returns one diagram per kind", filled.length === DIAGRAM_SPECS.length);
check("uses the model's valid diagram", filled[0].source.includes("X-->Y") && filled[0].title === "Custom");
check("fills missing kinds from fallbacks", filled.slice(1).every((d) => d.source.length > 0));
const bad = normalizeDiagramDrafts({ diagrams: [{ kind: "state", title: "Bad", source: "<script>x</script>" }] }, input);
check("replaces an invalid model diagram with the fallback", bad.find((d) => d.kind === "state")!.source.startsWith("stateDiagram-v2"));
const duplicates = normalizeDiagramDrafts(
  { diagrams: [{ kind: "state", source: "stateDiagram-v2\n[*] --> A" }, { kind: "state", source: "stateDiagram-v2\n[*] --> B" }] },
  input
);
check("keeps one diagram per kind", duplicates.filter((d) => d.kind === "state").length === 1);
check("tolerates a missing diagrams array", normalizeDiagramDrafts({}, input).length === DIAGRAM_SPECS.length);
check("tolerates a null response", normalizeDiagramDrafts(null, input).length === DIAGRAM_SPECS.length);

console.log("\ndiagramNotes");
const notes = diagramNotes(fallbacks);
check("includes every label", DIAGRAM_SPECS.every((s) => notes.includes(s.label)));
check("wraps sources in mermaid fences", (notes.match(/```mermaid/g) ?? []).length === DIAGRAM_SPECS.length);
check("includes the source", notes.includes("flowchart TD"));
check("empty input yields empty notes", diagramNotes([]) === "");

console.log("");
if (failures > 0) {
  console.error(`FAILED: ${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log("PASSED: twelve BA diagram kinds, safe Mermaid, fallbacks and notes behave correctly.");
