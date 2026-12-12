# Live demo capture

A genuine, unseeded run: a request is filed, MyLittleBA interviews the
stakeholder, the BRD is generated, approved, and the plan/diagrams/prototype/
stories/handoffs are generated. Record it once, cut the waiting, add narration.

The automated attempt lives in `scripts/demo-live.ts`. It records the right
flow but the answer loop is still unreliable against a live model (the first
request created, discovery asked one question, and the automated answer did not
advance). Use this manual capture instead; it takes about 15 minutes.

## Before you record

1. Turn the demo workspace on: set `DEMO_MODE=1` on the Baton service and wait
   for the deploy.
2. Sign in at `https://app.bedifferentpackaging.com/login` as
   `ada@acme.test` / the demo password.
3. Use a 1440×900 window, 100% zoom, bookmarks bar hidden, notifications off.
4. Start a screen recorder (OBS, Loom, or Xbox Game Bar). Record the browser
   tab or the window, not the whole desktop.

## Part 1 — request and discovery (≈60s of footage)

1. Go to **Requests → New request**.
2. Title: `Artwork approval before print`.
3. Description: `Operations needs an approval step before any print run, with a
   version trail and the approved design locked to the order.`
4. Click **File request**.
5. On the request page, open **Paste notes or a transcript instead** and paste:
   > From the ops meeting: artwork approvals happen on WhatsApp. We need a
   > queue, an approve/reject with a reason, and the approved version locked to
   > the order before print.
6. Click **Add to transcript** and wait for the first question (10–30s).
7. Answer two or three questions. Good answers:
   - `Stockists and account managers send artwork on WhatsApp; ops renames it and emails the printer.`
   - `Before production starts. If a design changes, the order should hold until the new version is approved.`
   - `The account manager approves on behalf of the client. Ops can reject with a reason and the stockist uploads a new version.`
8. Keep answering until **Confirm brief and draft the BRD** appears, then click it.
9. **Stop the recording** (or leave it running and cut this wait later).

## Wait

The BRD is generated in the background. Poll the request page every 20–30s until
**Business Requirements (BRD)** appears. Usually under two minutes.

## Part 2 — the generated BRD (≈40s)

1. Start recording again.
2. Scroll to **Business Requirements (BRD)**. Hold on the narrative, then the
   Gherkin block, then the acceptance criteria.
3. Scroll to **Stories** and hold.
4. Click **Approve BRD**.
5. Stop recording; the plan and team sprint now run (three to eight minutes).

## Wait

Refresh until **Delivery team** appears with tasks and the diagrams/prototype/
stories are filled in.

## Part 3 — the generated outputs (≈60s)

1. Start recording.
2. Request page → **Diagrams**: show process, lanes and state.
3. **Prototype** → open it briefly (sandboxed, one screen is enough).
4. **Stories**: sized stories with QA rules.
5. **Delivery team**: thirteen validated handoffs with dependencies. End on the
   "ready for the BA" state.

## Narration

Record separately and lay it over the cut:

- Part 1: “Start with a request in plain language. MyLittleBA interviews the
  stakeholder, asks one question at a time, and freezes the brief.”
- Part 2: “Then it writes the BRD live — narrative, Gherkin, acceptance
  criteria — and stops for your approval.”
- Part 3: “Approve it, and the plan, diagrams, prototype, stories and delivery
  handoffs are generated from that brief — no code is written.”

## After recording

1. Set `DEMO_MODE=0` again and wait for the deploy.
2. Delete the test requests if you used a real workspace.
3. Trim the two waits out; keep the generation visible where it is quick.
4. Save as `mylittleba-live.mp4` and link it from the README next to the seeded
   walkthrough.
