# MyLittleBA security, privacy and compliance plan

**Status:** working plan — what is true today, what we sell, and what we must
build before selling to regulated buyers
**Reviewed:** 2026-12-03
**Owner:** platform owner (Information Officer for POPIA purposes)
**Related:** [/security](/security) public page · [AGENTS.md](../AGENTS.md)

This document has two audiences:

1. **Customers and their security reviewers** — sections 1–8 are the posture we
   can stand behind today and the guarantees we publish.
2. **Us** — sections 9–14 are the gaps, the roadmap, and the acceptance criteria
   for closing them. Do not publish anything from section 9 as if it were done.

---

## 1. The promise

MyLittleBA handles the most sensitive material a software team has: unshipped product
decisions, business documents, design assets, customer research notes and source
code. The promise to a client is deliberately narrow and testable:

> Your workspace is isolated. Your content is encrypted in transit and secrets
> are encrypted at rest. We do not train models on your data. You can export
> everything, and you can have it deleted. Every automated action is logged and
> gated by a human before code is written.

Anything beyond that — SOC 2, ISO 27001, HIPAA, government accreditation — is
**not** claimed. A buyer who needs those should be told plainly, early.

---

## 2. What we guarantee today

Each guarantee below names the mechanism, so it can be verified in code rather
than taken on trust.

| Guarantee | How it is enforced |
| --- | --- |
| **Workspace isolation** | Every read and write carries `companyId`. Pages resolve the company from the session, never from browser input. Worker jobs resolve it from the request row. There is no cross-company query path in the app. |
| **Secrets encrypted at rest** | GitHub tokens, Jira API tokens and QA test passwords are AES-256-GCM encrypted before storage (`src/lib/crypto.ts`). They are decrypted only at the point of use in the worker and never written to pipeline events. |
| **Encrypted in transit** | The app is served over TLS only (Railway terminates HTTPS). Outbound calls to DeepSeek, GitHub and Jira use HTTPS. |
| **No training on customer data** | MyLittleBA does not use customer content to train or fine-tune models. Prompts are sent to the model provider for inference only under that provider's API terms. |
| **Human approval before development** | The pipeline stops at `AWAITING_APPROVAL` after the BRD, and at `AWAITING_TEAM_VALIDATION` after the delivery sprint. It ends at `READY_FOR_DEV`: MyLittleBA writes no code, pushes no branch and opens no pull request. |
| **BA validation of specialist work** | Thirteen delivery tasks with explicit dependencies; a task cannot be validated before the work it depends on, and the build cannot start from a partial team. |
| **Preparation, not code** | MyLittleBA stops at development-ready stories, diagrams, prototypes, handoffs and QA rules. GitHub is read-only for indexing; the builder/CI/PR stages are disabled. |
| **Preview-only browser QA** | Browser checks run against a per-branch preview and sign in with the workspace's encrypted test account. Production is never used to verify an unmerged branch. Workspaces that require browser verification fail closed when no preview exists. |
| **Audit trail** | Pipeline and security events record every stage, decision, validation and account change with timestamps. Owners and admins can export the event trail as CSV. |
| **Access control** | Role-based access (`OWNER`, `ADMIN`, `BA`, `PRODUCT`, `DEVELOPER`, `QA`) enforced server-side with `requireUser()` and `can.*` helpers. Public stakeholder links are read-only, expiring and revocable. |
| **Login protection** | bcrypt password hashing, per-IP and per-account rate limiting, and a 15-minute lockout after repeated failures. Session cookies are HttpOnly, SameSite=Lax, Secure in production, 7-day expiry. |
| **Export and no lock-in** | Requirements live in the customer's own repository as `.feature` files. Owners/admins can download the whole workspace as JSON from Settings, excluding credentials and share tokens. |
| **Erasure** | The owner schedules workspace deletion; it is frozen immediately and hard-deleted after a seven-day cancel window by the worker. Audit evidence survives and is detached from the deleted workspace. |
| **Append-only security log** | `AuditEvent` records sign-ins, MFA changes, session revocation, exports, deletion requests, share links and role changes. No update/delete API; visible in Settings → Audit log. |
| **Retention** | Worker sweeps operational records after 12 months, closed requests after 24 months and expired share links 30 days after expiry. Workspace content otherwise stays until the owner deletes the workspace. |

**What is not claimed:** no SOC 2, ISO 27001, HIPAA or PCI attestation; no
third-party penetration test report; no SSO/SAML; no customer-managed keys; no
customer-managed keys; no in-region-only processing (see §5).

---

## 3. Data inventory

| Category | Examples | Where it lives | Sensitivity |
| --- | --- | --- | --- |
| Account | name, email, bcrypt hash, role, company membership | Postgres | Personal data |
| Workspace profile | company name, what it does, how it speaks, methodology, writing style | Postgres | Confidential |
| Business documents | knowledge notes, company assets (prototype/screenshot/component/design rule/copy rule/brand/document), uploaded text | Postgres | Confidential; may contain personal data |
| Requests and analysis | request text, discovery turns, BRD, acceptance criteria, impact analysis, clarifying questions | Postgres | Confidential |
| Delivery | product decisions, delivery tasks, agent runs, delivery tickets | Postgres | Confidential |
| Code and releases | build summaries and diffs, pull request refs, verification checks, release notes | Postgres | Confidential (source code excerpts) |
| Integrations | GitHub OAuth token, Jira email/token/site, repo and project ids | Postgres (encrypted) | Secret |
| Audit | pipeline events, security events, audit events | Postgres | Confidential |
| Transient | stakeholder feedback, share tokens | Postgres | Personal data |

Not stored by MyLittleBA: payment details (there is no checkout), GitHub passwords,
customer source code beyond the excerpts the indexer reads, and end-user analytics
beyond what the model prompt needs.

---

## 4. Tenancy and access control

- **Session → membership → company.** `getCurrentUser()` resolves the user's
  membership; every page calls `requireUser()`.
- **Role checks server-side.** `can.manageCompany`, `can.runPipeline`,
  `can.runVerification`, `can.manageProduct`, `can.manageMembers`. UI hiding is
  cosmetic; the action re-checks.
- **Public surfaces.** `/share/[token]` is the only login-free surface. It shows
  the confirmed brief, BRD and a feedback form. The token is the credential:
  expiring (default 14 days), revocable, never logged, and scoped to one request.
- **Worker isolation.** Jobs carry a request id; the worker loads the company
  from that request and scopes all writes to it.
- Share tokens are stored as a SHA-256 hash for lookup plus an AES-GCM
  ciphertext for the workspace to re-display. Plaintext is never stored; legacy
  rows upgrade on first use.

---

## 5. AI processing and subprocessors

MyLittleBA sends content to a model provider to do the work. That is a subprocessor
relationship and must be disclosed as such.

**What is sent per stage:** the confirmed brief, BRD, plan, the task brief,
relevant company assets, methodology and writing-style settings, and the name of
the target repository. The builder sends file paths and selected file contents to
write a change. The QA agent receives the encrypted test account's credentials
only inside the browser session, not in the prompt.

**What is not sent:** other workspaces' data, billing details, passwords,
GitHub/Jira tokens, or the full repository.

| Subprocessor | Purpose | Data | Location |
| --- | --- | --- | --- |
| Railway | Hosting, Postgres, container runtime | All workspace data at rest | EU West (app), provider-managed DB |
| DeepSeek | Model inference for every agent | Prompts described above | Cross-border (China) — **requires SCC/IDTA + disclosure** |
| GitHub | Repository, branches, PRs, CI | Code, requirement files, diffs | US |
| Atlassian Jira | Delivery tickets | Ticket titles/bodies | Customer's site region |
| Deepgram | Live stakeholder transcription (optional) | Audio stream during capture | US |

**Commitments we can make now**

- MyLittleBA does not train models on customer content.
- The model provider is used through its API under terms that exclude training
  on API data; we will attach the provider's DPA to our own.
- Customers can opt out of optional transcription (Deepgram) entirely.

**Hard requirement before selling to EU/UK/SA enterprise:** a signed DPA with
DeepSeek (or an EU-hosted alternative such as Azure OpenAI / AWS Bedrock in an
EU region), plus a transfer impact assessment. Until then, the public page must
state the cross-border transfer plainly and offer a private-deployment option.

---

## 6. Retention schedule

| Data | Retention | Mechanism |
| --- | --- | --- |
| Active workspace data | Until deletion | — |
| Closed requests, builds, verification, releases | 24 months after last activity, then purge | Scheduled job (roadmap P1) |
| Agent runs and pipeline events | 12 months | Scheduled job (roadmap P1) |
| Stakeholder links | Expire at 14 days; purged 30 days after expiry | Existing expiry + purge job |
| Stakeholder feedback | With the request | Cascade on request delete |
| Backups | 7 days rolling | Provider snapshot policy (verify quarterly) |
| Server logs | 30 days | Platform default |

Today: personal export and workspace deletion are implemented (Settings →
Data and privacy; `/api/company/export`). The worker also runs the retention
sweep from §6 hourly.

---

## 7. Export and deletion protocol

### Export (portability)

1. Owner or admin requests an export (roadmap P1: one-click JSON export).
2. Export includes: company profile, memberships, requests, discovery turns,
   BRDs, approvals, plans, builds, product decisions, delivery tasks, agent runs,
   assets, knowledge, releases and pipeline events.
3. Delivered as a signed download link valid for 24 hours; the link is logged.
4. Repository requirements are already exported — they live in the customer's
   own repository.

### Deletion (erasure)

1. **Request.** Owner confirms in-app by typing the workspace slug. Support
   requests are verified against the owner email.
2. **Grace period.** 7 days, cancellable by the owner. The workspace is frozen
   (read-only) immediately.
3. **Execution.** Hard delete of the company row cascades to memberships,
   requests, BRDs, plans, builds, tasks, assets, knowledge, releases, events and
   share links. Users are deleted when they belong to no other workspace.
4. **Backups.** Backups age out within 7 days; a restore after deletion must
   re-apply the deletion.
5. **Evidence.** A deletion record (timestamp, scope, actor hash) is written to
   an internal log outside the customer database and retained 3 years.
6. **Subprocessors.** Deletion is propagated to the model provider and GitHub
   only where those systems retain data (they do not retain prompts beyond the
   API request under our terms).

Export and deletion are implemented: export is a signed-in JSON download from
Settings; deletion is owner-only, type-to-confirm, frozen immediately and purged
after seven days by the worker, with a cancellable grace period.

---

## 8. Regulatory mapping

### GDPR (EU/UK)

| Requirement | Position |
| --- | --- |
| Role | Customer is controller for their business content; MyLittleBA is processor. MyLittleBA is controller for account data. |
| Lawful basis | Contract (service), legitimate interests (security), consent (optional transcription). |
| DPA | Needed before enterprise sale. Template: controller/processor, subprocessor list, 48-hour breach notice, audit rights, deletion on termination. |
| International transfers | DeepSeek (China), GitHub and Deepgram (US). Requires SCCs/IDTA and a transfer impact assessment. Disclose in the DPA. |
| Data subject rights | Access, rectification, erasure, restriction, portability, objection. Route: workspace owner + `security@` contact; 30-day response. |
| Records of processing | ROPA per processing activity — to be written (P1). |
| DPIA | Required for the AI processing of business documents; template to be completed per customer where they ask (P2). |
| Breach notification | Notify controller without undue delay and within 48 hours of confirmation; controller notifies the regulator within 72 hours. |
| Security measures (Art. 32) | Encryption, tenancy isolation, least privilege, logging, patching. No formal certification yet. |

### POPIA (South Africa)

| Requirement | Position |
| --- | --- |
| Information Officer | Registered with the Information Regulator; named in the DPA and on the trust page. |
| Conditions for lawful processing | Accountability, processing limitation, purpose specification, further processing limitation, information quality, openness, security safeguards, data subject participation — mapped to the controls in §2 and §4. |
| Operator agreement | POPIA s20/s21 operator clause in the DPA, mirroring the GDPR processor terms. |
| Cross-border transfer (s72) | DeepSeek and US subprocessors require the data subject's consent or a s72(1)(a)–(d) basis, plus adequate protection. Disclose and contract for it. |
| Data subject rights | Access, correction, deletion, objection — same route as GDPR, 30 days. |
| Breach notification | Notify the Information Regulator and affected data subjects as soon as reasonably possible after discovery. |
| PAIA manual | Required for the organisation; publish with the trust page (P1). |
| Prior authorisation | Not expected for this processing, but confirm with counsel before enterprise sales. |

---

## 9. Account management

**Today**

- Email + password (bcrypt, cost 10), rate-limited and locked for 15 minutes
  after repeated failures.
- Stateless JWT session, 7 days, HttpOnly/SameSite=Lax/Secure.
- Roles with server-side enforcement; members can be invited and removed.
- No SSO, no session list, no self-serve password reset flow in-product
  (support-assisted). TOTP MFA and “sign out everywhere” are available.
- Workspace export and deletion are self-serve for the owner; ownership transfer
  is not built.

**Plan**

| Priority | Item | Acceptance |
| --- | --- | --- |
| P0 | Raise bcrypt cost to 12; migrate on next login | New hashes verify old passwords |
| P0 | Company export + deletion with grace period | §7 steps implemented and tested |
| P1 | TOTP MFA for owners/admins, enforced per workspace setting | Enrol, recover with 10 backup codes, disable requires password |
| P1 | Session revocation: session id + `revokedAt`, “sign out everywhere” | Stolen cookie dies within one request |
| P1 | Password reset by email with single-use, 30-minute token | No account enumeration |
| P1 | Owner transfer and member offboarding checklist | Audit entry per change |
| P2 | SSO/SAML for Enterprise, SCIM | IdP-initiated and SP-initiated login |
| P2 | Per-workspace IP allowlist and audit export to SIEM | Deny-by-default, signed webhook |

---

## 10. Logging, monitoring and incident response

**Now:** pipeline and security events are queryable and exportable. Application
logs are platform logs (Railway), retained 30 days. There is no dedicated
security event stream, no alerting on anomalous access, and no append-only
tamper-evident audit log.

**Plan**

- Append-only `SecurityEvent` table (login, role change, token connect/revoke,
  export, deletion, share-link create/revoke) with actor, IP hash, user agent,
  outcome. Write path restricted; no update/delete API. P1.
- Alerts: repeated auth failures, cross-tenant query attempts, export spikes,
  webhook signature failures. P1.
- Incident response runbook: severity matrix, on-call, 48h controller notice,
  72h regulator notice, customer comms template, post-mortem within 5 days. P1.
- Quarterly restore test from backups; record RPO/RTO. P1.

---

## 11. Application security practices

- TypeScript strict; no `any` in security paths.
- All server actions re-check authentication, role and company scope; UI gating
  is not trusted.
- Secrets only from env; `AUTH_SECRET` derives both the session signing key and
  the encryption key. **Rotating it invalidates sessions and makes stored
  secrets unreadable** — rotation needs a re-encryption migration.
- Provider payloads are never exposed to the browser; audit pages redact tokens.
- Dependency updates via `npm ci` + `npm audit`; review before deploy.
- CI gate: `prisma generate`, `tsc --noEmit`, 23 offline tests, `next build`.
- Roadmap: SAST, dependency scanning, secret scanning, annual penetration test.

---

## 12. What to publish on `/security`

The public page should state, in plain language:

1. The promise in §1, with the mechanisms named.
2. Subprocessors and cross-border transfer, including DeepSeek.
3. Retention summary and how to request export or deletion.
4. GDPR and POPIA rights, the Information Officer, and the contact address.
5. Honest gaps: no SOC 2/ISO, no SSO, no customer-managed keys, no
   in-region-only processing.
6. A “request a DPA” action.

Never publish the retention table or deletion promise until the jobs exist.

---

## 13. Roadmap to “enterprise-ready”

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| **Now → 30 days** | Honest trust page; DPA template; subprocessor list; company export; company deletion with grace period; bcrypt 12; share-token hashing | A security reviewer can read the page and find no false claim; export/delete work end to end |
| **30 → 90 days** | MFA, session revocation, password reset, append-only security events, retention jobs, restore test, incident runbook | MFA enforced for owners; deletion propagates through backups on restore; alerting live |
| **90 → 180 days** | ROPA, DPIA template, PAIA manual, transfer impact assessment, DeepSeek DPA or EU-hosted inference, pen test | DPA pack complete; pen-test highs closed; EU/SA enterprise questionnaire passes |
| **6 → 12 months** | SOC 2 Type I then Type II; ISO 27001 if demanded; SSO/SCIM; customer-managed keys; regional processing | Audit report issued; enterprise security review passed |

---

## 14. Open decisions

1. **Model hosting.** Stay on DeepSeek (cheap, cross-border) or move inference to
   an EU-hosted provider for regulated buyers? Cost vs. sales friction.
2. **Data residency.** Single EU region now; do we offer US/SA residency?
3. **Deletion grace period.** 7 days, or 30 for enterprise?
4. **Certification timing.** SOC 2 Type I before or after the first enterprise
   contract?

---

*This plan is engineering and product intent, not legal advice. Have counsel
review the DPA, PAIA manual and transfer impact assessment before relying on
them.*
