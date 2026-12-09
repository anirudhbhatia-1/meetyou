# Transcription at scale: complete words and right names in calls of up to 10 people

**Implementation plan · 9 December 2026 · baseline `978f69b` on `anirudh` (deployed to staging 2026-12-07)**

Written for the implementing agent. Read [AGENTS.md](../AGENTS.md) and [HANDOFF.md](../HANDOFF.md)
first. This plan follows [TRANSCRIPTION_FIX_PLAN.md](TRANSCRIPTION_FIX_PLAN.md), whose items A1–A2
and B1–B5 are implemented and deployed. It covers what still loses words or names when 10 people are
on a Google Meet call, in the order that gives the most benefit for the least risk.

Rules that apply to every step below:

- Work on `anirudh`; never create a branch. Commit only when asked; push only on an explicit
  "Yes, push", then `git push origin anirudh` and `git push origin anirudh:main`.
- Verify every Deepgram parameter against the current docs before writing it (AGENTS §6.4):
  `developers.deepgram.com/docs/endpointing`, `/docs/utterance-end`,
  `/reference/speech-to-text/listen-streaming`. Items marked **[Verify]** must not be guessed.
- No paid Deepgram runs and no real meeting audio or transcript reads without Anirudh's approval.
  Synthetic fixtures only (`shared/fixtures`, `tools/stt-benchmark`).
- Logs carry IDs and counts only. Tests with Vitest beside the code. `pnpm check` before every
  commit, with a disposable Redis for the gateway (`redis-server --port 6391 --save '' …`,
  `REDIS_URL=redis://127.0.0.1:6391 pnpm check`).
- Add a HANDOFF §9 session-log entry and update its "Last updated" line before ending.
- The Meet adapter (`extension/src/adapters/meet`) is Gaurav's area (IMPLEMENTATION_PLAN S1-07/08).
  Changes there are allowed in this plan because Anirudh asked for them, but keep them small and
  call them out in the commit message for his review.

## Progress (9 December 2026)

Steps 1–4 and 6 are implemented on `anirudh` with tests (`pnpm check` 941 passed). Step 5 is partial:
the gateway logs remote-line and mark counts and `speakers.no_marks`; the extension product event
(contract change) and the structural selector fallback (live Meet check) are open. Step 7 needs a
read-only live Meet check. See the [HANDOFF session log](../HANDOFF.md).

## Where speech and names are lost today

| # | Problem | Effect in a 10-person call | Where |
| --- | --- | --- | --- |
| 1 | Live finals end after a 100 ms pause (`endpointing=100`, no `utterance_end_ms`). | Sentences arrive as fragments; each fragment gets its own speaker guess; parts under 600 ms can never be named or split. | [deepgram-streaming.ts:72](../backend/packages/providers/src/stt/deepgram-streaming.ts) |
| 2 | Heartbeat every 2 s; the panel voids a name after a 3 s gap; the worker's turn ends 4 s after the last mark and needs 80% coverage. | A busy Meet tab delays timers; one late heartbeat turns a correctly heard line into "Speaker N". | [speaker-signal.ts:257-259](../extension/src/adapters/meet/speaker-signal.ts), [live-speaker-evidence.ts:6-10](../extension/src/offscreen/live-speaker-evidence.ts), [align.ts:120-159](../backend/packages/pipeline/src/batch/align.ts) |
| 3 | The batch pass keeps the whole live `them` lane if any one segment is under 80% covered, or any protected name cannot carry. | One cross-talk segment discards the better batch transcript for everyone. | [task.ts:281-346](../backend/packages/pipeline/src/batch/task.ts) |
| 4 | A merged batch voice whose marked lines are 90% one person is learned as that person; its unmarked lines get the name. | The minority speaker's interjections get the wrong name. | [align.ts:244-296](../backend/packages/pipeline/src/batch/align.ts) |
| 5 | Marks are read from two Meet class names (`.sxlEM`, `.BlxGDf`); nothing notices when they stop. | A Meet update turns every remote line generic, silently. | [selectors.ts:201-221](../extension/src/adapters/meet/selectors.ts) |
| 6 | Keyterms: glossary, then invite names, then call names, capped at 50 terms. | Late joiners' names drop off and are misspelled. | [keyterms.ts:44-56](../backend/packages/providers/src/stt/keyterms.ts), [deepgram-streaming.ts:31](../backend/packages/providers/src/stt/deepgram-streaming.ts) |
| 7 | Marks come only from visible tiles; stable IDs need a tile or the open People panel. | Off-screen speakers stay "Speaker N" (correctly, but often). | [speaker-signal.ts:110-161](../extension/src/adapters/meet/speaker-signal.ts) |
| 8 | All remote people share one mono audio track. | Overlapping speech loses one voice, live and batch. | [capture.ts:25](../extension/src/offscreen/capture.ts), ADR-0011 |
| 9 | One language per call (Auto → `hi`). | English-only speakers go through the Hindi model. | [deepgram-language.ts:19](../backend/packages/providers/src/stt/deepgram-language.ts) |

Problems 7–9 are limits of tab capture and of Deepgram's API. This plan fixes 1–6 in code and
closes 7 as far as the Meet DOM allows. 8 needs a per-person audio source (Meet captions as a
naming signal, or the notetaker bot per participant) and 9 needs the A3 accuracy trial; both are
decisions for Anirudh and are listed at the end, not implemented here.

## Step 1 — Longer live utterances (problem 1)

**Goal:** a final result covers a sentence, not a breath.

**Files:** `backend/packages/providers/src/stt/deepgram-streaming.ts` (`deepgramStreamUrl`),
`backend/packages/providers/src/providers.test.ts`, `backend/apps/gateway/src/session.ts`
(`#onSttResult`), `backend/apps/gateway/src/realtime.test.ts`.

1. **[Verify]** in the Deepgram docs: the `endpointing` unit and allowed range, `utterance_end_ms`
   (minimum value, requires `interim_results=true`), the `UtteranceEnd` message shape, and whether
   `is_final` results still arrive at each endpoint when `utterance_end_ms` is set. Write what you
   found, with the date, in the code comment that already cites the docs.
2. Change `endpointing` from `100` to about `300` ms **[Verify the recommended range]** and add
   `utterance_end_ms=1000`. Keep `interim_results=true`. Make both values named constants with a
   comment that says why (fragments in multi-person calls, 2026-12-09).
3. In `parseDeepgramMessage`, do not treat `UtteranceEnd` as a transcript (it has no text; the
   parser must return `null` for it without logging an error). Add a test with a recorded
   `UtteranceEnd` JSON shape from the docs.
4. Decide how the gateway uses longer finals. Preferred: keep storing one segment per `is_final`
   (the assembler and the per-stream cluster logic stay as they are). If the docs show `is_final`
   results still fire every `endpointing` pause, consider joining consecutive finals of the same
   speaker run inside one utterance in the assembler, until `UtteranceEnd` or `speech_final`. Only
   do this if the first measurement (step 6) shows fragments remain; it changes segment boundaries
   and needs the citation tests in `realtime.test.ts` to pass unchanged.
5. The batch pass already requests `utterances=true`; leave it. Check that `SPLIT_GAP_MS`
   (2 s, [task.ts:75](../backend/packages/pipeline/src/batch/task.ts)) still matches the new live
   granularity so live and batch lines line up for `coversSpeech`.
6. **Measurement, no paid calls:** replay `shared/fixtures/src/sessions/standup-hinglish.json`
   through the gateway test harness and record segments per minute and median segment length
   before and after. Put the numbers in the HANDOFF entry.
7. Update AGENTS §10 (Deepgram pitfalls) with the chosen endpointing values and why.

**Acceptance:** provider tests assert the new query parameters; gateway tests still pass; the
replayed fixture yields fewer, longer `them` segments; no `UtteranceEnd` message is stored or
logged as an error.

## Step 2 — Tolerant speaking-mark timing (problem 2)

**Goal:** a person who is clearly talking keeps their name even when the Meet tab is slow, without
re-introducing wrong names.

**Files:** `extension/src/adapters/meet/speaker-signal.ts`, `speaker-signal.test.ts`,
`extension/src/offscreen/live-speaker-evidence.ts`, `extension/src/sidepanel/speaker-label.test.ts`,
`backend/packages/pipeline/src/batch/align.ts`, `align.test.ts`, `naming.test.ts`.

1. **Adapter:** lower `heartbeatMs` from 2000 to 1000 and the interval check (`heartbeatMs / 2`)
   follows. Keep `throttleMs` 200 and `silenceResetMs` 1500. Measure the cost: `detectActiveSpeakers`
   runs `querySelectorAll` over the whole document; with 10 tiles at 2 Hz this must stay well under
   a few ms per call. Add a test that a continuous talker yields marks at about 1 s intervals.
2. **Side panel evidence:** raise `HEARTBEAT_GAP_MS` from 3000 to 4500 and `TAIL_MS` from 750 to
   1250. Keep `EDGE_MS` 500. Reason: marks now arrive every 1 s, so a 4.5 s gap means at least three
   missed heartbeats, which is silence or a tab stall, not a timing wobble. Update the tests at
   `speaker-label.test.ts` ("requires marks through a longer line…") with new timings just below
   and just above the gap.
3. **Worker turns:** keep `TURN_HOLD_MS` at 4000 and `SIGNAL_LEAD_MS` at 500 (they already match a
   1 s heartbeat with margin). Lower `MIN_NAME_COVERAGE` from 0.8 to 0.7 **only** for lines longer
   than 6 s, where a single missed heartbeat costs proportionally less; keep 0.8 for short lines.
   Implement as a function `nameCoverageFor(durationMs)` with its thresholds tested on both sides.
   Do not loosen `lineEvidence`'s "any other person marked → mixed" rule: that is the wrong-name
   guard.
4. **Clock sanity:** `MAX_SIGNAL_DELAY_MS` (5 s, [recorder.ts:450](../extension/src/offscreen/recorder.ts))
   caps how far a late mark is dated back. Add a counter of marks that hit the cap and send it as a
   product event (`shared/contracts/src/analytics.ts`, counts only) so a slow tab is visible in
   staging. No names, no IDs.
5. Re-run the synthetic three-person cases in `align.test.ts` and `naming.test.ts`; every existing
   "stays unnamed" assertion for overlap and conflicting marks must still hold.

**Acceptance:** with marks every 1 s and one missed heartbeat, a 5 s line is still named in the
panel and the worker; with a second person marked anywhere in the line, it is not. Extension and
pipeline suites pass.

## Step 3 — Per-segment batch guards (problem 3)

**Goal:** the batch pass replaces every live line it transcribed well and keeps only the lines it
did not, instead of keeping or replacing a whole lane.

**Files:** `backend/packages/pipeline/src/batch/task.ts`, `align.ts`, `batch.test.ts`.

1. Refactor the lane decision at [task.ts:281-346](../backend/packages/pipeline/src/batch/task.ts)
   into a pure function in `align.ts`, `planReplacement(live, batch, evidence)`, returning for each
   lane: `replace: NewSegment[]` (batch lines to store), `keep: id[]` (live lines to retain) and
   `reason` counts. Rules, in order:
   - The per-lane word-count guard from `0495802` stays as a whole-lane veto (a half-empty result).
   - For each live `them` line: covered ≥ 80% by batch lines → replaceable; otherwise keep the
     live line and drop the batch lines that overlap it (so no words are stored twice).
   - A protected name (one today's marks cannot explain, from the B4 logic) keeps **its** live
     lines only, not the lane.
   - Contiguous kept live lines next to replaced batch lines must not overlap in time by more than
     `SPLIT_GAP_MS`; trim the batch line's words at the boundary using its word timings, or keep
     the live line and drop the batch line when there are no words.
2. Citations and saved questions: `mapSegmentIds` already maps old → new on the same lane; kept
   live lines map to themselves. Add a test where a decision cites one replaced and one kept line
   and both references still resolve.
3. Speaker clusters: a kept live line keeps its `spk_N_<stream>` cluster; replaced lines get this
   pass's `batch_<ulid>_spk_N`. `applySpeakerNames` must run over the mixed result (it already
   reads all `them` lines of the meeting).
4. `transcriptChange` (the 5% rule that decides whether notes are rewritten) must be computed over
   the final mixed text, not over `fresh` only.
5. Replay safety: running the job twice must produce the same rows (second run sees batch rows as
   "live" input with `source: 'batch'`; ensure it does not re-replace them with identical text).
   Extend the "repeated job" test in `batch.test.ts`.
6. Log counts per lane: `replaced`, `kept`, `keptForName`, `keptForCoverage`.

**Acceptance:** `batch.test.ts` has a case with five remote live lines where one is under-covered
and one carries a protected manual name: three lines are replaced, two kept, references resolve,
the summary job is enqueued once. All existing batch tests pass.

## Step 4 — Safer learned voices (problem 4)

**Goal:** a batch voice is learned as a person only when nothing suggests the voice held two people.

**Files:** `backend/packages/pipeline/src/batch/align.ts` (`attributeLines`), `align.test.ts`.

1. In the learning loop, a voice is disqualified (never learned) if any of its lines has evidence
   `mixed`, or a direct person different from the dominant one. Today a 10% minority is tolerated
   (`VOICE_SHARE = 0.9`); set the rule to "no contradicting line at all" and keep `VOICE_SHARE` as a
   secondary floor.
2. A learned name may be applied only to unmarked lines (`evidence === 'none'`) shorter than
   `MIN_LEARNED_LINE_MS = 2500`. Longer unmarked lines stay generic: a 10 s unmarked turn is more
   likely an off-screen person than an interjection.
3. Tests: a merged voice with 92% A and one B line is not learned; a short unmarked "haan" in a
   clean A voice is named A; a 6 s unmarked line in the same voice is not.

## Step 5 — Notice when marks stop (problem 5)

**Goal:** a Meet DOM change is detected within one call, not after a week of generic transcripts.

**Files:** `extension/src/content/meet-content-script.ts`, `extension/src/offscreen/recorder.ts`,
`backend/apps/gateway/src/session.ts`, `shared/contracts/src/analytics.ts`, `web/` (Settings or a
status line, per DESIGN; coordinate with Anirudh before any UI).

1. **Gateway:** per session, count `them` final segments with speech and `speaker.active` events.
   When the session ends with ≥ 20 remote segments and 0 marks, log `speakers.no_marks`
   `{ sessionId, segments, marks }` and write a product event. Counts only.
2. **Extension:** in the content script, after `in_call` for 60 s, if `detectActiveSpeakers` has
   returned nothing while `detectParticipantTiles` shows ≥ 2 others, send one
   `meet.signal-missing` message; the recorder forwards it as a product event once per recording.
   This catches a selector break on the user's side, where the DOM is.
3. **Selector resilience:** add a third fallback in `speakingIndicator` that matches by structure,
   not class: a tile (`participantTile`) containing an element whose `aria-label` or `data-*`
   mentions speaking **[Verify in a live Meet, read-only]**. Keep the verified class names first.
4. Do not build an in-product alert UI in this step; the counts in `events` are enough for Anirudh
   to see on staging. Note the SQL to read them in the HANDOFF entry.

## Step 6 — Keyterms that keep every name (problem 6)

**Files:** `backend/packages/providers/src/stt/keyterms.ts`, `keyterms.test.ts`,
`backend/packages/providers/src/stt/deepgram-streaming.ts` (`keytermsWithinBudget`).

1. Reorder: names seen in the call first (they are certain to be spoken), then invite names, then
   the glossary. Within names, keep both the full name and the first name, as today.
2. Budget: when the list exceeds `MAX_KEYTERMS` (50) or the 500-token estimate, drop glossary
   terms first, then invite companies, then invite names, never call names until they alone exceed
   the budget (then keep the most recent 25 people's names).
3. Mid-stream updates go through `KeytermUpdates.update`, which replaces the whole list: confirm the
   reordered list is sent once per new name, not per heartbeat (`#learnName` only fires on a new
   name; keep it so).
4. Tests for the ordering and the drop order with 12 call names, 12 invite names and a 40-term
   glossary.

## Step 7 — Off-screen speakers: as far as the DOM allows (problem 7)

**Files:** `extension/src/adapters/meet/speaker-signal.ts`, `metadata.ts`, `selectors.ts`, tests.

1. **[Verify in a live Meet, read-only]** whether Meet's People panel rows carry a speaking state
   (an icon, `aria-label` or class) for participants whose tile is off screen. If they do, read
   marks from panel rows as well as tiles, using the row's `data-participant-id`. If they do not,
   record that in the selectors file comment and stop here.
2. Document for users (onboarding copy, DESIGN §-ref to be agreed with Anirudh): names are most
   complete in Meet's **Tiled** layout with the People panel open. No code beyond copy.

## Not in this plan — decisions for Anirudh

- **Overlapping speech (problem 8):** a second, per-person signal is needed. Options: Meet captions
  as a *naming and completeness* signal only (`caption.observed` already exists in the contract;
  AGENTS §2 forbids captions as the only transcript source, not as a signal), or the notetaker bot
  joining per participant. Needs an ADR.
- **Language per call (problem 9):** run the A3 paired Deepgram trial from
  [TRANSCRIPTION_FIX_PLAN.md §A.4](TRANSCRIPTION_FIX_PLAN.md) before changing Auto.
- **Rename provenance and meeting-start language snapshot:** schema changes, see the fix plan's
  checklist items 3 and B5.

## Order, commits and verification

Do the steps in order; each is one commit on `anirudh` with its tests:

1. Step 1 (providers + gateway) — needs the doc verification first.
2. Step 2 (adapter + panel + worker thresholds).
3. Step 3 (batch per-segment guards) — the largest change; review the diff before committing.
4. Step 4, Step 6 (small, pipeline/providers).
5. Step 5 (telemetry), Step 7 (only after the live-Meet check).

After each commit: `pnpm check` with disposable Redis. After all: rebuild the staging extension
(`pnpm --filter @meetyou/extension build:staging`), rebuild the flat tester zip (86 files, Zeno,
in the repo root and `~/Desktop`), and ask Anirudh for "Yes, push". Then watch CI and the staging
deploy (`gh run list --commit <sha>`); a smoke failure at `meeting_delete` has happened for
environmental reasons before (HANDOFF 2026-12-05/07), so re-run once before suspecting the code.

**Staging acceptance (Anirudh runs it, consented testers):** a 5+ person Meet in Tiled layout with
the People panel open, scripted turns, two overlaps, one off-screen speaker, one reconnect.
Count, separately for the side panel, the first saved transcript and the batch transcript:
correct names, wrong names (must be 0), generic labels, and words lost at overlaps. Compare
with the 2026-12 baseline from the same script.
