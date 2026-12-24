# Deploying Baton

Baton is a Next.js app with a durable background worker and, for real QA, a
headless Chromium. That means it needs three things in production:

1. a PostgreSQL database,
2. a long-lived Node process for the web app,
3. a long-lived process for the worker (which can be the same process).

There are two supported shapes. Pick one.

## Shape A - one Railway service (recommended)

This is the simplest and the one the repo's `Dockerfile` is built for. Railway
builds the Playwright image, which includes Chromium, and runs `scripts/start.sh`
to apply the schema and start Next.js. The worker runs in-process.

1. Create a new Railway project from this repo (`baton`).
2. Add **PostgreSQL**.
3. On the app service, set:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `AUTH_SECRET` = a long random string
   - `APP_URL` = the public URL (for example `https://baton.example.com`)
   - `DEEPSEEK_API_KEY` = default text provider (discovery, BRD, plan, notes)
   - `DEEPGRAM_API_KEY` = live stakeholder transcription
   - `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` = optional, enables real PRs
4. Do **not** set a custom build or start command. `railway.json` and the
   `Dockerfile` handle it.
5. Deploy, then open the public URL and register the first company.

This is the shape to use if you want the browser QA checks to run in
production.

## Shape B - Vercel web + Railway worker

Vercel is excellent at serving the web app, but it cannot run a long-lived loop
or a full Chromium at the size the QA agents need. In this shape:

- **Vercel** serves the Next.js app and API routes with `EXTERNAL_WORKER=true`.
- **Railway** runs `npm run worker` using `railway.worker.json`.
- Both point at the **same** Postgres database and share `AUTH_SECRET` and
  `APP_URL`.

`vercel.json` already sets `EXTERNAL_WORKER=true` and the Postgres build step.
On the Railway worker service, leave `EXTERNAL_WORKER` unset.

Required on both services:

| Variable | Vercel | Railway worker |
| --- | --- | --- |
| `DATABASE_URL` | same Postgres URL | same Postgres URL |
| `AUTH_SECRET` | required | required |
| `APP_URL` | public URL | the same public URL |
| `DEEPSEEK_API_KEY` | recommended | Provider for every agent, including code generation. |
| `DEEPGRAM_API_KEY` | recommended | Live stakeholder transcription. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | optional | optional |
| `EXTERNAL_WORKER` | `true` | leave unset |

### Postgres

Either Vercel Postgres or Railway Postgres works; the only rule is that both
services receive the same `DATABASE_URL`. Run `npx prisma db push` once against
that database (the Docker start script does this automatically on Railway).

## GitHub OAuth

Create an OAuth App at <https://github.com/settings/developers>:

- Homepage URL: `${APP_URL}`
- Authorization callback URL: `${APP_URL}/api/oauth/github/callback`

Copy the client ID and secret into the environment. The callback must match
`APP_URL` exactly (scheme and host) or the state check will reject it.

To keep the requirements index in sync after merges, add a repository webhook:

- Payload URL: `${APP_URL}/api/webhooks/github`
- Content type: `application/json`
- Secret: the same value as `GITHUB_WEBHOOK_SECRET`
- Events: pushes and pull requests (the handler ignores unrelated events)

Without `GITHUB_WEBHOOK_SECRET`, the webhook endpoint rejects every request.

## Environment contract

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres in production. SQLite is local only. |
| `AUTH_SECRET` | yes | Long random string. `openssl rand -hex 32`. |
| `APP_URL` | yes | Public HTTPS URL. Used for OAuth callbacks. |
| `DEEPSEEK_API_KEY` | recommended | Discovery, BRD, plan, code generation, code review and release notes. |
| `DEEPSEEK_MODEL` | optional | Defaults to `deepseek-flash`. |
| `DEEPGRAM_API_KEY` | recommended | Speaker-labelled live transcription. Server-side only. |
| `DEEPGRAM_MODEL` | optional | Defaults to `nova-3`. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | optional | Enables GitHub connect and real PRs. |
| `GITHUB_WEBHOOK_SECRET` | optional | Verifies `/api/webhooks/github`; syncs requirements on default-branch pushes. |
| `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` | optional | Checkout, subscriptions and webhook verification. |
| `PAYSTACK_PLAN_PRO` / `PAYSTACK_PLAN_TEAM` / `PAYSTACK_PLAN_BUSINESS` | optional | Paystack plan codes for self-serve tiers. |
| `EXTERNAL_WORKER` | Vercel only | `true` skips the in-process worker. |
| `SEED_DEMO` | optional | Defaults to `true` on the Docker start path. Set `false` for a private install with no demo workspace. |

Secrets live in the host's environment store. Never commit `.env`.

## Local production check

```bash
npm ci
npx prisma generate
npx prisma db push
npm run build
npm start
```

For a single-host production run, `scripts/start.sh` does the schema push and
starts Next.js bound to `0.0.0.0:$PORT`.

## Production hardening runbook

- **Schema safety:** `scripts/start.sh` runs plain `prisma db push`; additive
  changes apply automatically, but a destructive diff fails the deploy instead
  of dropping data. Set `ACCEPT_SCHEMA_DATA_LOSS=true` only for a reviewed,
  deliberately destructive push.
- **Health / uptime:** `GET /api/health` returns 200 when the database answers
  and reports queue counters plus warnings for stale leases or terminal job
  errors. `railway.json` uses it as the deploy healthcheck. The external GitHub
  Actions workflow `.github/workflows/ops-uptime.yml` checks it every 15
  minutes, fails (alerting the repo admin) when unhealthy, and reports each
  result to `POST /api/ops/report`.
- **Offsite backups:** `.github/workflows/ops-backup.yml` runs daily: it
  downloads `GET /api/ops/backup` with `OPS_INGEST_SECRET`, verifies the SHA-256
  header, gzips it and uploads a private release asset to
  `IviweMalotana/mylittleba-backups`, pruning releases older than 90 days. Both
  workflows report into `OpsCheck`; the linked status appears in
  `/console#operations` and `/admin#system`.
- **Multiple workers:** jobs are claimed with an atomic lease and heartbeated
  while running; a crashed worker's job is reclaimed only after the lease
  expires (or becomes terminal after `MAX_ATTEMPTS`). Running the in-process
  worker and external worker together no longer duplicates a job.
- **Backup / restore drill:**
  `npm run db:backup -- --file=backups/backup.json` writes every table with
  counts and a SHA-256 manifest. `npm run db:restore -- --file=backups/backup.json`
  restores into an empty database (or `--replace`), then verifies the checksum
  and every table count. Run a restore against a disposable database periodically.
- **Browser + load smoke:** `npm run test:e2e` (with `E2E_BASE_URL`,
  `E2E_EMAIL`, `E2E_PASSWORD`) and `npm run test:load` (with `LOAD_BASE_URL`).
- **Disposable workspaces:** `npm run cleanup:test-workspaces` lists
  `@mylittleba.test` QA workspaces; add `--confirm` to delete only those.
- **Preview provisioning token:** use a durable Railway workspace API token for
  `MYLITTLEBA_RAILWAY_TOKEN` rather than the short-lived CLI session token.
