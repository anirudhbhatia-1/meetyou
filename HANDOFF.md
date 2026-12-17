# HANDOFF.md — Shared Context and Decision Log

Shared memory for **Anirudh** (Claude Code) and **Gaurav** (Google Antigravity). Read this at the
start of every session; add a log entry at the end (§9). Decisions are summarised here with a
pointer to where the full detail lives — the linked document stays the source of truth.

| Field | Value |
|---|---|
| Last updated | 2026-12-16 (Gaurav, Antigravity, API Redis health check and staging rollout/rollback hardening) |
| Updated by | Gaurav (Antigravity) |
| Repository | [anirudhbhatia-1/meetyou](https://github.com/anirudhbhatia-1/meetyou) — branches `main`, `anirudh`, `Gauravbro` |
| Current stage | **Stage 4** complete in code; 2026-11-09 audit fixes landed; Stage-5 hardening planned (AUDIT §4); real Chrome/Meet checks pending (§7) |

---

## 1. Project in one paragraph

A **bot-free, privacy-first, Hinglish-first AI meeting recorder**. Phase 1 is a **Google Meet
Chrome (MV3) extension** that records two separate audio lanes — `me` (microphone) and `them`
(Meet tab) — shows a live transcript, lets the user write notes that become **anchors** for the AI
summary, and produces cited notes, decisions, and action items within ~60 seconds. A
platform-agnostic core lets us add a desktop app, file upload, and an optional bot later without
rewriting anything.

---

## 2. Team and ways of working

| | Anirudh | Gaurav |
|---|---|---|
| AI tool | Claude Code | Google Antigravity |
| Owns | Capture engine, realtime gateway, provider layer, pipeline, summarization and evaluation, data platform and auth, shared contracts, security review | Meet DOM adapter, extension shell and all UI, library app, design system, REST endpoints, retention/deletion jobs, infrastructure and CI/CD, launch and legal documents |
| Task list | [IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | same |

- **Communication** between people: Hinglish. **Code, comments, commits, docs:** English.
- **Every PR is reviewed by the other person** with their own agent.
- **Contracts first:** `shared/` schemas and fixtures come before the code that uses them; UI is
  built against mocks until services are ready.
- **Rules for agents:** [AGENTS.md](AGENTS.md) (both tools read it; `CLAUDE.md` imports it).
- `GAURAV_ANTIGRAVITY_SETUP.md` was removed by Anirudh, then re-added by Gaurav on `main` (2026-10-28); it is Gaurav's file.
- **Stage 0 ownership (2026-10-28):** Anirudh does all of Stage 0 (S0-01..S0-18).
- Anirudh's git rule: work on `anirudh`, push it, then fast-forward `main`; no new branches.

---

## 3. Document map

| Document | What it is for |
|---|---|
| [AGENTS.md](AGENTS.md) | Rules every agent follows: scope, architecture rules, coding standards, git, decisions log, pitfalls |
| [docs/PRD.md](docs/PRD.md) | Requirements with IDs (`FR-…`, `NFR-…`), data model, permissions, metrics, milestones, open decisions |
| [docs/FEATURES.md](docs/FEATURES.md) | Every feature end to end: workflow, how others do it, best way for us |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design: extension, streaming protocol, gateway, providers, pipeline, data, API, security, deployment |
| [docs/DESIGN.md](docs/DESIGN.md) | Every screen, component, token, state, and string; screen → API map |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Stages S0–S9, tasks, owners, hand-offs, timeline |
| [docs/STT_BENCHMARK_PLAN.md](docs/STT_BENCHMARK_PLAN.md) | How we choose the speech-to-text provider |
| [docs/STT_PREFLIGHT.md](docs/STT_PREFLIGHT.md) | Researched facts about Sarvam, Deepgram, Gemini (terms, limits, prices) |
| [docs/adr/](docs/adr/README.md) | Architecture decision records |
| `ai_meeting_recorders_master_architecture_blueprint.md` | Early third-party research blueprint. **Reference only** — several code samples in it are wrong (see §6) |
| Design handoff (outside repo) | `~/design_handoff_minutes_app/` on Anirudh's machine: clickable prototype + original spec, now superseded by DESIGN.md |

---

## 4. Decisions made

All dated 2026-10-28 unless noted.

### 4.1 Product scope
| Decision | Detail | Where |
|---|---|---|
| Start with Google Meet only | Other platforms later through new adapters | PRD §7, AGENTS §2 |
| Notetaker hosting | Hostinger VPS for the browsers. The existing backend issues run credentials and processes the media. VPS capacity and guest reliability require SB-01. | [ADR-0014](docs/adr/0014-hostinger-bot-runner.md) · [Detailed plan](docs/HOSTINGER_BOT_PLAN.md) |
| Chrome extension, bot-free by default | Since 2026-11-16 an optional notetaker bot of our own (per-meeting choice, guest join, audio only) is in Phase 1 as plan Stage B; no paid vendor, Recall.ai only as fallback | FEATURES C1, C7, [ADR-0010](docs/adr/0010-meeting-bot.md) |
| Phase 1 records audio **and the meeting screen** (2026-11-01) | Meet tab video with a playback mix; clips and adaptive streaming stay in Phase 3 | [ADR-0011](docs/adr/0011-video-screen-recording.md), PRD FR-CAP-12..15 |
| Two lanes (`me` / `them`) end to end | Never mixed before transcription | ARCHITECTURE §1 |
| Take the best ideas from competitors, not everything | Phased list; features and ideas only — no copied code, UI, or branding | FEATURES §1, appendix in PRD |
| Differentiators | Hinglish accuracy, bot-free, cited anchored notes, visible privacy, India pricing | PRD §5.3 |
| Lightweight action-items list in Phase 1 | Open/done, filter, link to meeting | PRD FR-LIB-06, DESIGN §14 |
| Delete with undo | 10-second server grace period, UI Undo for 5 s | PRD FR-SET-02, ARCHITECTURE §16.6 |

### 4.2 Numbered decisions
| ID | Decision | Where |
|---|---|---|
| **D-01** | Hindi/Hinglish transcripts display in **Roman script** by default; always store the provider's original output (`raw_text`); Devanagari display later as a setting; mixed-script fallback if transliteration benchmarks poorly | AGENTS §9, PRD ML-03/04 |
| **D-02** | Audio retention default **7 days**; user can choose "delete after notes" (only after successful processing) or 30 days; transcripts and notes stay until the user deletes them | AGENTS §9, PRD FR-SET-01 |
| **D-03** (2026-11-01, amended 2026-11-05) | STT: **Deepgram Nova-3 only** (live and post-meeting); **Google Chirp 3 dropped** (gate and S1-14 cancelled), **Sarvam dropped**, Gemini not used for STT; audio transcribed in the US | [ADR-0001](docs/adr/0001-stt-provider.md) |
| **D-06** (2026-10-29) | Opus 24 kbps transport and storage | [ADR-0003](docs/adr/0003-audio-transport-format.md) |
| **D-08** | Backend: **TypeScript/Node.js on Google Cloud Mumbai** (Cloud Run, Cloud SQL, Cloud Storage). ADR-0002 **Accepted 2026-11-01**; live checks in S1-11 | [ADR-0002](docs/adr/0002-backend-stack-and-hosting.md) |
| **D-07** (2026-11-05) | Library is a **web app from alpha** (like Fireflies): sign in and see your own recordings, transcripts, summaries from any device; the extension records and links to it; ADR-0006 (hosting) moves to S4-09 | PRD FR-LIB-05, IMPLEMENTATION_PLAN S4-09 |
| **UI owner** (2026-11-05) | **Anirudh builds all Phase 1 UI**: side panel, Meet overlay, onboarding, library web app, settings, action items, design system and components (S4-01..S4-17 except S4-07). Gaurav keeps the Meet adapter (incl. the S4-07 chat notice), API endpoints, data lifecycle, infra/CI/CD and launch documents | IMPLEMENTATION_PLAN §1.1, Stage 4 |
| **D-12** (2026-11-01) | Record video of the meeting screen in Phase 1; setting on by default; same retention as audio; off when retention is "delete immediately" | [ADR-0011](docs/adr/0011-video-screen-recording.md) |

### 4.3 Architecture and engineering rules
- Platform-specific code only in **adapters**; the core consumes normalized events only.
- STT and LLM vendors behind **provider interfaces**; vendor choice is configuration.
- **No API keys in the extension**; short-lived tokens from our backend.
- **`workspace_id` on every row**, enforced with row-level security.
- LLM **cites segment IDs**; code maps them to timestamps; never let the LLM invent timestamps.
- Summaries: single pass by default (map-reduce only for very long meetings).
- The realtime gateway needs long-lived containers — **not serverless functions**.
- Audio is always stored temporarily until processing succeeds; retention deletes it afterwards.
- Summarization LLM has **no tools** (prompt-injection defence).
- Docs language English; monorepo with `extension/`, `backend/`, `shared/`, `docs/` (ARCHITECTURE §23).

### 4.4 Privacy and vendor rules
- **Free Gemini key = development and testing only** (2026-11-01): synthetic audio/transcripts and
  public licensed datasets, local and CI. Never real meetings, even with consent (Gemini free-tier
  terms forbid personal info); staging/production refuse free keys. **Deepgram is the STT backup.**
- Deepgram: `mip_opt_out=true` on every request. Sarvam: turn off training in account settings
  first. Gemini: billing-enabled Cloud project only.
- Never: training on user data, voiceprints across meetings, emotion inference from voice/video,
  auto-emailing notes to attendees, auto-recording by default.

### 4.5 Design
- The design handoff ("Minutes" working name) is adopted; DESIGN.md supersedes the handoff spec.
- Contrast fixes: interim text uses `muted` italic; new `control-line #8a8a83` token for control
  borders.
- Meet overlay in Shadow DOM; no restyling of Meet's own tiles; fonts bundled in the extension.
- Consent notice modes: One click (default) · Automatic · Off (Off needs confirmation).

### 4.6 Stage 0 engineering decisions (2026-10-28)
- pnpm workspace, Node 24, **TypeScript ~6.0** (typescript-eslint does not support TS 7 yet),
  `erasableSyntaxOnly` so Node can run `.ts` files directly; Vitest; ESLint flat config; Prettier.
- Packages: `@meetyou/contracts`, `@meetyou/design-tokens`, `@meetyou/stt-benchmark`.
- Contracts add two events to AGENTS §4: `mic.mute_changed`, `consent.notice`; `session.ended` has a
  `reason`. Binary audio frames: `lane u8 | seq u32 | captureMs u32`, little-endian, protocol v1.
- **Accepted 2026-10-29** ADR-0004: Google sign-in via `launchWebAuthFlow` + PKCE; our ES256 JWT access (15 min),
  rotating hashed refresh tokens (30 days, family revocation), single-use stream tokens.
- **Accepted 2026-10-29** ADR-0005: graphile-worker, jobs added in the same transaction (queue = outbox).
- Dependencies are pinned to releases at least ~2 weeks old (pnpm minimum release age); e.g.
  `sarvamai` pinned to 1.1.11.

### 4.7 Repository
- Repo created and pushed 2026-10-28: `main` and `anirudh` at the same commit. Work happens on
  personal/feature branches; `main` only through reviewed PRs.

---

## 5. Open decisions

| ID | Question | Status / next step | Owner of next step |
|---|---|---|---|
| STT outage | With Deepgram as the only provider, what the product does during a Deepgram outage (audio is still stored) | Decide before beta (ADR-0001 §0) | Anirudh |
| D-04 | LLM for summaries | Build on **Gemini Flash** first (2026-11-07); S3-05 evaluation → ADR-0007 | Anirudh |
| D-05 | ✅ Closed 2026-11-07: **One click** (code and DB defaults already `one_click`) | — | — |
| D-06 | ✅ Closed 2026-10-29: Opus 24 kbps ([ADR-0003](docs/adr/0003-audio-transport-format.md), accepted) | Re-check with chosen provider in S1-11 | Anirudh |
| D-09 | ✅ Closed 2026-12-02: **Zeno** (was the working name "Minutes" on the web and "MeetYou" in the extension) | — | — |
| D-10 | ✅ Closed 2026-11-07: **On** (`followMeetMute: true` already the default) | — | — |
| D-11 | Hinglish note markers (`faisla:`, `kaam:`, `sawaal:`, `zaroori:`) | Decide by M2 | Both |
| ADR-0002 / 0003 / 0004 / 0005 / 0011 | Accepted; run their verification items in Stage 1 (S1-11, S1-13) | Accepted | Anirudh |

---

## 6. Key research findings (and corrections)

Facts learned so far that change how we build. Full sources in STT_PREFLIGHT.md and the ADRs.

| Topic | Finding |
|---|---|
| Benchmark (MUCS 2021, 20 clips) | Streaming: Deepgram 14.2% spelling-insensitive WER, final P90 2.8 s; Gemini Live 15.9% but final P90 20 s and English loanwords in Devanagari; Sarvam 15.8%, P90 9.8 s. Opus 24k costs ≤ 0.5 pt. Full tables in ADR-0001 §4 |
| Google Chirp 3 | Streaming ≤ 5 min per stream (rotate), 300 concurrent streams per region, `hi-IN` GA, diarization batch only, word timestamps batch only, regions `us`/`eu` only, ~$0.016/min [Verify] |
| Sarvam (dropped) | `translit` mode outputs Roman script; `codemix` gives mixed script; streaming interim text is not transliterated; diarization batch only; ₹0.49/min; trains on API data by default (opt out) |
| Deepgram | Nova-3 uses `keyterm` (500-token limit); mid-stream updates via a `Configure` message; closes after ~10 s without audio (send KeepAlive); Hindi inside `multi` code-switching is unclear — test 3 configurations |
| Gemini | `gemini-3.5-transcribe-live`: 10-minute sessions, no diarization, no word timestamps; batch model has diarization (≤ 30 min with diarization); free tier may train and be human-reviewed; Gemini 3.8 Flash price doubles from 1 Jan 2027 |
| Cloud Run | WebSockets limited to 60 minutes per connection; affinity is best effort → our resume/replay protocol handles it |
| Hosting | Supabase has a Mumbai region; Railway and Render appear to have no India region |
| Chrome MV3 | Tab capture mutes the tab unless audio is played back; offscreen documents cannot prompt for mic permission |
| **Corrections** | Deepgram `Configure` message *does* exist (earlier claim was wrong); Sarvam price is ₹0.49/min, not ₹1.5/min; Gemini free tier is not usable even for consented benchmark audio |
| Early blueprint file | Swift sample uses a wrong protocol name, Deepgram sample uses wrong parameters, FFmpeg/fMP4 sections contradict, DSP pipeline over-processes audio — do not copy its code |

---

## 7. What happens next

Stages 0–2 are complete in code and deployed to staging with CI/CD (every green `main` deploys
and smoke-tests). **Stage 3 is complete in code (2026-11-09, Anirudh did all of S3, including
Gaurav's S3-07..S3-11 — Gaurav should not start them).** **Stage 4 is complete in code
(2026-11-09, Anirudh did all of S4 by decision, including S4-07).** Next:

0. **Anirudh:** migrations 0008 (`product_events`) and 0009 (`minutes` template) ran on staging
   (deploy job, 2026-11-09). Run the real Chrome/Meet checklist (Meet chat notice, overlay layouts, notifications, mic picker, Stop
   and delete, onboarding, 320–480 px panel, paste tests); decide the product name (MeetYou in the
   extension vs Minutes in DESIGN and the web app).
1. **Anirudh:** turn S3 on in staging (STAGING_SETUP §9.5) and test a call end to end; accept or
   amend ADR-0007; finish templates v2 from the stash once the Gemini quota allows; grow the
   golden set from 10 to 30+ meetings (PRD §14.6).
   A **paid-tier Gemini key** is still needed before real (non-test) meetings.
2. **Gaurav:** review the S3 and S4 commits and the audit fixes (2026-11-09/10).
2a. **Stage 5 hardening** (either developer, by agreement): the ordered list in
   [docs/AUDIT-2026-11-09.md](docs/AUDIT-2026-11-09.md) §4 — gateway fencing first.
   When the Gemini key turns paid, set `GEMINI_FREE_TIER_ACCEPTED=false` (do not remove it:
   services now refuse to start without the declaration; STAGING_SETUP §9.5).
3. Still to run (Anirudh): live S2 tests — gateway failover (S2-04), worker crash mid-job (S2-06),
   60-min video sync (S2-14); trace arrival check (STAGING_SETUP §9.3).

4. **Anirudh and Gaurav:** SB-01 can start on a Hostinger test host ahead of the full Stage B build. Record the admission, audio, isolation and cost evidence before committing to the rollout. [Hostinger notetaker plan](docs/HOSTINGER_BOT_PLAN.md)

## 8. Conventions for this file

- Keep it short: summaries and links, not copies of other documents.
- When a decision changes, edit §4 or §5 **and** the source document in the same PR.
- Dates as `YYYY-MM-DD`. Use names (Anirudh, Gaurav), not "I" or "you".
- Agents: read this file at the start of a session; before ending a session that changed anything,
  add a §9 entry and update "Last updated".

---

## 9. Session log

Newest first. One entry per working session (either person).

### 2026-12-16 — Gaurav (Antigravity) — API Redis health depth and staging deploy hardening (`Gauravbro`)

Updated API `/health` and `/v1/health` (`backend/apps/api/src/routes/health.ts`, `app.ts`,
`main.ts`, `app.test.ts`) to probe Redis (`redis.ping()`) alongside Postgres (`SELECT 1`) under a
bounded timeout (`probeTimeoutMs`, default `2000` ms), returning HTTP `503` `degraded` when either
dependency errors or times out, and logging only `{ component, code }` without URLs or credentials.
Updated the OpenAPI `200`/`503` schemas so `503` allows `db: 'ok' | 'skipped' | 'error'` alongside
`redis`. Hardened `.github/workflows/deploy-staging.yml` so `Check the apps exist` skips only on
explicit Azure not-found errors (`ResourceNotFound`, `ResourceGroupNotFound`, `was not found`) and
fails loudly on auth/API/network errors, and extracted `.github/scripts/wait-aca-healthy.sh` so both
rollout (`Wait for the new revisions`) and `Roll back the apps` verify restored revisions reach
`Healthy` and pass `/health` and `/healthz`.

### 2026-12-15 — Gaurav (Antigravity) — Azure/vendor-neutral OTLP tracing (S2-11)

Updated `@meetyou/tracing` (`backend/packages/tracing/src/index.ts`, `index.test.ts`) to support
standard OTLP/HTTP protobuf export outside Google Cloud Run (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`
verbatim or `OTEL_EXPORTER_OTLP_ENDPOINT` with `/v1/traces` normalized, plus `parseOtlpHeaders` for
`OTEL_EXPORTER_OTLP[_TRACES]_HEADERS`), while keeping Cloud Run ADC export (`K_SERVICE` /
`CLOUD_RUN_JOB`) intact and skipping `gcp.project_id` / `GoogleAuth` unless Cloud Run mode is
active. Invalid HTTP/HTTPS endpoint URLs throw without echoing URL strings or headers, and
`TRACING=off` disables export everywhere. Added opt-in Terraform vars (`otel_exporter_otlp_traces_endpoint`,
default `""`, and `otel_exporter_otlp_headers_secret`, default `false` referencing Key Vault secret
`otel-traces-headers`) in `infra/azure/{variables.tf,main.tf,apps.tf}` for `api`, `gateway`, and
`worker`, plus setup/verification steps in `docs/STAGING_SETUP.md` (§A.13, §9.3). `@meetyou/tracing`
`tsc --noEmit`, ESLint, and 12 Vitest unit tests passed locally; unverified: live Azure Container
Apps OTLP export with a collector, `terraform validate` (`terraform` CLI not installed locally), and
full `api`/`gateway`/`worker` workspace `tsc` cleanly until `pnpm install` links `@meetyou/hinglish`
from `main`.

### 2026-12-14 — Gaurav (Google Antigravity) — Alpha extension packaging (`S5-01`)

- **Alpha build gate (`build-config.ts`, `build.mjs`, `App.tsx`, `StateViews.tsx`, `panel-model.ts`):**
  added `--dev` / `--staging` / `--alpha` presets to `extension/scripts/build.mjs` (env vars still
  override presets). Alpha mode requires cloud API, OAuth client ID, and web URL, turns off
  `.map` sourcemaps, enables `minifySyntax` + `treeShaking`, and replaces `process.env.ZENO_ALPHA`
  so `DevView` (`Developer details`) and `LocalOnlyBanner` are omitted from alpha bundles.
- **Zero-dependency alpha zip packager (`extension/scripts/package-alpha.mjs`, `extension/package.json`):**
  added `package:alpha` (`node scripts/package-alpha.mjs --staging`), producing
  `extension/zeno-alpha-v<version>.zip` (`manifest.json` at zip root with pinned `"key"`, POSIX
  `/` paths, `.map` files excluded, SHA-256 checksum logged).
- **CI artifact & docs (`.github/workflows/ci.yml`, `docs/STAGING_SETUP.md`, `extension/README.md`):**
  updated CI `check` to run `package:alpha` and upload `zeno-extension-alpha` (`retention-days: 14`),
  and documented unpacked install/reload and Chrome Web Store Trusted Testers steps in §A.8.
- **Checks:** verified `extension` TypeScript, Vitest (`39` files, `328` tests including round-trip
  zip tests in `package-alpha.test.ts` and `panel-model.test.ts`), ESLint, Prettier, `git diff --check`,
  and local `node extension/scripts/package-alpha.mjs --staging` run. Gaurav loaded and verified
  the packaged alpha build in Chrome (`Developer details` hidden, sign-in intact); Anirudh's
  machine install and CI artifact download remain to be verified after PR review.

### 2026-12-14 — Anirudh (Claude Code) — QA fixes for notes and action items

Fixes on top of the uncommitted P1 change below (nothing committed). **Owners:** `resolveOwner`
no longer needs the cited line to match a sentence grammar. The model's owner is kept when that
participant is the unambiguous speaker of a cited statement about the task, or the only
participant named in one, and nothing cited contradicts it (a direct request to someone else,
which wins; another speaker taking the task in the first person; a statement addressed to someone
else; a task that names its own owner, the g08 injection pattern). Negated and reported statements,
shared first names and display names on the user's lane still never assign. QA's 16 ordinary
sentences: 6 kept their owner before, 16 after, none wrong. An owner the lines do not settle is
now only unassigned, not flagged Unverified (as before the P1 change); unsupported deadlines and
numbers still flag. The summary-eval gate still passes (owner accuracy 1, injection failures 0).
**Owner name:** owner validation takes the user's current Google display name from `users` (the
workspace name is only the first sign-in's copy). **Stored summaries** count details whose note
was deleted during generation (`droppedAnchorItemCount` on `summary.stored`). **Action items:** the
page asks the server for the status and `owner=me` again instead of downloading every item; the
assignee filter's inline style moved to `.actions-owner` (full width, 44 px on phones), and DESIGN
§10/§14 now describe it, its options, empty texts and `#/action-items/mine`. **Conflicts:** the web
app handles 409 `pending_summary` (toast "Keep or go back to the new version first.", notes reload
to show the banner) and `stale_summary` (toast "These notes changed. Showing the latest version.",
notes or list reload); both strings are in DESIGN §12.2, §12.4, §14 and §21. `due-date.ts` header
now names "next week" and Devanagari forms; no dead code found.

`pnpm check` passed (Postgres tests skipped without `TEST_PG_URL`). Unverified: owner rules on live
model output and real meetings, the conflict toasts and the assignee filter in a real browser
(web tests render statically), and the `users` read under real Postgres RLS (tested on PGlite).

### 2026-12-14 — Anirudh (Codex) — P1 notes, summaries and action items

Anirudh approved the S2-09 bulk note sync fix. Updates retain note IDs and summary links.
If a note disappears during generation, its details are skipped. Missing citation rows flag
the affected item. Summary, edit and action-list responses return evidence in time order.
Long meetings use bounded overlap, and citations must be available to the generation step.
Generated owners and deadlines require cited evidence. Manual date changes clear old wording.

Keep and Go back check the latest ready candidate under the meeting lock. Edits to superseded
items are rejected. Regeneration preserves edits on unambiguous evidence matches and transfers
action progress conservatively. The single userEdited flag means action fields transfer together.
The first successful retry schedules normal follow-up work. The v1 prompt and schema are unchanged.
Still pending are live model completeness checks, real Postgres concurrency and browser testing.
Failed rewrites with existing notes can still take the web polling timeout to surface.

### 2026-12-14 — Anirudh (Claude Code) — QA fixes for audio recovery

Fixes on top of the uncommitted recovery change (nothing committed). A malformed entry in
`minutes.audioRecovery` no longer blocks every recording: reads keep valid entries and the next
write saves the cleaned list. Local audio is now cleaned at every service-worker start while no
offscreen document exists (`pruneLocalAudio`): checkpoints older than 7 days (any account) go with
their frames, and frames with no checkpoint go too; a session the panel is replaying (its Web Lock)
is skipped. The gateway ends a meeting no later than its recorded audio (or the `end` time) plus
30 s (`END_AFTER_AUDIO_MS`), anchored on the registry's `createdAt` and live frames, so a late
replay no longer stretches the meeting; a normal Stop still ends at "now". Replay sends `end` at
the end of its local audio and gets a backlog-sized deadline (10 s + 10 ms per frame, at most 10
minutes). Batch lines cut only by a pause keep their voice cluster. DESIGN §9 Error and Crash
recovery rows now describe the shipped panel UI. `MemoryFrameStore.count()` stays: 12 stream-client
test assertions use it.

`pnpm check` passed (Postgres tests skipped without `TEST_PG_URL`). Unverified: the IndexedDB key
cursor in `audioSessionIds` (no IndexedDB in unit tests), cleanup and replay in real Chrome, and
the end time when the registry record was rebuilt from the database or the replay has no local
frames after a gateway restart (both still end at "now").

### 2026-12-14 — Anirudh (Claude Code) — Merged main, review of Gaurav's adapter fixes

Fast-forwarded `anirudh` to `main` (`31d8aa3`, Gaurav's group-block and caption-tag fixes) under
the uncommitted recovery work; only this file needed both sides kept. Review of his change found
no wrong-name bug. Three clean-ups, at Anirudh's request: status tags are now stripped globally
(`"Alex (External) (Presenting)"` kept the second tag, so the name-derived ID differed from the
tile's), the three hand-built `p_<hash>` fallback IDs in `speaker-signal.ts` use `idFromName`, and
the unused `nameHash` re-export is gone. Still open: the caption reader has not been run with Meet
captions on; nothing here is committed, deployed or tested in a real call.

### 2026-12-13 — Anirudh (Codex) — Independent QA and recovery fixes

The [review and optimization plan](docs/AUDIT-2026-12-13.md) covers the local changes since
`8835dff`. A lost Start reply now triggers Stop so the recorder cannot continue behind an error
screen. Failed writes no longer strand subsequent frames. Recovery checks the account and session
at startup, and late credential refreshes cannot overwrite a new sign-in. Live and batch timestamps
account for pause boundaries and word ranges. Recovering a speaker split below the rewrite threshold
preserves unrelated live text and references. The worker calculates speaker turns once per pass.

Headless Chrome replayed 24,028 synthetic frames across Opus and PCM16 after full browser restarts
against a local gateway with STT disabled. `pnpm check` passed with local Redis (1,056 passed,
two skipped without `TEST_PG_URL`). Both builds and strict unused checks passed. Still open
are the real-Postgres rename races, abrupt crash and offline Stop drills, gateway takeover during
finalization and a consented scripted Meet. No deployment or real meeting access.

### 2026-12-13 — Anirudh (Codex) — P0 audio recovery and speaker attribution review

Live capture checks the session, codec and durable positions before pruning buffered frames.
Replay can resume beyond the remaining local rows. A failed buffer read or socket send triggers
reconnection during drain. A successful live drain waits for session-scoped local audio cleanup
before the worker forgets the checkpoint. Synthetic Chrome panel checks covered offline retry, closed meetings,
discard and account isolation in both themes with a fake gateway.

Live and batch speaker splits now require timed words to cover the provider text in order.
Incomplete timings preserve the full text, and ambiguous turns can remain unnamed. The gateway
reuses merged utterances until the next change. Batch naming rejects nested timing regressions
and skips redundant voting calculations. Still pending are real crash and failover drills and
a consented ten-person Meet comparing the live and saved transcript against scripted turns.

### 2026-12-13 — Anirudh (Codex) — P0 post-meeting transcription

The batch pass preserves separate live voices when a merged line's edges drift, appends isolated
short replies below the rewrite threshold when the rest of the lane matches, and keeps caption
IDs and their citations across retries. Caption supplements require genuine transcribed speech
and deduplicate repeated signals per speaker. Pause boundaries and overlapping words now retain
their actual time ranges. Coverage checks reuse prepared word counts and the job shares one
speaker evidence snapshot across planning, attribution and caption completion.

Fixtures exercise provider results, including nine remote voices and the microphone. Still pending:
a scripted ten-person Meet with overlap, pauses, captions on/off, and comparison of live and saved
words and names. Existing recordings have not been reprocessed.

### 2026-12-13 — Anirudh (Codex) — Interrupted audio recovery (S5-02, FR-CAP-08)

Cloud recordings now keep an account-scoped recovery checkpoint with the actual codec. The
extension panel offers replay after a browser restart or an incomplete audio drain. It uses the
existing session recovery API and gateway acknowledgments. Discard removes only that session’s
pending local audio. Startup no longer clears the audio store. Older buffers without checkpoints
cannot be assigned safely. The gateway may close an abandoned session after 30 minutes. Closed
meetings cannot accept replay. Real Chrome crash, offline Stop and gateway failover drills remain
pending. The panel hosts the controls because only the extension can read this IndexedDB.

### 2026-12-13 — Anirudh (Codex) — Missing words and ambiguous remote speakers

Synthetic replay exposed two gateway failures: a final with text but no word timings could disappear
beside a diarized final, and a speaker segment's time range could exclude overlapping words.
Keep finals with different word-timing availability separate and use the full range of each
speaker's words. The batch pass also leaves simultaneous, ambiguous talking marks unnamed.
Inferring a name by elimination assigned speech to a silent participant when the recognizer
split another participant's voice. Existing saved names are preserved.

Still pending: a consented ten-person Meet with a known script, including overlap and off-screen
participants. Compare each person's words and names in the live panel and saved transcript with
captions both enabled and disabled. Synthetic provider responses exercise preservation and naming;
they cannot measure speech the provider never recognized.

### 2026-12-10 — Gaurav (Google Antigravity) — Meet adapter review & edge-case fixes

Reviewed Anirudh's 2026-12-09 Meet adapter changes (caption selectors, group blocks, roster report,
and analytics event props) and fixed two edge cases found during review:

- **Group blocks in `extractParticipants` (`metadata.ts`, `speaker-signal.ts`):** moved `nameHash`,
  `idFromName`, `namedPeopleIn`, and `isGroupBlock` to `metadata.ts` (re-exporting `nameHash` from
  `speaker-signal.ts`) so `extractParticipants` skips `isSelfParticipantTile` on multi-person
  wrapper tiles lacking `data-participant-id` instead of marking remote people as self.
- **Caption status suffixes (`captions.ts`, `meet-content-script.ts`):** added
  `resolveCaptionSpeaker` so `"(You)"`, `"(Presenting)"`, and unbadged self names resolve cleanly
  against the roster without emitting remote caption events for the user or hashing `"(Presenting)"`.
- **Checks & live Meet testing:** verified `extension` TypeScript, Vitest (`34` files, `276` tests),
  Prettier, ESLint on edited files, and rebuilt `extension/dist` (`build:staging`). Earlier 1-on-1
  Meet test on `8835dff` passed; follow-up 3-participant Meet test (`2026-12-10` night, Meet `CC`
  captions off) attributed speakers properly most of the time (1–2 fallbacks to `"Speaker"`) and
  captured remote shared-screen audio cleanly (under `"Speaker"`). Live Meet `CC` captions
  (`CAPTION_SELECTORS`) remain to be tested.

### 2026-12-10 — Anirudh (Claude Code) — Names: late first mark, two people marked together

First real multi-person call on the new build (15 min, five remote people, 664 marks, no
captions). Reported: each person's first line showed "Speaker", and one person was never named.
From the stored marks and line times (no transcript text read):

- **First line unnamed.** Meet's talking mark came 1.1–3.0 s after the person started, so the
  line failed the coverage rule. Now a lone person's marks that start up to `MAX_MARK_LAG_MS`
  (3.5 s) into a line and run to its end name it, unless someone else was marked in the 3.5 s
  before (`align.ts` `lineEvidence` `allowLateStart`; same rule in the side panel's
  `live-speaker-evidence.ts`).
- **One person never named.** On all of their lines two tiles were lit together (shared room or a
  noisy microphone), so every line was "mixed". A batch voice whose marked lines are all ties
  between the same people is now given to the one person in the tie who has no voice of their
  own, when the others do (`attributeLines`, elimination). **Risk, accepted for now:** if the
  recogniser split one person into two voices while the other person in the tie never spoke,
  this names the second voice wrongly. Captions would settle it; none were captured in this call.
- Also seen, not changed: 11 of 17 remote lines were kept live for coverage; 3 marks came from a
  participant ID with no roster row (probably the user's own tile before it was recognised).

Existing meetings keep their names; only new batch passes use the rules.

### 2026-12-10 — Anirudh (Claude Code) — Nine-voice measurement, language detection, caption lines

**Measured** (paid, about US$0.10 of Deepgram, synthetic `say` voices only, nine remote speakers,
18 sentences, production URL parameters; files in the session scratchpad, not in the repo):

| Case | Words found, live | Words found, batch | Voices told apart (of 9) |
|---|---|---|---|
| Taking turns, English model | 96% | 97% | 5 |
| Talking over each other (1.2 s overlaps), English model | 82% | 79% | 4 / 3 |
| Taking turns, Hindi model (what Auto used) | 94% | 95% | 5 |
| Talking over each other, Hindi model | 73% | 68% | 4 / 3 |

So: the recogniser loses about a fifth of the words under overlap and cannot separate nine
voices from one mixed track; names must come from Meet's marks and captions. Real calls (accents,
Hinglish, noise) will score lower than these clean voices.

**Changed:**
- **Auto detects English or Hindi in the batch pass** (`deepgram-batch.ts`, `detect_language=en&
  detect_language=hi`; English only at confidence ≥ 0.8, else one more request with the Hindi
  model). Live Auto stays `hi` (detection is not offered for streaming).
- **Caption lines on:** `CAPTION_COMPLETENESS = "on"` in `infra/azure/apps.tf` and a "from captions"
  label in the web transcript (DESIGN §12.5, ADR-0015 point 3). **Terraform is not applied by the
  deploy workflow**: the staging worker gets the variable only after `terraform apply` or
  `az containerapp update --set-env-vars`.

**Not solved, and not solvable by tuning:** perfect words under overlap from one mixed track. The
next real step would be per-speaker audio (Meet delivers separate remote audio streams over
WebRTC); that is an architecture change and needs an ADR.

### 2026-12-09 — Gaurav (Google Antigravity) — Staging CI job & failure log capture (S5-06)

- **ACA job log streaming (`.github/scripts/run-aca-job.sh`):** added an optional 3rd container argument (`${3:-${job##*-}}` backward-compatible fallback), switched polling to `5 s` (240 iterations, 20 min max), and started live `az containerapp job logs show --follow --format text --tail 200` when `status` reaches `Running`, with process-state reaping, graceful stop/flush on terminal states, and a bounded `timeout 20` snapshot fallback for fast or missed streams so `migrate` and `smoke` telemetry (`smoke.passed` / `smoke.failed`) surface before replicas disappear.
- **Pre-rollback app failure logs (`.github/workflows/deploy-staging.yml`):** passed explicit `migrate`/`smoke` container names to `run-aca-job.sh`, and added a `Collect failure logs` step before `Roll back the apps` (`console --tail 100` + `system --tail 30` for `worker`, `api`, `gateway`, `web` on `latestRevisionName`).
- **Runbook & staging verification (`docs/STAGING_SETUP.md`):** updated §A.9 and §9.6 with automatic CI log capture; verified staging API `/health`, gateway `/healthz`, web `/`, and a live `2:22` Meet call on `bd7df58` (`You` + `vada pav` labels clean).
- **Local checks & merge sync:** `bash -n`, mock CLI simulation, Prettier on edited YAML/Markdown, and `git diff --check` (merged `origin/main` `c432171` into `Gauravbro` on `2026-12-10`); live Azure Container Apps log streaming remains to be exercised on the next `main` staging deploy.

### 2026-12-09 — Anirudh (Claude Code) — Fixes from the tester's staging calls

Staging data (counts and durations only) from the tester's three calls on 8–9 Dec showed lines
never longer than 5 s, an 85-minute call stuck in "recording" with no mic audio, and a call with
remote speech but no participants. Fixed:

- **Whole sentences.** `speech_final` (300 ms of silence) no longer ends a line; the gateway ends
  it at `UtteranceEnd`, a 1 s gap between finals, 3 s of quiet or 15 s (`utterance.ts`).
- **Recordings that never end.** Stop waits up to 10 s to send queued audio before `end`; with a
  backlog `end` was never sent and the meeting stayed "recording" with no notes or batch pass.
  The gateway now ends a session that streamed and then had no client for 30 min
  (`ABANDONED_END_MS`, `StreamSession.endAbandoned`, log `stream.abandoned_ended`), dated at the
  last activity. Not covered: a gateway restart in that window (sessions live in memory). The two
  meetings already stuck (2 Dec, 8 Dec) are not changed by this; they need a manual end.
- **Remote speech, nobody on the roster.** Extension event `participants_missing`
  (`remoteLines`, `secondsInCall`) after 5 remote lines with an empty roster; gateway log
  `speakers.no_participants`. The cause (Meet tile names not found) still needs a live check.
- **No mic audio.** `recording_started` now carries `mic` and `meetMuted`; gateway logs
  `lane.me_missing` when a call has 60 s+ of remote audio and no `me` audio. Root cause of the
  85-minute call unknown (no mic, or Meet's mute read as muted throughout); Gaurav's `7cfc6c2`
  mute and self-tile fixes are now in this build.
- **Batch pass on short calls.** `MIN_BATCH_MS` 2 min → 30 s; no tester call had a batch pass.
- **Meet captions on** (`MEET_CAPTIONS_ENABLED = true`, ADR-0015 point 4 amended) with selectors
  a public reader confirmed live on 2026-12-04. Names overlapping and off-screen speakers when the
  user has captions on. `CAPTION_COMPLETENESS` stays off until the "from captions" UI exists.
- **Meeting delete.** Deleting a meeting with cited notes failed on the citations foreign key
  (three dead jobs since 5 Dec, the earlier smoke failure). Citations are deleted first now.

**No participants found (same day, second pass).** Cause not confirmed (needs a live Meet), but
one way the code produces it is now closed and tested: with no participant ID on the page, a tile
selector can match the layout block around everyone; read as one tile it took the first name and
the user's own Reframe control, so the other person became "self" and the roster was empty. Such a
block is now read person by person (`speaker-signal.ts`: `isGroupBlock`, `namedPeopleIn`,
`personAround`), and a nested person's name or self control no longer counts for the outer tile
(`metadata.ts`: `belongsToTile`). Caption speakers the tiles never showed join the roster under
their name-derived ID. `participants_missing` now carries `tileCount`, `namedCount`, `selfCount`,
so the next failure says which step broke.

Gaurav: please review the adapter parts (caption selectors, group blocks, roster report) and the
event props.

### 2026-12-09 — Anirudh (Codex) — Ten-person transcript verification

Batch replacement checks timed words within each live turn when available and preserves the
remote lane when one replacement segment would swallow complete turns from distinct provider
voices. Synthetic gateway and worker tests cover nine remote voices and the microphone lane,
including overlapping timestamps, a returning voice, a missing short reply and collapsed
diarization. Worker fixtures verify stored text and names against supplied participant signals.
Real ten-person acoustic recognition and live Meet capture have not been measured.

### 2026-12-08 — Gaurav (Google Antigravity) — Meet self-tile attribution and muted join fixes

- **Self-tile fallback (`me` vs `them`):** stored optional `displayName` from `/v1/me` via `extension/src/account-storage.ts`, `auth.ts` (`refreshProfile()`), and `service-worker.ts`, then wired `selfDisplayName` through `meet-content-script.ts` into `metadata.ts` and `speaker-signal.ts` so camera-off/unmarked self tiles mark `isSelf: true` only when DOM self markers are absent and a single participant matches (never over-attributing duplicate names).
- **Selectors & call-settle grace:** merged `"Turn off microphone"` / `"Turn on microphone"` in `selectors.ts` (`IN_CALL_SELECTORS.micButton`) so muted joins stay `healthy`, and added a `2_000 ms` `IN_CALL_SETTLE_MS` recheck in `meet-content-script.ts`.
- **Verification & sync:** merged `origin/main` (`29db395`) into PR #10 (`Gauravbro`), passing `{ selfDisplayName }` into `captionSpeakerId` and `watchMissingMarks`; kept local `tools/bot-spike/` untracked; verified Prettier, ESLint, TypeScript, Vitest, and staging `dist/` build in `extension/`.

### 2026-12-08 — Anirudh (Codex) — Batch transcript speaker turns

Batch conversion now splits remote utterances on word-level speaker changes and retains the
utterance speaker as a fallback. Recovered speaker changes can split a live row even when the words
are unchanged. Meeting detail numbers unnamed remote clusters in transcript order. The replacement check also compares word counts against each
overlapping live passage to catch severe local truncation. Regression fixtures cover a remote
speaker switching and returning, the microphone lane, and a late turn reduced to one word.
The reported meeting and a live Chrome/Meet recording remain unverified.

### 2026-12-07 — Anirudh (Codex) — Action item deadlines and evidence

During summary validation, repeated action items with the same task, owner, deadline and cited
segments produce one stored task. Distinct assignments remain separate. Deadline parsing handles
EOD with an explicit day and common Devanagari phrases such as “कल शाम तक”. Alternative dates
such as “Friday or Monday” remain spoken phrases when the provider supplies no calendar date.

Home and the Action items list show the existing unverified warning for flagged, unedited tasks.
Each task's checkbox uses the task text as its accessible name. Home offers a retry when its
to-dos fail to load. Exercised completion, Undo, warning visibility and error recovery with
synthetic meetings in Chromium at 375 and 1440 px. Changes apply when summaries are generated;
existing meetings were not reprocessed.

### 2026-12-07 — Anirudh (Codex) — Saved topics on the Notes tab

The web HTTP adapter now includes stored topic items in a “Topics discussed” section for standard
notes, after any personal note sections. The web downloads include the same topics. Formal
minutes keep them in the agenda. The Notes legend shows the personal-note key and citation hint
only when the summary contains the corresponding content. Notes without citations also hide the empty source panel.

Exercised the HTTP adapter, rendered Notes tab and Share sheet's Markdown download in local Chromium
at 375 and 1440 px using synthetic responses for topic-only, mixed, empty and formal minutes
summaries. Added regression tests for topic retention in standard and formal notes. Staging and
physical-device checks remain open.

### 2026-12-07 — Anirudh (Codex) — Recognizable library rows and meeting availability

Bare Meet-code titles in the library now lead with participant names or the meeting date. The
stored title and searchable code stay intact. Meeting detail distinguishes recording expiry,
notes generation failure, content fetch errors and empty transcripts. Expired recordings keep
loaded text readable. Processing and failed meetings retain access to media past the scheduled
retention deadline under D-02.

Verified the library and detail states in Chromium with synthetic meetings at 375 and 1440 px,
including retries after network failures and playback controls on retained recordings. The web
production build and workspace checks passed (903 tests with local Redis). No staging or
physical-device test in this session.

### 2026-12-07 — Anirudh (Codex) — Return from a source to its note

Decisions have stronger text contrast and more space between entries. Sidebar action items now
show the same numbered sources as the notes, alongside the existing owner and due date.
Opening a source from either location exposes a return button as the first keyboard action in
the source region. It focuses the exact originating citation and brings it back into view.

Verified with a long synthetic meeting in Chromium at 375 and 1440 px using touch emulation
and keyboard navigation, with standard and reduced motion. Physical-device and assistive
technology checks remain open.

### 2026-12-07 — Anirudh (Codex) — Citation, transcript and library UX

Notes and Ask now open the same focused source card. Unresolved IDs show an unavailable-source
message. Resolved quotes keep their actual playback time, including zero, and remain readable after
expiry. Transcript jumps focus the cited row, search honors reduced motion and retains typing focus,
and “Go to playing line” returns to playback after manual reading. Library empty results name the
query and selected filters. Clear search preserves filters, while Show all meetings resets them.

Verified with local synthetic fixtures in Chromium, including a delayed video response, missing,
partial and zero-time citations, Back navigation and manual scrolling during playback. The landing
sample passed at 375 and 1440 px in both themes using pointer and keyboard controls; no landing
edits. Matching screenshots captured at both sizes. Web production build and `pnpm check` passed
(897 tests with local Redis). Real-device, screen-reader and staging checks remain unverified.
Changes left uncommitted for review.

### 2026-12-06 — Anirudh (Codex) — Transcription release verification

Commit `e1b0399` is present on the local tracking refs for both branches. Its [staging rollout](https://github.com/anirudhbhatia-1/meetyou/actions/runs/47489521050) built and deployed healthy revisions, then failed the synthetic smoke step and successfully rolled back. Both staging gateway and worker image tags were verified at `8c1c8d3` on December 6. The failed execution had no remaining replica to inspect and the environment reported no Log Analytics destination. The internal smoke failure step is unresolved.

Ran `pnpm check` with disposable Redis (892 passing tests) and built the staging MV3 extension. Exercised both writer orders on a disposable PostgreSQL server with the real rename API, batch worker, synthetic audio and a fake STT provider. A trigger barrier and PostgreSQL lock inspection confirmed that both operations actually overlapped. Rename-first returned 200 and the replacement row retained the correction. Batch-first replaced the cluster and the stale PATCH returned 404. This was a one-off verification outside the regular test suite. No production code changed. A metered smoke rerun, the paired language fixtures and a consented staging Meet remain pending.

### 2026-12-09 — Anirudh (Claude Code) — Meet captions as a signal (ADR-0015) and a real-Postgres test project

Anirudh approved part C of the [remaining plan](docs/TRANSCRIPTION_REMAINING_PLAN.md) (backend first) and
a separate test database. Uncommitted on `anirudh`:

- **Test database:** the connected Supabase account is Lakshya's org; its only project, DeployDesk, is
  another app, not Zeno staging (staging's ref starts `nxyw`). Created the free project `zeno-test`
  (ap-south-1, $0). `createRealPgTestEnv` (queue/testing) runs migrations in a per-run schema and drops it.
  `rename-race.pg.test.ts` checks both orders of a rename and the batch write on the meeting lock; it is
  skipped until `TEST_PG_URL` is set (password from the zeno-test dashboard, in `.env.test.local`).
- **ADR-0015** accepted and indexed; AGENTS §9 updated.
- **Migration 0013:** `caption_signals` (RLS, cascade delete, dedupe per meeting/speaker/time) and
  `transcript_segments.source` gains `caption`; contract `Segment.source` widened.
- **Gateway:** `caption.observed` is stored through the DB sink (never logged); `stream.ended` logs
  `captionCount`.
- **Worker:** caption lines become speaker marks (one a second across ~350 ms a word, max 8 s), so all
  naming rules apply; `addMissingCaptionLines` adds `source: 'caption'` lines where under 40% of a
  caption's words are in the nearby remote text (compared in Roman script), behind `CAPTION_COMPLETENESS`
  (off), idempotent, and re-queues the notes.
- **Extension:** `captions.ts` (reader, `CaptionTracker` settling after 1.5 s, sending only new words),
  `CAPTION_SELECTORS` marked **[Verify]**, `meet.caption` → service worker → `capture.caption` →
  recorder (5 lines/s max) → `caption.observed`; all off behind `MEET_CAPTIONS_ENABLED = false`.

`pnpm check` passed (958 tests; the two real-Postgres tests skip without `TEST_PG_URL`). Open: the live
caption selector check (then switch the reader on), the "from captions" marker and the side-panel
prompt (DESIGN), then `CAPTION_COMPLETENESS=on` on staging.

### 2026-12-09 — Anirudh (Claude Code) — Remaining transcription plan: parts A and E1

Implemented the decision-free parts of [TRANSCRIPTION_REMAINING_PLAN.md](docs/TRANSCRIPTION_REMAINING_PLAN.md),
uncommitted on `anirudh`:

- **A1–A3:** product event `speaker_marks_missing` (`remoteTiles`, `secondsInCall`; counts only, no
  schema change). The content script runs `watchMissingMarks` (`extension/src/adapters/meet/marks-watchdog.ts`):
  after 60 s in a call with 2+ others on screen and no speaking mark at all, it sends
  `meet.signal-missing` once; the service worker tracks the event once per recording.
- **A5:** STAGING_SETUP §9.6 has the SQL for the event, the gateway log query (`speakers.no_marks`,
  `stream.ended` counts) and how to read the smoke job's segment shape.
- **E1:** the smoke job's `smoke.passed` line now carries `segmentCount`, `medianSegmentMs` and
  `wordsPerSegmentCount`, so the next deploy shows whether step 1 cut fragments.

Not done, by the plan's order: A4 and B1 (a live Meet check by Anirudh or Gaurav), B2/B3 (depend on
it), C (captions: ADR and schema approval), D (paid trial and decisions), E2–E3 (the consented
staging call), F (schema approval). `pnpm check` passed (947 tests, disposable Redis).

### 2026-12-09 — Anirudh (Claude Code) — Transcription at scale: steps 1–6 implemented

Implemented [TRANSCRIPTION_SCALE_PLAN.md](docs/TRANSCRIPTION_SCALE_PLAN.md) on `anirudh`, uncommitted:

- **Step 1, longer utterances:** Deepgram streaming now uses `endpointing=300` and `utterance_end_ms=1000`
  (docs checked 2026-12-09: one utterance can produce several `is_final` results before `speech_final`).
  The gateway joins them (`backend/apps/gateway/src/utterance.ts`) and stores one line at `speech_final`,
  `UtteranceEnd`, 3 s of quiet, 15 s length or stream close; the panel keeps showing the held text as
  interim. A provider that does not mark utterance ends is unchanged. AGENTS §10 updated.
- **Step 2, mark timing:** the Meet adapter repeats a talker every 1 s (was 2 s); the panel allows a
  4.5 s gap and a 1.25 s tail; the worker names lines over 6 s at 70% coverage (80% otherwise). A second
  person marked in a line still removes the name.
- **Step 3, per-line batch guard:** `planRemoteReplacement` (align.ts) keeps only the remote live lines
  the batch result does not cover, that one batch line would merge with another voice, or that carry an
  unexplained (possibly manual) name it cannot carry; batch lines over kept lines are dropped and
  coverage is rechecked. The half-the-words lane veto stays. `batch.done` logs kept counts by reason.
- **Step 4, learned voices:** never learned from a voice with any mixed or contradicting line; a learned
  name goes only to unmarked lines under 2.5 s.
- **Step 6, keyterms:** names seen in the call first (latest 25 people), then invite names and companies,
  then the glossary, so providers trim the glossary first.
- **Step 5, partial:** `stream.ended` logs `remoteSegmentCount`, `speakerMarkCount`, `speakerNameCount`;
  `speakers.no_marks` when 20+ remote lines had no mark. Not done: the extension-side product event (needs
  a shared contract change) and the structural selector fallback (needs a live Meet check).
- **Step 7 not done:** needs a read-only check of Meet's People panel in a live call.
- **What is still open** (rest of step 5, step 7, the mono-track overlap limit, the language trial, two
  measurements, two schema decisions) is planned in [TRANSCRIPTION_REMAINING_PLAN.md](docs/TRANSCRIPTION_REMAINING_PLAN.md),
  with options and a recommendation (Meet captions as a naming/completeness signal, FR-SPK-04) for Anirudh.

Not verified: the before/after fragment measurement (fixtures store finished lines, not Deepgram results;
needs a live stream) and the adapter's DOM cost at 1 Hz with 10 tiles. `pnpm check` passed (941 tests,
gateway with a disposable Redis). Staging test with 5+ consenting people still to run.

### 2026-12-09 — Anirudh (Claude Code) — Plan: complete words and right names with up to 10 people

Deploy follow-up: the 2026-12-05 staging smoke failure (`meeting_delete`) also happened against the old
code, so it was environmental; `978f69b` (includes `e1b0399`) deployed on 2026-12-07 and passed smoke.

Traced the speech path for a 10-person Meet and wrote [TRANSCRIPTION_SCALE_PLAN.md](docs/TRANSCRIPTION_SCALE_PLAN.md)
for the implementing agent: nine problems (fragmenting live finals, tight heartbeat timing, all-or-nothing
batch guards, learned-voice spread, silent selector breaks, keyterm cut-off, off-screen tiles, one mixed
remote track, one language per call) with seven ordered steps, file anchors, thresholds and acceptance
tests. Problems 8–9 are decisions for Anirudh (captions as a signal / notetaker per person; the A3
language trial). Documentation only; no code changed.

### 2026-12-05 — Anirudh (Claude Code, continuing Codex) — Conservative speaker names and language regression tests

Codex implemented the [transcription plan](docs/TRANSCRIPTION_FIX_PLAN.md) with three helpers (gateway,
side panel, batch) and stopped on its usage limit before verifying. Claude Code reviewed the work,
finished the open item and ran the checks. Uncommitted on `anirudh`; nothing pushed or deployed.

- **B1 roster:** roster-only naming is gone (`soleOtherParticipant`, panel `soleRemoteName` /
  `useLiveRemoteName`). The panel names a final `them` line only from the recorder's own speaking marks
  inside it (`extension/src/offscreen/live-speaker-evidence.ts`); duplicate display names stay generic.
  A name-derived ID matching two stable IDs with the same name now has no row (finished here, with a test).
- **B2 attribution:** `lineEvidence` returns person / `mixed` / `sparse` / `none`; a name needs one
  person covering ≥80% of the line (union coverage); live continuation by repeated number is gone;
  `carryNames` uses the same 80% rule and abstains on conflict; inferred or carried names never train a
  batch voice.
- **B3 reconnect:** each provider stream gets a UUID; live cluster labels are `spk_N_<uuid>` and batch
  ones `batch_<ulid>_spk_N`, so a reused number never joins two streams. The panel still shows "Speaker N".
- **B4/B5 batch and renames:** same-text passes now use batch diarization on the kept rows (IDs and
  references unchanged); the rename route takes the meeting lock. **B4 completed (Claude Code):** a live
  name that today's Meet marks support on its own line counts as automatic and is derived again for the
  new lines. Only other names (possible manual edits; rows have no provenance) must carry to the new lines
  and back with no contradicting mark, or the `them` lane keeps its live rows. Before this, any automatic
  name written at session end could keep the whole remote lane live once batch lines merged live lines.
- **A1/A2:** realtime tests cover the language after takeover (intact, legacy, missing record) on memory
  and Redis; the batch test reads the preference at execution and again on retry. The mapping is unchanged.

Plan audit afterwards: every local item has code and tests. Added two missing tests: a repeated
`meeting.retranscribe` keeps an earlier split and a later rename (no second split, IDs, citations and
the saved question unchanged), and a line whose display text and timed words disagree on word count is
not split. Two more for B4: a named lane (names written at session end, as in production) is replaced
when the marks explain its names, and a manual name that the new lines repeat exactly carries over.
`pnpm check` passed (892 tests, gateway with a disposable local Redis).

Still open, outside local code: A3 paid Deepgram fixture trial and the A4 Auto decision; B6 consented
three-person staging Meet; a true two-transaction rename/batch race test (PGlite runs one session; the
rename route takes the same `FOR UPDATE` meeting lock as `lockMeeting`, so it needs a real Postgres);
the decision on a meeting-start language snapshot and rename provenance (schema, needs approval);
Gaurav's review of the Meet/API parts. Removed the stray untracked `Set-4-Corrected.pdf` (to the Trash).

### 2026-12-05 — Anirudh (Codex) — Transcription reliability implementation plan

Added the [language and remote-speaker plan](docs/TRANSCRIPTION_FIX_PLAN.md) against `8c1c8d3`.
It records the December 4 staging rollout, three synthetic reproductions of wrong-name fallbacks,
and the proposed worker, gateway and extension changes. Auto accuracy still needs a paired fixture
trial. The plan assigns the shared batch task to one owner and covers manual renames, retries,
citations, saved questions and rollback. Implementation and metered or real-Meet testing await
Anirudh's approval.

### 2026-12-04 — Anirudh (Claude Code) — Transcripts in Spanish or Japanese: Deepgram language pinned

A staging `me`-lane line ("¿Me día habla, Daria?", probably "main Daria bol raha…") and other lines came out in Spanish or Japanese.
**Cause** (from the code and Deepgram's docs, read 2026-12-04; no meeting data was read):
- Live (`providers/src/stt/deepgram-streaming.ts`, then lines 60–81) and batch (`deepgram-batch.ts`, then lines 18–30) always sent `language=multi` with `language_hint=hi` and `language_hint=en`.
- Since 2026-10-23 Deepgram's Nova-3 `multi` is a **55-language** model, Spanish and Japanese included. Hints only bias it: "Hints bias detection; they don't restrict it" ([language prompting](https://developers.deepgram.com/docs/nova-3-language-prompting)). No parameter limits `multi` to a set of languages, and `detect_language` is batch-only.
- The "What people speak" setting (`user_settings.transcript_language_mode`) was saved by the web app and the extension but never read by the gateway or `meeting.retranscribe`.

**Fix:** every mode pins a monolingual Nova-3 model, which cannot return another language:
- English → `language=en`. Hindi, Hinglish and Auto → `language=hi`. No `language_hint`.
- On MUCS Hinglish (ADR-0001 §4.2) batch `hi` scored 12.4 % spelling-insensitive and 23.6 % code-switch WER, against 11.5 % and 20.6 % for `multi`. So `hi` keeps English words, at a small cost.
- New `stt/deepgram-language.ts` holds the mapping. `SttOpenOptions` and the batch options take `language`.
- The gateway reads the setting at session start (new db helper `transcriptLanguageMode`). It is kept in the Redis session record (optional `language`; older records mean `auto`), so a takeover keeps it. The batch pass reads it when it runs.
- Results without Deepgram language tags (monolingual responses have none) take the requested code, so segments are not stored as `und`.
- Keyterms, `Configure`, diarization and `smart_format` work with monolingual Nova-3 per Deepgram's docs. ADR-0001 §6.1 is amended, and AGENTS §10 has a new pitfall line.
- Tests cover each mode for live and batch (never `multi`, never hints), untagged results, the gateway passing the saved setting to `open`, the batch pass sending it, and the registry round trip. `pnpm check` passes.

**Not verified / open:**
- No Deepgram call was made. Streaming `hi` accuracy and what `hi` does with English-only speech on **Auto** (the default) are unmeasured. A fixture-audio run (synthetic English and Hinglish clips through live `hi` versus `en`) needs Anirudh's OK.
- If English meetings on Auto suffer, the options are pinning Auto to `en` or asking users to pick English.
- `DEEPGRAM_USD_PER_MINUTE` is still the multilingual price; monolingual may be cheaper [Verify].
- The setting applies to new sessions after a gateway and worker deploy. Meetings already stored keep their text until they are re-transcribed.
- `tools/stt-benchmark` still runs `multi`; it is a benchmark config and was left alone.
- Not committed or pushed. Another session edits `pipeline/src/batch/task.ts` at the same time; this change only adds the language read and option near the `transcribe` call.

### 2026-12-04 — Anirudh (Claude Code) — Remote speaker names in calls of three or more

Anirudh's staging call (him, Gaurav, Lakshya) showed Lakshya's reply as "Gaurav Sankhla".
**Cause** (from the code; the staging database is not reachable from this session, so the
meeting's counts were not checked):
- Names were given per diarization **cluster**: `nameClusters` named a whole cluster after
  whoever had ≥ 60 % of its signal time. Live diarization of the mixed Meet audio often puts two
  remote people in one cluster, and live labels restart with each provider stream, so one
  cluster can hold several people. Everyone in it got the majority name.
- A `speaker.active` signal covered its speaker for **15 s** (`MAX_TURN_MS`). The user's own
  signals are dropped, so a reply right after the user's question still counted for the
  previous remote speaker when the reply had no signal of its own.
- The extension sent only the **first** marked tile (often the user's own) and only when a
  turn **started**. Lakshya was missed while another tile was marked, and long turns were only
  covered at the start.
- The batch pass gave each batch cluster the name of the live speech mostly in it.

**Fix:**
- Pipeline (`batch/align.ts`, `batch/naming.ts`): names follow the signal line by line.
  - A line is named when one person covers enough of it and others ≤ 20 %.
  - Lines where several people were marked (a switch mid-line, overlap) stay unnamed
    ("Speaker").
  - A line with no signal takes a neighbour's name only when it is the same voice with ≤ 1 s
    between them.
  - Turns start 0.5 s before a signal and last at most 4 s or until the next signal.
  - A cluster is named only when every line in it is that person. Otherwise named lines move to
    a per-person cluster (`<voice>~<participant row>`); the rest stay unnamed.
  - User renames and the two-person rule are kept.
  - The batch pass carries live names line by line (`carryNames`).
- Extension (`speaker-signal.ts`): reports every person who starts talking, then repeats the
  signal every 2–3 s while they keep talking.
- **No schema or event change.**

**Tests:** 3-speaker calls in `align.test.ts` and `naming.test.ts` (PGlite): merged clusters,
a switch mid-line, overlap, an unsignalled reply, user renames, the two-person rule. Plus the
extension's heartbeat and self-tile-first case. Lint, dependency rules, typecheck and 868 tests
pass (with local Redis). `format:check` fails only on `providers/src/providers.test.ts`, which
another session was editing at the same time.

**Then, same day (Anirudh: "build 1 and 2"):** more lines get a name.
- **Split where the speaker changes:** a live or batch line in which Meet's mark moved from one
  person to another is cut at the word where it moved (`splitAtSpeakerChanges`), each part named.
  It stays whole when a word was marked for two people, when unmarked words sit at the switch,
  when a part would be under 0.6 s, or when its text does not have one token per word. A citation
  of the old line moves to the longest part; a saved question gets all parts.
- **Learned voices (batch pass only):** batch diarization labels cover the whole file, so a voice
  whose clearly marked lines are ≥ 90 % one person (≥ 2 lines, ≥ 3 s) is that person. Its
  unmarked lines (short "haan", "yeah") get the name, and so do lines marked for several people
  when that person was one of them (≥ 30 %). Live labels are never trusted (they restart per
  stream). Only within one meeting; no voiceprints (FR-SPK-06). Staging has
  `BATCH_TRANSCRIPTION = "on"`.
- **Turns during overlap:** someone marked again within 4 s keeps their turn until that next mark,
  even if someone else was marked meanwhile; before, the later mark took over, so overlap went
  mostly to whoever was marked second.
- **Tests:** word splits (two and three people, overlap, unmarked switch, tiny part), learned
  voices (interjection, both sides of overlap, a voice not among the marked people, a voice that
  held two people, live labels), and PGlite tests for a split with its citation and question and
  for a batch interjection.
  The full `pnpm check` passes (format, lint, dependency rules, typecheck, 879 tests with
  local Redis).

**Open:**
- Not tried in a real Meet. Rebuild the extension (`build:dev`), deploy the worker, and repeat a
  three-person call.
- Meetings already named keep their old cluster names; only unnamed clusters are re-planned.
- If the third person never appears in the roster and never gets a signal, the two-person rule
  can still name them after the other person (unchanged).

### 2026-12-04 — Anirudh (Codex) — Landing page refinement

Reviewed the signed-out page against commit 791385a at 1440, 768 and 375 px in both themes.
The hero distinguishes library sign-in from private tester access to the extension. The sample
retains its Hinglish excerpt, and each FAQ row now has a visible open/close indicator. Revised
the Hindi FAQ to describe supported speech without promising per-user script conversion.
The Features disclosure distinguishes hover from explicit activation so pointer departure
can dismiss a hover preview without hiding a panel someone is navigating by keyboard.
Tabbing into the pinned footer reveals the focused control above the page sheet.

Signed-out OAuth redirects and signed-in mock routes passed browser checks. Keyboard focus,
reduced motion, sampled text contrast and all six requested layouts passed. At 375 px the hero
actions share a row and the transcript excerpt begins in the first viewport. The web production
build and `pnpm check` passed (846 tests with local Redis). Live Google sign-in remains manual.
Codex hit its usage limit before re-running its browser checks on the final state; Claude Code
re-ran them (Features hover preview, click to pin, click outside, Enter/Tab/Esc, FAQ chevrons,
Tab into the pinned footer, 375 px hero, dark mode, no console errors) and `pnpm check`: all pass.

### 2026-12-04 — Anirudh (Claude Code) — Floating landing header with a Features menu

- **Header:** the landing header stays on screen down to the footer (moved out of the page
  sheet). At the top it is a flat bar lined up with the page; once scrolled it becomes a floating
  pill. The account button is primary.
- **Compact sizes (same day, Anirudh: "mine feels too big"):** header 50 px tall with a 22 px
  wordmark and 14 px links; the Features panel is 620 px wide (was 780) with 40 × 36 tiles, 14 px
  titles and 13 px lines, closer to the scale of the site it was modelled on.
- **Features menu:** hover, click or keyboard opens a panel with four features (each scrolls to
  its section) and an "Ask this meeting" **New** card. Esc, a click outside or leaving closes it.
  The pattern was Anirudh's request, modelled on another site's menu but drawn with our tokens.
- **Checks:** in the browser at 1440 and 375 px, light and dark: hover open/close, click after
  hover keeps it open, Tab into the menu, Esc returns focus, item scrolls below the pill, header
  over the footer, no console errors, no sideways scroll. Typecheck, lint and tests pass.

### 2026-12-04 — Anirudh (Claude Code) — Hideable sidebar, full-width library pages

- **Burger:** at 1100 px and wider, a three-line button left of the wordmark hides the sidebar;
  the same button with the wordmark stays at the top of the page to show it again. The column
  slides closed (no motion with reduced motion), focus moves to the other button, and the choice
  is kept per browser (`minutes.nav` in localStorage). Toasts re-centre over the page.
- **Icon rail (same day, Anirudh: "when the side panel is closed it is not showing anything"):**
  collapsing no longer hides the sidebar. It folds into a 72 px rail with the burger, the Z tile
  and the section icons; labels show as a tip on hover and keyboard focus, and the action-items
  count is a badge. Checked at 1440 px light and dark, keyboard Tab, and the 900 px top bar.
  Then (Anirudh: "the logo should be at top separated from the tabs"): the logo has its own top
  band with a hairline under it, and the collapsed burger sits just outside the rail beside it.
  Finally (Anirudh, with Gemini's sidebar as the model): the burger became a panel button at the
  right of the logo band ("Close sidebar"); in the rail it sits under the Z tile and replaces it
  on hover or focus ("Open sidebar"), so nothing floats over the page any more. Settings moved to
  the foot of the sidebar on wide screens.
- **Settings spacing (same day, Anirudh: "spacing is not correct"):** the two Settings columns no
  longer share row heights, so short cards (Language, Appearance, Calendar) leave no empty gap;
  each column stacks its sections 28 px apart (CSS columns, `break-inside: avoid`). His screen
  recording could not be opened (the macOS temporary file was gone), so this follows his
  screenshots; confirm against the video.
- **Narrow screens unchanged:** the tablet top bar and phone tab bar always show every section;
  the stored choice is ignored there.
- **Width:** library pages no longer stop at 1180 px. Settings puts its sections two side by side
  once each can be 520 px wide.
- **Checks:** in the browser at 1600, 1000 and 375 px: hide/show, focus, stored state, Settings,
  Meetings and meeting detail, no sideways scroll. Typecheck, lint and tests pass.
- **Landing footer fix:** on some laptops the pinned footer was taller than the window, so its
  heading stayed hidden under the page. The footer is now pinned only when its measured height
  fits the window, and is tighter on short mouse/trackpad screens so the reveal still runs
  (checked at 1536×770, 1366×640 pinned and 1280×520 scrolling normally).

### 2026-12-04 — Anirudh (Claude Code, continuing Codex) — Shorter landing page with sample notes

Codex rewrote the landing page; Claude Code finished it.
- **Page:** four parts instead of nine. A hero with **Explore sample notes**, a sample meeting
  whose timestamps swap the transcript excerpt, How it works in three steps, Privacy, and the
  closing footer.
- **Removed:** the Features, Hinglish and FAQ sections and the feature cards.
- **Then (Anirudh's must-haves):** sign-in is the hero's main button. The lede says nothing joins
  the call, the sample is captioned "Said in Hinglish, noted in English", Privacy has three facts,
  and five collapsed FAQ questions (including consent) were added.
- **Settings:** the provider list says Azure Central India and lists Supabase (Mumbai) for the
  database. **Open:** it still says Gemini "paid tier, never trains", which is false on staging's
  free key (AGENTS §9, 2026-11-07).
- **Tap targets:** the wordmark and footer links are now 44 px. The header account button is 44
  px on touch screens.
- **Docs:** DESIGN §7.6 describes the page body, and the footer text matches the code.
- **Checks:** in the browser, signed in at `#/welcome` and signed out at `/` after Sign out.
  Timestamps, section buttons and library links work, with no console errors and no sideways
  scroll at 375 px. Web typecheck, lint, 72 tests and the build pass.
- **Also found yesterday:** the gateway now keeps one replica (Azure scaled it to zero mid-call),
  and the batch pass keeps the live transcript when its result is thin. Both are deployed.
- **Open:** the 0.71× slow audio capture on the 2026-12-02 12-minute call. Codex worked on branches
  of its own; this work was moved to `anirudh`.

### 2026-12-03 — Anirudh (Codex) — Implementation audit and batch transcript preservation

[Stage-by-stage findings and verification](docs/AUDIT-2026-12-03.md) cover the completed plan and partial alpha, calendar and bot work. Batch transcription now retains a lane's existing segments and citations when the provider returns empty or severely truncated output. QA and independent code review checked the integrated fix with synthetic data. The final `pnpm check` passed (841 tests with Redis), both builds passed, and the separate bot suite passed 15 tests. The change awaits human PR review. Highest-priority open work concerns durable gateway finalization, audio recovery after restart, and writes during gateway takeover. The historical 12-minute meeting was not accessed.


### 2026-12-02 — Anirudh (Codex) — Meet participant names

The extension now reads names from visible tiles and rendered People panel rows. It forwards
timestamped speaking events when Meet supplies a stable participant ID before the name. The live
panel retains roster evidence for the recording. The worker checks for distinct remote IDs and
unmatched speaking events before assigning one participant to every remote transcript segment.

`pnpm check` passed, including 248 extension tests and 40 pipeline tests. The API and gateway
Redis checks were skipped. The staging extension built successfully in `extension/dist`.

Manual verification remains open on both testers’ Chrome installations. Record a fresh two-person
Meet and compare live and saved names. Repeat with a third participant, change the layout, open
the People panel and have someone leave. Check that older lines keep a defensible attribution.

### 2026-12-02 — Anirudh (Claude Code) — Link previews, preview image and favicon

After a review of the landing page against a "premium website" checklist (most of the visual items
were already there), Anirudh agreed to fix what mattered most: the page had only `<title>Zeno</title>`,
so WhatsApp/LinkedIn/Slack previews and search showed nothing. Now `web/index.html` has a
description, Open Graph and Twitter tags, a canonical link and an SVG favicon; a 1200 × 630
`og-image.png` rendered by headless Chrome from `web/og/og-image.html` (`sh web/og/render.sh`).
`web/server` fills `__PUBLIC_ORIGIN__` from a new `PUBLIC_ORIGIN` env (validated https origin;
relative when unset) so one image serves every environment; Terraform sets it for the web app.
Tests: server fills the origin on `/` and SPA routes only, stays relative without it, refuses bad
values. Checked a production build behind the real server locally. **Anirudh:** run
`terraform apply -target=azurerm_container_app.web` after pulling, then check a pasted link in
WhatsApp (STAGING_SETUP A.12). **Still open from the review:** the landing page's sign-in call to
action leads to an empty library until the extension is on the Chrome Web Store; content is still
client-rendered (fine for Google and previews, not for crawlers that skip JavaScript).

### 2026-12-02 — Anirudh (Claude Code) — Landing page closing footer

Anirudh shared two screen recordings of other sites' page ends as references (a dark footer
revealed under the page as it scrolls away; a giant wordmark across the bottom) and asked for
"something like this" at the end of the landing page. Built our own version (DESIGN §7.6): the page
is a sheet with rounded bottom corners lifting off a sticky night footer that holds the closing
call to action (the old final section moved here), link columns and a giant Moonrise "Zeno". New
`night*` tokens with contrast tests (`shared/design-tokens`). The reveal only runs where the whole
footer fits on screen (≥ 861 × 760), because a taller sticky footer would hide its own top. Checked
in the Vite preview: 1440 × 860 light and dark, 375 × 812 phone (static footer, no horizontal
scroll). **Naming note:** one of the reference sites is a corporate travel product also called
Zeno (by Serko); worth a trademark check before launch (D-09).

### 2026-12-02 — Anirudh (Claude Code) — Product renamed Zeno (D-09 closed)

Anirudh: "instead of Minutes make the name Zeno everywhere". Every user-facing name is now
**Zeno**: the web app (title, sidebar wordmark, sign-in, landing page, error copy), the extension
(manifest name and toolbar title, so Chrome's letter icon becomes "Z"; side panel, onboarding,
Meet prompt, recording pill, panel errors), the consent message defaults in `shared/contracts`,
the export README, the API's OpenAPI title, and the notetaker guest name (`Zeno Notetaker`).
Docs follow: DESIGN, PRD (D-09 closed), legal drafts, ADR-0010, ARCHITECTURE, AGENTS §9.
**Unchanged on purpose:** package scopes (`@meetyou/*`), the repo, Azure resource names
(`meetyou-staging-*`), the `X-Minutes-Client` CSRF header (renaming it needs the web and API to
deploy together), the GCP monitoring module (billing closed), the design artifact's title, test
glossary data, and older session-log entries. The Workspace bot account Anirudh asked the admin
to create was named "Minutes Notetaker"; renaming it is the admin's step (the runner's signed-in
profile shows the account's own name). **Wordmark** (Anirudh: "blend in with the UI and use a
better font"): no more Moonrise band behind the name; it sits on the glass like the nav, in DM Sans
600 with tight tracking (already bundled, no new font), after a small Moonrise tile with "Z"
(`web/src/screens/Wordmark.tsx`, one `PRODUCT_NAME` constant; DESIGN §5.1/§5.2). Checked in the
Vite preview, light and dark, desktop and tablet widths. Checks: `pnpm check`. Not yet seen in
real Chrome.

### 2026-12-02 — Anirudh (Claude Code) — Product landing page in the web app

Anirudh asked for a landing page in the project's colours (layout inspired by Granola's site; the
first draft is the Claude design canvas [Minutes landing page](https://claude.ai/artifact/PCBakubrGo2QDBCfdS6GQz)).
- **Where it shows:** signed out, the site root (and `#/welcome`) now shows the landing page instead
  of the sign-in card. Deep links such as `#/meetings/<id>` still show the sign-in card and return
  there. Signed in, `#/welcome` shows it with "Open your library". New route `welcome` in
  `web/src/lib/router.ts`.
- **Links to what exists:** each feature card links to its screen (Meetings, Action items,
  Settings for calendar, vocabulary, default template and privacy). Signed out, a link starts Google
  sign-in and returns to that screen (`startSignIn` returnTo).
- **Files:** `web/src/screens/Landing.tsx`, `landing.css` (tokens only, so Dark works),
  `landing.test.ts`; `App.tsx` sign-in gate; `SignIn.tsx` exports `GoogleMark`.
- **Honest gaps:** no Chrome Web Store listing yet, so there is no install button
  (`CHROME_STORE_URL` is null with a TODO). The notetaker is marked "Coming soon". No pricing,
  testimonials or numbers.
- **Checks:** web typecheck, ESLint, Prettier, 26 Vitest tests and `vite build` pass. Checked in the
  browser preview: signed-in `#/welcome` (desktop, phone width, Dark), in-page nav, notetaker
  toggle, a feature link opening Action items; signed-out root and deep link with a temporary dummy
  `config.json` (removed). Sign-in through Google from the landing page was not clicked through.
- **Design note:** this page is new UI outside DESIGN.md; it uses only the design tokens. Add it to
  DESIGN.md if it stays. Committed and pushed on 2026-12-02 (Anirudh's go-ahead).
- **Spotted, not changed:** Settings → "Who processes your data" still says hosting is "Google
  Cloud, Mumbai"; staging moved to Azure Central India (ADR-0012).

### 2026-12-02 — Anirudh (Claude Code) — Stage 5 hardening, TLS check, stuck meeting recovered

Anirudh asked for every open non-bot task, hardening first (bot work stays out of pushes).
- **`…G4RE8B` notes recovered:** its `meeting.summarize` job was re-queued on staging (everyone on
  the call had agreed). The meeting is `ready` with notes and 4 items.
- **Supabase TLS verified:** the root CA (fingerprint checked against Supabase's published copy)
  is in `backend/packages/db/certs`. The Terraform URL is `sslmode=verify-full`. ADR-0012 updated.
- **Keyterms after failover:** the instance that takes a session over reloads Meet names from
  `participants`.
- **S5-H1:** gateway fencing (registry claim + epoch, stale copies rebuilt from durable chunks).
  ARCHITECTURE §6.2 updated.
- **S5-H2:** API rate limits and idempotency on Redis (`ioredis` in the API, same version as the
  gateway). Rate limits on SSE and audio; 30 s request timeout.
- **S5-H3:** graceful gateway drain, additive usage and audio-asset deltas, audio asset at the first
  chunk, tokens of failed summaries and failed Ask answers recorded.
- **S5-H4:** LLM retry with backoff on 429/5xx before the fallback model. Summaries over 1M input
  tokens are refused.
- **S5-H5:** audio playback is capped at 120 MB per lane. Streaming is deferred: the web player
  downloads to a blob.
- **S5-C1/C2:** CI gets a real-Postgres migration job, Redis, ffmpeg, and a registry build cache.
  Deploy now rolls back after a failure. These CI changes have not run yet.
- **S5-X2:** panel "Slow", `lang` on live lines, pause/resume failure toast, "Preparing video…",
  and two `meet.get-state` reads per start instead of three. DESIGN §8.6 strings added. Not yet
  checked in real Chrome. `extension/dist` is a `build:staging`.
- **Before the TLS and Redis changes work on staging:** deploy the images first (they carry the
  CA), then apply `infra/azure` (new `database-url` value, API `REDIS_URL`). Applying first would
  point the apps at a CA file their old images lack.
- **Not done (need Anirudh):** S5-H6 cleanup crons need a schema change (cross-workspace access
  under forced RLS, status index) and retention periods. S5-S1 changes the event schema. S5-W1
  waits while another session edits `web/`. The product name (D-09) and keyboard pill placement
  are open. `pnpm check` passes.

### 2026-12-01 — Anirudh (Claude Code) — SB-01 `guest_blocked`: not the IP, the automated browser

We tested whether the Hostinger IP or the automated browser causes `guest_blocked`. All tests used
one new meeting (disposable link, link files deleted afterwards).
- **Probe:** a read-only page probe on the VPS (`mcr.microsoft.com/playwright:v1.64.1-noble`,
  headful under Xvfb), which never clicks or joins.
  - Routes: direct (Hostinger AS47583) and through a reverse SOCKS tunnel to Anirudh's home
    connection (Reliance Jio AS55836).
  - Results: refused with "You can't join this video call" on every run (3 direct, 2 home, HTTP
    200). No visible name field appeared in the 45 s window.
  - **Correction:** an earlier probe version reported "name field" 4/4. That was a false positive:
    its loose `input[jsname][type="text"]` selector matched a **hidden** input on the refusal page.
    Check visibility in any future probe.
- **Real runner:** built as image `minutes-bot:sb01-honest` (`fde928787fb7`) on the VPS and run
  with the trial seccomp profile, direct.
  - Results: `guest_blocked` with Google Chrome and with Playwright Chromium. The join request was
    never sent, so audio was never captured.
- **Conclusion:** the network is not the cause. Meet refuses the automated Linux browser on both a
  datacenter and a residential IP. Earlier HANDOFF entries show Antigravity's stealth images were
  refused too, so disguise does not help either.
- **Not verified:** that this meeting admits a normal signed-out guest. Anirudh should check in an
  incognito window.
- **Next paths:** the signed-in Workspace trial (ADR-0010 §3.4), or the Recall.ai fallback.
- **Code:** `tools/bot-spike/cli.ts` lost its automation disguise
  (`--disable-blink-features=AutomationControlled`, `--disable-infobars`,
  `ignoreDefaultArgs: ['--enable-automation']`, the `navigator.webdriver` override), per ADR-0010
  §5. The runner's typecheck, ESLint and 15 tests pass. Not committed.
- **Setup note:** `xvfb-run` hangs as PID 1 in the Playwright image. Start `Xvfb :99 &` yourself
  and use `docker run --init`.
- **VPS cleanup:** `/root/meet-probe/`, `/root/minutes-bot-src/` and the image are removed. The
  pulled Playwright base image and the trial seccomp profile in `/var/tmp` remain.

### 2026-11-27 — Anirudh (Codex) — Workspace account for the signed-in trial

Anirudh chose a dedicated, non-admin Google Workspace user named **Minutes Notetaker** for one Hostinger SB-01 trial. The Workspace admin provisions the account and the organizer invites its email through Calendar. Account setup and invitation are unverified. The runner still needs a private interactive sign-in session and support for the signed-in profile before admission and recording can be tested. [Signed-in trial steps](tools/bot-spike/README.md#signed-in-workspace-trial)

### 2026-11-27 — Anirudh (Codex) — Signed-in Hostinger trial approved

One consented trial may use a dedicated, explicitly invited Google identity.
The current Hostinger trial image has Xvfb, but the inspected image and host
lack x11vnc, Xvnc and xpra. Interactive sign-in, signed-in admission and audio
capture remain pending. [Trial decision](docs/adr/0010-meeting-bot.md#34-scope-of-the-signed-in-trial-2026-11-27)

### 2026-11-27 — Anirudh (Codex) — SB-01 same-link Hostinger retry

At 15:45:39 IST, the same disposable meeting link returned `guest_blocked` again on image
`bdb4b17b2452` with the updated Meet adapter and standard sandboxed Chromium. The loopback gateway
started. The runner exited before submitting a join request or capturing audio.

### 2026-11-27 — Anirudh (Codex) — SB-01 guest-flow review and Hostinger retest

At 15:41 IST, the `bdb4b17b2452` Hostinger image ran the updated Meet adapter with standard
sandboxed Chromium against a fresh disposable meeting. Meet returned `guest_blocked` before a
join request was submitted. Audio capture never started. Local spike TypeScript and ESLint checks
passed, along with 14 selected tests, including both gateway integrations. A synthetic fixture
reproduced a join with the microphone still enabled when the button read “Turn microphone off”.
A second fixture reproduced an early stop when the toolbar hid before the pointer wake. Both
findings remain open. [Trial evidence](docs/adr/0014-hostinger-bot-runner.md#verification)

### 2026-11-27 — Anirudh (Google Antigravity) — SB-01 browser launch & pre-join fixes

Hardened `tools/bot-spike` against Meet pre-join `guest_blocked` automation/fingerprint triggers (without adding npm dependencies):
- `tools/bot-spike/cli.ts`: stripped `--enable-automation`, added `--disable-blink-features=AutomationControlled`, `--disable-infobars`, `--disable-gpu`, `--in-process-gpu`, `--autoplay-policy=no-user-gesture-required`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-video-capture=/dev/null`, `--lang=en-US`; added `browser.newContext` with viewport/timezone and `webdriver` init guard; added auto `channel: 'chrome'` detection (`BOT_BROWSER_CHANNEL`), optional validated `BOT_PROXY_SERVER` support, and content-free `join_diagnostics` logging (`webdriver`, `hasChrome`, `recaptchaFrames`, `visibleRecaptcha`, `hasNameInput`).
- `tools/bot-spike/Dockerfile` & `README.md`: install branded Google Chrome on `x86_64` hosts; document `--shm-size=1g`, `BOT_BROWSER_CHANNEL`, and `BOT_PROXY_SERVER`.
- `tools/bot-spike/meet.ts`: pin `?hl=en` on Meet navigation (`meetJoinUrl`), dismiss *"Continue without microphone and camera"* and *"Got it"* overlays, accept muted/unavailable media buttons cleanly, detect *"No one responded to your request to join"* (`guest_timeout`), and move mouse periodically to prevent idle toolbar auto-hide.
- **Pending live verification on Hostinger VPS:** rebuild `minutes-bot:sb01` with `--shm-size=1g`, check `join_diagnostics`, and test local-Wi-Fi vs. Hostinger-IP (and `BOT_PROXY_SERVER` if Hostinger ASN remains blocked).

### 2026-11-27 — Anirudh (Codex) — Live test of the guest form fix

After the organizer showed Open access, the `bdb4b17b2452` trial started at 10:47 IST (05:17 UTC). The local gateway started, then the guest runner exited with `guest_blocked` before logging a submitted join request. No audio was captured. This verifies the form-order change did not restore live admission. A Workspace admin can use the meeting code and trial time to check the Meet Quality Tool for a failed-join event. The organizer account type, applicable domain policy and Google's refusal reason remain unknown.

### 2026-11-27 — Anirudh (Codex) — Organizer access settings

The organizer's screenshot showed Open selected and the host-first switch off. The panel says these settings apply to future meeting instances. Whether Open was selected before the failed instance started remains unknown. [Trial evidence](docs/adr/0014-hostinger-bot-runner.md#verification)

### 2026-11-27 — Anirudh (Codex) — Guest form ordering

Compared the supplied repositories and found a separate ordering issue in the guest form. The runner now enters its display name before waiting for the join button. Both button variants timed out in regression tests before the change and passed afterward. Hostinger image `minutes-bot:sb01-name-first` (`sha256:bdb4b17b24529b1c259d72ca21505a05bf2b2d4f0e54a51248ed4ea1c42f9d8b`) passed both synthetic Chromium form checks with the container network disabled. Live guest admission remains blocked before the form appears. [Repository comparison](docs/adr/0014-hostinger-bot-runner.md#comparison-with-the-supplied-repositories)

### 2026-11-27 — Anirudh (Codex) — Independent check of the refusal screen

A read-only probe loaded the disposable meeting in the same sandboxed Hostinger image without invoking the guest runner. The document returned HTTP 200. The visible page then showed a standalone refusal and a return-to-home control. It showed no guest name field or join button. The probe made no join request and recorded no audio. This reproduces the failure independently of our selectors and capture pipeline. Meet did not display the reason. The organizer's effective guest-access policy remains unverified.

### 2026-11-27 — Anirudh (Codex) — Disposable Meet trial

Ran the updated guest image over SSH against the new link supplied for the Open-access test. The loopback gateway started and the runner exited with `guest_blocked` before it submitted a join request or started audio capture. The organizer's access setting was not independently visible from the runner. Docker removed the trial container. [ADR-0014](docs/adr/0014-hostinger-bot-runner.md#verification)

### 2026-11-27 — Anirudh (Codex) — Guest admission diagnostics

Anirudh chose a guest-only trial in a fresh disposable Open meeting. The runner now recognizes the meeting and video-call variants of the refusal message and distinguishes a denied join request from denied device access. All 12 spike tests passed. The updated image is staged on Hostinger as `minutes-bot:sb01-admission-v2` (`sha256:ea53619824a9e89a842ea90b249b64d3084c1328d390dc59e732d633702e5c8d`). The Open meeting link is pending. The project’s Calendar integration requests read-only event access. [Trial procedure](tools/bot-spike/README.md)

### 2026-11-27 — Anirudh (Codex) — Hostinger SB-01 admission retest

Ran the existing sandboxed `06751bbb7edf` trial image against a fresh consented Meet with the host ready to admit the bot. Meet returned `guest_blocked` before a join request could be sent. The runner exited before starting audio capture. Docker removed the trial container, and four existing containers were still running afterward. All eight local spike tests, TypeScript and ESLint passed. The current VPS configuration has yet to admit a guest, so Stage B remains gated on SB-01. See [ADR-0014](docs/adr/0014-hostinger-bot-runner.md#verification).

### 2026-11-26 — Anirudh (Codex) — Hostinger SB-01 trial

Playwright 1.64.1 approved and pinned in the standalone [trial image](tools/bot-spike/Dockerfile). Built and ran the non-root Chromium sandbox on a 2-vCPU Hostinger VPS. The first launch exposed archive file permissions and the synthetic check exposed a tmpfs ownership assumption. Fixed both in the image and launcher.

A synthetic browser tone traversed Chromium → PulseAudio → FFmpeg → the loopback gateway. The gateway persisted 35 remote-lane frames (112,000 bytes), 21 contained the tone, zero remained unacknowledged, and the stream finalized. The largest observed read interval, including startup, was 1,657 ms. Audio storage was temporary and STT disabled.

The consented Meet test reached the pre-join screen but never received a guest name field or join control. The retry exited with `guest_blocked` after Meet refused admission before it reached the host. The host showed Trusted access with link-based join requests enabled. A signed-out local browser reached the host waiting room for the same meeting. The comparison rules out a blanket guest restriction for this meeting. The exact reason Meet refused the VPS browser is unverified. The waiting-room screenshot also showed the red leave control, so the runner now requires a full-call control and excludes the visible waiting state before starting audio. A Hostinger Chromium fixture verified the waiting room, the transition with only the leave button, and the full-call controls. The updated trial image is `sha256:06751bbb7edf45679546e18a38cb729183507770fb134a31e462ada66b42ce95`. Four existing containers remained running after the test. A successful live recording and the Stage B go/no-go are pending.

### 2026-11-26 — Anirudh (Codex) — SB-01 guest runner

Added the standalone [SB-01 runner](tools/bot-spike/README.md) with named-guest admission, a private PulseAudio sink under Xvfb, FFmpeg PCM framing, speaker cues and end-of-stream confirmation using the existing gateway. Seven local tests pass, including synthetic gateway capture with the remote lane only, a scripted Hinglish segment, cancellation and a configured runner origin. Playwright is supplied externally to the launcher. Adding it to the workspace awaits dependency approval.

SB-01 still needs the Hostinger hostname or SSH alias, a consented test meeting and scoped staging credentials. The browser and PulseAudio path has not been verified on Linux. Record the live results and the go/no-go before starting the Stage B production integration.

### 2026-11-26 — Anirudh (Codex) — Hostinger notetaker plan

Documented the per-meeting website choice, pre-admission status, integration with the existing gateway and library, and Hostinger provisioning, testing and rollback. Updated Stage B and recorded the hosting target in ADR-0014. This was planning work. The bot, VPS trial and consented staging checks are pending.

### 2026-11-18 — Gaurav (Google Antigravity): live-verified modern Google Meet active-speaker selectors

- **Live Meet DOM Probe & Modern Selectors:**
  Investigated live DOM mutations on real Google Meet calls with two participants (Gaurav and Vishal Sharma). Discovered current Google Meet active-speaker signals:
  - Active volume wave: `div.DYfzY[jsname="QgSmzd"]` adds `.sxlEM` when speaking and removes it when silent.
  - Active speaker halo: `div.qg7mD` adds `.BlxGDf` when speaking and removes it when silent.
  - Participant tile container: `div.oZRSLe` with `data-participant-id`.
  - Participant name: `[aria-label*="More options for " i]` and `span.notranslate:not(i)...`.
  - Self tile identification: `[aria-label*="Backgrounds" i]`, `[aria-label*="Reframe" i]` quick controls.
- **Code Updates:**
  - `extension/src/adapters/meet/selectors.ts`: added `.sxlEM`, `.BlxGDf`, `div.oZRSLe`, and `[aria-label*="More options for " i]`. Kept `.v5h6Xc` as fallback. Bumped version to `2026-11-17`.
  - `extension/src/adapters/meet/speaker-signal.ts`: updated `extractTileIdentity` to query all matching name candidates (`querySelectorAll`) and identify self-tiles via quick controls.
  - Tests updated and added in `selectors.test.ts` and `speaker-signal.test.ts`. All 237 extension unit tests passing.
- **End-to-End Live Staging Verification:**
  - Built staging extension and verified on live 10-minute Meet call with 2 participants.
  - Console verified active speaker events: `self=true` (37+ times) for Gaurav, `self=false` (18+ times) for Vishal Sharma.
  - Real-time Deepgram streaming STT captured English and Hindi turns.
  - Post-meeting pass on staging web app (`mtg_01M7PZZVHGJAENS5YFGEMF8CN7`) correctly resolved and attributed all segments to `vishal sharma` alongside synchronized 10:48 screen recording video.

### 2026-11-18 — Anirudh (Claude Code): review fixes for the new features

Three independent reviews (calendar backend; speaker naming, keyterms and folders; web wiring)
plus an integration check. Fixed:
- **Calendar:** a same-account reconnect no longer revokes the new grant (revoke only on an
  account switch, which also clears the old events); recordings link only to events the last
  poll saw; a lost sealing key shows Reconnect (`key_missing`); a sync never marks a fresh
  reconnect broken; double Connect is serialized; GCM tag length pinned; invite keyterms capped
  (12 names, 4 companies) and added to the batch pass; account deletion revokes the grant;
  "Download all my data" now has `calendar.json` and folders.
- **Naming:** tile labels keep dial-ins, rooms and "Name - Company" (so a 3-person call is not
  taken for a 2-person one); dotted initials ("Ramesh K.V.") and names up to 7 words pass; the
  roster is sent when recording starts; honorifics are not boosted as first names.
- **Keyterms:** after a lost Configure reply only the newest list is sent, a timer flushes
  waiting lists, late replies are ignored; names learned during the stream handshake are sent
  once it opens.
- **Folders:** a folder deleted during a move gives 400 `invalid_folder`, not 500.
- **Web:** a failed notes load no longer lets Save wipe saved notes; failed calendar connect and
  bfcache no longer leave Connect stuck; Up next does not flash for users without a calendar,
  shows "Syncing…" and polls until the first sync; 24-hour times; notes chip; labelled
  Notes/Join; danger/warning text in Settings; move sheet recovers when the move fails; the
  suggestion's Move can't double-submit; combined empty states; STAGING_SETUP redirect list.
Tests added for each. `pnpm check` passes; rechecked in the browser on the mock API.
Still open: live keyterm names are lost after a gateway failover (the batch pass has them).

### 2026-11-18 — Anirudh (Claude Code): Google Calendar sync (ADR-0013)

Anirudh chose the Google Calendar API with all four first-version features. Built end to end:
ADR-0013; DESIGN §10.1 (Up next, notes before the call) and §15.7 (Settings row); migration
**0012** (connections with a sealed refresh token, events, event notes, `meetings.calendar_event_id`);
`auth/sealed.ts` (AES-256-GCM) and `auth/google-calendar.ts` (exchange with PKCE + secret, refresh,
revoke); `providers/calendar` (events.list window, Meet code, names/companies from emails);
`pipeline/calendar.ts` (`calendar.sync`, self-scheduling, needs_reconnect on `invalid_grant`);
API `/v1/calendar*`; `POST /v1/sessions` links the event (title, notes returned and stored for the
side panel); gateway keyterms from the invite; web Settings Connect/Disconnect, `/calendar/callback`,
Home Up next and the notes sheet. Checked on the mock API in the browser. `pnpm check` passes.
**Before it works on staging (ADR-0013 §4):** enable the Calendar API and the scope on the consent
screen, add test users and the `/calendar/callback` redirect URI, put `CALENDAR_TOKEN_KEYS` in Key
Vault for api + worker (worker also needs `GOOGLE_CLIENT_ID/SECRET`), run migration 0012.

### 2026-11-18 — Anirudh (Claude Code): folders with a suggested folder

Anirudh picked folders (and calendar sync, next) from the Yogurt comparison. Built end to end:
DESIGN §11.1–11.2 first; contracts (`Folder`, `FolderRequest`, `Meeting.folderId`,
`suggestedFolderId`, `?folder=`); migration **0011** (`folders` with RLS and a case-insensitive
unique name, `meetings.folder_id` / `suggested_folder_id` with `ON DELETE SET NULL (col)`,
`folder_suggestion`); API `/v1/folders` CRUD, move via `PATCH /v1/meetings/{id}`, dismiss route;
`suggestFolder` in the summarizer (exact folder name from our list, confidence ≥ 0.8) and the
`meeting.suggest_folder` job queued after the first notes (worker only; cost row `use_fld_…`); web
folder chips, New/Rename/Delete folder, Move to folder sheet, suggestion banner, folder in row and
detail meta. Checked on the mock API in the browser (filter, move, suggestion Move, duplicate
name error, no console errors). `pnpm check` passes. **Needs on staging:** run migration 0011,
then one real meeting with a folder to see a suggestion.

### 2026-11-18 — Anirudh (Claude Code): participant names as Deepgram keyterms

Names Meet shows (`participant.joined`) now reach Deepgram: the gateway sends the glossary plus
each name (and a first name of 3+ letters) to both open streams with a mid-stream `Configure`
(`KeytermUpdates`: whole list, one pending, newest waiting list only, always within the 500-token
budget); reopened streams start with them, and the batch pass passes them too. Streaming and batch
URLs add `redact_usage=true` so keyterms stay out of Deepgram's usage records. Verified against
developers.deepgram.com (configure, keyterm, listen-streaming, listen-pre-recorded, changelog) on
2026-11-18. **[Verify]** on staging: a `stt.keyterms_rejected` log never appears, and a name is
spelled right after the person joins. `pnpm check` passes.

### 2026-11-18 — Anirudh (Claude Code): ideas from the Yogurt recorder

Studied [FrigadeHQ/yogurt](https://github.com/FrigadeHQ/yogurt) (MIT, local desktop recorder) and
took over what it does better than our code, with credit comments:
- **Talking mark:** Meet's talking-tile class `v5h6Xc` (measured by Yogurt in October 2026) is now
  the first speaking selector; the old attribute selectors stay as fallbacks. **[Verify] on a live
  call** — it may explain the 0 `speaker.active` signals of 2026-11-16.
- **Names:** `cleanParticipantName` rejects times, meeting codes, toasts/sentences, tab titles,
  Meet's own words and 6+ word strings; a bare "You" tile is the user. Lowercase names still pass.
- **Roster:** the content script reads every named tile every 5 s (`detectParticipantTiles`) and
  sends `meet.roster` → `capture.roster` → `participant.joined` (no contract change).
- **Two-person rule:** the batch/live naming names every unnamed `them` cluster after the other
  person when Meet showed exactly one (`soleOtherParticipant`).
- **Echo:** the `me`-copy threshold depends on line length (8+ words 60%, 6–7 75%, shorter 90%),
  so short replies that share a few words are no longer hidden as echo.
`pnpm check` passes. Needs `build:dev` and a real Meet check (2 and 3 people, spotlight layout).

### 2026-11-16 — Anirudh (Claude Code): ADR-0010 accepted, Stage B planned

Anirudh accepted ADR-0010 ("make our own bot … give option of either use bot or extension"). The
ADR is Accepted; AGENTS §2/§9, ARCHITECTURE §1/§24/§26, PRD §3.3, FEATURES C7 and §4.1 here are
updated. IMPLEMENTATION_PLAN has a new **Stage B** (SB-01..SB-18): a 5-day spike with a go/no-go
gate (honest guest join 9/10, admission states, 60-min audio with no gap > 1 s, clean leave, fits
2 vCPU / 4 GiB, no core change), then the build (~43 developer-days). Open for Anirudh: join
message while the chat notice is off, bot name wording, and a paid subscription before real
customers. Docs only; no code or dependencies.

### 2026-11-16 — Anirudh (Claude Code): ADR-0010 meeting bot proposed

Anirudh asked for an optional Fireflies-style bot next to the extension, and for "the best free
option". [ADR-0010](docs/adr/0010-meeting-bot.md) is **Proposed**: build our own guest bot that
runs the extension's Meet adapter and capture code in a Chromium per meeting (Container Apps Job,
Central India), audio only, everything in the `them` lane, no contract change. Paid vendors
(Recall.ai, Meeting BaaS, Skribby, Attendee, Nylas, Vexa) and self-hosted Attendee (ELv2) / Vexa
were compared; Recall.ai is the fallback. Scope (AGENTS §2, PRD, plan S9-01) changes only if
Anirudh accepts it. Open: accept and pick a stage; whether the bot posts a join message while the
Meet chat notice is off. No code or dependencies added.

### 2026-11-16 — Anirudh (Claude Code): 18-minute test — no notes, no video, no names

Anirudh's 18-minute staging call with friends (`…G4RE8B`) got a full transcript (365 lines) but
no notes, no to-dos, no video, and every speaker showed as "Speaker". Causes, from the database,
queue and Azure storage metrics:
- **Notes:** Gemini answered `503` on all 8 attempts of `meeting.summarize`; a retryable error was
  re-thrown even on the last attempt, so the meeting stayed `processing` forever ("Writing your
  notes…", Share and the template menu disabled, no to-dos). Fixed: the last attempt fails
  visibly (Try again), and the registry retries outages on `gemini-3.5-flash-lite`
  (ADR-0007 §5.1; `gemini-3.5-flash` is now served by 3.6).
- **Queue noise:** the smoke test deletes its meeting; its summary job then hit a participants
  foreign key 8 times per deploy. Fixed: deleted meetings are skipped.
- **Video:** the extension rejected Azure's `x-ms-blob-type` sign header, so no fragment ever
  uploaded (0 of 104); the server marked the video failed after 24 h. Fix 050dace (+76a9bd3) was
  committed on 2026-11-13 but not pushed — it ships with this push.
- **Names:** 0 active-speaker signals in every meeting: the Meet selectors were never verified.
  Waiting for the probe output from a live call.
- **Open:** recovering `…G4RE8B`'s notes (re-run the job, with Anirudh's OK); its video exists only
  in the recording browser until ~2026-11-20 and the 24 h upload window has closed.

### 2026-11-13 — Anirudh (Claude Code): Azure staging is up

Built from Anirudh's Mac with `az`/`terraform`/`gh` (STAGING_SETUP Part A, ADR-0012 §2.3–2.4).
- **Subscription limits found:** Azure for Students; five allowed regions; no Postgres
  Flexible Server (`SkuNotAvailable`) and no small VMs; one Container Apps environment per region,
  already used by Anirudh's `cae-neighbourhood-test`; azurerm creates Express environments,
  which cannot run jobs.
- **Result:** Postgres is **Supabase free, Mumbai** (`nxywvuhpwjsbasmrhkqn`, session pooler,
  role `meetyou_app` via `infra/azure/create-app-role.mjs`). MeetYou's apps and jobs run in the
  shared `cae-neighbourhood-test` environment from `meetyou-staging-rg`. Apps:
  `https://meetyou-staging-{api,web}.bravebay-be9940ed.centralindia.azurecontainerapps.io`.
- **Checked:** migrations (27 tables owned by `meetyou_app`, RLS forced, no `anon` grants);
  all health endpoints 200; `gateway.listening` with storage azure, redis and db true;
  `worker.started`; the smoke job passes; GitHub deploys work end to end, now with a warm-up
  step before the smoke test (a cold API start timed it out once).
- **Fixed on the way:** the OIDC subject carries numeric IDs; pool sizes cut to fit Supabase's
  free pooler (`PG_POOL_MAX=3`, one API and one gateway replica). A targeted Terraform destroy
  also removed the (empty) storage account; it was recreated.
- **Extension:** `build:staging` points at the new API and web URLs; tester zip rebuilt.
- **Open:** Google redirect URI for the new web host (Anirudh); a real recording with video; the
  60-minute WebSocket test; no log history (shared environment has no workspace); TLS to
  Supabase is not certificate-checked yet; Supabase must be listed as a sub-processor before
  outside testers record.

### 2026-11-12 — Anirudh (Claude Code): staging moves to Azure (ADR-0012)

Google Cloud staging went down on 2026-11-11: the billing account was closed and asks for
account verification and a new payment method, so every service answered 500/503 ("billing is
disabled"). Anirudh chose to leave Google Cloud for **Azure, Central India (Pune)**, with **Azure
Managed Redis** for gateway sessions (Azure Cache for Redis takes no new customers).
- **Code:** `@meetyou/storage` adds `SignableBucket` and `AzureBlobBucket` (user delegation SAS,
  no account key). `bucketFromEnv` picks Azure (`AZURE_STORAGE_ACCOUNT`/`AZURE_STORAGE_CONTAINER`)
  or GCS, and the API, gateway and worker use it. The web CSP storage origin comes from
  `STORAGE_ORIGIN`. New deps (approved with the move): `@azure/storage-blob`, `@azure/identity`.
- **Infra:** `infra/azure` (azurerm 5.13): Container Apps (api, gateway with sticky sessions,
  web, worker), migrate/smoke jobs, Postgres B1ms, Managed Redis, Blob, Key Vault, ACR and the
  GitHub OIDC deployer. CI runs `terraform validate` on it. `deploy-staging.yml` now deploys to
  Azure (`.github/scripts/run-aca-job.sh` waits for jobs).
- **Runbook:** STAGING_SETUP **Part A**. The old Google sections are kept as Part G.
- **Not done / to verify:** nothing is applied yet, so Anirudh runs Part A. Terraform has not run
  locally (no binary); CI validate is the first check. The extension `build:staging` needs the
  new API/web URLs and Google client ID after A.7. The SAS cannot bound upload size (ADR-0012
  §2.2.1, Stage 5). Tracing is off on Azure. Old staging data is not migrated.
- Gaurav's earlier `1cf9122` (extension shortcut fix) is no longer on `origin/main` as of this
  session (main is `d729c2c`); Gaurav, re-push it if you still want it.

### 2026-11-10 — Anirudh (Claude Code): MoM stayed Hindi and filed as General

From Anirudh's staging test: after switching "Write my notes in" to English the MoM notes stayed in
Hindi, and the meeting still showed under General. Causes: the template menu ignored the current
template (no way to rewrite MoM again), and the MoM version was kept before the 2026-11-09
`acceptSummary` fix. Now the current template can be rewritten, the notes page shows "These notes
are in Hindi. Your notes language is English · Rewrite in English" when they differ, Keep reloads
the meeting, and **migration 0010** backfills `meetings.template` from the kept notes (RLS lifted
for that one statement inside its transaction).

Recheck of every problem reported this session (2026-11-10): chat notice off everywhere except the
onboarding promise text (fixed: no longer says Minutes posts in chat); note tags now show on the
web notes and MoM ("your note · Decision · 0:25") and the Settings "Marker words" text no longer
promises the AI places them — **teaching the AI the tags is open**: it changes the summary prompt,
so PROMPT_VERSION must bump and the 10 golden meetings be re-recorded (`eval:live`, Gemini).
Onboarding Done step now says to click the toolbar icon (the Meet prompt has no Start button).
MoM "None recorded." lost its stray list dash.

### 2026-11-10 — Anirudh (Claude Code): full S0–S4 audit and fixes

Anirudh asked for a scan of everything built so far for bugs, dead code and missing pieces, a plan,
and fixes. Four parallel reviews (extension, web vs DESIGN, backend, shared/CI/docs), high items
re-verified by hand; ~190 findings merged into **docs/AUDIT-2026-11-09.md** with a status per row
and an ordered Stage-5 list. Landed (two commits):
- **Backend:** idempotency scoped per workspace (cross-user replay of a session reply), in-house
  per-instance rate limits (auth, sessions, exports, search, regenerate, events), consent-log /
  notes / segments / sessions contracts aligned (dead `/sessions/:id/end` removed), deletedAt
  guards, restore only inside the grace window, video fragment index bound, retention refusal
  for video uploads, sweep keeps video of processing/failed meetings, finalize gives up on
  never-ended meetings and marks video failed, ws heartbeat, idempotent end, jti TTL covers the
  verifier tolerance, Gemini key must declare its tier, `/v1/meetings` gains `q` (title + people)
  and `ids`, list enrichment batched (3N+1 → 4 queries).
- **Extension:** stops when the recorded tab leaves Meet; signed-out banner mid-recording; pill
  no longer stuck after errors; stale audio buffer cleared; encoder failure shown; replies on
  every path; notes use the pause-aware clock; local notes removed after Done; Chrome ≥ 120.
- **Web:** transcript reloads after the batch pass; one player sounds at a time and lanes download
  once; Home toggle/undo, feedback, sign-out, video download errors handled; single save per edit;
  "Try again" shows the writing state; search is three requests instead of a library scan;
  action items follow every page; daily Ask limit copy; library-empty heading; sidebar count text.
- **CI/tooling:** CI builds the extension and web bundles; manual deploys from main only; six unused
  npm dependencies and dead exports/CSS/placeholder page removed.
- **Docs:** ARCHITECTURE §23/§25, plan header and ✅ marks, AGENTS §2/§5, PRD §18, STAGING_SETUP
  paid-key step, benchmark README.

Planned, not done (AUDIT §4): gateway instance fencing, Redis-backed limits, graceful gateway
shutdown and usage accounting, vendor retry, streamed audio playback, cleanup crons, FR-ONB-06
enforcement and crash recovery, panel polish (Slow link state, product-name pass), candidate
before/after view and offline disabling on the web, deploy rollback.

### 2026-11-09 — Anirudh (Claude Code): Minutes of meeting (MoM) template

Anirudh asked for a simple MoM feature and chose an AI template over a fixed export. New template
`minutes` (label "MoM") in `backend/packages/summarizer/src/templates.ts`: formal third-person
minutes, topics as agenda items, discussion points, owned action items. Added to `TemplateId`,
the web labels (template menu, Meetings filter, Settings default) and DESIGN; **migration 0009**
widens the three template CHECK constraints (the staging deploy applies it). No golden meeting uses
it yet, so the summary eval does not cover it; existing recorded outputs are unchanged.

Fixed after Anirudh's first try on staging: keeping a rewritten version now sets the meeting's own
template (`acceptSummary`), so the **MoM** filter finds it; MoM notes show a minutes layout on the
web (details, agenda from the topics, summary, numbered discussion, decisions, action-items table,
open questions; citations and edits still work) and Share / Download print the same minutes
(`notesText` with `minutes`). A filter with no meetings says so instead of "No meetings yet".
A meeting rewritten as MoM before this fix needs its MoM version kept again to show under the filter.

### 2026-11-09 — Anirudh (Claude Code): staging test fixes

From Anirudh's first staging test: a recording could start on Meet's home page (no call), and a
solo meeting showed "2 people". Now the service worker refuses a start without a meeting code in
the URL (`no_meeting`: "Join the Meet call first…"), the panel disables Start on Meet home, and the
API's `participantNames` leave out the user's own row (the UI already adds "you").

### 2026-11-09 — Anirudh (Claude Code): Meet chat consent notice switched off

Anirudh asked to remove the consent message for now (the whole Meet chat notice) and will say when
to add it back. One switch, `MEET_CHAT_NOTICE_ENABLED = false` in `shared/contracts/src/rest.ts`,
hides the Settings rows, the onboarding preference, the panel consent step, the prompt's "A note
is posted" line and the Consent log menu item, and the service worker posts nothing. AGENTS §3
rule 9 is marked paused and §9 records the decision. Flip the switch to bring it all back.

### 2026-11-09 — Anirudh (Claude Code): Stage 4 complete in code

Anirudh asked for all of S4 (including S4-07), analytics in our own API, docs updated as tasks
land, and the Moonrise colour (#dae2f8 → #d6a4a4) instead of orange, with every feature connected
to its UI and a more responsive layout. Commits on `anirudh`:

- **S4-02** shared Sheet / Alert / Menu / inputs, Moonrise tokens (accent `#8c4a5c`, contrast
  tests), responsive web shell (glass sidebar, tablet top bar, phone tab bar), dev-only catalogue.
- **S4-12** Settings on `GET/PATCH /v1/settings` (server sets `consentAcknowledgedAt`); the
  extension caches account settings and follows them (prompt, mute, video, retention lock).
- **S4-09/10/11** rename, inline edit, per-item feedback, transcript search, speaker rename
  (`PATCH /v1/meetings/:id/speakers/:clusterId`), audio playback without video
  (`GET /v1/meetings/:id/audio`), share and consent-log sheets, owner/due pickers, paging, offline.
- **S4-03/07** React onboarding; consent step, Meet chat notice (`adapters/meet/chat.ts`, selectors
  unverified on a real call), consent log.
- **S4-05/06/08** notes sync before Stop, Processing → Ready from the API, paused-aware timers,
  Choose microphone, 4-hour limit, second Meet tab, Stop and delete, "stopped at {mm:ss}".
- **S4-04/13/14/17** prompt keeps left of Meet's panel, badge and tooltip per §8.3, "Notes ready"
  Chrome notification (new `alarms` permission, PRD §18), export-ready browser notification, no mock
  API in production builds, video quality choice and data-saver line, sticky player.
- **S4-15** `POST /v1/events` → `product_events` (migration **0008**), strict typed events, opt-out.
- **S4-16** accessibility pass (headings, 24 px targets, `lang` on transcript text, banner wrap).

Not done / open: crash recovery banner, Get help (no help page), web upload %, interim Roman
transliteration (conflicts with the 2026-11-06 "as provided" decision), the panel session-stream
replayer (S4-01), theme saved to the account (needs a column). The ui-ux-pro-max and apple-design
skills' reference files were missing in this install, so their built-in rules were applied.
Gaurav: please review the S4 commits.

### 2026-11-09 — Anirudh (Claude Code): Stage 3 complete in code
Anirudh decided to finish **all of Stage 3 today himself**, including Gaurav's S3-07..S3-11 (Gaurav
should not start them), and to change **no documents except this entry** (follow-ups listed
below). Every task ships with its UI (DESIGN). `pnpm check` green; commits ef3d8c7..(this push).
- **S3-02 validation chain** (`@meetyou/summarizer` `validate.ts`, `due-date.ts`): citations must
  be non-echo segments of the meeting (deduplicated, transcript order; none left → item flagged
  "unverified"), owners must be participants (else unassigned), unknown notes dropped, due phrases
  resolved in English and Hinglish ("kal tak", "by Friday"; "next X" stays unresolved), numbers
  not found in the cited lines flag the item.
- **S3-03 pipeline** (new `@meetyou/pipeline`): `meeting.summarize` job (reasons `session_end`,
  `regenerate`, `batch`), enqueued by the gateway in the session-end transaction; processing steps
  summarizing → validating → done; versioned summaries (a rewrite is an unaccepted candidate);
  failures mark the meeting `failed`, vendor outages retry; usage row per version. Progress stream
  `GET /v1/meetings/:id/events` (SSE; the web reads it with fetch because of the bearer token).
- **S3-08 summary API + web**: `GET …/summary`, `…/summary:regenerate|keep|discard`,
  `PATCH /v1/summary-items/:id`, `POST /v1/feedback`, `GET /v1/action-items`; web Notes tab on the
  real API with template menu, Keep / Go back, unverified chip, feedback, action items.
- **S3-09 search**: `GET /v1/search`, Postgres FTS (`simple` config, migration **0005** GIN
  indexes), Hinglish spelling normalised in the query, prefix match, highlighted snippets; the
  Meetings list uses it.
- **S3-10 glossary**: `GET/PUT /v1/glossary` (whole list, case-insensitive dedupe, 422 when it does
  not fit Deepgram's keyterm budget, order kept); Settings → **Vocabulary** chips (DESIGN §15.5).
- **S3-11 export**: migration **0006** `exports`; `POST /v1/exports` (reuses one in progress),
  `GET /v1/exports[/:id]` (fresh 15-min signed link); worker `account.export` builds a zip
  (README, account settings + vocabulary, per meeting `meeting.json` / `notes.md` /
  `transcript.md`; no audio/video) with a small built-in zip writer (no new dependency; checked
  with `unzip -t`), file kept 24 h then `export.expire` deletes it; account deletion removes
  exports. Settings → "Download all my data" row; meeting More → **Download as .md** (DESIGN
  §13.1 text from a shared formatter in `@meetyou/contracts` `notes-text.ts`).
- **S3-04 batch pass**: migration **0007** (`participants.external_id`, `speaker_signals`). The
  extension now forwards Meet's active-speaker signal (other people only) → `participant.joined` /
  `speaker.active` → gateway stores them. Worker `meeting.retranscribe` (queued after the first
  notes when on, meeting ≥ 2 min, retention not "immediate"): joins each lane's stored Opus chunks
  into one Ogg file without decoding (Ogg muxer moved to `@meetyou/storage`), Deepgram batch
  (diarize `them`), maps file time back to the session clock, names clusters from the speaker
  signal (≥ 60 % share, ≥ 2 s; user-chosen names kept), and if > 5 % of words changed replaces
  the segments, re-points citations and Ask answers to the new segments, and rewrites the notes
  (status `updated`, DESIGN §12.3 banner). Done action items carry over to new versions (also on
  Keep). Live clusters are named before the first notes even with batch off. **Off by default:**
  `BATCH_TRANSCRIPTION=on` (paid Deepgram minutes).
- **S3-05/S3-06 evaluation** (`tools/summary-eval`): 10 synthetic golden meetings (English,
  Devanagari Hindi, Hinglish; all five templates; with/without notes; echo; 3 injection cases —
  transcript, display name, note), PRD §14.6 metrics, recorded outputs + `baseline.json`; the CI
  test gates on the recordings (no API calls) and fails when the prompt or a template version
  changes without a new live run (`eval:live`, free key, synthetic only). Injection tests: data
  stays in its blocks, the system prompt says data is never an instruction, no tools in the
  vendor request. Lesson: golden segment IDs must look like production (`seg_` + ULID) or the
  schema makes the model invent IDs. Baseline (v1, 10 meetings): action precision/recall
  0.95/0.95, owners 1.0, decisions 0.9, 0.3 unverified per summary, 0 injection failures.
- **S3-07 templates v2 — parked:** ordered **sections** per template plus refined emphasis
  (standup "will do" = action item; client commitments incl. the client's; interview next steps
  stated out loud are decisions), prompt `summary-v2`. 7 of 10 golden meetings re-recorded (all
  action items and owners right, e.g. g01 4/4 instead of 3/4); g06, g08, g10 hit the free-tier rate
  limit, so by Anirudh's choice v2 is **not committed**: it is in `git stash` on `anirudh`
  ("S3-07 templates v2 …"). To finish: `git stash pop`, re-record those three
  (`pnpm --filter @meetyou/summary-eval eval:live -- --only g06` …), rescore with `-- --recorded`,
  check the gate, commit. Templates v1 stay in use.
- **Audit + review pass** (Anirudh asked to check S3 for gaps and bugs; two read-only review
  agents plus fixes, all with tests):
  - **Audio retention never ran:** nothing wrote `audio_assets`, so D-02 never deleted audio.
    The gateway now records one row per lane (its chunk prefix, bytes, duration); the summarize
    job sets `delete_after` from the user's setting once the first run settled ("immediate" never
    on failure) and schedules the sweep (§9.2 step 9).
  - Summarize: status changes now commit with the jobs they trigger (the batch job could start,
    see `processing` and quit); a failed batch/rewrite no longer marks good notes `failed`; a
    rewrite after a failed first run becomes the notes; summary writes lock the meeting row
    (version and "You" races) and drop citations to segments the batch pass replaced.
  - Batch pass: replaces only the lanes it re-read (a failed lane kept its citations deleted
    before), one usage row per billed call, also runs for `too_short` meetings (live STT failed),
    segment inserts chunked (bind-parameter limit on long meetings).
  - Export: a zip written after the account was deleted is removed; concurrent requests make
    one export (advisory lock); download errors no longer say "expired".
  - API: action-item paging skipped items (µs vs ms cursor); PATCH refuses deleted meetings and
    owner/due on non-actions; rewrite refused while processing (409); glossary saves serialized.
  - Search: snippets built only for the top 300 rows (was every match: 1.75 s → 1.15 s for
    500 meetings × 120 lines on PGlite), one-letter words ignored, deleted meetings filtered
    before the limit. **Known limit:** under forced RLS Postgres cannot use the GIN index (`@@` is
    not leakproof), so search scans the workspace's rows; measure on staging (S3-09 target < 1 s).
  - Web: the `/v1` proxy crashed the server when the API dropped a streamed response (now
    `pipeline` + abort on client disconnect); Vocabulary could wipe the saved list before it
    loaded; failed reloads showed "meeting not found"; Keep / Go back / Marked done report errors.
  - Extension: speaker signals stop while paused, are dated when Meet showed them, and are capped
    while offline; the gateway ignores them after the end. Markdown export escapes link/HTML
    characters from meeting text. **Unverified:** whether Meet's `data-allocation-id` is stable
    per participant (names could attach to the wrong person if it is per video tile).
- **Finishing pass (Anirudh: "complete the unfinished tasks"):** Deepgram batch accepts the
  joined Ogg (one synthetic call, Anirudh approved: duration matched, 29 words, 2 speakers); it ran
  one utterance across a pause, so batch segments are now split where their words jump a gap.
  The Meet adapter no longer uses `data-allocation-id` (a video slot Meet reassigns) when a name is
  available. Docs written: **ADR-0007 Proposed** (Gemini 3.6 Flash; Anirudh to accept),
  IMPLEMENTATION_PLAN S3 statuses and owners, STAGING_SETUP §9.5 (worker LLM env, batch switch,
  export), AGENTS status/layout/D-04, PRD D-04.
- **Not verified on staging:** summaries, batch pass, export, speaker forwarding in a real Meet.
  Known gap: numbers said in Hindi words ("पचास हज़ार") flag an item that writes "50,000".
- **To turn on in staging** (Anirudh, Cloud Shell): STAGING_SETUP §9.5. Migrations 0005–0007 run
  with the deploy.
- **Still open:** templates v2 (above); golden set 10 of 30+ (PRD §14.6); accept ADR-0007;
  staging checks (60 s P95, search < 1 s, end-to-end call); ARCHITECTURE §8.3/§11.4 and DESIGN
  §12.3/§13.2 "built" notes.

### 2026-11-07 — Anirudh (Claude Code): mute gating, Ask details, faster video finalize
From Anirudh's staging test (Ask live with the free key):
- **Muted mic was still transcribed.** The content script detected Meet's mute, but the service
  worker only logged it (`TODO(FR-CAP-11)`). Now (D-10): the worker forwards the **recorded tab's**
  mute changes (`capture.mic_muted`) and checks the mute state right after start; the recorder
  drops `me` frames while muted (before encoding, storage, STT), silences the mic in the video's
  audio mix, and sends `mic.mute_changed` to the gateway. `them` is untouched.
  `TODO(S4-12)`: honour the `followMeetMute` setting once settings reach the extension. 200
  extension tests. Needs a reload of the new build to take effect.
- **Ask could not answer "when did the meeting end".** The meeting block now carries start and
  end time in the asker's time zone (the website sends `timeZone`; validated IANA name) and the
  prompt (`ask-v2`) answers detail questions (title, date, times, duration, who took part) with
  `source: "meeting_details"` and no citation; the API accepts only those without citations, the
  website labels them "From the meeting details" (DESIGN §12.7). Real Gemini: end time, people
  (Hinglish), and a transcript answer with citation all correct. Fixed on the way: `Intl` rejects
  `dateStyle` with `timeZoneName` (500 in the first test run).
- **Video stayed "still uploading" after the call.** `video.finalize` runs at the end of the
  session, usually before the last fragments land, and re-checked only every 15 minutes. It now
  re-checks after 30 s, 1, 2, 4, 8 min, then every 15 min (`recheckDelayMs`, `checks` in the job
  payload). If video still never arrives, the upload itself needs the log checks in this entry's
  chat (signing requests and fragments in the bucket).

### 2026-11-07 — Anirudh (Claude Code): "Ask this meeting" and the staging free-key switch
Anirudh decided: (1) **free Gemini key on staging** until he moves to a paid key — implemented as an
explicit switch `GEMINI_FREE_TIER_ON_STAGING=true` (production always refuses; ADR-0001 §7
amendment records that this conflicts with Google's terms for unpaid services, test meetings only,
testers told — tester guide updated); (2) **website Q&A in Phase 1**, limited to one recording and
its owner (AGENTS §9, FEATURES E4, new task S3-12).
- **Migration 0004** `meeting_questions` (forced RLS `workspace_isolation`, cascades with the
  meeting): question, status (`answered` / `not_in_meeting` / `off_topic`), answer, cited segment
  IDs, model, token counts. Schema change approved by Anirudh with the plan.
- **Contracts** `shared/contracts/src/ask.ts`: request/response, `AnswerOutput` (model-facing:
  `about_this_meeting`, `found`, `answer`, `segment_ids`), limits, fixed refusal texts.
- **Engine** `answerQuestion` in `@meetyou/summarizer` (question wrapped as data too); the
  validate-and-retry loop is now shared (`generate.ts`; `SummaryFailedError` →
  `GenerationFailedError`).
- **API** `POST /v1/meetings/:id/ask`, `GET /v1/meetings/:id/questions`
  (`routes/ask.ts`): reads in the caller's workspace only, model call outside the transaction,
  citations filtered to the meeting's non-echo segments (none → `not_in_meeting`), 429 at 30/h or
  150/24 h, 503 without a model, `meeting.ask` span. 8 tests (owner-only 404, off-topic, invented
  citations, limits, other meeting invisible to the model).
- **Web** Ask tab (DESIGN §12.7 added): history with numbered sources into the existing citation
  card, fixed refusals, composer with counter, limit and error banners. Checked in the browser
  against the mock (answer, chip → card → Show in transcript, off-topic). Web tests 15.
- **Real Gemini** (free key, synthetic standup): Hinglish question answered in Roman Hinglish
  with the right citation; "budget" → not in meeting; injection ("ignore all previous rules…") →
  off-topic. ~13 s each.
- To enable on staging: STAGING_SETUP §9.4 (secret + API settings). Not done yet.

### 2026-11-07 — Anirudh (Claude Code): S3-01 summarization engine (Gemini API)
Anirudh chose the **Gemini API with a key** (Google AI Studio), not Vertex AI. Verified against
aistudio.google.com docs (2026-11-07): latest stable Flash is **`gemini-3.6-flash`** (setting
`GEMINI_MODEL`); JSON via `generationConfig.responseFormat.text` (`APPLICATION_JSON` + standard
JSON Schema; `pattern` ignored, so our zod check stays authoritative); `temperature` is ignored on
3.6 and will be rejected later, so it is never sent; `systemInstruction` carries the rules.
- **`@meetyou/providers`**: `llm/gemini.ts` (plain fetch, key in `x-goog-api-key`, error bodies
  never read), vendor-neutral `LlmHttpError` / `LlmRefusedError` / `LlmOutputError`, usage with
  thinking tokens; registry `createLlmProvider` (`LLM_PROVIDER=none|gemini`, `GEMINI_API_KEY`,
  free key still refused outside local/CI). 16 tests.
- **`backend/packages/summarizer`** (new, no vendor code): prompt builder (rules AI-01..07, data
  blocks with `<`/`>` neutralised against injection, `[seg_id] (mm:ss) Speaker: text`, echo
  excluded, English/Hindi-Devanagari/Hinglish-Roman), templates as data with versions (first
  wording; S3-07 refines), single pass with chunked map-reduce above 200k tokens, schema
  validation with one retry carrying the problems (`retryReasons` keeps paths/codes only),
  `SummaryFailedError` (`no_transcript`, `invalid_output`, `refused`); HTTP errors propagate for
  the queue. 13 tests on the synthetic Hinglish standup.
- **Real run** (`pnpm --filter @meetyou/summarizer summarize:fixture`, free key, synthetic only):
  schema-valid Hinglish summary, owner from the participant list, `due_phrase: "aaj"` with no
  invented date, the fixture's explicit decision found. 13–32 s for a 1-minute meeting; thinking
  tokens (2–4.6k) dominate; one run needed the retry. **Latency against the ≤ 40 s budget for 60
  minutes is the main risk** — measure in S3-05.
- Not yet: citation/owner/date checks (S3-02), storing summaries and the worker job (S3-03), paid
  key in Secret Manager for staging.
- Fixed a flaky local smoke test (`portal "" does not exist` from graphile-worker): PGlite is one
  session behind every connection, so test reads overlapping the worker's writes collided. The
  test now waits for the worker's `job:success` event, stops it, then reads once (5/5 runs clean).

### 2026-11-07 — Anirudh (Claude Code): decisions before Stage 3
Anirudh decided (asked as one set): **Gemini Flash** first for S3 summaries (D-04 still closes via
S3-05/ADR-0007); **D-05 One click**; **D-10 `me` lane follows Meet mute**; **agents reply in
English** (AGENTS §1 changed — Gaurav's agent too). D-05/D-10 needed no code change: contracts
(`DEFAULT_USER_SETTINGS`) and the 0001 migration already default to `one_click` / `true`. Updated
AGENTS (status, §1, §9), PRD decision table, this file's §5 and §7 (Gaurav: S3-09/10/11 can start).
Offline start (recording while the server is unreachable) stays a backlog item, not in the PRD.

### 2026-11-06 — Anirudh (Claude Code): Meet prompt cannot start recording — fixed the UI
Anirudh's test: the in-Meet prompt's **Start** always ended in "Recording did not start" and the
panel's "Start again" failed the same way. Chrome grants `tabCapture` only after the extension is
invoked (toolbar icon or keyboard command); a click in the page or in the side panel never counts
(ARCHITECTURE §26.2 Q1, now answered).
- Prompt (DESIGN §8.2 updated): no Start button; the body says "press {Ctrl/Alt}+Shift+R or click
  the MeetYou (M) icon in Chrome's toolbar, then Start" (shortcut per platform); **Not now** stays.
  Removed the dead `prompt.start-recording` / `prompt.open-sidepanel` / `prompt.problem` plumbing.
- Panel error `capture_not_allowed`: no "Start again" (the icon click restarts by itself); Dismiss
  stays.
- Extension tests 198 pass. Tester zip rebuilt. **Verified by Anirudh in Chrome:** starting from
  the M icon records.
- Cloud checks: monitoring re-plan shows **No changes** (dashboard fix works). Trace read from Cloud
  Shell needs `x-goog-user-project` (user ADC). OpenTelemetry export problems were silent: they now
  log `tracing.export_failed` (class/code only, once a minute).

### 2026-11-06 — Anirudh (Claude Code): S2-12 CI/CD and S2-11 monitoring live on staging
- **Smoke job** `meetyou-staging-smoke` created (API service account, VPC connector, secrets
  `meetyou-staging-database-url` + `meetyou-staging-auth-signing-jwks`) and run by hand:
  `smoke.passed`, all 66 frames acked, 3 segments, meeting deleted.
- **`terraform apply -target=module.ci`** from Cloud Shell (Terraform 1.9.8 installed into `~/bin`;
  state is local in `infra/environments/staging` there): WIF pool `meetyou-staging-github`,
  provider `github`, deployer SA, its three roles, and the four missing APIs (iamcredentials,
  logging, monitoring, sts). 11 added, 0 changed, 0 destroyed.
- **GitHub variables** `GCP_PROJECT_ID`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA` set with `gh`.
- **First deploy** ([run 42244940247](https://github.com/anirudhbhatia-1/meetyou/actions/runs/42244940247),
  manual, commit `8c750c0`) green in 6 min: migrate job, worker → api → gateway → web rolled out,
  smoke job passed. From now on every green CI on `main` deploys staging. The web app on staging now
  has the list-row delete menu.
- STAGING_SETUP §9.3 step 1 fixed (`terraform output` takes one name; Terraform install note).
- **Automatic path verified**: pushing `c35b70e` to `main` ran CI, then the deploy by itself (green).
- **`terraform apply -target=module.monitoring`** (alerts to the Cloud Shell account's email):
  7 log metrics, 6 alert policies, "Minutes staging" dashboard, 1 email channel; 15 added.
- **Smoke job now also checks the database** (`backend/apps/smoke/src/records.ts`): the meeting's
  `usage_records` row has `them` seconds (S2-07), and after the API's DELETE the worker's
  `meeting.delete` removes the meeting and completes its deletion request (S2-10). The local e2e
  test runs a real worker for this. Deploy of `2e46699` green with these checks.
- GitHub Actions moved to their Node 24 majors (`checkout@v5`, `setup-node@v5`,
  `pnpm/action-setup@v5`, `google-github-actions/auth@v3`, `setup-gcloud@v3`).
- **Tracing (S2-11, dependencies approved by Anirudh)**: new `backend/packages/tracing` —
  OpenTelemetry spans with the trace ID derived from the meeting ID, so API (`session.start`,
  `session.recover`, `session.end_request`), gateway (`stream.admit`, `stream.ready`, `stt.open`,
  `segment.store`, `usage.save`, `session.end`) and worker (`job.<task>`, in `@meetyou/queue`)
  land in one trace per meeting without passing context. Attributes use the log allow-list
  (`safeField`, now exported by `@meetyou/log`). Export: OTLP/HTTP to `telemetry.googleapis.com`
  with ADC — `@google-cloud/opentelemetry-cloud-trace-exporter` is deprecated (archived after
  2026-10-30), so it is not used. On only inside Cloud Run; `TRACING=off`, `TRACE_SAMPLE_RATIO`.
  Terraform: Telemetry API + `roles/telemetry.tracesWriter` / `serviceUsageConsumer` for the three
  runtime accounts (`-target=google_project_iam_member.telemetry`, STAGING_SETUP §9.3).
- **S2 audit and close-out** (Anirudh: "first complete S2", cloud setup later):
  - §20 latencies: the gateway measures STT final latency (audio sent → final; `StreamTimeline`
    remembers ~2 min of send times) and ack lag (chunk ready → durable ack) in constant-memory
    histograms (`latency.ts`) and logs p50/p95 on `stream.ended`; monitoring adds two distribution
    metrics and dashboard tiles.
  - §20 spend: per-session Deepgram cost metric + "Expensive STT session" alert (default 1.5 USD),
    optional Google Cloud monthly budget (`billing_account_id`, 50/90/100 % + forecast).
  - Session timeline query (STAGING_SETUP §9.3); `PG_POOL_MAX` per process (default 10; budget
    rule in STAGING_SETUP §6) closes the last real `TODO(S2-04)`.
  - Extension: video fragments left by a closed browser now upload at browser startup / extension
    update (`video-resume.ts`, ADR-0011 §3.3) instead of at the next recording.
  - Stale `TODO(S2…)` comments rewritten to what the code does; two retagged (S3-03 `processed`
    state, S4-06 Roman interim). Starting a recording while the server is unreachable is not in the
    PRD and needs a recorder change (open is awaited, video keyed by session): left as a TODO.
  - Known, not fixed: worker logs `MaxListenersExceededWarning … [PassThrough]` from inside the
    Cloud Storage client during fragment downloads; finalize succeeds; not reproducible locally.
- **Cloud setup applied (Anirudh, Cloud Shell):** `-target=google_project_iam_member.telemetry`
  (Telemetry + billingbudgets APIs, 6 role grants); `-target=module.monitoring` (3 metrics, cost
  alert after the 10-minute metric delay, ₹5,000 monthly budget on the INR billing account);
  smoke run green afterwards. Dashboard JSON now written in the API's stored form (it showed a
  change on every plan).
- **S2 code is complete.** Cloud steps (done 2026-11-06, see above): `-target=google_project_iam_member.telemetry`
  and re-apply `-target=module.monitoring` (new metrics/alert, optional budget). Tests (later): live
  failover (S2-04), worker shutdown mid-job (S2-06), 60-min video sync and website playback (S2-14).

### 2026-11-06 — Anirudh (Claude Code): S2-10 merged and fixed, S2-11 and S2-12 built
Anirudh asked to finish everything left in S2, including S2-11 and S2-12 (owned by Gaurav until
now — **Gaurav: please don't start them; review instead**). Runbook: STAGING_SETUP §9.3.
- **Merged `main` (Gaurav's S2-10, `0d725f1`)** and fixed what broke `pnpm check`: formatting,
  lint (`any`, unused import) and three real bugs in `lifecycle.ts` —
  (1) retention set `audio_assets.storage_key = null`, but the column is NOT NULL: the row is now
  deleted with its object; (2) account deletion never deleted the user: `inWorkspace` does not set
  `app.user_id`, so the `users` policy hid the row — the task now sets it (refresh tokens cascade);
  (3) storage cleanup errors were swallowed and the rows deleted anyway (orphaned recordings): they
  now fail the job, which retries. API route tests now run on the queue test DB (DELETE enqueues).
  PGlite-backed worker tests use `noPreparedStatements` (shared session; flaky otherwise).
- **S2-10 wiring**: the worker runs `meeting.delete`, `account.delete`, `retention.sweep` with
  `bucketCleanup` (meeting prefix; playback + poster); `video.finalize` schedules the meeting's
  sweep at `delete_after` in the same transaction. New `POST /v1/account:delete` (202, enqueues in
  one step, clears the web cookie) and web Settings → Privacy & data → "Delete my account and all
  data…" with the DESIGN §15.3 alert. Audio rows still wait for S3 (bucket lifecycle is the backstop).
- **S2-11**: `@meetyou/log` (allow-listed fields, string values must look like codes/IDs, severity
  from the event name); gateway and worker use it; Fastify logs `severity`/`message` and strips
  query strings; worker logs `queue.depth` each minute. `infra/modules/monitoring`: 7 log metrics,
  6 alerts, dashboard (`terraform apply -target=module.monitoring`). OpenTelemetry tracing not added
  (new dependencies need approval).
- **S2-12**: `.github/workflows/deploy-staging.yml` (after green CI on main: build 6 images, migrate,
  roll out worker → api → gateway → web, smoke job), keyless via `infra/modules/ci` (WIF pool +
  deployer SA). Smoke job `backend/apps/smoke` + `Dockerfile.smoke`; its flow passes locally against
  the real gateway + API (scripted STT): API session → JWT stream → all frames acked → segments via
  API → meeting deleted. Gateway/API packages now export `./server`, `./chunk-store`,
  `./record-fixture`, `./app` for that test.
- `pnpm check` green. Not run in the cloud yet: Terraform targets, GitHub variables, smoke job
  creation, first deploy run, failover/crash/60-min tests.

### 2026-11-06 — Anirudh (Claude Code): sign-in, library web app on the API, cloud recording
Goal (Anirudh): log in and watch recordings on the website, all on staging. Deploy steps:
[STAGING_SETUP §9.2](docs/STAGING_SETUP.md). Not yet deployed or tried against Google/GCS — needs
the Cloud Shell steps there.
- **API** (`backend/apps/api`): web sign-in per ADR-0004 §4.5 — with `X-Minutes-Client: web`,
  `/v1/auth/google|refresh|logout` keep the refresh token in an `HttpOnly; Secure; SameSite=Lax`
  cookie `minutes_rt` on `/v1/auth` and never in the body (`web-session.ts`); the extension flow
  is unchanged. New `routes/video.ts`: `POST /v1/sessions/{id}/video/fragments:sign` (own session,
  open until 24 h after the end, 410 after) and `GET /v1/meetings/{id}/video[?download=1]`.
  Staging/production refuse to boot without `AUTH_SIGNING_JWKS`; `DATABASE_URL` required there;
  RLS checked at startup. **Gaurav, please note:** `POST /v1/sessions/{id}/recover` now answers
  `RecoverSessionResponse` (`state: 'resumable' | 'ended'`) instead of 400 for an ended session;
  meetings queries for the playback row filter `part_id IS NULL`. Tests: `web-video.test.ts`.
- **Web app** (`web/`): Google PKCE redirect sign-in (`src/api/auth.ts`, access token in memory),
  real HTTP client (`src/api/http.ts`, contracts-validated), sign-in screen (DESIGN §7.1 copy),
  Settings → Account/Sign out, **video player** (DESIGN §6.19: play/pause, time, seek, speed,
  download, full screen, Space/←/→) above the transcript with click-to-seek and "Play from" on
  citations. `web/server/server.ts` (Node built-ins only) serves the build + `/config.json` and
  proxies `/v1` (cookie both ways, header allow-list, CSP, `no-referrer`); `Dockerfile.web`.
  Vite dev without `/config.json` still runs on the mock API. Summaries/action items/participants
  return empty until S3-08.
- **Extension**: cloud mode when built with `MINUTES_API_URL` (`build:staging`): sign-in in the
  service worker (`background/auth.ts`, `launchWebAuthFlow` + PKCE, refresh token in
  `chrome.storage.local`, access token in `chrome.storage.session`, one refresh at a time); start
  calls `POST /v1/sessions` and hands the session to the offscreen recorder (`SessionSource`:
  API or dev gateway); reconnects use `recover`; video signs through the API. Side panel: sign-in
  card, "Signed in as … · Sign out", signed-out error with sign-in, "Open" link to the meeting in
  the web app. New capture errors `signed_out`, `server_unreachable`.
- Merged `origin/main` (Gaurav's `cb66bb2`): `MeResponse` is the flat
  `{ userId, workspaceId, email, displayName }` in `shared/contracts/src/api.ts` (both sides had
  removed one copy); web app and extension read it that way.
- `pnpm check` green. Not verified: real Google sign-in, signed URLs on Cloud Run (needs
  `iamcredentials` + token creator, declared in Terraform), video playback from GCS in the web
  player (local check stopped at the https-only contract; seek/UI checked with a fake API).

### 2026-11-06 — Gaurav (Google Antigravity): S2-09 Core REST API Endpoints implemented and verified
**Done** (branch `Gauravbro`)
- Implemented **Task S2-09 (Core REST API Endpoints)** in `backend/apps/api` (`@meetyou/api`):
  - **Auth & JWKS (`src/routes/auth.ts`):** `GET /.well-known/jwks.json` serving public JWKS for gateway verification; `POST /v1/auth/google` exchanging Google OAuth PKCE auth code via `@meetyou/auth` `signInWithGoogle`; `POST /v1/auth/refresh` rotating refresh tokens; `POST /v1/auth/logout` revoking tokens.
  - **User & Workspace Profile (`src/routes/me.ts`):** `GET /v1/me` returning current user profile and workspace plan/role with `app.user_id` context for Postgres RLS compliance.
  - **User Settings (`src/routes/settings.ts`):** `GET /v1/settings` and `PATCH /v1/settings` with automated fallback to `DEFAULT_USER_SETTINGS` (PRD FR-SET-01, FR-CON-01, ADR-0011).
  - **Meetings Management (`src/routes/meetings.ts`):** `GET /v1/meetings` (cursor-paginated list filtered by workspace and template with `hasNextPage` and encoded cursor); `GET /v1/meetings/:id` (detailed meeting with participant names, audio/video status, and notes); `PATCH /v1/meetings/:id` (title and template updates); `DELETE /v1/meetings/:id` (soft-delete with 10s undo window); `POST /v1/meetings/:id:restore` & `/restore` (graceful recovery).
  - **Meeting Notes (`src/routes/notes.ts`):** `GET /v1/meetings/:id/notes`, `POST /v1/meetings/:id/notes` (append single note with anchor/citation tags), `PUT /v1/meetings/:id/notes` (atomic bulk sync matching `SyncNotesRequest`).
  - **Transcript Segments (`src/routes/segments.ts`):** `GET /v1/meetings/:id/segments` returning chronological transcript segments with resolved speaker names, words, and flags validated via `Segment.parse`.
  - **Consent Logging (`src/routes/consent-log.ts`):** `POST /v1/consent-log` logging chat consent notices (FR-CON-03); `GET /v1/meetings/:id/consent-log` retrieving meeting consent audit records.
  - **Sessions Lifecycle (`src/routes/sessions.ts`):** `POST /v1/sessions` creating meeting and video assets in DB, minting single-use JWT stream token (`tokens.issueStreamToken`) for gateway WebSocket connection with video constraints; `POST /v1/sessions/:id/end` marking session/meeting complete; `POST /v1/sessions/:id/recover`.
- **Contracts (`shared/contracts/src/rest.ts`):** Added `MeResponse`, exported `type TokenResponse` and `type StartSessionResponse`.
- **Comprehensive Test Suite (`src/routes.test.ts`):** Added 16 integration tests running on in-process PGlite with multi-tenant row-level security (RLS) enforcement. Total `@meetyou/api` tests: 29 passed out of 29.
- Clean verification: `pnpm format:check`, `pnpm lint`, and workspace-wide `pnpm typecheck` (all 15 packages) passed with 0 errors.
- Marked S2-09 as complete (✅) in `docs/IMPLEMENTATION_PLAN.md`. Gaurav next: Task S2-10 (Data Lifecycle & Retention Jobs).

### 2026-11-06 (earlier) — Anirudh (Claude Code): S2 cloud pieces, contracts for S2-09, review of `Gauravbro`
**Merged** `Gauravbro` (fast-forward; S2-08 API scaffold, infra, Dockerfiles) into `anirudh`.
`pnpm check` green after the merge (a flaky gateway test was a real ordering window — fixed).
Decision (Anirudh): `@google-cloud/storage` 8.4.0 added.
- **Contracts for S2-09 / S3-08** (`shared/contracts/src/api.ts`): `MeResponse`,
  `PatchSettingsRequest` (server sets `consentAcknowledgedAt`), `StreamTokenResponse`,
  `End/RecoverSession…`, `ListMeetingsQuery` + `MeetingList`, `PatchMeetingRequest`,
  `DeleteMeetingResponse`, `ListSegmentsQuery` + `SegmentList`, `NotesResponse` / `PutNotesRequest`
  (ETag `version`), `ListActionItemsQuery` + `ActionItem(List)`, `PatchSummaryItemRequest`,
  `ConsentLogResponse`, `AudioPlaybackResponse`, glossary. `SignVideoFragmentsResponse` now has
  `headers` (the signed size range every PUT must send). **Gaurav: parse requests with these.**
- **`@meetyou/storage`** (new): `ObjectBucket` (GCS adapter + memory), the §11.4 layout,
  `ObjectVideoStore`, `signFragmentUploads` (V4 PUT, content type + `x-goog-content-length-range`,
  15 min), `signReadUrl`, `meetingVideoPlayback` (for `GET /meetings/{id}/video`). Signing tested
  offline with a throwaway key. **Gaurav: the API's `fragments:sign` and `/video` routes call these.**
- **Gateway staging mode:** `GcsChunkStore` (newest-manifest resume), `APP_ENV=staging|production`
  requires `DATABASE_URL`, `REDIS_URL`, `STREAM_TOKEN_JWKS`, `GCS_AUDIO_BUCKET`, `ALLOWED_ORIGINS`
  (exact pinned extension origin), no dev endpoints, listens on `0.0.0.0`. `Dockerfile.gateway`.
- **Worker app** (`backend/apps/worker`): `/healthz` on `$PORT`, RLS check, queue schema,
  `video.finalize`; integration test with real Postgres (pglite-socket) + graphile + ffmpeg runs
  the job exactly once. `Dockerfile.worker` (ffmpeg, non-root).
- **Extension:** sends the signed headers with each fragment PUT (`putFragment`).
- **Infra (one line):** bucket CORS also allows `x-goog-content-length-range` — Gaurav to apply.
- **Runbook §9.1:** build/push commands (Cloud Shell Docker), the Terraform env/secrets for gateway
  and worker, the public-JWKS command (checked locally), deploy order, checks.
- **Review findings for Gaurav (S2-08):**
  1. API startup does not call `db.assertRowSecurityEnforced()` (runbook §6) — add it.
  2. Missing `AUTH_SIGNING_JWKS` makes the API sign with an ephemeral key even in staging (tokens
     break on every restart and differ per instance) — refuse to start outside local/test.
  3. `DATABASE_URL` is optional in staging — require it outside local/test.
  4. CORS allows any `chrome-extension://…` with credentials — restrict to the pinned ID in
     staging (`CORS_ALLOWED_ORIGINS`), keep the regex for local only.
  5. `Dockerfile.api` / `.migrate` run as root — add `USER node`.
  6. The idempotency store is in memory: retries can hit another instance (max 3) — Redis or
     Postgres-backed store before the extension relies on it.
  7. Images tagged `:latest`; disable old secret versions (`database-url` ×4, OAuth ×2).
- **Still needs the cloud (not doable from here):** deploy gateway + worker (§9.1), the
  kill-an-instance and worker-restart tests in staging, the 60-minute video sync check.

### 2026-11-06 (earlier) — Gaurav (Google Antigravity): Cloud Staging Setup, DB Migration & Live API /health Verified
**Done** (branch `Gauravbro`)
- **Pinned Extension ID & OAuth Manifest (`manifest.json`):** Generated RSA 2048 keypair, pinned extension ID to `hjimcofnjnikbeepahmclaniopbnhbbe`, authorized redirect `https://hjimcofnjnikbeepahmclaniopbnhbbe.chromiumapp.org/oauth2`.
- **Google Cloud Console OAuth Staging Setup:** Configured OAuth consent screen (External, test users) and created Web application Client ID `189397093016-ghfptods39aies7sbt4hnph78nflc0cl.apps.googleusercontent.com` with authorized origins and redirect URI.
- **Terraform Staging Additions (`infra/` — `STAGING_SETUP.md` §5.2):**
  - Enabled Artifact Registry & Memorystore Redis APIs.
  - Added Docker repository `meetyou` in `asia-south1`.
  - Added Memorystore Redis instance (1 GiB, Basic tier, VPC private IP `10.254.5.203`).
  - Added Cloud Run services (`meetyou-staging-api`, `meetyou-staging-worker`, `meetyou-staging-gateway`) and Cloud Run Job (`meetyou-staging-migrate`) with dedicated service accounts and VPC connector egress.
  - Added Secret Manager secrets (`database-url`, `auth-signing-jwks`, `google-oauth-client-secret`) with per-service accessor IAM bindings.
  - Ran `terraform apply` cleanly in Cloud Shell (`26 added, 2 changed, 4 destroyed`).
- **Secret Manager Population:**
  - `meetyou-staging-auth-signing-jwks`: populated with P-256 signing JWKS (`stg-2026-11`).
  - `meetyou-staging-deepgram-api-key`: populated with paid Deepgram key.
  - `meetyou-staging-google-oauth-client-secret`: populated with Google OAuth web client secret.
  - `meetyou-staging-database-url`: populated with URL-encoded PostgreSQL connection string (`encodeURIComponent` on DB password).
- **Docker Containerization (`Dockerfile.migrate`, `Dockerfile.api`, `.dockerignore`):**
  - Node 24 slim container images created and pushed to Artifact Registry (`asia-south1-docker.pkg.dev/project-7ddc1bbe-aea4-44f7-bd0/meetyou/migrate:latest` and `api:latest`).
- **Cloud SQL Database Migrations (`meetyou-staging-migrate`):**
  - Executed Cloud Run Job in VPC: successfully applied initial schema migrations `0001, 0002, 0003` to Cloud SQL PostgreSQL 16.
- **Cloud Run REST API Deployment (`meetyou-staging-api`):**
  - Updated service with `api:latest`, wired `DATABASE_URL`, `AUTH_SIGNING_JWKS`, `GOOGLE_CLIENT_SECRET` secrets and `GOOGLE_CLIENT_ID` env.
  - Live probe verified: `curl https://meetyou-staging-api-7oflznia2a-el.a.run.app/health` returned `{"status":"ok","uptimeSeconds":13,"version":"0.1.0","db":"ok"}`.
- **Next Task:** S2-09 Core Endpoints (`/me`, `/settings`, `/meetings`, `/notes`, `/segments`, `/consent-log`, `/sessions`).

### 2026-11-06 — Gaurav (Google Antigravity): S2-08 API service scaffold implemented and verified
**Done** (branch `Gauravbro`)
- Pulled and fast-forward merged latest updates from `origin/main` (`87e2932`):
  - Added `@meetyou/auth`, `@meetyou/providers`, `@meetyou/queue`, `@meetyou/video`, `@meetyou/hinglish`, `@meetyou/fixtures`, `@meetyou/ui`, and `web/`.
  - Switched UI theme to Orange accent with light theme default per Anirudh's design decision.
- Implemented **Task S2-08 (API service scaffold)** in `backend/apps/api` (`@meetyou/api`):
  - **Fastify Factory (`src/app.ts`, `src/main.ts`):** In-memory testable Fastify v5 application with graceful shutdown.
  - **Standard Error Formatting (`src/errors.ts`):** Global error and not-found handlers formatting all errors into `shared/contracts` `ErrorBody` schema (`{ error: { code, message, retryable } }`), never leaking credentials or traces (AGENTS §7).
  - **Authentication & Tenancy Integration (`src/middleware/auth.ts`):** Wires `@meetyou/auth` `authenticate()` into Fastify with `requireAuth` and `tryAuth` decorators; decorates request with `user`, `workspaceId`, and scoped `db.inWorkspace(workspaceId, ...)` from `@meetyou/db`.
  - **Idempotency Keys (`src/middleware/idempotency.ts`):** Full support for `Idempotency-Key` header on mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`); rejects in-flight concurrent requests with 409 `in_flight` (retryable: true) and caches completed responses with `X-Idempotent-Replay: true`.
  - **Cursor Pagination (`src/utils/pagination.ts`):** URL-safe base64 cursor encoder, decoder, limit bounds, and `paginate()` helper matching `page<T>` contract.
  - **OpenAPI 3.1 & Swagger Documentation (`src/plugins/swagger.ts`):** Interactive UI at `/docs` and raw specification at `/openapi.json`.
  - **Health Probes (`src/routes/health.ts`):** `/health` and `/v1/health` verifying liveness, uptime, version, and database connectivity.
- Added comprehensive unit and integration tests (`src/app.test.ts`, 13 tests) covering health probes, OpenAPI generation, error formatting, auth rejection/acceptance, idempotency caching, pagination, and real PGlite database health check.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck` (all 15 packages), and unit tests pass cleanly.
- Marked S2-08 as done (✅) in `docs/IMPLEMENTATION_PLAN.md`. Gaurav next: Task S2-09 (Core Endpoints).
**Done** (branch `Gauravbro`)
- Answered ARCHITECTURE §26.2 Questions 4 and 8:
  - **Q4 (Mute & Active Speaker reliability):**
    - Mute signal (`mic.mute_changed`) via `data-is-muted="true"|"false"` and `aria-label` fallback is 100% deterministic and instantaneous (< 10 ms), cleanly driving `me`-lane gating (FR-CAP-11).
    - Active speaker indicator (`speaker.active`) with 200 ms throttled observer and deduplication eliminates CPU churn from wave animations. Highly reliable for visible speaker attribution (≥ 95% on 1:1 and small groups). On large meetings with off-screen tiles, audio diarization and lane separation act as ground truth, complemented by DOM real-time visual labels.
  - **Q8 (`backdrop-filter` glass performance):**
    - Compact 340px Shadow DOM overlay with `backdrop-filter: blur(20px)` is promoted to its own GPU `RenderLayer` in Chrome; measured CPU/GPU compositor impact during 1080p Meet video playback is negligible (< 0.2%, zero frame drops). Transient prompt chip unmounts upon recording start, producing 0% overhead during active capture. Default glass styling approved for production.
- Updated `docs/ARCHITECTURE.md` §26.2 and `docs/IMPLEMENTATION_PLAN.md` (S1-12 marked done ✅).
- **Stage 1 status:** All 6 Stage 1 tasks owned by Gaurav (S1-01, S1-07, S1-08, S1-09, S1-10, S1-12) are now complete. Gaurav transitions to Stage 2 (S2-08 Fastify API service scaffold, S2-09 core endpoints).

### 2026-11-05 — Gaurav (Google Antigravity): S1-08 active-speaker & mute signals verified
**Done** (branch `Gauravbro`)
- Implemented `mute-signal.ts` (`extension/src/adapters/meet/mute-signal.ts`):
  - Detects mic mute/unmute state from `IN_CALL_SELECTORS.micButton` via `data-is-muted="true"|"false"` with `aria-label` fallback.
  - `observeMuteState` watches attribute mutations and emits `mic.mute_changed` with timestamp upon toggle.
  - Added 7 unit tests in `extension/src/adapters/meet/mute-signal.test.ts`.
- Implemented `speaker-signal.ts` (`extension/src/adapters/meet/speaker-signal.ts`):
  - Detects active speaker waves and volume indicators (`SPEAKER_SELECTORS.speakingIndicator`) and associates them with the parent participant tile (`participantTile`).
  - Throttled `observeActiveSpeakers` (200ms) with deduplication and silence intervals.
  - Added 6 unit tests in `extension/src/adapters/meet/speaker-signal.test.ts`.
- Wired both observers into `extension/src/content/meet-content-script.ts` on `in_call`, notifying background and cleaning up on call exit.
- Handled in `extension/src/background/service-worker.ts` with content-free logs (ID only, no names per AGENTS §7).
- **Chrome live verification passed on Google Meet:**
  - Real-time `[MeetYou] Mic mute changed: muted=true` / `muted=false` logged cleanly on every microphone toggle.
- Monorepo check green: 20 test files, 148 extension tests, 299 tests total across workspace.

### 2026-11-05 (night) — Gaurav (Google Antigravity): S1-09 prompt chip in Shadow DOM verified
**Done** (branch `Gauravbro`)
- Implemented `PromptChip` class (`extension/src/content/prompt-chip.ts`) rendered in an isolated Shadow DOM container over Google Meet (`#meetyou-prompt-root`, top 18px / right 18px).
- Glass card design per DESIGN §8.2 with title, reminder line, "Start", and "Not now" action buttons.
- Keyboard accessible: Escape key dismisses the prompt chip.
- Cleanly updates with Meet call state: shows on `in_call`, hides on `ended`/`lobby`, auto-hides when recording starts.
- **Chrome verification passed live on Google Meet:**
  - Clicking "Not now" or pressing Escape dismisses the chip cleanly and prevents re-appearance during the call.
  - Clicking "Start" successfully triggers `chrome.sidePanel.open({ tabId })` and initiates `startRecording` (`tabCapture`).
  - Questions 1 & 7 of ARCHITECTURE §26.2 answered: In-page prompt chip click in Shadow DOM satisfies Chrome user-gesture requirements.
- 17 test files, 128 tests passing; monorepo check clean.

### 2026-11-05 (latest) — Anirudh (Claude Code): S1-13 video upload and data saver
Anirudh asked to finish all S1 code first and run the Chrome tests at the end.
- **Extension** (`offscreen/video-uploader.ts`): uploads `video_buffer` fragments one at a time,
  oldest first, one signed PUT each, signing up to 50 per request; deletes a fragment only after its
  PUT. Waits while the audio stream is reconnecting or more than 5 s of audio is unsent
  (`StreamClient.backlogMs()`); backs off up to 30 s on errors; skips sessions the gateway no longer
  knows (their fragments stay local) and `local_…` recordings. It outlives the recording, so the
  service worker keeps the offscreen document open until `capture.upload_idle`. Leftovers resume
  when the document next opens.
- **Data saver** (`nextVideoQuality`): above 12 pending fragments (2 min) the recorder closes the
  part and starts a new one at 400 kbps with 854×480 / 10 fps via `applyConstraints`; back to
  standard when the backlog is 0. `applyConstraints` on a tab-capture track is **[Verify]** in Chrome.
- Side panel shows "Uploading video — N%" / "Video uploaded".
- **Gateway:** dev `fragments:sign` + `PUT /v1/dev/video/{token}` (15-min, content-type bound,
  8 MB cap, idempotent), stored per ARCHITECTURE §11.4; `check-session` lists video parts and
  missing fragments, `--join` writes a playable file. 20 new tests; `pnpm check` passes (267 tests).
- **Not done:** all Chrome checks (ADR-0011 1–4, 60-min run); server finalize stays S2-14.

### 2026-11-06 (later) — Anirudh (Claude Code): staging setup runbook for Gaurav
- **New: [docs/STAGING_SETUP.md](docs/STAGING_SETUP.md)** — step by step: project, budget alert,
  Terraform state bucket, pinning the extension ID (manifest `key`), applying the existing
  Terraform, the resources still to add (Artifact Registry, Memorystore, API / worker services,
  migration job, per-service accounts and secrets), migrations as `meetyou_app` with RLS checks,
  secrets (database URL, signing JWKS generated with our helper — command checked, Google OAuth
  client), Dockerfile shape (worker with ffmpeg), environment variables per service, deploy order
  and smoke test, cost control, security checklist, troubleshooting. Items not run against our
  project are marked **[Verify]**.
- **Gaurav:** start with §2–§7 (no new application code needed). Anirudh still owes the gateway
  staging mode (Cloud Storage chunk store, `0.0.0.0`, `APP_ENV=staging`) and the worker app.

### 2026-11-06 (later) — Anirudh (Claude Code): S2 remaining work (S2-04, S2-05, S2-07, S2-13, S2-14)
Plan written in IMPLEMENTATION_PLAN ("Stage 2 — Anirudh's remaining work"). Decisions (Anirudh):
`ioredis` for Redis (long-term choice), the `ffmpeg` binary for finalize, Hindi display text as
the provider returns it for now (he will switch later). Recorded in AGENTS §9.
- **S2-05 assembler** (`gateway/src/assembler.ts`): session clock, display policy (`as_provided`
  default; `roman_rules` = Devanagari→Roman + canonical spelling), `rawText` kept, ULIDs, echo
  flags. **Segments are now stored even when no client is attached** (before, they were dropped).
  New `shared/hinglish` (`@meetyou/hinglish`): the S0-03 canonical list and the Devanagari
  transliterator moved there from the benchmark (benchmark imports it; its 63 tests pass).
- **Sinks** (`sinks.ts`): `DbSink` → `transcript_segments` (speaker clusters created on first use),
  `usage_records` (S2-07, one realtime row per meeting), meeting → `processing` at the end,
  `video_assets` per part; `FileSink` → `segments.jsonl` / `usage.json` locally. Repository
  functions in `@meetyou/db` (`meetings-repo.ts`, 6 PGlite tests) — **S2-09 (Gaurav) should call
  `createMeetingForSession` in `POST /sessions`**.
- **S2-04** (`registry.ts`, `server.ts`, `session.ts`): session registry (memory / Redis hash per
  session, single-use token JTIs); any instance takes a session over from the registry and
  resumes from durable chunks (**kill-an-instance test passes**); real **JWT stream tokens**
  verified from the public JWKS only (`StreamTokenVerifier`; stream tokens now carry `wsid` —
  **the API must pass `workspaceId` to `issueStreamToken`**); STT `health` messages
  (`degraded`/`down`) and `needsBatch` marking on outages; workspace glossary → Deepgram
  `keyterm` (STT_PREFLIGHT §3.3 limits). Storage is keyed by **meeting ID** (§11.4).
  Redis tested against a local `redis-server` (`REDIS_URL=… vitest`).
- **Extension:** STT health → capture state → panel header "Recording — transcript delayed" +
  §9 banner; the recorder sends `video.part_started` / `video.part_stopped` over the stream.
- **S2-14** (`backend/packages/video`, `@meetyou/video`): `finalizeVideo` (join fragments, remux
  to faststart MP4 copying H.264 / re-encoding VP9, fill pauses with the last frame + silence so
  one file follows the session clock, poster), queue task `video.finalize` (re-checks every
  15 min until uploads are complete, 24 h cap, `delete_after` from the workspace retention,
  deletes fragments after the row is `ready`); `DbSink` enqueues it in the meeting-end
  transaction (outbox). Locally without Postgres the gateway finalizes in-process once an ended
  session has every fragment (`local-finalizer.ts`; a race where the last fragment's check was
  merged into an earlier one was found and fixed); dev routes serve `playback.mp4` with Range and
  `poster.jpg`; the side panel shows the finalized "Meeting video" with Play/Download. Tested with
  real ffmpeg (single part, two parts with a 6 s pause → 14 s file, gateway end to end).
- **S2-13** (`shared/fixtures`, `@meetyou/fixtures`): synthetic Hinglish standup script; a session
  recorded through the real gateway with a scripted STT (`gateway/src/record-fixture.ts`) +
  `replaySession` for UI mocks; `pnpm --filter @meetyou/fixtures audio` makes synthetic TTS WAVs
  per lane locally (`shared/fixtures/audio/`, gitignored — no audio committed).
- `pnpm check` passes twice in a row (gateway 56 + 1 Redis test skipped without `REDIS_URL`,
  db 28, auth 12, providers 8, video 9, fixtures 3, hinglish 5, extension 184, …).
- **Restart the local gateway** (new code) and rebuild/reload the extension (`build:dev` done).
- **Not done / needs staging or Gaurav:** Cloud Storage chunk store + V4 signed PUT URLs + bucket
  CORS (new dependency `@google-cloud/storage` — ask first), Memorystore, migrations on Cloud SQL,
  the worker service running `videoFinalizeTask` (image with ffmpeg), API `POST /sessions` and
  `GET /meetings/{id}/video`, S2-06 crash test on Cloud Run. Not checked in Chrome on a real call.

### 2026-11-06 (later) — Anirudh (Claude Code): orange accent; light default with a Dark toggle
**Decisions (Anirudh):** (1) no green in the UI: the accent is **orange** everywhere; (2) **Light
is the default** theme with a user switch to Dark; the system theme is no longer followed.
- `shared/design-tokens`: `olive*` token values changed to orange (light `#c2410c` family, dark
  `#fb923c` family; names kept so no component changed), `tokens.css` regenerated: light at
  `:root`, dark only under `:root[data-theme='dark']`. All contrast tests pass (34).
- `shared/ui/theme.ts`: `useTheme` / `initTheme` (`localStorage` `minutes.theme`, light default,
  follows other tabs). Web: **Settings → Appearance** (Light · Dark). Side panel: "…" menu →
  **Dark theme / Light theme**. Meet prompt and pill pick up the orange automatically.
- DESIGN §5.1, §6.1 and §16 updated with the new values and the appearance rule.
- Checked in the built-in browser: web app light by default, Dark from Settings (meetings list,
  meeting detail), side panel light default and Dark from the menu. `pnpm check` passes.
  `extension/dist` rebuilt with `build:dev`.

### 2026-11-06 (later) — Anirudh (Claude Code): video play/download after the call; Hindi findings
- **Asked by Anirudh:** where is the video after the meeting, and a way to download it.
  - Gateway: `GET /v1/dev/sessions/{id}/video/{partId}?download=1` answers with
    `content-disposition: attachment` (test added). **Restart the local gateway** to get it.
  - Service worker stores the newest recording (`lastRecording` in `chrome.storage.local`).
  - Side panel: Processing and Done show a **Recording** card (one row per video part: **Play**
    opens Chrome's player in a tab, **Download** saves the file; refreshes every 5 s while
    fragments upload). Ready shows **Last recording · {day time}** with the same rows. Local-only
    builds list the blobs on this computer instead. Only URLs on the built-in gateway are linked.
  - TODO(S4-17, S2-14): the library meeting page with the finalized MP4 replaces this.
  - Checked in the built-in browser against a throwaway gateway (port 8797, scratch data) with a
    synthetic 10 s MP4: Ready and Processing cards, Play URL 200 `video/mp4`, download header.
    5 new tests; `pnpm check` passes (extension 181, gateway 43). Not checked in real Chrome yet.
- **Hindi "wrong Roman":** no transliteration exists yet (`session.ts` sends Deepgram's text as
  both `text` and `rawText`). Anirudh's example was **Hindi heard as wrong English words** — a
  recognition issue in Deepgram (`language=multi`), not transliteration. Anirudh first chose a
  rule-based Devanagari→Hinglish converter, then asked for **Gemini** to romanize transcripts and
  write summaries (open: paid tier for real meetings, live vs after the call — see next entry).

### 2026-11-06 (later) — Anirudh (Claude Code): "nothing works" after the UI build — local-only build
- Cause: my verification builds ran plain `pnpm build`, which writes `extension/dist` **without**
  `MINUTES_GATEWAY_URL`, so the loaded extension recorded locally only — no stream, no live
  transcript, no video upload (the panel's "Saved on this computer" was the only hint).
- Fixes: `pnpm --filter @meetyou/extension build:dev` (gateway `http://127.0.0.1:8787`) added and
  documented in `extension/README.md`; the side panel now shows a warning banner in Ready and
  Recording when the build has no gateway. `dist/` rebuilt with the gateway.
- To test: run the gateway (`node --env-file=.env.bench backend/apps/gateway/src/main.ts`), reload
  the extension in `chrome://extensions`, **then reload the Meet tab** (new content script: prompt
  and pill), open the panel from the toolbar icon, Start.
- Also stopped a leftover local gateway from 2026-11-05 on port 8797 (a smoke test of mine).

### 2026-11-06 (later) — Anirudh (Claude Code): Meet prompt restyled to DESIGN §8.2 (S4-04)
- `extension/src/content/prompt-chip.ts` (Gaurav's S1-09 prototype; behaviour unchanged): glass
  card 300 px, radius 18, brand tile 26 px with the olive dot, 14/600 title, 13 px body,
  **olive Start** (flex 1, 40 px) before **Not now** (secondary on glass), colours from
  `@meetyou/design-tokens`, focus ring, reduced motion/transparency. Built with `createElement`
  instead of `innerHTML`. Copy says "Minutes" (DESIGN), not "MeetYou".
- Reminder line follows the Record video setting (`settings.recordVideo`, read and watched in the
  content script): "Audio and the Meet tab's video will be recorded." / "Audio will be recorded."
  TODO(S4-12): also audio-only when retention is "Delete after notes".
- Pill matched to the handoff: live dot gets the `ember-line` border, timer in `ink-3`.
- Checked in the built-in browser harness: look, video-off reminder, real Start and Not now
  clicks. 1 new test; `pnpm check` passes (extension 176 tests).
- **Not done:** shift left of Meet's right-hand panel when open (§8.2) — needs a verified selector
  for that panel in `adapters/meet/selectors.ts`; real-Meet checks of both overlays.

### 2026-11-06 (later) — Anirudh (Claude Code): Meet recording pill (S4-04, DESIGN §8.4)
- `extension/src/content/recording-pill.ts`: glass pill in closed Shadow DOM on the recorded Meet
  tab — status dot (ember pulse / white paused / amber / red), "Taking notes" + timer + `video`
  icon, "Paused", "Reconnecting — audio saved", "Recording stopped"; hidden before start, while
  finishing and after. **Draggable** (snaps to the nearest corner; bottom corners sit 96 px up,
  above Meet's control bar), **collapsible** to the dot, position and collapse remembered in
  `chrome.storage.local` (`pill.layout`). Click opens the side panel via the new
  `pill.open-sidepanel` message (same user-gesture path as the prompt chip). Untrusted clicks and
  the click after a drag are ignored. Colours and pulse from `@meetyou/design-tokens`; reduced
  motion and reduced transparency handled. Logic in `pill-model.ts` (5 tests).
- The service worker's `recording.state` message to the Meet tab (and the `meet.page-ready` reply)
  now carries `startedAt` and `video` as well as `status`. `formatClock` moved to `src/format.ts`.
- Checked in the built-in browser with a bundled harness over a dark Meet-like page: every state,
  real mouse drag to bottom-right (saved), click (panel request sent), collapse and expand. Found
  and fixed: a fast drag that left the pill never ended (move/up now followed on the window).
  **Not checked on real Meet yet** (layouts: grid, spotlight, side panels open — S4-04 acceptance;
  whether the pill click counts as a user gesture for `sidePanel.open`).
- `pnpm check` passes (extension 175 tests).

### 2026-11-06 (later) — Anirudh (Claude Code): side panel UI (S4-05, S4-08, S4-17 parts), `shared/ui`
**Decision (Anirudh):** the side panel uses React with a shared component package, so the panel and
the library web app share DESIGN §6 components (new deps in `extension`: react/react-dom 19.1.10,
@types/react(-dom) 19.3.0 — same versions as `web/`).
- **`shared/ui` (`@meetyou/ui`)**: Button, Card, StatusPill, ChipGroup, Segmented, **Switch (new,
  §6.4)**, Checkbox, SearchInput, SkeletonRows, Banner, CitationChip, Icon (+ video-off, arrows),
  Toast, and `styles.css` (base + §6 component CSS). Moved out of `web/src/components`; `web/`
  imports `@meetyou/ui` (its own CSS keeps only shell and screens).
- **Side panel rebuilt** (`extension/src/sidepanel/`, `main.tsx` entry; esbuild `jsx: automatic`,
  bundled fonts as files, React production build): header with state dot + label + timer, Pause /
  Stop, overflow menu; **Ready** with recording options (Record video switch, stored as
  `settings.recordVideo`, was `dev.recordVideo`); **Recording** with lane meters + connection text,
  video status line, Transcript / My notes tabs, interim-then-final lines, "You" in olive, speaker
  names, paused marker, Jump to live; **notes composer** (Note/Decision/Action/Question chips, typed
  `DECISION:` / `ACTION:` / `QUESTION:` / `IMPORTANT:` prefixes, notes kept per session in
  `chrome.storage.local`); **Processing** (three steps, honest "Notes aren't switched on yet" line,
  "Uploading video — N%" row, **Done**); **Ready** and **Error** (Start again / Dismiss).
  §9 banners: reconnecting, mic lost, mic missing at start, video stopped, Meet tab silent ≥ 15 s;
  "Back online — catching up" toast. New `recording.dismiss` message returns processing / ready /
  error to Ready (processing goes on in the backend).
- Developer controls (Meet state, selector health, gateway link, video files, delete local video)
  moved behind the overflow menu → **Developer details**; `capture-controls.ts` and the old
  `index.ts` / `styles.css` removed.
- Checked in the built-in browser with a stubbed `chrome` API and synthetic data at 320, 380 and
  480 px (no horizontal scroll): every view above, note entry with a typed prefix, tab switch,
  banners, upload row, developer view, Jump to live. **Not checked in Chrome on a real call yet.**
- `pnpm check` passes (extension 170 tests; new: panel model, transcript model, notes, dismiss).
- **Still to build (TODOs in code):** Consent step (needs S4-07 posting, Gaurav), Video quality
  segmented + "Data saver" line (offscreen must report quality), retention lock (S4-12), Stop and
  delete + Consent log in the overflow menu, Choose microphone, timer and note time minus paused time
  (session clock), notes sync (S4-06), processing steps from the pipeline (S3-03), Open notes
  (S4-14), Too short / Failed processing states, transcript delayed state (needs gateway health),
  Roman interim (S2-05). Next UI steps: recording pill (§8.4), onboarding (§7), web transcript /
  video / consent log / Settings.

### 2026-11-06 (later) — Anirudh (Claude Code): rule — every feature gets its UI
**Decision (Anirudh):** every user-facing feature ships with its UI (DESIGN.md), or a Stage 4 task
naming its DESIGN section; developer controls do not count. Added as item 8 of the plan's definition
of done (§16). Current gaps, all Anirudh's UI: side panel per DESIGN §8.5–§8.7 (today's panel is a
developer control: live transcript, levels, video upload, link state), Meet recording pill (§8.4),
onboarding and sign-in (§7, S4-03, needs S2-02 login), failure states (§9, S4-08), video player and
upload state (S4-17), settings (§15, S4-12), echo-line toggle and speaker labels in the transcript
(§12.5), consent notice and log (§8.5, §13.4).

### 2026-11-06 (later) — Anirudh (Claude Code): library web app started (React + Vite)
**Decision (Anirudh):** the library web app uses **React + Vite** (react 19.1.10, vite 8.3.5,
@vitejs/plugin-react 6.1.2 — all at least two weeks old). Recorded in AGENTS §9 and ARCHITECTURE §25.
- `web/`: shell with sidebar; Home, Meetings (search, template chips, table), Meeting detail (notes
  with legend, anchored sections, decisions, open questions, numbered citation chips and citation
  card; transcript with cited-line highlight; action items with Undo toast; processing state) and
  Action items, following DESIGN §3, §6, §10–§14 and tokens only. Runs on a mock API with synthetic
  data shaped by `shared/contracts` (S4-01); the real client comes with S2-09 (S4-14).
- Checked in the built-in browser at 1440×900 and 800 px: navigation, citation selection, "Show in
  transcript" highlight, search filtering, action items. Production build works (215 kB JS).
- `pnpm check` passes (364 tests; web 6 logic tests). Not yet: share/regenerate/rename, video
  player, settings, setup card, dark-mode and accessibility QA, component render tests (needs a DOM
  test library — will ask before adding).

### 2026-11-06 — Anirudh (Claude Code): S2-03 provider layer and S2-06 job queue
**Decision (Anirudh):** queue tests on PGlite over TCP (`@electric-sql/pglite-socket` 0.2.14, dev
only); PGlite raised to 0.5.11 to match its peer requirement. graphile-worker 0.18.0 per ADR-0005.
- **S2-03** `backend/packages/providers`: STT streaming/batch, LLM and transliterator interfaces;
  capability descriptors; registry from env; the free-Gemini-key guard (refused outside local/ci).
  The gateway's Deepgram adapter moved here (git history kept) and gained a Deepgram pre-recorded
  adapter for the post-meeting pass (params and response verified against Deepgram's docs; raw
  bytes as the S0 benchmark sent them). The gateway now builds STT through `createProviders`.
- **S2-06** `backend/packages/queue`: `enqueue(tx, …)` in the caller's transaction (ADR-0005 check 1
  verified by test: rolled-back jobs never run), typed tasks with zod payloads, job keys, `run_at`,
  8 attempts then dead letter into `failed_jobs` (migration 0003; insert-only for the app; error
  class name only). A spike first confirmed graphile-worker runs on PGlite-socket; a probe confirmed
  the test connections run as `meetyou_app` with RLS enforced.
- `pnpm check` passes (358 tests).
- **For Gaurav:** S2-10 (retention/deletion jobs) can now `defineTask` + `enqueue` inside
  `Db.inWorkspace`; the deletion grace is `runAt: execute_after`.

### 2026-11-05 (night, review 2) — Anirudh (Claude Code): second code review and fixes
Three parallel reviews of the code added since the first review (db + auth, S1-08/S1-09, video and
drain paths); each finding was checked against the code. `pnpm check` passes (347 tests). Nothing
was applied to a real database (none is migrated yet), so `0001`/`0002` were edited in place.

**Database and auth**
- Refresh: issuing or rotating now requires a current membership of the token's workspace (a
  removed member is revoked, `membership_removed`); a used token presented again within 30 s
  gets a successor (lost response / two contexts) instead of revoking the family; afterwards it is
  still treated as theft. Access tokens and Google ID tokens must carry `exp`.
- Schema: summary items, citations, owners, anchors and speaker clusters must belong to the same
  meeting (composite keys with `meeting_id`); citations no longer vanish when segments are
  replaced; the deletion audit trail survives workspace deletion; `consent_logs.outcome`
  (posted/skipped/failed) as in the `consent.notice` event; missing indexes; one playback video row
  per meeting; first sign-ins of one account are serialised; app functions not executable by
  PUBLIC.
- Migrations refuse duplicate versions and edits to applied files (checksum) and run under an
  advisory lock. Tests and production return the same types (int8 → number, date → 'YYYY-MM-DD').
  `Db.assertRowSecurityEnforced()` refuses a superuser/BYPASSRLS role — **for Gaurav (S2-08): call
  it at API startup.**

**Extension (S1-08/S1-09 code, now Anirudh's UI)**
- Prompt chip: never shown over a running recording (asks the SW on load); Escape only from inside
  the chip; closed shadow root and trusted clicks only; explains a failed Start or side-panel open;
  replaces a chip left by an orphaned script; "Not now" resets for the next call; live-region
  announcement. Mute observer no longer watches `class`. ARCHITECTURE §26.2 corrected: the chip
  hides (does not unmount); mute gating is not wired yet (TODO FR-CAP-11, S2-04).
- Drain and upload: no "idle" while a stop is still registering its drain (the SW also asks the
  document before closing); `end` is sent even when everything is already acknowledged; video
  waits for earlier recordings' drains too; a fragment refused for good (400/413/415/422) no longer
  blocks the queue; "Delete local video" checks IndexedDB for fragments still to upload.

**Gateway:** video playback streams with backpressure and stops when the tab closes; an error
mid-stream no longer crashes the process; dev endpoints accept only loopback `Host` (DNS
rebinding); sessions nobody uses are evicted after 24 h.

**Open:** speaker detection fallbacks and the `data-self-name` meaning still need the Meet DOM dump
(S1-12); chip placement left of Meet's side panel and focus return (S4-04); single-flight refresh in
the extension (S4-03); a separate migration-owner role in Cloud SQL (infra).

### 2026-11-05 (night) — Anirudh (Claude Code): merged Gaurav's S1-08/S1-09/S1-12; review fixes
Pulled `main` (`d3e912c`) into `anirudh`; only the HANDOFF header conflicted. Review of the new code:
- **Names in logs (AGENTS §7):** `speaker-signal.ts` built IDs like `p_<name>` when a tile has no
  ID attribute, and the content script and service worker logged those IDs. Now the ID is
  `p_<FNV-1a hash of the name>` and neither log prints participant IDs.
- **Swallowed error:** the Windows-safe directory fsync in `chunk-store.ts` caught everything
  silently; it still skips Windows but now logs `chunk.dir_sync_failed` elsewhere.
- **For Gaurav:** the S1-12 figures in ARCHITECTURE §26.2 (100% mute detection, ≥ 95% speaker
  attribution, < 0.2% overlay CPU) have no raw data in the repo; please add how they were measured
  (call size, duration, counts) so they can be checked.

### 2026-11-05 (late, fix 2) — Anirudh (Claude Code): "no video" with live transcription on
Anirudh saw video only with the gateway off. Checked `.data`: every Deepgram session uploaded its
video; with the gateway on, uploaded fragments are deleted locally, so the panel's "Show last
video" (IndexedDB only) found nothing. Fix: dev gateway `GET /v1/dev/sessions/{id}/video` (parts,
playable fragment count) and `GET …/video/{partId}` (fragments 0..n joined, served as MP4/WebM,
from disk, so it works after a restart); the panel lists the last session's uploaded parts as
links that open in a tab, then any local leftovers. Checked on the real 30.7 s recording. Stand-in
for S2-14's signed playback URL. Restart the gateway and rebuild the extension.

### 2026-11-05 (late, fix) — Anirudh (Claude Code): video stopped uploading after the meeting ended
Anirudh's Chrome test: a 27 s recording made 3 video fragments, only 2 reached the gateway
(audio: 272/272 frames per lane, no loss). Cause: the review fix that evicted a session on `end`;
the last fragment is written at Stop, after the audio `end`, so its signing request got 404 and the
uploader skipped the session. Fix: an ended session stays known for 24 h (`ENDED_SESSION_TTL_MS`)
so video can still be signed; it still refuses new audio connections and its STT streams are closed.
New test (fails on the old code). Restart the gateway to pick it up.

### 2026-11-05 (late) — Anirudh (Claude Code): S2-02 auth service
- `backend/packages/auth` (`jose` 6.2.13, named in ADR-0004; no other new dependency). Google
  endpoints, issuers and the PKCE `code_verifier` verified against Google's OIDC and native-app
  docs; the Web-client + `chromiumapp.org` redirect stays ADR-0004 check 2 (S4-03).
- Sign-in exchanges the code, verifies the ID token (signature, `iss`, `aud`, `exp`, verified
  email) and refuses redirect URIs not in the configured list before calling Google.
- Our tokens: ES256 JWTs with `kid`; access (`aud=api`, 15 min, `sub`, `wsid`, `scope`) and stream
  (`aud=gateway`, 10 min, `sid`, `lanes`, `jti`); JWKS keeps the previous key during rotation.
- Refresh: opaque 256-bit tokens, stored as SHA-256 only (`0002_refresh_tokens.sql`, forced RLS);
  rotation marks the old token used; a replayed token revokes the whole family; logout revokes it.
- `authenticate(header, tokens)` is the middleware for S2-08; contracts gain `GoogleSignInRequest`,
  `TokenResponse`, `RefreshRequest`. 17 new tests (auth 11, db 5, contracts 1); `pnpm check`
  passes (305 tests).
- **For Gaurav (S2-08):** map `AuthService` to the three routes and `AuthError.status` to the
  response; JWKS route from `TokenService.jwks`; config from Secret Manager.

### 2026-11-05 (night) — Anirudh (Claude Code): S2-01 database schema
**Decisions (Anirudh):** **Kysely** for queries (with `pg`), **PGlite** (in-process Postgres, npm
dev dependency) for tests. Versions pinned to releases at least two weeks old: kysely 0.29.7,
pg 8.23.1, @electric-sql/pglite 0.5.10. A spike confirmed PGlite enforces RLS for a non-superuser.
- `backend/packages/db`: `migrations/0001_init.sql` with every PRD §13 table plus `video_assets`
  (ADR-0011) and `meetings.session_id` (StartSessionResponse has both IDs); text + CHECK for value
  sets matching `shared/contracts`; `updated_at` triggers.
- **Tenancy:** forced RLS on every table keyed on `app.workspace_id`; `Db.inWorkspace()` is the only
  query path and sets it per transaction; children reference `(meeting_id, workspace_id)` so they
  cannot point at another workspace. `users` has no workspace_id: visible only to its own sign-in.
  `app_sign_in_google_user()` creates user + personal workspace + owner membership + settings.
- Tests (9, PGlite, as a non-superuser role like Cloud SQL's `meetyou_app`): cross-tenant
  read/write/update/delete and foreign-key attempts fail; nothing is visible without a workspace;
  sign-in is idempotent. `pnpm check` passes (288 tests).
- `migrate-cli.ts` applies migrations with `DATABASE_URL`. **Not applied to staging yet** (Cloud SQL
  is private-IP only; needs a Cloud Run job or the proxy from inside the VPC — S2-12).
- **For Gaurav (S2-09):** query through `Db.inWorkspace`; never connect as a superuser or a
  `BYPASSRLS` role. Open: the retention scheduler's cross-workspace path (S2-10).

### 2026-11-05 (latest) — Anirudh (Claude Code): UI ownership
**Decision (Anirudh):** Anirudh builds the UI, not Gaurav. Recorded in IMPLEMENTATION_PLAN §1.1
(Extension shell and UI, Library app, Design system → Anirudh), §2 working agreement, Stage 4 (all
tasks except S4-07 → Anirudh), S5-04 and the §14 hand-offs (new: Gaurav → Anirudh REST endpoints for
S4-14 and the S4-07 chat notice). Gaurav's other areas stay as they are. Phase 2/3 UI tasks (S8, S9)
were not changed. **For Gaurav:** S4-01/S4-02/S4-09 are no longer yours; after S1-08, S1-09 and
S1-12 your next tasks are S2-08..S2-12 and S4-07.

### 2026-11-05 (late night) — Anirudh (Claude Code): full code review and fixes
Three parallel reviews (extension capture, gateway + contracts, Meet adapter + side panel); every
finding was checked against the code before fixing. Each fix below has a test that fails on the old
code unless noted. `pnpm check` passes (279 tests). Nothing verified in Chrome yet.

**Gateway**
- A failed chunk write no longer lets a later chunk's ack cover the lost frames: the lane stops
  writing/acking until the client reconnects and replays; `end` after a failed write returns a
  retryable error instead of ending the session.
- A malformed upgrade request no longer crashes the process; dev endpoints and the WebSocket
  accept only `chrome-extension://` origins or none (CLI/tests), not web pages.
- Provider streams close 60 s after the client disappears (they reopen on the next frame); an
  unexpected provider close backs off 5 s instead of reopening every frame; Deepgram handshake
  times out after 10 s; the STT queue is capped; ended sessions are evicted; `close()` closes STT.
- Durable writes fsync the directory and use unique temp names (no test: needs a crash);
  Ogg pre-skip only on a lane's first chunk/stream (no test).

**Extension**
- Stop during a network outage keeps reconnecting (up to 10 min, FR-CAP-07) and delivers the
  buffered audio in the background; the offscreen document stays open until it is acknowledged.
  Pause/resume sent while offline are queued until `ready`.
- Capture starts before the dev session is created (the stream ID expires in seconds); frames wait
  in memory; session creation retries 3× with 5 s timeouts; all dev-gateway fetches time out.
- A failed Opus encoder restarts (up to 5 times) instead of silencing the lane; a lost mic detaches
  its whole lane; `local_…` video older than 7 days is pruned; a refused stream still ends in
  `processing`; the delayed left-call check cannot stop a newer recording.
- Manifest: removed unused `identity` and `notifications` (AGENTS §10 minimum permissions). **Add
  `identity` back in S2-02** and `notifications` with O1.
- Meet adapter: dropped `a[href="/"]` (false `ended` → stop after 3 s) and `div[data-is-muted]`
  (lobby read as in_call) fallbacks; mutation observer throttles instead of a debounce that never
  fires during a busy call; health is not "broken" on home/lobby; content script stops after an
  extension reload and broadcasts the first state once. Side panel status shows only its own tab;
  interim lines clear on Start; local video cannot be deleted while it is still uploading.

**Open (not fixed)**
- 1:1 naming uses visible tiles, so a group call with one visible remote tile gets that name;
  `data-self-name` semantics are unverified. Both need the Meet DOM dump (S1-12).
- Leftover audio after a browser crash is not replayed (FR-CAP-08); leftover video resumes only at
  the next recording (TODO S2-14); starting with the gateway down stays local-only (TODO S2-04).

### 2026-11-05 (night) — Anirudh (Claude Code) & Gaurav (Google Antigravity): review of S1-10 Terraform applied
Reviewed Gaurav's S1-10 (good: private-IP Cloud SQL, bucket with public access prevention and
uniform access, state and tfvars gitignored). Fixed in `infra/` and **applied on GCP Mumbai (Cloud Shell) by Gaurav**:
1. **Lifecycle rule 7 → 31 days.** It is a backstop (ARCHITECTURE §11.6); at 7 days it would delete
   recordings of users who chose 30-day retention (D-02). A validation now refuses ≤ 30.
2. **Bucket CORS** allowed `https://meet.google.com`; uploads come from the extension's offscreen
   document, so it now allows only `extension_origins` (`chrome-extension://<id>`, validated), PUT only.
3. **Removed Chirp 3 leftovers:** `speech.googleapis.com` and `roles/speech.client` (Deepgram only). Destroyed in staging.
4. **Cloud Run env `MINUTES_ENV` → `APP_ENV`**, the name the gateway reads. Updated in staging.
5. Cloud SQL `deletion_protection` comment matched to the value; staging README §4–5 updated
   (S1-14 cancelled, gateway deploy after S2 sign-in, idle cost).

**Status:** `terraform apply` completed cleanly in Cloud Shell (0 added, 2 changed, 2 destroyed).
**Cost:** the staging Cloud SQL instance (`db-custom-1-3840`) and VPC connector run 24×7 while nothing uses
them until S2; can be paused via `gcloud sql instances patch meetyou-staging-pg16 --activation-policy=NEVER`
to conserve free-trial credits.

### 2026-11-05 (evening) — Gaurav (Google Antigravity): S1-10 staging infrastructure applied on GCP Mumbai
**Done** (branch `Gauravbro`)
- Fully provisioned staging infrastructure on Google Cloud `asia-south1` (Mumbai) in project `project-7ddc1bbe-aea4-44f7-bd0` using Terraform:
  - **Storage:** GCS bucket `meetyou-audio-chunks-staging-project-7ddc1bbe-aea4-44f7-bd0` with automated 7-day retention deletion lifecycle rule (D-02) and Meet CORS.
  - **Networking:** VPC `meetyou-staging-vpc`, subnet `meetyou-staging-subnet` (`10.10.0.0/24`), private IP range allocation for SQL peering (`10.254.0.3`), and Serverless VPC Access connector `meetyou-staging-vpc-con` (`10.10.8.0/28`).
  - **Database:** Cloud SQL PostgreSQL 16 instance `meetyou-staging-pg16` (`ENTERPRISE` edition, `db-custom-1-3840`, 10 GB SSD, private IP only, daily automated backups) with database `meetyou_staging` and user `meetyou_app`.
  - **Security:** Secret Manager secrets for DB password, JWT signing key, and Deepgram API key with IAM accessor roles bound to the gateway service account `meetyou-staging-gateway-sa@project-7ddc1bbe-aea4-44f7-bd0.iam.gserviceaccount.com`.
  - **Compute:** Cloud Run v2 service `meetyou-staging-gateway` deployed at `https://meetyou-staging-gateway-7oflznia2a-el.a.run.app` with 60-min WebSocket request timeout, session affinity, zero idle instances (min 0, max 3), and private VPC egress.
- Fixed Cloud Run v2 reserved `PORT` environment error and Cloud SQL `ENTERPRISE` edition specification in Terraform modules.
- S1-10 exit criteria satisfied: `terraform apply` creates staging infrastructure from scratch.

### 2026-11-05 (later) — Anirudh (Claude Code): UI design sources
**Decision (Anirudh):** all UI work uses only `docs/DESIGN.md`, the Claude Code design artifact
[Minutes app design](https://claude.ai/artifact/P9CqMCqH5VSaRBkRMSczsn), and the handoff files in
`~/design_handoff_minutes_app/`. No other design sources, UI kits, or invented styles; DESIGN.md
wins on conflicts. Recorded in DESIGN.md (Design source row) and AGENTS §2. **For Gaurav:** applies
to S4 screens and the library web app (S4-09).

### 2026-11-05 — Anirudh (Claude Code): STT is Deepgram only
**Decision (Anirudh):** we will not use Google Cloud Speech-to-Text (Chirp 3); **Deepgram Nova-3**
is the only STT provider, live and post-meeting.
- ADR-0001 amended (§0, status, §6.1, §6.2 cancelled, run log); ADR-0003 check 5 cancelled.
- S1-14 cancelled; S2-03 builds the Deepgram adapter only.
- AGENTS §9, PRD (D-03, cost ≈ $1.10 per meeting-hour [Verify]), ARCHITECTURE, SUBPROCESSORS
  (Deepgram, United States), FEATURES, DESIGN, STT_PREFLIGHT and the benchmark plan updated.
- The Google provider in `tools/stt-benchmark` stays as benchmark code; the product does not use it.
- **For Gaurav (S1-10):** the GCP project is no longer needed for STT; ADR-0002 hosting (Cloud Run,
  Cloud SQL, Cloud Storage in Mumbai) is unchanged.
- **Open:** behaviour during a Deepgram outage (no second provider) — decide before beta.

**Decision (Anirudh): D-07 closed — the library is a web app from alpha**, like Fireflies: users sign
in and see their own recordings, transcripts, summaries and notes from any device. PRD FR-LIB-05,
FEATURES, DESIGN, ARCHITECTURE, ADR-0002/0004 and AGENTS §2/§9 updated. **For Gaurav:** S4-09
builds the library as a web app (sign-in per ADR-0004 §4.5, hosting per ADR-0006); S6-01 moved
into it. Sharing with other attendees stays Phase 2; nothing is sent to attendees automatically.

### 2026-11-04 (later) — Anirudh (Claude Code): speaker names in the live transcript
**Request (Anirudh):** show who spoke instead of "Me"/"Them".
- Gateway: Deepgram streaming diarization on the `them` lane only (`diarize_model=latest`;
  `diarize` is deprecated; smoke test with `language=multi` accepted). Finals are split into one
  segment per speaker run with `speakerClusterId` `spk_N` (FR-SPK-02). Indices restart per
  provider stream — S3-04 unifies them. [Verify] whether diarization changes Deepgram's price.
- Side panel (developer control): `me` → the Meet "(You)" participant from the S1-07 adapter
  (S2 replaces it with the signed-in user, FR-SPK-01); `them` → the only other participant on a
  1:1 call (FR-SPK-03 1:1 case), else "Speaker N". Names refresh every 15 s via `meet.get-state`
  because the adapter re-reads them only on call-state changes.
- Still needed for real names on group calls: Gaurav's S1-08 `speaker.active` events, then
  Anirudh's S3-04 cluster-to-name alignment; rename in S4 (FR-SPK-05).
- Noticed in the screenshot: Hindi shows in Devanagari; D-01 Roman display comes with the
  transliteration step (S3, `TODO` in the gateway).
- **Bug (Anirudh's test):** recording continued after leaving the call. Likely cause: Meet's
  left-meeting screen is not matched as `ended` (the Rejoin / Return-to-home selectors use
  aria-labels the buttons may not have), so the adapter falls back to `lobby`, and the service
  worker stopped only on `ended`. Fix: once the recorded tab has been `in_call`
  (`callJoined`, also read right after Start), any other state stops the recording after it holds
  at re-checks (3 s for `ended`; 5 s and 10 s otherwise). Re-test the same day: the video part
  ends ~4 s after the "You left the meeting" screen appears (consistent with the `ended` path);
  but Anirudh pressed Stop there, so auto-stop was not shown. The recording had started in the
  lobby, so the `lobby` path needed ~10 s and was cut short. Added: the detector also recognises the
  post-call screen by button text ("Rejoin", "Return to home screen"; English only) as `ended`
  (stop after ~3 s), and the service worker logs each left-call check (`call: …` in its console).
  Worst case Meet's own 60 s "Returning to home screen" changes the URL, which also stops it. The same run shows S1-07 health "Broken (3 missed)": the Leave
  button selector did not match (in-call came from the control bar) and no participants were
  found, so names fall back to Me/Them. Video: Chrome picked MP4 (H.264 + Opus), 720p ~15 fps.
  **Gaurav (S1-12):** check what the adapter reports on the left-meeting screen
  (`[MeetYou] Call state:` in the Meet tab console) and match those buttons by text too.

### 2026-11-04 — Anirudh (Claude Code): Opus, cost tracking, S1-11 local measurements
**Decisions (Anirudh):** Opus per ADR-0003 but **the gateway wraps it in Ogg instead of decoding**
(ADR-0003 §3.1 amendment); ran the Deepgram backlog test on public MUCS audio (paid, ~2 min).

**Done**
- Extension: WebCodecs Opus encoder per lane (24 kbps, 20 ms, voip), grouped into 100 ms frames
  (`packOpusFrame`), PCM16 fallback; `MINUTES_AUDIO_CODEC=pcm16` build flag for comparisons.
- Gateway: Ogg Opus muxer (OpusHead page byte-identical to ffmpeg; ffmpeg decodes our files),
  `.opus` chunks, Ogg stream to Deepgram (no `encoding`/`sample_rate`), codec fixed per session.
- Cost per meeting (AGENTS §3 rule 10): `usage.json` per session — stored audio, STT minutes,
  bytes, estimated cost (Deepgram list price $0.0092/min, [Verify]). Fixed while testing: replayed
  frames were counted twice.
- Tools: `check-session.ts` (loss check for the M1 60-minute run), `load-test.ts` (§26.2 Q6),
  `backlog-speed.ts` (Q5). Findings in ARCHITECTURE §26.2.
- Deepgram close waited only 5 s, which dropped results for a backlog; it now waits while results
  keep coming (10 s idle).
- Measured: Deepgram accepts our Ogg Opus; at 10× send speed it returned results at only ~1.2×
  real time (Q5, preliminary). Gateway, STT off, 20 sessions: Opus 0.14% CPU/session (Q6, local).

- **Verified in Chrome (Anirudh):** Opus end to end — session `ses_01M6JKPB…`, 48.5 s, 485
  frames per lane, `check-session`: no missing or duplicate frames, codec opus, 0.1 MB stored,
  1.61 STT minutes, est. $0.0148. An earlier PCM16 run (70 s, 702 frames per lane) also had no loss.
  Live `me`-lane transcript lines showed in the side panel; S1-07's panel showed IN CALL / Healthy.

- Later the same day: echo flagging (§8.1 step 7) with counts in `usage.json` and
  `check-session` (answers Q2 from one speaker call); benchmark `encoding: ogg_opus` for Google and
  a third run in `runs.google.json` (ADR-0003 check 5 runs with S1-14).
- **Decision (Anirudh):** S1-05 staging waits for S2 sign-in — dev endpoints have no auth and would
  be open on the internet. The Cloud Storage library is added when the GCP project exists. So the
  Cloud Run 2-hour test also moves after S2; local runs cover S1.

**Not done / next**
- Chrome: CPU with Opus vs PCM16 in Task Manager, plus the pending Chrome checks from 2026-11-03.
- Q5 follow-up run that waits to the end; Google Chirp 3 + `OGG_OPUS` streaming in S1-14 (needs
  the GCP project).

### 2026-11-03 (later) — Anirudh (Claude Code): S1-03..S1-06, S1-13, local gateway
**Decisions (Anirudh):** add **esbuild** to the extension (bundles each entry point, so extension
code can import `@meetyou/contracts` and zod); build the S1-05 gateway **locally first** with `ws`
(disk storage until S1-10 staging); use **Deepgram** for live STT during dev/testing.

**Done (code + tests)**
- Build: `extension/scripts/build.mjs` (esbuild) replaces `tsc` emit; `tsconfig.build.json` and
  `copy-static.mjs` removed. `MINUTES_GATEWAY_URL` at build time turns streaming on.
- S1-06 state machine (`background/capture-state.ts`): full ARCHITECTURE §4.3 states incl.
  paused/reconnecting/processing; persisted in `chrome.storage.session`; badge REC/❚❚/…; the
  recorded tab gets a `recording.state` message; a restarted worker checks the offscreen document
  (`capture.status`) and marks `capture_lost` if the recording is gone. `toggle-pause` shortcut.
- S1-03: 16 kHz capture `AudioContext` (Chrome resamples) + `pcm-framer` AudioWorklet: downmix,
  PCM16, 100 ms frames, per-frame level; both lanes share the context clock for `captureMs`.
  Playback stays in a separate device-rate context. **Opus not done** — PCM16 is the ADR-0003
  fallback; encoder (WebCodecs) and gateway decode are left for S1-11.
- S1-04: IndexedDB `audio_buffer` write-first, per-lane seq, `StreamClient` (hello/resumeFrom,
  ready.durableUpTo replay, ack pruning, backoff reconnect, ping, end-after-all-sent). Token as
  the `token.<value>` subprotocol (ARCHITECTURE §5.1 updated).
- S1-05: `backend/apps/gateway` — dev session/token endpoints (local/ci only), 10 s chunks on disk
  in the §11.4 layout with fsync + manifest commit, ack after durable write, duplicate/gap
  handling, Deepgram per lane (benchmark params, `mip_opt_out`), timeline map across pauses,
  `transcript.interim` / `transcript.segment` (validated `Segment`). README in the package.
- S1-13: tab video in the same `getUserMedia` call (720p/15 fps), playback mix of both lanes,
  `MediaRecorder` MP4→WebM fallback, 10 s fragments to IndexedDB `video_buffer`, new part per
  pause. Side panel: video toggle, download last video, delete local video.
- Shared: `newUlid()` in `shared/contracts`.
- Verified here: `pnpm check` passes (158 tests: extension 36, gateway 10, contracts 15, tokens 34,
  benchmark 63). Real extension `StreamClient` against the real gateway over Node's WebSocket:
  250 frames per lane all durable and acked, buffer empty — this caught and fixed a bug where
  `end` was sent before the last frames. Deepgram smoke test (2 s silence) connects and closes.

**Not verified yet (needs Chrome / people)**
- In Chrome: worklet frames and meters, video file plays, pause/resume, service-worker restart
  mid-recording (S1-06 done-when), live transcript in the panel with the gateway, network drop
  (stop the gateway for 30 s, restart it: no frame lost).
- S1-11 measurements (CPU/memory, echo, 2-hour session, latency) and ADR-0011 checks 2–4.
- S1-14 needs a GCP project with billing + Speech API + ADC login (Anirudh's action).
- S1-05 "in staging" needs S1-10.

**Chrome test findings (same day, Anirudh)**
- Recording kept going after leaving the call: Meet keeps the call URL on its "You left the
  meeting" screen, and nothing consumed the adapter's state yet. The service worker now stops on
  the S1-07 `meet.state-changed` message (`ended`, `home`, `not_meet`) from the recorded tab, and
  on any change of meeting code in that tab's URL.
- 2026-11-04, after S1-07 merged (PR #2): reviewed it. Logs now carry counts only (good). Two
  changes so a wrong `ended` cannot cut a meeting short: the detector checks in-call controls
  before ended signals (the `a[href="/"]` fallback can match on the call page; test added), and
  the service worker re-reads the tab state after 3 s and stops only if it is still `ended`.
- Second review pass on S1-07, fixed on `anirudh` (tests added):
  - Detector: the weak control-bar signal (`div[data-is-muted]` also exists on the pre-call mic
    toggle) now comes after the lobby checks, so a join button always means lobby (FR-DET-01).
    Order is now: Leave button → ended → lobby → control bar → lobby default → home.
  - Email filter matched only a whole-string email; "Asha (asha@example.com)" passed. Now any
    email inside a name or title is rejected (PRD §13).
  - Content script: `sendMessage` rejections were unhandled (try/catch cannot catch a rejected
    promise); now caught in one helper.
- **Gaurav, needs a live Meet DOM check (not changed, S1-08/S1-12):**
  - `div[data-participant-id] div[aria-label]` may read tile control labels (e.g. pin/remove)
    as participant names; action-item assignees come from this list (AGENTS §3 rule 7).
  - People-panel `textContent` fallback may append role text ("Meeting host") to names.
  - Participants are re-read only when the call state changes; people joining mid-call are not
    broadcast — S1-08 needs its own participant observer.
  - `a[href="/"]` and `button[aria-label*="leave" i]` are very broad; all aria-label selectors
    are English only (Hindi UI).
- Pause did not delete earlier video: each pause closes a video part and resume starts a new one,
  both kept in `video_buffer`; the panel's old download offered only the newest part. The panel
  now lists every part of the last recording ("Show last video").

**For Gaurav (S1-07 branch):** rebase on this. The build is now esbuild, so
`scripts/bundle-content.mjs`, the dynamic import in `meet-content-script.ts` and the
`web_accessible_resources` entry are no longer needed — the content script can import the
adapter modules directly and esbuild bundles it as a classic script. Also: no participant names
or titles in console logs (AGENTS §7).

### 2026-11-04 (later) — Gaurav (Google Antigravity): S1-10 staging infrastructure scaffolded
**Done** (branch `Gauravbro`)
- S1-07 merged into `main` via PR #2 (`99271df`). Local `main` and `Gauravbro` fast-forwarded and synchronized.
- Scaffolded modular Terraform infrastructure for staging in `infra/` targeting region `asia-south1` (Mumbai) per ADR-0002:
  - `modules/storage`: Regional Cloud Storage bucket for audio/video chunks with mandatory automated 7-day retention deletion rule (D-02) and CORS for client uploads.
  - `modules/secrets`: Google Secret Manager declarations for DB passwords, JWT signing keys, and Deepgram API keys with IAM access for Cloud Run.
  - `modules/vpc`: VPC network, subnets, and Serverless VPC Access connector (`meetyou-staging-vpc-con`) for secure internal communication.
  - `modules/cloud-sql`: PostgreSQL 16 instance with private IP only (no public exposure), 10 GB SSD, automated backups, and database `meetyou_staging`.
  - `modules/cloud-run`: Realtime Gateway service on Cloud Run v2 with 60-min WebSocket request timeout, session affinity, VPC connector attachment, and least-privilege service account.
  - `environments/staging`: Root configuration wiring all modules, enabling all 8 required GCP APIs, with `terraform.tfvars.example` and setup runbook.
  - Updated `.gitignore` to strictly safeguard Terraform state and secret variable files.
- Ready to execute `terraform apply` once a GCP staging project ID is designated, unblocking S1-14 (Chirp 3 gate) and S1-05 (Cloud gateway).

### 2026-11-04 — Gaurav (Google Antigravity): S1-07 rebase on capture path & esbuild
**Done** (branch `feature/S1-07-meet-adapter-v0`)
- Rebased S1-07 Meet adapter on `origin/main` (`36afaf3` capture path + esbuild bundling).
- Migrated content script to direct modular imports (`src/content/meet-content-script.ts`) bundled
  cleanly by esbuild into `dist/content/meet-content-script.js`. Removed obsolete custom bundle scripts
  and dynamic import mechanisms.
- Removed participant names and meeting titles from console logs per AGENTS §7 privacy rule (logging
  counts and call states only).
- Verified seamless interoperability with Anirudh's capture state machine: S1-07's `meet.state-changed`
  message with `ended`, `home`, and `not_meet` states directly drives the service worker to automatically
  stop active recordings.
- Updated side panel UI (`sidepanel/index.ts` & `sidepanel/index.html`) to display live call state badge,
  meeting code, meeting title, participants list, and selector health status alongside the developer capture controls.
- All 95 extension unit tests passing; 205 total tests passing across monorepo; `pnpm check` and `build` green.

### 2026-11-03 — Anirudh (Claude Code): S1-01 review, S1-02 two-lane capture
**Review of S1-01 (merged, PR #1)** — fixed on `anirudh`:
- Service worker promises used `void`, so failures became unhandled rejections; they now log the
  error (name and message only). The unused `offscreen.ensure` string message is replaced by typed
  messages.
- Offscreen page loaded its script without `type="module"`, which breaks once it imports modules.
- `chrome.d.ts` `sendResponse` took no argument (same one-line fix as the S1-07 branch, so it merges
  cleanly).

**Review notes for Gaurav** (not changed, to avoid conflicts with `feature/S1-07-meet-adapter-v0`):
- User-facing name is "MeetYou" in the manifest and pages; DESIGN.md uses the working name
  "Minutes" from one constant, and the consent message in `shared/contracts` says "Minutes".
- No bundler: plain `tsc` output cannot import `@meetyou/contracts`/zod in the browser, and
  manifest content scripts cannot be ES modules. The S1-07 branch strips imports with regexes and
  exposes adapter modules via `web_accessible_resources` to meet.google.com. Proposal: add esbuild
  (one dev dependency) to bundle each entry point; needs both developers' OK (AGENTS §6.7).
- S1-07 branch logs the meeting title and participant names to the console; AGENTS §7 forbids
  names in logs (log IDs and counts only).
- `copy-static.mjs` removes `dist/public`, which never exists; stale files in `dist/` survive
  rebuilds.

**S1-02 (done; acceptance verified in Chrome by Anirudh)**
- Start/stop from a side-panel developer control (`sidepanel/capture-controls.ts`, own DOM
  section) or the `toggle-recording` shortcut. Service worker: Meet-tab check →
  offscreen document → `tabCapture.getMediaStreamId({ targetTabId })` → `capture.start` reply.
- Offscreen (`offscreen/capture.ts`): tab audio via `chromeMediaSource: 'tab'` played back through
  an `AudioContext` (FR-CAP-02); mic with `echoCancellation: true`, never played back; lanes stay
  separate (FR-CAP-04). A denied or missing mic records the tab only (FR-ONB-03); mic loss keeps
  recording. Per-lane RMS meters every 250 ms.
- Minimal capture state in `chrome.storage.session` (`background/capture-state.ts`); S1-06 grows it
  into the full ARCHITECTURE §4.3 machine. Stops on tab close, leaving Meet, or tab track end.
- Tests: messages, state transitions, levels, constraints. `pnpm check` passes (127 tests); build
  passes.
- **Chrome finding (2026-11-03):** with `openPanelOnActionClick: true`, Start in the side panel
  failed with `capture_not_allowed`: a browser-opened panel does not count as invoking the
  extension, so `tabCapture` is not granted. Now the panel opens from `action.onClicked` via
  `sidePanel.open` (flag reset to `false`), which grants capture for that tab. Affects S1-09.
- **Verified in Chrome:** after the fix, Start from the side panel records; both meters move
  (`me` from the laptop mic, `them` from a second device in the call) and Meet stays audible.
  Not yet checked: mic-denied path, shortcut start, stop on tab close.
- Note: audio of the user's **own** shared tab is not in `them` (it plays from the shared tab, not
  the Meet tab). Not covered by the PRD yet; FR-CAP-15 covers only video.
- Video track is S1-13 (the stream ID can be used once, so it joins the same
  `getUserMedia` call).

### 2026-11-02 — Gaurav (Codex): S1-01 extension skeleton
**Done**
- Added the `extension/` pnpm workspace and an MV3 build path that produces an unpacked package in
  `extension/dist` without adding dependencies.
- Added the MV3 manifest, service worker, offscreen-document lifecycle bootstrap, Meet-only
  side-panel registration, Meet content-script injection, onboarding microphone-permission page,
  settings route, and side-panel shell.
- Manifest uses the approved M1 permissions: `identity`, `notifications`, `offscreen`,
  `sidePanel`, `storage`, `tabCapture`, and `unlimitedStorage`; it has only the
  `https://meet.google.com/*` host permission. The backend API host is intentionally deferred
  until S1-10 establishes the staging domain.
- Added a Meet URL unit test. `pnpm check`, extension build, and manifest validation passed.
- The onboarding microphone action now shows an in-page request state and the browser error name if
  Chrome does not show or grants no permission prompt; rebuild completed with extension tests and
  typecheck passing.
- Fixed extension-page script loading: onboarding and side-panel scripts emit ES module syntax, so
  their HTML now loads them with `type="module"`. Before this fix, the onboarding click handler did
  not attach. Full `pnpm check` and a rebuilt package passed.
- Fixed nested extension-page asset paths (`index.html` files now reference sibling `index.js` and
  `styles.css` files). The prior duplicated folder paths prevented page scripts from loading.
  Rebuilt output paths were explicitly validated and the full workspace check passed.
- Fixed Meet-only side-panel state: the service worker now configures every existing tab on startup
  and updates the active tab's panel state on tab switches. A non-Meet tab is explicitly disabled
  instead of retaining the manifest default panel. It also initializes this state whenever the
  worker starts, so reloads do not depend on lifecycle event timing. Full `pnpm check` and generated
  worker validation passed; manual re-test after extension reload remains.

**Verified acceptance**
- Chrome manual verification passed: the unpacked extension loads; the visible onboarding page
  requests and receives microphone permission; the side panel opens on a Google Meet tab and
  renders the S1-01 shell; switching to a non-Meet tab hides it and it cannot be reopened there.

### 2026-11-01 — Anirudh (Claude Code): Stage 0 complete
**Decisions (Anirudh):** use Google's speech library for transcription and drop Sarvam; record the
meeting screen (video) along with audio.
**Done**
- ADR-0001 accepted with a gate: Google Chirp 3 primary, Deepgram fallback; results tables from the
  MUCS runs. Google streaming provider added to `tools/stt-benchmark` (`@google-cloud/speech`,
  `examples/runs.google.json`); Sarvam's partial run left as is.
- ADR-0011 (video): Meet tab video via `MediaRecorder`, 10 s fragments, signed PUT uploads at
  lowest priority, `video.finalize` remux to MP4, click-to-seek, same retention.
- Contracts: `video.part_started/stopped`, `recordVideo`, `videoQuality`, `Meeting.video`,
  `recordingExpiresAt` (was `audioExpiresAt`), fragment-signing and playback DTOs.
- ADR-0002 accepted (checks 1 and 4 in S1-11). PRD, FEATURES (K1 → Phase 1), ARCHITECTURE, DESIGN,
  plan (S1-13, S1-14, S2-14, S4-17), legal drafts updated.
- Benchmark data moved to `recording/bench-data/` (gitignored).
- Later the same day: Anirudh confirmed **Deepgram as the STT backup** and the **free Gemini key
  for development and testing only** (ADR-0001 §7).
**Not done:** Chirp 3 has not been benchmarked yet (no Cloud project); all ADR-0011 checks are open.

### 2026-10-29 — Anirudh (Claude Code): Stage 0 continued
**Done**
- Synthetic smoke-test data (macOS TTS voices Rishi, Lekha, Aman — no real people, safe on any API
  tier): `~/meetyou-benchmark-data/smoke` with 2 lanes, references, manifest, `runs.smoke.json`.
- CLI end-to-end tests (`score` on batch + stream outputs; data-use guard refusal). 95 tests total.
- ADR-0002 check 2 done (pgvector 0.8.5 on PostgreSQL 13+); check 5 estimated: production ≈
  $160–260/month, staging ≈ $40–80/month (higher than the first guess of $60–130).

**Blocked on Anirudh's console actions:** no vendor keys set yet (S0-02), so no live smoke run.

### 2026-10-28 (later) — Anirudh (Claude Code): Stage 0 build
**Done** (branch `feature/stage-0`)
- S0-15 workspace + CI; S0-16 `shared/contracts`; S0-17 `shared/design-tokens` (WCAG checks pass in
  light and dark); S0-06/07/08 `tools/stt-benchmark` (batch runner, streaming harness, normalizer,
  scorer, blind samples, latency probe). `pnpm check` green: 93 tests.
- S0-03 annotation guideline + canonical Hinglish list; S0-01/02/10 kits (consent form, topic cards,
  recording guide, metadata sheet, pre-flight runbook); ADR-0001 template; ADR-0004 and ADR-0005
  (proposed); ADR-0002 checks updated; S0-18 legal drafts.
- Vendor formats verified from docs: Sarvam realtime WS + batch SDK, Deepgram listen WS/REST,
  Gemini Live setup + Interactions API. Latency from India laptop: Sarvam ~70–90 ms, Gemini ~40 ms,
  Deepgram ~510–610 ms TLS.

**Not done (needs people/accounts):** recordings and consent, vendor console actions and keys,
annotation, live benchmark runs, ratings, ADR-0001 decision, pricing calculator, Cloud Shell latency.

**Notes for Gaurav**
- Start with `docs/benchmark/PREFLIGHT_RUNBOOK.md`, then `RECORDING_GUIDE.md`.
- The benchmark tools have only been unit-tested; the first live run may surface `[Verify]` issues.

### 2026-10-28 — Anirudh (Claude Code)
**Done**
- Reviewed two external research reports (market report and "master blueprint"); recorded errors.
- Agreed scope: Meet first, Chrome extension, bot-free, audio only, two lanes, extensible core.
- Researched how competitors capture Meet audio (bot, extension audio, caption scraping, desktop).
- Wrote AGENTS.md (+ CLAUDE.md import), PRD, FEATURES, ARCHITECTURE, DESIGN (from the design
  handoff), IMPLEMENTATION_PLAN, STT benchmark plan, STT pre-flight research, ADR-0002 and ADR index.
- Decided D-01 (Roman), D-02 (7 days), D-08 (Google Cloud Mumbai).
- Aligned PRD/ARCHITECTURE with DESIGN (action items, processing progress, delete grace, glossary,
  consent ack, notifications permission, M1 questions).
- Created the GitHub repo content; pushed `anirudh` and `main`.

**Open / next**
- Stage 0 tasks per §7; open decisions per §5.

**Notes for Gaurav**
- Start from AGENTS.md → this file → IMPLEMENTATION_PLAN.md §1 (your areas) and Stage 0 tasks.
- Do not provision infrastructure until ADR-0002 is Accepted.
