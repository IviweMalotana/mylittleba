# Workspace design — locked decisions

**Status:** locked 2026-12-04  
**Scope:** the home screen, navigation and agent model. Visual reference only —
implementation follows the existing stack (DeepSeek, no new design tooling).

## The product in one line

A BA opens one screen, records a session or picks a specialist, reviews the
deliverable, approves it, and moves on.

## Locked decisions

1. **The centre is record-first, with a source card.**
   Idle: `RECORD`. After a recording the centre becomes the source
   ("Customer onboarding workshop · 42 min · transcript ready") with one action:
   *use this source*. The source object is reusable across agents.

   **Interim (shipped):** until the source object exists, the centre is
   `NEW REQUEST` — *brief or session* — and opens the request form. It must not
   say RECORD while it cannot record.
2. **Agents are named by output, not role.**
   Requirements · User stories · UML · UX design · Process map · Tech spec ·
   Testing · Release notes.
   Internal roles (BA, copy, frontend, backend, DevOps, docs) appear on a run
   and in the activity log, never as navigation.
3. **Approvals live on the home screen.**
   A thin “needs you” strip above the deliverables. The activity log is history,
   not an inbox.
4. **Context is one pill: Project → Feature → Version.**
   Versions only appear for Testing, Release and Technical. Components, stories
   and artefact links live inside the output record.
5. **Team and roles are hidden until multi-user exists.**
   Settings contains account, connections, data/approval policy and security.
   No team screen in the single-BA product.

## Home anatomy

```text
[logo]                              [settings]
                ○ ○ ○
            ○   RECORD   ○
                ○ ○ ○
        "Record, or choose a source."
   Needs you · 2 approvals
────────────────────────────────────────
 Recent runs              Deliverables
 Connections
```

- The circle is the identity. No gradients, no decorative motion.
- A running agent gets a dashed ring; the centre line says what is running.
- Selecting an agent filters recent runs and shows what that agent produces.
- The activity log lists runs; each row opens the request/output.

## Execution drawer (target)

Agent click opens a right-hand drawer over the circle, not a wizard:

```text
Source    [ workshop transcript ▾ ]
Scope     [ project ] [ feature ] [ version ]   (only fields the agent uses)
Outputs   [x] BRD  [x] FRD  [ ] NFR  [ ] full pack
          [ GENERATE ]
```

Result replaces the drawer: preview, `Approve · Edit · Export · Publish`.
Publishing to Jira/GitHub is a separate approval.

## Output record (target)

```text
BRD · Requirements agent
Project / Feature / Version · Source · Draft · v3
[Approve] [Edit] [Regenerate] [Export] [Compare]
```

Draft and approved are visually distinct. Outdated artefacts are flagged with
the change that affected them, never silently regenerated.

## Shipped now

- Home: eight output agents in a ring around a record-first centre, needs-you
  line, recent runs, deliverables, connection status.
- Navigation reduced to Home · Activity · Settings.
- Activity page with role filters.
- Connections page: GitHub connect/disconnect state, Jira status, model status.
- Outputs already exist as request records: BRD, brief, diagrams, prototype,
  delivery handoffs, verification, release notes.

## Next slices

1. **Source object** — recording, transcript, consent, retention, reuse across
   agents (the centre currently opens a new request, where discovery capture
   lives).
2. **Execution drawer** — agent-scoped run with source, scope and output
   selection; independent runs per agent.
3. **Output record page** — artefact-first view with versions, approval,
   compare, export.
4. **Outdated/impact review** — flag affected artefacts when a requirement
   changes.
