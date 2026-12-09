# Transcription at scale, part 2: what is still open after steps 1–6

**Implementation plan · 9 December 2026 · baseline: `anirudh` with [TRANSCRIPTION_SCALE_PLAN.md](TRANSCRIPTION_SCALE_PLAN.md) steps 1–4 and 6 implemented (uncommitted)**

Written for the implementing agent and for Anirudh's decisions. Read [AGENTS.md](../AGENTS.md),
[HANDOFF.md](../HANDOFF.md) and the first scale plan first; its rules (branch, push, doc
verification, no paid runs or real meeting data without approval, logs with IDs and counts only,
`pnpm check` with a disposable Redis, HANDOFF entry) apply here unchanged.

## Progress (9 December 2026)

Done on `anirudh` (uncommitted): Part A steps 1–3 and 5, Part E step 1, and Part C backend
(ADR-0015 accepted: migration 0013, gateway storage, worker naming and fill-in behind
`CAPTION_COMPLETENESS`, caption reader behind `MEET_CAPTIONS_ENABLED = false`). A real-Postgres
test project `zeno-test` exists for the rename race test (`TEST_PG_URL`). `pnpm check` 958 passed.
Open: A4 and B1 plus the caption selector check (one live Meet session), B2/B3, C's UI items,
D, E2–E3, F. See the [HANDOFF session log](../HANDOFF.md).

## What is still open

| # | Problem | Why it is still open | Fix in this plan |
| --- | --- | --- | --- |
| 5 | A Meet DOM change silently stops speaker marks. The gateway now logs `speakers.no_marks`, but nobody is told during the call and the fallback selector is unverified. | Needs a shared-contract change (product event) and a read-only look at a live Meet. | Part A |
| 7 | Speakers whose tile is off screen get no mark, so their lines stay "Speaker N". | Depends on what Meet's People panel exposes; only a live Meet shows it. | Part B |
| 8 | All remote people share one mono track: overlapping speech loses a voice, live and batch. | A limit of tab capture; needs a second, per-person signal. | Part C (decision) |
| 9 | One language for the whole call; Auto maps to Hindi, so English-only speakers go through the Hindi model. | Needs the paid A3 accuracy trial, then a product decision. | Part D (decision) |
| — | Two unmeasured effects of steps 1–2: fewer fragments per minute; the page cost of checking marks every second with 10 tiles. | Fixtures hold finished lines, not Deepgram's raw results; the DOM cost needs a real Meet tab. | Part E |
| — | Schema decisions from the first fix plan: rename provenance; meeting-start language on batch retries. | Shared schema; Anirudh must approve. | Part F |

Parts A, B and E are implementation work (B after a 15-minute live check). Parts C, D and F are
decisions; the plan lays out the options so Anirudh can pick one, and gives the implementation for
the recommended option.

## Part A — Finish "notice when marks stop" (problem 5)

**Goal:** when Meet changes its page and marks stop, Anirudh sees it on staging the same day, and
the recorder knows during the call.

**Files:** `shared/contracts/src/analytics.ts` (+ `analytics.test.ts`),
`extension/src/content/meet-content-script.ts`, `extension/src/adapters/meet/speaker-signal.ts`,
`extension/src/background/service-worker.ts`, `extension/src/messages.ts` (+ test),
`extension/src/adapters/meet/selectors.ts`, `docs/STAGING_SETUP.md`.

1. **Product event.** Add to `ProductEvent`:
   `event('speaker_marks_missing', { remoteTiles: Count, secondsInCall: Count })`. Counts only,
   no IDs. Migration 0008 constrains names to `^[a-z_]{1,40}$`, so no schema change. Test the parser
   accepts it and rejects extra fields.
2. **Content-script check.** In `updateSignalObservers` (`in_call` branch), start a 60 s timer.
   When it fires and (a) `detectParticipantTiles(document)` shows ≥ 2 others and (b) the active
   speaker observer has reported nobody since `in_call` began, send one
   `{ type: 'meet.signal-missing', remoteTiles, secondsInCall, at }` message. Reset the flag and
   never send twice per call. Add the message to `messages.ts` with a parser and a test.
3. **Service worker.** On `meet.signal-missing` while a recording runs: `track('speaker_marks_missing',
   …)` once per recording (keep a `Set` of session IDs). Log nothing with names.
4. **Selector verification (read-only, Anirudh or Gaurav in a live Meet, 15 minutes).** With the
   extension's content script loaded, in DevTools:
   - `document.querySelectorAll('div.sxlEM, div.BlxGDf').length` while someone talks, and again in
     silence, to confirm the two verified classes still work.
   - Inspect one speaking tile and note every attribute that changes while the person talks
     (`aria-label`, `data-*`, class). Record the findings, with the date, as a comment in
     `selectors.ts` under `speakingIndicator`. If an attribute-based marker exists, move it above
     the class names in the list; if not, say so in the comment and leave the list as it is.
   - Do not paste DOM dumps with names into the repo or the handoff.
5. **Reading it on staging.** Add to `STAGING_SETUP.md` the SQL that reads the last 7 days of
   `product_events` with `name in ('speaker_marks_missing')`, and the Container Apps log query for
   `speakers.no_marks`. Both are counts and IDs only.

**Acceptance:** contract and extension tests pass; a fake-DOM test drives the 60 s timer with two
remote tiles and no marks and sees exactly one `meet.signal-missing`; with one mark, none.

## Part B — Off-screen speakers (problem 7)

**Goal:** a person who is talking gets a mark even when their tile is not on screen, as far as
Meet's page allows.

**Step 1, live check (read-only, 15 minutes, 3+ people, Anirudh).** Open the People panel. While
each person talks in turn, inspect their panel row and note whether anything changes: an icon
appears, a class or `aria-label` changes, `data-*` toggles. Also check Meet's layouts: in **Auto**,
does the active speaker's tile move on screen within a second; in **Spotlight**, does any element
other than the one tile show who talks. Write the findings into `selectors.ts` as a dated comment.

**Step 2, only if the panel shows a speaking state.** Files: `extension/src/adapters/meet/selectors.ts`,
`speaker-signal.ts` (+ tests), `metadata.ts`.

1. Add `peoplePanelSpeaking` to `PARTICIPANT_SELECTORS` with the verified selector(s).
2. In `detectActiveSpeakers`, after the tile pass, scan People panel rows: a row matching
   `peoplePanelSpeaking` whose `data-participant-id` (or `data-requested-participant-id`) is not
   already in `seenIds` is added with the row's display name (`extractPeoplePanelParticipants`
   already reads names and self markers). Rows without a stable ID use the same name-hash fallback
   as tiles, so the worker's alias rules still apply.
3. Tests: a fake DOM with two visible tiles and a third person only in the panel, speaking →
   three marks; the same person both as tile and row → one mark; a panel row with no speaking state
   → none.
4. The side panel and worker need no change: marks are marks.

**Step 3, if the panel shows nothing.** The remaining lever is Part C (captions carry the speaker's
name for off-screen people too). Until then, add one sentence to onboarding and to the Settings
help text, agreed with Anirudh and placed per DESIGN: names are most complete in Meet's **Tiled**
layout with the **People** panel open. Copy only, no logic.

## Part C — Overlapping speech on one track (problem 8): a decision

Tab capture gives one mono mix of every remote person ([capture.ts:168](../extension/src/offscreen/capture.ts),
ADR-0011). When two people talk at once, Deepgram transcribes one voice and the other's words are
gone, live and in the batch pass. Nothing in steps 1–6 changes that. The options:

| Option | What it gives | Cost and risk | Verdict |
| --- | --- | --- | --- |
| **C1. Meet live captions as a signal** (PRD FR-SPK-04, P2; `caption.observed` already in the contract) | Per-speaker text with the speaker's name, for overlapping and off-screen speakers alike. Gives naming where marks are missing and a completeness check where audio lost a voice. | Captions must be on in Meet (user action or a one-time prompt from us). Caption DOM selectors break like any other. Caption text is Google's transcript: AGENTS §2 forbids it as the *only* transcript source, not as a signal. Language: Meet captions support Hindi and English. | **Recommended.** Phase 1 scope, no new vendor, no new audio path. |
| C2. Notetaker bot per participant | Nothing for overlap: a bot in the call also receives one mixed stream. | — | Does not solve 8. |
| C3. Google Meet REST API transcripts (Workspace) | Per-speaker transcript from Google. | Workspace edition and admin consent; not available to most Phase 1 users; Phase 2 at the earliest. | Later. |
| C4. Speaker separation on the mix (source separation models) | Could recover the second voice. | Heavy, server-side, unproven on Hinglish; cost per minute. | Not for Phase 1. |

**If C1 is approved, the implementation (needs an ADR, `docs/adr/0015-meet-captions-signal.md`):**

1. **Adapter (Gaurav's area; small, reviewed).** `extension/src/adapters/meet/captions.ts`: observe
   Meet's caption container (selector verified live; the existing `metadata.ts` already lists
   `'captions'` among known region names). Each new or changed caption line yields
   `{ participantId?, displayName, text, at }`. Debounce: Meet rewrites a line as it grows; emit on
   a 1.5 s stable period or on a speaker change. Use tile/panel IDs where the caption name matches
   exactly one roster entry; otherwise the name-hash fallback.
2. **Recorder → gateway.** Emit `caption.observed` events (contract exists; `UntrustedText` caps
   length). Same pause/mute gating as marks. Rate-limit to 5 per second.
3. **Gateway.** Store captions in a new `caption_signals` table (migration: `meeting_id`,
   `workspace_id`, `external_id`, `at_ms`, `text`, RLS like `speaker_signals`). Text is stored, not
   logged. Retention: same as transcripts (they are a derived transcript signal), deleted with the
   meeting. **Schema change: approval needed.**
4. **Worker, naming.** In `loadSpeakerEvidence`, captions become additional `SpeakerSignal`s
   (`externalId`, `atMs`) so every existing rule applies unchanged; a caption line of N words covers
   from `at` to `at + N × 350 ms`, capped at 8 s. Marks and captions from the same person reinforce;
   a caption from a second person inside a line makes it `mixed`, as a mark would.
5. **Worker, completeness (the overlap fix).** After the batch pass, for each caption line whose
   words are mostly absent from the stored `them` text in its window (word-set overlap under 40%
   after normalization), store a segment `source: 'caption'` with the caption text, the caption's
   speaker, `flags: ['caption']`, and no `words`. The web and panel show it with a small
   "from captions" marker (DESIGN addition, agreed with Anirudh). Summaries may cite it. Never
   replace audio-derived text with caption text.
6. **Settings.** "Use Meet captions to name speakers" on by default; a one-line prompt in the side
   panel when captions are off in Meet and the call has 3+ people ("Turn on captions in Meet for
   better speaker names"), dismissible per call.
7. **Tests.** Adapter fixtures from a recorded (synthetic, consented) caption DOM; gateway event
   storage; worker naming with captions only, marks only, both agreeing, both conflicting;
   completeness insertion with and without overlap; retention and deletion include the new table.

## Part D — Language per call (problem 9): trial, then decision

Auto maps to `hi` ([deepgram-language.ts:19](../backend/packages/providers/src/stt/deepgram-language.ts)).
The MUCS numbers behind that were batch Hinglish only; English-only speech under `hi` and live
`hi` are unmeasured. Order:

1. **A3 trial (paid Deepgram, approval needed; estimate ≤ 60 audio minutes ≈ US$0.60).** Use
   `tools/stt-benchmark` (`pnpm --filter @meetyou/stt-benchmark bench`) with synthetic fixtures
   from `shared/fixtures/src/make-audio.ts`, extended with: an English-only script (headset and
   laptop-mic renderings), a Hindi-only script, and the existing Hinglish standup. Run each clip
   through the production streaming adapter and the batch adapter under `en`, `hi`, and `multi` +
   hints (baseline). Report normalized WER, switch-window WER and unrelated-language substitutions,
   per clip and configuration. Targets: PRD §15.4 (English ≤ 10% headset / 15% laptop; Hinglish
   ≤ 18% / 25%). No real meetings.
2. **Decide Auto.** Keep `hi` (favours Hinglish), switch to `en` (favours English calls), or
   keep `hi` live and use batch detection (below). Record in ADR-0001 as an amendment.
3. **Batch detection (regardless of the Auto decision).** Deepgram pre-recorded supports
   `detect_language` with a candidate list **[Verify: parameter form and that it works per
   channel on Nova-3]**. For the batch pass under Auto, send `detect_language=en&detect_language=hi`
   instead of a fixed language, so a call that was mostly English is re-transcribed as English
   after the meeting even if the live pass used `hi`. Files: `deepgram-batch.ts`,
   `deepgram-language.ts` (a `batchLanguageParams(mode)` helper), provider tests, `task.ts` passes
   the mode through unchanged.
4. **Per-meeting override in the side panel.** A language chip in the pre-recording view ("What
   people speak: Auto ▾") that sets the mode for this recording only, sent in `session.started`
   metadata **[contract change: approval]** and stored on the meeting. The gateway and the batch pass
   prefer the meeting's mode over the workspace setting. This also settles Part F's "meeting-start
   language" question: the meeting carries its own mode. DESIGN §8 addition agreed with Anirudh.
5. **Still one language per call.** Deepgram offers no per-speaker language on one stream; the
   only route to mixed-language calls with English-only participants is `multi` (with the known
   Spanish/Japanese risk) or captions (Part C) as a cross-check. Say so in the ADR amendment.

## Part E — Measure what steps 1–2 changed

1. **Fragments per minute.** The smoke job already streams synthetic speech through the real
   gateway and Deepgram on staging. Extend `backend/apps/smoke/src/smoke.ts` to read back the
   segments and log `segmentCount`, `medianSegmentMs` and `wordsPerSegment` (counts only). Compare
   the first run after deploy with the 2026-12-07 baseline (run `978f69b`). One paid run per
   deploy; no approval beyond the deploy itself, which already runs it.
2. **DOM cost at 1 Hz.** In a live Meet with 10 tiles (the consented staging call), record a
   10-second Performance profile in DevTools with the extension on, and read the self-time of
   `detectActiveSpeakers`. Target under 3 ms per call. If above, cache `querySelectorAll` results
   between heartbeats when no mutation fired (the observer already knows), and re-measure.
3. **Staging acceptance (unchanged from the first plan).** 5+ consenting people, Tiled layout,
   People panel open, scripted turns, two overlaps, one off-screen speaker, one reconnect. Count,
   for the side panel, the first saved transcript and the batch transcript separately: correct
   names, wrong names (must be 0), generic labels, words lost at overlaps, segments per minute.

## Part F — Two schema decisions

1. **Rename provenance.** Today a name set by the user and one set automatically share
   `speaker_clusters.participant_id`; the batch pass protects any name the marks cannot explain,
   which keeps some live lines it could have replaced. Proposal: `speaker_clusters.named_by text
   CHECK (named_by IN ('user','auto')) DEFAULT 'auto'`, set to `'user'` by `PATCH /v1/meetings/:id/speakers/:cluster`
   and by nothing else; `planRemoteReplacement` protects only `named_by = 'user'` lines. Legacy rows
   stay `'auto'` but keep today's conservative treatment for 30 days after deploy (a `created_at`
   check), then follow the new rule. Migration 0012; API, worker and tests.
2. **Meeting-start language.** Settled by Part D step 4 (the meeting stores its mode). If Part D is
   deferred, the minimal alternative is `meetings.transcript_language_mode` written at first
   admission by the gateway and read by the batch pass; migration 0013.

## Order and ownership

| Order | Work | Who | Needs |
| --- | --- | --- | --- |
| 1 | Part A steps 1–3 and 5 | agent | nothing |
| 2 | Part A step 4 and Part B step 1 (one live session) | Anirudh (or Gaurav) | a 3+ person call |
| 3 | Part B step 2 or 3 | agent | step 2's findings |
| 4 | Part E step 1 | agent | nothing; measured at the next deploy |
| 5 | Part D step 1 | agent, after approval | ≤ US$1 of Deepgram |
| 6 | Part D steps 2–4, Part F | Anirudh decides; agent implements | ADR amendment, contract and schema approvals |
| 7 | Part C | Anirudh decides; agent + Gaurav implement | ADR-0015, schema approval, DESIGN update |
| 8 | Part E steps 2–3 | Anirudh with testers | the consented staging call |

Each implementation item is one commit on `anirudh` with its tests; `pnpm check` with a disposable
Redis before each; HANDOFF entry at the end of the session; push only on "Yes, push".
