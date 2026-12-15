# BA job market vs MyLittleBA

> **Status update (December 2026):** four of the six gaps below are now built —
> business case, UAT pack + defect log, change/training pack, and an exportable
> traceability matrix. The methodology checklist no longer marks artefacts the
> product does not produce as done; they show as “not generated” and are
> excluded from the score. Workshops and data analysis remain out of scope for
> this round. See `docs/CLICK-MAP.md` for the controls.

What employers actually ask business analysts to do — sampled from live and
recent South African and international postings in December 2026 — and an
honest account of which of those things this product does, does partly, or does
not do at all.

The point is not to feel good about feature coverage. It is to answer two
questions a buyer will ask:

1. **If I hire a BA, what am I paying for — and how much of it does this replace?**
2. **Where would this product embarrass me in front of a real BA team?**

Short answer: MyLittleBA is strong at the *deliverable* half of the job —
requirements, stories, process models, specs, handover — and weak at the
*human and commercial* half — workshops, stakeholder politics, business cases,
data analysis, UAT coordination and change adoption. It is a BA accelerator,
not a BA replacement.

---

## 1. The sample

Nine detailed postings were read in full, plus three market references
(Simplilearn's 2026 template, BA Hub's duty breakdown, Indeed's template) for
wording that recurs across adverts.

| # | Role | Level / type | Sector | Source |
|---|---|---|---|---|
| 1 | **Junior Business Analyst** — JSE | Junior, 1–3 yrs, fixed term | Banking (Sandton) | [JSE / PNet](https://jse.pnet.co.za/applicant/index.php?controller=Listings&method=view&listingid=d10f2330-7aab-4c33-9f70-0e061fc2df04) |
| 2 | **Business Analyst** — Recru-it | Intermediate, 4–5 yrs | Software / in-house systems (JHB) | [CareerJunction 2644971](https://careerjunction.co.za/business-analyst-job-2644971.aspx) |
| 3 | **Business Analyst** — Recru-it | Senior, 10 yrs, contract | Digital modernisation (Somerset West) | [CareerJunction 2644973](https://careerjunction.co.za/business-analyst-job-2644973.aspx) |
| 4 | **Business Analyst / Product Owner** — Hire Resolve | Senior, 5+ yrs, R50–60k pm | Freight / logistics (Gqeberha) | [CareerJunction 2646108](https://careerjunction.co.za/business-analyst-job-2646108.aspx) |
| 5 | **Senior Business Analyst** — Sabenza IT | Senior, 5+ yrs | Banking / fintech (Cape Town) | [Built In](https://builtin.com/job/senior-business-analyst/10888970) |
| 6 | **Technical Business Analyst** — TurnKey Lender | Mid, 3+ yrs, remote EU | Fintech lending | [Djinni](https://djinni.co/jobs/847898-technical-business-analyst) |
| 7 | **Business Analyst** — QE Services (live) | Intermediate, contract | IT / finance (Bellville) | [CareerJunction 2647504](https://www.careerjunction.co.za/business-analyst-job-2647504.aspx) |
| 8 | **Business Analyst** — Paracon (live) | Senior, contract, 5–8 yrs | Higher-education PMO (Bellville) | [CareerJunction 2647842](https://www.careerjunction.co.za/business-analyst-job-2647842.aspx) |
| 9 | **Payments Business Analyst** — Sompisi-Calibre (live) | Senior, 5–10 yrs, contract | Payments / banking (JHB) | [CareerJunction 2647796](https://www.careerjunction.co.za/payments-business-analyst-job-2647796.aspx) |

Context from the market, not the sample: of 21 "business analyst" results on
CareerJunction at capture, **16 were contract** and 5 permanent; 9 intermediate,
8 senior. Contract-heavy means buyers think in hourly billable work, which makes
tool ROI easy to argue — and means they will judge the tool against a
deliverable list, not a job title.

Caveat: job boards expire listings quickly. Four of the nine were closed at
capture but their full text was preserved. The three marked *live* were open
when read.

---

## 2. What the market actually asks for

Frequency is my reading of the nine detailed postings, not a keyword count.
"9/9" means every posting named it.

| Demand | How often | What it means in practice |
|---|---|---|
| **Requirements elicitation, analysis and documentation** | 9/9 | Interview, workshop, observe, then write it down so it can be built and tested |
| **Process mapping — as-is / to-be, gap analysis** | 9/9 | Current-state maps, future-state maps, where the two differ and why |
| **Stakeholder engagement** | 9/9 | Keeping business, product and technology aligned, including when they disagree |
| **SDLC / Agile / Scrum delivery** | 9/9 | Working inside a delivery lifecycle, not just writing documents |
| **Workshops, JAD sessions, facilitation** | 8/9 | Getting a room to a decision, handling conflict, capturing outcomes |
| **Test support, UAT, defect triage** | 8/9 | Writing test scenarios, coordinating business sign-off, logging defects |
| **BRD / BRS / FRS / functional specifications** | 7/9 | The formal documents a PMO or auditor expects to see |
| **Domain knowledge (banking, payments, insurance, logistics)** | 7/9 | The vocabulary and constraints of the industry, not just BA technique |
| **SQL / data analysis / data definitions** | 6/9 | Querying and validating data; understanding flows, quality and reporting |
| **User stories with Given/When/Then acceptance criteria** | 6/9 | Agile-shaped requirements with testable outcomes |
| **Risk, dependency and impact assessment** | 5/9 | What else breaks, what must land first, what the change touches |
| **Root-cause and gap analysis** | 5/9 | Getting past the symptom to the cause, with evidence |
| **API / data-flow / system-architecture literacy** | 5/9 | Enough to discuss feasibility, integrations and boundaries with engineers |
| **Multiple products / projects / business streams** | 4/9 | Context switching and consistent documentation across workstreams |
| **Requirements traceability** | 4/9 | Every requirement traceable to a story, test and sign-off |
| **Jira / Confluence / Visio / Azure DevOps** | 4/9 | The toolchain the team already uses |
| **Training material, change enablement, adoption** | 4/9 | Helping people actually use the change |
| **Governance, audit-readiness, regulatory obligations** | 4/9 | Evidence, controls, decisions and traceability that survive an audit |
| **Roadmap / backlog ownership / prioritisation** | 4/9 | Deciding what matters next, not just documenting what was asked |
| **Business case, feasibility, options appraisal** | 3/9 | Cost, benefit, risk and "do nothing" compared; a recommendation |
| **Business benefits and success measures / KPIs** | 3/9 | How anyone will know the change worked |
| **BI / reporting / dashboards** | 3/9 | A distinct BA–BI segment (Eskom's BI BA roles, insurance BIBA roles) |
| **Mentoring junior BAs** | 1/9 | Senior scope; rare in adverts but real in teams |

### What the adverts imply but rarely say

- **Accountability.** Several postings say "own analysis from discovery to
  production" and "remain accountable". A tool can draft; it cannot be
  accountable.
- **Judgement under ambiguity.** "Challenge gaps early", "evaluate requests
  critically", "influence stakeholders". These are the parts employers pay
  senior rates for.
- **Organisational knowledge.** "In-depth knowledge of company policies,
  practices, processes and systems." This lives in people, not prompts.
- **Presence.** On-site/hybrid is explicit in most South African postings;
  workshops and sign-off meetings are physical or synchronous.

---

## 3. Coverage scorecard

Status key: **Strong** = a real, usable workflow; **Partial** = an artefact or
prompt exists but the workflow is incomplete; **Missing** = not in the product.

Scores are judgement, anchored to the code paths named in each row.

### 3.1 Requirements and documentation — ~75%

| Market ask | Status | Where / why |
|---|---|---|
| Stakeholder interview / discovery | **Strong** | `/requests/[id]` discovery panel: one question at a time, voice via Deepgram, pasted transcripts, confirmed brief. But it is one stakeholder thread, not a workshop. |
| BRD with narrative + Gherkin | **Strong** | `src/lib/agents/brd.ts` produces narrative, Gherkin, acceptance criteria, DevOps notes; editable at approval. |
| Acceptance criteria | **Strong** | Stored, shown on the BRD, carried into stories and delivery tasks. |
| Epics, stories, sizing, DoD-ish fields | **Strong** | `Story` rows: epic, as-a/I-want/so-that, acceptance, size, points, confidence, per-role notes, QA rules, Playwright hints, files. Versioned and editable. |
| Functional requirements specification (FRS) | **Partial** | Stories + plan cover the content; there is no FRS document or export. |
| Business rules | **Partial** | They land inside narrative/Gherkin if the model writes them; no structured field or checklist. |
| Non-functional requirements | **Missing** | The BRD schema is narrative/Gherkin/AC/DevOps notes. NFRs only appear if the model volunteers them. The dashboard blurb promises "functional and non-functional requirements" — the pipeline does not enforce it. |
| Glossary | **Missing** | Knowledge notes can hold terms, but there is no generated or linked glossary. |
| Requirements prioritisation (MoSCoW/WSJF) | **Partial** | Product decision NOW/NEXT/LATER/NO and portfolio ranks exist; that is initiative-level, not requirement-level. |
| Requirements change control | **Partial** | BRD alter/reject, story and diagram versioning, audit events. No change-request register or impact sign-off. |

### 3.2 Process and solution modelling — ~70%

| Market ask | Status | Where / why |
|---|---|---|
| As-is / to-be process maps | **Strong** | `diagrams.ts` generates process, BPMN, journey, state, sequence, data, class, architecture and cross-org diagrams as Mermaid; editable, versioned, restorable. |
| BPMN / swimlanes | **Strong** | BPMN kind exists and the Process map agent prompt asks for swimlanes and exception paths. |
| Gap analysis | **Partial** | Impact analysis compares a change against the living requirements corpus. That is change impact, not a structured current-vs-future capability gap. |
| Root-cause analysis (5 whys, fishbone, Pareto) | **Missing** | No dedicated technique or artefact. |
| Process measures / KPIs / controls | **Missing** | No measurement plan, baseline or process KPI artefact. |
| Solution options and feasibility | **Missing** | No options appraisal; the pipeline commits to the requested change. |
| Technical spec / API and data impact | **Partial** | The planner writes summary, ordered steps and likely files. The dashboard's "Tech spec" prompt promises API/data contracts, but the persisted plan does not contain them. Impact drafts requirements tagged api/data. |

### 3.3 Stakeholder engagement — ~30%

| Market ask | Status | Where / why |
|---|---|---|
| Stakeholder sign-off without an account | **Strong** | `/share/<token>`: read the brief/BRD, leave APPROVED / CHANGES_REQUESTED / COMMENT. Expiring, revocable, audit-logged. |
| Approval gates | **Strong** | BRD accept/alter/reject, delivery-task validation, product decision validation, design proposal decisions. |
| Workshop / JAD facilitation | **Missing** | Discovery is sequential and single-threaded. No agenda, multi-participant session, voting, decision log or conflict handling. |
| Stakeholder map / power-interest grid | **Missing** | The methodology catalogue lists "Stakeholder map" and the compliance checker ticks it as soon as discovery is confirmed. It is not produced. |
| RACI / communications plan | **Missing** | Not in the product. |
| Influence, negotiation, managing disagreement | **N/A** | Human work. A tool can surface dissent (stakeholder feedback) but cannot resolve it. |

### 3.4 QA and UAT — ~45%

| Market ask | Status | Where / why |
|---|---|---|
| Automated validation with evidence | **Strong** | Validation runs drive headless Chromium against before/after URLs, plan steps with the model, screenshot each step, store a verdict. |
| Test plan and acceptance traceability | **Partial** | The QA delivery task asks for a test plan and "criterion → test" traceability, but it is prose in a task output, not a structured, exportable matrix. |
| Manual test execution | **Missing** | No manual test runs, evidence capture or tester assignment. |
| Defect log and triage | **Missing** | No defect entity, severity, owner or lifecycle. |
| UAT packs and business sign-off sessions | **Missing** | Stakeholder feedback is a comment, not a UAT pack with scenarios, results and a signed outcome. |
| Regression coverage | **Partial** | Before/after validation phases exist; there is no regression suite concept. |

### 3.5 Delivery and change — ~55%

| Market ask | Status | Where / why |
|---|---|---|
| Delivery tickets with dependencies | **Strong** | Thirteen tasks across UX, copy, frontend, backend, DevOps, QA, release, docs; explicit dependencies; validation only when blockers clear. |
| Jira integration | **Strong** | Link/sync/comment per request; delivery tickets created under a Jira project; keys validated. |
| Release notes | **Strong** | Customer, technical and internal notes from linked tickets, with writing-style injection. |
| Training material / user guides | **Missing** | The dashboard's Release agent prompt mentions a help article; the stored release notes do not include one. No training outline or comms plan. |
| Adoption and success measures | **Missing** | No post-release metrics, KPI tracking or benefits realisation. |
| Handover | **Strong** | Downloadable handover pack (brief, BRD, stories, diagrams, prototype, delivery spec). |

### 3.6 Governance and traceability — ~55%

| Market ask | Status | Where / why |
|---|---|---|
| Version history | **Strong** | Stories, diagrams, design truth and artefacts keep prior versions; design truth is hash-deduped and immutable. |
| Audit trail | **Strong** | `AuditEvent` for sign-ins, role changes, secrets, deletions and share links; owner/admin export; no tokens in the log. |
| Requirements traceability matrix | **Missing** | Traceability is implied by data relations (request → BRD → story → task → validation) but never rendered or exported as an RTM. |
| Regulatory / compliance mapping | **Missing** | No control matrices, POPIA/GDPR mapping or regulatory obligation register. |
| Decision log | **Partial** | Approvals, product decisions and audit events exist; no consolidated decision register with context and consequences. |

### 3.7 Commercial and data analysis — ~10%

| Market ask | Status | Where / why |
|---|---|---|
| Business case | **Missing** | No cost/benefit, options or recommendation artefact. The methodology catalogue has a "business case" label; compliance ticks it from a confirmed discovery. |
| Feasibility study | **Missing** | Not produced. |
| Value / risk / confidence triage | **Partial** | Portfolio triage and product decisions provide qualitative value/risk/confidence and NOW/NEXT/LATER/NO — no money, no effort estimates. |
| SQL / BI / Excel / Power BI | **Missing** | The app reads a *code* baseline (routes, entities, APIs) to understand the product. It does not query business data or produce dashboards. |
| Data definitions, quality, reporting requirements | **Missing** | Impact drafts can be tagged `data`, but there is no data dictionary or quality checklist. |
| Measurement plan / baselines / KPIs | **Missing** | No baseline capture before a change, so benefits cannot be proven. |

### 3.8 Tools and interoperability — ~35%

| Market ask | Status | Where / why |
|---|---|---|
| Jira | **Strong** | Request-level link/sync/comment; ticket creation. |
| GitHub | **Strong (read-only)** | OAuth, repo scan, requirements corpus. Deliberately no writes. |
| Figma | **Partial** | Company-level token and file key; design context, not a design editor. |
| Confluence / Azure DevOps / Visio / Excel / Word | **Missing** | No publish or import. Outputs are web pages, Markdown/Mermaid and a zip; Mermaid renders in Confluence/Jira if pasted. |
| Mermaid diagrams | **Strong** | Editable source, versioned, renders anywhere Mermaid does. |

### 3.9 Domain and enterprise context — ~20%

| Market ask | Status | Where / why |
|---|---|---|
| Company context and voice | **Partial** | Knowledge base (about, voice, notes, assets) and writing style are injected into prompts. |
| Industry expertise (payments, insurance, logistics) | **Missing** | The model has general knowledge; the product does not ship domain packs, regulatory rules or reference models. |
| Legacy modernisation / SAP / enterprise systems | **Missing** | Out of scope. |
| Multi-project / multi-country | **Partial** | Projects, portfolio delivery view and company scoping exist; no multi-country or programme constructs. |
| Mentoring and BA standards | **Missing** | Single-player product; methodology packs set standards for artefacts, not for people. |

### 3.10 Weighted view

| Cluster | Coverage | Weight in the adverts |
|---|---|---|
| Requirements and documentation | ~75% | Very high |
| Process and modelling | ~70% | Very high |
| Delivery handoff and release | ~55% | High |
| Governance and traceability | ~55% | Medium |
| QA and UAT | ~45% | High |
| Tools and interoperability | ~35% | Medium |
| Stakeholder engagement | ~30% | Very high |
| Domain and enterprise context | ~20% | High |
| Commercial and data analysis | ~10% | Medium–high |

**Overall: roughly half the advertised job, weighted by what employers mention
most.** The half it covers is the half that produces documents; the half it does
not cover is the half that requires a room, a spreadsheet, a decision or
accountability.

---

## 4. Where MyLittleBA is genuinely better than a manual BA

Worth stating plainly, because the gap analysis can obscure it:

1. **Traceability by construction.** Every artefact hangs off a request, with
   versions, approvals and audit events. Most BA teams reconstruct this in a
   spreadsheet at audit time.
2. **Impact analysis against a living requirements corpus.** When a change
   lands, the app checks the repo's Gherkin corpus for affected requirements and
   drafts updates. This is rare and genuinely useful.
3. **Consistency.** Same structure, same quality floor, same writing style on
   every request — the thing a team of contractors never achieves.
4. **Speed to a reviewable first draft.** Discovery → brief → BRD → stories →
   diagrams → prototype → delivery handoffs, in one pass, with human gates.
5. **A preparation-only boundary.** No code, no branch, no PR. That is a
   feature for regulated buyers, not a limitation to apologise for.

---

## 5. Overclaims to fix before a BA sees it

These are not missing features; they are places where the product or its copy
promises more than the workflow delivers. Fix or soften them.

| Claim | Reality | Fix |
|---|---|---|
| Methodology compliance shows "business case", "stakeholder map", "risk register", "traceability matrix", "UAT", "training" as satisfied | They are satisfied by coarse evidence: a confirmed discovery, a BRD, a plan, a passing check. None of those artefacts is produced. | Either produce the artefacts or mark them "not evidenced" instead of green. This is the most credibility-damaging gap for a practising BA. |
| Dashboard: Requirements agent produces "functional and non-functional requirements" | BRD schema has no NFR block. | Add a structured NFR section, or change the blurb. |
| Dashboard: Testing agent "writes test cases, runs them and captures evidence" | It writes a test plan as prose; the validation runner drives a URL, not those cases. | Separate "test plan" from "automated validation" in the copy, or link cases to runs. |
| Dashboard: Release agent drafts a "help article" | Release notes are customer/technical/internal only. | Add the help article, or drop the promise. |
| Dashboard: Tech spec includes "API impact, data impact" | Persisted plan is summary + steps + files. | Extend the plan schema or rename it "implementation plan". |
| "UAT" listed as a testing output | No UAT pack, sign-off or defect log. | Build the UAT pack or remove the label. |

---

## 6. What to build next, ranked by market frequency × buyer pain

### Tier 1 — closes the loudest gaps, small to medium

1. **Structured NFRs in the BRD** — performance, security, availability,
   accessibility, compliance, data retention. Every posting assumes them; almost
   no BA enjoys writing them. Cheap, high perceived value.
2. **Exportable requirements traceability matrix** — requirement → story →
   acceptance criterion → test → validation run → approval, as CSV/XLSX. The
   data already exists relationally; this is mostly a render and export.
3. **Business case / options appraisal artefact** — problem, three options
   (including do nothing), cost, benefit, risk, recommendation, success
   measures. Generate from the brief; keep it editable. Three of nine postings
   ask for it explicitly, and it is the gateway to economic buyers.
4. **Stakeholder map + RACI** — a real artefact generated from the discovery
   transcript and editable; stop ticking it from discovery alone.
5. **UAT pack and defect log** — test scenarios from acceptance criteria, a
   sign-off sheet, a simple defect register, export for the business. Turns a
   comment into a UAT process.
6. **Change and training pack** — user guide, training outline, internal comms
   email drafted from the release notes and stories.

### Tier 2 — differentiators, larger

7. **Workshop mode** — multi-stakeholder session with agenda, per-participant
   notes, decisions, open issues and conflicts. This is the single biggest gap
   against 8/9 postings, and the hardest to do well.
8. **Root-cause kit** — 5 whys, fishbone and Pareto generated from an incident
   description, with evidence prompts.
9. **Roadmap and backlog view** — NOW/NEXT/LATER as a timeline, with refinement
   and per-requirement prioritisation (MoSCoW/WSJF).
10. **Publish targets** — Confluence page, Azure DevOps work items, DOCX/PDF
    export of BRD/FRS. Jira is covered; the rest of the toolchain is not.
11. **Measurement plan** — baseline, target, measure, owner, review date, and a
    post-release check. Connects effort to benefits.

### Tier 3 — don't build

- **BI dashboards / SQL workbench / Excel modelling.** A different product with
  a different buyer. Integrate or partner; do not bolt on.
- **Manual test execution.** Competing with TestRail/Zephyr for no strategic
  gain. Import/export instead.
- **Code writing.** Already a deliberate boundary; keep it.
- **Industry domain packs as static content.** They age badly. Better: let a
  customer load their policies and glossary as knowledge, and cite them.

---

## 7. Positioning implications

The adverts describe three jobs bundled under one title: **analyst** (requirements
and process), **product owner** (roadmap and prioritisation) and **systems
analyst** (APIs, data, integrations). MyLittleBA covers the analyst role well,
the product-owner role partially, and the systems-analyst role at a summary
level.

That suggests:

- **Sell to the deliverable, not the title.** "Every request produces a
  reviewable brief, BRD, stories, models and handover" is defensible. "Replaces
  your BA" is not.
- **Target solo BAs, contractors and small consultancies.** They bill for
  documents and handoffs, feel the admin cost directly, and do not have a PMO
  toolchain. The contract-heavy South African market fits this.
- **Keep the human gates visible.** The product's credibility with senior BAs
  comes from *not* pretending to facilitate workshops or make decisions. The
  approval gates are the selling point.
- **Price against hours saved on documentation**, not against a salary. The
  honest claim is "a day of drafting becomes an hour of review", not "one BA
  fewer".

---

## 8. One-line verdict

**MyLittleBA writes the BA's documents, models and handoffs better and faster
than most teams do — and does not do the workshops, business cases, data
analysis, UAT coordination or change management that the same job adverts spend
half their words on.**

Close the artefact gaps in Tier 1 and fix the compliance overclaims, and it
becomes defensible to a practising BA. Leave them, and a senior BA will spot the
gap in the first ten minutes.
