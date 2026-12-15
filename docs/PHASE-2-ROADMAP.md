# MyLittleBA Phase 2 Roadmap — Demo to Paid Product

> **
Historical roadmap.
** 
Shipping moved faster than this plan: security export/erasure, MFA, retention and the diagram/prototype suite are live. MyLittleBA is free — billing and plans were removed. Use AGENTS.md and the current docs for status.


**Status:** execution plan  
**Date:** 2026-12-01  
**Related:** [Methodology engine](./METHODOLOGY-ENGINE.md) · [Learning platform](./LEARNING-PLATFORM.md) · [Curriculum](./learning/CURRICULUM.md)

## 1. Where MyLittleBA is now

Shipped:

- discovery interview with DeepSeek;
- BRD + human approval gate;
- impact analysis against a living Gherkin corpus;
- planner, Jira delivery tickets, builder, CI checks, browser verification, PR;
- projects, requirements, releases, knowledge;
- GitHub OAuth + webhook, Jira link/sync/comment;
- durable job queue with retries;
- DeepSeek-only runtime;
- 14 offline tests + typecheck + production build.

The core loop exists. The gap is **adoption, trust and proof** — not another
agent.

## 2. The phase model

```
Demo
  → Design-partner pilot
    → Paid v1
      → Learning platform
        → Team / enterprise
          → Adaptive academy
```

Each phase has an exit gate. Do not start the next phase until the gate is met.

## 3. Phase 0 — Pilot readiness (2–4 weeks)

### Goal
One real team can use MyLittleBA on one real repo without the founder driving every
step.

### Deliverables
- onboarding wizard: GitHub → repo → project → Jira → app/preview → test account;
- project-level test/build commands and environment notes;
- stakeholder invite/magic-link v0 (read-only request + BRD review);
- approval inbox v0;
- request quality checklist and NFR template;
- clear failure/handoff states;
- production migrations instead of `db push` before real data;
- evaluation harness: record time, cost, stage failures and human interventions.

### Exit gate
- 1 design partner connected;
- 5 real requests processed end to end;
- at least 1 merged PR from MyLittleBA;
- ≥80% of stage failures have a clear recovery path;
- no manual database edits.

## 4. Phase 1 — Paid pilot (4–8 weeks)

### Goal
A buyer can see value and pay for a pilot.

### Deliverables
- stakeholder portal: magic link, interview, review, comment, approve;
- approval/attention inbox + email/Slack notifications;
- requirement review workbench: diff, per-requirement accept, source citations,
  version history;
- value dashboard: cycle time, approval time, rework, QA pass, AI cost;
- project-level analytics;
- Confluence/PDF/DOCX export;
- Jira two-way sync for status/comments;
- pilot pricing and success criteria.

### Exit gate
- 3 design partners or 1 paying pilot;
- stakeholder approval without a live call;
- buyer can state the measured time saved;
- ≥50% of requirements approved without major rewrite;
- first renewal conversation.

## 5. Phase 2 — Learning MVP (6–10 weeks)

### Goal
Teach the BA in the flow of work, with evidence.

### Deliverables
- competency framework + skill keys;
- Academy shell: programmes, courses, lessons, progress;
- resource library: 40–60 curated links, licence metadata, link monitor;
- one full path: **Requirements Excellence**;
- 6 templates and 3 rubrics;
- in-flow recommendation cards in request, BRD and QA;
- skill profile and evidence portfolio v0;
- AI coach with citations and “apply to artefact”;
- manager view v1.

### Exit gate
- 30%+ of active users apply at least one recommendation;
- 10 users complete the first path;
- measurable improvement in BRD quality score;
- no unsourced AI coach answers in audit sample;
- ≥1 team willing to pay for the Academy add-on.

## 6. Phase 3 — Paid v1 (8–12 weeks)

### Goal
A repeatable, sellable product.

### Deliverables
- per-requirement acceptance and change control;
- certification pilot: MyLittleBA Certified BA (Foundation/Practitioner);
- team skill heatmap and custom paths;
- SSO/SAML, SCIM, audit export;
- Jira/GitHub/Confluence/Slack/Figma integration depth;
- public security/compliance pack;
- onboarding templates and domain playbooks;
- support and success playbooks.

### Exit gate
- 10 paying accounts or 3 enterprise pilots;
- gross retention >90%;
- Academy attach rate >25%;
- support cost per account understood;
- security review passed by one enterprise buyer.

## 7. Phase 4 — Scale (ongoing)

### Goal
Defensible platform, not a feature bundle.

### Workstreams
- agentic builder with tool loop and self-repair;
- deterministic Playwright generation and visual regression;
- product knowledge graph, incremental scans, embeddings;
- release automation and documentation sync;
- adaptive learning paths and simulations;
- domain academies and partner marketplace;
- multi-instance queue, leases, priorities, cancellation;
- observability, cost controls, model evaluation;
- SOC 2 readiness.

## 8. Workstreams and ownership

| Workstream | Phase | Key output |
| --- | --- | --- |
| Onboarding | 0–1 | time-to-value <30 min |
| Stakeholder experience | 0–2 | magic link + approvals |
| Requirements quality | 0–2 | quality score + review |
| Builder reliability | 0–4 | green PRs with less rescue |
| QA trust | 0–4 | deterministic evidence |
| Learning platform | 2–4 | skills + courses + evidence |
| Integrations | 1–3 | Jira, GitHub, Confluence, Slack, Figma |
| Analytics/value | 1–3 | proof of ROI |
| Security/admin | 3–4 | enterprise readiness |

## 9. What to measure

### Pilot metrics
- time to first approved BRD;
- time to first PR;
- human interventions per request;
- stage failure rate;
- QA false-positive rate;
- AI cost per request;
- stakeholder approval without a call.

### Paid metrics
- activation: first request within 24h;
- weekly active BAs;
- requirements approved per week;
- rework rate;
- PR merge rate;
- Academy recommendation apply rate;
- skill gain;
- net revenue retention;
- expansion revenue.

### Learning metrics
- first lesson within 7 days;
- path completion;
- assessment pass rate;
- evidence coverage;
- certification rate;
- manager-reported behaviour change.

## 10. Packaging and pricing hypotheses

| Package | Buyer | Value |
| --- | --- | --- |
| Pilot | design partner | prove one workflow |
| Team | BA/product team | faster requirements + traceability |
| Team + Academy | BA manager / L&D | consistent skills + evidence |
| Enterprise | regulated org | SSO, audit, private content, certification |
| Agency | consultancy | throughput, client artefacts, credentials |

Avoid pricing only on seats. Test:

- platform fee + active BA seats;
- per active request;
- Academy add-on per learner;
- certification fee;
- enterprise private cohort.

## 11. Team shape

Minimum for Phase 0–1:

- 1 product/BA lead;
- 1 full-stack engineer;
- 1 AI/agent engineer;
- fractional design;
- fractional QA;
- founder-led sales.

Add in Phase 2–3:

- instructional designer;
- content operations/editor;
- customer success;
- security/compliance advisor;
- partnership/licensing lead.

## 12. Risks

| Risk | Mitigation |
| --- | --- |
| Builder cannot handle real repos | pilot early, narrow scope, human handoff |
| QA gives false confidence | fail closed, deterministic tests, preview required |
| Content licensing | link-first, written licences, legal review |
| Learning is ignored | in-flow moments, manager reinforcement |
| Too many integrations | one deep integration at a time |
| Enterprise security blocks sale | start security pack in Phase 1 |
| AI cost grows | retrieval, caching, routing, usage limits |
| Founder-led delivery does not scale | playbooks, onboarding, success tooling |

## 13. Immediate next 30 days

### Week 1
- pick 1 design partner and 1 real repo;
- define pilot success metrics;
- run 5 requests;
- record every failure and intervention.

### Week 2
- fix the top 3 builder/QA failures;
- add project test/build commands;
- add stakeholder read-only BRD link;
- add approval inbox v0.

### Week 3
- add value dashboard v0;
- add requirement review diff;
- add NFR/quality checklist;
- start migrations.

### Week 4
- run pilot review;
- decide paid v1 scope;
- start the methodology engine (BABOK + Scrum + BDD + Lean UX);
- pilot premium packs with one design partner;
- treat the pilot as free; there is no pricing model to apply;
- leave the learning layer as a planned add-on, not the core build.

## 14. Decision log

| Decision | Options | Recommendation |
| --- | --- | --- |
| First buyer | BA manager vs L&D vs agency | BA manager at a product company |
| First vertical | SaaS vs fintech vs agency | SaaS product team, then fintech |
| First learning path | Requirements vs Discovery | Requirements Excellence |
| Certification | MyLittleBA vs partner | MyLittleBA pilot, partner later |
| Pricing | seat vs usage vs platform | platform + active BA seats |
| Stakeholder access | account vs magic link | magic link, no account |
| Builder model | one-shot vs tool loop | tool loop, bounded |

## 15. Definition of “next phase complete”

A design partner says:

> “We would pay for this, and we can show you the time it saved.”

That is the real gate.
