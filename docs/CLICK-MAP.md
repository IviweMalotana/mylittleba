# Click map — what every button does

A page-by-page, control-by-control walkthrough of MyLittleBA, read from the
shipped code (`src/app`, `src/app/actions`, `src/components`). Each entry is
written as **"When you click X, then Y."**

Use it for demos, QA scripts and support answers. Where a control is role-gated,
the gate is named. Where the work is asynchronous, the entry says what the
worker does and what you see while it runs.

> MyLittleBA is preparation-only. No button writes code, pushes a branch or
> opens a pull request. Anything that sounds like "build" ends at a validated
> development spec or a handover pack.

---

## 0. The shell (every signed-in page)

| Control | When clicked |
| --- | --- |
| **MyLittleBA** wordmark (top left) | Goes to `/dashboard`. |
| **Home** | `/dashboard` — the agent room. |
| **Design** | `/design` — current design truth, proposals, version history. |
| **Activity** | `/activity` — every agent run, filterable by role. |
| **Settings** | `/settings` — workspace, integrations, security, privacy. |
| **Admin** (platform admins only) | `/admin` — cross-tenant back office. Hidden for company roles. |
| **Requests badge / Inbox** | `/requests` or `/inbox`; the count is the same list from `src/lib/attention.ts` — items waiting on a person. |
| **Sign out** (bottom of the sidebar) | `logout` action destroys the session row, clears the cookie, lands on `/login`. |
| No click: auto-refresh | While a request is active or a prompt run is queued/running, `AutoRefresh` polls and repaints. You never need to refresh manually. |

The sidebar is deliberately bare: Home, Design, Activity, Settings, plus Admin.
Every other surface (requests, projects, knowledge, members, releases,
connections) is reached from a link on those pages.

---

## 1. Auth

### `/login`

| Control | When clicked |
| --- | --- |
| **Sign in** | Posts email + password to `login`. Password is verified with scrypt; failures are rate-limited per email+IP. On success a session cookie is set and you go to `/dashboard` (or `?next=` if it is safe). If the account has 2FA, you go to `/login/mfa` instead — no session yet. |
| **Continue with demo** (only when `DEMO_MODE` is on) | `enterDemo` logs into the shared demo workspace. Production has `DEMO_MODE=0`, so the button is absent. |
| **Create an account** | `/register`. |
| **Forgot password?** | `/forgot-password` — mails a single-use reset link if the address exists; always shows the same confirmation, so it cannot be used to enumerate accounts. |

### `/login/mfa`

| Control | When clicked |
| --- | --- |
| **Verify** | Checks the 6-digit TOTP (or a recovery code). Correct → session created, `/dashboard`. Wrong → error, pending cookie stays, attempts are rate-limited. |
| **Use a recovery code** | Switches the form to the recovery-code input; each code is single-use and is consumed on success. |

### `/register`

| Control | When clicked |
| --- | --- |
| **Create account** | `registerCompany` validates the form (name, email, password ≥ 10 chars, not breached, workspace name) in one transaction: creates `User`, `Company`, `OWNER` membership, default methodology and writing style. Then it signs you in and redirects to `/onboarding` — not the dashboard, so first run starts with setup. |
| **Sign in** | `/login`. |

### `/forgot-password` · `/reset-password`

| Control | When clicked |
| --- | --- |
| **Send reset link** | Creates a hashed, expiring token and emails the link. The response is identical whether or not the email exists. |
| **Set new password** | Validates length/breach, replaces the hash, invalidates every existing session for that user, then sends you to `/login`. |

---

## 2. `/onboarding` — first-run checklist

Each row is a link, not a form. The tick is computed, not clickable.

| Row | When clicked |
| --- | --- |
| **Connect GitHub** (or "Connected") | `/settings#repos` or the OAuth start route. The row ticks itself once `Company.githubConnected` is true. |
| **Pick a methodology** | `/settings` — the methodology editor. Ticks when a valid selection is saved. |
| **Add a repository** | `/settings#repos`. Ticks when at least one `Repository` row exists. |
| **Create a project** | `/projects`. Ticks when a `Project` exists. |
| **Set the app URL / preview URL** | `/settings` runtime section. Ticks when `appBaseUrl` is set. |
| **Start your first request** | `/requests/new`. Ticks when a `Request` exists. |
| **Link Jira** (optional row) | `/integrations/jira`. Shown as optional; never blocks. |

There is no "finish" button — the page is a mirror of workspace state.

---

## 3. `/dashboard` — the agent room

The grid is eight agent chips plus a New request card. Chips are links that
filter the room; they do not start work by themselves.

| Control | When clicked |
| --- | --- |
| **New request** | `/requests/new`. |
| **Requirements / User stories / UML / UX design / Process map / Tech spec / Testing / Release notes** | `/dashboard?agent=<key>`. The URL selects that agent: the blurb line changes, the runs list filters to that agent's roles, and an **Ask <Agent>** form appears. Click the active chip again to clear the filter. |
| **Run prompt** (inside an agent panel) | `runAgentPrompt`: creates a `PromptRun` row, enqueues a `prompt` job, and repaints via auto-refresh. The worker calls DeepSeek with that agent's system prompt (optionally with a request attached) and writes the output back onto the run. You stay on the dashboard; the card shows `queued → running → done/error`, and **Output** expands to the result. This does not change any request's status — it is a scratchpad, not a pipeline stage. |
| **Request context dropdown** | Pure form field: attaches the prompt to one request so the agent can read that request's brief/BRD. |
| **Any request title in Recent runs** | `/requests/<id>`. |
| **N items need your attention · review** | `/inbox`. |
| **Requests** (page header) | `/requests`. |

Role gate: `can.runPipeline`. For other roles the ask form is replaced by
"Your role cannot run agents."

---

## 4. `/requests` — the list

| Control | When clicked |
| --- | --- |
| **New request** | `/requests/new`. |
| **A request row / title** | `/requests/<id>`. |
| Status and priority badges | Not interactive; they read `statusLabel()` and the stored priority. |

The list is company-scoped and ordered by `updatedAt` desc; it shows the live
status of every request, including `AWAITING_APPROVAL`, `AWAITING_TEAM_VALIDATION`
and `READY_FOR_DEV`.

---

## 5. `/requests/new` — file a request

| Control | When clicked |
| --- | --- |
| **Create request** | `createRequest` validates title/description, resolves repo (request → project → company default), stores type, priority, project, Jira key and prototype URL, then **enqueues `to_approval`** and redirects to `/requests/<id>`. You land on a `DISCOVERY` request with the interview panel already open. |
| **Repository** select | Picks which repo the request is about; empty uses the company default. |
| **Project** select | Optional link to a `Project`; supplies Jira project key and design context. |
| **Existing Jira issue or epic** | Stored as `jiraIssueKey` if it matches `KEY-123`; delivery tickets then point at it. |
| **Priority** | Stored on the request; shown on the detail header. |
| **Design prototype URL** | Stored and surfaced to the UX agent as design context. |

Nothing is generated at creation time — the pipeline starts on the next page.

---

## 6. `/requests/<id>` — the main screen

One long page, ordered by pipeline stage. Sections appear as they become
relevant. Role gates are noted per control.

### 6.1 Header

| Control | When clicked |
| --- | --- |
| **Download handover pack** | `GET /api/requests/<id>/handover` — streams a zip of the brief, BRD, stories, diagrams, prototype and delivery spec. Company-scoped, auth required, no tokens inside. |
| Status / type badges | Read-only. |

### 6.2 Pipeline card

| Control | When clicked |
| --- | --- |
| **Restart pipeline** (only when status is `FAILED`) | `retryRequest` clears the failure, resets the stage that broke and re-enqueues the right job (`to_approval` or `after_approval`). It does not duplicate completed artifacts. |
| Step chips (UX check → BRD → Impact → Plan → Tickets → Team → Ready) | Not clickable; they reflect `stepState()`. |
| Agent activity list | Read-only `AgentRun` rows: role, step, model, elapsed. |

### 6.3 Product owner card (when a decision exists)

| Control | When clicked |
| --- | --- |
| **Accept product decision** | `acceptProductDecision` stamps `validatedAt`, records the BA as validator and logs `PipelineEvent`. This is the only way a `NOW` becomes "validated NOW". |
| **Override decision → Save override** | `overrideProductDecision` rewrites the decision (`NOW/NEXT/LATER/NO`) with a note, marks it unvalidated again, and logs the change. Nothing downstream moves until it is re-accepted. |

Role gate: `can.manageProduct`. Others see the card read-only.

### 6.4 View the UI

| Control | When clicked |
| --- | --- |
| **Open the live app ↗** | Opens `Company.appBaseUrl` in a new tab. |
| **View this change (preview) ↗** | Opens the preview URL template for this request's branch, if the company configured one. |
| Missing URL hint | Links to `/settings`; nothing is clickable until a URL is saved. |

### 6.5 Jira card

| Control | When clicked |
| --- | --- |
| **Link issue / Update link** | `linkJiraIssue` validates `KEY-123`, reads the issue through the company's Jira connection, stores the key + summary snapshot on the request, and shows the issue title/status. Bad key or missing connection → inline error, nothing stored. |
| **Sync from Jira** | Re-reads the issue and refreshes the stored snapshot (status, assignee, summary, URL). |
| **Comment status on Jira** | Posts a generated status comment (current pipeline stage + link back) onto the issue. Requires a live connection. |
| **Unlink** | Clears `jiraIssueKey` and the snapshot. The Jira issue itself is untouched. |

Role gate: `can.runPipeline`. Requires `Project.jiraProjectKey` for ticket
creation, but linking works at request level.

### 6.6 Stakeholder link card

| Control | When clicked |
| --- | --- |
| **Create link** | `createStakeholderLink` mints a 32-byte random token, stores only its hash plus expiry (+14 days), and shows the full `/share/<token>` URL once in a read-only field. Audit event recorded. |
| **Revoke link** | Marks the link revoked immediately; the public page starts returning "link unavailable". Revocation is permanent — create a new link instead. |
| Feedback list | Read-only: decision badge, comment, timestamp, who left it. Never shows the token. |

Role gate: `can.runPipeline` for create/revoke. Anyone can read existing
feedback in the workspace.

### 6.7 Discovery panel

| Control | When clicked |
| --- | --- |
| **Start the interview** | `askNextQuestion` enqueues nothing — it calls the model inline with the company profile, methodology and any transcript, and writes the first agent question as a `DiscoveryTurn`. The panel flips to "Waiting on the stakeholder". If the model is unavailable, a deterministic question is used and labelled as such. |
| **Send answer** | `answerDiscovery` stores the stakeholder turn, then asks the model for the next question or a `READY` verdict. Either a new question appears, or the badge switches to "Ready to confirm". |
| **Ask the next question** | Same as start: requests the next question from the model using the transcript so far. |
| **Record stakeholder** | Starts live transcription through Deepgram (speaker-labelled). Button becomes **Stop and save**; on stop the transcript is saved as a `voice` knowledge turn via `saveVoiceTranscript` and the panel refreshes. Hidden when Deepgram is not configured. |
| **Stop and save** | Ends the audio stream, flushes the last words, saves the transcript, refreshes. Errors surface inline and do not lose the text already captured. |
| **Paste notes or a transcript instead → Add to transcript** | `addTranscript` appends the pasted text as a stakeholder turn (clipped length), so you can run the interview from a meeting note without voice. |
| **Confirm brief and draft the BRD** | `confirmDiscovery` marks discovery confirmed, stores the confirmed brief, enqueues `to_approval` and redirects to the same page. The worker runs UX check → BRD → impact and parks the request at `AWAITING_APPROVAL`. |

Role gate: `can.runPipeline`.

### 6.8 BRD and approval

| Control | When clicked |
| --- | --- |
| **Approve BRD** | `decideBrd` with `ACCEPTED`: records the decision, then enqueues `after_approval`. The worker runs plan → Jira tickets → delivery-team sprint, then parks at `AWAITING_TEAM_VALIDATION`. Auto-refresh keeps the page live. |
| **Alter** | Local state only — swaps the card into an edit form for narrative + Gherkin. Nothing is saved yet. |
| **Save & approve** | `decideBrd` with `ALTERED`: stores your edited narrative and Gherkin, keeps a note, then behaves exactly like Approve — `after_approval` is enqueued. |
| **Cancel** (in Alter/Reject) | Returns the card to the three-button state; no request change. |
| **Reject** | Local state only — swaps to a reason field. |
| **Confirm reject** | `decideBrd` with `REJECTED`: stores the reason, sets status `REJECTED`, logs the event. Nothing is generated or queued; the page says "No code was touched." |

Role gate: `can.runPipeline`.

### 6.8a Business case

| Control | When clicked |
| --- | --- |
| **Generate business case** | Calls the model with the request, confirmed brief, BRD, stories and plan, and stores a business case: problem, options (always including "Do nothing"), recommendation, benefits, risks, success measures and assumptions. Costs stay qualitative — the model is instructed never to invent figures. Falls back to a deterministic three-option case when no provider is configured. |
| **Regenerate** | Replaces the stored case with a fresh draft. Edits are lost; the confirmation is the button label. |
| **Edit business case → Save** | Stores your edits to the problem, recommendation, benefits, risks, measures and assumptions. Options are edited one per line as `name \| cost \| benefit \| risk \| yes/no`; descriptions from the generated version are preserved when the name matches. |
| **Download handover pack** | Now includes `business-case.md` when a case exists. |

Role gate: `can.runPipeline`.

### 6.9 Stories

| Control | When clicked |
| --- | --- |
| **Edit story → Save** | `updateStory` stores a version snapshot of the prior fields, applies the edit (`asA/iWant/soThat`, acceptance criteria, size, points, confidence, frontend/backend/UX/testing notes, QA rules, Playwright hints, files), and logs the change. |
| **Ask for a change → Apply** | `reviseStory` sends the story plus your instruction to the model and writes the revised fields, keeping a snapshot. The original is restorable. |
| **Restore** (a previous version) | `restoreStoryVersion` re-applies that snapshot as a new version — history is append-only, nothing is deleted. |

### 6.10a Traceability

| Control | When clicked |
| --- | --- |
| **Download CSV** | Streams the requirements traceability matrix: every BRD and story acceptance criterion with its story, QA rule count, test-plan state, validation state, approval state and whether it is covered. Company-scoped; no tokens inside. |
| No click: the matrix itself | Computed on render from the BRD, stories, QA delivery task, validation runs and approvals. A row is "covered" when a test plan exists or a run has been recorded — coverage is not the same as a pass. |

### 6.10 Validation

| Control | When clicked |
| --- | --- |
| **Run validation** | `runValidation` enqueues a validation job with before/after URLs, optional story and note. The worker plans steps with the model, drives headless Chromium via `playwright-core`, screenshots each step and stores verdict + evidence. The page shows `queued → running → passed/failed` with screenshots. |
| Before/After URL fields | Defaulted from company settings; the after URL is required. |
| Approval note / approve | Where shown, records a human sign-off on the run without rewriting the automated verdict. |

Role gate: `can.runVerification` (QA).

### 6.10b UAT

| Control | When clicked |
| --- | --- |
| **Generate UAT pack** | Turns acceptance criteria into testable UAT scenarios (steps, expected result, data), stored per request. Regenerating carries across recorded results when the criterion text still matches, so results are not wiped. |
| **Save result** (per scenario) | Stores the outcome (`pending` / `passed` / `failed` / `blocked`), a note and who tested it. All scenarios passed shows "Ready for business sign-off". |
| **Log defect** | Adds a defect with title, severity, steps, expected and actual. Defects have their own lifecycle: open → in progress → fixed → verified → closed. |
| **Update** (a defect) | Moves the defect to the selected state; verified/closed stamps a resolution date, reopening clears it. |
| **Regenerate pack** | Rebuilds scenarios from the current criteria, keeping matching results as above. |
| Download handover pack | Includes `uat/plan.md` and `uat/defects.md` when they exist. |

Role gate: `can.runPipeline` to generate and manage defects; QA (`can.runVerification`) can record scenario results.

### 6.11 Design proposal

| Control | When clicked |
| --- | --- |
| **Generate proposal** | `createDesignProposal` diffs the request's text against the current `DesignVersion` (hash-deduped) and stores screens/changes for this request. Base version is recorded, so "behind current" is visible later. |
| **Approve** | `decideDesignProposal` with `approve` marks the proposal accepted. It does **not** mutate the current design truth — truth only changes when a new code baseline produces a new `DesignVersion`. |
| **Reject** | Marks it rejected with the note. The current truth is unchanged. |

Approvals are deliberately unable to hand-edit design: design truth is
code-derived by policy.

### 6.12 Prototype and diagrams

| Control | When clicked |
| --- | --- |
| **Open prototype** | `/api/prototypes/<id>` — served with a strict CSP into a sandboxed iframe (no `allow-same-origin`). Model-produced HTML is never trusted. |
| **Generate missing diagrams** | `generateMissingDiagrams` asks the model for only the diagrams that do not exist yet, sanitises the Mermaid source and stores each one. Existing diagrams are untouched. |
| **Save diagram** | `updateDiagram` sanitises and stores the edited source, keeping the previous version. |
| **Restore** | `restoreDiagramVersion` re-applies an older source as the new current version. |
| **Ask for a change** | Sends the diagram + instruction to the model; the sanitised result replaces the source and is versioned. |

### 6.13 Delivery team

The list is ordered so dependencies come first. Each task shows role, status,
dependencies, brief, draft output and BA note.

| Control | When clicked |
| --- | --- |
| **Validate** | `validateDeliveryTask` is allowed only when every dependency is already validated. Records the validator, timestamp and optional note; the task badge becomes "validated". |
| **Request changes** | `requestDeliveryTaskChanges` stores the note, sets the task back to a needs-changes state and logs the event. The owning agent must be re-drafted. |
| **Validate all ready handoffs** | Validates every task whose dependencies are already satisfied, in dependency order. Tasks still blocked are skipped. |
| **Re-draft failed agents (n)** | `redraftFailedDeliveryTasks` re-queues only the tasks that came from a deterministic fallback, so real model output is never overwritten. |
| **Mark ready for development** | `startDeliveryBuild` requires **all tasks validated AND a validated `NOW`**. It stamps `teamValidatedAt`, sets the spec `READY_FOR_DEV` and writes the development spec. It writes no code, opens no PR. If a condition is missing the button is not rendered and the blockers are listed instead. |

Role gate: `can.runPipeline` to validate/start; others see read-only text.

### 6.13a Change and training pack

| Control | When clicked |
| --- | --- |
| **Generate change pack** | Produces the people side of the change from the BRD and stories: audience, user guide, 30-minute training outline, internal comms email and FAQ. |
| **Edit change pack → Save** | Stores edits. FAQ is edited one per line as `question \| answer`. |
| **Regenerate** | Replaces the pack with a fresh draft. |
| Download handover pack | Includes `change/user-guide.md`, `change/training-outline.md`, `change/comms-email.md` and `change/faq.md`. |

Role gate: `can.runPipeline`.

### 6.14 Delivery tickets, build, QA, PR, activity

| Control | When clicked |
| --- | --- |
| Ticket links | Open the linked Jira issue or the stored external URL. |
| Build/QA rows | Read-only legacy surfaces; the preparation-only pipeline never fills them. |
| **Activity** | Read-only chronological `PipelineEvent` log for the request: stage, level, message, timestamp. |

---

## 7. `/design` — design truth

| Control | When clicked |
| --- | --- |
| **Connections** (header) | `/connections` — connect the repo/figma that supplies the code baseline. |
| **A version in Version history** | `/design?version=<id>` — switches the page to that immutable snapshot; a "viewing" badge marks it. |
| **A proposal row → request title** | `/requests/<id>` where you approve or reject it. |
| **Base version id** | `/design?version=<id>` for the version the proposal was generated on top of. |
| "behind current" badge | Read-only warning that the proposal predates the latest truth. |

There are no edit controls on `/design`. That is the point: truth changes only
when code changes produce a new baseline version.

---

## 8. `/delivery` — cross-request queue

| Control | When clicked |
| --- | --- |
| **RE-TRIAGE PORTFOLIO** | `runPortfolioTriageAction` ranks every open, not-yet-accepted request against the others and writes unvalidated decisions. Redirects to `?triage=ranked` (or `fallback` when no AI provider — then existing decisions are merely reordered by value/risk/confidence). Accepted decisions are never rewritten. |
| Product queue row | `/requests/<id>` to accept or override. |
| Sprint board / Build & QA rows | Read-only rollups of delivery tasks and validation runs. |

Role gate: `can.runPipeline`; otherwise `?triage=denied`.

---

## 9. `/projects`

| Control | When clicked |
| --- | --- |
| **Create project** | `createProject` stores name, repo, Jira project key, Figma key/prototype URL. Company-admin only. |
| **Edit / Save** | `updateProject` rewrites the project config; existing requests keep their stored repo snapshot. |
| **Delete** | `deleteProject` removes the project after guard checks; requests stay, lose the project link. |
| **Start baseline** | `startBaselineAction` enqueues the codebase scan for the project's repo; `/projects` shows `BaselineProgress` while it runs. The scan produces the knowledge model that feeds discovery and design truth. |
| **Seed requirements** / **Extract design** | Company job buttons (`enqueueCompanyJobAction`) queue the corpus and design-extraction jobs against the company default repo. |

Role gates: `can.manageCompany` for config, `can.runPipeline` or
`can.manageCompany` for jobs.

---

## 10. `/requirements`

| Control | When clicked |
| --- | --- |
| **Search** | Filters the local index by text; server-side query on the indexed corpus, not GitHub live. |
| Category chips | `?category=…` filter. |
| **A requirement row** | Expands/links to the stored Gherkin feature and its metadata tags. |
| **Seed / refresh index** | `CompanyJobButton` — queues `seed_requirements` for `Company.githubDefaultRepo`, stamps `Project.baselineAt`. |

---

## 11. `/knowledge`

| Control | When clicked |
| --- | --- |
| **Save profile** | `saveCompanyProfile` stores `Company.about` and `Company.voice`; these are prepended to every discovery/BRD/planner prompt. |
| **Add note** | `addKnowledgeNote` stores a titled note (or a pasted glossary/decision) as company knowledge. |
| **Upload** | `uploadKnowledge` reads a text file in the action (200 KB cap), stores content as a `KnowledgeItem`, never serves it publicly. |
| **Add asset** (design rule, copy rule, brand, component, prototype, screenshot, document) | `addCompanyAsset` validates kind and URL, stores the asset in the strict UX/copy input library. Company-admin only. |
| **Delete** (note or asset) | `deleteKnowledge` / `deleteCompanyAsset` removes the row after ownership check. |

---

## 12. `/connections`

| Control | When clicked |
| --- | --- |
| **Connect GitHub** | `/api/oauth/github/start` → GitHub consent → callback stores the encrypted token, sets `githubConnected`. |
| **Scan codebase** | `scanCodebase` queues the repo read that builds the knowledge index. |
| **Manage repos** | `/settings#repos`. |
| **Disconnect GitHub** | `disconnectGithub` clears the token and connection flags. Indexed data stays until re-scanned or deleted. |
| **Start baseline** | Same baseline job as `/projects`. |
| **Link Jira** | `/integrations/jira` — connect site + email + API token. |
| **Connect Figma** | `connectFigma` verifies the token against the file first, then stores it encrypted. Bad token or file key → inline error, nothing stored. |
| **Disconnect Figma** | `disconnectFigma` clears the token; project overrides remain but stop resolving. |
| **Model routing / voice** | `/settings`. |

---

## 13. `/members`

| Control | When clicked |
| --- | --- |
| **Add member** | `addMember` attaches an existing account by email, or creates a lightweight account, and returns a one-time temp password when a brand-new account is made. Role must be one of ADMIN / COLLABORATOR / STAKEHOLDER (plus the richer domain roles in the form options). |
| **Role dropdown → Save** | `changeRole` updates the membership; you cannot demote the last owner. |
| **Remove** | `removeMember` deletes the membership after the same owner guard. The user account itself survives. |

Role gate: `can.manageMembers` (owner/admin). Others see a read-only table.

---

## 14. `/releases`

| Control | When clicked |
| --- | --- |
| **Publish release** | `publishRelease` validates the version (`^[A-Za-z0-9][A-Za-z0-9._-]*$`) and optional summary, stores a `Release`, and links the tickets it was built from. |
| **Draft release notes** | `runReleaseNotes` sends the linked tickets + audience to the model and stores customer / technical / internal notes. Fallback output is labelled deterministic. |
| Audience tabs | Read-only switch between the three note sets. |
| Ticket links | Open the request or the stored PR URL (if any). |

Role gate: `can.runPipeline`; company-admin for editing company release settings.

---

## 15. `/inbox`

Read-only. It is the same list as the attention count: requests waiting on a
person at `AWAITING_APPROVAL`, `AWAITING_TEAM_VALIDATION`, failed jobs, or
changes requested. Clicking a row opens the request. There is no "dismiss" —
resolving the underlying state empties the row.

---

## 16. `/share/<token>` — public stakeholder page

No login. The token is the credential.

| Control | When clicked |
| --- | --- |
| **Approve / Request changes / Comment** | `submitStakeholderFeedback` re-resolves the token hash, checks expiry and revocation, then stores a `StakeholderFeedback` row with the decision, comment and timestamp. Rate-limited per token/IP. Invalid or expired token → the action refuses and the page shows an unavailable state. |
| Any internal link | None are rendered. The page shows only the confirmed brief, BRD, stories that are safe, and existing stakeholder comments. No costs, no tokens, no delivery tickets. |

Tokens are never logged. The URL is shown once in the workspace and can be
revoked there at any time.

---

## 17. `/settings`

| Control | When clicked |
| --- | --- |
| **Connect GitHub / Disconnect** | As in `/connections`. |
| **Load repo suggestions** | `loadGithubRepoSuggestions` calls GitHub with the stored token and lists repos you can add. Errors (bad scope, expired token) show inline. |
| **Add repository** | Stores a `Repository` row, optionally as default. |
| **Set default** | Marks that repo as `Company.githubDefaultRepo`. |
| **Save runtime** | Stores app URL, preview template, QA account email, encrypted QA password and `requireBrowserVerification`. |
| **Methodology selector → Save** | `saveMethodology` validates the selection against the catalogue, stores `methodologyConfig`, and the resolved blueprint starts feeding discovery/BRD/planner prompts. |
| **Writing style → Save** | `saveWritingStyle` stores structured style rules; they are injected into discovery, BRD, planner and release prompts. |
| **Team / Security / Audit** | `/members`, `/settings/security`, `/settings/audit`. |
| **Export workspace** | `GET /api/company/export` — company-scoped JSON export (no secrets). |
| **Request deletion** (owner only) | `requestCompanyDeletion` requires typing the workspace slug, freezes the workspace and schedules a hard purge after the grace period. The worker deletes even if nobody returns. |
| **Cancel deletion** | `cancelCompanyDeletion` clears the schedule while still inside the grace period. |

Role gates: `can.manageCompany` for configuration; owner-only for deletion.

### 17.1 Free workspace

MyLittleBA has no plans, checkout or payment details. There is no billing page,
no Paystack callback and no webhook. Every workspace gets every feature.

### 17.2 `/settings/security`

| Control | When clicked |
| --- | --- |
| **Update password** | `updatePassword` verifies the current password, checks the new one (length, breach list), rotates the hash and invalidates other sessions. |
| **Start 2FA setup** | `startMfaSetup` generates a TOTP secret, stores it encrypted but unconfirmed, and shows the otpauth URI + manual key. |
| **Confirm 2FA** | `confirmMfaSetup` checks a live code; on success sets `mfaEnabledAt`, issues recovery codes (shown once) and stores only their hashes. |
| **Disable 2FA** | `disableMfa` requires a valid current code, then clears the secret and recovery codes. |
| **Revoke all sessions** | `revokeAllSessions` deletes every session row except the current one and clears the cookies of the rest. |
| **Copy recovery codes** | Client-side copy of the one-time list. |

### 17.3 `/settings/audit` and `/api/audit/export`

Owner/admin-only, company-scoped. The page lists audit events (sign-ins,
role changes, secret changes, deletions, share links). **Export** streams
the same rows as CSV. Neither surface ever includes tokens or raw provider
payloads.

---

## 18. Free — no checkout

| Control | When clicked |
| --- | --- |
| **Start** | `/register`; the workspace is created free. |
| **Sign in** | `/login`. |

There is no pricing page, checkout return or payment webhook.

---

## 19. `/console` (platform console)

The console is the operator's front door: products, SSO links, system checks.

| Control | When clicked |
| --- | --- |
| **App / Admin** per product | `ssoLink()` issues a short-lived signed hand-off and lands you in that product's app or admin surface. For MyLittleBA, Admin resolves to `/admin`. |
| **Refresh** | `refreshConsole` re-runs the health checks (database, queue depth, provider reachability, worker heartbeat) and repaints. |
| Product links | Open the product's public URL. |

Console is gated by `CONSOLE_HOST`/console auth, separate from company roles.

---

## 20. `/admin` — platform back office

Gated on `User.isPlatformAdmin` or an email in `PLATFORM_ADMIN_EMAILS`.
Company OWNER/ADMIN never grants access.

| Control | When clicked |
| --- | --- |
| **User / company rows** | Tenant detail: members, requests, sign-up date, AI cost. Read-only unless an explicit admin action is offered. |
| **Promote/demote platform admin** | Writes `isPlatformAdmin` and an audit event. |
| **AI cost** | Aggregates `AiUsage` rows by company/role/model using configurable `DEEPSEEK_PRICE_*`. |
| **Security events** | Failed sign-ins, rate-limit trips, MFA changes. |
| **System checks** | Database, queue, worker heartbeat, provider keys present. |

---

## 21. Things that deliberately do not happen

Worth saying out loud in a demo, because they are the product's promise:

- **Approve BRD** does not write code, branch or open a PR.
- **Mark ready for development** produces a development spec and handover
  pack only.
- **Approve a design proposal** does not rewrite design truth; only a new code
  baseline version does.
- **Authorising a stakeholder link** exposes the brief and BRD, never activity,
  costs, tokens or delivery tickets.
- **Checkout success in the browser** never upgrades a plan on its own.
- **Portfolio triage** never approves anything; the BA still accepts each
  decision on the request.
- **Validation runs** drive a browser against a URL; they execute no repository
  code.

---

## 22. Quick role reference

| Gate | Can |
| --- | --- |
| `can.runPipeline` | Discovery, BRD decisions, stories, diagrams, design proposals, delivery validation, Jira link, stakeholder links, portfolio triage, prompts, releases. |
| `can.manageCompany` | Settings, GitHub/Jira/Figma connections, methodology, writing style, repositories, projects, workspace deletion. |
| `can.manageProduct` | Accept or override the product decision (`NOW/NEXT/LATER/NO`). |
| `can.runVerification` | Browser validation runs and QA approvals. |
| `can.manageMembers` | Add/remove members, change roles. |
| Platform admin | `/admin` only; never granted by a company role. |

`STAKEHOLDER` sees requests and shared briefs but cannot run or approve
pipeline work. `COLLABORATOR` remains only for legacy rows.
