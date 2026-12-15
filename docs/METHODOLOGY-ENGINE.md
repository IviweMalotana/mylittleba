# MyLittleBA Methodology Engine — Deep Plan

**Status:** architecture and product plan  
**Date:** 2026-12-01  
**Related:** [Curriculum](./learning/CURRICULUM.md) · [Phase 2 roadmap](./PHASE-2-ROADMAP.md)

## 1. The shift

Do not make MyLittleBA a course platform first. Make it a **methodology-driven BA
operating system**.

The user selects the standards and delivery methods their organisation follows:

- analysis: BABOK, IREB, BCS, IQBBA;
- delivery: Scrum, Kanban, SAFe, hybrid/PRINCE2;
- product: Lean UX, Double Diamond, JTBD;
- quality: BDD, ISTQB;
- governance: none, PMBOK, PRINCE2, TOGAF.

MyLittleBA then changes:

- the questions it asks;
- the artefacts it requires;
- the gates it enforces;
- the terminology it uses;
- the quality checks it applies;
- the Jira ticket structure;
- the evidence it records;
- the prompts sent to DeepSeek;
- the reports a manager or auditor can export.

Learning content later explains *why* a technique exists. The process comes
first.

## 2. Product principle

> A methodology is not a document. It is a set of executable expectations.

Each framework becomes a **process pack** containing:

1. stage definitions;
2. required artefacts;
3. gates and approvers;
4. roles/RACI;
5. question packs;
6. templates;
7. quality checks;
8. terminology;
9. evidence rules;
10. prompt instructions;
11. reporting fields;
12. pricing tier.

## 3. Selection model

The company chooses a **methodology stack**, not one monolithic method.

```json
{
  "analysis": "babok",
  "delivery": "scrum",
  "product": "leanux",
  "quality": "bdd",
  "governance": "none"
}
```

Why a stack:

- a bank may use BABOK + PRINCE2 + BDD + PMBOK governance;
- a startup may use IREB + Scrum + Lean UX + BDD;
- a consultancy may switch per client;
- a regulated team may add TOGAF and audit evidence.

The resolved blueprint is pinned to each request so later changes do not rewrite
history.

## 4. Framework catalogue

### 4.1 Analysis frameworks

| Key | Framework | Signature artefacts | Gates |
| --- | --- | --- | --- |
| `babok` | IIBA BABOK v3 | stakeholder map, business analysis plan, requirements traceability, business rules catalogue | context confirmed, requirements approved, traceability complete |
| `ireb` | IREB CPRE | requirements specification, glossary, traceability matrix, change request | requirements baseline, change approved |
| `bcs` | BCS BA | business case, stakeholder analysis, requirements document | business approval, solution approval |
| `iqbba` | IQBBA | business analysis plan, solution scope, requirements structure | scope agreed, requirements accepted |
| `agileba` | APMG AgileBA | agile BA approach, stakeholder map, backlog-ready requirements | approach agreed, backlog ready |

### 4.2 Delivery frameworks

| Key | Framework | Signature artefacts | Gates |
| --- | --- | --- | --- |
| `scrum` | Scrum | product backlog, sprint goal, definition of ready, definition of done, increment | backlog refined, sprint review |
| `kanban` | Kanban | flow policy, WIP limits, service-level expectations, cycle-time report | ready, flow review |
| `safe` | SAFe | epic hypothesis, WSJF, features, enablers, PI objectives | lean portfolio, PI planning |
| `hybrid` | Hybrid / stage-gate | stage plan, decision log, dependency map, release gate | stage boundary, release approval |
| `less` | LeSS | requirement areas, team backlog, overall retrospective | requirement areas agreed, overall retro |

### 4.3 Product and UX frameworks

| Key | Framework | Signature artefacts | Gates |
| --- | --- | --- | --- |
| `leanux` | Lean UX | problem statement, hypothesis, experiment, usability findings | problem validated, solution validated |
| `double-diamond` | Double Diamond | discover/define/develop/deliver evidence | discovery complete, definition approved |
| `jtbd` | Jobs to Done | job map, outcome statements, opportunity scores | job validated |
| `design-thinking` | Design Thinking | empathy map, point of view, prototype test | problem framed, prototype tested |

### 4.4 Quality frameworks

| Key | Framework | Signature artefacts | Gates |
| --- | --- | --- | --- |
| `bdd` | BDD / example mapping | feature files, example map, acceptance tests | examples agreed, acceptance passed |
| `istqb` | ISTQB | test plan, test conditions, coverage matrix, defect report | test strategy approved, exit criteria met |
| `six-sigma` | Six Sigma / DMAIC | DMAIC charter, measurement plan, root cause, control plan | baseline measured, control plan approved |

### 4.5 Governance frameworks

| Key | Framework | Signature artefacts | Gates |
| --- | --- | --- | --- |
| `none` | Lightweight | decision log, risk list | approval |
| `pmbok` | PMBOK | charter, scope statement, WBS, risk register, stakeholder register, quality plan | charter, scope baseline, stage gate |
| `prince2` | PRINCE2 | business case, PID, stage plan, risk register, lessons log | initiation, stage boundary |
| `togaf` | TOGAF | architecture vision, business architecture, roadmap | architecture review |
| `itil` | ITIL 4 | service value chain, SLA, change enablement, incident review | change approved, service accepted |

## 5. How methodology changes the pipeline

| MyLittleBA stage | What changes |
| --- | --- |
| Request intake | required fields and problem framing per framework |
| Discovery | question pack, stakeholder map, decision log, evidence requirements |
| Analysis | current/future state, modelling technique, business rules |
| BRD | required sections, Gherkin rules, NFR categories, traceability |
| Impact | which requirement links and dependencies are mandatory |
| Plan | slicing method, estimation, risk, WBS or backlog format |
| Jira | issue types, hierarchy, fields, definition of ready |
| Build | technical constraints, ADR/decision record, migration notes |
| QA | acceptance method, test levels, evidence, exit criteria |
| Release | release notes, change record, approval, audit pack |
| Close | lessons learned, benefits, traceability archive |

### Example: same request, different stacks

**Startup — IREB + Scrum + BDD + Lean UX**

- interview → problem statement → hypothesis
- example map → Gherkin
- story sliced vertically
- Definition of Ready + Definition of Done
- Playwright acceptance + screenshot

**Bank — BABOK + PRINCE2 + ISTQB + PMBOK governance**

- stakeholder register → business case → PID
- requirements specification + traceability matrix
- risk register + stage plan
- test plan + coverage matrix + UAT sign-off
- audit pack + change record + release approval

**Enterprise — BABOK + SAFe + BDD + TOGAF**

- epic hypothesis + WSJF
- architecture vision + business architecture
- feature acceptance + PI objective
- system demo + inspect/adapt
- architecture roadmap update

## 6. Process pack contract

Every pack must be data, not code:

```json
{
  "key": "ireb",
  "category": "analysis",
  "name": "IREB CPRE",
  "version": "1.0.0",
  "tier": "core",
  "summary": "Requirements engineering with explicit traceability.",
  "bestFor": ["regulated", "complex requirements", "outsourced delivery"],
  "terminology": {
    "requirement": "requirement",
    "epic": "requirement set",
    "acceptance": "acceptance criterion"
  },
  "artifacts": [
    { "key": "requirements-specification", "required": true, "stage": "requirements" },
    { "key": "glossary", "required": true, "stage": "requirements" },
    { "key": "traceability-matrix", "required": true, "stage": "requirements" }
  ],
  "gates": [
    { "key": "requirements-baseline", "stage": "requirements", "approver": "BA lead" },
    { "key": "change-approved", "stage": "change", "approver": "product owner" }
  ],
  "stageNotes": {
    "discovery": ["Capture source, decision and assumption for each answer."],
    "requirements": ["Every requirement needs a unique ID and a trace link."],
    "qa": ["Every acceptance criterion maps to at least one test."]
  },
  "promptRules": [
    "Use requirement IDs and trace links.",
    "Separate requirements, assumptions, constraints and business rules.",
    "Do not mark a requirement complete without a verification method."
  ],
  "qualityChecks": [
    "no orphan requirements",
    "no untestable acceptance criteria",
    "glossary covers domain terms"
  ]
}
```

## 7. AI integration

### 7.1 Prompt block

The resolved methodology contributes a compact system block:

```text
The team follows IREB CPRE for analysis, Scrum for delivery, BDD for quality,
and Lean UX for product.
Required artefacts: requirements specification, glossary, traceability matrix.
Required gates: requirements baseline, change approval.
Rules:
- assign a stable ID to every requirement;
- separate assumptions, constraints and business rules;
- every acceptance criterion must map to a verification method;
- do not invent evidence;
- flag missing artefacts explicitly.
```

### 7.2 Agent behaviour

| Agent | Methodology use |
| --- | --- |
| Discovery | question pack, stakeholder roles, decision log |
| BRD | required sections, terminology, AC/NFR rules, traceability |
| Impact | required link types and impact categories |
| Planner | slicing, estimation, risk and dependency format |
| Tickets | issue hierarchy and required fields |
| Builder | decision record, migration/rollback notes |
| Tester | acceptance method, coverage, exit criteria |
| Release | audit pack, change record, approval fields |

### 7.3 Company writing style

Methodology says *what* must be produced; writing style says *how it should
sound*. The company can configure:

- tone: plain, formal, warm, direct, technical;
- person: first, second, third;
- length: concise, standard, detailed;
- reading level: plain-English, business, expert;
- banned phrases;
- preferred terms;
- a sample paragraph that represents the company voice.

The resolved style block is injected into discovery, BRD, planner and release
prompts. It is separate from the free-text company "voice" because it must be
predictable and auditable.

### 7.4 Compliance score

Every request gets a methodology score:

- required artefacts present;
- gate approvals present;
- trace links complete;
- quality checks passed;
- evidence attached;
- exceptions recorded.

The score is not a generic AI grade. It is a checklist against the selected pack.

## 8. UI surfaces

### 8.1 Methodology selector
- analysis framework;
- delivery framework;
- product framework;
- quality framework;
- governance framework;
- preview of what changes;
- premium badge and price;
- “apply to new requests” vs “retrofit existing”.

### 8.2 Process blueprint
- stage-by-stage view;
- required artefacts;
- gates and approvers;
- roles/RACI;
- templates;
- evidence;
- what is included in the current plan.

### 8.3 Request workspace
- methodology badge;
- missing artefacts;
- next gate;
- compliance score;
- “why this is required”;
- one-click create artefact from template;
- approved/locked state.

### 8.4 Manager / auditor view
- gate compliance by project;
- missing evidence;
- exceptions and waivers;
- export audit pack;
- methodology coverage across the team.

### 8.5 Admin
- active packs;
- add/remove packs;
- coverage across workspaces.

## 9. Data model

Add to `Company`:

```prisma
methodologyConfig String @default("{}")
```

Add:

```prisma
model MethodologySnapshot {
  id          String   @id @default(cuid())
  companyId   String
  requestId   String?
  config      String   // JSON selection
  resolved    String   // JSON resolved blueprint
  version     String
  createdAt   DateTime @default(now())
  @@index([companyId])
  @@index([requestId])
}

model ArtifactRequirement {
  id          String   @id @default(cuid())
  requestId   String
  key         String
  stage       String
  required    Boolean  @default(true)
  status      String   @default("missing") // missing | draft | approved | waived
  evidence    String   @default("{}")
  approvedBy  String?
  approvedAt  DateTime?
  @@unique([requestId, key])
}

model GateRecord {
  id          String   @id @default(cuid())
  requestId   String
  key         String
  stage       String
  status      String   @default("pending") // pending | passed | waived | failed
  approverId  String?
  note        String?
  createdAt   DateTime @default(now())
  @@unique([requestId, key])
}
```

Static pack definitions can live in code (`src/lib/methodology/catalog.ts`) for
version one; move to database when customers need custom packs.

## 10. Availability

Every methodology pack is available to every workspace. There are no paid tiers,
entitlements or upgrade prompts.

- Core: BABOK, Scrum, BDD, Lean UX, lightweight governance.
- Premium: IREB, BCS, IQBBA, SAFe, PMBOK, PRINCE2, TOGAF, ISTQB and the
  regulated/audit pack.
- Packs can be combined freely in one stack.

## 11. Rollout

### Phase 0 — Catalog and selection
- static pack catalogue;
- company methodology stack;
- settings UI;
- resolved blueprint;
- request snapshot;
- tests.

### Phase 1 — Process enforcement
- artefacts and gates per request;
- compliance score;
- request workspace panel;
- missing-artefact prompts;
- methodology-aware BRD/planner prompts.

### Phase 2 — Premium packs
- IREB, PMBOK, PRINCE2, SAFe, ISTQB;
- audit export.

### Phase 3 — Custom packs
- admin pack builder;
- company-specific templates and gates;
- partner packs;
- marketplace later.

## 12. Risks

| Risk | Mitigation |
| --- | --- |
| Methodology cosplay | enforce artefacts and gates, not just labels |
| Too much process | pack presets and “lite” variants |
| AI ignores the pack | structured prompt block + checklist validation |
| Framework licensing | use names nominatively; do not copy proprietary text |
| Complexity | start with 5 core packs; premium later |
| False compliance | evidence required, waivers recorded |
| Historic drift | snapshot the resolved pack per request |

## 13. First vertical slice

Ship:

- BABOK + Scrum + BDD + Lean UX;
- four more selectable packs behind premium flags: IREB, PMBOK, PRINCE2, ISTQB;
- settings selector;
- request methodology snapshot;
- required-artefact checklist;
- gate checklist;
- compliance score;
- BRD/planner prompt injection;
- request detail panel.

Exit criteria:

- two requests using different stacks produce visibly different required
  artefacts and gates;
- the same request cannot be marked “ready” without its pack’s mandatory
  artefacts;
- an auditor can see which methodology and version applied.
