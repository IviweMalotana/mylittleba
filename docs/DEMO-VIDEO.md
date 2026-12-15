# Demo video

A repeatable, genuine screen recording of the app — with narration. No generated
footage.

## Full feature tour (current)

`public/videos/` (served at `/demo`) holds the current, narrated tour of every surface:

| Clip | Length | Covers |
| --- | --- | --- |
| `mylittleba-full-tour.mp4` | ~4:50 | Everything below, in one file |
| `01-overview.mp4` | 17s | Agent room, agent chips, Ask-an-agent prompt runs |
| `02-requests-discovery.mp4` | 22s | Requests list, filing a request, discovery interview |
| `03-brd-business-case.mp4` | 27s | BRD, approve/alter/reject, business case |
| `04-stories-impact-traceability.mp4` | 28s | Stories, corpus impact, traceability matrix + CSV |
| `05-design-prototype.mp4` | 32s | Diagrams, clickable prototype, design truth and proposals |
| `06-delivery-team.mp4` | 28s | Product decision, delivery handoffs, Jira tickets |
| `07-validation-uat.mp4` | 28s | Browser validation, UAT scenarios and defects, change pack |
| `08-share-inbox.mp4` | 21s | Stakeholder link, public share view, inbox |
| `09-knowledge-projects.mp4` | 24s | Knowledge, projects, requirements corpus, connections |
| `10-releases-delivery-activity.mp4` | 19s | Releases, delivery portfolio, activity |
| `11-team-settings-audit.mp4` | 23s | Members, settings, security, audit log |
| `12-admin-closing.mp4` | 19s | Platform admin (no billing), free terms, close |

Recorded against the local production build and the seeded `video-demo`
workspace. Audio is Microsoft Edge neural TTS, mixed per chapter at the exact
chapter start time.

### Re-record the tour

```bash
npm install --no-save msedge-tts ffmpeg-static ffprobe-static
npm run build
COOKIE_INSECURE=1 APP_URL=https://mylittleba.bedifferentpackaging.com \
  DEEPSEEK_API_KEY=dummy-local-demo-key npx next start -H 127.0.0.1 -p 3100

npx tsx scripts/seed-video-demo.ts

# narration (per chapter)
DEMO_SCRIPT=scripts/demo-tour.json DEMO_OUT=tmp/demo-tour/vo npx tsx scripts/demo-voiceover.ts

# clips + full tour into public/videos/ (served at /demo)
APP_URL=http://127.0.0.1:3100 CHROMIUM_PATH="<chrome path>" npx tsx scripts/demo-tour.ts
```

`scripts/demo-tour.json` is the single source of truth for clip order, captions
and narration. `scripts/demo-tour.ts` maps chapter ids to Playwright actions.

## Original 60-second cut

`docs/assets/mylittleba-demo.mp4` is the original 60-second walkthrough
(superseded by the tour above; kept for the old README link).

## What it is

- `scripts/seed-video-demo.ts` — idempotent demo workspace: company
  **Northwind Coffee**, two staged requests (one awaiting approval, one ready for
  dev), a code-derived design version and an approved design proposal, plus a
  connected Jira so the workspace reads like a real one.
- `scripts/demo-narration.json` — the voiceover script, one segment per chapter.
- `scripts/demo-voiceover.ts` — synthesizes each segment with a neural voice
  (Microsoft Edge TTS, no API key) and records its duration.
- `scripts/demo-video.ts` — Playwright recorder: signs in on a separate context
  (credentials never appear on screen), records at 1440×900, overlays chapter
  captions, holds each chapter for the length of its narration, and muxes the
  voiceover onto the silent cut.

Output:

- `tmp/demo-video/mylittleba-demo.mp4` — silent cut
- `tmp/demo-video/mylittleba-demo-voiced.mp4` — narrated cut
- `docs/assets/mylittleba-demo.mp4` — the version linked from the README

## Run

```bash
npm install --no-save msedge-tts ffmpeg-static ffprobe-static
npm run build
npx next start -H 127.0.0.1 -p 3100   # POSIX: npm start
npm run demo:seed
npm run demo:voiceover                # writes tmp/demo-video/vo/timings.json
APP_URL=http://127.0.0.1:3100 npm run demo:video
```

`DEMO_EMAIL` / `DEMO_PASSWORD` override the seeded credentials, `DEMO_VOICE`
overrides the voice (default `en-ZA-LukeNeural`). `CHROMIUM_PATH` points at a
browser if Playwright's is not in the default location.

Without the TTS step the recorder still runs and produces the silent cut; the
narration is optional and never blocks the recording.

## Notes

- The video shows the demo workspace only; the real workspace, tokens and Jira
  connections are never opened.
- Re-running the seed wipes and recreates only the `video-demo` company and
  `alex@northwind.test`.
- Recording is headless, so it can run on CI or a server.
- Voice: Microsoft Edge's neural TTS endpoint, called per segment. No key, no
  account; if the endpoint is unavailable the script exits before recording.
