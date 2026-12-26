# MyLittleBA

**Your little BA, on tap.** A product owner or business analyst files a request.
MyLittleBA investigates it, writes the brief, turns it into stories, diagrams,
UX and a delivery plan, and stops for human approval at every gate.

[![Watch the full feature tour](docs/assets/social-preview.png)](https://mylittleba.bedifferentpackaging.com/demo)

![MyLittleBA walkthrough](docs/assets/mylittleba-tour.gif)

> The full feature tour (about five minutes, narrated) is recorded from the
> running app and plays at
> [mylittleba.bedifferentpackaging.com/demo](https://mylittleba.bedifferentpackaging.com/demo).
> The same page lists twelve short feature clips. No mockups.

---

## Why

A BA's week disappears into the gap between what a stakeholder said and what a
team can build: re-keying notes into a brief, redrawing the same process map,
rewriting acceptance criteria for Jira, chasing a design that drifted from the
code.

MyLittleBA closes that gap. It is the assistant that does the preparation work —
and shows its sources — while the BA keeps every decision.

## What it does

| | |
| --- | --- |
| **Captures discovery** | Interviews the stakeholder from typed notes or live voice, one question at a time, and freezes a confirmed brief before anything is drafted. |
| **Writes the BRD** | Plain-language narrative plus Gherkin scenarios and acceptance criteria, grounded in the connected repository and the team's own Jira language. |
| **Draws the models** | Process, BPMN lanes, state, sequence, class, architecture, org chart and cross-team impact — all editable, all versioned. |
| **Designs the change** | A clickable prototype, wireframes and a **design truth** derived from the code: current screens, the proposed change and the diff. |
| **Plans the delivery** | Thirteen specialist handoffs (UX, copy, frontend, backend, DevOps, QA, release, docs) with explicit dependencies, validated by the BA. |
| **Files the work** | A product ticket and delivery tickets in Jira, under the existing epic. |
| **Keeps the trail** | Requirements, decisions, diagrams, tickets and the handover pack stay linked to the request that caused them. |
| **Designs automations** | The Process-to-Agent Architect turns a capture bundle (event traces, recordings, SOPs, interviews, sample cases) into a reviewable process graph, a safe agent blueprint, blocking questions, evals, rollout and a repair loop — for BA approval only, never auto-deployed. |

## See it

| Agent room | Request pipeline |
| --- | --- |
| ![Agent room](docs/assets/dashboard.png) | ![Requests](docs/assets/requests.png) |

| Brief with Gherkin | Design proposal |
| --- | --- |
| ![BRD](docs/assets/brd.png) | ![Design proposal](docs/assets/design-proposal.png) |

| Design truth from code | Delivery team |
| --- | --- |
| ![Design truth](docs/assets/design-truth.png) | ![Delivery team](docs/assets/delivery-team.png) |

## How it works

```
Request
  → Discovery (voice or typed, questions, confirmed brief)
  → UX check → Gherkin BRD → human approval
  → Plan → Jira tickets → delivery-team sprint → BA validation
  → READY_FOR_DEV (preparation stops here)
```

Everything the agents write is grounded in a **baseline** that MyLittleBA learns
from your workspace once: repository structure, design system, existing
requirements and your Jira writing style. That baseline is layered — company
defaults with project overrides — and refreshed when the code changes.

## What it deliberately does not do

MyLittleBA keeps preparation and implementation explicit. The Code proposal
has an **Implement** button that pushes its complete proposed files to a new
branch and opens a PR for review — it never pushes to the default branch and
never merges. The Testing page stays locked until that Implement step has
pushed the current proposal version, then runs Playwright UX checks against the
feature preview with pass/fail results. Jira stays the source of truth for delivery, GitHub stays the
source of code, and Playwright stays the test runner. The output is a
development-ready specification and handover pack.

## Stack

- Next.js 16 (App Router, React 19, server actions) · TypeScript
- Prisma + Postgres (SQLite locally) · durable job queue with retries
- DeepSeek for text generation; deterministic fallbacks when no key is present
- GitHub + Jira read integrations
- Playwright for browser evidence and for the demo recording

## Quickstart

```bash
npm install
cp .env.example .env          # set DATABASE_URL and AUTH_SECRET
npm run setup                 # prisma db push + demo seed
npm run dev                   # http://localhost:3000
```

Production:

```bash
npm run build && npm start
# or the Dockerfile / Railway service
```

CI runs `prisma generate` → `tsc --noEmit` → 40+ test scripts → `next build`.

## Security

- Sessions are signed JWTs with an idle timeout and server-side revocation.
- Secrets are AES-256-GCM encrypted at rest with a versioned key.
- Tenant access is checked on every action; SSO tickets are single-use.
- Webhooks verify signatures and dedupe deliveries; preview URLs are SSRF-guarded.
- `npm audit --omit=dev` is a blocking CI gate.
- The audit and remediation status live in [`docs/SECURITY-REMEDIATION.md`](docs/SECURITY-REMEDIATION.md).

## Docs

- [`docs/DESIGN-TRUTH.md`](docs/DESIGN-TRUTH.md) — current, proposed, affected and released design truth
- [`docs/BASELINE.md`](docs/BASELINE.md) — what the baseline learns and how it layers
- [`docs/PLATFORM-CONSOLE.md`](docs/PLATFORM-CONSOLE.md) — console, SSO and hostnames
- [`docs/DEMO-VIDEO.md`](docs/DEMO-VIDEO.md) — how the demo and full feature tour are recorded
- [`docs/RLS.md`](docs/RLS.md) — row-level security plan

## Status

Working product, in production at `mylittleba.bedifferentpackaging.com`. MyLittleBA is free. The demo
workspace is seeded locally with `npm run demo:seed`; the recording is
regenerated with `npm run demo:video` or `npx tsx scripts/demo-tour.ts`.
