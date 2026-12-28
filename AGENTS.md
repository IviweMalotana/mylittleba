# AGENTS.md

MyLittleBA is a Next.js 16 (React 19) App Router app (TypeScript, RSC + server actions) with a
durable Prisma-backed job queue. The web app enqueues work; a background worker
runs the agent pipeline.

## Commands

- Setup: `npm install`, `cp .env.example .env`, then `npm run setup`
  (`prisma db push` + idempotent demo seed).
- Dev server: `npm run dev` (http://localhost:3000).
- CI gate, in order: `npx prisma generate` -> `npx tsc --noEmit` -> `npm test`
  -> `npx next build --webpack`. `npm run build` is
  `prisma generate && next build --webpack` (webpack is required because the
  edge instrumentation stub needs the custom webpack config).
- Run one test: `npx tsx scripts/test-impact.ts`. Tests are standalone,
  offline, pure-logic `tsx` scripts (no DB/network, no Jest/Vitest); `npm test`
  chains the thirty-two scripts listed in `package.json`. Add new tests to that chain.
  Live GitHub/Jira checks: `npm run test:integrations` (skips without env vars).
- External worker: `npm run worker` (requires `DATABASE_URL`). Standalone
  `tsx` scripts load `.env` through `scripts/load-env.ts`; host env vars win.
- Operational checks: `GET /api/health` (Railway healthcheck; DB + queue
  counts), `npm run test:e2e` (Playwright smoke; needs `E2E_BASE_URL`,
  `E2E_EMAIL`, `E2E_PASSWORD`), `npm run test:load` (`LOAD_BASE_URL`),
  `npm run db:backup -- --file=...` / `npm run db:restore -- --file=...`,
  `npm run cleanup:test-workspaces` (dry run by default; `--confirm` deletes).
- External ops are reported into `OpsCheck` via bearer-authenticated
  `POST /api/ops/report` and `GET /api/ops/backup` (`OPS_INGEST_SECRET`), then
  shown in `/console#operations` and `/admin#system`. The uptime workflow lives
  in `.github/workflows/ops-uptime.yml`; the daily backup workflow lives in
  `.github/workflows/ops-backup.yml` and uploads private gzip release assets to
  `IviweMalotana/mylittleba-backups`, pruning releases older than 90 days.
- Use npm: CI runs `npm ci` against `package-lock.json`; a `bun.lock` also
  exists but is not the CI path.
- `npm run lint` is not usable out of the box — no ESLint config or dependency
  is checked in. CI relies on typecheck/test/build instead.
- Shell scripts and `npm start` are POSIX (`${PORT:-3000}`, bash scripts). On
  Windows use Git Bash/WSL or `npx next start -p 3000`.

## Architecture

- Pipeline: `src/lib/agents/orchestrator.ts`. `runToApproval` does UX check ->
  BRD -> impact -> `AWAITING_APPROVAL`. `runAfterApproval` does plan -> Jira
  tickets -> team sprint -> `AWAITING_TEAM_VALIDATION` -> `READY_FOR_DEV`.
  Implementation is a separate explicit step: the Code proposal page has an
  **Implement** button (`startDemoBuild` -> `runDemoBuild`) that pushes the
  proposal's complete files to a new branch and opens a PR (never default branch,
  never merge). The Testing page's UX tests stay locked until the current code
  proposal version is pushed; implementation QA (`src/lib/implementation-qa.ts`)
  runs Playwright against the feature preview and records passes/fails.
  Stages persist artifacts + `PipelineEvent`; they catch errors and set
  `FAILED` rather than throwing.
- New requests start in `DISCOVERY`; discovery must be confirmed
  (`src/app/actions/discovery.ts`) before `to_approval` is enqueued. BRD
  approval enqueues `after_approval`.
- `src/lib/queue.ts` is the durable `Job` queue. Job kinds live in its
  `JobKind` union and dispatch loop (`to_approval`, `after_approval`,
  `seed_requirements`, `extract_design`); update both when adding one. Failed
  jobs retry up to 3 times with exponential backoff (`nextAttemptAt`, pure policy
  in `src/lib/queue-policy.ts`), then become terminal `error` rows. Claims take a
  worker lease (`lockedBy` + `leaseExpiresAt`); the owner heartbeats it and only
  stale leases are reclaimed, so multiple workers can drain the same table
  without duplicate runs.
- `src/instrumentation.ts` starts the in-process worker on boot unless
  `EXTERNAL_WORKER=true`; `scripts/worker.ts` is the long-lived external worker.
  Prefer one worker mode per deployment; leases make an accidental overlap safe.
- Code implementation uses the GitHub REST API through `src/lib/github.ts`
  (`commitFiles` + `createPr`) from `runDemoBuild`. Only complete proposed files
  are pushed, on `mylittleba/implement-<id>` branches; MyLittleBA never merges.
  The legacy AI builder/CI-wait/browser-verification pipeline stages remain
  unreachable; do not re-enable them without an explicit product decision.
- Methodology selection lives in `Company.methodologyConfig` and resolves through
  `src/lib/methodology/catalog.ts` into artefacts, gates, stage notes and a
  prompt block. It is injected into discovery, BRD and planner prompts; settings
  and the request page surface the resolved blueprint.
- Structured writing style lives in `Company.writingStyleConfig` and resolves
  through `src/lib/writing-style.ts`; it is injected into discovery, BRD,
  planner and release prompts.
- `/share/[token]` is a public, login-free stakeholder view. The token is the
  credential: validate expiry/revocation, keep internal pipeline data out, and
  never log the token. `/inbox` and the nav count share `src/lib/attention.ts`.
  `/onboarding` is the first-run setup guide; registration redirects there.
- MyLittleBA is free: there is no billing, plan, checkout or payment state. Do
  not reintroduce plan limits or paywall prompts.
- `/delivery` is the cross-request build/QA/PR queue; `/settings/audit` and
  `/api/audit/export` are owner/admin-only and company-scoped. These surfaces
  must never expose tokens or raw provider payloads.
- After BRD approval the pipeline pauses at `AWAITING_TEAM_VALIDATION`. The
  product owner plus UX, copy, frontend, backend, DevOps, QA, release and docs
  agents write thirteen `DeliveryTask` drafts with explicit dependencies; only
  BA validation (dependencies first) and a validated `NOW` product decision let
  `startDeliveryBuild` mark the spec `READY_FOR_DEV` (no build, no push).
  `AgentRun` powers live activity; `CompanyAsset` is the strict UX/copy/brand
  input library.
- The dashboard is the Workspace: GitHub/Figma/Jira connection cards, the
  "Start something" launcher, a manual six-step Sync task (`src/lib/sync.ts`,
  jobs `sync_code`/`sync_design`/`sync_uml`/`sync_stories`/`sync_tests`/
  `sync_release`, sequential, progress in `WorkspaceOutput`) and a right-hand
  Outputs panel with `updatedAt` + `changeLabel`. Requests and agent prompts
  are blocked (`syncBlockMessage`) until Sync is complete when a repo is
  connected. Outputs open at `/workspace/outputs/[kind]`.
- Alerts use `Notification` rows + `src/lib/notifications.ts`: the bell in
  `AppShell` shows unread count and links to `/notifications`. Onboarding
  (`src/app/onboarding/page.tsx`) offers optional GitHub/Jira/Figma
  connections; skipping creates unread reminders. Sync completion and queue
  job completion also raise notifications. A workspace has one GitHub repo,
  one Jira site and one Figma file — Settings is the connections hub and has
  no separate Repositories panel.
- The shell is Home, Priorities, Inbox, Delivery, Library, Automations,
  Activity, Settings (plus Admin for platform admins). Keep it bare; other
  surfaces stay reachable from workspace, request and settings links. Home
  (`/dashboard`) carries the new-change composer plus a Roadmap snapshot /
  Needs attention / Recent features overview; `/library` is the workspace
  baseline hub (design truth, requirements, knowledge, sync settings); a
  feature page (`/requests/[id]`) is a lifecycle page: Conversation → Outputs
  (grouped Decide / Define / Build & verify / Launch & measure, defined in
  `src/lib/output-groups.ts`) → Build & verify → Launch readiness. The
  generic composer lives only on Home.
- UI copy stays minimal: no explanatory/hero paragraphs, hints or duplicate
  sub-text on pages — labels, statuses and data only. Chat composers use a
  rounded bubble input (Enter sends, Shift+Enter newline, auto-growing); the
  sender's message is delivered as a wrapping bubble, and a feature
  conversation shows the original request as a user bubble with outputs as
  grouped selectable pill bubbles inside the chat (the Outputs dialog stays
  reachable from the feature header).
- Process-to-Agent Architect (`/automations`, `/automations/new`,
  `/automations/[id]`, `src/lib/process-architect.ts`,
  `src/app/actions/process-architect.ts`, model `ProcessBlueprint`, role
  `process_architect`): turns a capture bundle into a process graph, agent
  blueprint, open questions, evals, rollout, monitoring and repair loop. The
  full blueprint is generated in two parallel DeepSeek JSON-mode stages
  (graph/questions/impact + agent blueprint) after the response returns via
  `after()`, so the detail page shows "Generating…" and auto-refreshes. The
  `next_question` mode asks one blocking question at a time; answers are stored
  as clarifications on the capture and the next regeneration becomes a new
  version in the same lineage. BA approval records a decision only — it never
  deploys, creates tickets or touches production. Blueprints can link to a
  feature (`requestId`), and the feature page has a "Design automation" link.
- `/admin` is the platform back office (users, sign-ups, core-loop counts, system
  checks, security events and AI cost). It is gated on
  `User.isPlatformAdmin` or an email in `PLATFORM_ADMIN_EMAILS`; company roles
  never grant it. Bootstrap with `npx tsx scripts/set-platform-admin.ts <email>`.
  AI cost comes from `AiUsage` rows written by `src/lib/ai/usage.ts`; every job
  and model-editing action opens a workspace usage context, and prices are
  configurable with `DEEPSEEK_PRICE_*`.
- Diagrams and a clickable prototype are generated with the brief
  (`diagrams.ts`, `prototype.ts`). Prototype HTML is untrusted model output:
  serve it only through `/api/prototypes/[id]` (strict CSP) and embed it in a
  sandboxed iframe without `allow-same-origin`.
- Per-request BA artefacts that are not pipeline stages live in
  `RequestArtefact` (`business-case`, `uat-pack`, `change-pack`, JSON payloads)
  and `Defect` (UAT defect lifecycle). The traceability matrix is computed from
  BRD/stories/QA task/validation runs — export at
  `/api/requests/[id]/traceability`. Methodology compliance only marks an item
  satisfied when the product actually holds that evidence; built-in keys with no
  mapping report `unsupported` and are excluded from the score.
- AI calls go through `src/lib/ai/providers.ts` / `text.ts`
  (`runAgentJson` / `runAgentText`, with per-role routing). DeepSeek is the
  only configured provider for now and powers every stage, including the
  builder/planner/code reviewer. `text.ts` intentionally uses `node:https`
  instead of fetch — don't "simplify" it.
- Missing integrations have deterministic fallbacks for most stages. With no AI
  provider, stories/diagrams/prototypes are deterministic fallbacks and labelled
  as such; nothing is presented as validated. Check `PipelineEvent`.
- Testing: demo QA (`src/lib/feature-qa.ts`) renders the speculative demo HTML;
  implementation QA (`src/lib/implementation-qa.ts`) is auth-aware and runs
  against the implemented feature preview only after Implement has pushed the
  current code proposal. Legacy browser verification agents remain unreachable.
- Company-scoped jobs (`seed_requirements`, `extract_design`) run against
  `Company.githubDefaultRepo` and stamp matching `Project.baselineAt`. They are
  triggered from `/projects` and `/requirements`.
- Jira is linked per request from the request detail page (`jiraIssueKey`), and
  delivery tickets require the request to belong to a `Project` with a
  `jiraProjectKey`. GitHub webhooks re-sync the requirements index on default-
  branch pushes (`GITHUB_WEBHOOK_SECRET`).

## Data and requirements

- Prisma: SQLite locally, Postgres in production. There is no migrations
  directory; schema changes are applied with `prisma db push`.
  `bash scripts/db-provider.sh postgresql` rewrites the datasource provider;
  Docker/Vercel builds do this automatically.
- SQLite has no enums: role/type/status/decision are strings. Keep
  `src/lib/domain.ts` in sync when adding values. Many columns are stringified
  JSON (`acceptanceCriteria`, `steps`, `screenshots`, `modelRouting`, ...) —
  parse before use. `Company` also stores the app/preview URLs, encrypted QA
  test credentials and `requireBrowserVerification`; `Job.nextAttemptAt` drives
  retry backoff.
- GitHub/Jira secrets and the QA test password are encrypted with `AUTH_SECRET`
  (`src/lib/crypto.ts`); call `decryptSecret()` before use. Rotating
  `AUTH_SECRET` makes existing stored secrets unreadable, and the OAuth callback
  must match `APP_URL` exactly.
- The living requirements corpus lives in the target repo as
  `requirements/<category>/REQ-<8 hex>.feature`, with metadata in Gherkin tags.
  Parse/serialize only via `src/lib/requirements/format.ts`.
  `requirements/README.md` is generated by the seed — don't hand-edit it.
- Auth: use `requireUser()` in protected pages/actions. Role helpers in
  `src/lib/auth.ts` (`can.*`) cover the expanded role set in
  `src/lib/domain.ts`; `COLLABORATOR` remains for legacy rows. Use
  `can.runPipeline` for delivery work, `can.manageCompany` for workspace
  configuration, and `can.runVerification` for QA actions.

## Environment and deploy

- Env access is centralized in `src/lib/env.ts`; features degrade when keys are
  absent. Core settings: `DATABASE_URL`, `AUTH_SECRET`, `APP_URL`. Optional:
  `GITHUB_WEBHOOK_SECRET` for webhook signature verification. Per-company app,
  preview, QA-account and model-routing settings live in the database and are
  edited at `/settings`.
- Deploy either as one Railway service (`Dockerfile` + `scripts/start.sh`, which
  pushes the schema with `prisma db push --accept-data-loss` and optionally seeds
  the demo) or Vercel web + Railway worker (`vercel.json` sets
  `EXTERNAL_WORKER=true`; `railway.worker.json` runs `npm run worker`). Review the
  schema diff before deploying: the start script accepts data-loss warnings so a
  unique-constraint change cannot crash-loop the container.
- Browser QA uses `playwright-core` with a headless Chromium resolved by
  `src/lib/agents/chromium.ts` (`PLAYWRIGHT_EXECUTABLE_PATH` / `CHROMIUM_PATH`).
  The production Docker image is pinned to Playwright v1.61.1; keep it aligned
  with the installed `playwright-core`.

## Docs drift

- `README.md` and the current UI now match the shipped routes: dashboard,
  requests, projects, requirements, releases, knowledge, integrations, members,
  and settings. `docs/PRODUCT-SPEC.md` and `docs/GAP-ANALYSIS.md` describe the
  wider roadmap (e.g. `/product`, deeper knowledge-model generators); treat them
  as intent, not current behavior. Trust `src/`, `package.json`, and CI config
  when they disagree.
